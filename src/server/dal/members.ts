import 'server-only';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { isBootstrapOwnerEmail, tryNormalizeEmail, type SignInEligibility } from '@/server/auth/allowlist';
import { getDb } from '@/server/db/client';
import {
  apiKeys,
  authSessions,
  financialAccounts,
  users,
  walletInvitations,
  walletMembers,
  wallets,
} from '@/server/db/schema';
import { seedDefaultCategories } from '@/server/db/seed/categories';
import type { Database, WalletContext, WalletRole } from './context';
import { isMemberOfWallet, listWalletMemberUsers } from './walletMembership';

/**
 * Membros, convites, bootstrap da 1ª carteira e fatos da allowlist (§4.1,
 * §4.4, §7.1). Funções anteriores à existência de um `WalletContext`
 * (login/onboarding) recebem o banco como último parâmetro (padrão: Neon),
 * para permitir injeção de PGlite nos testes.
 */

export const INVITATION_TTL_DAYS = 7;

const pendingInvitation = (email: string) =>
  and(
    eq(walletInvitations.email, email),
    isNull(walletInvitations.acceptedAt),
    isNull(walletInvitations.revokedAt),
    gt(walletInvitations.expiresAt, sql`now()`),
  );

// ---------------------------------------------------------------------------
// Login (allowlist) e aceite de convite
// ---------------------------------------------------------------------------

/** Fatos para `isSignInAllowed`. `email` deve estar normalizado. */
export async function getSignInEligibility(email: string, db: Database = getDb()): Promise<SignInEligibility> {
  const [member, invitation, wallet] = await Promise.all([
    db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email), sql`${users.walletId} IS NOT NULL`))
      .limit(1),
    db.select({ id: walletInvitations.id }).from(walletInvitations).where(pendingInvitation(email)).limit(1),
    db.select({ id: wallets.id }).from(wallets).limit(1),
  ]);
  return {
    memberOfWallet: member.length > 0,
    hasPendingInvitation: invitation.length > 0,
    anyWalletExists: wallet.length > 0,
  };
}

/**
 * Se o usuário ainda não tem carteira e há convite pendente e válido para o
 * e-mail dele, vincula-o à carteira (`role='member'`) e marca o convite como
 * aceito. Retorna `true` se aceitou.
 */
export async function acceptPendingInvitation(userId: string, db: Database = getDb()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .select({ email: users.email, walletId: users.walletId })
      .from(users)
      .where(eq(users.id, userId))
      .for('update')
      .limit(1);
    if (!user || user.walletId) return false;

    const email = tryNormalizeEmail(user.email);
    if (!email) return false;

    const [invitation] = await tx
      .select({ id: walletInvitations.id, walletId: walletInvitations.walletId, role: walletInvitations.role })
      .from(walletInvitations)
      .where(pendingInvitation(email))
      .orderBy(desc(walletInvitations.createdAt))
      .for('update')
      .limit(1);
    if (!invitation) return false;

    await tx.update(users).set({ walletId: invitation.walletId, role: invitation.role }).where(eq(users.id, userId));
    await tx
      .update(walletInvitations)
      .set({ acceptedAt: sql`now()` })
      .where(eq(walletInvitations.id, invitation.id));
    return true;
  });
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

export type OnboardingState =
  | { kind: 'has-wallet' }
  | { kind: 'can-create-wallet' }
  | { kind: 'invitation'; walletName: string }
  | { kind: 'waiting' };

