import 'server-only';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import { invoiceCycleFor } from '@/lib/dates';
import {
  bills,
  cardInvoices,
  categories,
  financialAccounts,
  recurringRules,
  transactions,
} from '@/server/db/schema';
import { logger } from '@/server/security/logger';
import { getAccount, getDefaultAccount } from './accounts';
import { getBill, markBillStatus, type BillView } from './bills';
import {
  addDaysIso,
  CardInvoiceError,
  carryCreditToNextInvoice,
  ensureInvoiceForDate,
  getOrCreateNextInvoice,
  INVALID_SOURCE_ACCOUNT_TYPES,
  insertInvoiceIfMissing,
  invoiceTotalCents,
  isCycleActive,
  loadCardCycleAccount,
  lockInvoice,
  relinkCardInvoiceTransactions,
  sumInvoiceTransactions,
  type CardCycleAccount,
  type CardInvoice,
  type CardInvoiceStatus,
} from './cardInvoiceCore';
import { recordNotificationEvent, type NotificationEvent, type WalletContext } from './context';
import { listWalletMemberUsers } from './walletMembership';

/**
 * Ciclo de fatura de cartão — operações de alto nível usadas pela API v1
 * (`/api/v1/faturas*`) e pelo cron/fallback de recorrentes
 * (.omc/specs/spec-fatura-cartao.md). Primitivas (travas, criação de
 * fatura, recálculo) ficam em `dal/cardInvoiceCore.ts`.
 *
 * Modelo: compra no cartão continua sendo DESPESA (conta no orçamento na
 * data da compra). Fechar a fatura cria uma `bills` ligada a ela
 * (`bills.card_invoice_id`); pagar essa bill é uma TRANSFERÊNCIA (origem →
 * cartão), nunca despesa — sem contagem dupla. v1: só pagamento integral.
 *
 * Ativação é OPT-IN por cartão (`activateCardCycle`): a migração não liga o
 * ciclo em cartão nenhum.
 */

export { CardInvoiceError } from './cardInvoiceCore';
export type { CardInvoiceStatus } from './cardInvoiceCore';

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

export interface CardInvoiceBillRef {
  id: string;
  status: BillView['status'];
  amountCents: number;
  /** Conta de origem sugerida (nunca o cartão). */
  accountId: string | null;
  paidTransactionId: string | null;
}

export interface CardInvoiceView {
  id: string;
  accountId: string;
  accountName: string;
  referenceMonth: string;
  periodStart: string;
  /** Exclusivo. */
  closingDate: string;
  dueDate: string;
  status: CardInvoiceStatus;
  carriedBalanceCents: number;
  expenseCents: number;
  incomeCents: number;
  /** `carried + despesas − receitas` (sempre calculado). */
  totalCents: number;
  transactionCount: number;
  closedTotalCents: number | null;
  closedAt: Date | null;
  closedByUserId: string | null;
  paidAt: Date | null;
  bill: CardInvoiceBillRef | null;
}

async function toViews(
  ctx: WalletContext,
  rows: Array<CardInvoice & { accountName: string }>,
): Promise<CardInvoiceView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [sums, billRows] = await Promise.all([
    sumInvoiceTransactions(ctx, ids),
    ctx.db
      .select({
        id: bills.id,
        cardInvoiceId: bills.cardInvoiceId,
        status: bills.status,
        amountCents: bills.amountCents,
        accountId: bills.accountId,
        paidTransactionId: bills.paidTransactionId,
      })
      .from(bills)
      .where(and(eq(bills.walletId, ctx.walletId), inArray(bills.cardInvoiceId, ids))),
  ]);
  const billBy = new Map(billRows.map((b) => [b.cardInvoiceId, b]));
  return rows.map((r) => {
    const s = sums.get(r.id);
    const expenseCents = s?.expenseCents ?? 0;
    const incomeCents = s?.incomeCents ?? 0;
    const bill = billBy.get(r.id);
    return {
      id: r.id,
      accountId: r.accountId,
      accountName: r.accountName,
      referenceMonth: r.referenceMonth,
      periodStart: r.periodStart,
      closingDate: r.closingDate,
      dueDate: r.dueDate,
      status: r.status,
      carriedBalanceCents: r.carriedBalanceCents,
      expenseCents,
      incomeCents,
      totalCents: r.carriedBalanceCents + expenseCents - incomeCents,
      transactionCount: s?.transactionCount ?? 0,
      closedTotalCents: r.closedTotalCents,
      closedAt: r.closedAt,
      closedByUserId: r.closedByUserId,
      paidAt: r.paidAt,
      bill: bill
        ? {
            id: bill.id,
            status: bill.status,
            amountCents: bill.amountCents,
            accountId: bill.accountId,
            paidTransactionId: bill.paidTransactionId,
          }
        : null,
    };
  });
}

