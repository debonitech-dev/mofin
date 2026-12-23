import { and, eq, isNull } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  bills,
  cardInvoices,
  financialAccounts,
  transactions,
  users,
  wallets,
} from '@/server/db/schema';
import { createAccount, getAccount, updateAccount } from '@/server/dal/accounts';
import {
  autoPayDueBills,
  cancelBill,
  editBillAmount,
  getBill,
  hardDeleteBill,
  markBillStatus,
  updateBill,
} from '@/server/dal/bills';
import {
  activateCardCycle,
  closeCardInvoice,
  closeDueCardInvoices,
  findClosableInvoiceId,
  getCardInvoiceView,
  getCurrentCardInvoice,
  listCardInvoices,
  payCardInvoice,
  reopenCardInvoice,
} from '@/server/dal/cardInvoices';
import { CardInvoiceError } from '@/server/dal/cardInvoiceCore';
import { createCategory } from '@/server/dal/categories';
import {
  createTestWalletContext,
  type NotificationEvent,
  type WalletContext,
} from '@/server/dal/context';
import { getCategoryBreakdown } from '@/server/dal/reports';
import {
  createTransaction,
  mergeDuplicateTransaction,
  softDeleteTransaction,
  updateTransaction,
  updateTransfer,
} from '@/server/dal/transactions';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

/**
 * Ciclo de fatura de cartão (.omc/specs/spec-fatura-cartao.md) contra PGlite.
 *
 * Datas fixas no futuro (2031) — as funções recebem `today` explicitamente.
 * Cartão: fechamento dia 5, vencimento dia 12. Ativado com today=2031-01-10 ⇒
 * primeira fatura [2031-01-05, 2031-02-05), vence 2031-02-12.
 */

let db: TestDb;
let ctx: WalletContext;
let checkingId: string;
let categoryId: string;

async function expectInvoiceError(
  promise: Promise<unknown>,
  code: string,
  status?: number,
): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(CardInvoiceError);
  expect((error as CardInvoiceError).code).toBe(code);
  if (status) expect((error as CardInvoiceError).status).toBe(status);
}

async function newCard(name: string, closingDay = 5, dueDay = 12): Promise<string> {
  const card = await createAccount(ctx, {
    name,
    type: 'credit_card',
    currency: 'BRL',
    closingDay,
    dueDay,
  });
  return card.id;
}

async function purchase(
  accountId: string,
  amountCents: number,
  occurredOn: string,
  type: 'expense' | 'income' = 'expense',
) {
  return createTransaction(ctx, {
    type,
    amountCents,
    occurredOn,
    description: `${type} ${amountCents}`,
    categoryId: type === 'expense' ? categoryId : null,
    source: 'manual',
    accountId,
  });
}

async function txRow(id: string) {
  const [row] = await db.select().from(transactions).where(eq(transactions.id, id));
  return row!;
}

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'Carteira faturas' }).returning();
  const [owner] = await db
    .insert(users)
    .values({ email: 'owner@faturas.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });
  const checking = await createAccount(ctx, {
    name: 'Conta corrente',
    type: 'checking',
    currency: 'BRL',
    isDefault: true,
  });
  checkingId = checking.id;
  categoryId = (await createCategory(ctx, { name: 'Mercado', kind: 'expense' })).id;
}, 60_000);

