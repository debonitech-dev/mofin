import { and, eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  authSessions,
  bills,
  categories,
  financialAccounts,
  pushSubscriptions,
  users,
  walletMembers,
  wallets,
} from '@/server/db/schema';
import { seedDefaultCategories } from '@/server/db/seed/categories';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/**
 * Carteira extra (condomínio) — Opção C do plano `ralplan-carteira-condominio`:
 * `users.wallet_id` = home intocada, `wallet_members` = vínculos extras,
 * carteira ativa via cookie por dispositivo. Testes de regressão do PRD US-006.
 */

let db: TestDb;

/** Cookie jar em memória no lugar de `next/headers` (um "dispositivo"). */
const jar = new Map<string, string>();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => db }));
vi.mock('@/server/auth', () => ({ auth: vi.fn() }));
vi.mock('@/env', () => ({ getEnv: () => ({ BOOTSTRAP_OWNER_EMAIL: 'diego@casa.test' }) }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

const {
  ACTIVE_WALLET_COOKIE,
  createTestWalletContext,
  loadWalletContextForUser,
  registerActiveWalletResolver,
  registerSessionUserResolver,
  requireWalletContext,
} = await import('@/server/dal/context');
const { createAdditionalWallet, listMembers, removeMember } = await import('@/server/dal/members');
const { isMemberOfWallet, listUserWallets } = await import('@/server/dal/walletMembership');
const { createApiKey, verifyApiKey } = await import('@/server/dal/apiKeys');
const { isWalletMember } = await import('@/server/dal/apiV1');
const { listWalletPushTargets } = await import('@/server/dal/pushSubscriptions');
const { createAccount } = await import('@/server/dal/accounts');
const { activateCardCycle, closeDueCardInvoices } = await import('@/server/dal/cardInvoices');
const { createTransaction } = await import('@/server/dal/transactions');
const { setApiRuntimeForTests } = await import('@/server/api/bearer');
const lancamentos = await import('@/app/api/v1/lancamentos/route');
const { switchWalletAction, createAdditionalWalletAction } = await import('@/server/actions/members');

const OWNER_EMAIL = 'diego@casa.test';
/** Home: Diego (owner, bootstrap) + Débora (member). Condo: carteira extra só do Diego. */
const home = { walletId: '', diegoId: '', deboraId: '' };
let condoId = '';
let personalKey = '';

const noParams = { params: Promise.resolve({}) } as { params: Promise<Record<string, never>> };
const listTx = (key: string) =>
  lancamentos.GET(new NextRequest('http://localhost/api/v1/lancamentos', { headers: { authorization: `Bearer ${key}` } }), noParams);

/** Simula o dispositivo de `userId` com o cookie de carteira ativa = `walletId`. */
function actAs(userId: string, activeWalletId?: string) {
  jar.clear();
  if (activeWalletId) jar.set(ACTIVE_WALLET_COOKIE, activeWalletId);
  registerSessionUserResolver(async () => userId);
}

async function expectRedirect(promise: Promise<unknown>, url: string) {
  await expect(promise).rejects.toThrow(`NEXT_REDIRECT:${url}`);
}

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  db = await createMigratedTestDb();

  const [w] = await db.insert(wallets).values({ name: 'Casa' }).returning();
  home.walletId = w!.id;
  const [diego] = await db.insert(users).values({ email: OWNER_EMAIL, name: 'Diego', walletId: home.walletId, role: 'owner' }).returning();
  const [debora] = await db.insert(users).values({ email: 'debora@casa.test', name: 'Débora', walletId: home.walletId, role: 'member' }).returning();
  home.diegoId = diego!.id;
  home.deboraId = debora!.id;
  await seedDefaultCategories(db, home.walletId);
  await db.insert(financialAccounts).values({ walletId: home.walletId, name: 'Carteira', type: 'cash', isDefault: true });

  const homeCtx = createTestWalletContext({ db, walletId: home.walletId, userId: home.diegoId, role: 'owner' });
  personalKey = (await createApiKey(homeCtx, { name: 'Muse casa', scopes: ['transactions:read'] })).plaintext;

  const created = await createAdditionalWallet(homeCtx, 'Condomínio');
  condoId = created.walletId;

  // Uma inscrição push por pessoa.
  await db.insert(pushSubscriptions).values([
    { userId: home.diegoId, endpoint: 'https://push.test/diego', p256dh: 'p', auth: 'a' },
    { userId: home.deboraId, endpoint: 'https://push.test/debora', p256dh: 'p', auth: 'a' },
  ]);

  // O resolver real vive em server/auth/index.ts (mockado aqui): mesmo contrato.
  registerActiveWalletResolver(async () => jar.get(ACTIVE_WALLET_COOKIE) ?? null);
}, 60_000);

