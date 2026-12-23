import 'server-only';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import { budgetAllocations, budgets, categories, financialAccounts, wallets } from '@/server/db/schema';
import { signedTransactionLegsSql } from './accounts';
import { activateCardCycle } from './cardInvoices';
import type { WalletContext } from './context';
import {
  getWalletBudgetMode,
  IN_BUDGET_ACCOUNT_TYPES,
  isInBudgetAccountType,
  lockZeroBasedWallet,
  ZeroBasedError,
} from './zeroBasedCore';

/**
 * Orçamento base zero (estilo YNAB) — .omc/specs/spec-orcamento-base-zero.md.
 * Implementação ÚNICA do cálculo (UI e API consomem daqui). Ledger de
 * alocações (`budget_allocations`) + lançamentos, tudo calculado na leitura
 * (sem fotos mensais, sem cron de rollover).
 *
 * DEFINIÇÕES NORMATIVAS (lançamentos não excluídos, só contas DENTRO do
 * orçamento — `IN_BUDGET_ACCOUNT_TYPES`; investimento/vales são ignorados):
 * - Raiz de um lançamento: a categoria (ou o pai, se for subcategoria),
 *   desde que nem ela nem o pai estejam arquivados e a raiz seja de despesa.
 *   Senão, "sem raiz".
 * - Despesa com raiz r ⇒ `spent(r)` sobe. Despesa sem raiz (sem categoria,
 *   categoria arquivada, categoria de receita legada) ⇒ "sem categoria".
 * - Receita com raiz r (estorno legado; novas são bloqueadas no DAL de
 *   lançamentos) ⇒ `spent(r)` desce. Receita sem raiz (sem categoria ou de
 *   receita) ⇒ `Σincome`.
 * - Transferência: soma com sinal das pernas em contas dentro do orçamento
 *   (`netOffBudget`). Par dentro↔dentro se anula (pagar fatura não mexe no
 *   RTA); dentro→fora (investimento, recarga de vale) reduz o RTA.
 * - `available(c,M) = carry(c,M) + assigned(c,M) − spent(c,M)`;
 *   `carry(c,start) = 0`; `carry(c,M+1) = max(0, available(c,M))`.
 * - `overspent(M) = Σ_c max(0, −available(c,M)) + semCategoria(M)`.
 * - `RTA(P) = opening + Σincome(start..P) + netOffBudget(start..P)
 *            − alocações − Σoverspent(start..P−1) − semCategoria(P)`.
 *   Alocações: P ≥ mês corrente ⇒ TODAS (inclusive meses futuros); P no
 *   passado ⇒ só as de mês ≤ P (RTA histórico "as of" P).
 * - `opening` = saldo das contas dentro do orçamento antes de `start`
 *   (Σ `initial_balance_cents` + efeito dos lançamentos anteriores a
 *   `start`), CALCULADO NA LEITURA: conta criada depois da ativação entra
 *   com o saldo inicial dela, e a reconciliação de saldo de um cartão
 *   (`POST /faturas/ativar`, que ajusta `initial_balance_cents`) entra aqui.
 *
 * INVARIANTE (testado): `RTA(T) + Σ_c available(c,T) + Σ alocações de meses
 * > T = saldo das contas dentro do orçamento ao fim do mês T` (T ≥ mês
 * corrente). Toda alocação cai num envelope, todo lançamento cai em
 * exatamente um termo.
 *
 * Toda escrita roda em transação com `lockZeroBasedWallet` e checa saldo
 * DEPOIS da trava.
 */

export { ZeroBasedError } from './zeroBasedCore';

/** Quantos meses à frente do corrente é possível alocar. */
const MAX_FUTURE_MONTHS = 12;
/** Quantos meses para trás o início do orçamento pode ir. */
const MAX_PAST_START_MONTHS = 36;

// ---------------------------------------------------------------------------
// Datas (YYYY-MM-01)
// ---------------------------------------------------------------------------

export function monthOf(isoDate: string): string {
  return `${isoDate.slice(0, 7)}-01`;
}

export function addMonthsIso(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const dt = new Date(Date.UTC(y, m - 1 + n, 1));
  return dt.toISOString().slice(0, 10);
}

function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
}

function maxMonth(...months: string[]): string {
  return months.reduce((a, b) => (b > a ? b : a));
}

// ---------------------------------------------------------------------------
// Carga e cálculo do ledger
// ---------------------------------------------------------------------------

interface CategoryInfo {
  id: string;
  name: string;
  kind: 'expense' | 'income';
  parentId: string | null;
  archivedAt: Date | null;
}

interface MonthAgg {
  income: number;
  netOff: number;
  uncategorized: number;
  spent: Map<string, number>;
  assigned: Map<string, number>;
}

interface CategoryMonthValues {
  carryCents: number;
  assignedCents: number;
  spentCents: number;
  availableCents: number;
}

export interface Ledger {
  startMonth: string;
  currentMonth: string;
  /** `startMonth..lastMonth`. */
  months: string[];
  openingCents: number;
  aggs: MonthAgg[];
  categories: Map<string, CategoryInfo>;
  /** Envelope (categoria) → valores por índice de mês. */
  chain: Map<string, CategoryMonthValues[]>;
  /** Σ de todas as alocações com mês ≥ início (inclusive além de `lastMonth`). */
  allocationsTotalCents: number;
}

function inBudgetTypesSql() {
  return sql.join(
    IN_BUDGET_ACCOUNT_TYPES.map((t) => sql`${t}`),
    sql`, `,
  );
}

/** Raiz de despesa válida da categoria (ver definições no topo), ou `null`. */
function expenseRootOf(categoriesById: Map<string, CategoryInfo>, categoryId: string | null): string | null {
  if (!categoryId) return null;
  const cat = categoriesById.get(categoryId);
  if (!cat || cat.archivedAt) return null;
  const root = cat.parentId ? categoriesById.get(cat.parentId) : cat;
  if (!root || root.archivedAt || root.parentId || root.kind !== 'expense') return null;
  return root.id;
}

/**
 * Carrega lançamentos + alocações desde `startMonth` e calcula a cadeia de
 * envelopes até `throughMonth` (estendida até o mês corrente e até o último
 * mês com alocação, para as checagens de saldo enxergarem o efeito em
 * cadeia nos meses seguintes).
 */
