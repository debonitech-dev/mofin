'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { domainErrorMessage, GENERIC_ACTION_ERROR_MESSAGE } from '@/lib/domain-error-messages';
import { isoDateSchema } from '@/server/api/schemas';
import { requireWalletContext, type WalletContext } from '@/server/dal/context';
import {
  createPluggyConnectToken,
  linkPluggyAccount,
  listPluggyItemAccounts,
  previewLinkPluggyAccount,
  savePluggyCredentials,
  unlinkPluggyAccount,
  type PluggyItemAccountView,
  type PluggyLinkPreview,
  type PluggyLinkResult,
} from '@/server/dal/pluggyConnections';
import { PluggyError } from '@/server/dal/pluggyCore';
import { createPluggyClient, PluggyApiError } from '@/server/pluggy/client';
import { createRateLimiter } from '@/server/security/ratelimit';
import { logger } from '@/server/security/logger';

/**
 * Server Actions do Open Finance via Pluggy Passport (spec
 * `.omc/specs/spec-openfinance-pluggy.md`): `requireWalletContext()` → zod →
 * DAL (`dal/pluggyConnections.ts`). Nenhuma action aceita `walletId` do
 * cliente, e NENHUMA devolve a credencial (nem cifrada).
 *
 * Erros de domínio (`PluggyError`) viram mensagem amigável pela tabela de
 * `lib/domain-error-messages.ts`; erro inesperado ⇒ mensagem genérica e log
 * só com ids (nunca dado bancário ou credencial).
 */

const writeLimiter = createRateLimiter({
  name: 'action-pluggy',
  limit: 30,
  window: '1 h',
  mode: 'fail-open',
});

type Failure = { ok: false; code: string; message: string };
export type PluggyActionResult<T> = ({ ok: true } & T) | Failure;

function fail(code: string, message = domainErrorMessage(code)): Failure {
  return { ok: false, code, message };
}

function handleError(error: unknown, ctx: WalletContext, event: string): Failure {
  if (error instanceof PluggyError) return fail(error.code);
  logger.error({ event, walletId: ctx.walletId, userId: ctx.userId });
  return fail('unexpected', GENERIC_ACTION_ERROR_MESSAGE);
}

async function limited(ctx: WalletContext): Promise<Failure | null> {
  const result = await writeLimiter.limit(`user:${ctx.userId}`);
  return result.success ? null : fail('rate_limited', 'Muitas tentativas. Tente novamente mais tarde.');
}

// ---------------------------------------------------------------------------
// Credencial Pluggy Passport do usuário
// ---------------------------------------------------------------------------

const credentialsSchema = z.object({
  clientId: z.string().trim().min(1, 'Informe o client_id.').max(200, 'client_id muito longo.'),
  clientSecret: z.string().trim().min(1, 'Informe o client_secret.').max(500, 'client_secret muito longo.'),
});

export type PluggyCredentialsFormState = { status: 'idle' } | { status: 'error'; message: string } | { status: 'ok' };

/**
 * Cadastra (ou troca) a credencial Pluggy Passport do usuário logado. Antes
 * de gravar, valida na Pluggy (`POST /auth`); gravada cifrada
 * (`PLUGGY_CRED_KEY`). Vale para todas as carteiras do usuário.
 */
export async function savePluggyCredentialsAction(
  _prev: PluggyCredentialsFormState,
  formData: FormData,
): Promise<PluggyCredentialsFormState> {
  const ctx = await requireWalletContext();
  const parsed = credentialsSchema.safeParse({
    clientId: formData.get('clientId'),
    clientSecret: formData.get('clientSecret'),
  });
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };
  const rate = await limited(ctx);
  if (rate) return { status: 'error', message: rate.message };

  try {
    // Valida a credencial (gera um token de widget, descartado) antes de gravar.
    await createPluggyClient(parsed.data, { signal: AbortSignal.timeout(15_000) }).createConnectToken();
  } catch (error) {
    if (error instanceof PluggyApiError && error.kind === 'auth_failed') {
      return { status: 'error', message: domainErrorMessage('pluggy_credentials_invalid') };
    }
    return { status: 'error', message: domainErrorMessage('pluggy_unavailable') };
  }

  try {
    await savePluggyCredentials(ctx.db, ctx.userId, parsed.data);
  } catch {
    logger.error({ event: 'pluggy_credentials_save_failed', userId: ctx.userId });
    return { status: 'error', message: GENERIC_ACTION_ERROR_MESSAGE };
  }
  revalidatePath('/contas');
  return { status: 'ok' };
}