beforeEach(() => {
  setApiRuntimeForTests({
    db,
    invalidBearerLimiter: new InMemoryRateLimiter({ limit: 10, window: '15 m' }),
    keyMinuteLimiter: new InMemoryRateLimiter({ limit: 1000, window: '1 m' }),
    keyDayLimiter: new InMemoryRateLimiter({ limit: 2000, window: '1 d' }),
  });
});

afterAll(() => {
  setApiRuntimeForTests(null);
  registerActiveWalletResolver(undefined);
});

describe('schema / createAdditionalWallet', () => {
  it('cria a carteira extra sem convite: vínculo owner, seed padrão, home intocada', async () => {
    const [link] = await db.select().from(walletMembers).where(eq(walletMembers.walletId, condoId));
    expect(link).toMatchObject({ userId: home.diegoId, role: 'owner' });
    const [diego] = await db.select().from(users).where(eq(users.id, home.diegoId));
    expect(diego!.walletId).toBe(home.walletId);
    expect(diego!.role).toBe('owner');
    expect((await db.select().from(categories).where(eq(categories.walletId, condoId))).length).toBe(22);
    expect(await db.select().from(financialAccounts).where(eq(financialAccounts.walletId, condoId))).toMatchObject([
      { name: 'Carteira', isDefault: true },
    ]);
  });

  it('qualquer usuário (membro ou owner) cria a própria carteira extra, isolada dos demais', async () => {
    // Usuário descartável, fora da fixture compartilhada (home.deboraId), para não poluir
    // os testes de isolamento/remoção mais abaixo que esperam a Débora intocada.
    const [outroMembro] = await db.insert(users).values({ email: 'outro-membro@casa.test' }).returning();
    const ctx = createTestWalletContext({ db, walletId: home.walletId, userId: outroMembro!.id, role: 'member' });
    const created = await createAdditionalWallet(ctx, 'Extra de outro membro');
    const [link] = await db.select().from(walletMembers).where(eq(walletMembers.walletId, created.walletId));
    expect(link).toMatchObject({ userId: outroMembro!.id, role: 'owner' });
    // A carteira extra dele não aparece pro Diego, e vice-versa (listCreatedWallets filtra por createdByUserId).
    const diegoWallets = await listUserWallets(db, home.diegoId);
    expect(diegoWallets.map((w) => w.id)).not.toContain(created.walletId);
  });

  it('remover usuário apaga os vínculos extras (ON DELETE CASCADE)', async () => {
    const [tmp] = await db.insert(users).values({ email: 'tmp@casa.test' }).returning();
    await db.insert(walletMembers).values({ userId: tmp!.id, walletId: condoId });
    await db.delete(users).where(eq(users.id, tmp!.id));
    expect(await db.select().from(walletMembers).where(eq(walletMembers.userId, tmp!.id))).toHaveLength(0);
  });
});

