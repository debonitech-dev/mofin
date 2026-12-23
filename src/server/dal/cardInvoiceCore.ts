import 'server-only';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { invoiceCycleFor, type InvoiceCycle } from '@/lib/dates';
import { bills, cardInvoices, financialAccounts, transactions } from '@/server/db/schema';
import type { Database, WalletContext } from './context';

/**
 * Núcleo do ciclo de fatura de cartão (.omc/specs/spec-fatura-cartao.md):
 * primitivas usadas por `dal/transactions.ts`, `dal/bills.ts`,
 * `dal/accounts.ts` e pela camada de alto nível `dal/cardInvoices.ts`.
 * Fica num módulo separado para não criar ciclo de import
 * (`cardInvoices.ts` → `bills.ts` → `transactions.ts` → aqui).
 *
 * ORDEM GLOBAL DE TRAVAS (evita deadlock — não inverter em fluxo nenhum):
 *   advisory lock (orçamento base zero, se aplicável)
 *     → fatura (`card_invoices`, FOR UPDATE/FOR SHARE)
 *     → lançamentos (`transactions`)
 *     → conta a pagar (`bills`, FOR UPDATE)
 * Um fluxo que parte de uma bill (pagar/editar) primeiro LÊ a bill sem
 * trava, trava a fatura e só então trava e revalida a bill.
 *
 * Toda função aqui usa `ctx.db` (nunca `getDb()`): podem rodar dentro da
 * transação de `markBillStatus`/`updateTransaction`.
 */

export type CardInvoice = typeof cardInvoices.$inferSelect;
export type CardInvoiceStatus = CardInvoice['status'];

/**
 * Erro de regra de negócio de fatura, com status HTTP e `code` estáveis
 * (API v1 responde `{error:{code,message}}`; Server Actions exibem a
 * `message`, já pronta para o usuário/assistente).
 */
export class CardInvoiceError extends Error {
  constructor(
    readonly status: 404 | 409 | 422,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CardInvoiceError';
  }
}

/** Tipos de conta que não podem ser origem do pagamento de uma fatura. */
export const INVALID_SOURCE_ACCOUNT_TYPES = ['credit_card', 'voucher', 'voucher_fuel'] as const;

export function invalidSourceAccountError(): CardInvoiceError {
  return new CardInvoiceError(
    422,
    'invalid_source_account',
    'Informe a conta de origem do pagamento da fatura (conta corrente, poupança, dinheiro...). Cartão de crédito e vale não podem pagar fatura.',
  );
}

export function managedByInvoiceError(): CardInvoiceError {
  return new CardInvoiceError(
    409,
    'managed_by_invoice',
    'Esta conta/transferência é gerenciada pela fatura do cartão. Use os comandos de fatura (fechar, reabrir, pagar).',
  );
}

export function invoicePaidError(): CardInvoiceError {
  return new CardInvoiceError(
    409,
    'invoice_paid',
    'Este lançamento pertence a uma fatura já paga e não pode ter valor, data ou conta alterados nem ser excluído.',
  );
}