export async function loadLedger(
  ctx: WalletContext,
  params: { startMonth: string; throughMonth: string; today: string },
): Promise<Ledger> {
  const startMonth = params.startMonth;
  const currentMonth = monthOf(params.today);

  const [categoryRows, allocationRows] = await Promise.all([
    ctx.db
      .select({
        id: categories.id,
        name: categories.name,
        kind: categories.kind,
        parentId: categories.parentId,
        archivedAt: categories.archivedAt,
      })
      .from(categories)
      .where(eq(categories.walletId, ctx.walletId)),
    ctx.db
      .select({
        month: budgetAllocations.month,
        categoryId: budgetAllocations.categoryId,
        total: sql<string>`sum(${budgetAllocations.amountCents})`,
      })
      .from(budgetAllocations)
      .where(and(eq(budgetAllocations.walletId, ctx.walletId), gte(budgetAllocations.month, startMonth)))
      .groupBy(budgetAllocations.month, budgetAllocations.categoryId),
  ]);

  let lastMonth = maxMonth(params.throughMonth, currentMonth, startMonth);
  for (const a of allocationRows) lastMonth = maxMonth(lastMonth, a.month);
  const endExclusive = addMonthsIso(lastMonth, 1);

  const legsResult = (await ctx.db.execute(sql`
    with legs as (${signedTransactionLegsSql(ctx.walletId)})
    select
      to_char(legs.occurred_on, 'YYYY-MM') || '-01' as "month",
      legs.type as "type",
      legs.category_id as "categoryId",
      sum(legs.signed_cents) as "total"
    from legs
    join financial_accounts fa on fa.id = legs.account_id and fa.wallet_id = ${ctx.walletId}
    where fa.type::text in (${inBudgetTypesSql()})
      and legs.occurred_on >= ${startMonth}
      and legs.occurred_on < ${endExclusive}
    group by 1, 2, 3
  `)) as unknown as {
    rows: Array<{ month: string; type: string; categoryId: string | null; total: string | number }>;
  };

  const openingResult = (await ctx.db.execute(sql`
    with legs as (${signedTransactionLegsSql(ctx.walletId)})
    select
      (select coalesce(sum(fa.initial_balance_cents), 0)
         from financial_accounts fa
        where fa.wallet_id = ${ctx.walletId} and fa.type::text in (${inBudgetTypesSql()}))
      +
      (select coalesce(sum(legs.signed_cents), 0)
         from legs
         join financial_accounts fa on fa.id = legs.account_id and fa.wallet_id = ${ctx.walletId}
        where fa.type::text in (${inBudgetTypesSql()}) and legs.occurred_on < ${startMonth})
      as "opening"
  `)) as unknown as { rows: Array<{ opening: string | number }> };

  const categoriesById = new Map<string, CategoryInfo>(categoryRows.map((c) => [c.id, c]));
  const months: string[] = [];
  for (let m = startMonth; m <= lastMonth; m = addMonthsIso(m, 1)) months.push(m);
  const indexOf = new Map(months.map((m, i) => [m, i]));
  const aggs: MonthAgg[] = months.map(() => ({
    income: 0,
    netOff: 0,
    uncategorized: 0,
    spent: new Map(),
    assigned: new Map(),
  }));

  const envelopeIds = new Set<string>();
  for (const c of categoryRows) {
    if (c.kind === 'expense' && !c.parentId && !c.archivedAt) envelopeIds.add(c.id);
  }

  for (const row of legsResult.rows) {
    const idx = indexOf.get(row.month);
    if (idx === undefined) continue;
    const agg = aggs[idx]!;
    const total = Number(row.total);
    if (row.type === 'transfer') {
      agg.netOff += total;
      continue;
    }
    const root = expenseRootOf(categoriesById, row.categoryId);
    if (root) {
      // despesa: total < 0 ⇒ gasto sobe; receita (estorno legado) ⇒ desce.
      agg.spent.set(root, (agg.spent.get(root) ?? 0) - total);
      envelopeIds.add(root);
    } else if (row.type === 'expense') {
      agg.uncategorized -= total;
    } else {
      agg.income += total;
    }
  }

  let allocationsTotalCents = 0;
  for (const a of allocationRows) {
    const total = Number(a.total);
    allocationsTotalCents += total;
    const idx = indexOf.get(a.month);
    if (idx === undefined) continue;
    const agg = aggs[idx]!;
    agg.assigned.set(a.categoryId, (agg.assigned.get(a.categoryId) ?? 0) + total);
    envelopeIds.add(a.categoryId);
  }

  const chain = new Map<string, CategoryMonthValues[]>();
  for (const id of envelopeIds) {
    const values: CategoryMonthValues[] = [];
    let carry = 0;
    for (const agg of aggs) {
      const assignedCents = agg.assigned.get(id) ?? 0;
      const spentCents = agg.spent.get(id) ?? 0;
      const availableCents = carry + assignedCents - spentCents;
      values.push({ carryCents: carry, assignedCents, spentCents, availableCents });
      carry = Math.max(0, availableCents);
    }
    chain.set(id, values);
  }

  return {
    startMonth,
    currentMonth,
    months,
    openingCents: Number(openingResult.rows[0]?.opening ?? 0),
    aggs,
    categories: categoriesById,
    chain,
    allocationsTotalCents,
  };
}

export interface ReadyToAssignBreakdown {
  readyToAssignCents: number;
  openingCents: number;
  incomeCents: number;
  netOffBudgetCents: number;
  allocatedCents: number;
  overspentPriorCents: number;
  uncategorizedCents: number;
}

function overspentAt(ledger: Ledger, idx: number): number {
  let total = ledger.aggs[idx]!.uncategorized;
  for (const values of ledger.chain.values()) total += Math.max(0, -values[idx]!.availableCents);
  return total;
}

/** RTA "as of" o mês `month` (ver definição no topo). */
export function readyToAssign(ledger: Ledger, month: string): ReadyToAssignBreakdown {
  const idx = ledger.months.indexOf(month);
  if (idx < 0) throw new Error(`Mês ${month} fora do ledger carregado.`);
  let incomeCents = 0;
  let netOffBudgetCents = 0;
  let overspentPriorCents = 0;
  let allocatedUpTo = 0;
  for (let i = 0; i <= idx; i++) {
    const agg = ledger.aggs[i]!;
    incomeCents += agg.income;
    netOffBudgetCents += agg.netOff;
    for (const v of agg.assigned.values()) allocatedUpTo += v;
    if (i < idx) overspentPriorCents += overspentAt(ledger, i);
  }
  const allocatedCents = month >= ledger.currentMonth ? ledger.allocationsTotalCents : allocatedUpTo;
  const uncategorizedCents = ledger.aggs[idx]!.uncategorized;
  return {
    readyToAssignCents:
      ledger.openingCents +
      incomeCents +
      netOffBudgetCents -
      allocatedCents -
      overspentPriorCents -
      uncategorizedCents,
    openingCents: ledger.openingCents,
    incomeCents,
    netOffBudgetCents,
    allocatedCents,
    overspentPriorCents,
    uncategorizedCents,
  };
}

