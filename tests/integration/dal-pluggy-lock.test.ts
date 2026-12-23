import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { financialAccounts, transactions, users, wallets } from '@/server/db/schema';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

const { createTestWalletContext } = await import('@/server/dal/context');
const { createApiKey } = await import('@/server/dal/apiKeys');
const { updateAccount } = await import('@/server/dal/accounts');
const { createCategory } = await import('@/server/dal/categories');
const { PluggyError } = await import('@/server/dal/pluggyCore');
const { setApiRuntimeForTests } = await import('@/server/api/bearer');
const {
  createTransaction,
  createTransfer,
  mergeDuplicateTransaction,
  softDeleteTransaction,
  updateTransaction,
} = await import('@/server/dal/transactions');
const lancamentosRoute = await import('@/app/api/v1/lancamentos/route');
const lancamentoRoute = await import('@/app/api/v1/lancamentos/[id]/route');

type Ctx = ReturnType<typeof createTestWalletContext>;

/**
 * Trava de conta sincronizada (Open Finance / Pluggy — spec
 * `.omc/specs/spec-openfinance-pluggy.md`, Fase A): conta `provider='pluggy'`
 * só recebe lançamentos/transferências via `{ internalPluggySync: true }`.
 */

let db: TestDb;
let ctx: Ctx;
let walletId = '';
let defaultId = '';
let savingsId = '';
let pluggyId = '';
let expenseCategoryId = '';
let apiKey = '';
let seq = 0;

const BASE = 'http://localhost/api/v1';
const noParams = { params: Promise.resolve({}) } as { params: Promise<Record<string, never>> };