/** Soma dias a uma data YYYY-MM-DD (UTC, sem fuso). */
export function addDaysIso(value: string, days: number): string {
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Conta do cartão
// ---------------------------------------------------------------------------

export interface CardCycleAccount {
  id: string;
  name: string;
  type: (typeof financialAccounts.$inferSelect)['type'];
  closingDay: number | null;
  dueDay: number | null;
  cardInvoicesStartedOn: string | null;
}

export async function loadCardCycleAccount(
  ctx: WalletContext,
  accountId: string,
): Promise<CardCycleAccount | null> {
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
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  return row ?? null;
}

/** Cartão com ciclo ATIVO (opt-in feito) e configurado; `null` caso contrário. */
export function isCycleActive(account: CardCycleAccount | null): account is CardCycleAccount & {
  closingDay: number;
  dueDay: number;
  cardInvoicesStartedOn: string;
} {
  return Boolean(
    account &&
    account.type === 'credit_card' &&
    account.closingDay &&
    account.dueDay &&
    account.cardInvoicesStartedOn,
  );
}

// ---------------------------------------------------------------------------
// Criação de faturas
// ---------------------------------------------------------------------------

/**
 * Datas da fatura seguinte a `prev`: começa exatamente no `closing_date` de
 * `prev` (períodos contíguos, mesmo depois de mudar o dia de fechamento) e
 * fecha no próximo dia de fechamento CONFIGURADO AGORA no cartão (mudança de
 * ciclo só vale a partir da próxima fatura criada). Se o mês de referência
 * colidir com o de `prev` (mudança de dia que encurta o ciclo), estende até o
 * fechamento seguinte.
 */
export function nextInvoiceCycle(
  closingDay: number,
  dueDay: number,
  prev: Pick<CardInvoice, 'closingDate' | 'referenceMonth'>,
): InvoiceCycle {
  let cycle = invoiceCycleFor(closingDay, dueDay, prev.closingDate);
  for (let i = 0; i < 24 && cycle.referenceMonth <= prev.referenceMonth; i++) {
    cycle = invoiceCycleFor(closingDay, dueDay, cycle.closingDate);
  }
  return { ...cycle, periodStart: prev.closingDate };
}

async function selectInvoiceByReference(
  ctx: WalletContext,
  accountId: string,
  referenceMonth: string,
  lock: 'share' | 'update' | null,
): Promise<CardInvoice | undefined> {
  const query = ctx.db
    .select()
    .from(cardInvoices)
    .where(
      and(
        eq(cardInvoices.walletId, ctx.walletId),
        eq(cardInvoices.accountId, accountId),
        eq(cardInvoices.referenceMonth, referenceMonth),
      ),
    )
    .limit(1);
  const [row] = await (lock ? query.for(lock) : query);
  return row;
}

/**
 * Acha ou cria (INSERT ... ON CONFLICT DO NOTHING + SELECT) a fatura com o
 * ciclo informado. Corrida entre dois criadores: o segundo espera o UNIQUE
 * `(account_id, reference_month)` e recebe a linha do primeiro.
 */
export async function insertInvoiceIfMissing(
  ctx: WalletContext,
  accountId: string,
  cycle: InvoiceCycle,
  lock: 'share' | 'update' | null = 'share',
): Promise<CardInvoice> {
  await ctx.db
    .insert(cardInvoices)
    .values({
      walletId: ctx.walletId,
      accountId,
      referenceMonth: cycle.referenceMonth,
      periodStart: cycle.periodStart,
      closingDate: cycle.closingDate,
      dueDate: cycle.dueDate,
      status: 'open',
    })
    .onConflictDoNothing({ target: [cardInvoices.accountId, cardInvoices.referenceMonth] });
  const row = await selectInvoiceByReference(ctx, accountId, cycle.referenceMonth, lock);
  if (!row) throw new Error('Falha ao criar a fatura.');
  return row;
}

/** Fatura imediatamente seguinte a `prev` (cria se não existir). */
export async function getOrCreateNextInvoice(
  ctx: WalletContext,
  account: CardCycleAccount,
  prev: CardInvoice,
  lock: 'share' | 'update' | null = 'share',
): Promise<CardInvoice> {
  const query = ctx.db
    .select()
    .from(cardInvoices)
    .where(
      and(
        eq(cardInvoices.walletId, ctx.walletId),
        eq(cardInvoices.accountId, prev.accountId),
        eq(cardInvoices.periodStart, prev.closingDate),
      ),
    )
    .limit(1);
  const [existing] = await (lock ? query.for(lock) : query);
  if (existing) return existing;
  if (!account.closingDay || !account.dueDay) {
    throw new CardInvoiceError(
      422,
      'card_cycle_not_configured',
      'Cartão sem dia de fechamento/vencimento configurado.',
    );
  }
  return insertInvoiceIfMissing(
    ctx,
    prev.accountId,
    nextInvoiceCycle(account.closingDay, account.dueDay, prev),
    lock,
  );
}

/**
 * Fatura ABERTA onde um lançamento de cartão com data `occurredOn` deve
 * entrar, ou `null` se o lançamento não pertence a fatura nenhuma (conta não
 * é cartão com ciclo ativo, ou data anterior ao corte
 * `card_invoices_started_on`).
 *
 * - Data dentro de uma fatura aberta ⇒ essa fatura.
 * - Data dentro de uma fatura já fechada/paga ⇒ a próxima fatura aberta
 *   (lançamento atrasado cai na fatura seguinte).
 * - Data depois da última fatura ⇒ cria as faturas seguintes até cobrir.
 *
 * DEVE rodar dentro de uma transação: trava a fatura alvo com
 * `SELECT ... FOR SHARE` antes do insert do lançamento, então um fechamento
 * concorrente (`FOR UPDATE`) espera este commit — ou, se fechou antes, este
 * fluxo enxerga `closed` e segue para a fatura seguinte.
 */
export async function ensureInvoiceForDate(
  ctx: WalletContext,
  accountId: string,
  occurredOn: string,
): Promise<CardInvoice | null> {
  const account = await loadCardCycleAccount(ctx, accountId);
  if (!isCycleActive(account)) return null;
  if (occurredOn < account.cardInvoicesStartedOn) return null;

  const [containing] = await ctx.db
    .select()
    .from(cardInvoices)
    .where(
      and(
        eq(cardInvoices.walletId, ctx.walletId),
        eq(cardInvoices.accountId, accountId),
        lte(cardInvoices.periodStart, occurredOn),
        gt(cardInvoices.closingDate, occurredOn),
      ),
    )
    .limit(1)
    .for('share');

  let invoice: CardInvoice | undefined = containing;
  if (!invoice) {
    const [last] = await ctx.db
      .select()
      .from(cardInvoices)
      .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.accountId, accountId)))
      .orderBy(desc(cardInvoices.periodStart))
      .limit(1);
    if (!last) {
      // Ciclo ativo sem fatura (não deveria acontecer: a ativação cria a primeira).
      const cycle = invoiceCycleFor(account.closingDay, account.dueDay, occurredOn);
      if (cycle.periodStart < account.cardInvoicesStartedOn)
        cycle.periodStart = account.cardInvoicesStartedOn;
      invoice = await insertInvoiceIfMissing(ctx, accountId, cycle);
    } else if (occurredOn < last.periodStart) {
      // Antes da primeira fatura (coberto pelo corte, defensivo).
      return null;
    } else {
      let prev = last;
      for (let i = 0; i < 120; i++) {
        const next = await getOrCreateNextInvoice(ctx, account, prev);
        if (occurredOn < next.closingDate) {
          invoice = next;
          break;
        }
        prev = next;
      }
      if (!invoice) throw new Error('Data de lançamento muito distante para o ciclo da fatura.');
    }
  }

  for (let i = 0; i < 120 && invoice.status !== 'open'; i++) {
    invoice = await getOrCreateNextInvoice(ctx, account, invoice);
  }
  if (invoice.status !== 'open')
    throw new Error('Nenhuma fatura aberta encontrada para o lançamento.');
  return invoice;
}