/** Valores do envelope `categoryId` no mês `month` (zeros se não houver nada). */
export function categoryValues(ledger: Ledger, categoryId: string, month: string): CategoryMonthValues {
  const idx = ledger.months.indexOf(month);
  const values = ledger.chain.get(categoryId);
  if (idx < 0 || !values) return { carryCents: 0, assignedCents: 0, spentCents: 0, availableCents: 0 };
  return values[idx]!;
}

/**
 * Quanto dá para RETIRAR do envelope em `month` sem deixar nenhum mês daí em
 * diante negativo (ou mais negativo): `max(0, min available(c, M..último))`.
 * O dinheiro de um mês pode ter sido gasto num mês seguinte via carry.
 */
export function removableCents(ledger: Ledger, categoryId: string, month: string): number {
  const idx = ledger.months.indexOf(month);
  const values = ledger.chain.get(categoryId);
  if (idx < 0 || !values) return 0;
  let min = Number.POSITIVE_INFINITY;
  for (let i = idx; i < values.length; i++) min = Math.min(min, values[i]!.availableCents);
  return Math.max(0, min === Number.POSITIVE_INFINITY ? 0 : min);
}

// ---------------------------------------------------------------------------
// Leitura: estado do mês
// ---------------------------------------------------------------------------

export type EnvelopeStatus = 'overspent' | 'funded' | 'underfunded' | 'ok';

export interface EnvelopeView extends CategoryMonthValues {
  categoryId: string;
  categoryName: string;
  /** Meta mensal efetiva (orçamento clássico do mês, senão o padrão). */
  targetCents: number | null;
  status: EnvelopeStatus;
  archived: boolean;
}

export interface ZeroBasedState extends ReadyToAssignBreakdown {
  startMonth: string;
  month: string;
  currentMonth: string;
  overAssigned: boolean;
  totals: { carryCents: number; assignedCents: number; spentCents: number; availableCents: number };
  envelopes: EnvelopeView[];
}

async function effectiveTargets(ctx: WalletContext, month: string): Promise<Map<string, number>> {
  const rows = await ctx.db
    .select({ categoryId: budgets.categoryId, limitCents: budgets.limitCents, month: budgets.month })
    .from(budgets)
    .where(and(eq(budgets.walletId, ctx.walletId), or(eq(budgets.month, month), isNull(budgets.month))));
  const map = new Map<string, number>();
  for (const r of rows) if (r.month === null) map.set(r.categoryId, r.limitCents);
  for (const r of rows) if (r.month !== null) map.set(r.categoryId, r.limitCents);
  return map;
}

function envelopeStatus(values: CategoryMonthValues, targetCents: number | null): EnvelopeStatus {
  if (values.availableCents < 0) return 'overspent';
  if (targetCents !== null) return values.assignedCents >= targetCents ? 'funded' : 'underfunded';
  return 'ok';
}

const nameCollator = new Intl.Collator('pt-BR', { sensitivity: 'base' });

function buildState(ledger: Ledger, month: string, targets: Map<string, number>): ZeroBasedState {
  const rta = readyToAssign(ledger, month);
  const envelopes: EnvelopeView[] = [];
  const totals = { carryCents: 0, assignedCents: 0, spentCents: 0, availableCents: 0 };
  for (const [id] of ledger.chain) {
    const cat = ledger.categories.get(id);
    const values = categoryValues(ledger, id, month);
    const archived = !cat || cat.archivedAt !== null;
    const activeRoot = cat && !cat.archivedAt && !cat.parentId && cat.kind === 'expense';
    const hasValues =
      values.carryCents !== 0 || values.assignedCents !== 0 || values.spentCents !== 0 || values.availableCents !== 0;
    if (!activeRoot && !hasValues) continue;
    const targetCents = targets.get(id) ?? null;
    envelopes.push({
      categoryId: id,
      categoryName: cat?.name ?? 'Categoria',
      ...values,
      targetCents,
      status: envelopeStatus(values, targetCents),
      archived,
    });
    totals.carryCents += values.carryCents;
    totals.assignedCents += values.assignedCents;
    totals.spentCents += values.spentCents;
    totals.availableCents += values.availableCents;
  }
  envelopes.sort((a, b) => nameCollator.compare(a.categoryName, b.categoryName));
  return {
    ...rta,
    startMonth: ledger.startMonth,
    month,
    currentMonth: ledger.currentMonth,
    overAssigned: rta.readyToAssignCents < 0,
    totals,
    envelopes,
  };
}

async function requireActiveMode(ctx: WalletContext): Promise<string> {
  const mode = await getWalletBudgetMode(ctx);
  if (mode.mode !== 'zero_based' || !mode.startMonth) {
    throw new ZeroBasedError(
      409,
      'zero_based_disabled',
      'O orçamento base zero não está ativo nesta carteira. Ative com POST /api/v1/orcamentos/base-zero/ativar.',
    );
  }
  return mode.startMonth;
}

function assertMonthInRange(startMonth: string, month: string, today: string): void {
  if (month < startMonth) {
    throw new ZeroBasedError(
      422,
      'month_before_start',
      `O orçamento base zero começa em ${startMonth.slice(0, 7)}; não há dados antes disso.`,
      { start_month: startMonth.slice(0, 7) },
    );
  }
  if (monthsBetween(monthOf(today), month) > MAX_FUTURE_MONTHS) {
    throw new ZeroBasedError(
      422,
      'month_out_of_range',
      `Só é possível trabalhar até ${MAX_FUTURE_MONTHS} meses à frente do mês atual.`,
    );
  }
}

/** Estado do mês (padrão: mês corrente). `zero_based_disabled` se o modo não estiver ativo. */
export async function getZeroBasedState(
  ctx: WalletContext,
  params: { month?: string; today: string },
): Promise<ZeroBasedState> {
  const startMonth = await requireActiveMode(ctx);
  const month = params.month ? monthOf(params.month) : monthOf(params.today);
  assertMonthInRange(startMonth, month, params.today);
  const [ledger, targets] = await Promise.all([
    loadLedger(ctx, { startMonth, throughMonth: month, today: params.today }),
    effectiveTargets(ctx, month),
  ]);
  return buildState(ledger, month, targets);
}

export interface EnvelopeSnapshot {
  categoryId: string;
  categoryName: string;
  month: string;
  availableCents: number;
}

/**
 * Envelope de um lançamento recém-criado (resposta de `POST /lancamentos` no
 * modo base zero). `null` se o modo não está ativo, o mês é anterior ao
 * início ou o lançamento não cai numa raiz de despesa / conta do orçamento.
 */
