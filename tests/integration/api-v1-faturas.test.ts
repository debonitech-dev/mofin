import { readFileSync } from 'node:fs';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { apiKeys, financialAccounts, transactions, users, wallets } from '@/server/db/schema';
import { seedDefaultCategories } from '@/server/db/seed/categories';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

const { createApiKey } = await import('@/server/dal/apiKeys');
const { createTestWalletContext } = await import('@/server/dal/context');
const { setApiRuntimeForTests } = await import('@/server/api/bearer');
const { todayIso } = await import('@/server/api/schemas');
const faturasRoute = await import('@/app/api/v1/faturas/route');
const faturaRoute = await import('@/app/api/v1/faturas/[id]/route');
const atualRoute = await import('@/app/api/v1/faturas/atual/route');
const fecharRoute = await import('@/app/api/v1/faturas/fechar/route');
const pagarRoute = await import('@/app/api/v1/faturas/pagar/route');
const reabrirRoute = await import('@/app/api/v1/faturas/reabrir/route');
const ativarRoute = await import('@/app/api/v1/faturas/ativar/route');
const lancamentosRoute = await import('@/app/api/v1/lancamentos/route');
const lancamentoRoute = await import('@/app/api/v1/lancamentos/[id]/route');
const billRoute = await import('@/app/api/v1/bills/[id]/route');

/**
 * API v1 de faturas (`/api/v1/faturas*`) — o assistente gerencia o ciclo de
 * fatura por aqui. Usa a data real (`todayIso()`), como as rotas.
 */

let db: TestDb;
let fullKey = '';
let noTxKey = '';
let readOnlyKey = '';
let walletId = '';
let checkingId = '';
let cardId = '';

const BASE = 'http://localhost/api/v1';
const noParams = { params: Promise.resolve({}) } as { params: Promise<Record<string, never>> };

function req(p: string, init: { method?: string; key?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (init.key) headers.authorization = `Bearer ${init.key}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  return new NextRequest(`${BASE}${p}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'W faturas' }).returning();
  walletId = wallet!.id;
  const [owner] = await db
    .insert(users)
    .values({ email: 'ana@faturas.test', name: 'Ana', walletId, role: 'owner' })
    .returning();
  await seedDefaultCategories(db, walletId);
  const [checking] = await db
    .insert(financialAccounts)
    .values({ walletId, name: 'Itaú', type: 'checking', isDefault: true })
    .returning();
  checkingId = checking!.id;
  const [card] = await db
    .insert(financialAccounts)
    .values({ walletId, name: 'Nubank', type: 'credit_card', closingDay: 5, dueDay: 12 })
    .returning();
  cardId = card!.id;

  const ctx = createTestWalletContext({ db, walletId, userId: owner!.id });
  fullKey = (
    await createApiKey(ctx, {
      name: 'Muse',
      scopes: [
        'invoices:read',
        'invoices:write',
        'transactions:write',
        'transactions:read',
        'accounts:write',
        'bills:write',
        'bills:read',
      ],
    })
  ).plaintext;
  noTxKey = (
    await createApiKey(ctx, { name: 'Sem tx', scopes: ['invoices:read', 'invoices:write'] })
  ).plaintext;
  readOnlyKey = (await createApiKey(ctx, { name: 'Só leitura', scopes: ['transactions:read'] }))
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

describe('escopos e migração', () => {
  it('sem invoices:read ⇒ 403 (AC8)', async () => {
    const res = await atualRoute.GET(req('/faturas/atual', { key: readOnlyKey }), noParams);
    expect(res.status).toBe(403);
  });

  it('migração 0017: chave com bills:read/bills:write ganha invoices:read/invoices:write (AC8)', async () => {
    const [owner] = await db.select().from(users).where(eq(users.walletId, walletId));
    const [legacy] = await db
      .insert(apiKeys)
      .values({
        walletId,
        userId: owner!.id,
        name: 'legada',
        prefix: 'fin_live_lega',
        keyHash: 'f'.repeat(64),
        scopes: ['bills:read', 'bills:write'],
      })
      .returning();
    const migration = readFileSync(
      path.resolve(__dirname, '../../src/server/db/drizzle/0017_card_invoices.sql'),
      'utf8',
    );
    const updates = migration
      .split('--> statement-breakpoint')
      .map((s) => s.replace(/^--.*$/gm, '').trim())
      .filter((s) => s.startsWith('UPDATE "api_keys"'));
    expect(updates).toHaveLength(2);
    for (const statement of [...updates, ...updates]) await db.execute(sql.raw(statement));
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, legacy!.id));
    expect(row!.scopes.sort()).toEqual([
      'bills:read',
      'bills:write',
      'invoices:read',
      'invoices:write',
    ]);
  });
});

