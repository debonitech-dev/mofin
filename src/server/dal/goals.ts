import 'server-only';
import { addMonths, differenceInCalendarMonths, format, parseISO } from 'date-fns';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { addToIsoDate } from '@/server/api/schemas';
import { todayInTz } from '@/lib/dates';
import { billRecurrences, bills, budgets, categories, debts, goals, importRows, recurringRules, transactions } from '@/server/db/schema';
import { normalizeCategoryName } from '@/server/db/seed/categories';
import { cancelBillSeries, createRecurringBill, updateBill } from './bills';
import type { WalletContext } from './context';

/**
 * CRUD de metas financeiras (viagem, poupança, quitar dívida — §metas).
 *
 * Progresso = soma dos lançamentos (despesa − receita) de `categoryId`, a
 * categoria dedicada da meta — os aportes são lançamentos NORMAIS feitos em
 * `/lancamentos`, nunca algo só "alocado" na tela de metas. Com prazo, uma
 * série de conta a pagar mensal (`dal/bills.ts`) lembra o valor do aporte;
 * pagá-la cria o lançamento real na categoria da meta.
 */

export type Goal = typeof goals.$inferSelect;
export type GoalKind = Goal['kind'];

export interface GoalWithProgress extends Goal {
  categoryName: string;
  /** Soma dos lançamentos (despesa − receita) na categoria da meta. */
  currentAmountCents: number;
  /** `min(100, round(currentAmountCents / targetAmountCents * 100))`, nunca negativo. */
  progressPct: number;
  /** Valor da próxima conta a pagar do aporte mensal, se a meta tem prazo e a série está ativa. */
  monthlyContributionCents: number | null;
}

export interface NewGoalInput {
  name: string;
  kind: GoalKind;
  targetAmountCents: number;
  /**
   * Modo "por prazo": `YYYY-MM-DD`, o sistema calcula o aporte mensal.
   * Mutuamente exclusivo com `monthlyAmountCents`. Nenhum dos dois ⇒ sem
   * conta a pagar — só acompanha os lançamentos da categoria.
   */
  targetDate?: string | null;
  /** Modo "por valor": aporte mensal fixo, o sistema projeta a data de atingimento. */
  monthlyAmountCents?: number | null;
}

export interface GoalPatch {
  name?: string;
  kind?: GoalKind;
  targetAmountCents?: number;
  targetDate?: string | null;
  monthlyAmountCents?: number | null;
}

function validateName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 60) throw new Error('Nome inválido.');
  return trimmed;
}

function monthsUntil(targetDate: string): number {
  const months = differenceInCalendarMonths(parseISO(targetDate), todayInTz());
  return Math.max(1, months);
}

/** Aporte mensal necessário para zerar `remainingCents` até `targetDate` (mínimo 1 centavo). */
function monthlyContribution(remainingCents: number, targetDate: string): number {
  return Math.max(1, Math.ceil(remainingCents / monthsUntil(targetDate)));
}

/** Projeção de quando `remainingCents` zera no ritmo de `monthlyCents` (mínimo 1 mês). */
function projectedTargetDate(remainingCents: number, monthlyCents: number): string {
  const months = Math.max(1, Math.ceil(remainingCents / monthlyCents));
  return format(addMonths(todayInTz(), months), 'yyyy-MM-dd');
}

function firstDueDate(): string {
  return addToIsoDate(format(todayInTz(), 'yyyy-MM-dd'), { months: 1 });
}

// ---------------------------------------------------------------------------
// Categoria dedicada da meta (despesa, sistema — não aparece para arquivar
// nem renomear na tela de categorias, mas aparece normal no formulário de
// lançamento).
// ---------------------------------------------------------------------------

async function ensureMetasParentCategory(ctx: WalletContext): Promise<string> {
  const normalized = normalizeCategoryName('Metas');
  const [existing] = await ctx.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.kind, 'expense'), eq(categories.nameNormalized, normalized)))
    .limit(1);
  if (existing) return existing.id;

  const [row] = await ctx.db
    .insert(categories)
    .values({ walletId: ctx.walletId, name: 'Metas', nameNormalized: normalized, kind: 'expense', isSystem: true })
    .returning({ id: categories.id });
  return row!.id;
}

