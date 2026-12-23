import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { budgets, financialAccounts, users, wallets } from '@/server/db/schema';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

const { createApiKey } = await import('@/server/dal/apiKeys');
const { createCategory } = await import('@/server/dal/categories');
const { createTestWalletContext } = await import('@/server/dal/context');
const { setApiRuntimeForTests } = await import('@/server/api/bearer');
const { todayIso } = await import('@/server/api/schemas');
const stateRoute = await import('@/app/api/v1/orcamentos/base-zero/route');
const ativarRoute = await import('@/app/api/v1/orcamentos/base-zero/ativar/route');
const desativarRoute = await import('@/app/api/v1/orcamentos/base-zero/desativar/route');
const alocacoesRoute = await import('@/app/api/v1/orcamentos/base-zero/alocacoes/route');
const movimentacoesRoute = await import('@/app/api/v1/orcamentos/base-zero/movimentacoes/route');
const desfazerRoute = await import('@/app/api/v1/orcamentos/base-zero/movimentacoes/[group_id]/route');
const distribuirRoute = await import('@/app/api/v1/orcamentos/base-zero/distribuir-metas/route');
const lancamentosRoute = await import('@/app/api/v1/lancamentos/route');
const categoriaRoute = await import('@/app/api/v1/categorias/[id]/route');

/**
 * API v1 do orçamento base zero (`/api/v1/orcamentos/base-zero*`) — o
 * assistente gerencia o orçamento por aqui. Usa a data real (`todayIso()`).
 */

let db: TestDb;
let ownerKey = '';
let readKey = '';
let memberKey = '';
let mercadoId = '';
let lazerId = '';
const month = todayIso().slice(0, 7);

const BASE = 'http://localhost/api/v1';
const noParams = { params: Promise.resolve({}) } as { params: Promise<Record<string, never>> };

