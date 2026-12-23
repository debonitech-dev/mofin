import { and, eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiKeys, bills, budgets, categories, financialAccounts, transactions, users, wallets } from '@/server/db/schema';
import { seedDefaultCategories } from '@/server/db/seed/categories';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

const { createApiKey, listApiKeys, revokeApiKey, hashApiKey } = await import('@/server/dal/apiKeys');
const { createTestWalletContext } = await import('@/server/dal/context');
const { setApiRuntimeForTests } = await import('@/server/api/bearer');
const health = await import('@/app/api/v1/health/route');
const lancamentos = await import('@/app/api/v1/lancamentos/route');
const resumo = await import('@/app/api/v1/resumo/route');
const pendencias = await import('@/app/api/v1/pendencias/route');
const billsRoute = await import('@/app/api/v1/bills/route');
const billRoute = await import('@/app/api/v1/bills/[id]/route');
const lancamentoRoute = await import('@/app/api/v1/lancamentos/[id]/route');
const contasRoute = await import('@/app/api/v1/contas/route');
const contaRoute = await import('@/app/api/v1/contas/[id]/route');
const categoriasRoute = await import('@/app/api/v1/categorias/route');
const categoriaRoute = await import('@/app/api/v1/categorias/[id]/route');
const orcamentosRoute = await import('@/app/api/v1/orcamentos/route');
const orcamentoRoute = await import('@/app/api/v1/orcamentos/[id]/route');
const recorrentesRoute = await import('@/app/api/v1/recorrentes/route');
const recorrenteRoute = await import('@/app/api/v1/recorrentes/[id]/route');
const metasRoute = await import('@/app/api/v1/metas/route');
const metaRoute = await import('@/app/api/v1/metas/[id]/route');
const dividasRoute = await import('@/app/api/v1/dividas/route');
const dividaRoute = await import('@/app/api/v1/dividas/[id]/route');
const dividaPagamentosRoute = await import('@/app/api/v1/dividas/[id]/pagamentos/route');
const dividaCronogramaRoute = await import('@/app/api/v1/dividas/[id]/cronograma/route');
const { addToIsoDate, monthEndIso, todayIso } = await import('@/server/api/schemas');

let db: TestDb;
let invalidLimiter: InMemoryRateLimiter;
let minuteLimiter: InMemoryRateLimiter;

const w1 = { walletId: '', ownerId: '', memberId: '', defaultAccountId: '', nubankId: '', mercadoId: '' };
const w2 = { walletId: '', ownerId: '', accountId: '' };
let ownerKey = '';
let memberReadOnlyKey = '';
let w2Key = '';

const BASE = 'http://localhost/api/v1';
const noParams = { params: Promise.resolve({}) } as { params: Promise<Record<string, never>> };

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

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  db = await createMigratedTestDb();

  const [wallet1] = await db.insert(wallets).values({ name: 'W1' }).returning();
  w1.walletId = wallet1!.id;
  const [owner] = await db.insert(users).values({ email: 'owner@w1.test', name: 'Ana', walletId: w1.walletId, role: 'owner' }).returning();
  const [member] = await db.insert(users).values({ email: 'member@w1.test', name: 'Bia', walletId: w1.walletId, role: 'member' }).returning();
  w1.ownerId = owner!.id;
  w1.memberId = member!.id;
  await seedDefaultCategories(db, w1.walletId);
  const [def] = await db.insert(financialAccounts).values({ walletId: w1.walletId, name: 'Carteira', type: 'cash', isDefault: true }).returning();
  const [nu] = await db.insert(financialAccounts).values({ walletId: w1.walletId, name: 'Nubank', type: 'credit_card' }).returning();
  w1.defaultAccountId = def!.id;
  w1.nubankId = nu!.id;
  const [mercado] = await db
    .select()
    .from(categories)
    .where(and(eq(categories.walletId, w1.walletId), eq(categories.nameNormalized, 'mercado')));
  w1.mercadoId = mercado!.id;

  const [wallet2] = await db.insert(wallets).values({ name: 'W2' }).returning();
  w2.walletId = wallet2!.id;
  const [owner2] = await db.insert(users).values({ email: 'owner@w2.test', walletId: w2.walletId, role: 'owner' }).returning();
  w2.ownerId = owner2!.id;
  await seedDefaultCategories(db, w2.walletId);
  const [acc2] = await db.insert(financialAccounts).values({ walletId: w2.walletId, name: 'Banco W2', type: 'checking', isDefault: true }).returning();
  w2.accountId = acc2!.id;

  const ownerCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.ownerId, role: 'owner' });
  const memberCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.memberId, role: 'member' });
  const w2Ctx = createTestWalletContext({ db, walletId: w2.walletId, userId: w2.ownerId, role: 'owner' });
  ownerKey = (
    await createApiKey(ownerCtx, {
      name: 'Assistente Ana',
      scopes: [
        'transactions:write',
        'transactions:read',
        'reports:read',
        'bills:read',
        'bills:write',
        'accounts:read',
        'accounts:write',
        'categories:read',
        'categories:write',
        'budgets:read',
        'budgets:write',
        'recurring:read',
        'recurring:write',
        'goals:read',
        'goals:write',
        'debts:read',
        'debts:write',
      ],
    })
  ).plaintext;
  memberReadOnlyKey = (await createApiKey(memberCtx, { name: 'Assistente Bia', scopes: ['transactions:read'] })).plaintext;
  w2Key = (
    await createApiKey(w2Ctx, {
      name: 'W2',
      scopes: ['transactions:write', 'transactions:read', 'bills:write', 'bills:read', 'debts:write', 'debts:read', 'reports:read'],
    })
  ).plaintext;
}, 60_000);

beforeEach(() => {
  invalidLimiter = new InMemoryRateLimiter({ limit: 10, window: '15 m' });
  minuteLimiter = new InMemoryRateLimiter({ limit: 60, window: '1 m' });
  setApiRuntimeForTests({
    db,
    invalidBearerLimiter: invalidLimiter,
    keyMinuteLimiter: minuteLimiter,
    keyDayLimiter: new InMemoryRateLimiter({ limit: 2000, window: '1 d' }),
  });
});

afterAll(() => setApiRuntimeForTests(null));

describe('chaves de API (dal/apiKeys)', () => {
  it('armazena só o HMAC e o prefixo — nunca a chave em claro', async () => {
    const rows = await db.select().from(apiKeys).where(eq(apiKeys.walletId, w1.walletId));
    for (const r of rows) {
      expect(r.keyHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(r)).not.toContain(ownerKey);
    }
    expect(rows.some((r) => r.keyHash === hashApiKey(ownerKey))).toBe(true);
    expect(ownerKey).toMatch(/^fin_live_[A-Za-z0-9_-]{43}$/);
    expect(ownerKey.startsWith(rows.find((r) => r.keyHash === hashApiKey(ownerKey))!.prefix)).toBe(true);
  });

  it('membro lista só as próprias chaves; owner vê todas da carteira (sem hash)', async () => {
    const memberCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.memberId, role: 'member' });
    const ownerCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.ownerId, role: 'owner' });
    const mine = await listApiKeys(memberCtx);
    expect(mine.every((k) => k.userId === w1.memberId)).toBe(true);
    const all = await listApiKeys(ownerCtx);
    expect(new Set(all.map((k) => k.userId))).toEqual(new Set([w1.ownerId, w1.memberId]));
    expect(JSON.stringify(all)).not.toMatch(/keyHash|key_hash/);
  });

  it('membro não revoga chave de outro; owner revoga a de qualquer membro; outra carteira nunca', async () => {
    const memberCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.memberId, role: 'member' });
    const ownerCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.ownerId, role: 'owner' });
    const w2Ctx = createTestWalletContext({ db, walletId: w2.walletId, userId: w2.ownerId, role: 'owner' });
    const { apiKey: target } = await createApiKey(memberCtx, { name: 'temp', scopes: ['reports:read'] });
    const { apiKey: ownerTemp } = await createApiKey(ownerCtx, { name: 'temp-owner', scopes: ['reports:read'] });

    expect(await revokeApiKey(memberCtx, ownerTemp.id)).toBe(false);
    expect(await revokeApiKey(w2Ctx, target.id)).toBe(false);
    expect(await revokeApiKey(ownerCtx, target.id)).toBe(true);
    expect(await revokeApiKey(ownerCtx, target.id)).toBe(false); // já revogada
    expect(await revokeApiKey(ownerCtx, ownerTemp.id)).toBe(true);
  });
});