function invoiceSelect(ctx: WalletContext) {
  return ctx.db
    .select({
      id: cardInvoices.id,
      walletId: cardInvoices.walletId,
      accountId: cardInvoices.accountId,
      referenceMonth: cardInvoices.referenceMonth,
      periodStart: cardInvoices.periodStart,
      closingDate: cardInvoices.closingDate,
      dueDate: cardInvoices.dueDate,
      status: cardInvoices.status,
      carriedBalanceCents: cardInvoices.carriedBalanceCents,
      closedTotalCents: cardInvoices.closedTotalCents,
      closedAt: cardInvoices.closedAt,
      closedByUserId: cardInvoices.closedByUserId,
      paidAt: cardInvoices.paidAt,
      createdAt: cardInvoices.createdAt,
      updatedAt: cardInvoices.updatedAt,
      accountName: financialAccounts.name,
    })
    .from(cardInvoices)
    .innerJoin(
      financialAccounts,
      and(
        eq(financialAccounts.id, cardInvoices.accountId),
        eq(financialAccounts.walletId, cardInvoices.walletId),
      ),
    );
}

/** Cartão (não arquivado) por id ou nome (case-insensitive); `null` se não existir. */
export async function findInvoiceAccount(
  ctx: WalletContext,
  by: { id: string } | { name: string },
): Promise<CardCycleAccount | null> {
  const match =
    'id' in by
      ? eq(financialAccounts.id, by.id)
      : eq(sql`lower(${financialAccounts.name})`, by.name.trim().toLowerCase());
  const [row] = await ctx.db
    .select({
      id: financialAccounts.id,
      name: financialAccounts.name,
      type: financialAccounts.type,
      closingDay: financialAccounts.closingDay,
      dueDay: financialAccounts.dueDay,
      cardInvoicesStartedOn: financialAccounts.cardInvoicesStartedOn,
    })
    .from(financialAccounts)
    .where(
      and(
        match,
        eq(financialAccounts.walletId, ctx.walletId),
        isNull(financialAccounts.archivedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Cartões de crédito não arquivados da carteira (com ou sem ciclo ativo). */
export async function listCreditCards(ctx: WalletContext): Promise<CardCycleAccount[]> {
  return ctx.db
    .select({
      id: financialAccounts.id,
      name: financialAccounts.name,
      type: financialAccounts.type,
      closingDay: financialAccounts.closingDay,
      dueDay: financialAccounts.dueDay,
      cardInvoicesStartedOn: financialAccounts.cardInvoicesStartedOn,
    })
    .from(financialAccounts)
    .where(
      and(
        eq(financialAccounts.walletId, ctx.walletId),
        eq(financialAccounts.type, 'credit_card'),
        isNull(financialAccounts.archivedAt),
      ),
    )
    .orderBy(asc(financialAccounts.name));
}

export interface ListCardInvoicesFilter {
  accountId?: string;
  status?: CardInvoiceStatus | 'all';
  limit?: number;
}

/** Faturas da carteira, mais recentes primeiro. */
export async function listCardInvoices(
  ctx: WalletContext,
  filter: ListCardInvoicesFilter = {},
): Promise<CardInvoiceView[]> {
  const rows = await invoiceSelect(ctx)
    .where(
      and(
        eq(cardInvoices.walletId, ctx.walletId),
        filter.accountId ? eq(cardInvoices.accountId, filter.accountId) : undefined,
        filter.status && filter.status !== 'all'
          ? eq(cardInvoices.status, filter.status)
          : undefined,
      ),
    )
    .orderBy(desc(cardInvoices.periodStart), asc(financialAccounts.name))
    .limit(Math.min(Math.max(filter.limit ?? 24, 1), 100));
  return toViews(ctx, rows);
}

export async function getCardInvoiceView(
  ctx: WalletContext,
  invoiceId: string,
): Promise<CardInvoiceView | null> {
  const rows = await invoiceSelect(ctx)
    .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, invoiceId)))
    .limit(1);
  const [view] = await toViews(ctx, rows);
  return view ?? null;
}

/** Contas a pagar de fatura de cartão ainda pendentes (badge "Contas a pagar" do menu). */
export async function countPendingCardInvoiceBills(ctx: WalletContext): Promise<number> {
  const [row] = await ctx.db
    .select({ count: sql<number>`count(*)::int` })
    .from(bills)
    .where(
      and(
        eq(bills.walletId, ctx.walletId),
        isNotNull(bills.cardInvoiceId),
        eq(bills.status, 'pending'),
      ),
    );
  return Number(row?.count ?? 0);
}

export interface CardInvoiceTransaction {
  id: string;
  type: 'expense' | 'income';
  amountCents: number;
  description: string;
  occurredOn: string;
  category: { id: string; name: string } | null;
}

/** Lançamentos ligados à fatura (não excluídos), em ordem de data. */
export async function listCardInvoiceTransactions(
  ctx: WalletContext,
  invoiceId: string,
): Promise<CardInvoiceTransaction[]> {
  const rows = await ctx.db
    .select({
      id: transactions.id,
      type: transactions.type,
      amountCents: transactions.amountCents,
      description: transactions.description,
      occurredOn: transactions.occurredOn,
      categoryId: categories.id,
      categoryName: categories.name,
    })
    .from(transactions)
    .leftJoin(
      categories,
      and(
        eq(categories.id, transactions.categoryId),
        eq(categories.walletId, transactions.walletId),
      ),
    )
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.cardInvoiceId, invoiceId),
        isNull(transactions.deletedAt),
      ),
    )
    .orderBy(asc(transactions.occurredOn), asc(transactions.createdAt));
  return rows.map((r) => ({
    id: r.id,
    type: r.type === 'income' ? 'income' : 'expense',
    amountCents: r.amountCents,
    description: r.description,
    occurredOn: r.occurredOn,
    category: r.categoryId && r.categoryName ? { id: r.categoryId, name: r.categoryName } : null,
  }));
}

