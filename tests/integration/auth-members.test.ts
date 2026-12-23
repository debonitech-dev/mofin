import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { isSignInAllowed } from '@/server/auth/allowlist';
import { replaceVerificationToken } from '@/server/dal/authAdapter';
import { createTestWalletContext } from '@/server/dal/context';
import {
  acceptPendingInvitation,
  createBootstrapWallet,
  createLinkedWallet,
  getOnboardingState,
  getSignInEligibility,
  inviteMember,
  listMembers,
  listPendingInvitations,
  removeMember,
  revokeInvitation,
} from '@/server/dal/members';
import {
  apiKeys,
  authSessions,
  authVerificationTokens,
  categories,
  financialAccounts,
  users,
  walletInvitations,
  wallets,
} from '@/server/db/schema';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

const OWNER = 'dono@example.test';
let db: TestDb;

beforeEach(async () => {
  db = await createMigratedTestDb();
}, 60_000);

async function insertUser(email: string, walletId: string | null = null, role: 'owner' | 'member' = 'member') {
  const [u] = await db.insert(users).values({ email, walletId, role }).returning();
  return u!;
}

async function bootstrap() {
  const owner = await insertUser(OWNER);
  expect(await createBootstrapWallet(owner.id, OWNER, 'Família', db)).toBe('created');
  const [row] = await db.select().from(users).where(eq(users.id, owner.id));
  const ctx = createTestWalletContext({ db, walletId: row!.walletId!, userId: owner.id, role: 'owner' });
  return { owner, ctx };
}

describe('bootstrap da 1ª carteira', () => {
  it('cria carteira, owner, categorias padrão e conta default; só uma vez', async () => {
    const facts = await getSignInEligibility(OWNER, db);
    expect(isSignInAllowed(OWNER, facts, OWNER)).toBe(true);

    const { owner, ctx } = await bootstrap();
    const [u] = await db.select().from(users).where(eq(users.id, owner.id));
    expect(u!.role).toBe('owner');
    expect((await db.select().from(categories).where(eq(categories.walletId, ctx.walletId))).length).toBe(22);
    const accounts = await db.select().from(financialAccounts).where(eq(financialAccounts.walletId, ctx.walletId));
    expect(accounts).toMatchObject([{ name: 'Carteira', isDefault: true }]);

    // Com carteira existente o bootstrap fecha: nem outro usuário nem repetição criam outra.
    const other = await insertUser('outro@example.test');
    expect(await createBootstrapWallet(other.id, 'outro@example.test', 'X', db)).toBe('not-allowed');
    expect(await createBootstrapWallet(owner.id, OWNER, 'Y', db)).toBe('not-allowed');
    expect((await db.select().from(wallets)).length).toBe(1);
  });

  it('e-mail diferente do BOOTSTRAP_OWNER_EMAIL não cria carteira', async () => {
    const u = await insertUser('intruso@example.test');
    expect(await createBootstrapWallet(u.id, OWNER, 'X', db)).toBe('not-allowed');
    expect(await getOnboardingState(u.id, OWNER, db)).toEqual({ kind: 'waiting' });
  });
});

describe('convites', () => {
  it('owner convida; convidado passa na allowlist e aceita; membro não convida', async () => {
    const { ctx } = await bootstrap();
    expect(await inviteMember(ctx, ' Parceira@Example.test ')).toBe('invited');
    expect(await listPendingInvitations(ctx)).toMatchObject([{ email: 'parceira@example.test' }]);

    const facts = await getSignInEligibility('parceira@example.test', db);
    expect(isSignInAllowed('parceira@example.test', facts, OWNER)).toBe(true);
    // Não convidado continua negado.
    const strangerFacts = await getSignInEligibility('x@example.test', db);
    expect(isSignInAllowed('x@example.test', strangerFacts, OWNER)).toBe(false);

    const guest = await insertUser('parceira@example.test');
    expect(await getOnboardingState(guest.id, OWNER, db)).toEqual({ kind: 'invitation', walletName: 'Família' });
    expect(await acceptPendingInvitation(guest.id, db)).toBe(true);
    expect(await acceptPendingInvitation(guest.id, db)).toBe(false);
    expect(await getOnboardingState(guest.id, OWNER, db)).toEqual({ kind: 'has-wallet' });
    expect((await listMembers(ctx)).map((m) => m.email)).toEqual([OWNER, 'parceira@example.test']);
    expect(await listPendingInvitations(ctx)).toEqual([]);

    const memberCtx = createTestWalletContext({ db, walletId: ctx.walletId, userId: guest.id, role: 'member' });
    expect(await inviteMember(memberCtx, 'z@example.test')).toBe('forbidden');
    expect(await inviteMember(ctx, 'parceira@example.test')).toBe('already-member');
    expect(await inviteMember(ctx, 'invalido')).toBe('invalid-email');
  });

  it('reconvidar substitui o convite pendente; revogado e expirado não valem', async () => {
    const { ctx } = await bootstrap();
    await inviteMember(ctx, 'b@example.test');
    await inviteMember(ctx, 'b@example.test');
    const pending = await db
      .select()
      .from(walletInvitations)
      .where(and(eq(walletInvitations.email, 'b@example.test'), isNull(walletInvitations.revokedAt)));
    expect(pending.length).toBe(1);

    expect(await revokeInvitation(ctx, pending[0]!.id)).toBe('revoked');
    expect((await getSignInEligibility('b@example.test', db)).hasPendingInvitation).toBe(false);

    await inviteMember(ctx, 'c@example.test');
    await db
      .update(walletInvitations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(walletInvitations.email, 'c@example.test'));
    expect((await getSignInEligibility('c@example.test', db)).hasPendingInvitation).toBe(false);
  });
});