export async function getOnboardingState(
  userId: string,
  bootstrapOwnerEmail: string | undefined,
  db: Database = getDb(),
): Promise<OnboardingState> {
  const [user] = await db
    .select({ email: users.email, walletId: users.walletId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) return { kind: 'waiting' };
  if (user.walletId) return { kind: 'has-wallet' };

  const email = tryNormalizeEmail(user.email);
  if (email) {
    const [invitation] = await db
      .select({ walletName: wallets.name })
      .from(walletInvitations)
      .innerJoin(wallets, eq(wallets.id, walletInvitations.walletId))
      .where(pendingInvitation(email))
      .orderBy(desc(walletInvitations.createdAt))
      .limit(1);
    if (invitation) return { kind: 'invitation', walletName: invitation.walletName };
  }

  const bootstrap = bootstrapOwnerEmail ? tryNormalizeEmail(bootstrapOwnerEmail) : null;
  if (bootstrap && email === bootstrap) {
    const [anyWallet] = await db.select({ id: wallets.id }).from(wallets).limit(1);
    if (!anyWallet) return { kind: 'can-create-wallet' };
  }
  return { kind: 'waiting' };
}

export type CreateWalletResult = 'created' | 'not-allowed';

/**
 * Cria a 1ª carteira do sistema (§4.4.1): só o `BOOTSTRAP_OWNER_EMAIL`, só se
 * nenhuma carteira existe. Na mesma transação: `users.role='owner'`,
 * categorias padrão e conta "Carteira" (`is_default`). Um advisory lock
 * global evita duas carteiras em cliques/requests concorrentes.
 */
export async function createBootstrapWallet(
  userId: string,
  bootstrapOwnerEmail: string | undefined,
  walletName: string,
  db: Database = getDb(),
): Promise<CreateWalletResult> {
  const bootstrap = bootstrapOwnerEmail ? tryNormalizeEmail(bootstrapOwnerEmail) : null;
  if (!bootstrap) return 'not-allowed';

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('bootstrap-wallet'))`);

    const [user] = await tx
      .select({ email: users.email, walletId: users.walletId })
      .from(users)
      .where(eq(users.id, userId))
      .for('update')
      .limit(1);
    if (!user || user.walletId || tryNormalizeEmail(user.email) !== bootstrap) return 'not-allowed';

    const [existing] = await tx.select({ id: wallets.id }).from(wallets).limit(1);
    if (existing) return 'not-allowed';

    const [wallet] = await tx.insert(wallets).values({ name: walletName }).returning({ id: wallets.id });
    if (!wallet) throw new Error('Failed to create wallet');

    await tx.update(users).set({ walletId: wallet.id, role: 'owner' }).where(eq(users.id, userId));
    await seedDefaultCategories(tx, wallet.id);
    await tx.insert(financialAccounts).values({
      walletId: wallet.id,
      name: 'Carteira',
      type: 'cash',
      isDefault: true,
    });
    return 'created';
  });
}

// ---------------------------------------------------------------------------
// Carteira atual, membros e convites (escopo: ctx.walletId)
// ---------------------------------------------------------------------------

export async function getWalletSummary(ctx: WalletContext): Promise<{ id: string; name: string }> {
  const [wallet] = await ctx.db
    .select({ id: wallets.id, name: wallets.name })
    .from(wallets)
    .where(eq(wallets.id, ctx.walletId))
    .limit(1);
  if (!wallet) throw new Error('Wallet not found for context');
  return wallet;
}

export interface WalletMember {
  id: string;
  name: string | null;
  email: string;
  role: WalletRole;
}

/** Membros da carteira do contexto: home (`users.wallet_id`) + vínculos extras (`wallet_members`). */
export async function listMembers(ctx: WalletContext): Promise<WalletMember[]> {
  return listWalletMemberUsers(ctx.db, ctx.walletId);
}

export interface PendingInvitation {
  id: string;
  email: string;
  expiresAt: Date;
}

export async function listPendingInvitations(ctx: WalletContext): Promise<PendingInvitation[]> {
  return ctx.db
    .select({ id: walletInvitations.id, email: walletInvitations.email, expiresAt: walletInvitations.expiresAt })
    .from(walletInvitations)
    .where(
      and(
        eq(walletInvitations.walletId, ctx.walletId),
        isNull(walletInvitations.acceptedAt),
        isNull(walletInvitations.revokedAt),
        gt(walletInvitations.expiresAt, sql`now()`),
      ),
    )
    .orderBy(desc(walletInvitations.createdAt));
}

export type InviteResult = 'invited' | 'forbidden' | 'invalid-email' | 'already-member';

/**
 * Convida um e-mail para a carteira (só owner). Um convite pendente anterior
 * para o mesmo e-mail é revogado e substituído (renova a validade de 7 dias).
 */
export async function inviteMember(ctx: WalletContext, rawEmail: string): Promise<InviteResult> {
  if (ctx.role !== 'owner') return 'forbidden';
  const email = tryNormalizeEmail(rawEmail);
  if (!email) return 'invalid-email';

  return ctx.db.transaction(async (tx) => {
    const [existingMember] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email), sql`${users.walletId} IS NOT NULL`))
      .limit(1);
    if (existingMember) return 'already-member';

    await tx
      .update(walletInvitations)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(walletInvitations.walletId, ctx.walletId),
          eq(walletInvitations.email, email),
          isNull(walletInvitations.acceptedAt),
          isNull(walletInvitations.revokedAt),
        ),
      );
    await tx.insert(walletInvitations).values({
      walletId: ctx.walletId,
      email,
      invitedByUserId: ctx.userId,
      expiresAt: sql`now() + make_interval(days => ${INVITATION_TTL_DAYS})`,
    });
    return 'invited';
  });
}

export async function revokeInvitation(ctx: WalletContext, invitationId: string): Promise<'revoked' | 'forbidden' | 'not-found'> {
  if (ctx.role !== 'owner') return 'forbidden';
  const rows = await ctx.db
    .update(walletInvitations)
    .set({ revokedAt: sql`now()` })
    .where(
      and(
        eq(walletInvitations.id, invitationId),
        eq(walletInvitations.walletId, ctx.walletId),
        isNull(walletInvitations.acceptedAt),
        isNull(walletInvitations.revokedAt),
      ),
    )
    .returning({ id: walletInvitations.id });
  return rows.length > 0 ? 'revoked' : 'not-found';
}

export type RemoveMemberResult = 'removed' | 'forbidden' | 'not-found';

/**
 * Remove um membro da carteira (§4.4.4 / §7.1), só owner, nunca a si mesmo.
 * Membership via `isMemberOfWallet` (home OU vínculo extra):
 * - home (`users.wallet_id`): zera `wallet_id` e apaga TODAS as sessões do
 *   usuário (logout imediato em todos os dispositivos);
 * - vínculo extra: apaga a linha de `wallet_members` — sem ela o seletor e o
 *   cookie de carteira ativa deixam de dar acesso (cai na home).
 * Nos dois casos revoga as chaves de API dele nesta carteira.
 */
export async function removeMember(ctx: WalletContext, targetUserId: string): Promise<RemoveMemberResult> {
  if (ctx.role !== 'owner' || targetUserId === ctx.userId) return 'forbidden';

  return ctx.db.transaction(async (tx) => {
    if (!(await isMemberOfWallet(tx, targetUserId, ctx.walletId))) return 'not-found';

    const removedHome = await tx
      .update(users)
      .set({ walletId: null, role: 'member' })
      .where(and(eq(users.id, targetUserId), eq(users.walletId, ctx.walletId)))
      .returning({ id: users.id });
    await tx
      .delete(walletMembers)
      .where(and(eq(walletMembers.userId, targetUserId), eq(walletMembers.walletId, ctx.walletId)));

    if (removedHome.length > 0) await tx.delete(authSessions).where(eq(authSessions.userId, targetUserId));
    await tx
      .update(apiKeys)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(apiKeys.userId, targetUserId), eq(apiKeys.walletId, ctx.walletId), isNull(apiKeys.revokedAt)));
    return 'removed';
  });
}

// ---------------------------------------------------------------------------
// Carteiras vinculadas (§4.4.5): só o owner principal (dono da 1ª carteira,
// BOOTSTRAP_OWNER_EMAIL) cria uma carteira independente para outra família
// (ex.: pais) sem entrar nela — o convidado é quem vira owner. Owners de
// outras carteiras continuam podendo convidar membros (inviteMember), mas
// não criar carteiras novas.
// ---------------------------------------------------------------------------

export type CreateLinkedWalletResult =
  | { kind: 'created'; walletId: string }
  | { kind: 'invalid-email' }
  | { kind: 'already-member' }
  | { kind: 'forbidden'; reason: 'not_owner' | 'not_bootstrap_owner' };

/** `ctx.userId` normaliza para o mesmo e-mail que `bootstrapOwnerEmail` (owner principal). */
export async function isCurrentUserBootstrapOwner(ctx: WalletContext, bootstrapOwnerEmail: string): Promise<boolean> {
  const [currentUser] = await ctx.db.select({ email: users.email }).from(users).where(eq(users.id, ctx.userId)).limit(1);
  return currentUser !== undefined && isBootstrapOwnerEmail(currentUser.email, bootstrapOwnerEmail);
}

/**
 * Cria uma carteira nova e independente (categorias padrão + conta "Carteira")
 * e convida `ownerEmail` como `owner` dela. Quem cria não vira membro: só
 * quem aceitar o convite entra. Só o owner principal (dono da 1ª carteira,
 * `bootstrapOwnerEmail`) pode criar — defesa em profundidade; a Server Action
 * e a UI também checam. Owners de outras carteiras continuam podendo convidar
 * membros para a própria carteira (`inviteMember`), mas não criar carteiras novas.
 */
export async function createLinkedWallet(
  ctx: WalletContext,
  name: string,
  rawOwnerEmail: string,
  bootstrapOwnerEmail: string,
): Promise<CreateLinkedWalletResult> {
  if (ctx.role !== 'owner') return { kind: 'forbidden', reason: 'not_owner' };
  if (!(await isCurrentUserBootstrapOwner(ctx, bootstrapOwnerEmail))) {
    return { kind: 'forbidden', reason: 'not_bootstrap_owner' };
  }

  const email = tryNormalizeEmail(rawOwnerEmail);
  if (!email) return { kind: 'invalid-email' };

  return ctx.db.transaction(async (tx) => {
    const [existingMember] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, email), sql`${users.walletId} IS NOT NULL`))
      .limit(1);
    if (existingMember) return { kind: 'already-member' };

    const [wallet] = await tx.insert(wallets).values({ name, createdByUserId: ctx.userId }).returning({ id: wallets.id });
    if (!wallet) throw new Error('Failed to create linked wallet');

    await seedDefaultCategories(tx, wallet.id);
    await tx.insert(financialAccounts).values({ walletId: wallet.id, name: 'Carteira', type: 'cash', isDefault: true });

    await tx
      .update(walletInvitations)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(walletInvitations.walletId, wallet.id), eq(walletInvitations.email, email), isNull(walletInvitations.acceptedAt), isNull(walletInvitations.revokedAt)));
    await tx.insert(walletInvitations).values({
      walletId: wallet.id,
      email,
      role: 'owner',
      invitedByUserId: ctx.userId,
      expiresAt: sql`now() + make_interval(days => ${INVITATION_TTL_DAYS})`,
    });

    return { kind: 'created', walletId: wallet.id };
  });
}

export type CreateAdditionalWalletResult =
  | { kind: 'created'; walletId: string }
  | { kind: 'forbidden'; reason: 'not_owner' | 'not_bootstrap_owner' };

/**
 * Cria uma carteira EXTRA do próprio usuário (ex.: condomínio), sem convite
 * nem segundo e-mail: categorias padrão + conta "Carteira" e vínculo
 * `wallet_members(role='owner')` para `ctx.userId`. `users.wallet_id` (home)
 * não muda — a troca é pelo seletor (cookie). Mesmo gate de
 * `createLinkedWallet`: só o owner principal (`bootstrapOwnerEmail`).
 * `created_by_user_id` = criador, como nas vinculadas (§4.4.5).
 */
export async function createAdditionalWallet(
  ctx: WalletContext,
  name: string,
  bootstrapOwnerEmail: string,
): Promise<CreateAdditionalWalletResult> {
  if (ctx.role !== 'owner') return { kind: 'forbidden', reason: 'not_owner' };
  if (!(await isCurrentUserBootstrapOwner(ctx, bootstrapOwnerEmail))) {
    return { kind: 'forbidden', reason: 'not_bootstrap_owner' };
  }

  return ctx.db.transaction(async (tx) => {
    const [wallet] = await tx.insert(wallets).values({ name, createdByUserId: ctx.userId }).returning({ id: wallets.id });
    if (!wallet) throw new Error('Failed to create additional wallet');

    await seedDefaultCategories(tx, wallet.id);
    await tx.insert(financialAccounts).values({ walletId: wallet.id, name: 'Carteira', type: 'cash', isDefault: true });
    await tx.insert(walletMembers).values({ userId: ctx.userId, walletId: wallet.id, role: 'owner' });

    return { kind: 'created', walletId: wallet.id };
  });
}

export interface CreatedWallet {
  id: string;
  name: string;
  memberCount: number;
  pendingInvitationEmail: string | null;
  /**
   * Só apresentação (nenhuma checagem de acesso depende disto): `'extra'` se
   * `ctx.userId` é membro dela via `wallet_members` (veio de
   * `createAdditionalWallet`), `'linked'` se não (veio de `createLinkedWallet`
   * — o criador nunca é membro, só quem aceita o convite). Usado em
   * Configurações pra não rotular a carteira extra como "vinculada".
   */
  kind: 'extra' | 'linked';
}

/** Carteiras vinculadas + extras que `ctx.userId` criou (excluindo a própria carteira dele). */
export async function listCreatedWallets(ctx: WalletContext): Promise<CreatedWallet[]> {
  const createdWallets = await ctx.db
    .select({ id: wallets.id, name: wallets.name })
    .from(wallets)
    .where(and(eq(wallets.createdByUserId, ctx.userId), sql`${wallets.id} != ${ctx.walletId}`))
    .orderBy(desc(wallets.createdAt));
  if (createdWallets.length === 0) return [];

  const walletIds = createdWallets.map((w) => w.id);
  const [members, extraMembers, pending, ownExtraMemberships] = await Promise.all([
    ctx.db
      .select({ walletId: users.walletId, count: sql<number>`count(*)::int` })
      .from(users)
      .where(inArray(users.walletId, walletIds))
      .groupBy(users.walletId),
    ctx.db
      .select({ walletId: walletMembers.walletId, count: sql<number>`count(*)::int` })
      .from(walletMembers)
      .where(inArray(walletMembers.walletId, walletIds))
      .groupBy(walletMembers.walletId),
    ctx.db
      .select({ walletId: walletInvitations.walletId, email: walletInvitations.email })
      .from(walletInvitations)
      .where(
        and(
          inArray(walletInvitations.walletId, walletIds),
          isNull(walletInvitations.acceptedAt),
          isNull(walletInvitations.revokedAt),
          gt(walletInvitations.expiresAt, sql`now()`),
        ),
      ),
    ctx.db
      .select({ walletId: walletMembers.walletId })
      .from(walletMembers)
      .where(and(inArray(walletMembers.walletId, walletIds), eq(walletMembers.userId, ctx.userId))),
  ]);
  const memberCountByWallet = new Map<string | null, number>(members.map((m) => [m.walletId, m.count]));
  for (const m of extraMembers) memberCountByWallet.set(m.walletId, (memberCountByWallet.get(m.walletId) ?? 0) + m.count);
  const pendingByWallet = new Map(pending.map((p) => [p.walletId, p.email]));
  const ownExtraWalletIds = new Set(ownExtraMemberships.map((m) => m.walletId));

  return createdWallets.map((w) => ({
    id: w.id,
    name: w.name,
    memberCount: memberCountByWallet.get(w.id) ?? 0,
    pendingInvitationEmail: pendingByWallet.get(w.id) ?? null,
    kind: ownExtraWalletIds.has(w.id) ? 'extra' : 'linked',
  }));
}