describe('autenticação Bearer', () => {
  it('sem header, chave malformada, chave inexistente ⇒ 401 genérico idêntico', async () => {
    const responses = await Promise.all([
      health.GET(req('/health'), noParams),
      health.GET(req('/health', { key: 'nao-e-chave' }), noParams),
      health.GET(req('/health', { key: `fin_live_${'a'.repeat(43)}` }), noParams),
    ]);
    const bodies = await Promise.all(responses.map((r) => r.json()));
    responses.forEach((r) => expect(r.status).toBe(401));
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
  });

  it('cookie de sessão sem Bearer ⇒ 401', async () => {
    const res = await health.GET(req('/health', { headers: { cookie: 'authjs.session-token=abc' } }), noParams);
    expect(res.status).toBe(401);
  });

  it('chave válida ⇒ 200, sem CORS e com X-Request-Id; atualiza last_used_at', async () => {
    const res = await health.GET(req('/health', { key: ownerKey }), noParams);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('x-request-id')).toMatch(/[0-9a-f-]{36}/);
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, hashApiKey(ownerKey)));
    expect(row!.lastUsedAt).not.toBeNull();
  });

  it('chave revogada ⇒ 401; membro removido da carteira ⇒ 401', async () => {
    const memberCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: w1.memberId, role: 'member' });
    const { apiKey, plaintext } = await createApiKey(memberCtx, { name: 'r', scopes: ['reports:read'] });
    expect((await health.GET(req('/health', { key: plaintext }), noParams)).status).toBe(200);
    await revokeApiKey(memberCtx, apiKey.id);
    expect((await health.GET(req('/health', { key: plaintext }), noParams)).status).toBe(401);

    const [ex] = await db.insert(users).values({ email: 'ex@w1.test', walletId: w1.walletId }).returning();
    const exCtx = createTestWalletContext({ db, walletId: w1.walletId, userId: ex!.id, role: 'member' });
    const exKey = (await createApiKey(exCtx, { name: 'ex', scopes: ['reports:read'] })).plaintext;
    await db.update(users).set({ walletId: null }).where(eq(users.id, ex!.id));
    expect((await health.GET(req('/health', { key: exKey }), noParams)).status).toBe(401);
  });

  it('escopo insuficiente ⇒ 403', async () => {
    const res = await lancamentos.POST(
      req('/lancamentos', { method: 'POST', key: memberReadOnlyKey, body: {}, headers: { 'idempotency-key': 'x' } }),
      noParams,
    );
    expect(res.status).toBe(403);
  });

  it('Bearer inválido repetido por IP ⇒ 429 com Retry-After', async () => {
    const headers = { 'x-forwarded-for': '203.0.113.9' };
    for (let i = 0; i < 10; i++) {
      expect((await health.GET(req('/health', { headers }), noParams)).status).toBe(401);
    }
    const res = await health.GET(req('/health', { headers }), noParams);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('61ª requisição/min da mesma chave ⇒ 429', async () => {
    setApiRuntimeForTests({
      db,
      invalidBearerLimiter: invalidLimiter,
      keyMinuteLimiter: new InMemoryRateLimiter({ limit: 2, window: '1 m' }),
      keyDayLimiter: new InMemoryRateLimiter({ limit: 2000, window: '1 d' }),
    });
    expect((await health.GET(req('/health', { key: ownerKey }), noParams)).status).toBe(200);
    expect((await health.GET(req('/health', { key: ownerKey }), noParams)).status).toBe(200);
    expect((await health.GET(req('/health', { key: ownerKey }), noParams)).status).toBe(429);
  });
});

