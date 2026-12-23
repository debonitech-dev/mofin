'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { parseBRL } from '@/lib/money';
import { requireWalletContext, type PossibleDuplicate } from '@/server/dal/context';
import {
  createTransaction,
  createTransfer,
  getTransfer,
  mergeDuplicateTransaction,
  softDeleteTransaction,
  updateTransaction,
  updateTransfer,
  type NewTransferInput,
} from '@/server/dal/transactions';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/lancamentos` (§3.2): `requireWalletContext()` → zod →
 * DAL. Nenhuma action aceita `walletId`/autor do cliente — o autor é sempre
 * `ctx.userId` (quem está logado cria o lançamento em seu próprio nome;
 * trocar de autor não é um recurso desta tarefa).
 */

const writeLimiter = createRateLimiter({
  name: 'action-transactions',
  limit: 120,
  window: '1 h',
  mode: 'fail-open',
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = z.string().regex(ISO_DATE, 'Data inválida.');
const optionalUuid = z
  .union([z.uuid(), z.literal('')])
  .optional()
  .transform((v) => (v ? v : undefined));
const ISO_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const optionalTime = z
  .union([z.string().regex(ISO_TIME, 'Horário inválido.'), z.literal('')])
  .optional()
  .transform((v) => (v ? v : undefined));

function parseAmount(raw: FormDataEntryValue | null): number {
  const value = parseBRL(String(raw ?? ''));
  if (value <= 0) throw new Error('O valor precisa ser maior que zero.');
  return value;
}

const entryObjectSchema = z.object({
  type: z.enum(['expense', 'income']),
  amount: z.string().trim().min(1, 'Informe o valor.'),
  description: z
    .string()
    .trim()
    .min(1, 'Informe uma descrição.')
    .max(200, 'Descrição muito longa.'),
  occurredOn: isoDate,
  occurredAtTime: optionalTime,
  accountId: optionalUuid,
  categoryId: optionalUuid,
  notes: z.string().trim().max(500).optional(),
});

/**
 * Receita sempre precisa de uma origem (categoria) — "Outros" cobre o caso
 * genérico, então não há motivo para ficar sem categoria. Despesa continua
 * podendo ficar "A revisar" (sem categoria), como já era.
 */
function requireCategoryForIncome(data: { type: 'expense' | 'income'; categoryId?: string }, ctx: z.RefinementCtx) {
  if (data.type === 'income' && !data.categoryId) {
    ctx.addIssue({ code: 'custom', path: ['categoryId'], message: 'Escolha a origem da receita (categoria).' });
  }
}

const entrySchema = entryObjectSchema.superRefine(requireCategoryForIncome);

export type TransactionFormState =
  | { status: 'idle' }
  | { status: 'error'; message: string }
  | { status: 'ok'; id: string; possibleDuplicate?: PossibleDuplicate };

function entryFromForm(formData: FormData) {
  return {
    type: formData.get('type'),
    amount: formData.get('amount'),
    description: formData.get('description'),
    occurredOn: formData.get('occurredOn'),
    occurredAtTime: formData.get('occurredAtTime') ?? '',
    accountId: formData.get('accountId') ?? '',
    categoryId: formData.get('categoryId') ?? '',
    notes: formData.get('notes') || undefined,
  };
}

export async function createTransactionAction(
  _prev: TransactionFormState,
  formData: FormData,
): Promise<TransactionFormState> {
  const ctx = await requireWalletContext();
  const parsed = entrySchema.safeParse(entryFromForm(formData));
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const amountCents = parseAmount(parsed.data.amount);
    const created = await createTransaction(ctx, {
      type: parsed.data.type,
      amountCents,
      occurredOn: parsed.data.occurredOn,
      occurredAtTime: parsed.data.occurredAtTime ?? null,
      description: parsed.data.description,
      accountId: parsed.data.accountId,
      categoryId: parsed.data.categoryId ?? null,
      notes: parsed.data.notes ?? null,
      source: 'manual',
    });
    revalidatePath('/lancamentos');
    revalidatePath('/contas');
    return created.possibleDuplicateOf
      ? { status: 'ok', id: created.id, possibleDuplicate: created.possibleDuplicateOf }
      : { status: 'ok', id: created.id };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível criar o lançamento.',
    };
  }
}

/**
 * "Mesclar" (§5.4): descarta o lançamento recém-criado e mantém o existente
 * (completado com categoria/notas/conta do novo, se faltarem). "Manter os
 * dois" não precisa de action — é só não chamar esta.
 */
export async function mergeTransactionAction(
  newTransactionId: string,
  existingTransactionId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const ids = z.object({ newId: z.uuid(), existingId: z.uuid() }).safeParse({
    newId: newTransactionId,
    existingId: existingTransactionId,
  });
  if (!ids.success) return { ok: false, message: 'Lançamento não encontrado.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await mergeDuplicateTransaction(ctx, ids.data.newId, ids.data.existingId);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Não foi possível mesclar os lançamentos.',
    };
  }
  revalidatePath('/lancamentos');
  revalidatePath('/contas');
  return { ok: true };
}

const updateEntrySchema = entryObjectSchema.extend({ id: z.uuid() }).superRefine(requireCategoryForIncome);

export async function updateTransactionAction(
  _prev: TransactionFormState,
  formData: FormData,
): Promise<TransactionFormState> {
  const ctx = await requireWalletContext();
  const parsed = updateEntrySchema.safeParse({
    id: formData.get('id'),
    ...entryFromForm(formData),
  });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const amountCents = parseAmount(parsed.data.amount);
    const updated = await updateTransaction(ctx, parsed.data.id, {
      accountId: parsed.data.accountId,
      categoryId: parsed.data.categoryId ?? null,
      amountCents,
      occurredOn: parsed.data.occurredOn,
      occurredAtTime: parsed.data.occurredAtTime ?? null,
      description: parsed.data.description,
      notes: parsed.data.notes ?? null,
    });
    revalidatePath('/lancamentos');
    revalidatePath(`/lancamentos/${updated.id}`);
    revalidatePath('/contas');
    return { status: 'ok', id: updated.id };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível atualizar o lançamento.',
    };
  }
}

export async function deleteTransactionAction(
  transactionId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(transactionId);
  if (!id.success) return { ok: false, message: 'Lançamento não encontrado.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await softDeleteTransaction(ctx, id.data);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Não foi possível excluir o lançamento.',
    };
  }
  revalidatePath('/lancamentos');
  revalidatePath('/contas');
  return { ok: true };
}

/** Variante usada por `<form action={...}>` com redirect direto à lista (sem JS). */
export async function deleteTransactionFormAction(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '');
  await deleteTransactionAction(id);
  redirect('/lancamentos');
}

// ---------------------------------------------------------------------------
// Transferências entre contas
// ---------------------------------------------------------------------------

const transferSchema = z
  .object({
    fromAccountId: z.uuid('Selecione a conta de origem.'),
    toAccountId: z.uuid('Selecione a conta de destino.'),
    amount: z.string().trim().min(1, 'Informe o valor.'),
    occurredOn: isoDate,
    description: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.fromAccountId !== v.toAccountId, {
    message: 'A conta de origem e destino precisam ser diferentes.',
    path: ['toAccountId'],
  });

export type TransferFormState =
  | { status: 'idle' }
  | { status: 'error'; message: string }
  | { status: 'ok'; transferGroupId: string };

export async function createTransferAction(
  _prev: TransferFormState,
  formData: FormData,
): Promise<TransferFormState> {
  const ctx = await requireWalletContext();
  const parsed = transferSchema.safeParse({
    fromAccountId: formData.get('fromAccountId'),
    toAccountId: formData.get('toAccountId'),
    amount: formData.get('amount'),
    occurredOn: formData.get('occurredOn'),
    description: formData.get('description') || undefined,
    notes: formData.get('notes') || undefined,
  });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const amountCents = parseAmount(parsed.data.amount);
    const input: NewTransferInput = {
      fromAccountId: parsed.data.fromAccountId,
      toAccountId: parsed.data.toAccountId,
      amountCents,
      occurredOn: parsed.data.occurredOn,
      description: parsed.data.description,
      notes: parsed.data.notes,
    };
    const transfer = await createTransfer(ctx, input);
    revalidatePath('/lancamentos');
    revalidatePath('/contas');
    return { status: 'ok', transferGroupId: transfer.transferGroupId };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível criar a transferência.',
    };
  }
}

const updateTransferSchema = z.object({
  transferGroupId: z.uuid(),
  amount: z.string().trim().min(1, 'Informe o valor.'),
  occurredOn: isoDate,
  description: z.string().trim().min(1).max(200),
  notes: z.string().trim().max(500).optional(),
});

export async function updateTransferAction(
  _prev: TransferFormState,
  formData: FormData,
): Promise<TransferFormState> {
  const ctx = await requireWalletContext();
  const parsed = updateTransferSchema.safeParse({
    transferGroupId: formData.get('transferGroupId'),
    amount: formData.get('amount'),
    occurredOn: formData.get('occurredOn'),
    description: formData.get('description'),
    notes: formData.get('notes') || undefined,
  });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const amountCents = parseAmount(parsed.data.amount);
    await updateTransfer(ctx, parsed.data.transferGroupId, {
      amountCents,
      occurredOn: parsed.data.occurredOn,
      description: parsed.data.description,
      notes: parsed.data.notes ?? null,
    });
    revalidatePath('/lancamentos');
    revalidatePath('/contas');
    return { status: 'ok', transferGroupId: parsed.data.transferGroupId };
  } catch (error) {
    return {
      status: 'error',
      message:
        error instanceof Error ? error.message : 'Não foi possível atualizar a transferência.',
    };
  }
}

export async function deleteTransferAction(
  transferGroupId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(transferGroupId);
  if (!id.success) return { ok: false, message: 'Transferência não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const transfer = await getTransfer(ctx, id.data);
    if (!transfer) return { ok: false, message: 'Transferência não encontrada.' };
    // `softDeleteTransaction` apaga as duas pernas de uma vez ao detectar o `transferGroupId` compartilhado.
    await softDeleteTransaction(ctx, transfer.from.transactionId);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Não foi possível excluir a transferência.',
    };
  }
  revalidatePath('/lancamentos');
  revalidatePath('/contas');
  return { ok: true };
}
