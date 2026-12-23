import 'server-only';
import { and, asc, eq, gte, isNull, lt, lte, sql } from 'drizzle-orm';
import { addToIsoDate } from '@/server/api/schemas';
import { billRecurrences, bills, cardInvoices, categories, debts, financialAccounts, transactions } from '@/server/db/schema';
import { logger } from '@/server/security/logger';
import {
  INVALID_SOURCE_ACCOUNT_TYPES,
  invalidSourceAccountError,
  lockInvoice,
  managedByInvoiceError,
} from './cardInvoiceCore';
import { recordNotificationEvent, type NewTransactionInput, type WalletContext } from './context';
import { installmentAmountFor, nextDebtDueDate, updateDebt } from './debts';
import { accountSyncedError, PluggyError } from './pluggyCore';
import { createTransaction, createTransfer } from './transactions';

/**
 * CRUD de "Contas a pagar" (§2.2 `bills`, §3.3, §8 T3.6 — escopo Kafas).
 *
 * `overdue` NUNCA é armazenado: é sempre calculado na leitura
 * (`due_date < hoje AND status = 'pending'`). Marcar como paga cria um
 * `transactions` normal via `createTransaction` (mesmo caminho/dedup de
 * T2.2/T2.5) e linka em `paid_transaction_id`.
 *
 * Esta é a implementação única (dono do arquivo). `dal/apiV1.ts` e as rotas
 * `/api/v1/pendencias`, `/api/v1/bills`, `/api/v1/bills/{id}` importam
 * daqui — nenhuma lógica de contas a pagar fica duplicada.
 */

export type Bill = typeof bills.$inferSelect;
export type BillStatus = Bill['status'];

export interface BillCategoryRef {
  id: string;
  name: string;
}

export interface BillView {
  id: string;
  description: string;
  amountCents: number;
  dueDate: string;
  status: BillStatus;
  /** Calculado: `status === 'pending' && dueDate < today`. Nunca armazenado. */
  isOverdue: boolean;
  category: BillCategoryRef | null;
  accountId: string | null;
  paidTransactionId: string | null;
  paidAt: Date | null;
  createdAt: Date;
  recurrenceId: string | null;
  autoPay: boolean;
  /** Parcela mensal de uma dívida (ver `dal/debts.ts`), se houver. */
  debtId: string | null;
  /** Conta gerada pelo fechamento de uma fatura de cartão (ver `dal/cardInvoices.ts`), se houver. */
  cardInvoiceId: string | null;
}

const billColumns = {
  id: bills.id,
  description: bills.description,
  amountCents: bills.amountCents,
  dueDate: bills.dueDate,
  status: bills.status,
  categoryId: bills.categoryId,
  categoryName: categories.name,
  accountId: bills.accountId,
  paidTransactionId: bills.paidTransactionId,
  paidAt: bills.paidAt,
  createdAt: bills.createdAt,
  recurrenceId: bills.recurrenceId,
  autoPay: bills.autoPay,
  debtId: bills.debtId,
  cardInvoiceId: bills.cardInvoiceId,
};

type BillRow = {
  id: string;
  description: string;
  amountCents: number;
  dueDate: string;
  status: BillStatus;
  categoryId: string | null;
  categoryName: string | null;
  accountId: string | null;
  paidTransactionId: string | null;
  paidAt: Date | null;
  createdAt: Date;
  recurrenceId: string | null;
  autoPay: boolean;
  debtId: string | null;
  cardInvoiceId: string | null;
};

function toBillView(r: BillRow, today: string): BillView {
  return {
    id: r.id,
    description: r.description,
    amountCents: r.amountCents,
    dueDate: r.dueDate,
    status: r.status,
    isOverdue: r.status === 'pending' && r.dueDate < today,
    category: r.categoryId && r.categoryName ? { id: r.categoryId, name: r.categoryName } : null,
    accountId: r.accountId,
    paidTransactionId: r.paidTransactionId,
    paidAt: r.paidAt,
    createdAt: r.createdAt,
    recurrenceId: r.recurrenceId,
    autoPay: r.autoPay,
    debtId: r.debtId,
    cardInvoiceId: r.cardInvoiceId,
  };
}

function billQuery(ctx: WalletContext) {
  return ctx.db
    .select(billColumns)
    .from(bills)
    .leftJoin(categories, and(eq(categories.id, bills.categoryId), eq(categories.walletId, bills.walletId)));
}

async function accountExistsInWallet(ctx: WalletContext, accountId: string): Promise<boolean> {
  const [row] = await ctx.db
    .select({ id: financialAccounts.id })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  return Boolean(row);
}