describe('carteira ativa (cookie) + loadWalletContextForUser', () => {
  it('sem cookie: comportamento idêntico ao atual (home)', async () => {
    expect(await loadWalletContextForUser(db, home.diegoId)).toMatchObject({ walletId: home.walletId, role: 'owner' });
    actAs(home.diegoId);
    expect(await requireWalletContext()).toMatchObject({ walletId: home.walletId, role: 'owner' });
  });

  it('cookie da carteira extra: contexto do condomínio com o papel de wallet_members', async () => {
    actAs(home.diegoId, condoId);
    expect(await requireWalletContext()).toMatchObject({ walletId: condoId, userId: home.diegoId, role: 'owner' });
  });

  it('cookie forjado / carteira da qual não é membro cai na home, sem erro', async () => {
    const [other] = await db.insert(wallets).values({ name: 'Alheia' }).returning();
    for (const forged of [other!.id, 'nao-e-uuid', "x' OR 1=1 --", '00000000-0000-0000-0000-000000000000']) {
      expect(await loadWalletContextForUser(db, home.diegoId, forged)).toMatchObject({ walletId: home.walletId });
      actAs(home.diegoId, forged);
      expect(await requireWalletContext()).toMatchObject({ walletId: home.walletId, role: 'owner' });
    }
  });

  it('switchWalletAction: membro troca (cookie + redirect); carteira alheia apaga o cookie', async () => {
    actAs(home.diegoId, undefined);
    await expectRedirect(switchWalletAction(condoId), '/dashboard');
    expect(jar.get(ACTIVE_WALLET_COOKIE)).toBe(condoId);
    expect(await requireWalletContext()).toMatchObject({ walletId: condoId });

    await expectRedirect(switchWalletAction(home.walletId), '/dashboard');
    expect(jar.get(ACTIVE_WALLET_COOKIE)).toBe(home.walletId);

    const [other] = await db.insert(wallets).values({ name: 'Alheia 2' }).returning();
    await expectRedirect(switchWalletAction(other!.id), '/dashboard');
    expect(jar.has(ACTIVE_WALLET_COOKIE)).toBe(false);
    await expectRedirect(switchWalletAction('lixo'), '/dashboard');
    expect(jar.has(ACTIVE_WALLET_COOKIE)).toBe(false);
  });

  it('seletor: home primeiro, depois os vínculos extras', async () => {
    expect(await listUserWallets(db, home.diegoId)).toEqual([
      { id: home.walletId, name: 'Casa', role: 'owner', isHome: true },
      { id: condoId, name: 'Condomínio', role: 'owner', isHome: false },
    ]);
  });

  it('createAdditionalWalletAction: qualquer usuário cria a própria; aparece no seletor dele', async () => {
    // Precisa de uma home própria pra passar por requireWalletContext() dentro da action.
    const [outraCasa] = await db.insert(wallets).values({ name: 'Outra casa' }).returning();
    const [outroMembro] = await db
      .insert(users)
      .values({ email: 'outro-membro-2@casa.test', walletId: outraCasa!.id, role: 'owner' })
      .returning();
    actAs(outroMembro!.id);
    expect(await createAdditionalWalletAction(undefined, buildFormData({ name: 'Minha' }))).toMatchObject({
      notice: expect.stringContaining('Carteira criada'),
    });
    expect(await createAdditionalWalletAction(undefined, buildFormData({ name: '' }))).toEqual({
      error: 'Dê um nome à carteira (até 60 caracteres).',
    });

    actAs(home.diegoId);
    expect(await createAdditionalWalletAction(undefined, buildFormData({ name: 'Sítio' }))).toMatchObject({
      notice: expect.stringContaining('Carteira criada'),
    });
    const names = (await listUserWallets(db, home.diegoId)).map((w) => w.name);
    expect(names).toEqual(['Casa', 'Condomínio', 'Sítio']);
  });
});