/**
 * Fatura aberta corrente do cartão (a que contém `today`, criada se ainda não
 * existir) + faturas fechadas aguardando pagamento.
 */
export async function getCurrentCardInvoice(
  ctx: WalletContext,
  accountId: string,
  today: string,
): Promise<{ current: CardInvoiceView | null; pendingPayment: CardInvoiceView[] }> {
  const openBase = and(
    eq(cardInvoices.walletId, ctx.walletId),
    eq(cardInvoices.accountId, accountId),
    eq(cardInvoices.status, 'open'),
    lte(cardInvoices.periodStart, today),
  );
  // Prefere a fatura aberta que de fato contém hoje (`closing_date > today`):
  // uma fatura passada reaberta também é `open` e não pode virar a "atual".
  const [openContaining] = await ctx.db
    .select({ id: cardInvoices.id })
    .from(cardInvoices)
    .where(and(openBase, gt(cardInvoices.closingDate, today)))
    .orderBy(asc(cardInvoices.periodStart))
    .limit(1);
  // Fallback: comportamento anterior (aberta mais antiga já iniciada).
  const [oldestOpen] = openContaining
    ? []
    : await ctx.db
        .select({ id: cardInvoices.id })
        .from(cardInvoices)
        .where(openBase)
        .orderBy(asc(cardInvoices.periodStart))
        .limit(1);

  let currentId = openContaining?.id ?? oldestOpen?.id;
  if (!currentId) {
    const created = await ctx.db.transaction((tx) =>
      ensureInvoiceForDate({ ...ctx, db: tx }, accountId, today),
    );
    currentId = created?.id;
  }

  const pendingRows = await invoiceSelect(ctx)
    .where(
      and(
        eq(cardInvoices.walletId, ctx.walletId),
        eq(cardInvoices.accountId, accountId),
        eq(cardInvoices.status, 'closed'),
      ),
    )
    .orderBy(asc(cardInvoices.dueDate));
  return {
    current: currentId ? await getCardInvoiceView(ctx, currentId) : null,
    pendingPayment: await toViews(ctx, pendingRows),
  };
}

// ---------------------------------------------------------------------------
// Fechamento
// ---------------------------------------------------------------------------

export interface CloseCardInvoiceParams {
  invoiceId: string;
  /** Antecipa o fechamento (hoje < closing_date). Recusado se a próxima fatura já existe. */
  force?: boolean;
  /** Total que o usuário vê no app do banco: só compara, nunca ajusta. */
  expectedTotalCents?: number;
  today: string;
  /** Fechamento pelo cron/fallback (`closed_by_user_id = null`). */
  automatic?: boolean;
}

export interface CloseCardInvoiceResult {
  changed: boolean;
  invoice: CardInvoiceView;
  /** `expected_total − total` quando `expectedTotalCents` foi informado. */
  differenceCents: number | null;
}

/** Fatura aberta mais antiga do cartão (a próxima a fechar). */
export async function findClosableInvoiceId(
  ctx: WalletContext,
  accountId: string,
): Promise<string | null> {
  const [row] = await ctx.db
    .select({ id: cardInvoices.id })
    .from(cardInvoices)
    .where(
      and(
        eq(cardInvoices.walletId, ctx.walletId),
        eq(cardInvoices.accountId, accountId),
        eq(cardInvoices.status, 'open'),
      ),
    )
    .orderBy(asc(cardInvoices.periodStart))
    .limit(1);
  return row?.id ?? null;
}

const MONTH_LABEL = new Intl.DateTimeFormat('pt-BR', {
  month: '2-digit',
  year: 'numeric',
  timeZone: 'UTC',
});

function invoiceBillDescription(accountName: string, referenceMonth: string): string {
  return `Fatura ${accountName} ${MONTH_LABEL.format(new Date(`${referenceMonth}T00:00:00Z`))}`;
}