async function assertAccountBelongsToWallet(ctx: WalletContext, accountId: string): Promise<void> {
  if (!(await accountExistsInWallet(ctx, accountId))) throw new Error('Conta não encontrada.');
}

/**
 * Débito automático só em conta manual: conta sincronizada (Open Finance,
 * `provider<>'manual'`) só recebe lançamentos pelo sync, então a baixa
 * automática falharia (409 `account_synced`) todo dia no cron.
 */
async function assertAutoPayAccountNotSynced(ctx: WalletContext, accountId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ provider: financialAccounts.provider })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  if (row && row.provider !== 'manual') throw accountSyncedError();
}

async function assertCategoryBelongsToWallet(ctx: WalletContext, categoryId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)))
    .limit(1);
  if (!row) throw new Error('Categoria não encontrada.');
}

/**
 * Conta de origem válida para pagar uma fatura: existe na carteira, não é o
 * próprio cartão nem cartão/vale (`INVALID_SOURCE_ACCOUNT_TYPES`). Inválida ⇒
 * 422 `invalid_source_account` (todos os caminhos: API, PATCH /bills, UI).
 */
async function assertValidInvoiceSourceAccount(ctx: WalletContext, accountId: string, cardAccountId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ id: financialAccounts.id, type: financialAccounts.type })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  if (
    !row ||
    row.id === cardAccountId ||
    (INVALID_SOURCE_ACCOUNT_TYPES as readonly string[]).includes(row.type)
  ) {
    throw invalidSourceAccountError();
  }
}

/** Fatura de uma bill (o cartão é `card_invoices.account_id`). */
async function invoiceCardAccountId(ctx: WalletContext, invoiceId: string): Promise<string> {
  const [row] = await ctx.db
    .select({ accountId: cardInvoices.accountId })
    .from(cardInvoices)
    .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, invoiceId)))
    .limit(1);
  if (!row) throw new Error('Fatura não encontrada.');
  return row.accountId;
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

export interface ListBillsFilter {
  /** `pending` (default) | `paid` | `canceled` | `overdue` (pendente e vencida) | `all`. */
  status?: BillStatus | 'overdue' | 'all';
  /** Hoje em `America/Sao_Paulo` (YYYY-MM-DD) — quem chama calcula, para não acoplar fuso aqui. */
  today: string;
  /** Vencimento até esta data (inclusive) — ex.: "próximos N dias" já resolvido pelo chamador. */
  dueUntil?: string;
  /** Vencimento a partir desta data (inclusive) — ex.: visão mês a mês (`/contas-a-pagar`). */
  dueFrom?: string;
  limit?: number;
}

/** Lista contas a pagar da carteira, filtradas por status e/ou vencimento. */
export async function listBills(ctx: WalletContext, filter: ListBillsFilter): Promise<BillView[]> {
  const status = filter.status ?? 'pending';
  const statusFilter =
    status === 'all'
      ? undefined
      : status === 'overdue'
        ? and(eq(bills.status, 'pending'), lt(bills.dueDate, filter.today))
        : eq(bills.status, status);

  const rows = await billQuery(ctx)
    .where(
      and(
        eq(bills.walletId, ctx.walletId),
        statusFilter,
        filter.dueUntil ? lte(bills.dueDate, filter.dueUntil) : undefined,
        filter.dueFrom ? gte(bills.dueDate, filter.dueFrom) : undefined,
      ),
    )
    .orderBy(asc(bills.dueDate), asc(bills.createdAt))
    .limit(Math.min(Math.max(filter.limit ?? 100, 1), 200));
  return rows.map((r) => toBillView(r, filter.today));
}

/** Busca uma conta a pagar da carteira por id; `null` se não existir/for de outra carteira. */
export async function getBill(ctx: WalletContext, id: string, today: string): Promise<BillView | null> {
  const [row] = await billQuery(ctx)
    .where(and(eq(bills.id, id), eq(bills.walletId, ctx.walletId)))
    .limit(1);
  return row ? toBillView(row, today) : null;
}

/**
 * Totais de contas a pagar pendentes para `GET /api/v1/resumo` (e para o
 * dashboard): soma/contagem das que vencem no período `[from, to]`, e das
 * já vencidas até `today` (independente do período). Função única — quem
 * precisar desses números importa daqui, sem repetir a query.
 */
export interface BillTotals {
  pendingCents: number;
  pendingCount: number;
  overdueCents: number;
  overdueCount: number;
}