describe('chave de API da carteira pessoal (bug crítico da v1)', () => {
  it('continua 200 com o cookie do dono apontando pro condomínio', async () => {
    actAs(home.diegoId, condoId);
    expect(await requireWalletContext()).toMatchObject({ walletId: condoId });

    const verified = await verifyApiKey(db, personalKey);
    expect(verified).toMatchObject({ walletId: home.walletId, userId: home.diegoId, role: 'owner' });

    const res = await listTx(personalKey);
    expect(res.status).toBe(200);
  });

  it('chave emitida na carteira extra autentica no condomínio, com o papel de wallet_members', async () => {
    const condoCtx = createTestWalletContext({ db, walletId: condoId, userId: home.diegoId, role: 'owner' });
    const condoKey = (await createApiKey(condoCtx, { name: 'Muse condomínio', scopes: ['transactions:read'] })).plaintext;
    expect(await verifyApiKey(db, condoKey)).toMatchObject({ walletId: condoId, userId: home.diegoId, role: 'owner' });
    expect((await listTx(condoKey)).status).toBe(200);
    // A pessoal segue funcionando e isolada na home.
    expect(await verifyApiKey(db, personalKey)).toMatchObject({ walletId: home.walletId });
  });

  it('vínculo extra sem criador: chave autentica via EXISTS(wallet_members) e o papel vem de lá', async () => {
    const [shared] = await db.insert(wallets).values({ name: 'Compartilhada' }).returning();
    await db.insert(walletMembers).values({ userId: home.deboraId, walletId: shared!.id, role: 'member' });
    const ctx = createTestWalletContext({ db, walletId: shared!.id, userId: home.deboraId, role: 'member' });
    const key = (await createApiKey(ctx, { name: 'K', scopes: ['transactions:read'] })).plaintext;
    expect(await verifyApiKey(db, key)).toMatchObject({ walletId: shared!.id, role: 'member' });

    // Sem o vínculo, a chave deixa de autenticar.
    await db.delete(walletMembers).where(and(eq(walletMembers.userId, home.deboraId), eq(walletMembers.walletId, shared!.id)));
    expect(await verifyApiKey(db, key)).toBeNull();
  });
});

describe('isolamento: o outro usuário da carteira pessoal', () => {
  it('nunca lista nem acessa o condomínio', async () => {
    expect(await listUserWallets(db, home.deboraId)).toEqual([
      { id: home.walletId, name: 'Casa', role: 'member', isHome: true },
    ]);
    expect(await isMemberOfWallet(db, home.deboraId, condoId)).toBe(false);

    const condoCtx = createTestWalletContext({ db, walletId: condoId, userId: home.diegoId, role: 'owner' });
    expect((await listMembers(condoCtx)).map((m) => m.id)).toEqual([home.diegoId]);
    expect(await isWalletMember(condoCtx, home.deboraId)).toBe(false);

    // Cookie forjado com o id do condomínio: cai na home dela.
    actAs(home.deboraId, condoId);
    expect(await requireWalletContext()).toMatchObject({ walletId: home.walletId, role: 'member' });
    await expectRedirect(switchWalletAction(condoId), '/dashboard');
    expect(jar.has(ACTIVE_WALLET_COOKIE)).toBe(false);

    // Push do condomínio não chega para ela.
    expect((await listWalletPushTargets(db, condoId)).map((t) => t.userId)).toEqual([home.diegoId]);
  });

  it('lista de membros da home não muda com a carteira extra', async () => {
    const homeCtx = createTestWalletContext({ db, walletId: home.walletId, userId: home.diegoId, role: 'owner' });
    expect((await listMembers(homeCtx)).map((m) => [m.id, m.role])).toEqual([
      [home.diegoId, 'owner'],
      [home.deboraId, 'member'],
    ]);
  });
});

