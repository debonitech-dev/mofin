import 'server-only';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { financialAccounts, goals } from '@/server/db/schema';
import { getAccount } from './accounts';
import type { WalletContext } from './context';

/**
 * CRUD de metas financeiras (viagem, poupança, quitar dívida — §metas).
 * Progresso = saldo calculado da conta vinculada (ver `dal/accounts.ts`),
 * nunca um contador próprio — evita duas fontes de verdade para "quanto já
 * guardei".
 */

export type Goal = typeof goals.$inferSelect;
export type GoalKind = Goal['kind'];

export interface GoalWithProgress extends Goal {
  accountName: string;
  /** Saldo atual da conta vinculada (pode ser negativo, ex.: dívida ainda não quitada). */
  currentAmountCents: number;
  /** `min(100, round(currentAmountCents / targetAmountCents * 100))`, nunca negativo. */
  progressPct: number;
}

export interface NewGoalInput {
  name: string;
  kind: GoalKind;
  targetAmountCents: number;
  accountId: string;
  /** `YYYY-MM-DD`, opcional. */
  targetDate?: string | null;
}

export interface GoalPatch {
  name?: string;
  kind?: GoalKind;
  targetAmountCents?: number;
  targetDate?: string | null;
}

function withProgress(goal: Goal, accountName: string, currentAmountCents: number): GoalWithProgress {
  const ratio = goal.targetAmountCents > 0 ? (currentAmountCents / goal.targetAmountCents) * 100 : 0;
  return { ...goal, accountName, currentAmountCents, progressPct: Math.max(0, Math.min(100, Math.round(ratio))) };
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
    .select({ goal: goals, accountName: financialAccounts.name })
    .from(goals)
    .innerJoin(financialAccounts, eq(financialAccounts.id, goals.accountId))
    .where(where)
    .orderBy(asc(goals.name));
  if (rows.length === 0) return [];

  const accounts = await Promise.all(rows.map((r) => getAccount(ctx, r.goal.accountId)));
  return rows.map((r, i) => withProgress(r.goal, r.accountName, accounts[i]?.balanceCents ?? 0));
}

export async function getGoal(ctx: WalletContext, goalId: string): Promise<GoalWithProgress | null> {
  const [row] = await ctx.db
    .select({ goal: goals, accountName: financialAccounts.name })
    .from(goals)
    .innerJoin(financialAccounts, eq(financialAccounts.id, goals.accountId))
    .where(and(eq(goals.walletId, ctx.walletId), eq(goals.id, goalId)))
    .limit(1);
  if (!row) return null;

  const account = await getAccount(ctx, row.goal.accountId);
  return withProgress(row.goal, row.accountName, account?.balanceCents ?? 0);
}

export async function createGoal(ctx: WalletContext, input: NewGoalInput): Promise<Goal> {
  const name = input.name.trim();
  if (name.length === 0 || name.length > 60) throw new Error('Nome inválido.');
  if (input.targetAmountCents <= 0) throw new Error('O valor-alvo precisa ser maior que zero.');

  const account = await getAccount(ctx, input.accountId);
  if (!account) throw new Error('Conta não encontrada.');

  const [row] = await ctx.db
    .insert(goals)
    .values({
      walletId: ctx.walletId,
      name,
      kind: input.kind,
      targetAmountCents: input.targetAmountCents,
      targetDate: input.targetDate ?? null,
      accountId: input.accountId,
    })
    .returning();
  return row!;
}

export async function updateGoal(ctx: WalletContext, goalId: string, patch: GoalPatch): Promise<Goal> {
  const values: Partial<typeof goals.$inferInsert> = {};
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (name.length === 0 || name.length > 60) throw new Error('Nome inválido.');
    values.name = name;
  }
  if (patch.kind !== undefined) values.kind = patch.kind;
  if (patch.targetAmountCents !== undefined) {
    if (patch.targetAmountCents <= 0) throw new Error('O valor-alvo precisa ser maior que zero.');
    values.targetAmountCents = patch.targetAmountCents;
  }
  if (patch.targetDate !== undefined) values.targetDate = patch.targetDate;

  const [row] = await ctx.db
    .update(goals)
    .set(values)
    .where(and(eq(goals.walletId, ctx.walletId), eq(goals.id, goalId), isNull(goals.archivedAt)))
    .returning();
  if (!row) throw new Error('Meta não encontrada.');
  return row;
}

/** Arquivamento soft — a conta e o histórico de lançamentos continuam intactos. */
export async function archiveGoal(ctx: WalletContext, goalId: string): Promise<void> {
  const [row] = await ctx.db
    .update(goals)
    .set({ archivedAt: new Date() })
    .where(and(eq(goals.walletId, ctx.walletId), eq(goals.id, goalId), isNull(goals.archivedAt)))
    .returning({ id: goals.id });
  if (!row) throw new Error('Meta não encontrada ou já arquivada.');
}