/** Token curto do widget Pluggy Connect (`itemId` ⇒ reconectar um item com login expirado). */
export async function createPluggyConnectTokenAction(
  itemId?: string,
): Promise<PluggyActionResult<{ accessToken: string }>> {
  const ctx = await requireWalletContext();
  const parsedItem = z.string().trim().min(1).max(100).optional().safeParse(itemId);
  if (!parsedItem.success) return fail('invalid_request');
  const rate = await limited(ctx);
  if (rate) return rate;
  try {
    return { ok: true, accessToken: await createPluggyConnectToken(ctx, parsedItem.data) };
  } catch (error) {
    return handleError(error, ctx, 'pluggy_connect_token_error');
  }
}

/** Contas bancárias de um item devolvido pelo widget (para escolher qual vincular). */
export async function listPluggyItemAccountsAction(
  itemId: string,
): Promise<PluggyActionResult<{ accounts: PluggyItemAccountView[] }>> {
  const ctx = await requireWalletContext();
  const parsedItem = z.string().trim().min(1).max(100).safeParse(itemId);
  if (!parsedItem.success) return fail('invalid_request');
  const rate = await limited(ctx);
  if (rate) return rate;
  try {
    return { ok: true, accounts: await listPluggyItemAccounts(ctx, parsedItem.data) };
  } catch (error) {
    return handleError(error, ctx, 'pluggy_list_accounts_error');
  }
}

// ---------------------------------------------------------------------------
// Vinculação
// ---------------------------------------------------------------------------

const linkSchema = z.object({
  itemId: z.string().trim().min(1).max(100),
  pluggyAccountId: z.string().trim().min(1).max(100),
  accountId: z.uuid(),
  cutoffDate: isoDateSchema.optional(),
});

const confirmSchema = linkSchema.extend({
  /** Valor de `newInitialBalanceCents` mostrado na prévia (obrigatório: nunca grava saldo não visto). */
  expectedNewInitialBalanceCents: z.number().int().safe(),
});

export type PluggyLinkInputView = z.input<typeof linkSchema>;

/** Prévia da vinculação — não grava nada. `canConfirm=false` ⇒ há pendências listadas. */
export async function previewLinkPluggyAccountAction(
  input: PluggyLinkInputView,
): Promise<PluggyActionResult<{ preview: PluggyLinkPreview }>> {
  const ctx = await requireWalletContext();
  const parsed = linkSchema.safeParse(input);
  if (!parsed.success) return fail('invalid_request');
  const rate = await limited(ctx);
  if (rate) return rate;
  try {
    return { ok: true, preview: await previewLinkPluggyAccount(ctx, parsed.data) };
  } catch (error) {
    return handleError(error, ctx, 'pluggy_preview_error');
  }
}

/** Confirma a vinculação (recalcula e revalida tudo; 409 se algo mudou desde a prévia). */
export async function linkPluggyAccountAction(
  input: z.input<typeof confirmSchema>,
): Promise<PluggyActionResult<{ result: PluggyLinkResult }>> {
  const ctx = await requireWalletContext();
  const parsed = confirmSchema.safeParse(input);
  if (!parsed.success) return fail('invalid_request');
  const rate = await limited(ctx);
  if (rate) return rate;
  try {
    const result = await linkPluggyAccount(ctx, parsed.data);
    revalidatePath('/contas');
    revalidatePath(`/contas/${result.accountId}`);
    return { ok: true, result };
  } catch (error) {
    return handleError(error, ctx, 'pluggy_link_error');
  }
}

/** Desvincula a conta (volta a ser manual; lançamentos importados ficam). */
export async function unlinkPluggyAccountAction(accountId: string): Promise<PluggyActionResult<object>> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(accountId);
  if (!id.success) return fail('account_not_found');
  const rate = await limited(ctx);
  if (rate) return rate;
  try {
    await unlinkPluggyAccount(ctx, id.data);
  } catch (error) {
    return handleError(error, ctx, 'pluggy_unlink_error');
  }
  revalidatePath('/contas');
  revalidatePath(`/contas/${id.data}`);
  return { ok: true };
}