/** Conta de origem sugerida para a bill de fatura: a conta padrão, se puder pagar fatura. */
async function suggestedSourceAccountId(
  ctx: WalletContext,
  cardAccountId: string,
): Promise<string | null> {
  const def = await getDefaultAccount(ctx);
  if (!def || def.id === cardAccountId) return null;
  if ((INVALID_SOURCE_ACCOUNT_TYPES as readonly string[]).includes(def.type)) return null;
  return def.id;
}

/**
 * Fecha uma fatura (transacional, `SELECT ... FOR UPDATE`).
 * - Não `open` ⇒ idempotente, `changed: false`.
 * - `hoje < closing_date` sem `force` ⇒ 409 `invoice_not_due_to_close`; com
 *   `force` antecipa (o `closing_date` vira amanhã e lançamentos com data
 *   posterior vão para a fatura seguinte) — recusado se a próxima já existe.
 * - Total > 0 ⇒ cria a `bills` (vencimento da fatura, `auto_pay=false`,
 *   origem sugerida = conta padrão) e a fatura vira `closed`.
 * - Total ≤ 0 ⇒ fatura vira `paid` direto e o crédito vai para a próxima.
 * Sempre garante a fatura seguinte criada. Evento `card_invoice_closed`
 * registrado só depois do commit (no-op com `suppressNotificationEvents`).
 */
export async function closeCardInvoice(
  ctx: WalletContext,
  params: CloseCardInvoiceParams,
): Promise<CloseCardInvoiceResult> {
  const outcome = await ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const invoice = await lockInvoice(txCtx, params.invoiceId);
    if (!invoice) throw new CardInvoiceError(404, 'not_found', 'Fatura não encontrada.');
    if (invoice.status !== 'open') return { changed: false as const, total: null };

    const account = await loadCardCycleAccount(txCtx, invoice.accountId);
    if (!account) throw new CardInvoiceError(404, 'not_found', 'Cartão não encontrado.');

    let current = invoice;
    if (params.today < invoice.closingDate) {
      if (!params.force || params.today < invoice.periodStart) {
        throw new CardInvoiceError(
          409,
          'invoice_not_due_to_close',
          `A fatura só fecha em ${invoice.closingDate}. Para antecipar o fechamento, envie force: true.`,
        );
      }
      // Antecipar = encurtar o período para terminar hoje (fechamento
      // exclusivo amanhã). Já termina amanhã (ex.: reaberta depois de uma
      // antecipação) ⇒ só fecha.
      const newClosing = addDaysIso(params.today, 1);
      if (newClosing < invoice.closingDate) {
        const [nextExisting] = await tx
          .select({ id: cardInvoices.id })
          .from(cardInvoices)
          .where(
            and(
              eq(cardInvoices.walletId, ctx.walletId),
              eq(cardInvoices.accountId, invoice.accountId),
              eq(cardInvoices.periodStart, invoice.closingDate),
            ),
          )
          .limit(1);
        if (nextExisting) {
          throw new CardInvoiceError(
            409,
            'next_invoice_exists',
            'Não é possível antecipar: a fatura seguinte já existe (há lançamentos com data futura no cartão).',
          );
        }
        const [updated] = await tx
          .update(cardInvoices)
          .set({ closingDate: newClosing })
          .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, invoice.id)))
          .returning();
        current = updated ?? { ...invoice, closingDate: newClosing };
        const next = await getOrCreateNextInvoice(txCtx, account, current, 'update');
        await tx
          .update(transactions)
          .set({ cardInvoiceId: next.id })
          .where(
            and(
              eq(transactions.walletId, ctx.walletId),
              eq(transactions.cardInvoiceId, invoice.id),
              sql`${transactions.occurredOn} >= ${newClosing}`,
            ),
          );
      }
    }

    const total = await invoiceTotalCents(txCtx, current);
    const now = new Date();
    const closedByUserId = params.automatic ? null : ctx.userId;

    if (total > 0) {
      await tx.insert(bills).values({
        walletId: ctx.walletId,
        createdByUserId: ctx.userId,
        description: invoiceBillDescription(account.name, current.referenceMonth),
        amountCents: total,
        dueDate: current.dueDate,
        categoryId: null,
        accountId: await suggestedSourceAccountId(txCtx, account.id),
        autoPay: false,
        cardInvoiceId: current.id,
      });
      await tx
        .update(cardInvoices)
        .set({ status: 'closed', closedTotalCents: total, closedAt: now, closedByUserId })
        .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, current.id)));
      await getOrCreateNextInvoice(txCtx, account, current, null);
    } else {
      await tx
        .update(cardInvoices)
        .set({
          status: 'paid',
          closedTotalCents: total,
          closedAt: now,
          closedByUserId,
          paidAt: now,
        })
        .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, current.id)));
      await carryCreditToNextInvoice(txCtx, current, total);
    }
    return { changed: true as const, total };
  });

  const view = await getCardInvoiceView(ctx, params.invoiceId);
  if (!view) throw new CardInvoiceError(404, 'not_found', 'Fatura não encontrada.');
  const total = outcome.total ?? view.closedTotalCents ?? view.totalCents;

  if (outcome.changed) {
    recordNotificationEvent(
      ctx,
      invoiceClosedEvent(ctx.walletId, params.automatic ? null : ctx.userId, view),
    );
  }
  return {
    changed: outcome.changed,
    invoice: view,
    differenceCents:
      params.expectedTotalCents !== undefined ? params.expectedTotalCents - total : null,
  };
}