export async function getBillTotals(
  ctx: WalletContext,
  params: { from: string; to: string; today: string },
): Promise<BillTotals> {
  const [pending] = await ctx.db
    .select({
      total: sql<string>`coalesce(sum(${bills.amountCents}), 0)`,
      count: sql<number>`count(*)::int`,
    })
    .from(bills)
    .where(
      and(
        eq(bills.walletId, ctx.walletId),
        eq(bills.status, 'pending'),
        gte(bills.dueDate, params.from),
        lte(bills.dueDate, params.to),
      ),
    );
  const [overdue] = await ctx.db
    .select({
      total: sql<string>`coalesce(sum(${bills.amountCents}), 0)`,
      count: sql<number>`count(*)::int`,
    })
    .from(bills)
    .where(and(eq(bills.walletId, ctx.walletId), eq(bills.status, 'pending'), lt(bills.dueDate, params.today)));

  return {
    pendingCents: Number(pending?.total ?? 0),
    pendingCount: Number(pending?.count ?? 0),
    overdueCents: Number(overdue?.total ?? 0),
    overdueCount: Number(overdue?.count ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Criação e edição
// ---------------------------------------------------------------------------

export interface NewBillInput {
  description: string;
  amountCents: number;
  dueDate: string;
  categoryId?: string | null;
  accountId?: string | null;
  recurrenceId?: string | null;
  /** Débito automático — exige `accountId` (ver nota no schema). */
  autoPay?: boolean;
}

/** Cria uma conta a pagar (`status = 'pending'`). */
export async function createBill(ctx: WalletContext, input: NewBillInput): Promise<Bill> {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error('O valor da conta precisa ser maior que zero.');
  }
  if (input.categoryId) await assertCategoryBelongsToWallet(ctx, input.categoryId);
  if (input.accountId) await assertAccountBelongsToWallet(ctx, input.accountId);
  if (input.autoPay && !input.accountId) {
    throw new Error('Pix automático exige uma conta definida para a baixa.');
  }
  if (input.autoPay && input.accountId) await assertAutoPayAccountNotSynced(ctx, input.accountId);

  const [row] = await ctx.db
    .insert(bills)
    .values({
      walletId: ctx.walletId,
      createdByUserId: ctx.userId,
      description: input.description,
      amountCents: input.amountCents,
      dueDate: input.dueDate,
      categoryId: input.categoryId ?? null,
      accountId: input.accountId ?? null,
      recurrenceId: input.recurrenceId ?? null,
      autoPay: input.autoPay ?? false,
    })
    .returning();
  if (!row) throw new Error('Falha ao criar a conta a pagar.');
  return row;
}

export type BillRecurrenceFrequency = (typeof billRecurrences.$inferSelect)['frequency'];

/** Soma uma ocorrência da frequência à data (só `monthly` por enquanto — ver `recurrence.frequency` na API). */
function nextDueDate(dueDate: string, frequency: BillRecurrenceFrequency): string {
  if (frequency === 'weekly') return addToIsoDate(dueDate, { days: 7 });
  if (frequency === 'yearly') return addToIsoDate(dueDate, { years: 1 });
  return addToIsoDate(dueDate, { months: 1 });
}

export interface NewRecurringBillInput extends NewBillInput {
  recurrence: { frequency: BillRecurrenceFrequency; occurrences?: number };
}

export interface CreatedRecurringBill {
  first: Bill;
  recurrenceId: string;
  occurrencesCreated: number;
}

/**
 * Cria a série de uma conta recorrente (`recurrence` em `POST /api/v1/bills`).
 * Com `occurrences`, cria todas as contas da série de uma vez (vencimentos
 * sucessivos a partir de `dueDate`). Sem `occurrences`, cria só a primeira —
 * a próxima é gerada ao pagar a atual (ver `markBillStatus`).
 */
export async function createRecurringBill(
  ctx: WalletContext,
  input: NewRecurringBillInput,
): Promise<CreatedRecurringBill> {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error('O valor da conta precisa ser maior que zero.');
  }
  if (input.categoryId) await assertCategoryBelongsToWallet(ctx, input.categoryId);
  if (input.accountId) await assertAccountBelongsToWallet(ctx, input.accountId);

  const occurrences = input.recurrence.occurrences;

  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const [recurrence] = await tx
      .insert(billRecurrences)
      .values({
        walletId: ctx.walletId,
        frequency: input.recurrence.frequency,
        occurrences: occurrences ?? null,
      })
      .returning();
    if (!recurrence) throw new Error('Falha ao criar a recorrência.');

    const count = occurrences && occurrences > 1 ? occurrences : 1;
    let dueDate = input.dueDate;
    let first: Bill | undefined;
    for (let i = 0; i < count; i += 1) {
      const row = await createBill(txCtx, { ...input, dueDate, recurrenceId: recurrence.id });
      if (i === 0) first = row;
      dueDate = nextDueDate(dueDate, input.recurrence.frequency);
    }
    if (!first) throw new Error('Falha ao criar a conta a pagar.');
    return { first, recurrenceId: recurrence.id, occurrencesCreated: count };
  });
}

