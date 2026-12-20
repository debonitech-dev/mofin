import 'server-only';
import { sql } from 'drizzle-orm';
import { listAccounts } from './accounts';
import type { WalletContext } from './context';

/**
 * Relatórios agregados do dashboard (T3.4). Todas as queries filtram por
 * `ctx.walletId` e ignoram lançamentos deletados (`deleted_at is null`) e
 * transferências (`type <> 'transfer'`), que não entram em receita/despesa.
 *
 * Decisão de escopo (ver plano §Onda 3 / T3.4): as queries de orçamento aqui
 * leem `budgets`/`transactions`/`categories` diretamente em vez de depender
 * de `dal/budgets.ts` (T3.3, em paralelo nesta onda) — evita acoplamento
 * cruzado entre tarefas concorrentes. Assume-se (mesma convenção de T3.3)
 * que orçamentos são definidos só em categorias de topo (`parent_id is
 * null`) e que o gasto de subcategorias soma no pai.
 */

// ---------------------------------------------------------------------------
// Saldo total e por conta
// ---------------------------------------------------------------------------

export interface WalletBalanceSummary {
  totalCents: number;
  accounts: Array<{ id: string; name: string; balanceCents: number }>;
}

/** Saldo total da carteira (soma de todas as contas ativas) e por conta. */
export async function getWalletBalanceSummary(ctx: WalletContext): Promise<WalletBalanceSummary> {
  const accounts = await listAccounts(ctx);
  const totalCents = accounts.reduce((sum, a) => sum + a.balanceCents, 0);
  return {
    totalCents,
    accounts: accounts.map((a) => ({ id: a.id, name: a.name, balanceCents: a.balanceCents })),
  };
}

// ---------------------------------------------------------------------------
// Donut por categoria (mês selecionado)
// ---------------------------------------------------------------------------

export interface CategoryBreakdownSlice {
  categoryId: string | null;
  categoryName: string;
  color: string | null;
  amountCents: number;
}

interface CategoryBreakdownRow {
  [column: string]: unknown;
  categoryId: string | null;
  categoryName: string;
  color: string | null;
  amountCents: number | string;
}

/** Soma de despesas por categoria no mês informado (`YYYY-MM`), maior → menor. */
export async function getCategoryBreakdown(
  ctx: WalletContext,
  month: string,
): Promise<CategoryBreakdownSlice[]> {
  const { from, to } = monthRange(month);
  const result = (await ctx.db.execute(sql`
    select
      t.category_id as "categoryId",
      coalesce(c.name, 'Sem categoria') as "categoryName",
      c.color as "color",
      sum(t.amount_cents) as "amountCents"
    from transactions t
    left join categories c on c.id = t.category_id and c.wallet_id = t.wallet_id
    where t.wallet_id = ${ctx.walletId}
      and t.deleted_at is null
      and t.type = 'expense'
      and t.occurred_on >= ${from}
      and t.occurred_on <= ${to}
    group by t.category_id, c.name, c.color
    order by sum(t.amount_cents) desc
  `)) as unknown as { rows: CategoryBreakdownRow[] };

  return result.rows.map((row) => ({
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    color: row.color,
    amountCents: Number(row.amountCents),
  }));
}

// ---------------------------------------------------------------------------
// Barras receitas x despesas (últimos N meses)
// ---------------------------------------------------------------------------

export interface MonthlyIncomeExpense {
  /** `YYYY-MM`. */
  month: string;
  incomeCents: number;
  expenseCents: number;
}

interface MonthlyTotalsRow {
  [column: string]: unknown;
  month: string;
  type: 'income' | 'expense';
  amountCents: number | string;
}

/**
 * Receitas e despesas somadas por mês, para os `monthsBack` meses terminados
 * no mês de `reference` (inclusive). Meses sem lançamento aparecem com 0.
 */
export async function getMonthlyIncomeExpense(
  ctx: WalletContext,
  options: { monthsBack?: number; reference?: string } = {},
): Promise<MonthlyIncomeExpense[]> {
  const monthsBack = options.monthsBack ?? 12;
  const referenceMonth = options.reference ?? currentMonth();
  const months = lastMonths(referenceMonth, monthsBack);
  const firstMonthStart = monthRange(months[0]!).from;
  const lastMonthEnd = monthRange(months[months.length - 1]!).to;

  const result = (await ctx.db.execute(sql`
    select
      to_char(date_trunc('month', t.occurred_on::date), 'YYYY-MM') as "month",
      t.type as "type",
      sum(t.amount_cents) as "amountCents"
    from transactions t
    where t.wallet_id = ${ctx.walletId}
      and t.deleted_at is null
      and t.type in ('income', 'expense')
      and t.occurred_on >= ${firstMonthStart}
      and t.occurred_on <= ${lastMonthEnd}
    group by 1, 2
  `)) as unknown as { rows: MonthlyTotalsRow[] };

  const byMonth = new Map<string, { incomeCents: number; expenseCents: number }>();
  for (const m of months) byMonth.set(m, { incomeCents: 0, expenseCents: 0 });
  for (const row of result.rows) {
    const bucket = byMonth.get(row.month);
    if (!bucket) continue;
    if (row.type === 'income') bucket.incomeCents = Number(row.amountCents);
    else bucket.expenseCents = Number(row.amountCents);
  }

  return months.map((month) => ({ month, ...byMonth.get(month)! }));
}

