import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { financialAccounts, users, walletPhoneContacts, wallets } from '@/server/db/schema';
import { seedDefaultCategories } from '@/server/db/seed/categories';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

const { createApiKey, createManagedApiKey } = await import('@/server/dal/apiKeys');
const { createTestWalletContext } = await import('@/server/dal/context');
const { normalizePhoneNumber, createPhoneContact, listPhoneContacts } = await import('@/server/dal/phoneContacts');
const { setApiRuntimeForTests } = await import('@/server/api/bearer');
const contatosRoute = await import('@/app/api/v1/contatos/route');
const contatoRoute = await import('@/app/api/v1/contatos/[id]/route');
const lancamentos = await import('@/app/api/v1/lancamentos/route');

let db: TestDb;

/** W1: carteira do Diego (owner) + Débora (member). Linked: carteira vinculada criada pelo Diego, dona = Mãe. */
const w1 = { walletId: '', ownerId: '', memberId: '' };
const linked = { walletId: '', parentId: '' };
const w2 = { walletId: '', ownerId: '' };
let ownerKey = '';
let ownerTxOnlyKey = '';
let ownerReadTxKey = '';
let memberWriteKey = '';
let managedKey = '';
let w2Key = '';

const BASE = 'http://localhost/api/v1';
const noParams = { params: Promise.resolve({}) } as { params: Promise<Record<string, never>> };
const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

function req(path: string, init: { method?: string; key?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.key) headers.authorization = `Bearer ${init.key}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new NextRequest(`${BASE}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

const createContact = (key: string, body: unknown) => contatosRoute.POST(req('/contatos', { method: 'POST', key, body }), noParams);
const lookup = (key: string, phone: string) =>
  contatosRoute.GET(req(`/contatos?phone=${encodeURIComponent(phone)}`, { key }), noParams);

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  db = await createMigratedTestDb();

  const [wallet1] = await db.insert(wallets).values({ name: 'Diego & Débora' }).returning();
  w1.walletId = wallet1!.id;
  const [owner] = await db.insert(users).values({ email: 'diego@w1.test', name: 'Diego', walletId: w1.walletId, role: 'owner' }).returning();
  const [member] = await db.insert(users).values({ email: 'debora@w1.test', name: 'Débora', walletId: w1.walletId, role: 'member' }).returning();
  w1.ownerId = owner!.id;
  w1.memberId = member!.id;
  await seedDefaultCategories(db, w1.walletId);
  await db.insert(financialAccounts).values({ walletId: w1.walletId, name: 'Carteira', type: 'cash', isDefault: true });

  const [linkedWallet] = await db.insert(wallets).values({ name: 'Pais', createdByUserId: w1.ownerId }).returning();
  linked.walletId = linkedWallet!.id;
  const [parent] = await db.insert(users).values({ email: 'mae@pais.test', name: 'Mãe', walletId: linked.walletId, role: 'owner' }).returning();
  linked.parentId = parent!.id;
  await seedDefaultCategories(db, linked.walletId);
  await db.insert(financialAccounts).values({ walletId: linked.walletId, name: 'Conta', type: 'checking', isDefault: true });

  const [wallet2] = await db.insert(wallets).values({ name: 'W2' }).returning();
  w2.walletId = wallet2!.id;
  const [owner2] = await db.insert(users).values({ email: 'owner@w2.test', walletId: w2.walletId, role: 'owner' }).returning();
  w2.ownerId = owner2!.id;

  const ownerCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.ownerId, role: 'owner' });
  const memberCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.memberId, role: 'member' });
  const w2Ctx = createTestWalletContext({ db, walletId: w2.walletId, userId: w2.ownerId, role: 'owner' });

  ownerKey = (await createApiKey(ownerCtx, { name: 'Muse', scopes: ['contacts:read', 'contacts:write', 'transactions:write'] })).plaintext;
  ownerTxOnlyKey = (await createApiKey(ownerCtx, { name: 'Muse antigo', scopes: ['transactions:write'] })).plaintext;
  ownerReadTxKey = (await createApiKey(ownerCtx, { name: 'Leitura', scopes: ['transactions:read'] })).plaintext;
  memberWriteKey = (await createApiKey(memberCtx, { name: 'Débora', scopes: ['contacts:read', 'contacts:write'] })).plaintext;
  managedKey = (
    await createManagedApiKey(ownerCtx, linked.walletId, {
      name: 'Muse pais',
      scopes: ['contacts:read', 'contacts:write', 'transactions:write'],
    })
  ).plaintext;
  w2Key = (await createApiKey(w2Ctx, { name: 'W2', scopes: ['contacts:read', 'contacts:write'] })).plaintext;
}, 60_000);