describe('ativação opt-in + backfill + reconciliação', () => {
  it('não ativa sozinho: cartão com fechamento/vencimento continua sem fatura', async () => {
    const cardId = await newCard('Cartão passivo');
    const tx = await purchase(cardId, 1_000, '2031-01-08');
    expect((await txRow(tx.id)).cardInvoiceId).toBeNull();
    expect(await listCardInvoices(ctx, { accountId: cardId })).toHaveLength(0);
  });

  it('prévia não grava; confirmar liga só [period_start, closing_date) e reconcilia o saldo', async () => {
    const cardId = await newCard('Cartão ativação');
    const before = await purchase(cardId, 5_000, '2031-01-04'); // ciclo anterior
    const inside1 = await purchase(cardId, 2_000, '2031-01-05');
    const inside2 = await purchase(cardId, 300, '2031-01-09', 'income');
    const future = await purchase(cardId, 7_000, '2031-02-20'); // depois do fechamento

    const preview = await activateCardCycle(ctx, cardId, { confirm: false, today: '2031-01-10' });
    expect(preview).toMatchObject({
      activated: false,
      periodStart: '2031-01-05',
      closingDate: '2031-02-05',
      dueDate: '2031-02-12',
      linkedTransactionCount: 2,
      openTotalCents: 1_700,
      previousBalanceCents: -13_700,
      balanceAdjustmentCents: 12_000,
      newBalanceCents: -1_700,
    });
    expect(await listCardInvoices(ctx, { accountId: cardId })).toHaveLength(0);

    const done = await activateCardCycle(ctx, cardId, { confirm: true, today: '2031-01-10' });
    expect(done.activated).toBe(true);
    expect(done.linkedTransactionCount).toBe(2);
    expect(done.invoice?.totalCents).toBe(1_700);
    expect((await getAccount(ctx, cardId))?.balanceCents).toBe(-1_700);
    expect((await txRow(before.id)).cardInvoiceId).toBeNull();
    expect((await txRow(future.id)).cardInvoiceId).toBeNull();
    expect((await txRow(inside1.id)).cardInvoiceId).toBe(done.invoice!.id);
    expect((await txRow(inside2.id)).cardInvoiceId).toBe(done.invoice!.id);

    const again = await activateCardCycle(ctx, cardId, { confirm: true, today: '2031-01-10' });
    expect(again).toMatchObject({
      activated: false,
      alreadyActive: true,
      balanceAdjustmentCents: 0,
    });
  });

  it('recusa cartão sem fechamento/vencimento e conta que não é cartão', async () => {
    const plain = await createAccount(ctx, {
      name: 'Cartão sem dias',
      type: 'credit_card',
      currency: 'BRL',
    });
    await expectInvoiceError(
      activateCardCycle(ctx, plain.id, { confirm: true, today: '2031-01-10' }),
      'card_cycle_not_configured',
      422,
    );
    await expectInvoiceError(
      activateCardCycle(ctx, checkingId, { confirm: true, today: '2031-01-10' }),
      'not_a_credit_card',
      422,
    );
  });
});

describe('lançamentos de cartão com ciclo ativo', () => {
  let cardId: string;
  let invoiceId: string;

  beforeAll(async () => {
    cardId = await newCard('Cartão lançamentos');
    const done = await activateCardCycle(ctx, cardId, { confirm: true, today: '2031-01-10' });
    invoiceId = done.invoice!.id;
  });

  it('compra grava a fatura na criação; data futura cria a fatura seguinte', async () => {
    const a = await purchase(cardId, 1_000, '2031-01-20');
    expect(a.cardInvoiceId).toBe(invoiceId);
    const b = await purchase(cardId, 2_000, '2031-02-05');
    const next = await getCardInvoiceView(ctx, b.cardInvoiceId!);
    expect(next).toMatchObject({
      periodStart: '2031-02-05',
      closingDate: '2031-03-05',
      dueDate: '2031-03-12',
    });
  });

  it('corte: lançamento anterior ao card_invoices_started_on nunca recebe fatura (create e update)', async () => {
    const old = await purchase(cardId, 900, '2030-12-20');
    expect(old.cardInvoiceId).toBeNull();
    const moved = await purchase(cardId, 800, '2031-01-15');
    expect(moved.cardInvoiceId).toBe(invoiceId);
    const updated = await updateTransaction(ctx, moved.id, { occurredOn: '2030-12-01' });
    expect(updated.cardInvoiceId).toBeNull();
  });

  it('transferência nunca recebe card_invoice_id', async () => {
    const rows = await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.type, 'transfer'), eq(transactions.accountId, cardId)));
    expect(rows.every((r) => r.cardInvoiceId === null)).toBe(true);
  });
});

