'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  API_SCOPES,
  createApiKey,
  createManagedApiKey,
  revokeApiKey,
  revokeManagedApiKey,
  updateApiKeyScopes,
  updateManagedApiKeyScopes,
} from '@/server/dal/apiKeys';
import { requireWalletContext } from '@/server/dal/context';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/configuracoes/api` (§3.2): `requireWalletContext()` →
 * zod → DAL. Nenhuma action aceita walletId/userId do cliente.
 */

const writeLimiter = createRateLimiter({ name: 'action-api-keys', limit: 20, window: '1 h', mode: 'fail-open' });

const createSchema = z.object({
  name: z.string().trim().min(1, 'Dê um nome à chave.').max(60, 'Nome muito longo.'),
  scopes: z.array(z.enum(API_SCOPES)).min(1, 'Selecione ao menos um escopo.'),
});

export type CreateApiKeyState =
  | { status: 'idle' }
  | { status: 'error'; message: string }
  /** `plaintext` existe só nesta resposta — a UI exibe uma única vez. */
  | { status: 'created'; plaintext: string; prefix: string; name: string };

export async function createApiKeyAction(_prev: CreateApiKeyState, formData: FormData): Promise<CreateApiKeyState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse({
    name: formData.get('name'),
    scopes: formData.getAll('scopes'),
  });
  if (!parsed.success) {
    return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
  }
  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  const { apiKey, plaintext } = await createApiKey(ctx, parsed.data);
  revalidatePath('/configuracoes/api');
  return { status: 'created', plaintext, prefix: apiKey.prefix, name: apiKey.name };
}

const updateScopesSchema = z.object({
  apiKeyId: z.uuid(),
  scopes: z.array(z.enum(API_SCOPES)).min(1, 'Selecione ao menos um escopo.'),
});

/** Edita os escopos de uma chave existente — sem precisar revogar e criar outra. */
export async function updateApiKeyScopesAction(
  apiKeyId: string,
  scopes: string[],
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const parsed = updateScopesSchema.safeParse({ apiKeyId, scopes });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  const ok = await updateApiKeyScopes(ctx, parsed.data.apiKeyId, parsed.data.scopes);
  revalidatePath('/configuracoes/api');
  return ok ? { ok } : { ok, message: 'Chave não encontrada ou já revogada.' };
}

export async function revokeApiKeyAction(apiKeyId: string): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(apiKeyId);
  if (!id.success) return { ok: false, message: 'Chave não encontrada.' };
  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  const ok = await revokeApiKey(ctx, id.data);
  revalidatePath('/configuracoes/api');
  return ok ? { ok } : { ok, message: 'Chave não encontrada ou já revogada.' };
}

// ---------------------------------------------------------------------------
// Chaves de carteiras vinculadas (gerenciadas pelo owner que as criou, §4.4.5)
// ---------------------------------------------------------------------------

const createManagedSchema = z.object({
  walletId: z.uuid(),
  name: z.string().trim().min(1, 'Dê um nome à chave.').max(60, 'Nome muito longo.'),
  scopes: z.array(z.enum(API_SCOPES)).min(1, 'Selecione ao menos um escopo.'),
});

export async function createManagedApiKeyAction(
  _prev: CreateApiKeyState,
  formData: FormData,
): Promise<CreateApiKeyState> {
  const ctx = await requireWalletContext();
  const parsed = createManagedSchema.safeParse({
    walletId: formData.get('walletId'),
    name: formData.get('name'),
    scopes: formData.getAll('scopes'),
  });
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const { apiKey, plaintext } = await createManagedApiKey(ctx, parsed.data.walletId, {
      name: parsed.data.name,
      scopes: parsed.data.scopes,
    });
    revalidatePath('/configuracoes/api');
    return { status: 'created', plaintext, prefix: apiKey.prefix, name: apiKey.name };
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : 'Não foi possível criar a chave.' };
  }
}

const managedScopesSchema = z.object({
  walletId: z.uuid(),
  apiKeyId: z.uuid(),
  scopes: z.array(z.enum(API_SCOPES)).min(1, 'Selecione ao menos um escopo.'),
});

export async function updateManagedApiKeyScopesAction(
  walletId: string,
  apiKeyId: string,
  scopes: string[],
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const parsed = managedScopesSchema.safeParse({ walletId, apiKeyId, scopes });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const ok = await updateManagedApiKeyScopes(ctx, parsed.data.walletId, parsed.data.apiKeyId, parsed.data.scopes);
    revalidatePath('/configuracoes/api');
    return ok ? { ok } : { ok, message: 'Chave não encontrada ou já revogada.' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível editar a chave.' };
  }
}

export async function revokeManagedApiKeyAction(
  walletId: string,
  apiKeyId: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const wallet = z.uuid().safeParse(walletId);
  const id = z.uuid().safeParse(apiKeyId);
  if (!wallet.success || !id.success) return { ok: false, message: 'Chave não encontrada.' };
  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const ok = await revokeManagedApiKey(ctx, wallet.data, id.data);
    revalidatePath('/configuracoes/api');
    return ok ? { ok } : { ok, message: 'Chave não encontrada ou já revogada.' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível revogar a chave.' };
  }
}