export interface BillPatch {
  description?: string;
  amountCents?: number;
  dueDate?: string;
  categoryId?: string | null;
  accountId?: string | null;
  autoPay?: boolean;
}

/**
 * Edita os campos de uma conta a pagar ainda pendente. Lança se não
 * existir/já estiver paga/cancelada.
 *
 * Conta de fatura de cartão (`card_invoice_id`): valor, vencimento e débito
 * automático são gerenciados pela fatura (409 `managed_by_invoice`); só
 * descrição, categoria e a conta de origem SUGERIDA podem mudar — esta
 * validada (422 `invalid_source_account`). Vale para todo chamador (API,
 * Server Action, metas/dívidas).
 */
export async function updateBill(ctx: WalletContext, id: string, patch: BillPatch): Promise<Bill> {
  if (patch.amountCents !== undefined && (!Number.isSafeInteger(patch.amountCents) || patch.amountCents <= 0)) {
    throw new Error('O valor da conta precisa ser maior que zero.');
  }
  if (patch.categoryId) await assertCategoryBelongsToWallet(ctx, patch.categoryId);
  if (patch.accountId) await assertAccountBelongsToWallet(ctx, patch.accountId);

  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    // Ordem de travas (ver `dal/cardInvoiceCore.ts`): lê a bill sem trava,
    // trava a fatura (se houver) e só então trava e revalida a bill.
    const [preview] = await tx
      .select({ cardInvoiceId: bills.cardInvoiceId })
      .from(bills)
      .where(and(eq(bills.id, id), eq(bills.walletId, ctx.walletId)))
      .limit(1);
    if (!preview) throw new Error('Conta a pagar não encontrada.');
    if (preview.cardInvoiceId) await lockInvoice(txCtx, preview.cardInvoiceId);

    const [current] = await tx
      .select()
      .from(bills)
      .where(and(eq(bills.id, id), eq(bills.walletId, ctx.walletId)))
      .for('update')
      .limit(1);
    if (!current) throw new Error('Conta a pagar não encontrada.');
    if (current.cardInvoiceId !== preview.cardInvoiceId) throw new Error('Conta a pagar mudou. Tente novamente.');
    if (current.status !== 'pending') throw new Error('Só é possível editar uma conta pendente.');

    if (current.cardInvoiceId) {
      if (patch.amountCents !== undefined || patch.dueDate !== undefined || patch.autoPay === true) {
        throw managedByInvoiceError();
      }
      if (patch.accountId) {
        await assertValidInvoiceSourceAccount(txCtx, patch.accountId, await invoiceCardAccountId(txCtx, current.cardInvoiceId));
      }
    }

    const resolvedAutoPay = patch.autoPay ?? current.autoPay;
    const resolvedAccountId = patch.accountId !== undefined ? patch.accountId : current.accountId;
    if (resolvedAutoPay && !resolvedAccountId) {
      throw new Error('Pix automático exige uma conta definida para a baixa.');
    }
    // Só quando o patch liga o débito automático ou troca a conta: editar a
    // descrição de uma conta legada (débito automático numa conta vinculada
    // depois) continua possível — a vinculação já exige resolver essas.
    if (resolvedAutoPay && resolvedAccountId && (patch.autoPay === true || patch.accountId !== undefined)) {
      await assertAutoPayAccountNotSynced(txCtx, resolvedAccountId);
    }

    const values: Partial<typeof bills.$inferInsert> = {};
    if (patch.description !== undefined) values.description = patch.description;
    if (patch.amountCents !== undefined) values.amountCents = patch.amountCents;
    if (patch.dueDate !== undefined) values.dueDate = patch.dueDate;
    if (patch.categoryId !== undefined) values.categoryId = patch.categoryId;
    if (patch.accountId !== undefined) values.accountId = patch.accountId;
    if (patch.autoPay !== undefined) values.autoPay = patch.autoPay;

    const [row] = await tx
      .update(bills)
      .set(values)
      .where(and(eq(bills.id, id), eq(bills.walletId, ctx.walletId)))
      .returning();
    if (!row) throw new Error('Conta a pagar não encontrada.');
    return row;
  });
}