function req(
  p: string,
  init: { method?: string; key?: string; body?: unknown; idempotencyKey?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (init.key) headers.authorization = `Bearer ${init.key}`;
  if (init.idempotencyKey) headers['idempotency-key'] = init.idempotencyKey;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new NextRequest(`${BASE}${p}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function json(res: Response) {
  return res.json();
}

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'W base zero' }).returning();
  const walletId = wallet!.id;
  const [owner] = await db
    .insert(users)
    .values({ email: 'ana@zbb.test', name: 'Ana', walletId, role: 'owner' })
    .returning();
  const [member] = await db
    .insert(users)
    .values({ email: 'bia@zbb.test', name: 'Bia', walletId, role: 'member' })
    .returning();
  await db
    .insert(financialAccounts)
    .values({ walletId, name: 'Itaú', type: 'checking', isDefault: true, initialBalanceCents: 100_000 });
  const ctx = createTestWalletContext({ db, walletId, userId: owner!.id });
  mercadoId = (await createCategory(ctx, { name: 'Mercado', kind: 'expense' })).id;
  lazerId = (await createCategory(ctx, { name: 'Lazer', kind: 'expense' })).id;
  await createCategory(ctx, { name: 'Salário', kind: 'income' });
  await db.insert(budgets).values({ walletId, categoryId: lazerId, limitCents: 7_000 });

  ownerKey = (
    await createApiKey(ctx, {
      name: 'Muse',
      scopes: ['budgets:read', 'budgets:write', 'transactions:write', 'categories:write'],
    })
  ).plaintext;
  readKey = (await createApiKey(ctx, { name: 'Leitura', scopes: ['budgets:read'] })).plaintext;
  const memberCtx = createTestWalletContext({ db, walletId, userId: member!.id, role: 'member' });
  memberKey = (await createApiKey(memberCtx, { name: 'Muse Bia', scopes: ['budgets:read', 'budgets:write'] }))
    .plaintext;
}, 60_000);

beforeEach(() => {
  setApiRuntimeForTests({
    db,
    invalidBearerLimiter: new InMemoryRateLimiter({ limit: 10, window: '15 m' }),
    keyMinuteLimiter: new InMemoryRateLimiter({ limit: 600, window: '1 m' }),
    keyDayLimiter: new InMemoryRateLimiter({ limit: 2000, window: '1 d' }),
  });
});

afterAll(() => setApiRuntimeForTests(null));

describe('ativação e permissões (AC11)', () => {
  it('GET no modo clássico ⇒ 200 mode=classic', async () => {
    const res = await stateRoute.GET(req('/orcamentos/base-zero', { key: ownerKey }), noParams);
    expect(res.status).toBe(200);
    expect((await json(res)).mode).toBe('classic');
  });

  it('sem budgets:write ⇒ 403; membro (não-owner) ⇒ 403 owner_required', async () => {
    const noScope = await ativarRoute.POST(req('/orcamentos/base-zero/ativar', { method: 'POST', key: readKey, body: {} }), noParams);
    expect(noScope.status).toBe(403);
    const member = await ativarRoute.POST(req('/orcamentos/base-zero/ativar', { method: 'POST', key: memberKey, body: {} }), noParams);
    expect(member.status).toBe(403);
    expect((await json(member)).error.code).toBe('owner_required');
  });

  it('owner ativa; repetir é idempotente', async () => {
    const res = await ativarRoute.POST(req('/orcamentos/base-zero/ativar', { method: 'POST', key: ownerKey, body: {} }), noParams);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.activated).toBe(true);
    expect(body.state.ready_to_assign_cents).toBe(100_000);
    expect(body.state.start_month).toBe(month);
    const again = await json(
      await ativarRoute.POST(req('/orcamentos/base-zero/ativar', { method: 'POST', key: ownerKey, body: {} }), noParams),
    );
    expect(again.already_active).toBe(true);
  });
});

describe('alocações, movimentações e estorno', () => {
  let moveGroupId = '';

  it('assign exige Idempotency-Key', async () => {
    const res = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body: { operation: 'assign', category: 'Mercado', amount: '300.00' } }),
      noParams,
    );
    expect(res.status).toBe(400);
    expect((await json(res)).error.code).toBe('idempotency_key_required');
  });

  it('assign por nome: 201, RTA cai e disponível sobe; repetir ⇒ 200 replay; corpo diferente ⇒ 409 (AC2/AC7)', async () => {
    const body = { operation: 'assign', category: 'mercado', amount: '300.00' };
    const res = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body, idempotencyKey: 'a-1' }),
      noParams,
    );
    expect(res.status).toBe(201);
    const created = await json(res);
    expect(created.category).toMatchObject({ id: mercadoId, available_cents: 30_000 });
    expect(created.ready_to_assign_cents).toBe(70_000);

    const replay = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body, idempotencyKey: 'a-1' }),
      noParams,
    );
    expect(replay.status).toBe(200);
    expect((await json(replay)).idempotent_replay).toBe(true);

    const conflict = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body: { ...body, amount: '301.00' }, idempotencyKey: 'a-1' }),
      noParams,
    );
    expect(conflict.status).toBe(409);
    expect((await json(conflict)).error.code).toBe('idempotency_key_conflict');
  });

  it('categoria inexistente ⇒ 422 com sugestões; categoria de receita ⇒ category_not_expense', async () => {
    const res = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body: { operation: 'assign', category: 'Mercad', amount_cents: 1 }, idempotencyKey: 'a-2' }),
      noParams,
    );
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.error.code).toBe('category_not_found');
    expect(body.category_suggestions.map((s: { name: string }) => s.name)).toContain('Mercado');
    const income = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body: { operation: 'assign', category: 'Salário', amount_cents: 1 }, idempotencyKey: 'a-3' }),
      noParams,
    );
    expect((await json(income)).error.code).toBe('category_not_expense');
  });

  it('unassign além do disponível ⇒ 422 insufficient_category_balance com available_cents', async () => {
    const res = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body: { operation: 'unassign', category_id: mercadoId, amount_cents: 30_001 }, idempotencyKey: 'u-1' }),
      noParams,
    );
    expect(res.status).toBe(422);
    const body = await json(res);
    expect(body.error.code).toBe('insufficient_category_balance');
    expect(body.available_cents).toBe(30_000);
  });

  it('set define o alocado (sem chave) e é idempotente', async () => {
    const res = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body: { operation: 'set', category: 'Mercado', amount: '250.00', month } }),
      noParams,
    );
    expect(res.status).toBe(201);
    expect((await json(res)).delta_cents).toBe(-5_000);
    const again = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body: { operation: 'set', category: 'Mercado', amount: '250.00', month } }),
      noParams,
    );
    expect(again.status).toBe(200);
    expect((await json(again)).changed).toBe(false);
  });

  it('mover: exige chave, recusa sem saldo (AC5) e permite com allow_negative', async () => {
    const noKey = await movimentacoesRoute.POST(
      req('/orcamentos/base-zero/movimentacoes', { method: 'POST', key: ownerKey, body: { from_category: 'Mercado', to_category: 'Lazer', amount: '10.00' } }),
      noParams,
    );
    expect(noKey.status).toBe(400);

    const tooMuch = await movimentacoesRoute.POST(
      req('/orcamentos/base-zero/movimentacoes', { method: 'POST', key: ownerKey, body: { from_category: 'Mercado', to_category: 'Lazer', amount: '250.01' }, idempotencyKey: 'mv-1' }),
      noParams,
    );
    expect(tooMuch.status).toBe(422);
    expect((await json(tooMuch)).available_cents).toBe(25_000);

    const ok = await movimentacoesRoute.POST(
      req('/orcamentos/base-zero/movimentacoes', { method: 'POST', key: ownerKey, body: { from_category: 'Mercado', to_category_id: lazerId, amount: '50.00' }, idempotencyKey: 'mv-2' }),
      noParams,
    );
    expect(ok.status).toBe(201);
    const moved = await json(ok);
    expect(moved.from.available_cents).toBe(20_000);
    expect(moved.to.available_cents).toBe(5_000);
    moveGroupId = moved.group_id;

    const replay = await movimentacoesRoute.POST(
      req('/orcamentos/base-zero/movimentacoes', { method: 'POST', key: ownerKey, body: { from_category: 'Mercado', to_category_id: lazerId, amount: '50.00' }, idempotencyKey: 'mv-2' }),
      noParams,
    );
    expect(replay.status).toBe(200);
    expect((await json(replay)).group_id).toBe(moveGroupId);

    const forced = await movimentacoesRoute.POST(
      req('/orcamentos/base-zero/movimentacoes', { method: 'POST', key: ownerKey, body: { from_category: 'Lazer', to_category: 'Mercado', amount: '60.00', allow_negative: true }, idempotencyKey: 'mv-3' }),
      noParams,
    );
    expect(forced.status).toBe(201);
    expect((await json(forced)).from.available_cents).toBe(-1_000);

    const same = await movimentacoesRoute.POST(
      req('/orcamentos/base-zero/movimentacoes', { method: 'POST', key: ownerKey, body: { from_category: 'Lazer', to_category: 'Lazer', amount: '1.00' }, idempotencyKey: 'mv-4' }),
      noParams,
    );
    expect((await json(same)).error.code).toBe('same_category');
  });

  it('histórico por group_id e DELETE (estorno idempotente)', async () => {
    const list = await json(await movimentacoesRoute.GET(req(`/orcamentos/base-zero/movimentacoes?month=${month}`, { key: readKey }), noParams));
    expect(list.data.some((g: { group_id: string }) => g.group_id === moveGroupId)).toBe(true);

    const params = { params: Promise.resolve({ group_id: moveGroupId }) };
    const blocked = await desfazerRoute.DELETE(req(`/orcamentos/base-zero/movimentacoes/${moveGroupId}`, { method: 'DELETE', key: ownerKey }), params);
    expect(blocked.status).toBe(422); // Lazer está negativo
    const first = await desfazerRoute.DELETE(
      req(`/orcamentos/base-zero/movimentacoes/${moveGroupId}?allow_negative=true`, { method: 'DELETE', key: ownerKey }),
      params,
    );
    expect(first.status).toBe(200);
    expect((await json(first)).reversed).toBe(true);
    const second = await desfazerRoute.DELETE(
      req(`/orcamentos/base-zero/movimentacoes/${moveGroupId}?allow_negative=true`, { method: 'DELETE', key: ownerKey }),
      params,
    );
    expect((await json(second)).reversed).toBe(false);
    const missing = await desfazerRoute.DELETE(
      req(`/orcamentos/base-zero/movimentacoes/${crypto.randomUUID()}`, { method: 'DELETE', key: ownerKey }),
      { params: Promise.resolve({ group_id: crypto.randomUUID() }) },
    );
    expect(missing.status).toBe(404);
  });

  it('distribuir-metas atribui o que falta até a meta', async () => {
    const res = await distribuirRoute.POST(req('/orcamentos/base-zero/distribuir-metas', { method: 'POST', key: ownerKey, body: {} }), noParams);
    const body = await json(res);
    expect(body.filled.map((f: { category: { name: string } }) => f.category.name)).toEqual(['Lazer']);
  });
});

describe('integração com lançamentos e categorias', () => {
  it('POST /lancamentos devolve budget clássico E envelope no modo base zero', async () => {
    const res = await lancamentosRoute.POST(
      req('/lancamentos', {
        method: 'POST',
        key: ownerKey,
        body: { type: 'expense', amount: '12.34', description: 'Pão', category: 'Mercado' },
        idempotencyKey: 'tx-zbb-1',
      }),
      noParams,
    );
    expect(res.status).toBe(201);
    const body = await json(res);
    expect(body).toHaveProperty('budget');
    expect(body.envelope).toMatchObject({ category: { id: mercadoId, name: 'Mercado' }, month });
    expect(typeof body.envelope.available_cents).toBe('number');
  });

  it('arquivar categoria com saldo ⇒ 409 category_has_balance (code próprio)', async () => {
    const res = await categoriaRoute.DELETE(
      req(`/categorias/${mercadoId}`, { method: 'DELETE', key: ownerKey }),
      { params: Promise.resolve({ id: mercadoId }) },
    );
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.error.code).toBe('category_has_balance');
    expect(typeof body.available_cents).toBe('number');
  });

  it('GET mostra RTA, totais e categorias; leitura com budgets:read', async () => {
    const res = await stateRoute.GET(req(`/orcamentos/base-zero?month=${month}`, { key: readKey }), noParams);
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.mode).toBe('zero_based');
    expect(body.categories.map((c: { category: { name: string } }) => c.category.name)).toEqual(['Lazer', 'Mercado']);
    expect(body.breakdown.opening_cents).toBe(100_000);
    const bad = await stateRoute.GET(req('/orcamentos/base-zero?month=2020-13', { key: readKey }), noParams);
    expect(bad.status).toBe(400);
  });

  it('desativar (owner) volta ao clássico; escritas ⇒ 409 zero_based_disabled', async () => {
    const res = await desativarRoute.POST(req('/orcamentos/base-zero/desativar', { method: 'POST', key: ownerKey }), noParams);
    expect((await json(res)).deactivated).toBe(true);
    const write = await alocacoesRoute.POST(
      req('/orcamentos/base-zero/alocacoes', { method: 'POST', key: ownerKey, body: { operation: 'assign', category: 'Mercado', amount_cents: 1 }, idempotencyKey: 'after-off' }),
      noParams,
    );
    expect(write.status).toBe(409);
    expect((await json(write)).error.code).toBe('zero_based_disabled');
    const tx = await json(
      await lancamentosRoute.POST(
        req('/lancamentos', { method: 'POST', key: ownerKey, body: { type: 'expense', amount: '1.00', description: 'x', category: 'Mercado' }, idempotencyKey: 'tx-zbb-2' }),
        noParams,
      ),
    );
    expect(tx.envelope).toBeNull();
  });
});
