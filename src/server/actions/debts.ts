'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { parseBRL } from '@/lib/money';
import { archiveDebt, createDebt, updateDebt } from '@/server/dal/debts';
import { requireWalletContext } from '@/server/dal/context';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/dividas` (§3.2): `requireWalletContext()` → zod → DAL.
 * Nenhuma action aceita `walletId` do cliente. Pagamentos não têm action
 * própria: são a conta a pagar mensal gerada aqui (paga em /contas-a-pagar
 * ou /lancamentos, como qualquer outra) ou um lançamento manual na categoria
 * dedicada da dívida.
 */

const writeLimiter = createRateLimiter({ name: 'action-debts', limit: 60, window: '1 h', mode: 'fail-open' });

const planFields = {
  /** "date" (prazo → sistema calcula a parcela) ou "amount" (parcela fixa → sistema projeta a quitação). */
  planMode: z.enum(['date', 'amount']),
  targetDate: z
    .union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal('')])
    .optional()
    .transform((v) => (v ? v : null)),
  monthlyAmount: z.string().trim().optional(),
  dueDay: z.coerce.number().int().min(1).max(31),
  boostMonths: z.array(z.coerce.number().int().min(1).max(12)).optional(),
  boostAmount: z.string().trim().optional(),
  accountId: z
    .union([z.uuid(), z.literal('')])
    .optional()
    .transform((v) => (v ? v : null)),
};

const createSchema = z.object({
  name: z.string().trim().min(1, 'Dê um nome à dívida.').max(60, 'Nome muito longo.'),
  totalAmount: z.string().trim().min(1, 'Informe o valor total.'),
  ...planFields,
});

const updateSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1, 'Dê um nome à dívida.').max(60, 'Nome muito longo.'),
  ...planFields,
});

export type DebtFormState = { status: 'idle' } | { status: 'error'; message: string } | { status: 'ok' };

/** `planMode` decide qual dos dois (prazo vs. parcela fixa) vale; o outro é sempre `null` (ver `dal/debts.ts`). */
function resolvePlan(data: {
  planMode: 'date' | 'amount';
  targetDate: string | null;
  monthlyAmount?: string;
}): { targetDate: string | null; monthlyAmountCents: number | null } | { error: string } {
  if (data.planMode === 'amount') {
    const raw = (data.monthlyAmount ?? '').trim();
    if (!raw) return { error: 'Informe a parcela mensal.' };
    const monthlyAmountCents = parseBRL(raw);
    if (monthlyAmountCents <= 0) return { error: 'A parcela mensal precisa ser maior que zero.' };
    return { targetDate: null, monthlyAmountCents };
  }
  if (!data.targetDate) return { error: 'Informe o prazo.' };
  return { targetDate: data.targetDate, monthlyAmountCents: null };
}

function resolveBoost(
  boostMonths: number[] | undefined,
  boostAmountRaw: string | undefined,
): { boostMonths: number[] | null; boostAmountCents: number | null } | { error: string } {
  const months = [...new Set(boostMonths ?? [])];
  if (months.length === 0) return { boostMonths: null, boostAmountCents: null };
  const raw = (boostAmountRaw ?? '').trim();
  if (!raw) return { error: 'Informe o valor do mês reforçado.' };
  const cents = parseBRL(raw);
  if (cents <= 0) return { error: 'O valor do mês reforçado precisa ser maior que zero.' };
  return { boostMonths: months, boostAmountCents: cents };
}

export async function createDebtAction(_prev: DebtFormState, formData: FormData): Promise<DebtFormState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse({
    name: formData.get('name'),
    totalAmount: formData.get('totalAmount'),
    planMode: formData.get('planMode'),
    targetDate: formData.get('targetDate') ?? '',
    monthlyAmount: formData.get('monthlyAmount'),
    dueDay: formData.get('dueDay'),
    boostMonths: formData.getAll('boostMonths'),
    boostAmount: formData.get('boostAmount') ?? '',
    accountId: formData.get('accountId') ?? '',
  });
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const plan = resolvePlan(parsed.data);
  if ('error' in plan) return { status: 'error', message: plan.error };

  const boost = resolveBoost(parsed.data.boostMonths, parsed.data.boostAmount);
  if ('error' in boost) return { status: 'error', message: boost.error };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const totalAmountCents = parseBRL(parsed.data.totalAmount);
    if (totalAmountCents <= 0) return { status: 'error', message: 'O valor total precisa ser maior que zero.' };
    await createDebt(ctx, {
      name: parsed.data.name,
      totalAmountCents,
      targetDate: plan.targetDate,
      monthlyAmountCents: plan.monthlyAmountCents,
      dueDay: parsed.data.dueDay,
      boostMonths: boost.boostMonths,
      boostAmountCents: boost.boostAmountCents,
      accountId: parsed.data.accountId,
    });
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : 'Não foi possível criar a dívida.' };
  }
  revalidatePath('/dividas');
  revalidatePath('/contas-a-pagar');
  return { status: 'ok' };
}

export async function updateDebtAction(_prev: DebtFormState, formData: FormData): Promise<DebtFormState> {
  const ctx = await requireWalletContext();
  const parsed = updateSchema.safeParse({
    id: formData.get('id'),
    name: formData.get('name'),
    planMode: formData.get('planMode'),
    targetDate: formData.get('targetDate') ?? '',
    monthlyAmount: formData.get('monthlyAmount'),
    dueDay: formData.get('dueDay'),
    boostMonths: formData.getAll('boostMonths'),
    boostAmount: formData.get('boostAmount') ?? '',
    accountId: formData.get('accountId') ?? '',
  });
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const plan = resolvePlan(parsed.data);
  if ('error' in plan) return { status: 'error', message: plan.error };

  const boost = resolveBoost(parsed.data.boostMonths, parsed.data.boostAmount);
  if ('error' in boost) return { status: 'error', message: boost.error };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await updateDebt(ctx, parsed.data.id, {
      name: parsed.data.name,
      targetDate: plan.targetDate,
      monthlyAmountCents: plan.monthlyAmountCents,
      dueDay: parsed.data.dueDay,
      boostMonths: boost.boostMonths,
      boostAmountCents: boost.boostAmountCents,
      accountId: parsed.data.accountId,
    });
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : 'Não foi possível editar a dívida.' };
  }
  revalidatePath('/dividas');
  revalidatePath('/contas-a-pagar');
  return { status: 'ok' };
}

export async function archiveDebtAction(formData: FormData): Promise<void> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(formData.get('id'));
  if (!id.success) return;
  try {
    await archiveDebt(ctx, id.data);
  } catch {
    // Já arquivada ou não encontrada — nada a fazer, revalida de qualquer forma.
  }
  revalidatePath('/dividas');
  revalidatePath('/contas-a-pagar');
}