// ---------------------------------------------------------------------------
// Marcar como paga / cancelar
// ---------------------------------------------------------------------------

export type EditBillAmountResult =
  | { outcome: 'not_found' }
  | { outcome: 'conflict'; currentStatus: BillStatus }
  | { outcome: 'updated'; bill: BillView };

/**
 * Edita o valor de uma conta pendente. Se for parcela de dívida (`debtId`),
 * edita a política mensal da dívida (`updateDebt` com `monthlyAmountCents`)
 * em vez da bill diretamente — recalcula o prazo/plano a partir do saldo
 * devedor atual e ajusta esta parcela pendente com o valor novo (mesmo
 * caminho da tela de Dívidas). Usada pela Server Action e pela API v1.
 */
export async function editBillAmount(ctx: WalletContext, billId: string, amountCents: number): Promise<EditBillAmountResult> {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const bill = await getBill(ctx, billId, today);
  if (!bill) return { outcome: 'not_found' };
  if (bill.status !== 'pending') return { outcome: 'conflict', currentStatus: bill.status };
  // Valor de conta de fatura = total da fatura (recalculado pelos lançamentos).
  if (bill.cardInvoiceId) throw managedByInvoiceError();

  if (bill.debtId) {
    await updateDebt(ctx, bill.debtId, { monthlyAmountCents: amountCents });
  } else {
    await updateBill(ctx, billId, { amountCents });
  }
  const updated = await getBill(ctx, billId, today);
  if (!updated) return { outcome: 'not_found' };
  return { outcome: 'updated', bill: updated };
}

export type BillUpdateResult =
  | { outcome: 'not_found' }
  | { outcome: 'conflict'; currentStatus: BillStatus }
  | { outcome: 'account_not_found' }
  | { outcome: 'updated' | 'unchanged'; bill: BillView };

/**
 * Marca uma conta como paga (cria o lançamento real via `createTransaction`,
 * linkando em `paid_transaction_id`) ou cancela. Idempotente: repetir "paid"
 * numa conta já paga devolve o mesmo lançamento (`unchanged`), sem criar
 * outro — reforçado pelo UNIQUE de `external_id` (`bill-paid:<id>`), que
 * barra corrida entre duas requisições/cliques simultâneos.
 *
 * Conta de fatura de cartão (`card_invoice_id`): pagar cria uma
 * TRANSFERÊNCIA origem → cartão (ver `payInvoiceBill`); cancelar ⇒ 409
 * `managed_by_invoice`.
 */
export async function markBillStatus(
  ctx: WalletContext,
  billId: string,
  change: { status: 'paid'; paidDate: string; accountId?: string } | { status: 'canceled' },
  today: string,
): Promise<BillUpdateResult> {
  // Conta de fatura de cartão: cancelar é proibido (a fatura gerencia a
  // conta — reabra a fatura); pagar é uma TRANSFERÊNCIA (ver `payInvoiceBill`).
  const [preview] = await ctx.db
    .select({ cardInvoiceId: bills.cardInvoiceId })
    .from(bills)
    .where(and(eq(bills.id, billId), eq(bills.walletId, ctx.walletId)))
    .limit(1);
  if (preview?.cardInvoiceId && change.status === 'canceled') throw managedByInvoiceError();

  const result =
    preview?.cardInvoiceId && change.status === 'paid'
      ? await payInvoiceBill(ctx, billId, preview.cardInvoiceId, change, today)
      : await markRegularBillStatus(ctx, billId, change, today);

  // Notificação push: só uma baixa efetiva (`updated` + `paid`), já
  // commitada. `unchanged` (repetição idempotente), cancelamento e conflito
  // não notificam. Em `autoPayDueBills` o contexto chega suprimido.
  if (result.outcome === 'updated' && change.status === 'paid' && result.bill.paidTransactionId) {
    recordNotificationEvent(ctx, {
      kind: 'bill_paid',
      walletId: ctx.walletId,
      actorId: ctx.userId,
      billId: result.bill.id,
      paidTransactionId: result.bill.paidTransactionId,
      amountCents: result.bill.amountCents,
      description: result.bill.description,
    });
  }

  // Recarrega com o nome da categoria (fora da transação).
  if (result.outcome === 'updated' || result.outcome === 'unchanged') {
    const fresh = await getBill(ctx, billId, today);
    if (fresh) return { outcome: result.outcome, bill: fresh };
  }
  return result;
}