/** Categoria com `normalized` está arquivada e sem dívida/meta ativa usando-a? Então pode ser reaproveitada. */
async function findReusableArchivedCategory(ctx: WalletContext, normalized: string): Promise<string | null> {
  const [existing] = await ctx.db
    .select({ id: categories.id, archivedAt: categories.archivedAt })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.kind, 'expense'), eq(categories.nameNormalized, normalized)))
    .limit(1);
  if (!existing?.archivedAt) return null;

  const [usedByGoal] = await ctx.db
    .select({ id: goals.id })
    .from(goals)
    .where(and(eq(goals.walletId, ctx.walletId), eq(goals.categoryId, existing.id), isNull(goals.archivedAt)))
    .limit(1);
  if (usedByGoal) return null;
  const [usedByDebt] = await ctx.db
    .select({ id: debts.id })
    .from(debts)
    .where(and(eq(debts.walletId, ctx.walletId), eq(debts.categoryId, existing.id), isNull(debts.archivedAt)))
    .limit(1);
  if (usedByDebt) return null;

  return existing.id;
}

async function createGoalCategory(ctx: WalletContext, goalName: string): Promise<string> {
  const parentId = await ensureMetasParentCategory(ctx);

  // Dívida/meta anterior com o mesmo nome foi excluída (force=true) ou
  // arquivada: reaproveita a categoria em vez de nascer numerada "(2)", "(3)".
  const normalizedName = normalizeCategoryName(goalName);
  const reusable = await findReusableArchivedCategory(ctx, normalizedName);
  if (reusable) {
    // O nome exibido vira o da meta atual — a categoria antiga pode ter
    // ficado com um nome digitado errado (ex.: espaço duplo) na época.
    await ctx.db
      .update(categories)
      .set({ archivedAt: null, parentId, name: goalName, nameNormalized: normalizedName })
      .where(eq(categories.id, reusable));
    return reusable;
  }

  let name = goalName;
  let normalized = normalizeCategoryName(name);
  for (let suffix = 2; ; suffix += 1) {
    const [duplicate] = await ctx.db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.walletId, ctx.walletId), eq(categories.kind, 'expense'), eq(categories.nameNormalized, normalized)))
      .limit(1);
    if (!duplicate) break;
    name = `${goalName} (${suffix})`;
    normalized = normalizeCategoryName(name);
  }

  const [row] = await ctx.db
    .insert(categories)
    .values({ walletId: ctx.walletId, name, nameNormalized: normalized, kind: 'expense', parentId, isSystem: true })
    .returning({ id: categories.id });
  return row!.id;
}

// ---------------------------------------------------------------------------
// Progresso e consulta
// ---------------------------------------------------------------------------

/** Soma (despesa − receita) por categoria, para as categorias de metas informadas. */
async function sumProgressByCategory(ctx: WalletContext, categoryIds: string[]): Promise<Map<string, number>> {
  const sums = new Map<string, number>();
  if (categoryIds.length === 0) return sums;

  const rows = await ctx.db
    .select({ categoryId: transactions.categoryId, type: transactions.type, amountCents: transactions.amountCents })
    .from(transactions)
    .where(
      and(eq(transactions.walletId, ctx.walletId), isNull(transactions.deletedAt), inArray(transactions.categoryId, categoryIds)),
    );
  for (const r of rows) {
    if (!r.categoryId) continue;
    const delta = r.type === 'income' ? -r.amountCents : r.type === 'expense' ? r.amountCents : 0;
    sums.set(r.categoryId, (sums.get(r.categoryId) ?? 0) + delta);
  }
  return sums;
}

/** Valor da conta pendente de cada série de aporte mensal informada. */
async function pendingBillAmounts(ctx: WalletContext, recurrenceIds: string[]): Promise<Map<string, number>> {
  const amounts = new Map<string, number>();
  if (recurrenceIds.length === 0) return amounts;

  const rows = await ctx.db
    .select({ recurrenceId: bills.recurrenceId, amountCents: bills.amountCents })
    .from(bills)
    .where(and(eq(bills.walletId, ctx.walletId), eq(bills.status, 'pending'), inArray(bills.recurrenceId, recurrenceIds)));
  for (const r of rows) {
    if (r.recurrenceId) amounts.set(r.recurrenceId, r.amountCents);
  }
  return amounts;
}