describe('fechamento, pagamento, recálculo e proteções', () => {
  let cardId: string;
  let invoiceId: string;
  let otherCardId: string;
  let events: NotificationEvent[];
  let evCtx: WalletContext;

  beforeAll(async () => {
    cardId = await newCard('Cartão fluxo');
    otherCardId = await newCard('Outro cartão');
    const done = await activateCardCycle(ctx, cardId, { confirm: true, today: '2031-01-10' });
    invoiceId = done.invoice!.id;
    events = [];
    evCtx = { ...ctx, events };
  });

  it('antes do fechamento ⇒ 409 invoice_not_due_to_close', async () => {
    await purchase(cardId, 10_000, '2031-01-12');
    await expectInvoiceError(
      closeCardInvoice(ctx, { invoiceId, today: '2031-01-20' }),
      'invoice_not_due_to_close',
      409,
    );
  });

  it('fecha (cria 1 bill), fechar 2x é idempotente, 1 evento (AC2/AC7)', async () => {
    const first = await closeCardInvoice(evCtx, {
      invoiceId,
      today: '2031-02-05',
      expectedTotalCents: 10_500,
    });
    expect(first.changed).toBe(true);
    expect(first.invoice.status).toBe('closed');
    expect(first.invoice.bill).toMatchObject({
      amountCents: 10_000,
      status: 'pending',
      accountId: checkingId,
    });
    expect(first.differenceCents).toBe(500);
    const second = await closeCardInvoice(evCtx, { invoiceId, today: '2031-02-05' });
    expect(second.changed).toBe(false);
    const billRows = await db.select().from(bills).where(eq(bills.cardInvoiceId, invoiceId));
    expect(billRows).toHaveLength(1);
    expect(billRows[0]!.autoPay).toBe(false);
    expect(events.filter((e) => e.kind === 'card_invoice_closed')).toHaveLength(1);
    // Sempre deixa a fatura seguinte criada.
    expect(await findClosableInvoiceId(ctx, cardId)).not.toBeNull();
  });

  it('compra com data em período já fechado vai para a próxima fatura aberta (AC4)', async () => {
    const late = await purchase(cardId, 1_234, '2031-01-30');
    expect(late.cardInvoiceId).not.toBe(invoiceId);
    const next = await getCardInvoiceView(ctx, late.cardInvoiceId!);
    expect(next?.status).toBe('open');
    expect(next?.periodStart).toBe('2031-02-05');
  });

  it('editar/excluir lançamento de fatura fechada recalcula a bill (AC5)', async () => {
    const extra = await purchase(cardId, 2_000, '2031-02-01'); // vai para a próxima (fatura fechou)
    expect(extra.cardInvoiceId).not.toBe(invoiceId);
    const [inClosed] = await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.cardInvoiceId, invoiceId), isNull(transactions.deletedAt)));
    await updateTransaction(ctx, inClosed!.id, { amountCents: 8_000 });
    expect((await getCardInvoiceView(ctx, invoiceId))?.bill?.amountCents).toBe(8_000);
    const added = await db
      .insert(transactions)
      .values({
        walletId: ctx.walletId,
        accountId: cardId,
        createdByUserId: ctx.userId,
        type: 'expense',
        amountCents: 1_000,
        occurredOn: '2031-01-25',
        description: 'compra ligada direto',
        source: 'manual',
        cardInvoiceId: invoiceId,
      })
      .returning();
    await softDeleteTransaction(ctx, added[0]!.id);
    expect((await getCardInvoiceView(ctx, invoiceId))?.bill?.amountCents).toBe(8_000);
  });

  it('bill de fatura: editar valor/cancelar/excluir/auto_pay ⇒ 409 managed_by_invoice; origem inválida ⇒ 422', async () => {
    const view = await getCardInvoiceView(ctx, invoiceId);
    const billId = view!.bill!.id;
    await expectInvoiceError(editBillAmount(ctx, billId, 1), 'managed_by_invoice', 409);
    await expectInvoiceError(cancelBill(ctx, billId, '2031-02-06'), 'managed_by_invoice', 409);
    await expectInvoiceError(hardDeleteBill(ctx, billId), 'managed_by_invoice', 409);
    await expectInvoiceError(
      updateBill(ctx, billId, { amountCents: 5 }),
      'managed_by_invoice',
      409,
    );
    await expectInvoiceError(updateBill(ctx, billId, { autoPay: true }), 'managed_by_invoice', 409);
    await expectInvoiceError(
      updateBill(ctx, billId, { accountId: otherCardId }),
      'invalid_source_account',
      422,
    );
    await expectInvoiceError(
      updateBill(ctx, billId, { accountId: cardId }),
      'invalid_source_account',
      422,
    );
    await expectInvoiceError(
      markBillStatus(
        ctx,
        billId,
        { status: 'paid', paidDate: '2031-02-10', accountId: otherCardId },
        '2031-02-10',
      ),
      'invalid_source_account',
      422,
    );
    // Nunca entra na baixa automática, mesmo forçando auto_pay no banco.
    await db.update(bills).set({ autoPay: true }).where(eq(bills.id, billId));
    expect((await autoPayDueBills(ctx, '2031-03-01')).paid).toBe(0);
    await db.update(bills).set({ autoPay: false }).where(eq(bills.id, billId));
  });

  it('mudar o ciclo do cartão com fatura fechada pendente ⇒ 409', async () => {
    await expectInvoiceError(
      updateAccount(ctx, cardId, { closingDay: 10 }),
      'closed_invoice_pending',
      409,
    );
    await expectInvoiceError(
      updateAccount(ctx, cardId, { closingDay: null }),
      'card_cycle_active',
      409,
    );
  });

  it('pagar gera 2 pernas de transferência, 0 despesas; orçamento não muda; repetir não duplica (AC3)', async () => {
    const breakdownBefore = await getCategoryBreakdown(ctx, '2031-01');
    const expensesBefore = (
      await db
        .select()
        .from(transactions)
        .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.type, 'expense')))
    ).length;
    const balanceBefore = (await getAccount(ctx, cardId))!.balanceCents;

    const payEvents: NotificationEvent[] = [];
    const paid = await payCardInvoice(
      { ...ctx, events: payEvents },
      { accountId: cardId, paidDate: '2031-02-10', today: '2031-02-10' },
    );
    expect(paid.outcome).toBe('paid');
    if (paid.outcome !== 'paid') return;
    expect(paid.invoice.status).toBe('paid');
    expect(payEvents.map((e) => e.kind)).toEqual(['bill_paid']);

    const legs = await db
      .select()
      .from(transactions)
      .where(eq(transactions.externalId, `invoice-paid:${invoiceId}`));
    expect(legs).toHaveLength(1);
    const group = await db
      .select()
      .from(transactions)
      .where(eq(transactions.transferGroupId, legs[0]!.transferGroupId!));
    expect(group).toHaveLength(2);
    expect(group.every((r) => r.type === 'transfer')).toBe(true);
    expect(paid.bill?.paidTransactionId).toBe(legs[0]!.id);
    expect(legs[0]!.accountId).toBe(checkingId);

    const expensesAfter = (
      await db
        .select()
        .from(transactions)
        .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.type, 'expense')))
    ).length;
    expect(expensesAfter).toBe(expensesBefore);
    expect((await getAccount(ctx, cardId))!.balanceCents).toBe(balanceBefore + 8_000);
    expect(await getCategoryBreakdown(ctx, '2031-01')).toEqual(breakdownBefore);

    const again = await payCardInvoice(ctx, {
      accountId: cardId,
      invoiceId,
      paidDate: '2031-02-10',
      today: '2031-02-10',
    });
    expect(again.outcome).toBe('unchanged');
    expect(
      await db
        .select()
        .from(transactions)
        .where(eq(transactions.externalId, `invoice-paid:${invoiceId}`)),
    ).toHaveLength(1);
  });

  it('transferência de pagamento: editar valor/data ou excluir ⇒ 409 managed_by_invoice', async () => {
    const [leg] = await db
      .select()
      .from(transactions)
      .where(eq(transactions.externalId, `invoice-paid:${invoiceId}`));
    await expectInvoiceError(softDeleteTransaction(ctx, leg!.id), 'managed_by_invoice', 409);
    await expectInvoiceError(
      updateTransfer(ctx, leg!.transferGroupId!, { amountCents: 1 }),
      'managed_by_invoice',
      409,
    );
    await expectInvoiceError(
      updateTransfer(ctx, leg!.transferGroupId!, { occurredOn: '2031-02-11' }),
      'managed_by_invoice',
      409,
    );
    await updateTransfer(ctx, leg!.transferGroupId!, {
      description: 'Pagamento fatura (renomeado)',
    });
  });

  it('lançamento de fatura paga: editar valor/data ou excluir ⇒ 409 invoice_paid; descrição pode', async () => {
    const [inPaid] = await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.cardInvoiceId, invoiceId), isNull(transactions.deletedAt)));
    await expectInvoiceError(
      updateTransaction(ctx, inPaid!.id, { amountCents: 1 }),
      'invoice_paid',
      409,
    );
    await expectInvoiceError(
      updateTransaction(ctx, inPaid!.id, { occurredOn: '2031-03-01' }),
      'invoice_paid',
      409,
    );
    await expectInvoiceError(softDeleteTransaction(ctx, inPaid!.id), 'invoice_paid', 409);
    await updateTransaction(ctx, inPaid!.id, { description: 'Mercado do mês' });
    // Mesclar um lançamento de fatura paga também é recusado.
    const dup = await purchase(checkingId, inPaid!.amountCents, inPaid!.occurredOn);
    await expectInvoiceError(
      mergeDuplicateTransaction(ctx, inPaid!.id, dup.id),
      'invoice_paid',
      409,
    );
  });

  it('depois de paga, mudar o ciclo vale só para a próxima fatura criada', async () => {
    const openBefore = await listCardInvoices(ctx, { accountId: cardId, status: 'open' });
    await updateAccount(ctx, cardId, { closingDay: 25, dueDay: 5 });
    const openAfter = await listCardInvoices(ctx, { accountId: cardId, status: 'open' });
    expect(openAfter.map((i) => i.closingDate)).toEqual(openBefore.map((i) => i.closingDate));
    const lastOpen = [...openAfter].sort((a, b) => b.periodStart.localeCompare(a.periodStart))[0]!;
    const far = await purchase(cardId, 100, lastOpen.closingDate);
    const created = await getCardInvoiceView(ctx, far.cardInvoiceId!);
    expect(created?.periodStart).toBe(lastOpen.closingDate);
    expect(created?.closingDate.slice(8)).toBe('25');
  });
});