export async function getEnvelopeForTransaction(
  ctx: WalletContext,
  params: { categoryId: string | null; accountId: string; occurredOn: string; today: string },
): Promise<EnvelopeSnapshot | null> {
  if (!params.categoryId) return null;
  const mode = await getWalletBudgetMode(ctx);
  if (mode.mode !== 'zero_based' || !mode.startMonth) return null;
  const [account] = await ctx.db
    .select({ type: financialAccounts.type })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, params.accountId)))
    .limit(1);
  if (!account || !isInBudgetAccountType(account.type)) return null;
  const month = monthOf(params.occurredOn);
  if (month < mode.startMonth) return null;
  const ledger = await loadLedger(ctx, { startMonth: mode.startMonth, throughMonth: month, today: params.today });
  const root = expenseRootOf(ledger.categories, params.categoryId);
  if (!root) return null;
  return {
    categoryId: root,
    categoryName: ledger.categories.get(root)?.name ?? 'Categoria',
    month,
    availableCents: categoryValues(ledger, root, month).availableCents,
  };
}

// ---------------------------------------------------------------------------
// Ativação / desativação
// ---------------------------------------------------------------------------

export interface PendingCardReconciliation {
  accountId: string;
  accountName: string;
  previousBalanceCents: number;
  balanceAdjustmentCents: number;
  newBalanceCents: number;
  openTotalCents: number;
}

/**
 * Cartões com ciclo de fatura CONFIGURADO (dia de fechamento e vencimento)
 * mas ainda não ativado — a reconciliação do saldo legado
 * (`activateCardCycle`, `POST /api/v1/faturas/ativar`) ainda não rodou para
 * eles. Devolve a PRÉVIA da reconciliação de cada um (nada é gravado).
 */
export async function listPendingCardReconciliations(
  ctx: WalletContext,
  today: string,
): Promise<PendingCardReconciliation[]> {
  const cards = await ctx.db
    .select({ id: financialAccounts.id })
    .from(financialAccounts)
    .where(
      and(
        eq(financialAccounts.walletId, ctx.walletId),
        eq(financialAccounts.type, 'credit_card'),
        isNull(financialAccounts.archivedAt),
        isNull(financialAccounts.cardInvoicesStartedOn),
        sql`${financialAccounts.closingDay} is not null`,
        sql`${financialAccounts.dueDay} is not null`,
      ),
    );
  const pending: PendingCardReconciliation[] = [];
  for (const card of cards) {
    const preview = await activateCardCycle(ctx, card.id, { confirm: false, today });
    pending.push({
      accountId: preview.accountId,
      accountName: preview.accountName,
      previousBalanceCents: preview.previousBalanceCents,
      balanceAdjustmentCents: preview.balanceAdjustmentCents,
      newBalanceCents: preview.newBalanceCents,
      openTotalCents: preview.openTotalCents,
    });
  }
  return pending;
}

export interface ActivateZeroBasedResult {
  activated: boolean;
  alreadyActive: boolean;
  /** Alocações de uma ativação anterior (mês ≥ início) que voltam a contar. */
  reusedAllocationCount: number;
  /** Gasto já lançado desde o início que aparece como excesso até ser coberto. */
  unbudgetedSpentCents: number;
  state: ZeroBasedState;
}

/**
 * Ativa o orçamento base zero (só owner). Exige que a reconciliação do saldo
 * legado de CADA cartão com ciclo de fatura configurado já tenha rodado
 * (`POST /api/v1/faturas/ativar` com `confirm: true`): ela ajusta
 * `initial_balance_cents` do cartão, e fazer isso antes da ativação evita
 * que o RTA "pule" depois. Sem isso ⇒ 409 `card_reconciliation_pending`
 * com a prévia de cada cartão pendente.
 */
export async function activateZeroBased(
  ctx: WalletContext,
  params: { startMonth?: string; today: string },
): Promise<ActivateZeroBasedResult> {
  if (ctx.role !== 'owner') {
    throw new ZeroBasedError(403, 'owner_required', 'Só o dono da carteira pode ativar o orçamento base zero.');
  }
  const currentMonth = monthOf(params.today);
  const startMonth = params.startMonth ? monthOf(params.startMonth) : currentMonth;
  if (startMonth > currentMonth || monthsBetween(startMonth, currentMonth) > MAX_PAST_START_MONTHS) {
    throw new ZeroBasedError(
      422,
      'month_out_of_range',
      `O início precisa estar entre ${MAX_PAST_START_MONTHS} meses atrás e o mês atual.`,
    );
  }

  const current = await getWalletBudgetMode(ctx);
  if (current.mode !== 'zero_based') {
    const pending = await listPendingCardReconciliations(ctx, params.today);
    if (pending.length > 0) {
      throw new ZeroBasedError(
        409,
        'card_reconciliation_pending',
        `Antes de ativar o orçamento base zero, ative o ciclo de fatura (com a reconciliação do saldo) destes cartões: ${pending
          .map((p) => p.accountName)
          .join(', ')}. Use POST /api/v1/faturas/ativar com confirm: true para cada um.`,
        {
          pending_cards: pending.map((p) => ({
            account: { id: p.accountId, name: p.accountName },
            previous_balance_cents: p.previousBalanceCents,
            balance_adjustment_cents: p.balanceAdjustmentCents,
            new_balance_cents: p.newBalanceCents,
            open_total_cents: p.openTotalCents,
          })),
        },
      );
    }
  }

  const outcome = await ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    await lockZeroBasedWallet(txCtx);
    const mode = await getWalletBudgetMode(txCtx);
    if (mode.mode === 'zero_based' && mode.startMonth) {
      return { activated: false, startMonth: mode.startMonth };
    }
    await tx
      .update(wallets)
      .set({ budgetMode: 'zero_based', zbbStartMonth: startMonth })
      .where(eq(wallets.id, ctx.walletId));
    return { activated: true, startMonth };
  });

  const [reused] = await ctx.db
    .select({ count: sql<number>`count(*)::int` })
    .from(budgetAllocations)
    .where(and(eq(budgetAllocations.walletId, ctx.walletId), gte(budgetAllocations.month, outcome.startMonth)));
  const ledger = await loadLedger(ctx, {
    startMonth: outcome.startMonth,
    throughMonth: currentMonth,
    today: params.today,
  });
  const idx = ledger.months.indexOf(currentMonth);
  let unbudgetedSpentCents = 0;
  for (let i = 0; i <= idx; i++) unbudgetedSpentCents += overspentAt(ledger, i);

  return {
    activated: outcome.activated,
    alreadyActive: !outcome.activated,
    reusedAllocationCount: Number(reused?.count ?? 0),
    unbudgetedSpentCents,
    state: buildState(ledger, currentMonth, await effectiveTargets(ctx, currentMonth)),
  };
}