function withProgress(
  goal: Goal,
  categoryName: string,
  currentAmountCents: number,
  monthlyContributionCents: number | null,
): GoalWithProgress {
  const ratio = goal.targetAmountCents > 0 ? (currentAmountCents / goal.targetAmountCents) * 100 : 0;
  return {
    ...goal,
    categoryName,
    currentAmountCents,
    progressPct: Math.max(0, Math.min(100, Math.round(ratio))),
    monthlyContributionCents,
  };
}

/** Lista metas da carteira (ativas por padrão) com progresso calculado. */
export async function listGoals(
  ctx: WalletContext,
  options: { includeArchived?: boolean } = {},
): Promise<GoalWithProgress[]> {
  const where = options.includeArchived
    ? eq(goals.walletId, ctx.walletId)
    : and(eq(goals.walletId, ctx.walletId), isNull(goals.archivedAt));

  const rows = await ctx.db
    .select({ goal: goals, categoryName: categories.name })
    .from(goals)
    .innerJoin(categories, eq(categories.id, goals.categoryId))
    .where(where)
    .orderBy(asc(goals.name));
  if (rows.length === 0) return [];

  const [sums, monthly] = await Promise.all([
    sumProgressByCategory(
      ctx,
      rows.map((r) => r.goal.categoryId),
    ),
    pendingBillAmounts(
      ctx,
      rows.map((r) => r.goal.billRecurrenceId).filter((id): id is string => id !== null),
    ),
  ]);

  return rows.map((r) =>
    withProgress(
      r.goal,
      r.categoryName,
      sums.get(r.goal.categoryId) ?? 0,
      r.goal.billRecurrenceId ? (monthly.get(r.goal.billRecurrenceId) ?? null) : null,
    ),
  );
}

export async function getGoal(ctx: WalletContext, goalId: string): Promise<GoalWithProgress | null> {
  const [row] = await ctx.db
    .select({ goal: goals, categoryName: categories.name })
    .from(goals)
    .innerJoin(categories, eq(categories.id, goals.categoryId))
    .where(and(eq(goals.walletId, ctx.walletId), eq(goals.id, goalId)))
    .limit(1);
  if (!row) return null;

  const [sums, monthly] = await Promise.all([
    sumProgressByCategory(ctx, [row.goal.categoryId]),
    row.goal.billRecurrenceId ? pendingBillAmounts(ctx, [row.goal.billRecurrenceId]) : Promise.resolve(new Map<string, number>()),
  ]);
  return withProgress(
    row.goal,
    row.categoryName,
    sums.get(row.goal.categoryId) ?? 0,
    row.goal.billRecurrenceId ? (monthly.get(row.goal.billRecurrenceId) ?? null) : null,
  );
}

// ---------------------------------------------------------------------------
// Criação, edição e arquivamento
// ---------------------------------------------------------------------------

export async function createGoal(ctx: WalletContext, input: NewGoalInput): Promise<Goal> {
  const name = validateName(input.name);
  if (!Number.isSafeInteger(input.targetAmountCents) || input.targetAmountCents <= 0) {
    throw new Error('O valor-alvo precisa ser maior que zero.');
  }
  if (input.targetDate && input.monthlyAmountCents) {
    throw new Error('Escolha prazo OU aporte mensal fixo, não os dois.');
  }
  if (input.monthlyAmountCents !== undefined && input.monthlyAmountCents !== null) {
    if (!Number.isSafeInteger(input.monthlyAmountCents) || input.monthlyAmountCents <= 0) {
      throw new Error('O aporte mensal precisa ser maior que zero.');
    }
  }

  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const categoryId = await createGoalCategory(txCtx, name);

    let billRecurrenceId: string | null = null;
    let targetDate = input.targetDate ?? null;
    if (input.monthlyAmountCents) {
      targetDate = projectedTargetDate(input.targetAmountCents, input.monthlyAmountCents);
      const created = await createRecurringBill(txCtx, {
        description: `Aporte meta: ${name}`,
        amountCents: input.monthlyAmountCents,
        dueDate: firstDueDate(),
        categoryId,
        recurrence: { frequency: 'monthly' },
      });
      billRecurrenceId = created.recurrenceId;
    } else if (input.targetDate) {
      const created = await createRecurringBill(txCtx, {
        description: `Aporte meta: ${name}`,
        amountCents: monthlyContribution(input.targetAmountCents, input.targetDate),
        dueDate: firstDueDate(),
        categoryId,
        recurrence: { frequency: 'monthly' },
      });
      billRecurrenceId = created.recurrenceId;
    }

    const [row] = await tx
      .insert(goals)
      .values({
        walletId: ctx.walletId,
        name,
        kind: input.kind,
        targetAmountCents: input.targetAmountCents,
        targetDate,
        monthlyAmountCents: input.monthlyAmountCents ?? null,
        categoryId,
        billRecurrenceId,
      })
      .returning();
    if (!row) throw new Error('Falha ao criar a meta.');
    return row;
  });
}