beforeEach(() => {
  setApiRuntimeForTests({
    db,
    invalidBearerLimiter: new InMemoryRateLimiter({ limit: 10, window: '15 m' }),
    keyMinuteLimiter: new InMemoryRateLimiter({ limit: 1000, window: '1 m' }),
    keyDayLimiter: new InMemoryRateLimiter({ limit: 2000, window: '1 d' }),
  });
});

afterAll(() => setApiRuntimeForTests(null));

describe('normalizePhoneNumber', () => {
  it('aceita formatos comuns e o JID do WhatsApp; rejeita lixo', () => {
    expect(normalizePhoneNumber('+55 (11) 99999-8888')).toBe('+5511999998888');
    expect(normalizePhoneNumber('5511999998888')).toBe('+5511999998888');
    expect(normalizePhoneNumber('5511999998888@s.whatsapp.net')).toBe('+5511999998888');
    expect(normalizePhoneNumber('123')).toBeNull();
    expect(normalizePhoneNumber('+0 11 99999-8888')).toBeNull();
    expect(normalizePhoneNumber('abc')).toBeNull();
  });
});

describe('POST/GET /api/v1/contatos', () => {
  let contactId = '';

  it('owner cadastra mapeamento ⇒ 201 com telefone normalizado em E.164', async () => {
    const res = await createContact(ownerKey, { phone_number: '+55 (11) 98888-7777', user_id: w1.memberId });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.contact).toMatchObject({ phone_number: '+5511988887777', user_id: w1.memberId, user_name: 'Débora' });
    contactId = body.contact.id;
  });

  it('consulta telefone mapeado ⇒ 200 com user_id (também pelo JID do WhatsApp)', async () => {
    const res = await lookup(ownerKey, '+5511988887777');
    expect(res.status).toBe(200);
    expect((await res.json()).contact).toMatchObject({ id: contactId, user_id: w1.memberId });

    const jid = await lookup(ownerKey, '5511988887777@s.whatsapp.net');
    expect((await jid.json()).contact.user_id).toBe(w1.memberId);
  });

  it('celular BR sem o 9º dígito encontra o cadastro com 9', async () => {
    const res = await lookup(ownerKey, '+551188887777');
    expect(res.status).toBe(200);
    expect((await res.json()).contact.user_id).toBe(w1.memberId);
  });

  it('telefone sem mapeamento ⇒ 404', async () => {
    const res = await lookup(ownerKey, '+5521977776666');
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('not_found');
  });

  it('consulta aceita chave só com transactions:write; transactions:read ⇒ 403', async () => {
    expect((await lookup(ownerTxOnlyKey, '+5511988887777')).status).toBe(200);
    expect((await lookup(ownerReadTxKey, '+5511988887777')).status).toBe(403);
  });

  it('listagem exige contacts:read', async () => {
    const ok = await contatosRoute.GET(req('/contatos', { key: ownerKey }), noParams);
    expect(ok.status).toBe(200);
    expect((await ok.json()).count).toBe(1);
    expect((await contatosRoute.GET(req('/contatos', { key: ownerTxOnlyKey }), noParams)).status).toBe(403);
  });

  it('mesmo telefone duplicado na mesma carteira ⇒ 409 (mesmo em outro formato)', async () => {
    const res = await createContact(ownerKey, { phone_number: '5511988887777', user_id: w1.ownerId });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('phone_already_registered');
  });

  it('mesmo telefone em outra carteira é permitido', async () => {
    const res = await createContact(w2Key, { phone_number: '+5511988887777', user_id: w2.ownerId });
    expect(res.status).toBe(201);
    // ...e não vaza entre carteiras: W1 continua resolvendo para a Débora.
    expect((await (await lookup(ownerKey, '+5511988887777')).json()).contact.user_id).toBe(w1.memberId);
  });

  it('telefone inválido ⇒ 422; usuário de outra carteira ⇒ 422', async () => {
    const bad = await createContact(ownerKey, { phone_number: '12', user_id: w1.ownerId });
    expect(bad.status).toBe(422);
    expect((await bad.json()).error.code).toBe('invalid_phone');

    const cross = await createContact(ownerKey, { phone_number: '+5511900001111', user_id: w2.ownerId });
    expect(cross.status).toBe(422);
    expect((await cross.json()).error.code).toBe('user_not_found');
  });

  it('membro não-owner não cria, não edita e não remove ⇒ 403', async () => {
    const create = await createContact(memberWriteKey, { phone_number: '+5511900002222', user_id: w1.memberId });
    expect(create.status).toBe(403);

    const patch = await contatoRoute.PATCH(
      req(`/contatos/${contactId}`, { method: 'PATCH', key: memberWriteKey, body: { user_id: w1.memberId } }),
      idParams(contactId),
    );
    expect(patch.status).toBe(403);

    const del = await contatoRoute.DELETE(req(`/contatos/${contactId}`, { method: 'DELETE', key: memberWriteKey }), idParams(contactId));
    expect(del.status).toBe(403);

    // Ainda existe.
    expect((await lookup(ownerKey, '+5511988887777')).status).toBe(200);
  });

  it('DAL também nega gestão a membro comum', async () => {
    const memberCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.memberId, role: 'member' });
    const result = await createPhoneContact(memberCtx, { phoneNumber: '+5511900003333', userId: w1.memberId });
    expect(result).toEqual({ ok: false, error: 'forbidden' });
  });

  it('outra carteira não edita nem remove o contato ⇒ 404', async () => {
    const patch = await contatoRoute.PATCH(
      req(`/contatos/${contactId}`, { method: 'PATCH', key: w2Key, body: { user_id: w2.ownerId } }),
      idParams(contactId),
    );
    expect(patch.status).toBe(404);
    const del = await contatoRoute.DELETE(req(`/contatos/${contactId}`, { method: 'DELETE', key: w2Key }), idParams(contactId));
    expect(del.status).toBe(404);
  });

  it('owner edita e remove o mapeamento', async () => {
    const patch = await contatoRoute.PATCH(
      req(`/contatos/${contactId}`, { method: 'PATCH', key: ownerKey, body: { user_id: w1.ownerId } }),
      idParams(contactId),
    );
    expect(patch.status).toBe(200);
    expect((await patch.json()).contact.user_id).toBe(w1.ownerId);

    const del = await contatoRoute.DELETE(req(`/contatos/${contactId}`, { method: 'DELETE', key: ownerKey }), idParams(contactId));
    expect(del.status).toBe(200);
    expect((await lookup(ownerKey, '+5511988887777')).status).toBe(404);
  });

  it('membro removido da carteira deixa de ser resolvido ⇒ 404', async () => {
    const [temp] = await db.insert(users).values({ email: 'temp@w1.test', name: 'Temp', walletId: w1.walletId, role: 'member' }).returning();
    expect((await createContact(ownerKey, { phone_number: '+5511955554444', user_id: temp!.id })).status).toBe(201);
    expect((await lookup(ownerKey, '+5511955554444')).status).toBe(200);

    await db.update(users).set({ walletId: null }).where(eq(users.id, temp!.id));
    expect((await lookup(ownerKey, '+5511955554444')).status).toBe(404);
  });
});