describe('crédito: estorno maior que compras e recálculo ≤ 0', () => {
  it('estorno > compras ⇒ fatura paid sem bill e crédito na próxima (AC6)', async () => {
    const cardId = await newCard('Cartão estorno');
    const { invoice } = await activateCardCycle(ctx, cardId, {
      confirm: true,
      today: '2031-01-10',
    });
    await purchase(cardId, 1_000, '2031-01-11');
    await purchase(cardId, 3_000, '2031-01-12', 'income');
    const closed = await closeCardInvoice(ctx, { invoiceId: invoice!.id, today: '2031-02-05' });
    expect(closed.invoice.status).toBe('paid');
    expect(closed.invoice.bill).toBeNull();
    const nextId = await findClosableInvoiceId(ctx, cardId);
    const next = await getCardInvoiceView(ctx, nextId!);
    expect(next?.carriedBalanceCents).toBe(-2_000);
    expect(next?.totalCents).toBe(-2_000);
  });

  it('recálculo de fatura fechada que fica ≤ 0 apaga a bill, marca paid e leva o crédito (correção 7)', async () => {
    const cardId = await newCard('Cartão recálculo');
    const { invoice } = await activateCardCycle(ctx, cardId, {
      confirm: true,
      today: '2031-01-10',
    });
    const buy = await purchase(cardId, 1_000, '2031-01-11');
    await closeCardInvoice(ctx, { invoiceId: invoice!.id, today: '2031-02-05' });
    // Estorno lançado direto na fatura fechada (ex.: migração/ajuste) e depois a compra excluída.
    await db.insert(transactions).values({
      walletId: ctx.walletId,
      accountId: cardId,
      createdByUserId: ctx.userId,
      type: 'income',
      amountCents: 1_500,
      occurredOn: '2031-01-20',
      description: 'estorno',
      source: 'manual',
      cardInvoiceId: invoice!.id,
    });
    await softDeleteTransaction(ctx, buy.id);
    const view = await getCardInvoiceView(ctx, invoice!.id);
    expect(view?.status).toBe('paid');
    expect(view?.bill).toBeNull();
    const next = await getCardInvoiceView(ctx, (await findClosableInvoiceId(ctx, cardId))!);
    expect(next?.carriedBalanceCents).toBe(-1_500);
  });

  /** Fatura 1 fechada (bill 1.000) e fatura 2 fechada (bill 500); devolve os ids. */
  async function twoClosedInvoices(name: string) {
    const cardId = await newCard(name);
    const { invoice } = await activateCardCycle(ctx, cardId, { confirm: true, today: '2031-01-10' });
    const buy = await purchase(cardId, 1_000, '2031-01-11');
    await closeCardInvoice(ctx, { invoiceId: invoice!.id, today: '2031-02-05' });
    await purchase(cardId, 500, '2031-02-10');
    const secondId = (await findClosableInvoiceId(ctx, cardId))!;
    await closeCardInvoice(ctx, { invoiceId: secondId, today: '2031-03-05' });
    return { cardId, firstId: invoice!.id, secondId, buyId: buy.id };
  }

  async function creditFirstInvoice(cardId: string, firstId: string, buyId: string) {
    await db.insert(transactions).values({
      walletId: ctx.walletId,
      accountId: cardId,
      createdByUserId: ctx.userId,
      type: 'income',
      amountCents: 1_500,
      occurredOn: '2031-01-20',
      description: 'estorno',
      source: 'manual',
      cardInvoiceId: firstId,
    });
    await softDeleteTransaction(ctx, buyId);
  }

  it('crédito para fatura seguinte já fechada recalcula a bill dela e propaga o residual', async () => {
    const { cardId, firstId, secondId, buyId } = await twoClosedInvoices('Cartão crédito fechada');
    await creditFirstInvoice(cardId, firstId, buyId);
    const second = await getCardInvoiceView(ctx, secondId);
    expect(second?.carriedBalanceCents).toBe(-1_500);
    expect(second?.status).toBe('paid');
    expect(second?.bill).toBeNull();
    const third = await getCardInvoiceView(ctx, (await findClosableInvoiceId(ctx, cardId))!);
    expect(third?.status).toBe('open');
    expect(third?.carriedBalanceCents).toBe(-1_000);
  });

  it('crédito pula fatura seguinte já paga e cai na primeira aberta', async () => {
    const { cardId, firstId, secondId, buyId } = await twoClosedInvoices('Cartão crédito paga');
    const paid = await payCardInvoice(ctx, {
      accountId: cardId,
      invoiceId: secondId,
      paidDate: '2031-03-06',
      today: '2031-03-06',
      sourceAccountId: checkingId,
    });
    expect(paid.outcome).toBe('paid');
    await creditFirstInvoice(cardId, firstId, buyId);
    const second = await getCardInvoiceView(ctx, secondId);
    expect(second?.carriedBalanceCents).toBe(0);
    const third = await getCardInvoiceView(ctx, (await findClosableInvoiceId(ctx, cardId))!);
    expect(third?.status).toBe('open');
    expect(third?.carriedBalanceCents).toBe(-1_500);
  });
});