export async function updateGoal(ctx: WalletContext, goalId: string, patch: GoalPatch): Promise<Goal> {
  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const [current] = await tx
      .select()
      .from(goals)
      .where(and(eq(goals.walletId, ctx.walletId), eq(goals.id, goalId), isNull(goals.archivedAt)))
      .for('update')
      .limit(1);
    if (!current) throw new Error('Meta não encontrada.');

    const values: Partial<typeof goals.$inferInsert> = {};
    if (patch.name !== undefined) values.name = validateName(patch.name);
    if (patch.kind !== undefined) values.kind = patch.kind;
    if (patch.targetAmountCents !== undefined) {
      if (!Number.isSafeInteger(patch.targetAmountCents) || patch.targetAmountCents <= 0) {
        throw new Error('O valor-alvo precisa ser maior que zero.');
      }
      values.targetAmountCents = patch.targetAmountCents;
    }
    if (patch.targetDate !== undefined) values.targetDate = patch.targetDate;

    const targetChanged =
      patch.targetAmountCents !== undefined ||
      patch.targetDate !== undefined ||
      patch.monthlyAmountCents !== undefined;
    if (targetChanged) {
      const newTarget = values.targetAmountCents ?? current.targetAmountCents;
      const newTargetDateInput = patch.targetDate !== undefined ? patch.targetDate : current.targetDate;
      const newMonthlyInput =
        patch.monthlyAmountCents !== undefined ? patch.monthlyAmountCents : current.monthlyAmountCents;
      const sums = await sumProgressByCategory(txCtx, [current.categoryId]);
      const currentAmount = sums.get(current.categoryId) ?? 0;
      const remaining = newTarget - currentAmount;

      const upsertBill = async (amountCents: number): Promise<void> => {
        if (current.billRecurrenceId) {
          const [pendingBill] = await tx
            .select({ id: bills.id })
            .from(bills)
            .where(
              and(
                eq(bills.walletId, ctx.walletId),
                eq(bills.recurrenceId, current.billRecurrenceId!),
                eq(bills.status, 'pending'),
              ),
            )
            .limit(1);
          if (pendingBill) await updateBill(txCtx, pendingBill.id, { amountCents });
        } else {
          const created = await createRecurringBill(txCtx, {
            description: `Aporte meta: ${values.name ?? current.name}`,
            amountCents,
            dueDate: firstDueDate(),
            categoryId: current.categoryId,
            recurrence: { frequency: 'monthly' },
          });
          values.billRecurrenceId = created.recurrenceId;
        }
      };

      if (newMonthlyInput) {
        if (!Number.isSafeInteger(newMonthlyInput) || newMonthlyInput <= 0) {
          throw new Error('O aporte mensal precisa ser maior que zero.');
        }
        values.monthlyAmountCents = newMonthlyInput;
        values.targetDate = projectedTargetDate(remaining, newMonthlyInput);
        await upsertBill(newMonthlyInput);
      } else if (newTargetDateInput) {
        values.monthlyAmountCents = null;
        values.targetDate = newTargetDateInput;
        await upsertBill(monthlyContribution(remaining, newTargetDateInput));
      } else {
        values.monthlyAmountCents = null;
        values.targetDate = null;
        if (current.billRecurrenceId) {
          await cancelBillSeries(txCtx, current.billRecurrenceId);
          values.billRecurrenceId = null;
        }
      }
    }

    const [row] = await tx
      .update(goals)
      .set(values)
      .where(and(eq(goals.walletId, ctx.walletId), eq(goals.id, goalId)))
      .returning();
    if (!row) throw new Error('Meta não encontrada.');
    return row;
  });
}