// ---------------------------------------------------------------------------
// Totais e recálculo
// ---------------------------------------------------------------------------

export interface InvoiceSums {
  expenseCents: number;
  incomeCents: number;
  transactionCount: number;
}

export async function sumInvoiceTransactions(
  ctx: WalletContext,
  invoiceIds: string[],
): Promise<Map<string, InvoiceSums>> {
  const map = new Map<string, InvoiceSums>();
  if (invoiceIds.length === 0) return map;
  const rows = await ctx.db
    .select({
      invoiceId: transactions.cardInvoiceId,
      expense: sql<string>`coalesce(sum(case when ${transactions.type} = 'expense' then ${transactions.amountCents} end), 0)`,
      income: sql<string>`coalesce(sum(case when ${transactions.type} = 'income' then ${transactions.amountCents} end), 0)`,
      count: sql<number>`count(*)::int`,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        isNull(transactions.deletedAt),
        inArray(transactions.cardInvoiceId, invoiceIds),
      ),
    )
    .groupBy(transactions.cardInvoiceId);
  for (const r of rows) {
    if (!r.invoiceId) continue;
    map.set(r.invoiceId, {
      expenseCents: Number(r.expense),
      incomeCents: Number(r.income),
      transactionCount: Number(r.count),
    });
  }
  return map;
}

