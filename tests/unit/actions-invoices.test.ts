import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount, getAccount } from '@/server/dal/accounts';
import { listCardInvoices, countPendingCardInvoiceBills } from '@/server/dal/cardInvoices';
import { createTestWalletContext, registerSessionUserResolver, type WalletContext } from '@/server/dal/context';
import { createTransaction } from '@/server/dal/transactions';
import { todayIso } from '@/server/api/schemas';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

/**
 * Testa `src/server/actions/invoices.ts` ponta a ponta contra PGlite: erro
 * tipado → `{ok:false, code, message}` amigável (nunca a mensagem crua da
 * API), zod rejeitando ids, conferência fatura × cartão, fluxo de `force`.
 * Usa a data real (`todayIso()`), igual às actions.
 */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let ctx: WalletContext;
let checkingId: string;
let cardId: string;
let otherCardId: string;
let unconfiguredCardId: string;

/** Mensagem amigável: nunca cita rotas/campos da API v1. */
function expectFriendly(message: string) {
  expect(message).not.toMatch(/\/api\/|PATCH|POST|force: true|closing_day/);
}

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions faturas' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-invoices.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  registerSessionUserResolver(async () => owner!.id);
  ctx = createTestWalletContext({ db: testDb, walletId: wallet!.id, userId: owner!.id });
  checkingId = (
    await createAccount(ctx, { name: 'Conta corrente', type: 'checking', currency: 'BRL', isDefault: true })
  ).id;
  cardId = (
    await createAccount(ctx, { name: 'Cartão A', type: 'credit_card', currency: 'BRL', closingDay: 5, dueDay: 12 })
  ).id;
  otherCardId = (
    await createAccount(ctx, { name: 'Cartão B', type: 'credit_card', currency: 'BRL', closingDay: 5, dueDay: 12 })
  ).id;
  unconfiguredCardId = (
    await createAccount(ctx, { name: 'Cartão sem dias', type: 'credit_card', currency: 'BRL' })
  ).id;
}, 60_000);

async function currentOpenInvoiceId(accountId: string): Promise<string> {
  const [open] = await listCardInvoices(ctx, { accountId, status: 'open' });
  return open!.id;
}

describe('server/actions/invoices', () => {
  it('ids inválidos e conta que não é cartão são rejeitados', async () => {
    const { previewActivateCardCycleAction, closeCardInvoiceAction } = await import(
      '@/server/actions/invoices'
    );
    expect(await previewActivateCardCycleAction('not-a-uuid')).toMatchObject({
      ok: false,
      code: 'account_not_found',
    });
    expect(await previewActivateCardCycleAction(crypto.randomUUID())).toMatchObject({
      ok: false,
      code: 'account_not_found',
    });
    expect(await previewActivateCardCycleAction(checkingId)).toMatchObject({
      ok: false,
      code: 'not_a_credit_card',
    });
    expect(
      await closeCardInvoiceAction({ accountId: cardId, invoiceId: 'not-a-uuid' }),
    ).toMatchObject({ ok: false });
  });

  it('cartão sem fechamento/vencimento: erro tipado vira mensagem amigável', async () => {
    const { previewActivateCardCycleAction } = await import('@/server/actions/invoices');
    const result = await previewActivateCardCycleAction(unconfiguredCardId);
    expect(result).toMatchObject({ ok: false, code: 'card_cycle_not_configured' });
    if (!result.ok) expectFriendly(result.message);
  });

  it('prévia não grava; confirmação ativa o ciclo', async () => {
    const { previewActivateCardCycleAction, activateCardCycleAction } = await import(
      '@/server/actions/invoices'
    );
    const preview = await previewActivateCardCycleAction(cardId);
    expect(preview).toMatchObject({ ok: true, activation: { activated: false, alreadyActive: false } });
    expect((await getAccount(ctx, cardId))?.cardInvoicesStartedOn).toBeNull();

    const activated = await activateCardCycleAction(cardId);
    expect(activated).toMatchObject({ ok: true, activation: { activated: true } });
    expect((await getAccount(ctx, cardId))?.cardInvoicesStartedOn).not.toBeNull();

    const again = await previewActivateCardCycleAction(cardId);
    expect(again).toMatchObject({ ok: true, activation: { alreadyActive: true } });
  });

  it('fechar: fatura de outro cartão é recusada; sem force ⇒ invoice_not_due_to_close; com force fecha', async () => {
    const { closeCardInvoiceAction } = await import('@/server/actions/invoices');
    await createTransaction(ctx, {
      type: 'expense',
      amountCents: 12_345,
      occurredOn: todayIso(),
      description: 'Compra no cartão',
      categoryId: null,
      source: 'manual',
      accountId: cardId,
    });
    const invoiceId = await currentOpenInvoiceId(cardId);

    expect(await closeCardInvoiceAction({ accountId: otherCardId, invoiceId })).toMatchObject({
      ok: false,
      code: 'not_found',
    });

    const early = await closeCardInvoiceAction({ accountId: cardId, invoiceId });
    expect(early).toMatchObject({ ok: false, code: 'invoice_not_due_to_close' });
    if (!early.ok) expectFriendly(early.message);

    const closed = await closeCardInvoiceAction({
      accountId: cardId,
      invoiceId,
      force: true,
      expectedTotal: '123,40',
    });
    expect(closed).toMatchObject({
      ok: true,
      changed: true,
      status: 'closed',
      totalCents: 12_345,
      differenceCents: -5,
    });
    expect(await countPendingCardInvoiceBills(ctx)).toBe(1);
  });

  it('pagar com cartão como origem ⇒ invalid_source_account; reabrir e pagar', async () => {
    const { payCardInvoiceAction, reopenCardInvoiceAction, closeCardInvoiceAction } = await import(
      '@/server/actions/invoices'
    );
    const [closed] = await listCardInvoices(ctx, { accountId: cardId, status: 'closed' });
    const invoiceId = closed!.id;

    const badSource = await payCardInvoiceAction({ accountId: cardId, invoiceId, sourceAccountId: otherCardId });
    expect(badSource).toMatchObject({ ok: false, code: 'invalid_source_account' });
    expect(
      await payCardInvoiceAction({ accountId: cardId, invoiceId, sourceAccountId: 'x' }),
    ).toMatchObject({ ok: false, code: 'invalid_source_account' });

    expect(await reopenCardInvoiceAction({ accountId: cardId, invoiceId })).toMatchObject({
      ok: true,
      changed: true,
    });
    expect(await countPendingCardInvoiceBills(ctx)).toBe(0);
    const reopenedAgain = await reopenCardInvoiceAction({ accountId: cardId, invoiceId });
    expect(reopenedAgain).toMatchObject({ ok: false, code: 'invoice_open' });

    expect(await closeCardInvoiceAction({ accountId: cardId, invoiceId, force: true })).toMatchObject({
      ok: true,
      status: 'closed',
    });

    const paid = await payCardInvoiceAction({ accountId: cardId, invoiceId, sourceAccountId: checkingId });
    expect(paid).toMatchObject({ ok: true, changed: true, totalCents: 12_345 });
    expect(await countPendingCardInvoiceBills(ctx)).toBe(0);

    const reopenPaid = await reopenCardInvoiceAction({ accountId: cardId, invoiceId });
    expect(reopenPaid).toMatchObject({ ok: false, code: 'invoice_paid' });
  });
});