function req(p: string, init: { method?: string; body?: unknown } = {}) {
  return new NextRequest(`${BASE}${p}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

/** Simula o sync: único caminho que grava em conta pluggy. */
async function importFromBank(amountCents: number, occurredOn = '2030-02-10') {
  seq += 1;
  return createTransaction(
    { ...ctx, apiKeyId: undefined, suppressNotificationEvents: true },
    {
      type: 'expense',
      amountCents,
      occurredOn,
      description: `Compra banco ${seq}`,
      source: 'pluggy',
      externalId: `pluggy-tx-${seq}`,
      accountId: pluggyId,
    },
    { internalPluggySync: true },
  );
}

async function expectAccountSynced(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PluggyError);
  expect(error).toMatchObject({ status: 409, code: 'account_synced' });
}

async function loadTx(id: string) {
  const [row] = await db.select().from(transactions).where(eq(transactions.id, id));
  return row!;
}

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'W pluggy' }).returning();
  walletId = wallet!.id;
  const [owner] = await db
    .insert(users)
    .values({ email: 'ana@pluggy.test', name: 'Ana', walletId, role: 'owner' })
    .returning();
  ctx = createTestWalletContext({ db, walletId, userId: owner!.id });

  const [def] = await db
    .insert(financialAccounts)
    .values({ walletId, name: 'Carteira', type: 'cash', isDefault: true })
    .returning();
  defaultId = def!.id;
  const [sav] = await db
    .insert(financialAccounts)
    .values({ walletId, name: 'Poupança', type: 'savings' })
    .returning();
  savingsId = sav!.id;
  const [plg] = await db
    .insert(financialAccounts)
    .values({
      walletId,
      name: 'Banco sincronizado',
      type: 'checking',
      provider: 'pluggy',
      pluggyItemId: 'item-1',
      pluggyAccountId: 'acc-1',
      pluggySyncStartedOn: '2030-01-01',
    })
    .returning();
  pluggyId = plg!.id;
  expenseCategoryId = (await createCategory(ctx, { name: 'Mercado', kind: 'expense' })).id;

  apiKey = (
    await createApiKey(ctx, { name: 'Muse', scopes: ['transactions:write', 'transactions:read', 'sync:write'] })
  ).plaintext;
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

describe('schema', () => {
  it('conta pluggy nunca pode ser is_default (CHECK no banco)', async () => {
    await expect(
      db.insert(financialAccounts).values({
        walletId,
        name: 'Outro banco',
        type: 'checking',
        provider: 'pluggy',
        isDefault: true,
      }),
    ).rejects.toThrow();
  });

  it('mesma conta bancária não espelha duas contas da carteira', async () => {
    await expect(
      db.insert(financialAccounts).values({
        walletId,
        name: 'Banco duplicado',
        type: 'checking',
        provider: 'pluggy',
        pluggyAccountId: 'acc-1',
      }),
    ).rejects.toThrow();
  });

  it('createApiKey aceita o escopo sync:write', async () => {
    const created = await createApiKey(ctx, { name: 'Sync', scopes: ['sync:write'] });
    expect(created.apiKey.scopes).toEqual(['sync:write']);
  });
});

describe('createTransaction', () => {
  it('recusa conta pluggy explícita (409 account_synced)', async () => {
    await expectAccountSynced(
      createTransaction(ctx, {
        type: 'expense',
        amountCents: 1000,
        occurredOn: '2030-02-01',
        description: 'Manual',
        source: 'manual',
        accountId: pluggyId,
      }),
    );
  });

  it('source=pluggy sem internalPluggySync também é recusado (bypass não vem de source)', async () => {
    await expectAccountSynced(
      createTransaction(ctx, {
        type: 'expense',
        amountCents: 1000,
        occurredOn: '2030-02-01',
        description: 'Fingindo sync',
        source: 'pluggy',
        externalId: 'fake-1',
        accountId: pluggyId,
      }),
    );
  });

  it('com internalPluggySync grava na conta pluggy, sem categoria e sem api_key_id', async () => {
    const row = await importFromBank(4590);
    expect(row).toMatchObject({
      accountId: pluggyId,
      source: 'pluggy',
      categoryId: null,
      apiKeyId: null,
      accountInferred: false,
    });
  });

  it('sem conta informada continua usando a conta padrão manual', async () => {
    const row = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 700,
      occurredOn: '2030-02-01',
      description: 'Café',
      source: 'manual',
    });
    expect(row).toMatchObject({ accountId: defaultId, accountInferred: true });
  });
});

describe('updateTransaction', () => {
  it('lançamento pluggy: categoria, descrição e observações podem ser editadas', async () => {
    const imported = await importFromBank(1200);
    const updated = await updateTransaction(ctx, imported.id, {
      categoryId: expenseCategoryId,
      description: 'Supermercado',
      notes: 'compras do mês',
    });
    expect(updated).toMatchObject({
      categoryId: expenseCategoryId,
      description: 'Supermercado',
      notes: 'compras do mês',
      amountCents: 1200,
      accountId: pluggyId,
    });
  });

  it('lançamento pluggy: reenviar valor/data/conta iguais (formulário da UI) não conta como mudança', async () => {
    const imported = await importFromBank(1300);
    const updated = await updateTransaction(ctx, imported.id, {
      accountId: pluggyId,
      amountCents: 1300,
      occurredOn: imported.occurredOn,
      occurredAtTime: null,
      categoryId: expenseCategoryId,
      description: imported.description,
      notes: null,
    });
    expect(updated.categoryId).toBe(expenseCategoryId);
  });

  it.each([
    ['valor', { amountCents: 999 }],
    ['data', { occurredOn: '2030-02-11' }],
    ['horário', { occurredAtTime: '10:30' }],
    ['conta (mover para conta manual)', { accountId: 'SAVINGS' }],
  ])('lançamento pluggy: mudar %s ⇒ 409 account_synced', async (_label, patch) => {
    const imported = await importFromBank(1400);
    // A tabela do it.each é montada antes do beforeAll: o id real entra aqui.
    const resolved = 'accountId' in patch ? { accountId: savingsId } : patch;
    await expectAccountSynced(updateTransaction(ctx, imported.id, resolved));
    const fresh = await loadTx(imported.id);
    expect(fresh).toMatchObject({ amountCents: 1400, accountId: pluggyId, occurredOn: '2030-02-10' });
  });

  it('QUALQUER lançamento: patch.accountId para conta pluggy ⇒ 409 (não move manual pra dentro)', async () => {
    const manual = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 2500,
      occurredOn: '2030-02-03',
      description: 'Farmácia',
      source: 'manual',
      accountId: savingsId,
    });
    await expectAccountSynced(updateTransaction(ctx, manual.id, { accountId: pluggyId }));
    expect((await loadTx(manual.id)).accountId).toBe(savingsId);

    const fromWhatsapp = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 2600,
      occurredOn: '2030-02-03',
      description: 'Uber',
      source: 'whatsapp',
      externalId: 'wa-1',
      accountId: savingsId,
    });
    await expectAccountSynced(updateTransaction(ctx, fromWhatsapp.id, { accountId: pluggyId }));
  });

  it('lançamento manual antigo (pré-corte) que está na conta pluggy também é espelho: valor não muda', async () => {
    const [legacy] = await db
      .insert(transactions)
      .values({
        walletId,
        accountId: pluggyId,
        createdByUserId: ctx.userId,
        type: 'expense',
        amountCents: 3000,
        occurredOn: '2029-12-20',
        description: 'Aluguel antigo',
        source: 'manual',
      })
      .returning();
    await expectAccountSynced(updateTransaction(ctx, legacy!.id, { amountCents: 3100 }));
    await expectAccountSynced(updateTransaction(ctx, legacy!.id, { accountId: savingsId }));
    const ok = await updateTransaction(ctx, legacy!.id, { description: 'Aluguel dezembro' });
    expect(ok.description).toBe('Aluguel dezembro');
  });

  it('internalPluggySync libera a edição de campos espelho (uso do sync)', async () => {
    const imported = await importFromBank(1500);
    const updated = await updateTransaction(ctx, imported.id, { amountCents: 1550 }, { internalPluggySync: true });
    expect(updated.amountCents).toBe(1550);
  });

  it('soft-delete de lançamento pluggy continua permitido', async () => {
    const imported = await importFromBank(1600);
    await softDeleteTransaction(ctx, imported.id);
    expect((await loadTx(imported.id)).deletedAt).not.toBeNull();
  });
});

describe('mergeDuplicateTransaction', () => {
  it('lado pluggy sobrevive mesmo sendo o "novo"; categoria/notas do manual são copiadas', async () => {
    const manual = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 8800,
      occurredOn: '2030-02-10',
      description: 'Mercado (anotado)',
      source: 'manual',
      accountId: savingsId,
      categoryId: expenseCategoryId,
      notes: 'feira',
    });
    const imported = await importFromBank(8800);

    const kept = await mergeDuplicateTransaction(ctx, imported.id, manual.id);
    expect(kept.id).toBe(imported.id);
    expect(kept).toMatchObject({
      source: 'pluggy',
      accountId: pluggyId,
      categoryId: expenseCategoryId,
      notes: 'feira',
    });
    expect((await loadTx(manual.id)).deletedAt).not.toBeNull();
    expect((await loadTx(imported.id)).deletedAt).toBeNull();
  });

  it('lado pluggy como "existente" também sobrevive e não muda de conta', async () => {
    const imported = await importFromBank(8900);
    const manual = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 8900,
      occurredOn: '2030-02-10',
      description: 'Mercado manual',
      source: 'manual',
      accountId: savingsId,
      categoryId: expenseCategoryId,
    });
    const kept = await mergeDuplicateTransaction(ctx, manual.id, imported.id);
    expect(kept).toMatchObject({ id: imported.id, accountId: pluggyId, categoryId: expenseCategoryId });
    expect((await loadTx(manual.id)).deletedAt).not.toBeNull();
  });

  it('não move lançamento manual inferido para dentro da conta pluggy', async () => {
    const inferred = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 4100,
      occurredOn: '2030-02-04',
      description: 'Sem conta',
      source: 'manual',
    });
    const [legacy] = await db
      .insert(transactions)
      .values({
        walletId,
        accountId: pluggyId,
        createdByUserId: ctx.userId,
        type: 'expense',
        amountCents: 4100,
        occurredOn: '2029-12-21',
        description: 'Antigo na conta sync',
        source: 'manual',
      })
      .returning();
    await expectAccountSynced(mergeDuplicateTransaction(ctx, legacy!.id, inferred.id));
    expect((await loadTx(inferred.id)).accountId).toBe(defaultId);
    expect((await loadTx(legacy!.id)).deletedAt).toBeNull();
  });
});

describe('createTransfer', () => {
  const base = { amountCents: 5000, occurredOn: '2030-02-05' };

  it('recusa conta pluggy como origem ou destino', async () => {
    await expectAccountSynced(createTransfer(ctx, { ...base, fromAccountId: pluggyId, toAccountId: savingsId }));
    await expectAccountSynced(createTransfer(ctx, { ...base, fromAccountId: savingsId, toAccountId: pluggyId }));
  });

  it('com internalPluggySync é permitido', async () => {
    const transfer = await createTransfer(
      ctx,
      { ...base, fromAccountId: pluggyId, toAccountId: savingsId },
      { internalPluggySync: true },
    );
    expect(transfer.from.accountId).toBe(pluggyId);
  });

  it('entre contas manuais segue funcionando', async () => {
    const transfer = await createTransfer(ctx, { ...base, fromAccountId: defaultId, toAccountId: savingsId });
    expect(transfer.to.accountId).toBe(savingsId);
  });
});

describe('conta padrão', () => {
  it('updateAccount recusa marcar conta pluggy como padrão (409 account_synced)', async () => {
    await expectAccountSynced(updateAccount(ctx, pluggyId, { isDefault: true }));
    const [def] = await db.select().from(financialAccounts).where(eq(financialAccounts.id, defaultId));
    expect(def!.isDefault).toBe(true);
  });
});

describe('API v1 (409 account_synced via apiRoute, não 500)', () => {
  it('POST /lancamentos na conta pluggy ⇒ 409', async () => {
    const res = await lancamentosRoute.POST(
      req('/lancamentos', {
        method: 'POST',
        body: {
          type: 'expense',
          amount: '20.00',
          description: 'Pelo assistente',
          account_id: pluggyId,
          idempotency_key: 'api-pluggy-1',
        },
      }),
      noParams,
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('account_synced');
  });

  it('PATCH /lancamentos/{id} movendo lançamento manual para a conta pluggy ⇒ 409', async () => {
    const manual = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 1111,
      occurredOn: '2030-02-06',
      description: 'Padaria',
      source: 'manual',
      accountId: savingsId,
    });
    const res = await lancamentoRoute.PATCH(
      req(`/lancamentos/${manual.id}`, { method: 'PATCH', body: { account_id: pluggyId } }),
      { params: Promise.resolve({ id: manual.id }) },
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('account_synced');
  });

  it('PATCH /lancamentos/{id} de lançamento pluggy: valor ⇒ 409; categoria ⇒ 200', async () => {
    const imported = await importFromBank(2222);
    const params = { params: Promise.resolve({ id: imported.id }) };
    const denied = await lancamentoRoute.PATCH(
      req(`/lancamentos/${imported.id}`, { method: 'PATCH', body: { amount_cents: 3333 } }),
      params,
    );
    expect(denied.status).toBe(409);

    const ok = await lancamentoRoute.PATCH(
      req(`/lancamentos/${imported.id}`, { method: 'PATCH', body: { category_id: expenseCategoryId } }),
      { params: Promise.resolve({ id: imported.id }) },
    );
    expect(ok.status).toBe(200);
    expect((await loadTx(imported.id)).categoryId).toBe(expenseCategoryId);
  });
});
