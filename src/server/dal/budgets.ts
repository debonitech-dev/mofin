import 'server-only';
import { addMonths, format, parseISO } from 'date-fns';
import { and, desc, eq, gte, inArray, isNull, lt } from 'drizzle-orm';
import { monthStart, todayInTz } from '@/lib/dates';
import { budgets, categories, transactions } from '@/server/db/schema';
import type { WalletContext } from './context';

/**
 * CRUD de "Orçamento/Meta" (§2.2 `budgets`, T3.3) e cálculo de status de gasto
 * por categoria/mês (AC6). Orçamento efetivo do mês M = linha `month=M`
 * (override), senão a linha `month=NULL` (padrão de todo mês).
 *
 * Nenhuma função deste módulo envia alerta para fora do app (sem
 * canais externos) — só calcula dados para a UI (`budget-alert-banner.tsx`,
 * `budget-nav-badge.tsx`, página `/orcamentos`).
 */

export type Budget = typeof budgets.$inferSelect;

export interface BudgetRow extends Budget {
  categoryName: string;
}

export interface NewBudgetInput {
  categoryId: string;
  limitCents: number;
  /** `YYYY-MM-DD` (1º dia do mês). `null`/omitido = orçamento padrão. */
  month?: string | null;
  warnThresholdPct?: number;
}

export interface BudgetPatch {
  limitCents?: number;
  warnThresholdPct?: number;
}

export type BudgetHealth = 'ok' | 'warning' | 'exceeded';

export interface BudgetStatus {
  budgetId: string;
  categoryId: string;
  categoryName: string;
  /** `YYYY-MM-DD` (1º dia do mês consultado). */
  month: string;
  limitCents: number;
  spentCents: number;
  warnThresholdPct: number;
  /** `round(spentCents / limitCents * 100)`. */
  ratioPct: number;
  health: BudgetHealth;
  /** `true` quando o mês tem override próprio (não é o orçamento padrão). */
  isOverride: boolean;
}

function normalizeMonth(month: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(month)) {
    throw new Error('Mês inválido: use o formato YYYY-MM-DD (1º dia do mês).');
  }
  return format(parseISO(month), 'yyyy-MM-01');
}

function nextMonth(month: string): string {
  return format(addMonths(parseISO(month), 1), 'yyyy-MM-dd');
}

/** Lista todas as linhas de orçamento da carteira (padrões + overrides), com o nome da categoria. */
export async function listBudgets(ctx: WalletContext): Promise<BudgetRow[]> {
  const rows = await ctx.db
    .select({
      id: budgets.id,
      walletId: budgets.walletId,
      categoryId: budgets.categoryId,
      limitCents: budgets.limitCents,
      month: budgets.month,
      warnThresholdPct: budgets.warnThresholdPct,
      createdAt: budgets.createdAt,
      updatedAt: budgets.updatedAt,
      categoryName: categories.name,
    })
    .from(budgets)
    .innerJoin(categories, eq(categories.id, budgets.categoryId))
    .where(eq(budgets.walletId, ctx.walletId))
    .orderBy(categories.name, desc(budgets.month));

  return rows;
}

export async function getBudget(ctx: WalletContext, budgetId: string): Promise<Budget | null> {
  const [row] = await ctx.db
    .select()
    .from(budgets)
    .where(and(eq(budgets.walletId, ctx.walletId), eq(budgets.id, budgetId)))
    .limit(1);
  return row ?? null;
}

/** Cria um orçamento (padrão mensal ou override de um mês específico). */
export async function createBudget(ctx: WalletContext, input: NewBudgetInput): Promise<Budget> {
  if (input.limitCents <= 0) throw new Error('O limite precisa ser maior que zero.');
  const month = input.month ? normalizeMonth(input.month) : null;
  const warnThresholdPct = input.warnThresholdPct ?? 80;
  if (warnThresholdPct <= 0 || warnThresholdPct > 100) {
    throw new Error('O limiar de aviso precisa estar entre 1 e 100.');
  }

  const [category] = await ctx.db
    .select({ id: categories.id, kind: categories.kind })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, input.categoryId)))
    .limit(1);
  if (!category) throw new Error('Categoria não encontrada.');
  if (category.kind !== 'expense') throw new Error('Orçamento só se aplica a categorias de despesa.');

  const existing = await ctx.db
    .select({ id: budgets.id })
    .from(budgets)
    .where(
      and(
        eq(budgets.walletId, ctx.walletId),
        eq(budgets.categoryId, input.categoryId),
        month === null ? isNull(budgets.month) : eq(budgets.month, month),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    throw new Error(
      month === null
        ? 'Já existe um orçamento padrão para essa categoria.'
        : 'Já existe um orçamento para essa categoria nesse mês.',
    );
  }

  const [row] = await ctx.db
    .insert(budgets)
    .values({
      walletId: ctx.walletId,
      categoryId: input.categoryId,
      limitCents: input.limitCents,
      month,
      warnThresholdPct,
    })
    .returning();
  return row!;
}

/** Atualiza limite/limiar de um orçamento existente (categoria/mês não mudam — crie outro em vez disso). */
export async function updateBudget(
  ctx: WalletContext,
  budgetId: string,
  patch: BudgetPatch,
): Promise<Budget> {
  const values: Partial<typeof budgets.$inferInsert> = {};
  if (patch.limitCents !== undefined) {
    if (patch.limitCents <= 0) throw new Error('O limite precisa ser maior que zero.');
    values.limitCents = patch.limitCents;
  }
  if (patch.warnThresholdPct !== undefined) {
    if (patch.warnThresholdPct <= 0 || patch.warnThresholdPct > 100) {
      throw new Error('O limiar de aviso precisa estar entre 1 e 100.');
    }
    values.warnThresholdPct = patch.warnThresholdPct;
  }

  const [row] = await ctx.db
    .update(budgets)
    .set(values)
    .where(and(eq(budgets.walletId, ctx.walletId), eq(budgets.id, budgetId)))
    .returning();
  if (!row) throw new Error('Orçamento não encontrado.');
  return row;
}