// ---------------------------------------------------------------------------
// Progresso de orçamentos (mês selecionado)
// ---------------------------------------------------------------------------

export type BudgetProgressStatus = 'ok' | 'warning' | 'exceeded';

export interface BudgetProgress {
  categoryId: string;
  categoryName: string;
  limitCents: number;
  spentCents: number;
  pct: number;
  status: BudgetProgressStatus;
}

interface BudgetProgressRow {
  [column: string]: unknown;
  categoryId: string;
  categoryName: string;
  limitCents: number | string;
  spentCents: number | string;
  warnThresholdPct: number;
}

/**
 * Progresso dos orçamentos de categorias de topo no mês informado
 * (`YYYY-MM`): orçamento efetivo (override do mês, senão o padrão) e gasto
 * em despesas da categoria + subcategorias, excluindo transferências.
 */
export async function getBudgetProgress(
  ctx: WalletContext,
  month: string,
): Promise<BudgetProgress[]> {
  const { monthFirstDay, from, to } = monthBounds(month);
  const result = (await ctx.db.execute(sql`
    with eff as (
      select distinct on (b.category_id)
        b.category_id,
        b.limit_cents,
        b.warn_threshold_pct
      from budgets b
      where b.wallet_id = ${ctx.walletId}
        and (b.month = ${monthFirstDay} or b.month is null)
      order by b.category_id, b.month desc nulls last
    ),
    spent as (
      select
        coalesce(cat.parent_id, cat.id) as top_category_id,
        sum(t.amount_cents) as spent_cents
      from transactions t
      join categories cat on cat.id = t.category_id and cat.wallet_id = t.wallet_id
      where t.wallet_id = ${ctx.walletId}
        and t.deleted_at is null
        and t.type = 'expense'
        and t.occurred_on >= ${from}
        and t.occurred_on <= ${to}
      group by coalesce(cat.parent_id, cat.id)
    )
    select
      c.id as "categoryId",
      c.name as "categoryName",
      eff.limit_cents as "limitCents",
      coalesce(spent.spent_cents, 0) as "spentCents",
      eff.warn_threshold_pct as "warnThresholdPct"
    from categories c
    join eff on eff.category_id = c.id
    left join spent on spent.top_category_id = c.id
    where c.wallet_id = ${ctx.walletId}
      and c.parent_id is null
      and c.archived_at is null
    order by c.name
  `)) as unknown as { rows: BudgetProgressRow[] };

  return result.rows.map((row) => {
    const limitCents = Number(row.limitCents);
    const spentCents = Number(row.spentCents);
    const pct = limitCents > 0 ? spentCents / limitCents : 0;
    const pctInt = Math.round(pct * 100);
    let status: BudgetProgressStatus = 'ok';
    if (pctInt >= 100) status = 'exceeded';
    else if (pctInt >= row.warnThresholdPct) status = 'warning';
    return {
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      limitCents,
      spentCents,
      pct,
      status,
    };
  });
}

// ---------------------------------------------------------------------------
// Helpers de mês (`YYYY-MM`)
// ---------------------------------------------------------------------------

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function monthRange(month: string): { from: string; to: string } {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const from = `${month}-01`;
  const lastDay = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  const to = `${month}-${String(lastDay).padStart(2, '0')}`;
  return { from, to };
}

function monthBounds(month: string): { monthFirstDay: string; from: string; to: string } {
  const { from, to } = monthRange(month);
  return { monthFirstDay: from, from, to };
}

/** `monthsBack` meses terminados em `reference` (inclusive), em ordem crescente. */
function lastMonths(reference: string, monthsBack: number): string[] {
  const [year, mm] = reference.split('-').map(Number) as [number, number];
  const months: string[] = [];
  for (let i = monthsBack - 1; i >= 0; i -= 1) {
    const date = new Date(Date.UTC(year, mm - 1 - i, 1));
    months.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return months;
}