describe('criação de carteira vinculada (§ restrição ao bootstrap owner)', () => {
  it('bootstrap owner cria carteira vinculada com sucesso', async () => {
    const { ctx } = await bootstrap();
    const result = await createLinkedWallet(ctx, 'Carteira dos pais', 'pais@example.test', OWNER);
    expect(result.kind).toBe('created');
  });

  it('owner de outra carteira (não-bootstrap) recebe forbidden/not_bootstrap_owner', async () => {
    const otherOwner = await insertUser('outro-owner@example.test');
    const [wallet] = await db.insert(wallets).values({ name: 'Outra carteira', createdByUserId: null }).returning();
    await db.update(users).set({ walletId: wallet!.id, role: 'owner' }).where(eq(users.id, otherOwner.id));
    const ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: otherOwner.id, role: 'owner' });

    const result = await createLinkedWallet(ctx, 'Carteira nova', 'alguem@example.test', OWNER);
    expect(result).toEqual({ kind: 'forbidden', reason: 'not_bootstrap_owner' });
  });

  it('member (role !== owner) recebe forbidden/not_owner, igual a hoje', async () => {
    const { ctx, owner } = await bootstrap();
    const member = await insertUser('membro@example.test', ctx.walletId, 'member');
    const memberCtx = createTestWalletContext({ db, walletId: ctx.walletId, userId: member.id, role: 'member' });

    const result = await createLinkedWallet(memberCtx, 'Carteira nova', 'alguem@example.test', OWNER);
    expect(result).toEqual({ kind: 'forbidden', reason: 'not_owner' });
    expect(owner).toBeDefined();
  });

  it('inviteMember continua funcionando para owner não-bootstrap, inalterado', async () => {
    const otherOwner = await insertUser('outro-owner-2@example.test');
    const [wallet] = await db.insert(wallets).values({ name: 'Outra carteira 2', createdByUserId: otherOwner.id }).returning();
    await db.update(users).set({ walletId: wallet!.id, role: 'owner' }).where(eq(users.id, otherOwner.id));
    const ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: otherOwner.id, role: 'owner' });

    expect(await inviteMember(ctx, 'convidado@example.test')).toBe('invited');
  });
});

describe('remoção de membro', () => {
  it('zera wallet_id, apaga TODAS as sessões e revoga chaves de API; owner não se remove', async () => {
    const { owner, ctx } = await bootstrap();
    const member = await insertUser('m@example.test', ctx.walletId);
    const future = new Date(Date.now() + 86_400_000);
    await db.insert(authSessions).values([
      { sessionToken: 's1', userId: member.id, expires: future },
      { sessionToken: 's2', userId: member.id, expires: future },
      { sessionToken: 's3', userId: owner.id, expires: future },
    ]);
    await db.insert(apiKeys).values({
      walletId: ctx.walletId,
      userId: member.id,
      name: 'bot',
      prefix: 'fin_live_ab12',
      keyHash: 'a'.repeat(64),
    });

    expect(await removeMember(ctx, owner.id)).toBe('forbidden');
    const memberCtx = createTestWalletContext({ db, walletId: ctx.walletId, userId: member.id, role: 'member' });
    expect(await removeMember(memberCtx, owner.id)).toBe('forbidden');

    expect(await removeMember(ctx, member.id)).toBe('removed');
    const [m] = await db.select().from(users).where(eq(users.id, member.id));
    expect(m!.walletId).toBeNull();
    expect(await db.select().from(authSessions).where(eq(authSessions.userId, member.id))).toEqual([]);
    expect((await db.select().from(authSessions)).map((s) => s.sessionToken)).toEqual(['s3']);
    const [key] = await db.select().from(apiKeys);
    expect(key!.revokedAt).not.toBeNull();

    // Removido sem novo convite não passa mais na allowlist.
    const facts = await getSignInEligibility('m@example.test', db);
    expect(isSignInAllowed('m@example.test', facts, OWNER)).toBe(false);
    expect(await removeMember(ctx, member.id)).toBe('not-found');
  });
});

describe('tokens OTP (adapter)', () => {
  it('reenvio apaga tokens anteriores do mesmo e-mail (só 1 código válido)', async () => {
    const expires = new Date(Date.now() + 600_000);
    await replaceVerificationToken(db, { identifier: 'a@example.test', token: 'hash1', expires });
    await replaceVerificationToken(db, { identifier: 'a@example.test', token: 'hash2', expires });
    await replaceVerificationToken(db, { identifier: 'outro@example.test', token: 'hash3', expires });
    await replaceVerificationToken(db, { identifier: 'a@example.test', token: 'hash4', expires });

    const rows = await db.select().from(authVerificationTokens);
    expect(rows.map((r) => `${r.identifier}:${r.token}`).sort()).toEqual([
      'a@example.test:hash4',
      'outro@example.test:hash3',
    ]);
  });
});