describe('reabrir, antecipar e fechamento automático', () => {
  it('reabre fatura fechada não paga (apaga a bill) e fecha de novo', async () => {
    const cardId = await newCard('Cartão reabrir');
    const { invoice } = await activateCardCycle(ctx, cardId, {
      confirm: true,
      today: '2031-01-10',
    });
    await purchase(cardId, 4_000, '2031-01-11');
    await closeCardInvoice(ctx, { invoiceId: invoice!.id, today: '2031-02-05' });
    const reopened = await reopenCardInvoice(ctx, { accountId: cardId });
    expect(reopened.invoice.status).toBe('open');
    expect(reopened.invoice.bill).toBeNull();
    await expectInvoiceError(
      reopenCardInvoice(ctx, { accountId: cardId, invoiceId: invoice!.id }),
      'invoice_open',
      409,
    );
    const closed = await closeCardInvoice(ctx, { invoiceId: invoice!.id, today: '2031-02-05' });
    expect(closed.invoice.bill?.amountCents).toBe(4_000);
  });

  it('force antecipa o fechamento e move lançamentos posteriores para a seguinte', async () => {
    const cardId = await newCard('Cartão antecipar');
    const { invoice } = await activateCardCycle(ctx, cardId, {
      confirm: true,
      today: '2031-01-10',
    });
    await purchase(cardId, 1_000, '2031-01-15');
    await db.insert(transactions).values({
      walletId: ctx.walletId,
      accountId: cardId,
      createdByUserId: ctx.userId,
      type: 'expense',
      amountCents: 500,
      occurredOn: '2031-01-25',
      description: 'compra posterior',
      source: 'manual',
      cardInvoiceId: invoice!.id,
    });
    const result = await closeCardInvoice(ctx, {
      invoiceId: invoice!.id,
      today: '2031-01-20',
      force: true,
    });
    expect(result.invoice.closingDate).toBe('2031-01-21');
    expect(result.invoice.bill?.amountCents).toBe(1_000);
    const next = await getCardInvoiceView(ctx, (await findClosableInvoiceId(ctx, cardId))!);
    expect(next?.periodStart).toBe('2031-01-21');
    expect(next?.totalCents).toBe(500);
  });

  it('closeDueCardInvoices fecha as vencidas, devolve a lista e não repete', async () => {
    const cardId = await newCard('Cartão automático');
    const { invoice } = await activateCardCycle(ctx, cardId, {
      confirm: true,
      today: '2031-01-10',
    });
    await purchase(cardId, 2_500, '2031-01-11');
    const events: NotificationEvent[] = [];
    const evCtx = { ...ctx, events };
    const closed = await closeDueCardInvoices(evCtx, '2031-02-06');
    const mine = closed.filter((i) => i.accountId === cardId);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.id).toBe(invoice!.id);
    expect(mine[0]!.closedByUserId).toBeNull();
    // Suprimido: quem monta o evento é o orquestrador (cron/fallback).
    expect(events).toHaveLength(0);
    const again = await closeDueCardInvoices(evCtx, '2031-02-06');
    expect(again.filter((i) => i.accountId === cardId)).toHaveLength(0);
  });

  it('fatura atual: cria a aberta do dia quando preciso e lista as pendentes', async () => {
    const cardId = await newCard('Cartão atual');
    await activateCardCycle(ctx, cardId, { confirm: true, today: '2031-01-10' });
    const { current, pendingPayment } = await getCurrentCardInvoice(ctx, cardId, '2031-01-10');
    expect(current?.status).toBe('open');
    expect(pendingPayment).toHaveLength(0);
  });

  it('fatura atual: fatura passada reaberta não vira a "atual"', async () => {
    const cardId = await newCard('Cartão atual reaberta');
    const { invoice } = await activateCardCycle(ctx, cardId, { confirm: true, today: '2031-01-10' });
    await purchase(cardId, 1_000, '2031-01-11');
    await closeCardInvoice(ctx, { invoiceId: invoice!.id, today: '2031-02-05' });
    await purchase(cardId, 200, '2031-02-10');
    await reopenCardInvoice(ctx, { accountId: cardId, invoiceId: invoice!.id });
    const { current } = await getCurrentCardInvoice(ctx, cardId, '2031-02-10');
    expect(current?.id).not.toBe(invoice!.id);
    expect(current?.periodStart).toBe('2031-02-05');
  });

  it('relatório não conta bill de fatura pendente como pendente por categoria (AC10)', async () => {
    const cardId = await newCard('Cartão relatório');
    const { invoice } = await activateCardCycle(ctx, cardId, {
      confirm: true,
      today: '2031-01-10',
    });
    await purchase(cardId, 3_300, '2031-01-11');
    const before = await getCategoryBreakdown(ctx, '2031-02');
    await closeCardInvoice(ctx, { invoiceId: invoice!.id, today: '2031-02-05' });
    expect(await getCategoryBreakdown(ctx, '2031-02')).toEqual(before);
    const bill = (await getCardInvoiceView(ctx, invoice!.id))!.bill!;
    expect((await getBill(ctx, bill.id, '2031-02-05'))?.cardInvoiceId).toBe(invoice!.id);
  });
});