describe('carteira vinculada: autoria correta dos lançamentos do assistente', () => {
  it('chave gerenciada pelo Diego + mapeamento ⇒ lançamento fica no nome da Mãe', async () => {
    const created = await createContact(managedKey, { phone_number: '+5516991112222', user_id: linked.parentId });
    expect(created.status).toBe(201);

    const found = await lookup(managedKey, '5516991112222@s.whatsapp.net');
    expect(found.status).toBe(200);
    const authorUserId = (await found.json()).contact.user_id as string;
    expect(authorUserId).toBe(linked.parentId);

    const tx = await lancamentos.POST(
      req('/lancamentos', {
        method: 'POST',
        key: managedKey,
        body: { type: 'expense', amount: '45,00', description: 'mercado', author_user_id: authorUserId },
        headers: { 'idempotency-key': 'wamid.linked-1' },
      }),
      noParams,
    );
    expect(tx.status).toBe(201);
    expect((await tx.json()).transaction.author_user_id).toBe(linked.parentId);
  });

  it('sem mapeamento o lançamento continua caindo no dono da chave (fallback)', async () => {
    expect((await lookup(managedKey, '+5516990000000')).status).toBe(404);
    const tx = await lancamentos.POST(
      req('/lancamentos', {
        method: 'POST',
        key: managedKey,
        body: { type: 'expense', amount: '10', description: 'padaria' },
        headers: { 'idempotency-key': 'wamid.linked-2' },
      }),
      noParams,
    );
    expect(tx.status).toBe(201);
    expect((await tx.json()).transaction.author_user_id).toBe(w1.ownerId);
  });

  it('owner gerencia contatos da carteira vinculada que criou (UI); outro owner não', async () => {
    const diegoCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.ownerId, role: 'owner' });
    const w2Ctx = createTestWalletContext({ db, walletId: w2.walletId, userId: w2.ownerId, role: 'owner' });

    const list = await listPhoneContacts(diegoCtx, linked.walletId);
    expect(list.map((c) => c.phoneNumber)).toEqual(['+5516991112222']);
    expect(await listPhoneContacts(w2Ctx, linked.walletId)).toEqual([]);

    const denied = await createPhoneContact(w2Ctx, { phoneNumber: '+5516993334444', userId: linked.parentId }, linked.walletId);
    expect(denied).toEqual({ ok: false, error: 'forbidden' });

    const rows = await db.select().from(walletPhoneContacts).where(eq(walletPhoneContacts.walletId, linked.walletId));
    expect(rows).toHaveLength(1);
  });
});