/** Caminho original de `markBillStatus` (conta que não é de fatura de cartão, ou cancelamento). */
async function markRegularBillStatus(
  ctx: WalletContext,
  billId: string,
  change: { status: 'paid'; paidDate: string; accountId?: string } | { status: 'canceled' },
  today: string,
): Promise<BillUpdateResult> {
  return ctx.db.transaction(async (tx): Promise<BillUpdateResult> => {
    // `suppressNotificationEvents`: o `createTransaction` interno NÃO registra
    // "lançamento criado" — a baixa vira um único evento `bill_paid`,
    // registrado abaixo só depois que esta transação commitou (um rollback
    // aqui dentro, ex.: falha ao gerar a próxima parcela, gera 0 eventos).
    const txCtx: WalletContext = { ...ctx, db: tx, suppressNotificationEvents: true };
    const [bill] = await tx
      .select()
      .from(bills)
      .where(and(eq(bills.id, billId), eq(bills.walletId, ctx.walletId)))
      .for('update')
      .limit(1);
    if (!bill) return { outcome: 'not_found' };

    if (change.status === 'canceled') {
      if (bill.status === 'canceled') return { outcome: 'unchanged', bill: toBillView({ ...bill, categoryName: null }, today) };
      if (bill.status === 'paid') return { outcome: 'conflict', currentStatus: bill.status };
      await tx.update(bills).set({ status: 'canceled' }).where(and(eq(bills.id, bill.id), eq(bills.walletId, ctx.walletId)));
      return { outcome: 'updated', bill: toBillView({ ...bill, status: 'canceled', categoryName: null }, today) };
    }

    if (bill.status === 'paid') return { outcome: 'unchanged', bill: toBillView({ ...bill, categoryName: null }, today) };
    if (bill.status === 'canceled') return { outcome: 'conflict', currentStatus: bill.status };

    let accountId = bill.accountId ?? undefined;
    if (change.accountId) {
      if (!(await accountExistsInWallet(txCtx, change.accountId))) return { outcome: 'account_not_found' };
      accountId = change.accountId;
    }

    const input: NewTransactionInput = {
      type: 'expense',
      amountCents: bill.amountCents,
      occurredOn: change.paidDate,
      description: bill.description,
      categoryId: bill.categoryId,
      source: 'whatsapp',
      apiKeyId: ctx.apiKeyId ?? null,
      externalId: `bill-paid:${bill.id}`,
      ...(accountId ? { accountId } : {}),
    };
    // Caminho interno: sem checagem de tipo da categoria (legado; ver createTransaction).
    const created = await createTransaction(txCtx, input, { skipCategoryKindCheck: true });
    const paidAt = new Date();
    await tx
      .update(bills)
      .set({ status: 'paid', paidTransactionId: created.id, paidAt, ...(accountId ? { accountId } : {}) })
      .where(and(eq(bills.id, bill.id), eq(bills.walletId, ctx.walletId)));

    // Parcela de dívida (ver `dal/debts.ts`): a próxima tem valor RECALCULADO
    // a partir do saldo devedor novo, nunca copiado da atual — é esse clamp
    // ao saldo que faz o prazo encurtar/estender sozinho (modo `reduce_term`).
    if (bill.debtId) {
      const [debt] = await tx.select().from(debts).where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, bill.debtId))).limit(1);
      if (debt) {
        const paidRows = await tx
          .select({ type: transactions.type, amountCents: transactions.amountCents })
          .from(transactions)
          .where(
            and(
              eq(transactions.walletId, ctx.walletId),
              eq(transactions.categoryId, debt.categoryId),
              sql`${transactions.deletedAt} is null`,
            ),
          );
        const paid = paidRows.reduce(
          (sum, r) => sum + (r.type === 'income' ? -r.amountCents : r.type === 'expense' ? r.amountCents : 0),
          0,
        );
        const remaining = Math.max(0, debt.totalAmountCents - paid);
        if (remaining <= 0) {
          await tx.update(debts).set({ status: 'paid_off' }).where(eq(debts.id, debt.id));
        } else {
          const nextDue = nextDebtDueDate(bill.dueDate, debt.dueDay);
          await tx.insert(bills).values({
            walletId: ctx.walletId,
            createdByUserId: bill.createdByUserId,
            description: bill.description,
            amountCents: installmentAmountFor(debt, nextDue, remaining),
            dueDate: nextDue,
            categoryId: bill.categoryId,
            // Conta ATUAL da dívida (não a conta usada para pagar a parcela
            // anterior) — nunca uma cópia que fica desatualizada se a dívida
            // for vinculada/trocada de conta depois.
            accountId: debt.accountId,
            debtId: debt.id,
          });
        }
      }
    }

    // Série sem fim (ver `createRecurringBill`): paga a atual, gera a próxima.
    if (bill.recurrenceId) {
      const [recurrence] = await tx
        .select()
        .from(billRecurrences)
        .where(and(eq(billRecurrences.id, bill.recurrenceId), eq(billRecurrences.walletId, ctx.walletId)))
        .limit(1);
      if (recurrence && recurrence.occurrences === null) {
        await tx.insert(bills).values({
          walletId: ctx.walletId,
          createdByUserId: bill.createdByUserId,
          description: bill.description,
          amountCents: bill.amountCents,
          dueDate: nextDueDate(bill.dueDate, recurrence.frequency),
          categoryId: bill.categoryId,
          accountId: accountId ?? null,
          recurrenceId: recurrence.id,
        });
      }
    }

    return {
      outcome: 'updated',
      bill: toBillView(
        { ...bill, status: 'paid', paidTransactionId: created.id, paidAt, accountId: accountId ?? null, categoryName: null },
        today,
      ),
    };
  });
}