export interface ZeroBasedActivationPreview {
  /** Já está em base zero: os números são os do estado atual. */
  alreadyActive: boolean;
  startMonth: string;
  openingCents: number;
  readyToAssignCents: number;
  /** Gasto já lançado desde o início que aparece como excesso até ser coberto. */
  unbudgetedSpentCents: number;
  /** Alocações de uma ativação anterior (mês ≥ início) que voltariam a contar. */
  reusedAllocationCount: number;
  /** Cartões que bloqueiam a ativação (`card_reconciliation_pending`) até ativar o ciclo de fatura. */
  pendingCards: PendingCardReconciliation[];
}

/**
 * Prévia de `activateZeroBased` (só owner, NADA é gravado): mesmos números
 * que a ativação devolveria agora, mais os cartões pendentes de reconciliação
 * que a fariam falhar. Valida o `startMonth` com as mesmas regras.
 */
export async function previewZeroBasedActivation(
  ctx: WalletContext,
  params: { startMonth?: string; today: string },
): Promise<ZeroBasedActivationPreview> {
  if (ctx.role !== 'owner') {
    throw new ZeroBasedError(403, 'owner_required', 'Só o dono da carteira pode ativar o orçamento base zero.');
  }
  const currentMonth = monthOf(params.today);
  const requestedStart = params.startMonth ? monthOf(params.startMonth) : currentMonth;
  if (requestedStart > currentMonth || monthsBetween(requestedStart, currentMonth) > MAX_PAST_START_MONTHS) {
    throw new ZeroBasedError(
      422,
      'month_out_of_range',
      `O início precisa estar entre ${MAX_PAST_START_MONTHS} meses atrás e o mês atual.`,
    );
  }

  const mode = await getWalletBudgetMode(ctx);
  const alreadyActive = mode.mode === 'zero_based' && !!mode.startMonth;
  const startMonth = alreadyActive ? mode.startMonth! : requestedStart;
  const pendingCards = alreadyActive ? [] : await listPendingCardReconciliations(ctx, params.today);

  const [[reused], ledger] = await Promise.all([
    ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(budgetAllocations)
      .where(and(eq(budgetAllocations.walletId, ctx.walletId), gte(budgetAllocations.month, startMonth))),
    loadLedger(ctx, { startMonth, throughMonth: currentMonth, today: params.today }),
  ]);
  const idx = ledger.months.indexOf(currentMonth);
  let unbudgetedSpentCents = 0;
  for (let i = 0; i <= idx; i++) unbudgetedSpentCents += overspentAt(ledger, i);
  const rta = readyToAssign(ledger, currentMonth);

  return {
    alreadyActive,
    startMonth,
    openingCents: rta.openingCents,
    readyToAssignCents: rta.readyToAssignCents,
    unbudgetedSpentCents,
    reusedAllocationCount: Number(reused?.count ?? 0),
    pendingCards,
  };
}

/** Volta ao modo clássico (só owner). Alocações ficam no histórico. Idempotente. */
export async function deactivateZeroBased(ctx: WalletContext): Promise<{ deactivated: boolean }> {
  if (ctx.role !== 'owner') {
    throw new ZeroBasedError(403, 'owner_required', 'Só o dono da carteira pode desativar o orçamento base zero.');
  }
  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    await lockZeroBasedWallet(txCtx);
    const mode = await getWalletBudgetMode(txCtx);
    if (mode.mode !== 'zero_based') return { deactivated: false };
    await tx.update(wallets).set({ budgetMode: 'classic' }).where(eq(wallets.id, ctx.walletId));
    return { deactivated: true };
  });
}

// ---------------------------------------------------------------------------
// Escritas no ledger
// ---------------------------------------------------------------------------

type AllocationRow = typeof budgetAllocations.$inferSelect;

/** Categoria alvo de alocação: raiz de despesa ativa da carteira. */
async function assertAllocatableCategory(ctx: WalletContext, categoryId: string): Promise<CategoryInfo> {
  const [cat] = await ctx.db
    .select({
      id: categories.id,
      name: categories.name,
      kind: categories.kind,
      parentId: categories.parentId,
      archivedAt: categories.archivedAt,
    })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)))
    .limit(1);
  if (!cat || cat.archivedAt) {
    throw new ZeroBasedError(422, 'category_not_found', 'Categoria não encontrada (ou arquivada).');
  }
  if (cat.kind !== 'expense') {
    throw new ZeroBasedError(
      422,
      'category_not_expense',
      `"${cat.name}" é uma categoria de receita; só se aloca em categorias de despesa.`,
    );
  }
  if (cat.parentId) {
    throw new ZeroBasedError(
      422,
      'category_not_root',
      `"${cat.name}" é uma subcategoria; aloque na categoria principal (o gasto da subcategoria soma no pai).`,
      { parent_category_id: cat.parentId },
    );
  }
  return cat;
}

function insufficientBalance(categoryName: string, availableCents: number): ZeroBasedError {
  return new ZeroBasedError(
    422,
    'insufficient_category_balance',
    `Saldo insuficiente em "${categoryName}": dá para retirar no máximo ${(availableCents / 100).toFixed(2)} sem deixar a categoria negativa.`,
    { available_cents: availableCents },
  );
}

function idempotencyConflict(): ZeroBasedError {
  return new ZeroBasedError(
    409,
    'idempotency_key_conflict',
    'Esta Idempotency-Key já foi usada com um corpo diferente. Gere uma chave nova para uma operação nova.',
  );
}

async function findByExternalIds(txCtx: WalletContext, externalIds: string[]): Promise<AllocationRow[]> {
  return txCtx.db
    .select()
    .from(budgetAllocations)
    .where(and(eq(budgetAllocations.walletId, txCtx.walletId), inArray(budgetAllocations.externalId, externalIds)));
}

async function groupRows(txCtx: WalletContext, groupId: string): Promise<AllocationRow[]> {
  return txCtx.db
    .select()
    .from(budgetAllocations)
    .where(and(eq(budgetAllocations.walletId, txCtx.walletId), eq(budgetAllocations.groupId, groupId)))
    .orderBy(budgetAllocations.amountCents);
}

function baseRow(ctx: WalletContext, groupId: string, note: string | null) {
  return {
    walletId: ctx.walletId,
    groupId,
    createdByUserId: ctx.userId,
    apiKeyId: ctx.apiKeyId ?? null,
    note,
  };
}

export interface AllocationWriteResult {
  changed: boolean;
  idempotentReplay: boolean;
  groupId: string | null;
  deltaCents: number;
  month: string;
  category: { id: string; name: string } & CategoryMonthValues;
  readyToAssignCents: number;
  overAssigned: boolean;
}

export type AllocateOperation = 'assign' | 'unassign' | 'set';

