'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { auth } from '@/server/auth';
import { ACTIVE_WALLET_COOKIE, requireWalletContext } from '@/server/dal/context';
import { isMemberOfWallet } from '@/server/dal/walletMembership';
import {
  acceptPendingInvitation,
  createAdditionalWallet,
  createBootstrapWallet,
  createLinkedWallet,
  inviteMember,
  removeMember,
  revokeInvitation,
} from '@/server/dal/members';
import { getEnv } from '@/env';
import { logger } from '@/server/security/logger';

/**
 * Server Actions de onboarding, convites e membros (§4.4). `walletId` nunca
 * vem do formulário: sempre de `requireWalletContext()` (§3.2 / §7.2).
 */

export type MemberFormState = { error?: string; notice?: string } | undefined;

const uuid = z.uuid();

async function requireSessionUserId(): Promise<string> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) redirect('/login');
  return userId;
}

/** /onboarding: cria a 1ª carteira (só BOOTSTRAP_OWNER_EMAIL, só se nenhuma existe). */
export async function createWalletAction(_prev: MemberFormState, formData: FormData): Promise<MemberFormState> {
  const userId = await requireSessionUserId();
  const parsed = z.string().trim().min(1).max(60).safeParse(formData.get('name'));
  if (!parsed.success) return { error: 'Dê um nome à carteira (até 60 caracteres).' };

  const result = await createBootstrapWallet(userId, getEnv().BOOTSTRAP_OWNER_EMAIL, parsed.data);
  if (result !== 'created') return { error: 'Não foi possível criar a carteira.' };

  logger.info({ event: 'wallet_bootstrap_created', userId });
  redirect('/dashboard');
}

/** /onboarding: aceita convite pendente para o e-mail da sessão. */
export async function acceptInvitationAction(): Promise<MemberFormState> {
  const userId = await requireSessionUserId();
  const accepted = await acceptPendingInvitation(userId);
  if (!accepted) return { error: 'Convite não encontrado ou expirado. Peça um novo convite.' };

  logger.info({ event: 'invitation_accepted', userId });
  redirect('/dashboard');
}

export async function inviteMemberAction(_prev: MemberFormState, formData: FormData): Promise<MemberFormState> {
  const ctx = await requireWalletContext();
  const result = await inviteMember(ctx, String(formData.get('email') ?? ''));
  switch (result) {
    case 'invited':
      logger.info({ event: 'invitation_created', walletId: ctx.walletId, userId: ctx.userId });
      revalidatePath('/configuracoes');
      return { notice: 'Convite criado (válido por 7 dias). Avise a pessoa para entrar com esse e-mail.' };
    case 'invalid-email':
      return { error: 'Informe um e-mail válido.' };
    case 'already-member':
      return { error: 'Esse e-mail já participa de uma carteira.' };
    case 'forbidden':
      return { error: 'Apenas o dono da carteira pode convidar.' };
  }
}

/** Cria uma carteira independente para outra família (§4.4.5) e convida o dono dela. */
export async function createLinkedWalletAction(_prev: MemberFormState, formData: FormData): Promise<MemberFormState> {
  const ctx = await requireWalletContext();
  const name = z.string().trim().min(1).max(60).safeParse(formData.get('name'));
  if (!name.success) return { error: 'Dê um nome à carteira (até 60 caracteres).' };

  const result = await createLinkedWallet(ctx, name.data, String(formData.get('email') ?? ''), getEnv().BOOTSTRAP_OWNER_EMAIL);
  switch (result.kind) {
    case 'created':
      logger.info({ event: 'linked_wallet_created', walletId: result.walletId, createdByUserId: ctx.userId });
      revalidatePath('/configuracoes');
      return { notice: 'Carteira criada. Avise a pessoa para entrar com esse e-mail — o convite vale por 7 dias.' };
    case 'invalid-email':
      return { error: 'Informe um e-mail válido.' };
    case 'already-member':
      return { error: 'Esse e-mail já participa de uma carteira.' };
    case 'forbidden':
      return {
        error:
          result.reason === 'not_bootstrap_owner'
            ? 'Apenas o owner principal pode criar novas carteiras.'
            : 'Apenas o dono de uma carteira pode criar outra.',
      };
  }
}

/**
 * Cria uma carteira extra do próprio usuário (ex.: condomínio), sem convite:
 * ele vira owner dela via `wallet_members` e já passa a vê-la no seletor.
 */
export async function createAdditionalWalletAction(_prev: MemberFormState, formData: FormData): Promise<MemberFormState> {
  const ctx = await requireWalletContext();
  const name = z.string().trim().min(1).max(60).safeParse(formData.get('name'));
  if (!name.success) return { error: 'Dê um nome à carteira (até 60 caracteres).' };

  const result = await createAdditionalWallet(ctx, name.data, getEnv().BOOTSTRAP_OWNER_EMAIL);
  if (result.kind === 'forbidden') {
    return {
      error:
        result.reason === 'not_bootstrap_owner'
          ? 'Apenas o owner principal pode criar novas carteiras.'
          : 'Apenas o dono de uma carteira pode criar outra.',
    };
  }
  logger.info({ event: 'additional_wallet_created', walletId: result.walletId, userId: ctx.userId });
  revalidatePath('/', 'layout');
  return { notice: 'Carteira criada. Troque para ela pelo seletor no topo da tela.' };
}

/**
 * Troca a carteira ativa DESTE dispositivo (cookie httpOnly — nunca em
 * `users`). `walletId` vem do cliente, então só é aceito se o usuário for
 * membro dela (home ou vínculo extra); senão o cookie é apagado (cai na
 * home). Sempre termina em `redirect` para não sobrar dado da carteira
 * anterior no Router Cache do cliente.
 */
export async function switchWalletAction(walletId: string): Promise<void> {
  const ctx = await requireWalletContext();
  const jar = await cookies();
  const id = uuid.safeParse(walletId);

  if (id.success && (await isMemberOfWallet(ctx.db, ctx.userId, id.data))) {
    jar.set(ACTIVE_WALLET_COOKIE, id.data, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
    });
    logger.info({ event: 'active_wallet_switched', walletId: id.data, userId: ctx.userId });
  } else {
    jar.delete(ACTIVE_WALLET_COOKIE);
  }
  redirect('/dashboard');
}

export async function revokeInvitationAction(formData: FormData): Promise<void> {
  const ctx = await requireWalletContext();
  const id = uuid.safeParse(formData.get('invitationId'));
  if (!id.success) return;
  const result = await revokeInvitation(ctx, id.data);
  if (result === 'revoked') {
    logger.info({ event: 'invitation_revoked', walletId: ctx.walletId, userId: ctx.userId });
  }
  revalidatePath('/configuracoes');
}

/** Remove membro: zera wallet_id, apaga todas as sessões dele e revoga suas chaves de API. */
export async function removeMemberAction(formData: FormData): Promise<void> {
  const ctx = await requireWalletContext();
  const id = uuid.safeParse(formData.get('userId'));
  if (!id.success) return;
  const result = await removeMember(ctx, id.data);
  if (result === 'removed') {
    logger.info({ event: 'member_removed', walletId: ctx.walletId, userId: ctx.userId });
  }
  revalidatePath('/configuracoes');
}