/**
 * Baixa de uma conta de fatura de cartão: cria uma TRANSFERÊNCIA (conta de
 * origem → cartão), nunca uma despesa — as compras da fatura já contaram como
 * despesa na data da compra. A perna de SAÍDA vira `paid_transaction_id` e
 * leva a chave de idempotência `invoice-paid:<faturaId>` (UNIQUE barra retry
 * concorrente). Ordem de travas: fatura (FOR UPDATE) → bill (FOR UPDATE,
 * revalidada). Conta de origem = `accountId` informado ou a sugerida na bill;
 * sem origem válida ⇒ 422 `invalid_source_account`.
 */
async function payInvoiceBill(
  ctx: WalletContext,
  billId: string,
  invoiceId: string,
  change: { status: 'paid'; paidDate: string; accountId?: string },
  today: string,
): Promise<BillUpdateResult> {
  return ctx.db.transaction(async (tx): Promise<BillUpdateResult> => {
    const txCtx: WalletContext = { ...ctx, db: tx, suppressNotificationEvents: true };
    const invoice = await lockInvoice(txCtx, invoiceId);
    if (!invoice) return { outcome: 'not_found' };

    const [bill] = await tx
      .select()
      .from(bills)
      .where(and(eq(bills.id, billId), eq(bills.walletId, ctx.walletId)))
      .for('update')
      .limit(1);
    if (!bill) return { outcome: 'not_found' };
    if (bill.cardInvoiceId !== invoiceId) throw new Error('Conta a pagar mudou. Tente novamente.');
    if (bill.status === 'paid') return { outcome: 'unchanged', bill: toBillView({ ...bill, categoryName: null }, today) };
    if (bill.status === 'canceled') return { outcome: 'conflict', currentStatus: bill.status };

    let sourceAccountId = bill.accountId;
    if (change.accountId) {
      if (!(await accountExistsInWallet(txCtx, change.accountId))) return { outcome: 'account_not_found' };
      sourceAccountId = change.accountId;
    }
    if (!sourceAccountId) throw invalidSourceAccountError();
    await assertValidInvoiceSourceAccount(txCtx, sourceAccountId, invoice.accountId);

    const transfer = await createTransfer(txCtx, {
      fromAccountId: sourceAccountId,
      toAccountId: invoice.accountId,
      amountCents: bill.amountCents,
      occurredOn: change.paidDate,
      description: bill.description,
      // Convenção do projeto: com chave de API (assistente) = 'whatsapp'; UI = 'manual'.
      source: ctx.apiKeyId ? 'whatsapp' : 'manual',
      externalId: `invoice-paid:${invoice.id}`,
      apiKeyId: ctx.apiKeyId ?? null,
    });
    const paidAt = new Date();
    await tx
      .update(bills)
      .set({ status: 'paid', paidTransactionId: transfer.from.transactionId, paidAt, accountId: sourceAccountId })
      .where(and(eq(bills.id, bill.id), eq(bills.walletId, ctx.walletId)));
    await tx
      .update(cardInvoices)
      .set({ status: 'paid', paidAt })
      .where(and(eq(cardInvoices.id, invoice.id), eq(cardInvoices.walletId, ctx.walletId)));

    return {
      outcome: 'updated',
      bill: toBillView(
        {
          ...bill,
          status: 'paid',
          paidTransactionId: transfer.from.transactionId,
          paidAt,
          accountId: sourceAccountId,
          categoryName: null,
        },
        today,
      ),
    };
  });
}

