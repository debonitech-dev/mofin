import 'server-only';
import { sql } from 'drizzle-orm';
import { listAccounts } from './accounts';
import type { WalletContext } from './context';
import { listProjectedInstallments } from './debts';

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
/**
 * Voucher/vale-combustível é saldo carimbado (só gasta em alimentação/combustível),
 * não dinheiro disponível — por isso fica de fora do "saldo total" (mas aparece
 * normalmente no card da própria conta).
 */
export const EARMARKED_ACCOUNT_TYPES: ReadonlySet<string> = new Set(['voucher', 'voucher_fuel']);

export async function getWalletBalanceSummary(ctx: WalletContext): Promise<WalletBalanceSummary> {
  const accounts = await listAccounts(ctx);
  const totalCents = accounts
    .filter((a) => !EARMARKED_ACCOUNT_TYPES.has(a.type))
    .reduce((sum, a) => sum + a.balanceCents, 0);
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
  /** Contas a pagar pendentes + parcelas projetadas de dívidas, ainda não lançadas. */
  pendingAmountCents: number;
}

interface CategoryBreakdownRow {
  [column: string]: unknown;
  categoryId: string | null;
  categoryName: string;
  color: string | null;
  amountCents: number | string;
}

interface PendingBillsByCategoryRow {
  [column: string]: unknown;
  categoryId: string | null;
  categoryName: string;
  color: string | null;
  pendingCents: number | string;
}

/**
 * Soma de despesas por categoria no mês informado (`YYYY-MM`), maior → menor.
 * Inclui também, por categoria, o que ainda está pendente (contas a pagar não
 * liquidadas + parcelas projetadas de dívidas) — nunca somado ao `amountCents`
 * realizado, para o dashboard poder distinguir visualmente os dois. Uma
 * conta liquidada vira `transactions` e some de `pendingAmountCents` (não
 * duplica: a mesma fonte nunca aparece nos dois ao mesmo tempo).
 */
export async function getCategoryBreakdown(
  ctx: WalletContext,
  month: string,
): Promise<CategoryBreakdownSlice[]> {
  const { from, to } = monthRange(month);
  const [realizedResult, pendingBillsResult, projectedInstallments] = await Promise.all([
    ctx.db.execute(sql`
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
    `) as unknown as Promise<{ rows: CategoryBreakdownRow[] }>,
    ctx.db.execute(sql`
      select
        b.category_id as "categoryId",
        coalesce(c.name, 'Sem categoria') as "categoryName",
        c.color as "color",
        sum(b.amount_cents) as "pendingCents"
      from bills b
      left join categories c on c.id = b.category_id and c.wallet_id = b.wallet_id
      where b.wallet_id = ${ctx.walletId}
        and b.status = 'pending'
        -- Conta de fatura de cartão: as compras já contaram como realizado.
        and b.card_invoice_id is null
        and b.due_date >= ${from}
        and b.due_date <= ${to}
      group by b.category_id, c.name, c.color
    `) as unknown as Promise<{ rows: PendingBillsByCategoryRow[] }>,
    listProjectedInstallments(ctx, { dueUntil: to }),
  ]);

  const slices = new Map<string, CategoryBreakdownSlice>();
  const keyOf = (categoryId: string | null) => categoryId ?? '__none__';

  for (const row of realizedResult.rows) {
    slices.set(keyOf(row.categoryId), {
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      color: row.color,
      amountCents: Number(row.amountCents),
      pendingAmountCents: 0,
    });
  }

  for (const row of pendingBillsResult.rows) {
    const key = keyOf(row.categoryId);
    const existing = slices.get(key);
    if (existing) existing.pendingAmountCents += Number(row.pendingCents);
    else
      slices.set(key, {
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        color: row.color,
        amountCents: 0,
        pendingAmountCents: Number(row.pendingCents),
      });
  }

  for (const installment of projectedInstallments) {
    if (installment.dueDate < from || installment.dueDate > to) continue;
    const key = keyOf(installment.categoryId);
    const existing = slices.get(key);
    if (existing) existing.pendingAmountCents += installment.amountCents;
    else
      slices.set(key, {
        categoryId: installment.categoryId,
        categoryName: installment.categoryName,
        color: null,
        amountCents: 0,
        pendingAmountCents: installment.amountCents,
      });
  }

  return [...slices.values()].sort(
    (a, b) => b.amountCents + b.pendingAmountCents - (a.amountCents + a.pendingAmountCents),
  );
}

// ---------------------------------------------------------------------------
// Barras receitas x despesas (últimos N meses)
// ---------------------------------------------------------------------------

export interface MonthlyIncomeExpense {
  /** `YYYY-MM`. */
  month: string;
  incomeCents: number;
  expenseCents: number;
  /** Contas a pagar pendentes + parcelas projetadas de dívidas, no mês. */
  pendingExpenseCents: number;
}

interface MonthlyTotalsRow {
  [column: string]: unknown;
  month: string;
  type: 'income' | 'expense';
  amountCents: number | string;
}

interface MonthlyPendingBillsRow {
  [column: string]: unknown;
  month: string;
  pendingCents: number | string;
}

/**
 * Receitas e despesas somadas por mês, para os `monthsBack` meses terminados
 * no mês de `reference` (inclusive). Meses sem lançamento aparecem com 0.
 * `pendingExpenseCents` soma contas a pagar ainda não liquidadas + parcelas
 * projetadas de dívidas que caem em cada mês — nunca somado a `expenseCents`
 * (uma conta liquidada vira `transactions` e sai do pendente, sem duplicar).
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

  const [result, pendingBillsResult, projectedInstallments] = await Promise.all([
    ctx.db.execute(sql`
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
    `) as unknown as Promise<{ rows: MonthlyTotalsRow[] }>,
    ctx.db.execute(sql`
      select
        to_char(date_trunc('month', b.due_date::date), 'YYYY-MM') as "month",
        sum(b.amount_cents) as "pendingCents"
      from bills b
      where b.wallet_id = ${ctx.walletId}
        and b.status = 'pending'
        -- Conta de fatura de cartão: as compras já contaram como realizado.
        and b.card_invoice_id is null
        and b.due_date >= ${firstMonthStart}
        and b.due_date <= ${lastMonthEnd}
      group by 1
    `) as unknown as Promise<{ rows: MonthlyPendingBillsRow[] }>,
    listProjectedInstallments(ctx, { dueUntil: lastMonthEnd }),
  ]);

  const byMonth = new Map<
    string,
    { incomeCents: number; expenseCents: number; pendingExpenseCents: number }
  >();
  for (const m of months) byMonth.set(m, { incomeCents: 0, expenseCents: 0, pendingExpenseCents: 0 });
  for (const row of result.rows) {
    const bucket = byMonth.get(row.month);
    if (!bucket) continue;
    if (row.type === 'income') bucket.incomeCents = Number(row.amountCents);
    else bucket.expenseCents = Number(row.amountCents);
  }
  for (const row of pendingBillsResult.rows) {
    const bucket = byMonth.get(row.month);
    if (bucket) bucket.pendingExpenseCents += Number(row.pendingCents);
  }
  for (const installment of projectedInstallments) {
    if (installment.dueDate < firstMonthStart || installment.dueDate > lastMonthEnd) continue;
    const bucket = byMonth.get(installment.dueDate.slice(0, 7));
    if (bucket) bucket.pendingExpenseCents += installment.amountCents;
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