/**
 * Atribui (`assign`, +X), retira (`unassign`, −X — recusa se a categoria
 * ficaria negativa) ou define (`set`, insere a diferença até o alvo) o valor
 * alocado de uma categoria no mês. Atribuir mais que o RTA é permitido
 * (`overAssigned: true`). `externalId` (Idempotency-Key) vale para
 * assign/unassign; `set` já é idempotente por natureza (repetir ⇒ diferença 0).
 */
export async function allocate(
  ctx: WalletContext,
  params: {
    categoryId: string;
    month: string;
    operation: AllocateOperation;
    amountCents: number;
    externalId?: string;
    note?: string | null;
    today: string;
  },
): Promise<AllocationWriteResult> {
  if (!Number.isSafeInteger(params.amountCents) || params.amountCents < 0) {
    throw new ZeroBasedError(422, 'invalid_amount', 'Valor inválido.');
  }
  if (params.operation !== 'set' && params.amountCents === 0) {
    throw new ZeroBasedError(422, 'invalid_amount', 'O valor precisa ser maior que zero.');
  }
  const month = monthOf(params.month);

  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    await lockZeroBasedWallet(txCtx);
    const startMonth = await requireActiveMode(txCtx);
    assertMonthInRange(startMonth, month, params.today);
    const cat = await assertAllocatableCategory(txCtx, params.categoryId);

    const externalId =
      params.operation !== 'set' && params.externalId ? `assign:${params.externalId}` : null;
    if (externalId && params.externalId) {
      const existing = await findByExternalIds(txCtx, [externalId, `move:${params.externalId}:from`]);
      if (existing.length > 0) {
        const row = existing[0]!;
        const expected = params.operation === 'assign' ? params.amountCents : -params.amountCents;
        if (
          row.externalId !== externalId ||
          row.categoryId !== cat.id ||
          row.month !== month ||
          row.amountCents !== expected
        ) {
          throw idempotencyConflict();
        }
        return resultFor(txCtx, { startMonth, month, cat, today: params.today, groupId: row.groupId, delta: row.amountCents, changed: false, replay: true });
      }
    }

    const ledger = await loadLedger(txCtx, { startMonth, throughMonth: month, today: params.today });
    const before = categoryValues(ledger, cat.id, month);
    let delta: number;
    if (params.operation === 'assign') delta = params.amountCents;
    else if (params.operation === 'unassign') delta = -params.amountCents;
    else delta = params.amountCents - before.assignedCents;

    if (delta === 0) {
      return buildResult(ledger, { month, cat, groupId: null, delta: 0, changed: false, replay: false });
    }
    if (delta < 0) {
      const removable = removableCents(ledger, cat.id, month);
      if (-delta > removable) throw insufficientBalance(cat.name, removable);
    }

    const groupId = randomUUID();
    await tx.insert(budgetAllocations).values({
      ...baseRow(ctx, groupId, params.note ?? null),
      month,
      categoryId: cat.id,
      amountCents: delta,
      kind: 'assign',
      externalId,
    });
    return resultFor(txCtx, { startMonth, month, cat, today: params.today, groupId, delta, changed: true, replay: false });
  });
}

async function resultFor(
  txCtx: WalletContext,
  p: {
    startMonth: string;
    month: string;
    cat: CategoryInfo;
    today: string;
    groupId: string | null;
    delta: number;
    changed: boolean;
    replay: boolean;
  },
): Promise<AllocationWriteResult> {
  const ledger = await loadLedger(txCtx, { startMonth: p.startMonth, throughMonth: p.month, today: p.today });
  return buildResult(ledger, p);
}

function buildResult(
  ledger: Ledger,
  p: { month: string; cat: CategoryInfo; groupId: string | null; delta: number; changed: boolean; replay: boolean },
): AllocationWriteResult {
  const rta = readyToAssign(ledger, ledger.currentMonth).readyToAssignCents;
  return {
    changed: p.changed,
    idempotentReplay: p.replay,
    groupId: p.groupId,
    deltaCents: p.delta,
    month: p.month,
    category: { id: p.cat.id, name: p.cat.name, ...categoryValues(ledger, p.cat.id, p.month) },
    readyToAssignCents: rta,
    overAssigned: rta < 0,
  };
}

export interface MoveResult {
  changed: boolean;
  idempotentReplay: boolean;
  groupId: string;
  month: string;
  amountCents: number;
  from: { id: string; name: string } & CategoryMonthValues;
  to: { id: string; name: string } & CategoryMonthValues;
  readyToAssignCents: number;
}

/**
 * Move `amountCents` entre duas categorias no mesmo mês: duas linhas `move`
 * com o mesmo `group_id`. Idempotência pela chave com sufixo por perna
 * (`move:<chave>:from` / `move:<chave>:to`) — nunca a mesma `external_id` nas
 * duas linhas (colidiria no UNIQUE). Recusa se a origem ficaria negativa,
 * salvo `allowNegative`.
 */
export async function moveBetweenCategories(
  ctx: WalletContext,
  params: {
    fromCategoryId: string;
    toCategoryId: string;
    month: string;
    amountCents: number;
    allowNegative?: boolean;
    externalId?: string;
    note?: string | null;
    today: string;
  },
): Promise<MoveResult> {
  if (!Number.isSafeInteger(params.amountCents) || params.amountCents <= 0) {
    throw new ZeroBasedError(422, 'invalid_amount', 'O valor precisa ser maior que zero.');
  }
  if (params.fromCategoryId === params.toCategoryId) {
    throw new ZeroBasedError(422, 'same_category', 'Origem e destino precisam ser categorias diferentes.');
  }
  const month = monthOf(params.month);

  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    await lockZeroBasedWallet(txCtx);
    const startMonth = await requireActiveMode(txCtx);
    assertMonthInRange(startMonth, month, params.today);
    const from = await assertAllocatableCategory(txCtx, params.fromCategoryId);
    const to = await assertAllocatableCategory(txCtx, params.toCategoryId);

    const fromKey = params.externalId ? `move:${params.externalId}:from` : null;
    const toKey = params.externalId ? `move:${params.externalId}:to` : null;
    const finish = async (groupId: string, changed: boolean, replay: boolean): Promise<MoveResult> => {
      const ledger = await loadLedger(txCtx, { startMonth, throughMonth: month, today: params.today });
      return {
        changed,
        idempotentReplay: replay,
        groupId,
        month,
        amountCents: params.amountCents,
        from: { id: from.id, name: from.name, ...categoryValues(ledger, from.id, month) },
        to: { id: to.id, name: to.name, ...categoryValues(ledger, to.id, month) },
        readyToAssignCents: readyToAssign(ledger, ledger.currentMonth).readyToAssignCents,
      };
    };

    if (fromKey && params.externalId) {
      const existing = await findByExternalIds(txCtx, [fromKey, `assign:${params.externalId}`]);
      if (existing.length > 0) {
        const outLeg = existing[0]!;
        if (outLeg.externalId !== fromKey) throw idempotencyConflict();
        const legs = await groupRows(txCtx, outLeg.groupId);
        const inLeg = legs.find((l) => l.externalId === toKey);
        if (
          outLeg.categoryId !== from.id ||
          inLeg?.categoryId !== to.id ||
          outLeg.month !== month ||
          outLeg.amountCents !== -params.amountCents
        ) {
          throw idempotencyConflict();
        }
        return finish(outLeg.groupId, false, true);
      }
    }

    if (!params.allowNegative) {
      const ledger = await loadLedger(txCtx, { startMonth, throughMonth: month, today: params.today });
      const removable = removableCents(ledger, from.id, month);
      if (params.amountCents > removable) throw insufficientBalance(from.name, removable);
    }

    const groupId = randomUUID();
    const note = params.note ?? null;
    await tx.insert(budgetAllocations).values([
      { ...baseRow(ctx, groupId, note), month, categoryId: from.id, amountCents: -params.amountCents, kind: 'move', externalId: fromKey },
      { ...baseRow(ctx, groupId, note), month, categoryId: to.id, amountCents: params.amountCents, kind: 'move', externalId: toKey },
    ]);
    return finish(groupId, true, false);
  });
}