/** Total da fatura = crédito herdado + Σ despesas − Σ receitas (sempre calculado). */
export async function invoiceTotalCents(ctx: WalletContext, invoice: CardInvoice): Promise<number> {
  const sums = (await sumInvoiceTransactions(ctx, [invoice.id])).get(invoice.id);
  return invoice.carriedBalanceCents + (sums?.expenseCents ?? 0) - (sums?.incomeCents ?? 0);
}

/** Trava a fatura com FOR UPDATE (escopo da carteira). */
export async function lockInvoice(
  ctx: WalletContext,
  invoiceId: string,
): Promise<CardInvoice | undefined> {
  const [row] = await ctx.db
    .select()
    .from(cardInvoices)
    .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, invoiceId)))
    .limit(1)
    .for('update');
  return row;
}

/** Trava várias faturas em ordem de id (ordem determinística entre fluxos concorrentes). */
export async function lockInvoices(
  ctx: WalletContext,
  invoiceIds: string[],
): Promise<CardInvoice[]> {
  const ids = [...new Set(invoiceIds)].sort();
  if (ids.length === 0) return [];
  return ctx.db
    .select()
    .from(cardInvoices)
    .where(and(eq(cardInvoices.walletId, ctx.walletId), inArray(cardInvoices.id, ids)))
    .orderBy(asc(cardInvoices.id))
    .for('update');
}

/**
 * Soma `deltaCents` (≤ 0) ao crédito herdado da fatura seguinte a `invoice`
 * (cria se preciso). Faturas seguintes já `paid` são puladas (o crédito segue
 * a cadeia até a primeira não paga — `open` ou criada). Se o destino estiver
 * `closed`, a bill dele é recalculada com o crédito novo (`recalcClosedInvoice`,
 * que por sua vez pode propagar o residual adiante).
 */
export async function carryCreditToNextInvoice(
  ctx: WalletContext,
  invoice: CardInvoice,
  deltaCents: number,
): Promise<CardInvoice> {
  const account = await loadCardCycleAccount(ctx, invoice.accountId);
  if (!account) throw new Error('Conta do cartão não encontrada.');
  let next = await getOrCreateNextInvoice(ctx, account, invoice, 'update');
  if (deltaCents === 0) return next;
  for (let i = 0; i < 120 && next.status === 'paid'; i++) {
    next = await getOrCreateNextInvoice(ctx, account, next, 'update');
  }
  if (next.status === 'paid') throw new Error('Nenhuma fatura não paga encontrada para levar o crédito.');
  const [updated] = await ctx.db
    .update(cardInvoices)
    .set({ carriedBalanceCents: sql`${cardInvoices.carriedBalanceCents} + ${deltaCents}` })
    .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, next.id)))
    .returning();
  const target = updated ?? next;
  if (target.status === 'closed') await recalcClosedInvoice(ctx, target);
  return target;
}

/**
 * Recalcula a conta a pagar de uma fatura `closed` depois que um lançamento
 * dela foi editado/excluído. Chamador JÁ travou a fatura (FOR UPDATE) — a
 * bill é travada aqui, depois (ordem fatura → bill).
 *
 * Total > 0 ⇒ atualiza `bills.amount_cents`. Total ≤ 0 ⇒ apaga a bill (o
 * CHECK `amount_cents > 0` não permite zerar), marca a fatura `paid` e leva o
 * crédito residual para `carried_balance_cents` da fatura seguinte.
 */