/** Evento push de fatura fechada (um por fatura). */
export function invoiceClosedEvent(
  walletId: string,
  actorId: string | null,
  view: CardInvoiceView,
): NotificationEvent {
  return {
    kind: 'card_invoice_closed',
    walletId,
    actorId,
    invoiceId: view.id,
    accountName: view.accountName,
    totalCents: view.closedTotalCents ?? view.totalCents,
    dueDate: view.dueDate,
    status: view.status === 'paid' ? 'paid' : 'closed',
  };
}

/** Autor das escritas automáticas da carteira (bill de fatura exige um usuário real). */
async function walletOwnerId(ctx: WalletContext): Promise<string | null> {
  // Membros home + extras com o papel efetivo NESTA carteira, em ordem de cadastro.
  const members = await listWalletMemberUsers(ctx.db, ctx.walletId);
  return (members.find((m) => m.role === 'owner') ?? members[0])?.id ?? null;
}

/**
 * Fechamento automático: fecha toda fatura aberta de cartão com ciclo ativo
 * cujo `closing_date` já chegou (`<= today`). Chamada pelo cron diário e pelo
 * fallback do layout (via `materializeDueRecurring`). Roda com
 * `suppressNotificationEvents` e devolve a lista das faturas efetivamente
 * fechadas — o orquestrador monta 1 evento por fatura. Corrida cron×fallback:
 * `FOR UPDATE` + status `open` revalidado ⇒ só um dos dois fecha (o outro
 * recebe `changed: false` e não entra na lista).
 */
export async function closeDueCardInvoices(
  ctx: WalletContext,
  today: string,
): Promise<CardInvoiceView[]> {
  const closed: CardInvoiceView[] = [];
  const failed = new Set<string>();
  let authorId: string | null | undefined;

  // Várias rodadas: cron fora do ar por meses ⇒ a fatura seguinte criada no
  // fechamento também pode já estar vencida.
  for (let round = 0; round < 24; round++) {
    const due = await ctx.db
      .select({ id: cardInvoices.id })
      .from(cardInvoices)
      .innerJoin(
        financialAccounts,
        and(
          eq(financialAccounts.id, cardInvoices.accountId),
          eq(financialAccounts.walletId, cardInvoices.walletId),
        ),
      )
      .where(
        and(
          eq(cardInvoices.walletId, ctx.walletId),
          eq(cardInvoices.status, 'open'),
          lte(cardInvoices.closingDate, today),
          sql`${financialAccounts.cardInvoicesStartedOn} is not null`,
          eq(financialAccounts.type, 'credit_card'),
          isNull(financialAccounts.archivedAt),
        ),
      )
      .orderBy(asc(cardInvoices.closingDate));
    const pending = due.filter((d) => !failed.has(d.id));
    if (pending.length === 0) break;

    authorId ??= await walletOwnerId(ctx);
    if (!authorId) break;
    const autoCtx: WalletContext = { ...ctx, userId: authorId, suppressNotificationEvents: true };
    for (const row of pending) {
      try {
        const result = await closeCardInvoice(autoCtx, {
          invoiceId: row.id,
          today,
          automatic: true,
        });
        if (result.changed) closed.push(result.invoice);
      } catch {
        failed.add(row.id);
        logger.error({ event: 'card_invoice_auto_close_failed', walletId: ctx.walletId });
      }
    }
  }
  return closed;
}

// ---------------------------------------------------------------------------
// Pagamento e reabertura
// ---------------------------------------------------------------------------

export interface PayCardInvoiceParams {
  accountId: string;
  invoiceId?: string;
  /** Conta de origem; omitida ⇒ a sugerida na bill da fatura. */
  sourceAccountId?: string;
  /** Se informado, precisa ser o total (v1 não aceita pagamento parcial). */
  amountCents?: number;
  paidDate: string;
  today: string;
}

export type PayCardInvoiceResult =
  | { outcome: 'paid' | 'unchanged'; invoice: CardInvoiceView; bill: BillView | null }
  | { outcome: 'account_not_found' };