export interface AutoFillResult {
  groupId: string | null;
  month: string;
  filled: Array<{ categoryId: string; categoryName: string; targetCents: number; amountCents: number }>;
  /** Metas que ficaram sem cobertura total por falta de RTA. */
  unfunded: Array<{ categoryId: string; categoryName: string; missingCents: number }>;
  readyToAssignCents: number;
}

/**
 * Distribui pelas metas: para cada categoria raiz com meta efetiva no mês
 * (orçamento clássico do mês, senão o padrão), em ordem alfabética, atribui
 * `max(0, meta − alocado no mês)` limitado pelo RTA restante (do mês
 * corrente). Repetir não duplica (a diferença já é 0).
 */
export async function autoFillFromTargets(
  ctx: WalletContext,
  params: { month: string; today: string },
): Promise<AutoFillResult> {
  const month = monthOf(params.month);
  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    await lockZeroBasedWallet(txCtx);
    const startMonth = await requireActiveMode(txCtx);
    assertMonthInRange(startMonth, month, params.today);
    const [ledger, targets] = await Promise.all([
      loadLedger(txCtx, { startMonth, throughMonth: month, today: params.today }),
      effectiveTargets(txCtx, month),
    ]);

    const candidates = [...targets.entries()]
      .map(([categoryId, targetCents]) => ({ cat: ledger.categories.get(categoryId), targetCents }))
      .filter(
        (c): c is { cat: CategoryInfo; targetCents: number } =>
          !!c.cat && !c.cat.archivedAt && !c.cat.parentId && c.cat.kind === 'expense',
      )
      .sort((a, b) => nameCollator.compare(a.cat.name, b.cat.name));

    let remaining = readyToAssign(ledger, ledger.currentMonth).readyToAssignCents;
    const filled: AutoFillResult['filled'] = [];
    const unfunded: AutoFillResult['unfunded'] = [];
    for (const { cat, targetCents } of candidates) {
      const need = Math.max(0, targetCents - categoryValues(ledger, cat.id, month).assignedCents);
      if (need === 0) continue;
      const give = Math.max(0, Math.min(need, remaining));
      if (give > 0) {
        filled.push({ categoryId: cat.id, categoryName: cat.name, targetCents, amountCents: give });
        remaining -= give;
      }
      if (give < need) unfunded.push({ categoryId: cat.id, categoryName: cat.name, missingCents: need - give });
    }

    let groupId: string | null = null;
    if (filled.length > 0) {
      const gid = randomUUID();
      groupId = gid;
      await tx.insert(budgetAllocations).values(
        filled.map((f) => ({
          ...baseRow(ctx, gid, null),
          month,
          categoryId: f.categoryId,
          amountCents: f.amountCents,
          kind: 'auto_fill' as const,
          externalId: null,
        })),
      );
    }
    return { groupId, month, filled, unfunded, readyToAssignCents: remaining };
  });
}

export interface AllocationGroupView {
  groupId: string;
  kind: AllocationRow['kind'];
  month: string;
  createdAt: Date;
  createdByUserId: string;
  note: string | null;
  reversed: boolean;
  legs: Array<{
    id: string;
    categoryId: string;
    categoryName: string;
    amountCents: number;
    kind: AllocationRow['kind'];
  }>;
}

/** Histórico de operações (por `group_id`), mais recentes primeiro. */
export async function listAllocationGroups(
  ctx: WalletContext,
  params: { month?: string; limit?: number; groupIds?: string[] } = {},
): Promise<AllocationGroupView[]> {
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
  const month = params.month ? monthOf(params.month) : undefined;
  if (params.groupIds && params.groupIds.length === 0) return [];
  const groups = await ctx.db
    .select({ groupId: budgetAllocations.groupId, last: sql<string>`max(${budgetAllocations.createdAt})` })
    .from(budgetAllocations)
    .where(
      and(
        eq(budgetAllocations.walletId, ctx.walletId),
        month ? eq(budgetAllocations.month, month) : undefined,
        params.groupIds ? inArray(budgetAllocations.groupId, params.groupIds) : undefined,
      ),
    )
    .groupBy(budgetAllocations.groupId)
    .orderBy(desc(sql`max(${budgetAllocations.createdAt})`))
    .limit(limit);
  if (groups.length === 0) return [];
  const rows = await ctx.db
    .select({
      id: budgetAllocations.id,
      groupId: budgetAllocations.groupId,
      month: budgetAllocations.month,
      categoryId: budgetAllocations.categoryId,
      categoryName: categories.name,
      amountCents: budgetAllocations.amountCents,
      kind: budgetAllocations.kind,
      note: budgetAllocations.note,
      createdAt: budgetAllocations.createdAt,
      createdByUserId: budgetAllocations.createdByUserId,
    })
    .from(budgetAllocations)
    .innerJoin(
      categories,
      and(eq(categories.id, budgetAllocations.categoryId), eq(categories.walletId, budgetAllocations.walletId)),
    )
    .where(
      and(
        eq(budgetAllocations.walletId, ctx.walletId),
        inArray(
          budgetAllocations.groupId,
          groups.map((g) => g.groupId),
        ),
      ),
    )
    .orderBy(budgetAllocations.createdAt, budgetAllocations.amountCents);

  return groups.map((g) => {
    const legs = rows.filter((r) => r.groupId === g.groupId);
    const original = legs.filter((l) => l.kind !== 'reversal');
    const first = original[0] ?? legs[0]!;
    return {
      groupId: g.groupId,
      kind: first.kind,
      month: first.month,
      createdAt: first.createdAt,
      createdByUserId: first.createdByUserId,
      note: first.note,
      reversed: legs.some((l) => l.kind === 'reversal'),
      legs: legs.map((l) => ({
        id: l.id,
        categoryId: l.categoryId,
        categoryName: l.categoryName,
        amountCents: l.amountCents,
        kind: l.kind,
      })),
    };
  });
}