describe('concorrência (PGlite)', () => {
  /*
   * LIMITAÇÃO CONHECIDA (correção 13 do Critic): PGlite usa UMA única
   * conexão e serializa as queries de `Promise.all`, então este teste NÃO
   * prova que as travas (`FOR UPDATE`/`FOR SHARE`) funcionam sob
   * concorrência real — só que a lógica de idempotência (status revalidado
   * depois da trava + UNIQUE `invoice-paid:<id>`) não duplica nada quando
   * as chamadas se intercalam. O teste equivalente contra Postgres real
   * (ex. branch Neon de teste, com conexões separadas) ainda precisa ser
   * rodado — o projeto não tem infraestrutura de teste com Postgres real.
   */
  it('fechar e pagar em paralelo não duplicam bill, transferência nem evento', async () => {
    const cardId = await newCard('Cartão concorrência');
    const { invoice } = await activateCardCycle(ctx, cardId, {
      confirm: true,
      today: '2031-01-10',
    });
    await purchase(cardId, 6_000, '2031-01-11');
    const events: NotificationEvent[] = [];
    const evCtx = { ...ctx, events };

    const closes = await Promise.allSettled([
      closeCardInvoice(evCtx, { invoiceId: invoice!.id, today: '2031-02-05' }),
      closeDueCardInvoices(evCtx, '2031-02-05'),
      closeCardInvoice(evCtx, { invoiceId: invoice!.id, today: '2031-02-05' }),
    ]);
    expect(closes.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(await db.select().from(bills).where(eq(bills.cardInvoiceId, invoice!.id))).toHaveLength(
      1,
    );
    expect(events.filter((e) => e.kind === 'card_invoice_closed')).toHaveLength(1);

    const pays = await Promise.allSettled([
      payCardInvoice(ctx, { accountId: cardId, paidDate: '2031-02-10', today: '2031-02-10' }),
      payCardInvoice(ctx, {
        accountId: cardId,
        invoiceId: invoice!.id,
        paidDate: '2031-02-10',
        today: '2031-02-10',
      }),
    ]);
    expect(pays.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(
      await db
        .select()
        .from(transactions)
        .where(eq(transactions.externalId, `invoice-paid:${invoice!.id}`)),
    ).toHaveLength(1);
    const [inv] = await db.select().from(cardInvoices).where(eq(cardInvoices.id, invoice!.id));
    expect(inv?.status).toBe('paid');
  });

  it('cartão de outra carteira é invisível', async () => {
    const cardId = await newCard('Cartão isolado');
    const { invoice } = await activateCardCycle(ctx, cardId, {
      confirm: true,
      today: '2031-01-10',
    });
    const [otherWallet] = await db.insert(wallets).values({ name: 'Outra' }).returning();
    const otherCtx = createTestWalletContext({ db, walletId: otherWallet!.id, userId: ctx.userId });
    expect(await getCardInvoiceView(otherCtx, invoice!.id)).toBeNull();
    await expectInvoiceError(
      closeCardInvoice(otherCtx, { invoiceId: invoice!.id, today: '2031-02-05' }),
      'not_found',
      404,
    );
    const [acc] = await db.select().from(financialAccounts).where(eq(financialAccounts.id, cardId));
    expect(acc?.cardInvoicesStartedOn).toBe('2031-01-05');
  });
});