async function loadAccountInvoice(
  ctx: WalletContext,
  accountId: string,
  invoiceId: string,
): Promise<CardInvoice> {
  const [row] = await ctx.db
    .select()
    .from(cardInvoices)
    .where(
      and(
        eq(cardInvoices.walletId, ctx.walletId),
        eq(cardInvoices.id, invoiceId),
        eq(cardInvoices.accountId, accountId),
      ),
    )
    .limit(1);
  if (!row) throw new CardInvoiceError(404, 'not_found', 'Fatura não encontrada neste cartão.');
  return row;
}

/**
 * Paga (integralmente) a fatura fechada mais antiga do cartão — ou a
 * informada — via `markBillStatus` na bill dela (mesmo caminho de
 * `PATCH /bills/{id}`): gera uma transferência origem → cartão.
 */
export async function payCardInvoice(
  ctx: WalletContext,
  params: PayCardInvoiceParams,
): Promise<PayCardInvoiceResult> {
  let invoice: CardInvoice | undefined;
  if (params.invoiceId) {
    invoice = await loadAccountInvoice(ctx, params.accountId, params.invoiceId);
  } else {
    [invoice] = await ctx.db
      .select()
      .from(cardInvoices)
      .where(
        and(
          eq(cardInvoices.walletId, ctx.walletId),
          eq(cardInvoices.accountId, params.accountId),
          eq(cardInvoices.status, 'closed'),
        ),
      )
      .orderBy(asc(cardInvoices.dueDate))
      .limit(1);
    if (!invoice) {
      const openId = await findClosableInvoiceId(ctx, params.accountId);
      if (openId) throw invoiceOpenError();
      throw new CardInvoiceError(
        422,
        'no_payable_invoice',
        'Não há fatura fechada aguardando pagamento neste cartão.',
      );
    }
  }

  if (invoice.status === 'open') throw invoiceOpenError();
  const [bill] = await ctx.db
    .select({ id: bills.id, amountCents: bills.amountCents, status: bills.status })
    .from(bills)
    .where(and(eq(bills.walletId, ctx.walletId), eq(bills.cardInvoiceId, invoice.id)))
    .limit(1);
  if (invoice.status === 'paid' || !bill) {
    const view = await getCardInvoiceView(ctx, invoice.id);
    if (!view) throw new CardInvoiceError(404, 'not_found', 'Fatura não encontrada.');
    return {
      outcome: 'unchanged',
      invoice: view,
      bill: bill ? await getBill(ctx, bill.id, params.today) : null,
    };
  }
  if (params.amountCents !== undefined && params.amountCents !== bill.amountCents) {
    throw new CardInvoiceError(
      422,
      'partial_payment_unsupported',
      `Só é possível pagar o valor integral da fatura (${(bill.amountCents / 100).toFixed(2)}). Pagamento parcial ainda não é suportado.`,
    );
  }

  const result = await markBillStatus(
    ctx,
    bill.id,
    {
      status: 'paid',
      paidDate: params.paidDate,
      ...(params.sourceAccountId ? { accountId: params.sourceAccountId } : {}),
    },
    params.today,
  );
  if (result.outcome === 'account_not_found') return { outcome: 'account_not_found' };
  if (result.outcome === 'not_found')
    throw new CardInvoiceError(404, 'not_found', 'Conta a pagar da fatura não encontrada.');
  if (result.outcome === 'conflict') {
    throw new CardInvoiceError(
      409,
      'invalid_transition',
      `Conta da fatura está com status "${result.currentStatus}".`,
    );
  }
  const view = await getCardInvoiceView(ctx, invoice.id);
  if (!view) throw new CardInvoiceError(404, 'not_found', 'Fatura não encontrada.');
  return {
    outcome: result.outcome === 'updated' ? 'paid' : 'unchanged',
    invoice: view,
    bill: result.bill,
  };
}

function invoiceOpenError(): CardInvoiceError {
  return new CardInvoiceError(
    409,
    'invoice_open',
    'A fatura ainda está aberta. Feche a fatura antes de pagar (ou aguarde o fechamento automático).',
  );
}

/**
 * Reabre uma fatura `closed` cuja conta a pagar ainda está pendente: apaga a
 * bill e a fatura volta a `open` (para corrigir lançamentos e fechar de novo).
 * Ordem de travas: fatura → bill.
 */