/**
 * Desfaz uma operação inserindo as linhas inversas (`reversal`, mesmo
 * `group_id` — nada é apagado). Idempotente: grupo já estornado ⇒
 * `changed: false`. Retirar de volta de uma categoria que já gastou o
 * dinheiro ⇒ 422 `insufficient_category_balance`, salvo `allowNegative`.
 */
export async function reverseAllocationGroup(
  ctx: WalletContext,
  params: { groupId: string; allowNegative?: boolean; today: string },
): Promise<{ changed: boolean; group: AllocationGroupView }> {
  const changed = await ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    await lockZeroBasedWallet(txCtx);
    const startMonth = await requireActiveMode(txCtx);
    const rows = await groupRows(txCtx, params.groupId);
    if (rows.length === 0) throw new ZeroBasedError(404, 'not_found', 'Operação não encontrada.');
    if (rows.some((r) => r.kind === 'reversal')) return false;

    if (!params.allowNegative) {
      const throughMonth = rows.reduce((m, r) => maxMonth(m, r.month), startMonth);
      const ledger = await loadLedger(txCtx, { startMonth, throughMonth, today: params.today });
      const removal = new Map<string, { categoryId: string; month: string; cents: number }>();
      for (const r of rows) {
        if (r.amountCents <= 0 || r.month < startMonth) continue;
        const key = `${r.categoryId}|${r.month}`;
        const entry = removal.get(key) ?? { categoryId: r.categoryId, month: r.month, cents: 0 };
        entry.cents += r.amountCents;
        removal.set(key, entry);
      }
      for (const entry of removal.values()) {
        const removable = removableCents(ledger, entry.categoryId, entry.month);
        if (entry.cents > removable) {
          throw insufficientBalance(ledger.categories.get(entry.categoryId)?.name ?? 'Categoria', removable);
        }
      }
    }

    await tx.insert(budgetAllocations).values(
      rows.map((r) => ({
        ...baseRow(ctx, params.groupId, null),
        month: r.month,
        categoryId: r.categoryId,
        amountCents: -r.amountCents,
        kind: 'reversal' as const,
        externalId: null,
      })),
    );
    return true;
  });

  const [group] = await listAllocationGroups(ctx, { groupIds: [params.groupId] });
  if (!group) throw new ZeroBasedError(404, 'not_found', 'Operação não encontrada.');
  return { changed, group };
}

// ---------------------------------------------------------------------------
// Proteções de hierarquia de categoria (chamadas por `dal/categories.ts`)
// ---------------------------------------------------------------------------

async function categoriesWithAllocations(
  txCtx: WalletContext,
  startMonth: string,
  categoryIds: string[],
): Promise<string[]> {
  if (categoryIds.length === 0) return [];
  const rows = await txCtx.db
    .selectDistinct({ categoryId: budgetAllocations.categoryId })
    .from(budgetAllocations)
    .where(
      and(
        eq(budgetAllocations.walletId, txCtx.walletId),
        gte(budgetAllocations.month, startMonth),
        inArray(budgetAllocations.categoryId, categoryIds),
      ),
    );
  return rows.map((r) => r.categoryId);
}

/**
 * Trocar o pai de uma categoria (ou desarquivar uma subcategoria) muda para
 * qual envelope o gasto histórico dela vai. No modo base zero isso quebraria
 * a conservação do RTA ⇒ 409 `category_has_allocations` se a categoria, o pai
 * atual ou o novo pai tiverem alocações. Roda DENTRO da transação de quem
 * chama, depois da trava. No modo clássico não faz nada.
 */
export async function assertCategoryHierarchyChangeAllowed(
  txCtx: WalletContext,
  categoryIds: Array<string | null | undefined>,
): Promise<void> {
  const mode = await getWalletBudgetMode(txCtx);
  if (mode.mode !== 'zero_based' || !mode.startMonth) return;
  await lockZeroBasedWallet(txCtx);
  const ids = [...new Set(categoryIds.filter((id): id is string => !!id))];
  const blocked = await categoriesWithAllocations(txCtx, mode.startMonth, ids);
  if (blocked.length > 0) {
    throw new ZeroBasedError(
      409,
      'category_has_allocations',
      'Com o orçamento base zero ativo, não é possível mudar a hierarquia de uma categoria que tem (ou cujo pai tem) dinheiro alocado: o gasto histórico mudaria de envelope.',
      { category_ids: blocked },
    );
  }
}

/**
 * Arquivar uma categoria no modo base zero: recusa (409) se o envelope dela
 * (ou do pai, para subcategoria) tem disponível ≠ 0 no mês corrente
 * (`category_has_balance` — mova o saldo antes) ou recebeu alocações
 * (`category_has_allocations`: o gasto dela passaria a contar como "sem
 * categoria" e seria descontado duas vezes do RTA).
 */
export async function assertCategoryArchiveAllowed(
  txCtx: WalletContext,
  category: { id: string; parentId: string | null },
  today: string,
): Promise<void> {
  const mode = await getWalletBudgetMode(txCtx);
  if (mode.mode !== 'zero_based' || !mode.startMonth) return;
  await lockZeroBasedWallet(txCtx);
  const startMonth = mode.startMonth;
  const rootId = category.parentId ?? category.id;
  const ledger = await loadLedger(txCtx, { startMonth, throughMonth: monthOf(today), today });
  const available = categoryValues(ledger, category.id, ledger.currentMonth).availableCents;
  if (!category.parentId && available !== 0) {
    throw new ZeroBasedError(
      409,
      'category_has_balance',
      `A categoria tem ${(available / 100).toFixed(2)} disponível no orçamento base zero. Mova o saldo para outra categoria (POST /api/v1/orcamentos/base-zero/movimentacoes) antes de arquivar.`,
      { available_cents: available },
    );
  }
  const blocked = await categoriesWithAllocations(txCtx, startMonth, [category.id, rootId]);
  if (blocked.length > 0) {
    throw new ZeroBasedError(
      409,
      'category_has_allocations',
      'Com o orçamento base zero ativo, não é possível arquivar uma categoria que recebeu alocações (ou subcategoria de uma): o gasto dela passaria a contar como "sem categoria". Renomeie em vez de arquivar, ou desative o modo base zero.',
      { category_ids: blocked },
    );
  }
}
