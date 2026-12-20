'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { parseBRL } from '@/lib/money';
import { createBudget, deleteBudget, updateBudget } from '@/server/dal/budgets';
import { requireWalletContext } from '@/server/dal/context';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/orcamentos` (§3.2, T3.3): `requireWalletContext()` →
 * zod → DAL. Nenhuma action aceita `walletId` do cliente. Sem envio externo
 * (canais externos) — apenas CRUD de `budgets` para a UI do app.
 */

const writeLimiter = createRateLimiter({
  name: 'action-budgets',
  limit: 60,
  window: '1 h',
  mode: 'fail-open',
});

/** O `<input type="month">` do formulário envia `YYYY-MM`; convertido para `YYYY-MM-01` (1º dia). */
const MONTH_INPUT_REGEX = /^\d{4}-\d{2}$/;
const optionalMonth = z
  .union([z.string().regex(MONTH_INPUT_REGEX, 'Mês inválido.'), z.literal('')])
  .optional()
  .transform((v) => (v ? `${v}-01` : undefined));

function parseLimit(raw: FormDataEntryValue | null): number {
  const value = parseBRL(String(raw ?? ''));
  if (value <= 0) throw new Error('O limite precisa ser maior que zero.');
  return value;
}

const createSchema = z.object({
  categoryId: z.uuid('Selecione uma categoria.'),
  limit: z.string().trim().min(1, 'Informe o limite.'),
  month: optionalMonth,
  warnThresholdPct: z.coerce.number().int().min(1).max(100).optional(),
});

const updateSchema = z.object({
  id: z.uuid(),
  limit: z.string().trim().min(1, 'Informe o limite.'),
  warnThresholdPct: z.coerce.number().int().min(1).max(100).optional(),
});

export type BudgetFormState = { status: 'idle' } | { status: 'error'; message: string } | { status: 'ok' };

export async function createBudgetAction(
  _prev: BudgetFormState,
  formData: FormData,
): Promise<BudgetFormState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse({
    categoryId: formData.get('categoryId'),
    limit: formData.get('limit'),
    month: formData.get('month') ?? '',
    warnThresholdPct: formData.get('warnThresholdPct') || undefined,
  });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const limitCents = parseLimit(parsed.data.limit);
    await createBudget(ctx, {
      categoryId: parsed.data.categoryId,
      limitCents,
      month: parsed.data.month ?? null,
      warnThresholdPct: parsed.data.warnThresholdPct,
    });
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível criar o orçamento.',
    };
  }

  revalidatePath('/orcamentos');
  return { status: 'ok' };
}

export async function updateBudgetAction(
  _prev: BudgetFormState,
  formData: FormData,
): Promise<BudgetFormState> {
  const ctx = await requireWalletContext();
  const parsed = updateSchema.safeParse({
    id: formData.get('id'),
    limit: formData.get('limit'),
    warnThresholdPct: formData.get('warnThresholdPct') || undefined,
  });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const limitCents = parseLimit(parsed.data.limit);
    await updateBudget(ctx, parsed.data.id, {
      limitCents,
      warnThresholdPct: parsed.data.warnThresholdPct,
    });
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível atualizar o orçamento.',
    };
  }

  revalidatePath('/orcamentos');
  return { status: 'ok' };
}

export async function deleteBudgetAction(
  budgetId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(budgetId);
  if (!id.success) return { ok: false, message: 'Orçamento não encontrado.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await deleteBudget(ctx, id.data);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Não foi possível remover o orçamento.',
    };
  }
  revalidatePath('/orcamentos');
  return { ok: true };
}