export async function reopenCardInvoice(
  ctx: WalletContext,
  params: { accountId: string; invoiceId?: string },
): Promise<{ changed: boolean; invoice: CardInvoiceView }> {
  let invoiceId = params.invoiceId;
  if (invoiceId) {
    await loadAccountInvoice(ctx, params.accountId, invoiceId);
  } else {
    const [row] = await ctx.db
      .select({ id: cardInvoices.id })
      .from(cardInvoices)
      .where(
        and(
          eq(cardInvoices.walletId, ctx.walletId),
          eq(cardInvoices.accountId, params.accountId),
          eq(cardInvoices.status, 'closed'),
        ),
      )
      .orderBy(desc(cardInvoices.periodStart))
      .limit(1);
    if (!row)
      throw new CardInvoiceError(
        422,
        'no_reopenable_invoice',
        'Não há fatura fechada (sem pagamento) para reabrir neste cartão.',
      );
    invoiceId = row.id;
  }
  const targetId = invoiceId;

  await ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const invoice = await lockInvoice(txCtx, targetId);
    if (!invoice) throw new CardInvoiceError(404, 'not_found', 'Fatura não encontrada.');
    if (invoice.status === 'open')
      throw new CardInvoiceError(409, 'invoice_open', 'A fatura já está aberta.');
    if (invoice.status === 'paid') {
      throw new CardInvoiceError(
        409,
        'invoice_paid',
        'A fatura já foi paga e não pode ser reaberta.',
      );
    }
    const [bill] = await tx
      .select()
      .from(bills)
      .where(and(eq(bills.walletId, ctx.walletId), eq(bills.cardInvoiceId, invoice.id)))
      .limit(1)
      .for('update');
    if (bill && bill.status !== 'pending') {
      throw new CardInvoiceError(
        409,
        'invoice_paid',
        'A conta da fatura já foi paga e a fatura não pode ser reaberta.',
      );
    }
    if (bill)
      await tx.delete(bills).where(and(eq(bills.walletId, ctx.walletId), eq(bills.id, bill.id)));
    await tx
      .update(cardInvoices)
      .set({ status: 'open', closedTotalCents: null, closedAt: null, closedByUserId: null })
      .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, invoice.id)));
  });

  const view = await getCardInvoiceView(ctx, targetId);
  if (!view) throw new CardInvoiceError(404, 'not_found', 'Fatura não encontrada.');
  return { changed: true, invoice: view };
}

// ---------------------------------------------------------------------------
// Ativação (opt-in por cartão) + reconciliação do saldo legado
// ---------------------------------------------------------------------------

export interface ActivateCardCycleResult {
  activated: boolean;
  alreadyActive: boolean;
  accountId: string;
  accountName: string;
  periodStart: string;
  closingDate: string;
  dueDate: string;
  referenceMonth: string;
  /** Lançamentos do ciclo corrente que entram (ou entraram) na primeira fatura. */
  linkedTransactionCount: number;
  openTotalCents: number;
  previousBalanceCents: number;
  /** Ajuste em `initial_balance_cents` para o saldo ficar = −(fatura aberta). */
  balanceAdjustmentCents: number;
  newBalanceCents: number;
  invoice: CardInvoiceView | null;
}

/**
 * Ativa o ciclo de fatura num cartão (opt-in explícito). Sem `confirm`,
 * só devolve a PRÉVIA (nada é gravado) — o assistente mostra ao usuário e
 * pede confirmação. Com `confirm`:
 * 1. cria a fatura `open` do ciclo corrente e grava o corte
 *    `card_invoices_started_on = period_start`;
 * 2. liga os lançamentos com `period_start <= data < closing_date` (mesmo
 *    re-link idempotente do pós-deploy — nada fora desse intervalo);
 * 3. reconcilia o saldo legado: ajusta `initial_balance_cents` para que o
 *    saldo do cartão = −(total da fatura aberta). Compras de ciclos
 *    anteriores são consideradas já pagas.
 */
