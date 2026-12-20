'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { archiveCategory, createCategory, updateCategory } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/categorias` (§3.2): `requireWalletContext()` → zod →
 * DAL. Nenhuma action aceita `walletId` do cliente.
 */

const writeLimiter = createRateLimiter({
  name: 'action-categories',
  limit: 60,
  window: '1 h',
  mode: 'fail-open',
});

const optionalParentId = z
  .union([z.uuid(), z.literal('')])
  .optional()
  .transform((v) => (v ? v : undefined));

const createSchema = z.object({
  name: z.string().trim().min(1, 'Dê um nome à categoria.').max(60, 'Nome muito longo.'),
  kind: z.enum(['expense', 'income']),
  parentId: optionalParentId,
  color: z.string().trim().max(32).optional(),
  icon: z.string().trim().max(32).optional(),
});

const updateSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1, 'Dê um nome à categoria.').max(60, 'Nome muito longo.'),
  parentId: optionalParentId,
  color: z.string().trim().max(32).optional(),
  icon: z.string().trim().max(32).optional(),
});

export type CategoryFormState =
  { status: 'idle' } | { status: 'error'; message: string } | { status: 'ok' };

export async function createCategoryAction(
  _prev: CategoryFormState,
  formData: FormData,
): Promise<CategoryFormState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse({
    name: formData.get('name'),
    kind: formData.get('kind'),
    parentId: formData.get('parentId') ?? '',
    color: formData.get('color') || undefined,
    icon: formData.get('icon') || undefined,
  });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await createCategory(ctx, {
      name: parsed.data.name,
      kind: parsed.data.kind,
      parentId: parsed.data.parentId ?? null,
      color: parsed.data.color ?? null,
      icon: parsed.data.icon ?? null,
    });
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível criar a categoria.',
    };
  }

  revalidatePath('/categorias');
  return { status: 'ok' };
}

export async function updateCategoryAction(
  _prev: CategoryFormState,
  formData: FormData,
): Promise<CategoryFormState> {
  const ctx = await requireWalletContext();
  const parsed = updateSchema.safeParse({
    id: formData.get('id'),
    name: formData.get('name'),
    parentId: formData.get('parentId') ?? '',
    color: formData.get('color') || undefined,
    icon: formData.get('icon') || undefined,
  });
  if (!parsed.success)
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await updateCategory(ctx, parsed.data.id, {
      name: parsed.data.name,
      parentId: parsed.data.parentId ?? null,
      color: parsed.data.color ?? null,
      icon: parsed.data.icon ?? null,
    });
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível atualizar a categoria.',
    };
  }

  revalidatePath('/categorias');
  return { status: 'ok' };
}

export async function archiveCategoryAction(
  categoryId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(categoryId);
  if (!id.success) return { ok: false, message: 'Categoria não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success)
    return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await archiveCategory(ctx, id.data);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Não foi possível arquivar a categoria.',
    };
  }
  revalidatePath('/categorias');
  return { ok: true };
}
