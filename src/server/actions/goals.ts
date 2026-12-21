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

/** "debt" existe no enum do banco (dados antigos) mas não é mais criável — esse caso de uso vive em `/dividas`. */
const GOAL_KINDS = ['saving', 'travel', 'other'] as const satisfies readonly GoalKind[];

const planFields = {
  /** "date" (prazo → sistema calcula o aporte) ou "amount" (aporte fixo → sistema projeta o prazo). Vazio = sem plano. */
  planMode: z.enum(['date', 'amount', '']).optional(),
  targetDate: z
    .union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal('')])
    .optional()
    .transform((v) => (v ? v : null)),
  monthlyAmount: z.string().trim().optional(),
};

const createSchema = z.object({
  name: z.string().trim().min(1, 'Dê um nome à meta.').max(60, 'Nome muito longo.'),
  kind: z.enum(GOAL_KINDS),
  target: z.string().trim().min(1, 'Informe o valor-alvo.'),
  ...planFields,
});

const updateSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1, 'Dê um nome à meta.').max(60, 'Nome muito longo.'),
  kind: z.enum(GOAL_KINDS),
  target: z.string().trim().min(1, 'Informe o valor-alvo.'),
  ...planFields,
});

export type GoalFormState = { status: 'idle' } | { status: 'error'; message: string } | { status: 'ok' };

/** `planMode` decide qual dos dois (prazo vs. aporte fixo) vale; o outro é sempre `null`. */
function resolvePlan(data: {
  planMode?: 'date' | 'amount' | '';
  targetDate: string | null;
  monthlyAmount?: string;
}): { targetDate: string | null; monthlyAmountCents: number | null } | { error: string } {
  if (data.planMode === 'amount') {
    const raw = (data.monthlyAmount ?? '').trim();
    if (!raw) return { error: 'Informe o aporte mensal.' };
    const monthlyAmountCents = parseBRL(raw);
    if (monthlyAmountCents <= 0) return { error: 'O aporte mensal precisa ser maior que zero.' };
    return { targetDate: null, monthlyAmountCents };
  }
  if (data.planMode === 'date') {
    if (!data.targetDate) return { error: 'Informe o prazo.' };
    return { targetDate: data.targetDate, monthlyAmountCents: null };
  }
  return { targetDate: null, monthlyAmountCents: null };
}

export async function createGoalAction(_prev: GoalFormState, formData: FormData): Promise<GoalFormState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse({
    name: formData.get('name'),
    kind: formData.get('kind'),
    target: formData.get('target'),
    planMode: formData.get('planMode') ?? '',
    targetDate: formData.get('targetDate') ?? '',
    monthlyAmount: formData.get('monthlyAmount') ?? '',
  });
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const plan = resolvePlan(parsed.data);
  if ('error' in plan) return { status: 'error', message: plan.error };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const targetAmountCents = parseBRL(parsed.data.target);
    if (targetAmountCents <= 0) return { status: 'error', message: 'O valor-alvo precisa ser maior que zero.' };
    await createGoal(ctx, {
      name: parsed.data.name,
      kind: parsed.data.kind,
      targetAmountCents,
      targetDate: plan.targetDate,
      monthlyAmountCents: plan.monthlyAmountCents,
    });
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : 'Não foi possível criar a meta.' };
  }
  revalidatePath('/metas');
  revalidatePath('/contas-a-pagar');
  return { status: 'ok' };
}

export async function updateGoalAction(_prev: GoalFormState, formData: FormData): Promise<GoalFormState> {
  const ctx = await requireWalletContext();
  const parsed = updateSchema.safeParse({
    id: formData.get('id'),
    name: formData.get('name'),
    kind: formData.get('kind'),
    target: formData.get('target'),
    planMode: formData.get('planMode') ?? '',
    targetDate: formData.get('targetDate') ?? '',
    monthlyAmount: formData.get('monthlyAmount') ?? '',
  });
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const plan = resolvePlan(parsed.data);
  if ('error' in plan) return { status: 'error', message: plan.error };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const targetAmountCents = parseBRL(parsed.data.target);
    if (targetAmountCents <= 0) return { status: 'error', message: 'O valor-alvo precisa ser maior que zero.' };
    await updateGoal(ctx, parsed.data.id, {
      name: parsed.data.name,
      kind: parsed.data.kind,
      targetAmountCents,
      targetDate: plan.targetDate,
      monthlyAmountCents: plan.monthlyAmountCents,
    });
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : 'Não foi possível editar a meta.' };
  }
  revalidatePath('/metas');
  revalidatePath('/contas-a-pagar');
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
  revalidatePath('/contas-a-pagar');
}