describe('POST /api/v1/lancamentos', () => {
  const post = (body: unknown, headers: Record<string, string> = {}, key = ownerKey) =>
    lancamentos.POST(req('/lancamentos', { method: 'POST', key, body, headers }), noParams);

  it('cria com categoria por nome (case/acento-insensitive) e conta padrão inferida ⇒ 201', async () => {
    await db.insert(budgets).values({ walletId: w1.walletId, categoryId: w1.mercadoId, limitCents: 10000 });
    const res = await post(
      { type: 'expense', amount: '45,00', description: 'mercado', category: '  MÉRCADO ', occurred_on: todayIso() },
      { 'idempotency-key': 'wamid.1' },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.transaction).toMatchObject({
      amount_cents: 4500,
      amount: '45.00',
      source: 'whatsapp',
      account_inferred: true,
      category: { id: w1.mercadoId, name: 'Mercado' },
      account: { id: w1.defaultAccountId },
      author_user_id: w1.ownerId,
    });
    expect(body.category_status).toBe('matched');
    expect(body.idempotent_replay).toBe(false);
    expect(body.budget).toMatchObject({ spent_cents: 4500, limit_cents: 10000, status: 'ok' });
  });

  it('mesma Idempotency-Key ⇒ 200 com o mesmo lançamento, sem duplicar (header ou corpo)', async () => {
    const first = await post({ type: 'expense', amount_cents: 1200, description: 'café' }, { 'idempotency-key': 'wamid.2' });
    const again = await post({ type: 'expense', amount_cents: 1200, description: 'café', idempotency_key: 'wamid.2' });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    const [a, b] = [await first.json(), await again.json()];
    expect(b.transaction.id).toBe(a.transaction.id);
    expect(b.idempotent_replay).toBe(true);
    const rows = await db.select().from(transactions).where(eq(transactions.externalId, 'wamid.2'));
    expect(rows).toHaveLength(1);
  });

  it('sem Idempotency-Key ⇒ 400; header e corpo divergentes ⇒ 400', async () => {
    const missing = await post({ type: 'expense', amount: '1', description: 'x' });
    expect(missing.status).toBe(400);
    expect((await missing.json()).error.code).toBe('idempotency_key_required');
    const conflict = await post({ type: 'expense', amount: '1', description: 'x', idempotency_key: 'b' }, { 'idempotency-key': 'a' });
    expect((await conflict.json()).error.code).toBe('idempotency_key_conflict');
  });

  it('validação: valor ausente/duplo, negativo, acima do limite, data fora da faixa, campo extra ⇒ 400', async () => {
    const h = { 'idempotency-key': 'val' };
    expect((await post({ type: 'expense', description: 'x' }, h)).status).toBe(400);
    expect((await post({ type: 'expense', amount: '1', amount_cents: 100, description: 'x' }, h)).status).toBe(400);
    expect((await post({ type: 'expense', amount: '-5', description: 'x' }, h)).status).toBe(400);
    expect((await post({ type: 'expense', amount_cents: 1_000_000_001, description: 'x' }, h)).status).toBe(400);
    expect((await post({ type: 'expense', amount: '1', description: 'x', occurred_on: '2001-01-01' }, h)).status).toBe(400);
    expect((await post({ type: 'expense', amount: '1', description: 'x', wallet_id: w2.walletId }, h)).status).toBe(400);
    expect((await post({ type: 'transfer', amount: '1', description: 'x' }, h)).status).toBe(400);
  });

  it('corpo > 8 KB ⇒ 413; JSON inválido ⇒ 400', async () => {
    const big = await post({ type: 'expense', amount: '1', description: 'x', notes: 'a'.repeat(9000) }, { 'idempotency-key': 'big' });
    expect(big.status).toBe(413);
    const bad = await lancamentos.POST(
      new NextRequest(`${BASE}/lancamentos`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ownerKey}`, 'idempotency-key': 'bad' },
        body: '{nope',
      }),
      noParams,
    );
    expect(bad.status).toBe(400);
  });

  it('categoria desconhecida ⇒ needs_review (category=null) + sugestões', async () => {
    const res = await post({ type: 'expense', amount: '30', description: 'uber', category: 'Transportes' }, { 'idempotency-key': 'wamid.3' });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.category_status).toBe('needs_review');
    expect(body.transaction.category).toBeNull();
    expect(body.category_suggestions[0]).toMatchObject({ name: 'Transporte' });
    expect(body.category_suggestions.length).toBeLessThanOrEqual(3);
  });

  it('receita sem category/category_id ⇒ 400 invalid_request', async () => {
    const res = await post({ type: 'income', amount: '100', description: 'sem origem' }, { 'idempotency-key': 'income-no-cat' });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('invalid_request');
  });

  it('conta por nome ⇒ account_inferred=false; conta/categoria/autor de outra carteira ⇒ 422', async () => {
    const ok = await post({ type: 'expense', amount: '10', description: 'x', account: 'nubank' }, { 'idempotency-key': 'acc-1' });
    expect((await ok.json()).transaction).toMatchObject({ account: { id: w1.nubankId }, account_inferred: false });

    const crossAccount = await post({ type: 'expense', amount: '10', description: 'x', account_id: w2.accountId }, { 'idempotency-key': 'acc-2' });
    expect(crossAccount.status).toBe(422);
    expect((await crossAccount.json()).available_accounts).toEqual(['Carteira', 'Nubank']);

    const [w2Cat] = await db.select().from(categories).where(eq(categories.walletId, w2.walletId)).limit(1);
    const crossCategory = await post({ type: 'expense', amount: '10', description: 'x', category_id: w2Cat!.id }, { 'idempotency-key': 'acc-3' });
    expect(crossCategory.status).toBe(422);

    const crossAuthor = await post({ type: 'expense', amount: '10', description: 'x', author_user_id: w2.ownerId }, { 'idempotency-key': 'acc-4' });
    expect(crossAuthor.status).toBe(422);
  });

  it('author_user_id de outro membro da mesma carteira é respeitado', async () => {
    const res = await post({ type: 'income', amount: '100', description: 'freela', category: 'freelance', author_user_id: w1.memberId }, { 'idempotency-key': 'auth-1' });
    expect(res.status).toBe(201);
    expect((await res.json()).transaction).toMatchObject({ author_user_id: w1.memberId, category: { name: 'Freelance' } });
  });

  it('possible_duplicate_of (§5.4): extrato já importado ⇒ cria mesmo assim e aponta o candidato', async () => {
    const [imported] = await db
      .insert(transactions)
      .values({
        walletId: w1.walletId,
        accountId: w1.nubankId,
        createdByUserId: w1.ownerId,
        type: 'expense',
        amountCents: 31_337,
        occurredOn: '2026-01-10',
        description: 'COMPRA RESTAURANTE',
        source: 'import_ofx',
      })
      .returning();

    const res = await post(
      { type: 'expense', amount_cents: 31_337, description: 'jantar', account: 'Nubank', occurred_on: '2026-01-11' },
      { 'idempotency-key': 'dup-1' },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.transaction.id).not.toBe(imported!.id);
    expect(body.possible_duplicate_of).toEqual({
      id: imported!.id,
      occurred_on: '2026-01-10',
      amount_cents: 31_337,
      amount: '313.37',
      source: 'import_ofx',
    });

    // Repetição idempotente não recalcula o aviso.
    const again = await post(
      { type: 'expense', amount_cents: 31_337, description: 'jantar', account: 'Nubank', occurred_on: '2026-01-11' },
      { 'idempotency-key': 'dup-1' },
    );
    expect(again.status).toBe(200);
    expect((await again.json()).possible_duplicate_of).toBeNull();

    // Sem candidato ⇒ null.
    const fresh = await post({ type: 'expense', amount_cents: 31_338, description: 'outro' }, { 'idempotency-key': 'dup-2' });
    expect((await fresh.json()).possible_duplicate_of).toBeNull();
  });

  it('mesma Idempotency-Key em outra carteira cria lançamento separado (isolamento)', async () => {
    const res = await post({ type: 'expense', amount: '5', description: 'x' }, { 'idempotency-key': 'wamid.1' }, w2Key);
    expect(res.status).toBe(201);
    expect((await res.json()).transaction.account.id).toBe(w2.accountId);
  });
});

describe('GET /api/v1/lancamentos', () => {
  it('lista só da carteira da chave, filtra por categoria por nome e respeita limit', async () => {
    const all = await (await lancamentos.GET(req('/lancamentos?limit=100', { key: memberReadOnlyKey }), noParams)).json();
    expect(all.count).toBeGreaterThan(0);
    const w1Ids = new Set((await db.select({ id: transactions.id }).from(transactions).where(eq(transactions.walletId, w1.walletId))).map((r) => r.id));
    expect(all.data.every((t: { id: string }) => w1Ids.has(t.id))).toBe(true);

    const mercado = await (await lancamentos.GET(req('/lancamentos?category=mercado', { key: ownerKey }), noParams)).json();
    expect(mercado.data.every((t: { category: { name: string } }) => t.category.name === 'Mercado')).toBe(true);

    const limited = await (await lancamentos.GET(req('/lancamentos?limit=1', { key: ownerKey }), noParams)).json();
    expect(limited.count).toBe(1);

    expect((await lancamentos.GET(req('/lancamentos?limit=999', { key: ownerKey }), noParams)).status).toBe(400);
  });
});

describe('contas a pagar: resumo, pendências e PATCH', () => {
  let billId = '';
  let overdueBillId = '';

  beforeAll(async () => {
    const today = todayIso();
    const [b] = await db
      .insert(bills)
      .values({ walletId: w1.walletId, createdByUserId: w1.ownerId, description: 'Luz', amountCents: 15000, dueDate: today, categoryId: w1.mercadoId })
      .returning();
    billId = b!.id;
    const [o] = await db
      .insert(bills)
      .values({ walletId: w1.walletId, createdByUserId: w1.ownerId, description: 'Água', amountCents: 8000, dueDate: '2026-01-05' })
      .returning();
    overdueBillId = o!.id;
    await db.insert(bills).values({ walletId: w2.walletId, createdByUserId: w2.ownerId, description: 'W2', amountCents: 999, dueDate: today });
  });

  it('GET /resumo traz totais e pending_bills_cents do período (só da carteira)', async () => {
    const res = await resumo.GET(req('/resumo', { key: ownerKey }), noParams);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.pending_bills_cents).toBe(15000);
    expect(body.overdue_bills_cents).toBe(8000);
    expect(body.expense_cents).toBeGreaterThanOrEqual(4500);
    expect(Array.isArray(body.by_category)).toBe(true);
    expect(body.budgets.items[0]).toMatchObject({ category: { name: 'Mercado' } });

    const byMonth = await (await resumo.GET(req('/resumo?group_by=month', { key: ownerKey }), noParams)).json();
    expect(byMonth.by_month[0].month).toMatch(/^\d{4}-\d{2}$/);
    expect((await resumo.GET(req('/resumo', { key: memberReadOnlyKey }), noParams)).status).toBe(403);
  });

  it('GET /pendencias filtra pendentes/vencidas e calcula is_overdue', async () => {
    const pending = await (await pendencias.GET(req('/pendencias', { key: ownerKey }), noParams)).json();
    expect(pending.data.map((b: { id: string }) => b.id).sort()).toEqual([billId, overdueBillId].sort());
    const overdue = await (await pendencias.GET(req('/pendencias?status=overdue', { key: ownerKey }), noParams)).json();
    expect(overdue.data).toHaveLength(1);
    expect(overdue.data[0]).toMatchObject({ id: overdueBillId, is_overdue: true });
    const soon = await (await pendencias.GET(req('/pendencias?due_within_days=0', { key: ownerKey }), noParams)).json();
    expect(soon.count).toBe(2);
  });

  it('POST /bills cria pendente; GET /bills lista e filtra por due_within_days; escopo bills:write exigido', async () => {
    const today = todayIso();
    const farDueDate = addToIsoDate(today, { days: 300 });
    const createRes = await billsRoute.POST(
      req('/bills', {
        method: 'POST',
        key: ownerKey,
        body: { description: 'Internet', amount: '99.90', due_date: farDueDate, category: 'Mercado' },
      }),
      noParams,
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    expect(created.bill).toMatchObject({ status: 'pending', amount_cents: 9990, due_date: farDueDate });
    expect(created.category_status).toBe('matched');

    // Editar o valor de uma conta avulsa (sem dívida) via PATCH — edita só a bill.
    const editedAvulsa = await (
      await billRoute.PATCH(
        req(`/bills/${created.bill.id}`, { method: 'PATCH', key: ownerKey, body: { status: 'pending', amount_cents: 12000 } }),
        { params: Promise.resolve({ id: created.bill.id }) },
      )
    ).json();
    expect(editedAvulsa.bill.amount_cents).toBe(12000);

    const listed = await (await billsRoute.GET(req('/bills?status=pending', { key: ownerKey }), noParams)).json();
    expect(listed.data.some((b: { id: string }) => b.id === created.bill.id)).toBe(true);

    const soon = await (await billsRoute.GET(req('/bills?due_within_days=1', { key: ownerKey }), noParams)).json();
    expect(soon.data.some((b: { id: string }) => b.id === created.bill.id)).toBe(false);

    const withinRange = await (
      await billsRoute.GET(req('/bills?due_within_days=366', { key: ownerKey }), noParams)
    ).json();
    expect(withinRange.data.some((b: { id: string }) => b.id === created.bill.id)).toBe(true);

    const noScope = await billsRoute.POST(
      req('/bills', { method: 'POST', key: memberReadOnlyKey, body: { description: 'x', amount: '1.00', due_date: farDueDate } }),
      noParams,
    );
    expect(noScope.status).toBe(403);

    const invalid = await billsRoute.POST(
      req('/bills', { method: 'POST', key: ownerKey, body: { description: 'x', due_date: farDueDate } }),
      noParams,
    );
    expect(invalid.status).toBe(400);
  });

  it('POST /bills com recurrence.occurrences cria toda a série de uma vez, ligada por recurrence_id', async () => {
    const today = todayIso();
    const dueDate = addToIsoDate(today, { days: 310 });
    const res = await billsRoute.POST(
      req('/bills', {
        method: 'POST',
        key: ownerKey,
        body: {
          description: 'Prestação',
          amount: '1242.07',
          due_date: dueDate,
          recurrence: { frequency: 'monthly', occurrences: 3 },
        },
      }),
      noParams,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.occurrences_created).toBe(3);
    expect(body.recurrence_id).toBeTruthy();
    expect(body.bill).toMatchObject({ due_date: dueDate, recurrence_id: body.recurrence_id });

    const series = await db.select().from(bills).where(eq(bills.recurrenceId, body.recurrence_id));
    expect(series).toHaveLength(3);
    expect(series.map((b) => b.dueDate).sort()).toEqual(
      [dueDate, addToIsoDate(dueDate, { months: 1 }), addToIsoDate(dueDate, { months: 2 })].sort(),
    );
  });

  it('POST /bills com recurrence sem occurrences cria só a 1ª; pagar gera a próxima automaticamente', async () => {
    const today = todayIso();
    const dueDate = addToIsoDate(today, { days: 320 });
    const res = await billsRoute.POST(
      req('/bills', {
        method: 'POST',
        key: ownerKey,
        body: {
          description: 'Aluguel',
          amount: '2000.00',
          due_date: dueDate,
          recurrence: { frequency: 'monthly' },
        },
      }),
      noParams,
    );
    const body = await res.json();
    expect(body.occurrences_created).toBe(1);
    const recurrenceId = body.recurrence_id as string;

    const pay = await billRoute.PATCH(
      req(`/bills/${body.bill.id}`, { method: 'PATCH', key: ownerKey, body: { status: 'paid' } }),
      { params: Promise.resolve({ id: body.bill.id as string }) },
    );
    expect(pay.status).toBe(200);

    const series = await db.select().from(bills).where(eq(bills.recurrenceId, recurrenceId));
    expect(series).toHaveLength(2);
    expect(series.find((b) => b.id !== body.bill.id)).toMatchObject({
      status: 'pending',
      dueDate: addToIsoDate(dueDate, { months: 1 }),
    });
  });

  it('PATCH paid cria 1 lançamento ligado; repetir é idempotente; outra carteira ⇒ 404', async () => {
    const patch = (id: string, body: unknown, key = ownerKey) =>
      billRoute.PATCH(req(`/bills/${id}`, { method: 'PATCH', key, body }), { params: Promise.resolve({ id }) });

    expect((await patch(billId, { status: 'paid' }, w2Key)).status).toBe(404);
    const first = await patch(billId, { status: 'paid', account_id: w1.nubankId });
    expect(first.status).toBe(200);
    const a = await first.json();
    expect(a.changed).toBe(true);
    expect(a.bill).toMatchObject({ status: 'paid', account_id: w1.nubankId });
    const again = await (await patch(billId, { status: 'paid' })).json();
    expect(again.changed).toBe(false);
    expect(again.bill.paid_transaction_id).toBe(a.bill.paid_transaction_id);
    const created = await db.select().from(transactions).where(eq(transactions.externalId, `bill-paid:${billId}`));
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ amountCents: 15000, accountId: w1.nubankId, type: 'expense' });

    expect((await patch(billId, { status: 'canceled' })).status).toBe(409);
    expect((await (await patch(overdueBillId, { status: 'canceled' })).json()).bill.status).toBe('canceled');
    expect((await patch(overdueBillId, { status: 'paid' })).status).toBe(409);
    expect((await patch('not-a-uuid', { status: 'paid' })).status).toBe(404);
  });
});

describe('PATCH/DELETE /api/v1/lancamentos/{id}', () => {
  it('edita e exclui (soft) um lançamento; outra carteira ⇒ 404', async () => {
    const created = await (
      await lancamentos.POST(
        req('/lancamentos', {
          method: 'POST',
          key: ownerKey,
          body: { type: 'expense', amount: '50.00', description: 'Mercado', idempotency_key: 'tx-edit-1' },
        }),
        noParams,
      )
    ).json();
    const id = created.transaction.id as string;

    const patch = (body: unknown, key = ownerKey) =>
      lancamentoRoute.PATCH(req(`/lancamentos/${id}`, { method: 'PATCH', key, body }), { params: Promise.resolve({ id }) });

    expect((await patch({ description: 'x' }, w2Key)).status).toBe(404);

    const edited = await patch({ amount: '60.00', description: 'Mercado (editado)' });
    expect(edited.status).toBe(200);
    const editedBody = await edited.json();
    expect(editedBody.transaction).toMatchObject({ amount_cents: 6000, description: 'Mercado (editado)' });

    const del = await lancamentoRoute.DELETE(req(`/lancamentos/${id}`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(del.status).toBe(200);
    expect((await del.json()).deleted).toBe(true);

    const [row] = await db.select().from(transactions).where(eq(transactions.id, id));
    expect(row!.deletedAt).not.toBeNull();

    expect(
      (await lancamentoRoute.DELETE(req(`/lancamentos/${id}`, { method: 'DELETE', key: ownerKey }), { params: Promise.resolve({ id }) }))
        .status,
    ).toBe(404);
  });
});

describe('GET/POST /api/v1/contas e PATCH/DELETE /api/v1/contas/{id}', () => {
  it('cria, lista, edita e arquiva uma conta', async () => {
    const created = await (
      await contasRoute.POST(
        req('/contas', { method: 'POST', key: ownerKey, body: { name: 'Caju', type: 'credit_card', credit_limit: '2000.00', closing_day: 5, due_day: 15 } }),
        noParams,
      )
    ).json();
    expect(created.account).toMatchObject({ name: 'Caju', type: 'credit_card', credit_limit_cents: 200000, closing_day: 5, due_day: 15 });
    const id = created.account.id as string;

    const list = await (await contasRoute.GET(req('/contas', { key: ownerKey }), noParams)).json();
    expect(list.data.some((a: { id: string }) => a.id === id)).toBe(true);

    const patched = await (
      await contaRoute.PATCH(req(`/contas/${id}`, { method: 'PATCH', key: ownerKey, body: { name: 'Caju Platinum' } }), {
        params: Promise.resolve({ id }),
      })
    ).json();
    expect(patched.account.name).toBe('Caju Platinum');

    const archived = await contaRoute.DELETE(req(`/contas/${id}`, { method: 'DELETE', key: ownerKey }), { params: Promise.resolve({ id }) });
    expect(archived.status).toBe(200);
    expect((await contaRoute.DELETE(req(`/contas/${id}`, { method: 'DELETE', key: ownerKey }), { params: Promise.resolve({ id }) })).status).toBe(409);
    expect((await contaRoute.GET(req(`/contas/not-a-uuid`, { key: ownerKey }), { params: Promise.resolve({ id: 'not-a-uuid' }) })).status).toBe(404);
  });
});

describe('GET/POST /api/v1/categorias e PATCH/DELETE /api/v1/categorias/{id}', () => {
  it('cria, lista, edita e arquiva uma categoria', async () => {
    const created = await (
      await categoriasRoute.POST(req('/categorias', { method: 'POST', key: ownerKey, body: { name: 'Pets', kind: 'expense' } }), noParams)
    ).json();
    expect(created.category).toMatchObject({ name: 'Pets', kind: 'expense' });
    const id = created.category.id as string;

    const list = await (await categoriasRoute.GET(req('/categorias?kind=expense', { key: ownerKey }), noParams)).json();
    expect(list.data.some((c: { id: string }) => c.id === id)).toBe(true);

    const patched = await (
      await categoriaRoute.PATCH(req(`/categorias/${id}`, { method: 'PATCH', key: ownerKey, body: { name: 'Pets e Vet' } }), {
        params: Promise.resolve({ id }),
      })
    ).json();
    expect(patched.category.name).toBe('Pets e Vet');

    const archived = await categoriaRoute.DELETE(req(`/categorias/${id}`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(archived.status).toBe(200);

    // Categoria do sistema não pode ser arquivada.
    const [sistema] = await db
      .select()
      .from(categories)
      .where(and(eq(categories.walletId, w1.walletId), eq(categories.isSystem, true)));
    expect(
      (await categoriaRoute.DELETE(req(`/categorias/${sistema!.id}`, { method: 'DELETE', key: ownerKey }), { params: Promise.resolve({ id: sistema!.id }) }))
        .status,
    ).toBe(409);
  });
});

describe('GET/POST /api/v1/orcamentos e PATCH/DELETE /api/v1/orcamentos/{id}', () => {
  it('cria, lista, edita e remove um orçamento', async () => {
    const created = await (
      await orcamentosRoute.POST(
        req('/orcamentos', {
          method: 'POST',
          key: ownerKey,
          body: { category_id: w1.mercadoId, limit: '800.00', month: `${todayIso().slice(0, 7)}-01` },
        }),
        noParams,
      )
    ).json();
    expect(created.budget).toMatchObject({ amount_cents: 80000 });
    const id = created.budget.id as string;

    const list = await (await orcamentosRoute.GET(req('/orcamentos', { key: ownerKey }), noParams)).json();
    expect(list.data.some((b: { id: string }) => b.id === id)).toBe(true);

    const patched = await (
      await orcamentoRoute.PATCH(req(`/orcamentos/${id}`, { method: 'PATCH', key: ownerKey, body: { limit: '900.00' } }), {
        params: Promise.resolve({ id }),
      })
    ).json();
    expect(patched.budget.amount_cents).toBe(90000);

    const deleted = await orcamentoRoute.DELETE(req(`/orcamentos/${id}`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(deleted.status).toBe(200);
    expect((await orcamentoRoute.DELETE(req(`/orcamentos/${id}`, { method: 'DELETE', key: ownerKey }), { params: Promise.resolve({ id }) })).status).toBe(
      404,
    );
  });
});

describe('GET/POST /api/v1/recorrentes e PATCH /api/v1/recorrentes/{id}', () => {
  it('cria, lista, edita e desativa/reativa uma regra recorrente', async () => {
    const created = await (
      await recorrentesRoute.POST(
        req('/recorrentes', {
          method: 'POST',
          key: ownerKey,
          body: {
            account_id: w1.defaultAccountId,
            category_id: w1.mercadoId,
            type: 'expense',
            amount: '120.00',
            description: 'Assinatura',
            frequency: 'monthly',
            day_of_month: 10,
            start_date: todayIso(),
          },
        }),
        noParams,
      )
    ).json();
    expect(created.recurring_rule).toMatchObject({ description: 'Assinatura', amount_cents: 12000, active: true });
    const id = created.recurring_rule.id as string;

    const list = await (await recorrentesRoute.GET(req('/recorrentes', { key: ownerKey }), noParams)).json();
    expect(list.data.some((r: { id: string }) => r.id === id)).toBe(true);

    const patched = await (
      await recorrenteRoute.PATCH(req(`/recorrentes/${id}`, { method: 'PATCH', key: ownerKey, body: { amount: '150.00' } }), {
        params: Promise.resolve({ id }),
      })
    ).json();
    expect(patched.recurring_rule.amount_cents).toBe(15000);

    const deactivated = await (
      await recorrenteRoute.PATCH(req(`/recorrentes/${id}`, { method: 'PATCH', key: ownerKey, body: { active: false } }), {
        params: Promise.resolve({ id }),
      })
    ).json();
    expect(deactivated.recurring_rule.active).toBe(false);

    const reactivated = await (
      await recorrenteRoute.PATCH(req(`/recorrentes/${id}`, { method: 'PATCH', key: ownerKey, body: { active: true } }), {
        params: Promise.resolve({ id }),
      })
    ).json();
    expect(reactivated.recurring_rule.active).toBe(true);
  });
});

describe('GET/POST /api/v1/metas e GET/PATCH/DELETE /api/v1/metas/{id}', () => {
  it('cria, lista, edita e arquiva uma meta; progresso segue os lançamentos da categoria dedicada', async () => {
    const created = await (
      await metasRoute.POST(
        req('/metas', {
          method: 'POST',
          key: ownerKey,
          body: { name: 'Viagem', kind: 'travel', target: '1000.00' },
        }),
        noParams,
      )
    ).json();
    expect(created.goal).toMatchObject({
      name: 'Viagem',
      kind: 'travel',
      target: { amount_cents: 100000 },
      current: { amount_cents: 0 },
      progress_pct: 0,
      monthly_contribution: null,
    });
    const id = created.goal.id as string;
    const categoryId = created.goal.category.id as string;

    // Aporte: lançamento normal na categoria dedicada da meta, feito em /lancamentos.
    await lancamentos.POST(
      req('/lancamentos', {
        method: 'POST',
        key: ownerKey,
        body: {
          type: 'expense',
          amount: '300.00',
          description: 'Aporte',
          occurred_on: todayIso(),
          category_id: categoryId,
          idempotency_key: 'goal-aporte-1',
        },
      }),
      noParams,
    );

    const got = await (await metaRoute.GET(req(`/metas/${id}`, { key: ownerKey }), { params: Promise.resolve({ id }) })).json();
    expect(got.goal).toMatchObject({ id, current: { amount_cents: 30000 }, progress_pct: 30 });

    const patched = await (
      await metaRoute.PATCH(req(`/metas/${id}`, { method: 'PATCH', key: ownerKey, body: { target: '2000.00' } }), {
        params: Promise.resolve({ id }),
      })
    ).json();
    expect(patched.goal.target.amount_cents).toBe(200000);

    const list = await (await metasRoute.GET(req('/metas', { key: ownerKey }), noParams)).json();
    expect(list.data.some((g: { id: string }) => g.id === id)).toBe(true);

    const archived = await metaRoute.DELETE(req(`/metas/${id}`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(archived.status).toBe(200);
    expect(
      (await metaRoute.DELETE(req(`/metas/${id}`, { method: 'DELETE', key: ownerKey }), { params: Promise.resolve({ id }) })).status,
    ).toBe(409);
    expect((await metaRoute.GET(req(`/metas/not-a-uuid`, { key: ownerKey }), { params: Promise.resolve({ id: 'not-a-uuid' }) })).status).toBe(
      404,
    );
  });

  it('meta com prazo gera conta a pagar mensal do aporte; pagá-la lança na categoria da meta', async () => {
    const created = await (
      await metasRoute.POST(
        req('/metas', {
          method: 'POST',
          key: ownerKey,
          body: { name: 'Reserva', kind: 'saving', target: '1200.00', target_date: addToIsoDate(todayIso(), { months: 6 }) },
        }),
        noParams,
      )
    ).json();
    expect(created.goal.monthly_contribution).toMatchObject({ amount_cents: 20000 });

    const pending = await (
      await billsRoute.GET(req('/bills?status=pending', { key: ownerKey }), noParams)
    ).json();
    const generatedBill = pending.data.find(
      (b: { category: { id: string } | null }) => b.category?.id === created.goal.category.id,
    );
    expect(generatedBill).toMatchObject({ amount_cents: 20000 });

    const paid = await (
      await billRoute.PATCH(req(`/bills/${generatedBill.id}`, { method: 'PATCH', key: ownerKey, body: { status: 'paid' } }), {
        params: Promise.resolve({ id: generatedBill.id }),
      })
    ).json();
    expect(paid.bill.status).toBe('paid');

    const refreshed = await (
      await metaRoute.GET(req(`/metas/${created.goal.id}`, { key: ownerKey }), { params: Promise.resolve({ id: created.goal.id }) })
    ).json();
    expect(refreshed.goal.current.amount_cents).toBe(20000);
  });
});

describe('GET/POST /api/v1/dividas e GET/PATCH/DELETE /api/v1/dividas/{id}', () => {
  it('cria por parcela fixa, projeta a quitação, gera a conta mensal e paga-la abate o saldo', async () => {
    const created = await (
      await dividasRoute.POST(
        req('/dividas', {
          method: 'POST',
          key: ownerKey,
          body: { name: 'Financiamento do carro', target: '1000.00', monthly_amount: '200.00', due_day: 10 },
        }),
        noParams,
      )
    ).json();
    expect(created.debt).toMatchObject({
      name: 'Financiamento do carro',
      status: 'active',
      target: { amount_cents: 100000 },
      paid: { amount_cents: 0 },
      remaining: { amount_cents: 100000 },
      monthly_amount: { amount_cents: 20000 },
      target_date: null,
    });
    expect(created.debt.next_installment).toMatchObject({ amount_cents: 20000 });
    const id = created.debt.id as string;
    const categoryId = created.debt.category.id as string;

    const pending = await (await billsRoute.GET(req('/bills?status=pending', { key: ownerKey }), noParams)).json();
    const generatedBill = pending.data.find((b: { category: { id: string } | null }) => b.category?.id === categoryId);
    expect(generatedBill).toMatchObject({ amount_cents: 20000 });

    const paid = await (
      await billRoute.PATCH(req(`/bills/${generatedBill.id}`, { method: 'PATCH', key: ownerKey, body: { status: 'paid' } }), {
        params: Promise.resolve({ id: generatedBill.id }),
      })
    ).json();
    expect(paid.bill.status).toBe('paid');

    const refreshed = await (
      await dividaRoute.GET(req(`/dividas/${id}`, { key: ownerKey }), { params: Promise.resolve({ id }) })
    ).json();
    expect(refreshed.debt).toMatchObject({ paid: { amount_cents: 20000 }, remaining: { amount_cents: 80000 }, percent_paid: 20 });
    // Próxima parcela já foi gerada automaticamente, com o mesmo valor do plano.
    expect(refreshed.debt.next_installment).toMatchObject({ amount_cents: 20000 });

    const patched = await (
      await dividaRoute.PATCH(req(`/dividas/${id}`, { method: 'PATCH', key: ownerKey, body: { monthly_amount: '400.00' } }), {
        params: Promise.resolve({ id }),
      })
    ).json();
    expect(patched.debt.monthly_amount.amount_cents).toBe(40000);
    // Parcela pendente recalculada com o plano novo, nunca maior que o saldo.
    expect(patched.debt.next_installment.amount_cents).toBe(40000);

    // Editar o valor da parcela pendente direto por `PATCH /bills/{id}` (feature
    // nova) recalcula a dívida inteira — mesmo efeito do PATCH em `/dividas/{id}`.
    const pendingAfterPatch = await (await billsRoute.GET(req('/bills?status=pending', { key: ownerKey }), noParams)).json();
    const installmentBill = pendingAfterPatch.data.find((b: { category: { id: string } | null }) => b.category?.id === categoryId);
    expect(installmentBill).toMatchObject({ amount_cents: 40000 });

    const editedViaBill = await (
      await billRoute.PATCH(
        req(`/bills/${installmentBill.id}`, { method: 'PATCH', key: ownerKey, body: { status: 'pending', amount_cents: 60000 } }),
        { params: Promise.resolve({ id: installmentBill.id }) },
      )
    ).json();
    expect(editedViaBill.bill.amount_cents).toBe(60000);

    const refreshedAfterBillEdit = await (
      await dividaRoute.GET(req(`/dividas/${id}`, { key: ownerKey }), { params: Promise.resolve({ id }) })
    ).json();
    expect(refreshedAfterBillEdit.debt.monthly_amount.amount_cents).toBe(60000);
    expect(refreshedAfterBillEdit.debt.next_installment.amount_cents).toBe(60000);

    const list = await (await dividasRoute.GET(req('/dividas', { key: ownerKey }), noParams)).json();
    expect(list.data.some((d: { id: string }) => d.id === id)).toBe(true);

    const archived = await dividaRoute.DELETE(req(`/dividas/${id}`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(archived.status).toBe(200);
    expect(
      (await dividaRoute.DELETE(req(`/dividas/${id}`, { method: 'DELETE', key: ownerKey }), { params: Promise.resolve({ id }) }))
        .status,
    ).toBe(409);
    expect(
      (await dividaRoute.GET(req(`/dividas/not-a-uuid`, { key: ownerKey }), { params: Promise.resolve({ id: 'not-a-uuid' }) })).status,
    ).toBe(404);
  });

  it('cria por prazo (calcula a parcela) e aceita meses com parcela reforçada', async () => {
    const created = await (
      await dividasRoute.POST(
        req('/dividas', {
          method: 'POST',
          key: ownerKey,
          body: {
            name: '13º do empréstimo',
            target: '1200.00',
            target_date: addToIsoDate(todayIso(), { months: 6 }),
            due_day: 5,
            boost_months: [12],
            boost_amount: '400.00',
          },
        }),
        noParams,
      )
    ).json();
    expect(created.debt.target_date).not.toBeNull();
    expect(created.debt.monthly_amount).toMatchObject({ amount_cents: 20000 });
    expect(created.debt.boost_months).toEqual([12]);
    expect(created.debt.boost_amount).toMatchObject({ amount_cents: 40000 });
  });

  it('rejeita plano ausente/duplicado e chave sem escopo', async () => {
    const noPlan = await dividasRoute.POST(
      req('/dividas', { method: 'POST', key: ownerKey, body: { name: 'X', target: '100.00', due_day: 1 } }),
      noParams,
    );
    expect(noPlan.status).toBe(400);

    const bothPlans = await dividasRoute.POST(
      req('/dividas', {
        method: 'POST',
        key: ownerKey,
        body: { name: 'X', target: '100.00', due_day: 1, target_date: todayIso(), monthly_amount: '10.00' },
      }),
      noParams,
    );
    expect(bothPlans.status).toBe(400);

    const forbidden = await dividasRoute.POST(
      req('/dividas', {
        method: 'POST',
        key: memberReadOnlyKey,
        body: { name: 'X', target: '100.00', monthly_amount: '10.00', due_day: 1 },
      }),
      noParams,
    );
    expect(forbidden.status).toBe(403);
  });

  it('POST pagamentos paga a parcela pendente (com valor diferente) e GET cronograma projeta a quitação', async () => {
    const created = await (
      await dividasRoute.POST(
        req('/dividas', {
          method: 'POST',
          key: ownerKey,
          body: { name: 'Empréstimo pessoal', target: '900.00', monthly_amount: '300.00', due_day: 15 },
        }),
        noParams,
      )
    ).json();
    const id = created.debt.id as string;

    // Cronograma inicial: 3 parcelas de 300 até quitar.
    const schedule = await (
      await dividaCronogramaRoute.GET(req(`/dividas/${id}/cronograma`, { key: ownerKey }), { params: Promise.resolve({ id }) })
    ).json();
    expect(schedule.installments).toHaveLength(3);
    expect(schedule.installments[0]).toMatchObject({ amount_cents: 30000 });

    // Paga mais que o planejado: a parcela pendente é ajustada antes de pagar,
    // o que recalcula a próxima (prazo encurta sozinho).
    const paid = await (
      await dividaPagamentosRoute.POST(
        req(`/dividas/${id}/pagamentos`, { method: 'POST', key: ownerKey, body: { amount: '500.00' } }),
        { params: Promise.resolve({ id }) },
      )
    ).json();
    expect(paid.payment).toMatchObject({ amount_cents: 50000 });
    expect(paid.debt.remaining).toMatchObject({ amount_cents: 40000 });
    expect(paid.debt.next_installment).toMatchObject({ amount_cents: 30000 });

    const scheduleAfter = await (
      await dividaCronogramaRoute.GET(req(`/dividas/${id}/cronograma`, { key: ownerKey }), { params: Promise.resolve({ id }) })
    ).json();
    expect(scheduleAfter.installments).toHaveLength(2);

    // Quita o restante: dívida vira paid_off e some da lista de pendências.
    await dividaPagamentosRoute.POST(req(`/dividas/${id}/pagamentos`, { method: 'POST', key: ownerKey, body: { amount: '400.00' } }), {
      params: Promise.resolve({ id }),
    });
    const final = await (
      await dividaRoute.GET(req(`/dividas/${id}`, { key: ownerKey }), { params: Promise.resolve({ id }) })
    ).json();
    expect(final.debt).toMatchObject({ status: 'paid_off', remaining: { amount_cents: 0 }, next_installment: null });

    const alreadyPaidOff = await dividaPagamentosRoute.POST(
      req(`/dividas/${id}/pagamentos`, { method: 'POST', key: ownerKey, body: { amount: '10.00' } }),
      { params: Promise.resolve({ id }) },
    );
    expect(alreadyPaidOff.status).toBe(409);
  });
});

describe('DELETE ?force=true — exclusão definitiva', () => {
  it('dívida sem pagamento: force=true apaga de verdade; GET depois dá 404 e some das pendências', async () => {
    const created = await (
      await dividasRoute.POST(
        req('/dividas', { method: 'POST', key: ownerKey, body: { name: 'Teste force', target: '100.00', monthly_amount: '50.00', due_day: 1 } }),
        noParams,
      )
    ).json();
    const id = created.debt.id as string;

    const deleted = await dividaRoute.DELETE(req(`/dividas/${id}?force=true`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ deleted: true });

    expect((await dividaRoute.GET(req(`/dividas/${id}`, { key: ownerKey }), { params: Promise.resolve({ id }) })).status).toBe(404);
    const list = await (await dividasRoute.GET(req('/dividas', { key: ownerKey }), noParams)).json();
    expect(list.data.some((d: { id: string }) => d.id === id)).toBe(false);
    const pending = await (await billsRoute.GET(req('/bills?status=pending', { key: ownerKey }), noParams)).json();
    expect(pending.data.some((b: { id: string; description: string }) => b.description.includes('Teste force'))).toBe(false);
  });

  it('dívida com pagamento: force=true recusa com 409 has_linked_records e não apaga nada', async () => {
    const created = await (
      await dividasRoute.POST(
        req('/dividas', { method: 'POST', key: ownerKey, body: { name: 'Teste force paga', target: '100.00', monthly_amount: '50.00', due_day: 1 } }),
        noParams,
      )
    ).json();
    const id = created.debt.id as string;
    await dividaPagamentosRoute.POST(req(`/dividas/${id}/pagamentos`, { method: 'POST', key: ownerKey, body: { amount: '50.00' } }), {
      params: Promise.resolve({ id }),
    });

    const refused = await dividaRoute.DELETE(req(`/dividas/${id}?force=true`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe('has_linked_records');

    expect((await dividaRoute.GET(req(`/dividas/${id}`, { key: ownerKey }), { params: Promise.resolve({ id }) })).status).toBe(200);
  });

  it('meta sem aporte: force=true apaga de verdade; com aporte recusa com 409', async () => {
    const created = await (
      await metasRoute.POST(req('/metas', { method: 'POST', key: ownerKey, body: { name: 'Meta force', kind: 'other', target: '500.00' } }), noParams)
    ).json();
    const id = created.goal.id as string;

    const deleted = await metaRoute.DELETE(req(`/metas/${id}?force=true`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(await deleted.json()).toEqual({ deleted: true });
    expect((await metaRoute.GET(req(`/metas/${id}`, { key: ownerKey }), { params: Promise.resolve({ id }) })).status).toBe(404);

    const created2 = await (
      await metasRoute.POST(req('/metas', { method: 'POST', key: ownerKey, body: { name: 'Meta force 2', kind: 'other', target: '500.00' } }), noParams)
    ).json();
    const id2 = created2.goal.id as string;
    await lancamentos.POST(
      req('/lancamentos', {
        method: 'POST',
        key: ownerKey,
        body: {
          type: 'expense',
          amount: '50.00',
          description: 'Aporte',
          occurred_on: todayIso(),
          category_id: created2.goal.category.id,
          idempotency_key: 'force-delete-goal-aporte',
        },
      }),
      noParams,
    );
    const refused = await metaRoute.DELETE(req(`/metas/${id2}?force=true`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id: id2 }),
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe('has_linked_records');
  });

  it('conta a pagar pendente: force=true apaga; paga: force=true recusa com 409', async () => {
    const created = await (
      await billsRoute.POST(
        req('/bills', {
          method: 'POST',
          key: ownerKey,
          body: { description: 'Conta force', amount: '20.00', due_date: addToIsoDate(todayIso(), { months: 1 }) },
        }),
        noParams,
      )
    ).json();
    const id = created.bill.id as string;

    const deleted = await billRoute.DELETE(req(`/bills/${id}?force=true`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(await deleted.json()).toEqual({ deleted: true });
    expect(
      (await billRoute.PATCH(req(`/bills/${id}`, { method: 'PATCH', key: ownerKey, body: { status: 'canceled' } }), {
        params: Promise.resolve({ id }),
      })).status,
    ).toBe(404);

    const created2 = await (
      await billsRoute.POST(
        req('/bills', {
          method: 'POST',
          key: ownerKey,
          body: { description: 'Conta force paga', amount: '20.00', due_date: todayIso() },
        }),
        noParams,
      )
    ).json();
    const id2 = created2.bill.id as string;
    await billRoute.PATCH(req(`/bills/${id2}`, { method: 'PATCH', key: ownerKey, body: { status: 'paid' } }), {
      params: Promise.resolve({ id: id2 }),
    });
    const refused = await billRoute.DELETE(req(`/bills/${id2}?force=true`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id: id2 }),
    });
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.code).toBe('has_linked_records');
  });
});

describe('Correções do módulo de dívidas (categoria, force delete de meta arquivada, projeção, account_id)', () => {
  it('criar, excluir com force e recriar a mesma dívida 3x: categoria sempre com o mesmo nome, sem sufixo', async () => {
    for (let i = 0; i < 3; i += 1) {
      const created = await (
        await dividasRoute.POST(
          req('/dividas', { method: 'POST', key: ownerKey, body: { name: 'Financiamento carro', target: '32500.00', monthly_amount: '800.00', due_day: 30 } }),
          noParams,
        )
      ).json();
      expect(created.debt.category.name).toBe('Financiamento carro');
      const del = await dividaRoute.DELETE(req(`/dividas/${created.debt.id}?force=true`, { method: 'DELETE', key: ownerKey }), {
        params: Promise.resolve({ id: created.debt.id }),
      });
      expect(await del.json()).toEqual({ deleted: true });
    }
  });

  it('force delete em meta arquivada sem vínculos: 200; com vínculos: 409 (nunca 500)', async () => {
    const created = await (
      await metasRoute.POST(req('/metas', { method: 'POST', key: ownerKey, body: { name: 'Meta arquivada force', kind: 'other', target: '1000.00', target_date: addToIsoDate(todayIso(), { months: 3 }) } }), noParams)
    ).json();
    const id = created.goal.id as string;

    await metaRoute.DELETE(req(`/metas/${id}`, { method: 'DELETE', key: ownerKey }), { params: Promise.resolve({ id }) });

    const forced = await metaRoute.DELETE(req(`/metas/${id}?force=true`, { method: 'DELETE', key: ownerKey }), {
      params: Promise.resolve({ id }),
    });
    expect(forced.status).toBe(200);
    expect(await forced.json()).toEqual({ deleted: true });
    expect((await metaRoute.GET(req(`/metas/${id}`, { key: ownerKey }), { params: Promise.resolve({ id }) })).status).toBe(404);
  });

  it('pendências incluem as parcelas futuras projetadas da dívida (projected: true), recalculando após pagamento maior', async () => {
    const created = await (
      await dividasRoute.POST(
        req('/dividas', { method: 'POST', key: ownerKey, body: { name: 'Projeção teste', target: '900.00', monthly_amount: '300.00', due_day: 20 } }),
        noParams,
      )
    ).json();
    const id = created.debt.id as string;

    const before = await (await pendencias.GET(req('/pendencias?status=pending&limit=100', { key: ownerKey }), noParams)).json();
    const projectedBefore = before.data.filter((b: { debt_id?: string }) => b.debt_id === id);
    expect(projectedBefore).toHaveLength(2); // 3 parcelas de 300: 1 já materializada + 2 projetadas
    expect(projectedBefore.every((p: { projected: boolean }) => p.projected === true)).toBe(true);

    await dividaPagamentosRoute.POST(req(`/dividas/${id}/pagamentos`, { method: 'POST', key: ownerKey, body: { amount: '900.00' } }), {
      params: Promise.resolve({ id }),
    });
    const after = await (await pendencias.GET(req('/pendencias?status=pending&limit=100', { key: ownerKey }), noParams)).json();
    expect(after.data.some((b: { debt_id?: string }) => b.debt_id === id)).toBe(false);
  });

  it('a parcela pendente reflete o account_id atual da dívida ao vincular depois via PATCH', async () => {
    const created = await (
      await dividasRoute.POST(
        req('/dividas', { method: 'POST', key: ownerKey, body: { name: 'Conta depois', target: '200.00', monthly_amount: '100.00', due_day: 15 } }),
        noParams,
      )
    ).json();
    const id = created.debt.id as string;
    expect(created.debt.account_id).toBeNull();

    await dividaRoute.PATCH(req(`/dividas/${id}`, { method: 'PATCH', key: ownerKey, body: { account_id: w1.defaultAccountId } }), {
      params: Promise.resolve({ id }),
    });

    const pending = await (await billsRoute.GET(req('/bills?status=pending', { key: ownerKey }), noParams)).json();
    const bill = pending.data.find((b: { category: { id: string } | null }) => b.category?.id === created.debt.category.id);
    expect(bill.account_id).toBe(w1.defaultAccountId);
  });

  it('GET /resumo de mês futuro inclui a parcela projetada em projected_bills_cents e combined_pending_bills_cents', async () => {
    const created = await (
      await dividasRoute.POST(
        req('/dividas', { method: 'POST', key: ownerKey, body: { name: 'Resumo projeção', target: '2400.00', monthly_amount: '800.00', due_day: 10 } }),
        noParams,
      )
    ).json();
    const nextDueDate = created.debt.next_installment.due_date as string; // mês corrente (1ª parcela, já materializada)
    const nextMonthStart = addToIsoDate(nextDueDate, { months: 1 }).slice(0, 7) + '-01';
    const nextMonthEnd = monthEndIso(nextMonthStart);

    const res = await resumo.GET(req(`/resumo?from=${nextMonthStart}&to=${nextMonthEnd}`, { key: ownerKey }), noParams);
    const body = await res.json();
    expect(body.projected_bills_cents).toBeGreaterThanOrEqual(80000);
    expect(body.projected_bills_count).toBeGreaterThanOrEqual(1);
    expect(body.combined_pending_bills_cents).toBe(body.pending_bills_cents + body.projected_bills_cents);
  });
});

describe('Dívida com início futuro (first_due_date)', () => {
  function futureDay15(monthsAhead: number): string {
    const day15 = `${todayIso().slice(0, 7)}-15`;
    return addToIsoDate(day15, { months: monthsAhead });
  }

  it('cria com first_due_date no futuro: nenhuma bill real nasce, next_installment reflete a data futura, e pendências/resumo só contam a partir dela', async () => {
    const firstDueDate = futureDay15(3);
    const created = await (
      await dividasRoute.POST(
        req('/dividas', {
          method: 'POST',
          key: w2Key,
          body: { name: 'Ar condicionado Iure', target: '1409.00', monthly_amount: '352.25', due_day: 15, first_due_date: firstDueDate },
        }),
        noParams,
      )
    ).json();
    const id = created.debt.id as string;
    expect(created.debt.first_due_date).toBe(firstDueDate);
    expect(created.debt.next_installment).toMatchObject({ due_date: firstDueDate, amount_cents: 35225 });

    // Nenhuma bill real desta dívida existe ainda.
    const pendingBills = await (await billsRoute.GET(req('/bills?status=pending&limit=100', { key: w2Key }), noParams)).json();
    expect(pendingBills.data.some((b: { description: string }) => b.description.includes('Ar condicionado Iure'))).toBe(false);

    // /pendencias projeta a partir de first_due_date (nunca antes).
    const pending = await (await pendencias.GET(req('/pendencias?status=pending&limit=100', { key: w2Key }), noParams)).json();
    const projected = pending.data.filter((p: { debt_id?: string }) => p.debt_id === id);
    expect(projected.length).toBeGreaterThan(0);
    expect(projected.every((p: { due_date: string; projected: boolean }) => p.due_date >= firstDueDate && p.projected === true)).toBe(true);

    // /resumo do mês ANTERIOR ao início não soma nada dessa dívida.
    const monthBefore = addToIsoDate(firstDueDate, { months: -1 }).slice(0, 7) + '-01';
    const resBefore = await resumo.GET(
      req(`/resumo?from=${monthBefore}&to=${monthEndIso(monthBefore)}`, { key: w2Key }),
      noParams,
    );
    const bodyBefore = await resBefore.json();
    expect(bodyBefore.projected_bills_cents).toBe(0);

    // /resumo do mês de first_due_date inclui a parcela.
    const resAt = await resumo.GET(
      req(`/resumo?from=${firstDueDate.slice(0, 7)}-01&to=${monthEndIso(firstDueDate)}`, { key: w2Key }),
      noParams,
    );
    const bodyAt = await resAt.json();
    expect(bodyAt.projected_bills_cents).toBeGreaterThanOrEqual(35225);
  });

  it('first_due_date com dia diferente do due_day ⇒ 400 invalid_request', async () => {
    const wrongDay = futureDay15(2).replace(/-15$/, '-10');
    const res = await dividasRoute.POST(
      req('/dividas', {
        method: 'POST',
        key: w2Key,
        body: { name: 'Dia errado', target: '100.00', monthly_amount: '50.00', due_day: 15, first_due_date: wrongDay },
      }),
      noParams,
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('invalid_request');
  });

  it('first_due_date no passado ⇒ 400 invalid_date', async () => {
    const past = addToIsoDate(todayIso(), { days: -10 });
    const res = await dividasRoute.POST(
      req('/dividas', {
        method: 'POST',
        key: w2Key,
        body: { name: 'Data passada', target: '100.00', monthly_amount: '50.00', due_day: Number(past.slice(8, 10)), first_due_date: past },
      }),
      noParams,
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('invalid_date');
  });

  it('modo por prazo com first_due_date >= target_date ⇒ 400; com target_date depois, calcula a parcela entre as duas datas', async () => {
    const firstDueDate = futureDay15(1);

    const invalid = await dividasRoute.POST(
      req('/dividas', {
        method: 'POST',
        key: w2Key,
        body: { name: 'Prazo inválido', target: '1000.00', due_day: 15, first_due_date: firstDueDate, target_date: firstDueDate },
      }),
      noParams,
    );
    expect(invalid.status).toBe(400);

    const targetDate = futureDay15(5);
    const created = await (
      await dividasRoute.POST(
        req('/dividas', {
          method: 'POST',
          key: w2Key,
          body: { name: 'Devolução Cassiline', target: '5300.00', due_day: 15, first_due_date: firstDueDate, target_date: targetDate },
        }),
        noParams,
      )
    ).json();
    // 4 meses entre first_due_date (mês+1) e target_date (mês+5): 5300/4 = 1325.
    expect(created.debt.monthly_amount).toMatchObject({ amount_cents: 132500 });
  });

  it('PATCH altera first_due_date enquanto nenhum pagamento foi lançado; depois de pagar, recusa com 409', async () => {
    const firstDueDate = futureDay15(2);
    const created = await (
      await dividasRoute.POST(
        req('/dividas', {
          method: 'POST',
          key: w2Key,
          body: { name: 'Patch início futuro', target: '600.00', monthly_amount: '200.00', due_day: 15, first_due_date: firstDueDate },
        }),
        noParams,
      )
    ).json();
    const id = created.debt.id as string;

    const newFirstDueDate = futureDay15(4);
    const patched = await (
      await dividaRoute.PATCH(req(`/dividas/${id}`, { method: 'PATCH', key: w2Key, body: { first_due_date: newFirstDueDate } }), {
        params: Promise.resolve({ id }),
      })
    ).json();
    expect(patched.debt.first_due_date).toBe(newFirstDueDate);
    expect(patched.debt.next_installment).toMatchObject({ due_date: newFirstDueDate });

    // Sem bill pendente ainda (início no futuro), o pagamento lança direto na
    // categoria da dívida (fallback de `POST pagamentos` sem parcela gerada).
    await dividaPagamentosRoute.POST(req(`/dividas/${id}/pagamentos`, { method: 'POST', key: w2Key, body: { amount: '200.00' } }), {
      params: Promise.resolve({ id }),
    });

    const afterPayment = await dividaRoute.PATCH(
      req(`/dividas/${id}`, { method: 'PATCH', key: w2Key, body: { first_due_date: futureDay15(6) } }),
      { params: Promise.resolve({ id }) },
    );
    expect(afterPayment.status).toBe(409);
    expect((await afterPayment.json()).error.code).toBe('invalid_transition');
  });
});
