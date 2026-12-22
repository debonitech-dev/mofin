'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { parseBRL } from '@/lib/money';
import { isOccurredOnInRange } from '@/server/api/schemas';
import { requireWalletContext } from '@/server/dal/context';
import {
  createRecurringRule,
  deactivateRecurringRule,
  reactivateRecurringRule,
  updateRecurringRule,
} from '@/server/dal/recurring';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/recorrentes` (§3.2): `requireWalletContext()` → zod →
 * DAL. Nenhuma action aceita `walletId` do cliente.
 */

const writeLimiter = createRateLimiter({
  name: 'action-recurring',
  limit: 60,
  window: '1 h',
  mode: 'fail-open',
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = z.string().regex(ISO_DATE, 'Data inválida.');
const optionalUuid = z
  .union([z.uuid(), z.literal('')])
  .optional()
  .transform((v) => (v ? v : undefined));
const optionalIsoDate = z
  .union([isoDate, z.literal('')])
  .optional()
  .transform((v) => (v ? v : undefined));

function parseAmount(raw: FormDataEntryValue | null): number {
  const value = parseBRL(String(raw ?? ''));
  if (value <= 0) throw new Error('O valor precisa ser maior que zero.');
  return value;
}

const baseFields = {
  accountId: z.uuid('Selecione uma conta.'),
  categoryId: optionalUuid,
  type: z.enum(['expense', 'income']),
  amount: z.string().trim().min(1, 'Informe o valor.'),
  description: z.string().trim().min(1, 'Informe uma descrição.').max(200, 'Descrição muito longa.'),
  frequency: z.enum(['weekly', 'monthly', 'yearly']),
  interval: z.coerce.number().int().min(1).max(365).optional(),
  dayOfMonth: z.coerce.number().int().min(1).max(31).optional(),
  endDate: optionalIsoDate,
};

const createSchema = z.object({
  ...baseFields,
  startDate: isoDate.refine((v) => isOccurredOnInRange(v), 'Data inválida.'),
});
const updateSchema = z.object({ id: z.uuid(), ...baseFields });

export type RecurringFormState =
  | { status: 'idle' }
  | { status: 'error'; message: string }
  | { status: 'ok' };

function fieldsFromForm(formData: FormData) {
  return {
    accountId: formData.get('accountId'),
    categoryId: formData.get('categoryId') ?? '',
    type: formData.get('type'),
    amount: formData.get('amount'),
    description: formData.get('description'),
    frequency: formData.get('frequency'),
    interval: formData.get('interval') || undefined,
    dayOfMonth: formData.get('dayOfMonth') || undefined,
    endDate: formData.get('endDate') ?? '',
  };
}

export async function createRecurringRuleAction(
  _prev: RecurringFormState,
  formData: FormData,
): Promise<RecurringFormState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse({
    ...fieldsFromForm(formData),
    startDate: formData.get('startDate'),
  });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const amountCents = parseAmount(parsed.data.amount);
    await createRecurringRule(ctx, {
      accountId: parsed.data.accountId,
      categoryId: parsed.data.categoryId ?? null,
      type: parsed.data.type,
      amountCents,
      description: parsed.data.description,
      frequency: parsed.data.frequency,
      interval: parsed.data.interval,
      dayOfMonth: parsed.data.frequency === 'monthly' ? (parsed.data.dayOfMonth ?? null) : null,
      startDate: parsed.data.startDate,
      endDate: parsed.data.endDate ?? null,
    });
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível criar a regra recorrente.',
    };
  }

  revalidatePath('/lancamentos');
  return { status: 'ok' };
}

export async function updateRecurringRuleAction(
  _prev: RecurringFormState,
  formData: FormData,
): Promise<RecurringFormState> {
  const ctx = await requireWalletContext();
  const parsed = updateSchema.safeParse({ ...fieldsFromForm(formData), id: formData.get('id') });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const amountCents = parseAmount(parsed.data.amount);
    await updateRecurringRule(ctx, parsed.data.id, {
      accountId: parsed.data.accountId,
      categoryId: parsed.data.categoryId ?? null,
      type: parsed.data.type,
      amountCents,
      description: parsed.data.description,
      frequency: parsed.data.frequency,
      interval: parsed.data.interval,
      dayOfMonth: parsed.data.frequency === 'monthly' ? (parsed.data.dayOfMonth ?? null) : null,
      endDate: parsed.data.endDate ?? null,
    });
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível atualizar a regra recorrente.',
    };
  }

  revalidatePath('/lancamentos');
  return { status: 'ok' };
}

export async function deactivateRecurringRuleAction(
  ruleId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(ruleId);
  if (!id.success) return { ok: false, message: 'Regra recorrente não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await deactivateRecurringRule(ctx, id.data);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Não foi possível desativar a regra recorrente.',
    };
  }
  revalidatePath('/lancamentos');
  return { ok: true };
}

export async function reactivateRecurringRuleAction(
  ruleId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(ruleId);
  if (!id.success) return { ok: false, message: 'Regra recorrente não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await reactivateRecurringRule(ctx, id.data);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Não foi possível reativar a regra recorrente.',
    };
  }
  revalidatePath('/lancamentos');
  return { ok: true };
}
