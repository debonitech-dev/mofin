'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { archiveAccount, createAccount, updateAccount } from '@/server/dal/accounts';
import { requireWalletContext } from '@/server/dal/context';
import { parseBRL } from '@/lib/money';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/contas` (§3.2): `requireWalletContext()` → zod → DAL.
 * Nenhuma action aceita `walletId` do cliente.
 */

const writeLimiter = createRateLimiter({
  name: 'action-accounts',
  limit: 60,
  window: '1 h',
  mode: 'fail-open',
});

const accountTypeSchema = z.enum([
  'checking',
  'savings',
  'cash',
  'credit_card',
  'investment',
  'voucher',
  'voucher_fuel',
  'other',
]);

const baseFields = {
  name: z.string().trim().min(1, 'Dê um nome à conta.').max(80, 'Nome muito longo.'),
  type: accountTypeSchema,
  initialBalance: z.string().trim().optional(),
  isDefault: z.boolean().optional(),
  color: z.string().trim().max(32).optional(),
  icon: z.string().trim().max(32).optional(),
  // Só usados quando type === 'credit_card' (ver nota em createAccountAction).
  creditLimit: z.string().trim().optional(),
  closingDay: z.string().trim().optional(),
  dueDay: z.string().trim().optional(),
};

const createSchema = z.object(baseFields);
const updateSchema = z.object({ id: z.uuid(), ...baseFields });

export type AccountFormState =
  { status: 'idle' } | { status: 'error'; message: string } | { status: 'ok' };

function parseInitialBalance(raw: string | undefined): number {
  if (!raw || raw.trim() === '') return 0;
  try {
    return parseBRL(raw);
  } catch {
    throw new Error('Saldo inicial inválido.');
  }
}

/** Só preenchido quando a conta é `credit_card` (§2.2 `financial_accounts`). */
function parseCreditLimit(raw: string | undefined): number | null {
  if (!raw || raw.trim() === '') return null;
  try {
    return parseBRL(raw);
  } catch {
    throw new Error('Limite do cartão inválido.');
  }
}

function parseDay(raw: string | undefined, fieldLabel: string): number | null {
  if (!raw || raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 31) throw new Error(`${fieldLabel} deve ser entre 1 e 31.`);
  return n;
}

function formToAccountFields(formData: FormData) {
  return {
    name: formData.get('name'),
    type: formData.get('type'),
    initialBalance: formData.get('initialBalance') ?? undefined,
    isDefault: formData.get('isDefault') === 'on',
    color: formData.get('color') || undefined,
    icon: formData.get('icon') || undefined,
    creditLimit: formData.get('creditLimit') ?? undefined,
    closingDay: formData.get('closingDay') ?? undefined,
    dueDay: formData.get('dueDay') ?? undefined,
  };
}

export async function createAccountAction(
  _prev: AccountFormState,
  formData: FormData,
): Promise<AccountFormState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse(formToAccountFields(formData));
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const initialBalanceCents = parseInitialBalance(parsed.data.initialBalance);
    const isCreditCard = parsed.data.type === 'credit_card';
    await createAccount(ctx, {
      name: parsed.data.name,
      type: parsed.data.type,
      initialBalanceCents,
      isDefault: parsed.data.isDefault,
      color: parsed.data.color ?? null,
      icon: parsed.data.icon ?? null,
      creditLimitCents: isCreditCard ? parseCreditLimit(parsed.data.creditLimit) : null,
      closingDay: isCreditCard ? parseDay(parsed.data.closingDay, 'Dia de fechamento') : null,
      dueDay: isCreditCard ? parseDay(parsed.data.dueDay, 'Dia de vencimento') : null,
    });
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível criar a conta.',
    };
  }

  revalidatePath('/contas');
  return { status: 'ok' };
}

export async function updateAccountAction(
  _prev: AccountFormState,
  formData: FormData,
): Promise<AccountFormState> {
  const ctx = await requireWalletContext();
  const parsed = updateSchema.safeParse({
    id: formData.get('id'),
    ...formToAccountFields(formData),
  });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    // O formulário de edição não mostra "saldo inicial" (só existe na
    // criação), então `initialBalance` nunca vem no FormData aqui — omitir
    // a chave em vez de gravar 0, para não zerar o saldo inicial a cada edição.
    const isCreditCard = parsed.data.type === 'credit_card';
    await updateAccount(ctx, parsed.data.id, {
      name: parsed.data.name,
      type: parsed.data.type,
      isDefault: parsed.data.isDefault,
      color: parsed.data.color ?? null,
      icon: parsed.data.icon ?? null,
      creditLimitCents: isCreditCard ? parseCreditLimit(parsed.data.creditLimit) : null,
      closingDay: isCreditCard ? parseDay(parsed.data.closingDay, 'Dia de fechamento') : null,
      dueDay: isCreditCard ? parseDay(parsed.data.dueDay, 'Dia de vencimento') : null,
    });
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível atualizar a conta.',
    };
  }

  revalidatePath('/contas');
  revalidatePath(`/contas/${parsed.data.id}`);
  return { status: 'ok' };
}

export async function archiveAccountAction(
  accountId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(accountId);
  if (!id.success) return { ok: false, message: 'Conta não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await archiveAccount(ctx, id.data);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Não foi possível arquivar a conta.',
    };
  }
  revalidatePath('/contas');
  return { ok: true };
}