describe('membro removido de wallet_members', () => {
  it('não recupera acesso via switchWalletAction; home e sessões dele ficam intactas', async () => {
    await db.insert(walletMembers).values({ userId: home.deboraId, walletId: condoId, role: 'member' });
    await db.insert(authSessions).values({ sessionToken: 'debora-session', userId: home.deboraId, expires: new Date(Date.now() + 86_400_000) });
    const condoOwnerCtx = createTestWalletContext({ db, walletId: condoId, userId: home.diegoId, role: 'owner' });
    expect((await listMembers(condoOwnerCtx)).map((m) => [m.id, m.role])).toEqual([
      [home.diegoId, 'owner'],
      [home.deboraId, 'member'],
    ]);

    // Com o vínculo ela consegue trocar.
    actAs(home.deboraId);
    await expectRedirect(switchWalletAction(condoId), '/dashboard');
    expect(jar.get(ACTIVE_WALLET_COOKIE)).toBe(condoId);

    expect(await removeMember(condoOwnerCtx, home.deboraId)).toBe('removed');
    expect(await db.select().from(walletMembers).where(eq(walletMembers.userId, home.deboraId))).toHaveLength(0);
    const [debora] = await db.select().from(users).where(eq(users.id, home.deboraId));
    expect(debora!.walletId).toBe(home.walletId);
    expect(await db.select().from(authSessions).where(eq(authSessions.userId, home.deboraId))).toHaveLength(1);

    // Cookie antigo ainda aponta pro condomínio: cai na home.
    expect(await requireWalletContext()).toMatchObject({ walletId: home.walletId });
    // Tentar trocar de novo não dá acesso (cookie é apagado).
    await expectRedirect(switchWalletAction(condoId), '/dashboard');
    expect(jar.has(ACTIVE_WALLET_COOKIE)).toBe(false);
    expect(await removeMember(condoOwnerCtx, home.deboraId)).toBe('not-found');
  });

  it('remoção de membro da home continua como antes (zera wallet_id e apaga sessões)', async () => {
    const [tmp] = await db.insert(users).values({ email: 'tmp2@casa.test', walletId: home.walletId }).returning();
    await db.insert(authSessions).values({ sessionToken: 'tmp2-session', userId: tmp!.id, expires: new Date(Date.now() + 86_400_000) });
    const homeCtx = createTestWalletContext({ db, walletId: home.walletId, userId: home.diegoId, role: 'owner' });
    expect(await removeMember(homeCtx, tmp!.id)).toBe('removed');
    const [row] = await db.select().from(users).where(eq(users.id, tmp!.id));
    expect(row!.walletId).toBeNull();
    expect(await db.select().from(authSessions).where(eq(authSessions.userId, tmp!.id))).toHaveLength(0);
  });
});

describe('walletOwnerId e push do condomínio com a home ativa', () => {
  it('fechamento automático de fatura do condomínio é autorado pelo criador', async () => {
    // Dono está com a home ativa neste dispositivo; o cron não depende disso.
    actAs(home.diegoId, home.walletId);
    expect(await requireWalletContext()).toMatchObject({ walletId: home.walletId });

    const condoCtx = createTestWalletContext({ db, walletId: condoId, userId: home.diegoId, role: 'owner' });
    const card = await createAccount(condoCtx, { name: 'Cartão condomínio', type: 'credit_card', currency: 'BRL', closingDay: 5, dueDay: 12 });
    await activateCardCycle(condoCtx, card.id, { confirm: true, today: '2031-01-10' });
    await createTransaction(condoCtx, {
      type: 'expense',
      amountCents: 4_200,
      occurredOn: '2031-01-11',
      description: 'Taxa',
      source: 'manual',
      accountId: card.id,
    });

    // Contexto do cron: userId não é usado como autor (walletOwnerId resolve).
    const cronCtx = createTestWalletContext({ db, walletId: condoId, userId: home.deboraId, role: 'owner' });
    const closed = await closeDueCardInvoices(cronCtx, '2031-02-06');
    expect(closed.filter((i) => i.accountId === card.id)).toHaveLength(1);
    const [bill] = await db.select().from(bills).where(eq(bills.walletId, condoId));
    expect(bill?.createdByUserId).toBe(home.diegoId);
  });

  it('push do condomínio chega ao criador; o da home chega aos dois', async () => {
    expect((await listWalletPushTargets(db, condoId)).map((t) => t.userId)).toEqual([home.diegoId]);
    expect(new Set((await listWalletPushTargets(db, home.walletId)).map((t) => t.userId))).toEqual(
      new Set([home.diegoId, home.deboraId]),
    );
  });
});