describe('ciclo completo via API', () => {
  let invoiceId = '';
  let billId = '';

  it('antes de ativar ⇒ 422 card_cycle_not_active', async () => {
    const res = await atualRoute.GET(
      req('/faturas/atual?account=nubank', { key: fullKey }),
      noParams,
    );
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe('card_cycle_not_active');
  });

  it('ativar exige accounts:write; sem confirm é só prévia; com confirm ativa', async () => {
    const forbidden = await ativarRoute.POST(
      req('/faturas/ativar', { method: 'POST', key: noTxKey, body: { account: 'Nubank' } }),
      noParams,
    );
    expect(forbidden.status).toBe(403);

    const preview = await ativarRoute.POST(
      req('/faturas/ativar', { method: 'POST', key: fullKey, body: { account: 'Nubank' } }),
      noParams,
    );
    expect(preview.status).toBe(200);
    const previewBody = await preview.json();
    expect(previewBody).toMatchObject({ activated: false, preview: true });

    const res = await ativarRoute.POST(
      req('/faturas/ativar', {
        method: 'POST',
        key: fullKey,
        body: { account_id: cardId, confirm: true },
      }),
      noParams,
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.activated).toBe(true);
    expect(body.invoice.status).toBe('open');
    invoiceId = body.invoice.id;
  });

  it('POST /lancamentos no cartão informa a fatura (card_invoice)', async () => {
    const res = await lancamentosRoute.POST(
      req('/lancamentos', {
        method: 'POST',
        key: fullKey,
        body: {
          type: 'expense',
          amount: '150.00',
          description: 'Mercado',
          account: 'Nubank',
          idempotency_key: 'fat-1',
        },
      }),
      noParams,
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.card_invoice).toMatchObject({ id: invoiceId, status: 'open' });
    expect(body.transaction.card_invoice_id).toBe(invoiceId);
  });

  it('GET /faturas/atual (sem account: único cartão ativo) traz o total parcial', async () => {
    const res = await atualRoute.GET(req('/faturas/atual', { key: fullKey }), noParams);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invoice).toMatchObject({
      id: invoiceId,
      total_cents: 15_000,
      total: '150.00',
      transaction_count: 1,
    });
    expect(body.pending_payment).toEqual([]);
  });

  it('fechar antes do dia ⇒ 409; com force fecha e cria a conta a pagar', async () => {
    const early = await fecharRoute.POST(
      req('/faturas/fechar', { method: 'POST', key: fullKey, body: {} }),
      noParams,
    );
    expect(early.status).toBe(409);
    expect((await early.json()).error.code).toBe('invoice_not_due_to_close');

    const res = await fecharRoute.POST(
      req('/faturas/fechar', {
        method: 'POST',
        key: fullKey,
        body: { force: true, expected_total: '160.00' },
      }),
      noParams,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ changed: true, difference_cents: 1_000 });
    expect(body.invoice.status).toBe('closed');
    expect(body.invoice.bill).toMatchObject({
      amount_cents: 15_000,
      status: 'pending',
      suggested_source_account_id: checkingId,
    });
    billId = body.invoice.bill.id;

    const again = await fecharRoute.POST(
      req('/faturas/fechar', { method: 'POST', key: fullKey, body: { invoice_id: invoiceId } }),
      noParams,
    );
    expect((await again.json()).changed).toBe(false);
  });

  it('bill de fatura: DELETE ?force e PATCH valor ⇒ 409 managed_by_invoice (AC9)', async () => {
    const del = await billRoute.DELETE(
      req(`/bills/${billId}?force=true`, { method: 'DELETE', key: fullKey }),
      {
        params: Promise.resolve({ id: billId }),
      },
    );
    expect(del.status).toBe(409);
    expect((await del.json()).error.code).toBe('managed_by_invoice');
    const patch = await billRoute.PATCH(
      req(`/bills/${billId}`, {
        method: 'PATCH',
        key: fullKey,
        body: { status: 'pending', amount_cents: 1 },
      }),
      { params: Promise.resolve({ id: billId }) },
    );
    expect(patch.status).toBe(409);
  });

  it('pagar: sem transactions:write ⇒ 403; parcial ⇒ 422; cartão como origem ⇒ 422', async () => {
    const forbidden = await pagarRoute.POST(
      req('/faturas/pagar', { method: 'POST', key: noTxKey, body: {} }),
      noParams,
    );
    expect(forbidden.status).toBe(403);
    const partial = await pagarRoute.POST(
      req('/faturas/pagar', { method: 'POST', key: fullKey, body: { amount: '10.00' } }),
      noParams,
    );
    expect(partial.status).toBe(422);
    expect((await partial.json()).error.code).toBe('partial_payment_unsupported');
    const badSource = await pagarRoute.POST(
      req('/faturas/pagar', { method: 'POST', key: fullKey, body: { source_account: 'Nubank' } }),
      noParams,
    );
    expect(badSource.status).toBe(422);
    expect((await badSource.json()).error.code).toBe('invalid_source_account');
  });

  it('reabrir e fechar de novo', async () => {
    const reopened = await reabrirRoute.POST(
      req('/faturas/reabrir', { method: 'POST', key: fullKey, body: {} }),
      noParams,
    );
    expect(reopened.status).toBe(200);
    expect((await reopened.json()).invoice.status).toBe('open');
    const payOpen = await pagarRoute.POST(
      req('/faturas/pagar', { method: 'POST', key: fullKey, body: {} }),
      noParams,
    );
    expect(payOpen.status).toBe(409);
    expect((await payOpen.json()).error.code).toBe('invoice_open');
    const closed = await fecharRoute.POST(
      req('/faturas/fechar', {
        method: 'POST',
        key: fullKey,
        body: { invoice_id: invoiceId, force: true },
      }),
      noParams,
    );
    expect(closed.status).toBe(200);
  });

  it('pagar integral gera transferência (0 despesa); repetir ⇒ changed:false (AC3)', async () => {
    const expensesBefore = await db
      .select()
      .from(transactions)
      .where(eq(transactions.type, 'expense'));
    const res = await pagarRoute.POST(
      req('/faturas/pagar', {
        method: 'POST',
        key: fullKey,
        body: { source_account: 'Itaú', amount_cents: 15_000 },
      }),
      noParams,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.changed).toBe(true);
    expect(body.invoice.status).toBe('paid');
    expect(body.bill.status).toBe('paid');
    const expensesAfter = await db
      .select()
      .from(transactions)
      .where(eq(transactions.type, 'expense'));
    expect(expensesAfter).toHaveLength(expensesBefore.length);

    const again = await pagarRoute.POST(
      req('/faturas/pagar', { method: 'POST', key: fullKey, body: { invoice_id: invoiceId } }),
      noParams,
    );
    expect((await again.json()).changed).toBe(false);

    // A transferência de pagamento é gerenciada pela fatura.
    const legId = body.bill.paid_transaction_id as string;
    const del = await lancamentoRoute.DELETE(
      req(`/lancamentos/${legId}`, { method: 'DELETE', key: fullKey }),
      {
        params: Promise.resolve({ id: legId }),
      },
    );
    expect(del.status).toBe(409);
    expect((await del.json()).error.code).toBe('managed_by_invoice');
  });

  it('GET /faturas e /faturas/{id} (com lançamentos)', async () => {
    const list = await faturasRoute.GET(
      req('/faturas?account=Nubank&status=paid', { key: fullKey }),
      noParams,
    );
    expect(list.status).toBe(200);
    const listBody = await list.json();
    expect(listBody.data.map((i: { id: string }) => i.id)).toContain(invoiceId);

    const detail = await faturaRoute.GET(req(`/faturas/${invoiceId}`, { key: fullKey }), {
      params: Promise.resolve({ id: invoiceId }),
    });
    const detailBody = await detail.json();
    expect(detail.status).toBe(200);
    expect(detailBody.transactions).toHaveLength(1);
    expect(detailBody.invoice.closing_date > detailBody.invoice.period_start).toBe(true);
    expect(todayIso() >= detailBody.invoice.period_start).toBe(true);
  });
});