export async function activateCardCycle(
  ctx: WalletContext,
  accountId: string,
  options: { confirm: boolean; today: string },
): Promise<ActivateCardCycleResult> {
  const result = await ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const [account] = await tx
      .select()
      .from(financialAccounts)
      .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
      .limit(1)
      .for('update');
    if (!account) throw new CardInvoiceError(404, 'not_found', 'Cartão não encontrado.');
    if (account.type !== 'credit_card') {
      throw new CardInvoiceError(
        422,
        'not_a_credit_card',
        `"${account.name}" não é um cartão de crédito.`,
      );
    }
    if (!account.closingDay || !account.dueDay) {
      throw new CardInvoiceError(
        422,
        'card_cycle_not_configured',
        `Configure o dia de fechamento e o de vencimento do cartão "${account.name}" antes (PATCH /api/v1/contas/{id} com closing_day e due_day).`,
      );
    }

    const balanceNow =
      (await getAccount(txCtx, accountId))?.balanceCents ?? account.initialBalanceCents;
    if (account.cardInvoicesStartedOn) {
      const [openInvoice] = await tx
        .select()
        .from(cardInvoices)
        .where(
          and(
            eq(cardInvoices.walletId, ctx.walletId),
            eq(cardInvoices.accountId, accountId),
            eq(cardInvoices.status, 'open'),
          ),
        )
        .orderBy(asc(cardInvoices.periodStart))
        .limit(1);
      const cycle =
        openInvoice ?? invoiceCycleFor(account.closingDay, account.dueDay, options.today);
      return {
        activated: false,
        alreadyActive: true,
        accountName: account.name,
        cycle,
        invoiceId: openInvoice?.id ?? null,
        linkedTransactionCount: 0,
        openTotalCents: openInvoice ? await invoiceTotalCents(txCtx, openInvoice) : 0,
        previousBalanceCents: balanceNow,
        balanceAdjustmentCents: 0,
        newBalanceCents: balanceNow,
      };
    }

    const cycle = invoiceCycleFor(account.closingDay, account.dueDay, options.today);
    const [sums] = await tx
      .select({
        expense: sql<string>`coalesce(sum(case when ${transactions.type} = 'expense' then ${transactions.amountCents} end), 0)`,
        income: sql<string>`coalesce(sum(case when ${transactions.type} = 'income' then ${transactions.amountCents} end), 0)`,
        count: sql<number>`count(*)::int`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.walletId, ctx.walletId),
          eq(transactions.accountId, accountId),
          isNull(transactions.deletedAt),
          inArray(transactions.type, ['expense', 'income']),
          isNull(transactions.cardInvoiceId),
          sql`${transactions.occurredOn} >= ${cycle.periodStart}`,
          lt(transactions.occurredOn, cycle.closingDate),
        ),
      );
    const openTotalCents = Number(sums?.expense ?? 0) - Number(sums?.income ?? 0);
    const targetBalance = -openTotalCents;
    const adjustment = targetBalance - balanceNow;
    const preview = {
      activated: false,
      alreadyActive: false,
      accountName: account.name,
      cycle,
      invoiceId: null as string | null,
      linkedTransactionCount: Number(sums?.count ?? 0),
      openTotalCents,
      previousBalanceCents: balanceNow,
      balanceAdjustmentCents: adjustment,
      newBalanceCents: targetBalance,
    };
    if (!options.confirm) return preview;

    const invoice = await insertInvoiceIfMissing(txCtx, accountId, cycle, null);
    await tx
      .update(financialAccounts)
      .set({
        cardInvoicesStartedOn: cycle.periodStart,
        initialBalanceCents: account.initialBalanceCents + adjustment,
      })
      .where(
        and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)),
      );
    const linked = await relinkCardInvoiceTransactions(tx, { walletId: ctx.walletId, accountId });
    return { ...preview, activated: true, invoiceId: invoice.id, linkedTransactionCount: linked };
  });

  return {
    activated: result.activated,
    alreadyActive: result.alreadyActive,
    accountId,
    accountName: result.accountName,
    periodStart: result.cycle.periodStart,
    closingDate: result.cycle.closingDate,
    dueDate: result.cycle.dueDate,
    referenceMonth: result.cycle.referenceMonth,
    linkedTransactionCount: result.linkedTransactionCount,
    openTotalCents: result.openTotalCents,
    previousBalanceCents: result.previousBalanceCents,
    balanceAdjustmentCents: result.balanceAdjustmentCents,
    newBalanceCents: result.newBalanceCents,
    invoice: result.invoiceId ? await getCardInvoiceView(ctx, result.invoiceId) : null,
  };
}

// ---------------------------------------------------------------------------
// Avisos
// ---------------------------------------------------------------------------

export interface InvoiceWarning {
  code: 'recurring_rule_overlap';
  message: string;
  recurringRuleId: string;
  description: string;
}

/**
 * Regra recorrente ativa que parece simular a fatura (descrição com "fatura"
 * ou o nome do cartão) continuaria contando o gasto 2x junto com o ciclo de
 * fatura — aviso `recurring_rule_overlap` nos endpoints de fatura.
 */
export async function listRecurringOverlapWarnings(
  ctx: WalletContext,
  accountName: string,
): Promise<InvoiceWarning[]> {
  const rows = await ctx.db
    .select({ id: recurringRules.id, description: recurringRules.description })
    .from(recurringRules)
    .where(
      and(
        eq(recurringRules.walletId, ctx.walletId),
        eq(recurringRules.active, true),
        eq(recurringRules.type, 'expense'),
        or(
          ilike(recurringRules.description, '%fatura%'),
          ilike(recurringRules.description, `%${escapeLike(accountName)}%`),
        ),
      ),
    );
  return rows.map((r) => ({
    code: 'recurring_rule_overlap' as const,
    message: `A regra recorrente "${r.description}" parece simular a fatura e contaria o gasto duas vezes. Desative-a (DELETE /api/v1/recorrentes/${r.id}) agora que o ciclo de fatura está ativo.`,
    recurringRuleId: r.id,
    description: r.description,
  }));
}

/** Escapa curingas do ILIKE (`%`, `_`, `\\`) no nome do cartão. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Cartão com ciclo de fatura ativo (opt-in feito e dias configurados)? */
export function isCardCycleActive(account: CardCycleAccount | null): boolean {
  return isCycleActive(account);
}
