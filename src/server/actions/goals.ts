'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { parseBRL } from '@/lib/money';
import { archiveGoal, createGoal, updateGoal, type GoalKind } from '@/server/dal/goals';
import { requireWalletContext } from '@/server/dal/context';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/metas` (§3.2): `requireWalletContext()` → zod → DAL.
 * Nenhuma action aceita `walletId` do cliente.
 */

const writeLimiter = createRateLimiter({ name: 'action-goals', limit: 60, window: '1 h', mode: 'fail-open' });

const GOAL_KINDS = ['saving', 'travel', 'debt', 'other'] as const satisfies readonly GoalKind[];

const createSchema = z.object({
  name: z.string().trim().min(1, 'Dê um nome à meta.').max(60, 'Nome muito longo.'),
  kind: z.enum(GOAL_KINDS),
  target: z.string().trim().min(1, 'Informe o valor-alvo.'),
  accountId: z.uuid('Selecione uma conta.'),
  targetDate: z
    .union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal('')])
    .optional()
    .transform((v) => (v ? v : null)),
});

const updateSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1, 'Dê um nome à meta.').max(60, 'Nome muito longo.'),
  kind: z.enum(GOAL_KINDS),
  target: z.string().trim().min(1, 'Informe o valor-alvo.'),
  targetDate: z
    .union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal('')])
    .optional()
    .transform((v) => (v ? v : null)),
});

export type GoalFormState = { status: 'idle' } | { status: 'error'; message: string } | { status: 'ok' };

export async function createGoalAction(_prev: GoalFormState, formData: FormData): Promise<GoalFormState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse({
    name: formData.get('name'),
    kind: formData.get('kind'),
    target: formData.get('target'),
    accountId: formData.get('accountId'),
    targetDate: formData.get('targetDate') ?? '',
  });
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const targetAmountCents = parseBRL(parsed.data.target);
    if (targetAmountCents <= 0) return { status: 'error', message: 'O valor-alvo precisa ser maior que zero.' };
    await createGoal(ctx, {
      name: parsed.data.name,
      kind: parsed.data.kind,
      targetAmountCents,
      accountId: parsed.data.accountId,
      targetDate: parsed.data.targetDate,
    });
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : 'Não foi possível criar a meta.' };
  }
  revalidatePath('/metas');
  return { status: 'ok' };
}

export async function updateGoalAction(_prev: GoalFormState, formData: FormData): Promise<GoalFormState> {
  const ctx = await requireWalletContext();
  const parsed = updateSchema.safeParse({
    id: formData.get('id'),
    name: formData.get('name'),
    kind: formData.get('kind'),
    target: formData.get('target'),
    targetDate: formData.get('targetDate') ?? '',
  });
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const targetAmountCents = parseBRL(parsed.data.target);
    if (targetAmountCents <= 0) return { status: 'error', message: 'O valor-alvo precisa ser maior que zero.' };
    await updateGoal(ctx, parsed.data.id, {
      name: parsed.data.name,
      kind: parsed.data.kind,
      targetAmountCents,
      targetDate: parsed.data.targetDate,
    });
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : 'Não foi possível editar a meta.' };
  }
  revalidatePath('/metas');
  return { status: 'ok' };
}

export async function archiveGoalAction(formData: FormData): Promise<void> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(formData.get('id'));
  if (!id.success) return;
  try {
    await archiveGoal(ctx, id.data);
  } catch {
    // Já arquivada ou não encontrada — nada a fazer, revalida de qualquer forma.
  }
  revalidatePath('/metas');
}