/** Arquivamento soft — a categoria e o histórico de lançamentos continuam intactos (só param de contar como "ativa"). */
export type HardDeleteResult = { ok: true } | { ok: false; linkedCount: number };

/**
 * Exclui de verdade a categoria dedicada se não tiver nenhuma outra
 * referência (orçamento, regra recorrente, sugestão de importação) — nunca
 * fica órfã sem uso. Com referência, arquiva (nunca falha a exclusão da
 * dívida/meta por causa da categoria).
 */
async function deleteOrArchiveCategory(ctx: WalletContext, categoryId: string): Promise<void> {
  const [usedByBudget] = await ctx.db.select({ id: budgets.id }).from(budgets).where(eq(budgets.categoryId, categoryId)).limit(1);
  const [usedByRule] = await ctx.db
    .select({ id: recurringRules.id })
    .from(recurringRules)
    .where(eq(recurringRules.categoryId, categoryId))
    .limit(1);
  const [usedByImport] = await ctx.db
    .select({ id: importRows.id })
    .from(importRows)
    .where(eq(importRows.suggestedCategoryId, categoryId))
    .limit(1);

  if (!usedByBudget && !usedByRule && !usedByImport) {
    await ctx.db.delete(categories).where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)));
  } else {
    await ctx.db
      .update(categories)
      .set({ archivedAt: new Date() })
      .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId), isNull(categories.archivedAt)));
  }
}

async function countTransactionsInCategory(ctx: WalletContext, categoryId: string): Promise<number> {
  const rows = await ctx.db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.categoryId, categoryId), isNull(transactions.deletedAt)));
  return rows.length;
}

/**
 * Exclusão definitiva (`?force=true` na API). Recusa se houver lançamento
 * (aporte) na categoria dedicada — excluir o histórico exige apagar os
 * lançamentos antes, um a um, nunca em cascata silenciosa. Sem lançamentos,
 * remove a meta e sua série de conta a pagar do banco; a categoria dedicada
 * é arquivada (nunca fica órfã, mas não é removida — pode ter sido usada
 * por `budgets`/`recurring_rules`).
 */
export async function hardDeleteGoal(ctx: WalletContext, goalId: string): Promise<HardDeleteResult> {
  return ctx.db.transaction(async (tx): Promise<HardDeleteResult> => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const [row] = await tx
      .select()
      .from(goals)
      .where(and(eq(goals.walletId, ctx.walletId), eq(goals.id, goalId)))
      .for('update')
      .limit(1);
    if (!row) throw new Error('Meta não encontrada.');

    const linkedCount = await countTransactionsInCategory(txCtx, row.categoryId);
    if (linkedCount > 0) return { ok: false, linkedCount };

    // A linha de `goals` precisa sumir ANTES de `bill_recurrences` — ela é
    // quem referencia a série (`goals_bill_recurrence_fk`), não o contrário.
    await tx.delete(goals).where(and(eq(goals.walletId, ctx.walletId), eq(goals.id, goalId)));
    if (row.billRecurrenceId) {
      await tx.delete(bills).where(and(eq(bills.walletId, ctx.walletId), eq(bills.recurrenceId, row.billRecurrenceId)));
      await tx.delete(billRecurrences).where(and(eq(billRecurrences.walletId, ctx.walletId), eq(billRecurrences.id, row.billRecurrenceId)));
    }
    await deleteOrArchiveCategory(txCtx, row.categoryId);
    return { ok: true };
  });
}

export async function archiveGoal(ctx: WalletContext, goalId: string): Promise<void> {
  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const [row] = await tx
      .update(goals)
      .set({ archivedAt: new Date() })
      .where(and(eq(goals.walletId, ctx.walletId), eq(goals.id, goalId), isNull(goals.archivedAt)))
      .returning();
    if (!row) throw new Error('Meta não encontrada ou já arquivada.');

    if (row.billRecurrenceId) await cancelBillSeries(txCtx, row.billRecurrenceId);
    await tx
      .update(categories)
      .set({ archivedAt: new Date() })
      .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, row.categoryId)));
  });
}