/** Cancela uma conta pendente. Açúcar sobre `markBillStatus`. */
export async function cancelBill(ctx: WalletContext, billId: string, today: string): Promise<BillUpdateResult> {
  return markBillStatus(ctx, billId, { status: 'canceled' }, today);
}

export type HardDeleteBillResult = { outcome: 'not_found' } | { outcome: 'linked'; linkedCount: number } | { outcome: 'deleted' };

/**
 * Exclusão definitiva (`?force=true` na API). Uma conta paga tem um
 * lançamento vinculado (`paid_transaction_id`) — recusa; apague o lançamento
 * primeiro (`DELETE /api/v1/lancamentos/{id}`). Pendente ou cancelada:
 * remove a linha do banco (nada referencia `bills.id`, então é seguro).
 */
export async function hardDeleteBill(ctx: WalletContext, billId: string): Promise<HardDeleteBillResult> {
  return ctx.db.transaction(async (tx): Promise<HardDeleteBillResult> => {
    const [bill] = await tx
      .select()
      .from(bills)
      .where(and(eq(bills.id, billId), eq(bills.walletId, ctx.walletId)))
      .for('update')
      .limit(1);
    if (!bill) return { outcome: 'not_found' };
    if (bill.cardInvoiceId) throw managedByInvoiceError();
    if (bill.status === 'paid' || bill.paidTransactionId) return { outcome: 'linked', linkedCount: 1 };

    await tx.delete(bills).where(and(eq(bills.id, billId), eq(bills.walletId, ctx.walletId)));
    return { outcome: 'deleted' };
  });
}

/**
 * Cancela todas as contas ainda pendentes de uma série (`recurrence_id`) —
 * as já pagas ou canceladas não são tocadas. Retorna quantas foram canceladas.
 */
export async function cancelBillSeries(ctx: WalletContext, recurrenceId: string): Promise<number> {
  const rows = await ctx.db
    .update(bills)
    .set({ status: 'canceled' })
    .where(and(eq(bills.walletId, ctx.walletId), eq(bills.recurrenceId, recurrenceId), eq(bills.status, 'pending')))
    .returning({ id: bills.id });
  return rows.length;
}

// ---------------------------------------------------------------------------
// Baixa automática (pix automático — ver nota em `schema/bills.ts`)
// ---------------------------------------------------------------------------

/**
 * Paga sozinha toda conta pendente com `auto_pay = true` cujo vencimento já
 * chegou (`due_date <= today`), via `markBillStatus` (mesmo caminho da baixa
 * manual, então gera o lançamento normal e, se for parcela de dívida, a
 * próxima parcela também). Chamada pelo cron diário e pelo fallback do
 * layout, junto com `materializeDueRecurring` — idempotente pelo mesmo
 * UNIQUE de `external_id` que a baixa manual já usa.
 */
export async function autoPayDueBills(ctx: WalletContext, today: string): Promise<{ paid: number }> {
  const due = await ctx.db
    .select({ id: bills.id, createdByUserId: bills.createdByUserId })
    .from(bills)
    .where(
      and(
        eq(bills.walletId, ctx.walletId),
        eq(bills.status, 'pending'),
        eq(bills.autoPay, true),
        lte(bills.dueDate, today),
        // Conta de fatura nunca entra na baixa automática (ver `payInvoiceBill`).
        isNull(bills.cardInvoiceId),
      ),
    );

  let paid = 0;
  for (const row of due) {
    // Autor do lançamento = quem criou a conta (mesma regra de atribuição
    // de `materializeDueRecurring`), nunca o `ctx.userId` de quem/o que
    // disparou a baixa (cron global não tem usuário real; o fallback do
    // layout seria quem só visitou a página).
    // `suppressNotificationEvents`: baixa automática não notifica
    // individualmente — a contagem (`paid`) sobe pelo retorno e vira um único
    // evento `recurring_batch` por carteira no orquestrador do lote.
    const billCtx: WalletContext = { ...ctx, userId: row.createdByUserId, suppressNotificationEvents: true };
    try {
      const result = await markBillStatus(billCtx, row.id, { status: 'paid', paidDate: today }, today);
      if (result.outcome === 'updated') paid++;
    } catch (error) {
      // Conta de débito automático virou sincronizada (Open Finance): pula SÓ
      // esta conta a pagar (fica pendente) e segue com as demais da carteira.
      if (error instanceof PluggyError && error.code === 'account_synced') {
        logger.warn({ event: 'bill_autopay_skipped_synced_account', walletId: ctx.walletId });
        continue;
      }
      throw error;
    }
  }
  return { paid };
}