/** Remove um orçamento (padrão ou override). */
export async function deleteBudget(ctx: WalletContext, budgetId: string): Promise<void> {
  const [row] = await ctx.db
    .delete(budgets)
    .where(and(eq(budgets.walletId, ctx.walletId), eq(budgets.id, budgetId)))
    .returning({ id: budgets.id });
  if (!row) throw new Error('Orçamento não encontrado.');
}

/**
 * Status de orçamento por categoria para um mês: gasto real (`transactions`,
 * exclui `type='transfer'`, soma subcategorias no pai) vs. limite efetivo
 * (override do mês, senão o padrão).
 */
export async function getBudgetStatus(
  ctx: WalletContext,
  options: { month: string },
): Promise<BudgetStatus[]> {
  const month = normalizeMonth(options.month);
  const monthEndExclusive = nextMonth(month);

  // Categorias de despesa da carteira (para mapear pai -> filhas e nomes).
  const categoryRows = await ctx.db
    .select({ id: categories.id, name: categories.name, parentId: categories.parentId })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.kind, 'expense')));

  const childrenByParent = new Map<string, string[]>();
  for (const c of categoryRows) {
    if (!c.parentId) continue;
    const list = childrenByParent.get(c.parentId) ?? [];
    list.push(c.id);
    childrenByParent.set(c.parentId, list);
  }

  // Linhas de orçamento candidatas: override do mês OU padrão (NULL).
  const budgetRows = await ctx.db
    .select({
      id: budgets.id,
      categoryId: budgets.categoryId,
      limitCents: budgets.limitCents,
      month: budgets.month,
      warnThresholdPct: budgets.warnThresholdPct,
    })
    .from(budgets)
    .where(and(eq(budgets.walletId, ctx.walletId), inArray(budgets.month, [month])));

  const defaultRows = await ctx.db
    .select({
      id: budgets.id,
      categoryId: budgets.categoryId,
      limitCents: budgets.limitCents,
      month: budgets.month,
      warnThresholdPct: budgets.warnThresholdPct,
    })
    .from(budgets)
    .where(and(eq(budgets.walletId, ctx.walletId), isNull(budgets.month)));

  // Override (month) tem prioridade sobre o padrão (NULL) para a mesma categoria.
  const effectiveByCategory = new Map<string, (typeof budgetRows)[number] & { isOverride: boolean }>();
  for (const row of defaultRows) {
    effectiveByCategory.set(row.categoryId, { ...row, isOverride: false });
  }
  for (const row of budgetRows) {
    effectiveByCategory.set(row.categoryId, { ...row, isOverride: true });
  }

  if (effectiveByCategory.size === 0) return [];

  // Gasto por categoria no mês, excluindo transferências e lançamentos apagados.
  const spentRows = await ctx.db
    .select({
      categoryId: transactions.categoryId,
      spentCents: transactions.amountCents,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.type, 'expense'),
        isNull(transactions.deletedAt),
        gte(transactions.occurredOn, month),
        lt(transactions.occurredOn, monthEndExclusive),
      ),
    );

  const spentByCategory = new Map<string, number>();
  for (const row of spentRows) {
    if (!row.categoryId) continue;
    spentByCategory.set(row.categoryId, (spentByCategory.get(row.categoryId) ?? 0) + row.spentCents);
  }

  const categoryNameById = new Map(categoryRows.map((c) => [c.id, c.name]));

  const statuses: BudgetStatus[] = [];
  for (const [categoryId, budget] of effectiveByCategory) {
    const own = spentByCategory.get(categoryId) ?? 0;
    const childIds = childrenByParent.get(categoryId) ?? [];
    const fromChildren = childIds.reduce((sum, id) => sum + (spentByCategory.get(id) ?? 0), 0);
    const spentCents = own + fromChildren;

    const ratioPct = Math.round((spentCents / budget.limitCents) * 100);
    const health: BudgetHealth =
      ratioPct >= 100 ? 'exceeded' : ratioPct >= budget.warnThresholdPct ? 'warning' : 'ok';

    statuses.push({
      budgetId: budget.id,
      categoryId,
      categoryName: categoryNameById.get(categoryId) ?? 'Categoria',
      month,
      limitCents: budget.limitCents,
      spentCents,
      warnThresholdPct: budget.warnThresholdPct,
      ratioPct,
      health,
      isOverride: budget.isOverride,
    });
  }

  return statuses.sort((a, b) => a.categoryName.localeCompare(b.categoryName));
}

/** Rótulo em PT-BR para um `BudgetHealth` — usado pela UI (badges, banners). */
export function budgetHealthLabel(health: BudgetHealth): string {
  switch (health) {
    case 'exceeded':
      return 'Estourado';
    case 'warning':
      return 'Atenção';
    default:
      return 'Ok';
  }
}

/** 1º dia do mês atual (fuso America/Sao_Paulo) no formato `YYYY-MM-DD`, para o mês corrente de orçamento. */
export function currentBudgetMonth(): string {
  return format(monthStart(todayInTz()), 'yyyy-MM-dd');
}