export async function recalcClosedInvoice(ctx: WalletContext, invoice: CardInvoice): Promise<void> {
  if (invoice.status !== 'closed') return;
  const total = await invoiceTotalCents(ctx, invoice);
  const [bill] = await ctx.db
    .select()
    .from(bills)
    .where(and(eq(bills.walletId, ctx.walletId), eq(bills.cardInvoiceId, invoice.id)))
    .limit(1)
    .for('update');
  if (bill && bill.status !== 'pending') return;

  if (total > 0) {
    if (bill) {
      await ctx.db
        .update(bills)
        .set({ amountCents: total })
        .where(and(eq(bills.walletId, ctx.walletId), eq(bills.id, bill.id)));
    }
    await ctx.db
      .update(cardInvoices)
      .set({ closedTotalCents: total })
      .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, invoice.id)));
    return;
  }

  if (bill) {
    await ctx.db.delete(bills).where(and(eq(bills.walletId, ctx.walletId), eq(bills.id, bill.id)));
  }
  await ctx.db
    .update(cardInvoices)
    .set({ status: 'paid', closedTotalCents: total, paidAt: new Date() })
    .where(and(eq(cardInvoices.walletId, ctx.walletId), eq(cardInvoices.id, invoice.id)));
  await carryCreditToNextInvoice(ctx, invoice, total);
}

// ---------------------------------------------------------------------------
// Proteção da transferência de pagamento
// ---------------------------------------------------------------------------

/**
 * A transferência (qualquer perna do grupo) é o pagamento de uma fatura
 * (`bills.paid_transaction_id` de uma bill de fatura aponta para a perna de
 * saída)? Editar valor/data/conta ou excluir ⇒ 409 `managed_by_invoice`.
 */
export async function isTransferManagedByInvoice(
  ctx: WalletContext,
  transferGroupId: string,
): Promise<boolean> {
  const [row] = await ctx.db
    .select({ id: bills.id })
    .from(bills)
    .innerJoin(
      transactions,
      and(eq(transactions.id, bills.paidTransactionId), eq(transactions.walletId, bills.walletId)),
    )
    .where(
      and(
        eq(bills.walletId, ctx.walletId),
        isNotNull(bills.cardInvoiceId),
        eq(transactions.transferGroupId, transferGroupId),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function assertTransferNotManagedByInvoice(
  ctx: WalletContext,
  transferGroupId: string,
): Promise<void> {
  if (await isTransferManagedByInvoice(ctx, transferGroupId)) throw managedByInvoiceError();
}

// ---------------------------------------------------------------------------
// Re-link idempotente (ativação e pós-deploy)
// ---------------------------------------------------------------------------

interface RelinkRow {
  [column: string]: unknown;
  id: string;
}

/**
 * Liga à fatura ABERTA correspondente todo lançamento expense/income ainda
 * sem fatura de um cartão com ciclo ativo, SOMENTE se
 * `period_start <= occurred_on < closing_date` e `occurred_on >= corte`
 * (`card_invoices_started_on`). Lançamento fora desse intervalo (futuro ou
 * passado) continua sem fatura — nunca "tudo cai na fatura aberta".
 * Idempotente (só toca `card_invoice_id IS NULL`). Mesmo SQL de
 * `scripts/card-invoices/relink.sql` — manter os dois em sincronia.
 */
export async function relinkCardInvoiceTransactions(
  db: Database,
  scope: { walletId?: string; accountId?: string } = {},
): Promise<number> {
  const result = (await db.execute(sql`
    update transactions t
       set card_invoice_id = ci.id
      from card_invoices ci
      join financial_accounts fa on fa.id = ci.account_id and fa.wallet_id = ci.wallet_id
     where t.wallet_id = ci.wallet_id
       and t.account_id = ci.account_id
       and t.card_invoice_id is null
       and t.deleted_at is null
       and t.type in ('expense', 'income')
       and fa.type = 'credit_card'
       and fa.card_invoices_started_on is not null
       and t.occurred_on >= fa.card_invoices_started_on
       and ci.status = 'open'
       and t.occurred_on >= ci.period_start
       and t.occurred_on < ci.closing_date
       ${scope.walletId ? sql`and t.wallet_id = ${scope.walletId}` : sql``}
       ${scope.accountId ? sql`and t.account_id = ${scope.accountId}` : sql``}
    returning t.id
  `)) as unknown as { rows: RelinkRow[] };
  return result.rows.length;
}
