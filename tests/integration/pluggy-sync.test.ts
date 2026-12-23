import { randomBytes } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  bills,
  financialAccounts,
  pluggyConnections,
  pluggyCredentials,
  recurringRules,
  transactions,
  users,
  wallets,
} from '@/server/db/schema';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

process.env.PLUGGY_CRED_KEY = randomBytes(32).toString('base64');
process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';

const { createTestWalletContext } = await import('@/server/dal/context');
type WalletContext = import('@/server/dal/context').WalletContext;
type NotificationEvent = import('@/server/dal/context').NotificationEvent;
const { createApiKey } = await import('@/server/dal/apiKeys');
const { getAccount } = await import('@/server/dal/accounts');
const { createCategory } = await import('@/server/dal/categories');
const { createTransaction, softDeleteTransaction } = await import('@/server/dal/transactions');
const { PluggyError } = await import('@/server/dal/pluggyCore');
const {
  linkPluggyAccount,
  loadPluggyCredentials,
  previewLinkPluggyAccount,
  savePluggyCredentials,
  unlinkPluggyAccount,
} = await import('@/server/dal/pluggyConnections');
const { runPluggySync } = await import('@/server/dal/pluggySync');
const { createRecurringRule, materializeDueRecurring, updateRecurringRule } = await import('@/server/dal/recurring');
const { autoPayDueBills, createBill, updateBill } = await import('@/server/dal/bills');
const { setPluggyClientFactoryForTests, PluggyApiError } = await import('@/server/pluggy/client');
type PluggyTransaction = import('@/server/pluggy/client').PluggyTransaction;
type PluggyAccount = import('@/server/pluggy/client').PluggyAccount;
const { setApiRuntimeForTests } = await import('@/server/api/bearer');
const { todayIso } = await import('@/server/api/schemas');
const { addDays } = await import('@/server/import/dedup');
const { setNotificationSchedulerForTests } = await import('@/server/notifications/schedule');
type NotificationSink = import('@/server/notifications/schedule').NotificationSink;
const { buildPushPayload, dedupeNotificationEvents } = await import('@/server/notifications/push');
const syncRoute = await import('@/app/api/v1/sync/route');
const lancamentosRoute = await import('@/app/api/v1/lancamentos/route');
const lancamentoRoute = await import('@/app/api/v1/lancamentos/[id]/route');
const contasRoute = await import('@/app/api/v1/contas/route');

/**
 * Open Finance via Pluggy — Fase B (spec `.omc/specs/spec-openfinance-pluggy.md`):
 * vinculação (prévia/confirmação), `POST /api/v1/sync` e leitura estendida de
 * `GET /api/v1/lancamentos`. A Pluggy é simulada por `setPluggyClientFactoryForTests`.
 */

// ---------------------------------------------------------------------------
// Pluggy falsa
// ---------------------------------------------------------------------------

interface FakeItem {
  owner: string;
  status: string;
  connectorName: string;
  accounts: PluggyAccount[];
}

const fakeItems = new Map<string, FakeItem>();
const fakeTransactions = new Map<string, PluggyTransaction[]>();
let pluggyCalls = 0;
let pluggyDelayMs = 0;

function bankAccount(id: string, balance: number, subtype = 'CHECKING_ACCOUNT'): PluggyAccount {
  return { id, type: 'BANK', subtype, name: `Conta ${id}`, number: '0001', balance, currencyCode: 'BRL' };
}

function bankTx(id: string, date: string, amount: number, type: 'DEBIT' | 'CREDIT', status = 'POSTED'): PluggyTransaction {
  return { id, description: `Banco ${id}`, amount, date: `${date}T00:00:00.000Z`, status, type };
}

const delay = () => (pluggyDelayMs > 0 ? new Promise((r) => setTimeout(r, pluggyDelayMs)) : Promise.resolve());

function installFakePluggy() {
  setPluggyClientFactoryForTests((credentials) => {
    const itemFor = (itemId: string) => {
      const item = fakeItems.get(itemId);
      // A Pluggy só enxerga itens da própria credencial.
      if (!item || item.owner !== credentials.clientId) throw new PluggyApiError('not_found');
      return item;
    };
    return {
      async getItem(itemId) {
        pluggyCalls++;
        await delay();
        const item = itemFor(itemId);
        return { id: itemId, status: item.status, connectorName: item.connectorName };
      },
      async listAccounts(itemId) {
        pluggyCalls++;
        await delay();
        return itemFor(itemId).accounts;
      },
      async listTransactions(accountId, from, to) {
        pluggyCalls++;
        await delay();
        const date = (t: PluggyTransaction) => t.date.slice(0, 10);
        return (fakeTransactions.get(accountId) ?? []).filter((t) => date(t) >= from && date(t) <= to);
      },
      async createConnectToken() {
        return 'connect-token';
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

let db: TestDb;
let ctx: WalletContext;
let walletId = '';
let ownerId = '';
let apiKey = '';
let apiKeyNoSync = '';
let sinks: NotificationSink[] = [];
const today = todayIso();
const cutoff = addDays(today, -5);

const BASE = 'http://localhost/api/v1';
const noParams = { params: Promise.resolve({}) } as { params: Promise<Record<string, never>> };

function req(p: string, init: { method?: string; body?: unknown; key?: string } = {}) {
  return new NextRequest(`${BASE}${p}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${init.key ?? apiKey}`, 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

async function postSync(key = apiKey) {
  const res = await syncRoute.POST(req('/sync', { method: 'POST', key }), noParams);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> & { synced: number; created: number; errors: { connection_id: string; code: string }[] } };
}

async function expectPluggyError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PluggyError);
  expect((error as InstanceType<typeof PluggyError>).code).toBe(code);
}

async function newManualAccount(name: string, extra: Partial<typeof financialAccounts.$inferInsert> = {}) {
  const [row] = await db
    .insert(financialAccounts)
    .values({ walletId, name, type: 'checking', initialBalanceCents: 0, ...extra })
    .returning();
  return row!;
}

/** Libera a janela de 50 min / reivindicação para forçar um novo sync. */
async function resetSyncWindow() {
  await db
    .update(financialAccounts)
    .set({ lastSyncedAt: null, syncClaimedAt: null })
    .where(eq(financialAccounts.walletId, walletId));
}

async function pluggyRows(accountId: string) {
  return db.select().from(transactions).where(and(eq(transactions.accountId, accountId), eq(transactions.source, 'pluggy')));
}

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'Carteira OF' }).returning();
  walletId = wallet!.id;
  const [owner] = await db
    .insert(users)
    .values({ email: 'ana@of.test', name: 'Ana', walletId, role: 'owner' })
    .returning();
  ownerId = owner!.id;
  ctx = createTestWalletContext({ db, walletId, userId: ownerId });
  await db.insert(financialAccounts).values({ walletId, name: 'Dinheiro', type: 'cash', isDefault: false });
  await savePluggyCredentials(db, ownerId, { clientId: 'ana-client', clientSecret: 'ana-secret' });
  apiKey = (
    await createApiKey(ctx, { name: 'Muse', scopes: ['transactions:write', 'transactions:read', 'sync:write', 'accounts:read'] })
  ).plaintext;
  apiKeyNoSync = (await createApiKey(ctx, { name: 'Antiga', scopes: ['transactions:read'] })).plaintext;
  installFakePluggy();
}, 60_000);

beforeEach(() => {
  sinks = [];
  pluggyDelayMs = 0;
  setNotificationSchedulerForTests((sink) => sinks.push(sink));
  setApiRuntimeForTests({
    db,
    invalidBearerLimiter: new InMemoryRateLimiter({ limit: 10, window: '15 m' }),
    keyMinuteLimiter: new InMemoryRateLimiter({ limit: 600, window: '1 m' }),
    keyDayLimiter: new InMemoryRateLimiter({ limit: 2000, window: '1 d' }),
  });
});

afterAll(() => {
  setPluggyClientFactoryForTests(null);
  setNotificationSchedulerForTests(null);
  setApiRuntimeForTests(null);
});

// ---------------------------------------------------------------------------
// Credencial
// ---------------------------------------------------------------------------

describe('credencial Pluggy Passport', () => {
  it('é gravada cifrada (sem o texto) e decifrada só pelo dono', async () => {
    const [row] = await db.select().from(pluggyCredentials).where(eq(pluggyCredentials.userId, ownerId));
    expect(row!.clientIdEnc).not.toContain('ana-client');
    expect(row!.clientSecretEnc).not.toContain('ana-secret');
    expect(await loadPluggyCredentials(db, ownerId)).toEqual({ clientId: 'ana-client', clientSecret: 'ana-secret' });
  });

  it('sem credencial cadastrada ⇒ 409 pluggy_credentials_missing', async () => {
    const [bia] = await db.insert(users).values({ email: 'bia@of.test', walletId, role: 'member' }).returning();
    const account = await newManualAccount('Conta da Bia');
    await expectPluggyError(
      previewLinkPluggyAccount(createTestWalletContext({ db, walletId, userId: bia!.id }), {
        itemId: 'item-x',
        pluggyAccountId: 'acc-x',
        accountId: account.id,
      }),
      'pluggy_credentials_missing',
    );
  });
});

// ---------------------------------------------------------------------------
// Vinculação
// ---------------------------------------------------------------------------

describe('vinculação (prévia e confirmação)', () => {
  let accountId = '';

  beforeAll(async () => {
    fakeItems.set('item-main', {
      owner: 'ana-client',
      status: 'UPDATED',
      connectorName: 'Banco Teste',
      accounts: [bankAccount('acc-main', 1500.0), bankAccount('acc-card', -300, 'CREDIT_CARD')],
    });
    fakeTransactions.set('acc-main', [
      bankTx('t-old', addDays(cutoff, -1), 99.9, 'DEBIT'), // antes do corte: não conta nem importa
      bankTx('t1', addDays(cutoff, 1), 120.5, 'DEBIT'),
      bankTx('t2', addDays(cutoff, 2), 1000, 'CREDIT'),
      bankTx('t3', addDays(cutoff, 3), 30, 'DEBIT'),
      bankTx('t-pending', today, 45, 'DEBIT', 'PENDING'), // PENDING nunca entra
    ]);
    const account = await newManualAccount('Conta corrente', { isDefault: true, initialBalanceCents: 10_000 });
    accountId = account.id;
    // Histórico manual até o corte (fica como está).
    await createTransaction(ctx, { type: 'expense', amountCents: 2_000, occurredOn: addDays(cutoff, -10), description: 'Antigo', source: 'manual', accountId });
    await createTransaction(ctx, { type: 'income', amountCents: 50_000, occurredOn: cutoff, description: 'Salário', source: 'manual', accountId });
  });

  const input = () => ({ itemId: 'item-main', pluggyAccountId: 'acc-main', accountId, cutoffDate: cutoff });

  it('prévia aplica a fórmula da spec e não grava nada', async () => {
    const before = await getAccount(ctx, accountId);
    const preview = await previewLinkPluggyAccount(ctx, input());
    // saldo_no_corte = 150000 − (−12050 + 100000 − 3000) = 65050
    expect(preview.bankBalanceCents).toBe(150_000);
    expect(preview.bankPostedAfterCutoffCents).toBe(-12_050 + 100_000 - 3_000);
    expect(preview.bankBalanceAtCutoffCents).toBe(65_050);
    // Σ app até o corte = −2000 + 50000 = 48000 ⇒ novo inicial = 65050 − 48000
    expect(preview.ledgerUntilCutoffCents).toBe(48_000);
    expect(preview.newInitialBalanceCents).toBe(17_050);
    expect(preview.syncStartsOn).toBe(addDays(cutoff, 1));
    expect(preview.warnings.wasDefaultAccount).toBe(true);
    expect(preview.canConfirm).toBe(true);
    const after = await getAccount(ctx, accountId);
    expect(after).toMatchObject({ provider: 'manual', initialBalanceCents: before!.initialBalanceCents, isDefault: true });
    expect(await db.select().from(pluggyConnections)).toHaveLength(0);
  });

  it('data de corte padrão é ontem; hoje ou futuro ⇒ 422', async () => {
    const preview = await previewLinkPluggyAccount(ctx, { ...input(), cutoffDate: undefined });
    expect(preview.cutoffDate).toBe(addDays(today, -1));
    await expectPluggyError(previewLinkPluggyAccount(ctx, { ...input(), cutoffDate: today }), 'pluggy_invalid_cutoff');
  });

  it('cartão de crédito da Pluggy ⇒ 422 pluggy_account_unsupported', async () => {
    await expectPluggyError(
      previewLinkPluggyAccount(ctx, { ...input(), pluggyAccountId: 'acc-card' }),
      'pluggy_account_unsupported',
    );
  });

  it('item de outra credencial ⇒ 404 (a Pluggy não mostra)', async () => {
    fakeItems.set('item-alheio', { owner: 'outro-client', status: 'UPDATED', connectorName: 'X', accounts: [bankAccount('acc-alheio', 1)] });
    await expectPluggyError(
      previewLinkPluggyAccount(ctx, { ...input(), itemId: 'item-alheio', pluggyAccountId: 'acc-alheio' }),
      'pluggy_account_not_found',
    );
  });

  it('BLOQUEIA com recorrência ativa ou débito automático na conta, até mover/desativar', async () => {
    const [rule] = await db
      .insert(recurringRules)
      .values({
        walletId,
        createdByUserId: ownerId,
        accountId,
        type: 'expense',
        amountCents: 5_000,
        description: 'Academia',
        frequency: 'monthly',
        startDate: addDays(today, 3),
        nextOccurrence: addDays(today, 3),
      })
      .returning();
    const [bill] = await db
      .insert(bills)
      .values({ walletId, createdByUserId: ownerId, accountId, description: 'Luz', amountCents: 9_000, dueDate: addDays(today, 4), autoPay: true })
      .returning();

    const preview = await previewLinkPluggyAccount(ctx, input());
    expect(preview.canConfirm).toBe(false);
    expect(preview.blockers.recurringRules.map((r) => r.id)).toEqual([rule!.id]);
    expect(preview.blockers.autoPayBills.map((b) => b.id)).toEqual([bill!.id]);
    await expectPluggyError(
      linkPluggyAccount(ctx, { ...input(), expectedNewInitialBalanceCents: preview.newInitialBalanceCents }),
      'pluggy_link_blocked',
    );
    expect((await getAccount(ctx, accountId))!.provider).toBe('manual');

    await db.update(recurringRules).set({ active: false }).where(eq(recurringRules.id, rule!.id));
    await db.update(bills).set({ autoPay: false }).where(eq(bills.id, bill!.id));
    expect((await previewLinkPluggyAccount(ctx, input())).canConfirm).toBe(true);
  });

  it('lançamento manual depois do corte bloqueia e é apontado se casar com o banco', async () => {
    const manual = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 12_050,
      occurredOn: addDays(cutoff, 2),
      description: 'Anotei antes',
      source: 'manual',
      accountId,
    });
    const preview = await previewLinkPluggyAccount(ctx, input());
    expect(preview.canConfirm).toBe(false);
    expect(preview.postCutoffTransactions).toEqual([
      expect.objectContaining({ id: manual.id, matchesBankTransaction: true }),
    ]);
    await expectPluggyError(
      linkPluggyAccount(ctx, { ...input(), expectedNewInitialBalanceCents: preview.newInitialBalanceCents }),
      'pluggy_link_blocked',
    );
    await softDeleteTransaction(ctx, manual.id);
  });

  it('valor diferente do mostrado na prévia ⇒ 409 pluggy_preview_stale', async () => {
    await expectPluggyError(
      linkPluggyAccount(ctx, { ...input(), expectedNewInitialBalanceCents: 1 }),
      'pluggy_preview_stale',
    );
  });

  it('AC6/AC10: confirma — saldo do app = saldo do banco no corte, sync começa no corte+1, nunca padrão', async () => {
    const preview = await previewLinkPluggyAccount(ctx, input());
    const result = await linkPluggyAccount(ctx, { ...input(), expectedNewInitialBalanceCents: preview.newInitialBalanceCents });
    expect(result).toMatchObject({ newInitialBalanceCents: 17_050, syncStartsOn: addDays(cutoff, 1) });

    const account = await getAccount(ctx, accountId);
    expect(account).toMatchObject({
      provider: 'pluggy',
      isDefault: false,
      pluggyItemId: 'item-main',
      pluggyAccountId: 'acc-main',
      pluggySyncStartedOn: addDays(cutoff, 1),
      initialBalanceCents: 17_050,
      lastSyncedAt: null,
    });
    expect(account!.balanceCents).toBe(preview.bankBalanceAtCutoffCents);
    const [conn] = await db.select().from(pluggyConnections).where(eq(pluggyConnections.id, result.connectionId));
    expect(conn).toMatchObject({ walletId, userId: ownerId, itemId: 'item-main', status: 'active', institutionName: 'Banco Teste' });
  });

  it('GET /contas expõe provider/sync_status para o Muse detectar a conta conectada', async () => {
    const res = await contasRoute.GET(req('/contas'), noParams);
    const body = (await res.json()) as { data: { id: string; provider: string; sync_status: unknown; last_synced_at: unknown }[] };
    expect(body.data.find((a) => a.id === accountId)).toMatchObject({ provider: 'pluggy', sync_status: null, last_synced_at: null });
  });

  it('conta já sincronizada ⇒ 409', async () => {
    await expectPluggyError(previewLinkPluggyAccount(ctx, input()), 'pluggy_account_already_linked');
    const other = await newManualAccount('Outra corrente');
    await expectPluggyError(
      previewLinkPluggyAccount(ctx, { ...input(), accountId: other.id }),
      'pluggy_account_already_linked',
    );
  });

  // -------------------------------------------------------------------------
  // Sync
  // -------------------------------------------------------------------------

  describe('POST /api/v1/sync', () => {
    it('exige o escopo sync:write (chave antiga sem o escopo ⇒ 403)', async () => {
      const { status, body } = await postSync(apiKeyNoSync);
      expect(status).toBe(403);
      expect((body as unknown as { error: { code: string } }).error.code).toBe('forbidden');
    });

    it('AC2: importa só POSTED desde o corte+1, sem categoria, api_key_id NULL, UM evento agrupado', async () => {
      const { status, body } = await postSync();
      expect(status).toBe(200);
      expect(body).toEqual({ synced: 1, created: 3, errors: [] });

      const rows = await pluggyRows(accountId);
      expect(rows.map((r) => r.externalId).sort()).toEqual(['t1', 't2', 't3']);
      for (const row of rows) {
        expect(row).toMatchObject({ source: 'pluggy', categoryId: null, apiKeyId: null, deletedAt: null });
        expect(row.amountCents).toBeGreaterThan(0);
      }
      expect(rows.find((r) => r.externalId === 't1')).toMatchObject({ type: 'expense', amountCents: 12_050, occurredOn: addDays(cutoff, 1) });
      expect(rows.find((r) => r.externalId === 't2')).toMatchObject({ type: 'income', amountCents: 100_000 });

      // Saldo do app = saldo atual do banco (PENDING fica de fora).
      const account = await getAccount(ctx, accountId);
      expect(account!.balanceCents).toBe(150_000);
      expect(account).toMatchObject({ syncStatus: 'ok', syncClaimedAt: null, bankBalanceCents: 150_000 });
      expect(account!.lastSyncedAt).not.toBeNull();

      const events = sinks.flatMap((s) => s.events ?? []);
      expect(events.filter((e) => e.kind === 'transaction')).toHaveLength(0);
      expect(events).toEqual([{ kind: 'pluggy_sync_batch', walletId, createdCount: 3, errorCount: 0 }]);
    });

    it('AC1: segunda chamada seguida não cria nada (janela de 50 min) e nem chama a Pluggy', async () => {
      const callsBefore = pluggyCalls;
      const { body } = await postSync();
      expect(body).toEqual({ synced: 0, created: 0, errors: [] });
      expect(pluggyCalls).toBe(callsBefore);
      expect(sinks.flatMap((s) => s.events ?? [])).toHaveLength(0);
    });

    it('AC1: mesmo forçando um novo sync, transação já importada não duplica', async () => {
      await resetSyncWindow();
      const { body } = await postSync();
      expect(body).toEqual({ synced: 1, created: 0, errors: [] });
      expect(await pluggyRows(accountId)).toHaveLength(3);
    });

    it('PENDING que vira POSTED entra no sync seguinte', async () => {
      fakeTransactions.get('acc-main')!.push(bankTx('t-pending-posted', today, 45, 'DEBIT'));
      await resetSyncWindow();
      const { body } = await postSync();
      expect(body.created).toBe(1);
    });

    it('AC5: lançamento importado apagado pelo usuário não reaparece', async () => {
      const [t3] = (await pluggyRows(accountId)).filter((r) => r.externalId === 't3');
      await softDeleteTransaction(ctx, t3!.id);
      await resetSyncWindow();
      const { body } = await postSync();
      expect(body.created).toBe(0);
      const rows = (await pluggyRows(accountId)).filter((r) => r.externalId === 't3');
      expect(rows).toHaveLength(1);
      expect(rows[0]!.deletedAt).not.toBeNull();
    });

    it('AC9: duas chamadas quase simultâneas — só uma sincroniza, sem duplicar', async () => {
      fakeTransactions.get('acc-main')!.push(bankTx('t-concurrent', today, 7, 'DEBIT'));
      await resetSyncWindow();
      pluggyDelayMs = 20;
      const [a, b] = await Promise.all([postSync(), postSync()]);
      const results = [a.body, b.body].sort((x, y) => y.synced - x.synced);
      expect(results[0]).toEqual({ synced: 1, created: 1, errors: [] });
      expect(results[1]).toEqual({ synced: 0, created: 0, errors: [] });
      expect((await pluggyRows(accountId)).filter((r) => r.externalId === 't-concurrent')).toHaveLength(1);
    });

    it('reivindicação vencida (>10 min, sync que morreu no meio) é retomada', async () => {
      await db
        .update(financialAccounts)
        .set({ lastSyncedAt: null, syncClaimedAt: new Date(Date.now() - 11 * 60_000) })
        .where(eq(financialAccounts.id, accountId));
      expect((await postSync()).body.synced).toBe(1);
      await db
        .update(financialAccounts)
        .set({ lastSyncedAt: null, syncClaimedAt: new Date(Date.now() - 60_000) })
        .where(eq(financialAccounts.id, accountId));
      expect((await postSync()).body.synced).toBe(0);
    });

    it('AC4/needs_review: categorizar via PATCH funciona e tira da lista de revisão', async () => {
      const category = await createCategory(ctx, { name: 'Mercado OF', kind: 'expense' });
      const list = async () => {
        const res = await lancamentosRoute.GET(req('/lancamentos?needs_review=true&limit=100'), noParams);
        return ((await res.json()) as { data: { id: string; source: string; category: unknown }[] }).data;
      };
      const pending = await list();
      expect(pending.length).toBeGreaterThan(0);
      expect(pending.every((t) => t.source === 'pluggy' && t.category === null)).toBe(true);
      const target = (await pluggyRows(accountId)).find((r) => r.externalId === 't1')!;

      const res = await lancamentoRoute.PATCH(
        req(`/lancamentos/${target.id}`, { method: 'PATCH', body: { category_id: category.id, description: 'Supermercado' } }),
        { params: Promise.resolve({ id: target.id }) },
      );
      expect(res.status).toBe(200);
      expect((await list()).some((t) => t.id === target.id)).toBe(false);

      const notPending = await lancamentosRoute.GET(req('/lancamentos?needs_review=false&source=pluggy&limit=100'), noParams);
      const ids = ((await notPending.json()) as { data: { id: string }[] }).data.map((t) => t.id);
      expect(ids).toContain(target.id);
    });

    it('AC3 (API v1): PATCH do valor de lançamento importado ⇒ 409 account_synced', async () => {
      const target = (await pluggyRows(accountId)).find((r) => r.externalId === 't2')!;
      const res = await lancamentoRoute.PATCH(
        req(`/lancamentos/${target.id}`, { method: 'PATCH', body: { amount_cents: 1 } }),
        { params: Promise.resolve({ id: target.id }) },
      );
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('account_synced');
    });
  });

  describe('trava de conta sincronizada em recorrências e débito automático (B1)', () => {
    it('criar/mover recorrência para conta sincronizada ⇒ 409 account_synced', async () => {
      const base = {
        type: 'expense' as const,
        amountCents: 1_000,
        description: 'Streaming',
        frequency: 'monthly' as const,
        startDate: addDays(today, 10),
      };
      await expectPluggyError(createRecurringRule(ctx, { ...base, accountId }), 'account_synced');
      const manual = await newManualAccount('Manual B1 recorrência');
      const rule = await createRecurringRule(ctx, { ...base, accountId: manual.id });
      await expectPluggyError(updateRecurringRule(ctx, rule.id, { accountId }), 'account_synced');
      // Editar outros campos de uma regra em conta manual segue normal.
      expect((await updateRecurringRule(ctx, rule.id, { amountCents: 1_500 })).amountCents).toBe(1_500);
    });

    it('criar/mover conta a pagar com débito automático para conta sincronizada ⇒ 409 account_synced', async () => {
      const base = { description: 'Internet', amountCents: 10_000, dueDate: addDays(today, 10) };
      await expectPluggyError(createBill(ctx, { ...base, accountId, autoPay: true }), 'account_synced');
      // Sem débito automático, a conta sincronizada pode ser a sugerida para a baixa manual.
      const plain = await createBill(ctx, { ...base, accountId });
      await expectPluggyError(updateBill(ctx, plain.id, { autoPay: true }), 'account_synced');
      const manual = await newManualAccount('Manual B1 conta');
      const auto = await createBill(ctx, { ...base, accountId: manual.id, autoPay: true });
      await expectPluggyError(updateBill(ctx, auto.id, { accountId }), 'account_synced');
      await db.update(bills).set({ status: 'canceled' }).where(inArray(bills.id, [plain.id, auto.id]));
    });

    it('regra/débito automático legado em conta sincronizada é pulado sem derrubar o resto da carteira', async () => {
      const manual = await newManualAccount('Manual B1 cron');
      // Dados legados (a conta virou sincronizada depois): direto no banco, sem a trava.
      const [synced, ok] = await db
        .insert(recurringRules)
        .values([
          { walletId, createdByUserId: ownerId, accountId, type: 'expense', amountCents: 700, description: 'Legada', frequency: 'monthly', startDate: today, nextOccurrence: today },
          { walletId, createdByUserId: ownerId, accountId: manual.id, type: 'expense', amountCents: 800, description: 'Boa', frequency: 'monthly', startDate: today, nextOccurrence: today },
        ])
        .returning();
      const [syncedBill, okBill] = await db
        .insert(bills)
        .values([
          { walletId, createdByUserId: ownerId, accountId, description: 'Legada auto', amountCents: 900, dueDate: today, autoPay: true },
          { walletId, createdByUserId: ownerId, accountId: manual.id, description: 'Boa auto', amountCents: 600, dueDate: today, autoPay: true },
        ])
        .returning();

      const result = await materializeDueRecurring(ctx, { today });
      expect(result.created).toBe(1);
      expect(result.autoPaid).toBe(1);

      const rules = await db.select().from(recurringRules).where(inArray(recurringRules.id, [synced!.id, ok!.id]));
      // A regra pulada NÃO avança (nenhuma ocorrência perdida); a boa avança.
      expect(rules.find((r) => r.id === synced!.id)!.nextOccurrence).toBe(today);
      expect(rules.find((r) => r.id === ok!.id)!.nextOccurrence > today).toBe(true);
      const billRows = await db.select().from(bills).where(inArray(bills.id, [syncedBill!.id, okBill!.id]));
      expect(billRows.find((b) => b.id === syncedBill!.id)!.status).toBe('pending');
      expect(billRows.find((b) => b.id === okBill!.id)!.status).toBe('paid');
      // Nada entrou na conta sincronizada fora do sync.
      const manualOnSynced = await db
        .select({ id: transactions.id })
        .from(transactions)
        .where(and(eq(transactions.accountId, accountId), inArray(transactions.source, ['recurring', 'whatsapp'])));
      expect(manualOnSynced).toHaveLength(0);

      expect((await autoPayDueBills(ctx, today)).paid).toBe(0);
      await db.update(recurringRules).set({ active: false }).where(eq(recurringRules.id, synced!.id));
      await db.update(bills).set({ status: 'canceled' }).where(eq(bills.id, syncedBill!.id));
    });
  });

  describe('várias conexões', () => {
    let savingsLinkedId = '';
    let brokenId = '';

    beforeAll(async () => {
      // Segunda conexão (poupança em outro banco) e uma terceira com login expirado.
      fakeItems.set('item-savings', {
        owner: 'ana-client',
        status: 'UPDATED',
        connectorName: 'Banco Dois',
        accounts: [bankAccount('acc-sav', 500, 'SAVINGS_ACCOUNT')],
      });
      fakeTransactions.set('acc-sav', [bankTx('s-in', addDays(cutoff, 2), 250, 'CREDIT')]);
      fakeItems.set('item-broken', {
        owner: 'ana-client',
        status: 'UPDATED',
        connectorName: 'Banco Três',
        accounts: [bankAccount('acc-broken', 10)],
      });
      fakeTransactions.set('acc-broken', []);
      // Débito de 250 na conta principal: par de transferência com o crédito da poupança.
      fakeTransactions.get('acc-main')!.push(bankTx('m-out', addDays(cutoff, 3), 250, 'DEBIT'));

      const sav = await newManualAccount('Poupança OF', { type: 'savings' });
      savingsLinkedId = sav.id;
      const savInput = { itemId: 'item-savings', pluggyAccountId: 'acc-sav', accountId: sav.id, cutoffDate: cutoff };
      const p1 = await previewLinkPluggyAccount(ctx, savInput);
      await linkPluggyAccount(ctx, { ...savInput, expectedNewInitialBalanceCents: p1.newInitialBalanceCents });

      const broken = await newManualAccount('Conta quebrada');
      brokenId = broken.id;
      const brInput = { itemId: 'item-broken', pluggyAccountId: 'acc-broken', accountId: broken.id, cutoffDate: cutoff };
      const p2 = await previewLinkPluggyAccount(ctx, brInput);
      await linkPluggyAccount(ctx, { ...brInput, expectedNewInitialBalanceCents: p2.newInitialBalanceCents });
      fakeItems.get('item-broken')!.status = 'LOGIN_ERROR';
      await resetSyncWindow();
    });

    it('AC8: login_required numa conexão não impede as demais; marca status e notifica uma vez', async () => {
      const { body } = await postSync();
      const brokenConn = (await db.select().from(pluggyConnections).where(eq(pluggyConnections.itemId, 'item-broken')))[0]!;
      expect(body.synced).toBe(2);
      expect(body.errors).toEqual([{ connection_id: brokenConn.id, code: 'login_required' }]);
      expect(body.created).toBe(2); // m-out + s-in

      const broken = await getAccount(ctx, brokenId);
      expect(broken).toMatchObject({ syncStatus: 'login_required', syncClaimedAt: null, lastSyncedAt: null });
      expect(broken!.syncError).toBeTruthy();
      expect((await getAccount(ctx, savingsLinkedId))!.syncStatus).toBe('ok');

      const events = sinks.flatMap((s) => s.events ?? []);
      expect(events).toEqual([{ kind: 'pluggy_sync_batch', walletId, createdCount: 2, errorCount: 1 }]);
    });

    it('mesmo erro de novo não gera outro push (só mudança de estado notifica)', async () => {
      const { body } = await postSync();
      expect(body.errors).toHaveLength(1);
      expect(sinks.flatMap((s) => s.events ?? [])).toHaveLength(0);
    });

    it('marca o par de transferência entre contas sincronizadas da carteira (nos dois lados)', async () => {
      const [out] = (await pluggyRows(accountId)).filter((r) => r.externalId === 'm-out');
      const [inn] = await pluggyRows(savingsLinkedId);
      expect(out!.transferPairCandidateId).toBe(inn!.id);
      expect(inn!.transferPairCandidateId).toBe(out!.id);
      expect(out!.type).toBe('expense');
      expect(inn!.type).toBe('income');
    });

    it('AC11: limite de 5 conexões ativas por usuário (a 6ª ⇒ 409); a mesma conexão não conta', async () => {
      // Já há 3 ativas; completa 5 com conexões de outra carteira do mesmo usuário.
      const [otherWallet] = await db.insert(wallets).values({ name: 'Condomínio' }).returning();
      await db.insert(pluggyConnections).values([
        { walletId: otherWallet!.id, userId: ownerId, itemId: 'cond-1' },
        { walletId: otherWallet!.id, userId: ownerId, itemId: 'cond-2' },
      ]);
      fakeItems.set('item-sixth', { owner: 'ana-client', status: 'UPDATED', connectorName: 'Seis', accounts: [bankAccount('acc-6', 1)] });
      const sixth = await newManualAccount('Sexta');
      await expectPluggyError(
        previewLinkPluggyAccount(ctx, { itemId: 'item-sixth', pluggyAccountId: 'acc-6', accountId: sixth.id, cutoffDate: cutoff }),
        'pluggy_connection_limit',
      );
      // Outra conta do MESMO item já conectado não abre conexão nova ⇒ permitido.
      fakeItems.get('item-savings')!.accounts.push(bankAccount('acc-sav-2', 0, 'SAVINGS_ACCOUNT'));
      fakeTransactions.set('acc-sav-2', []);
      const preview = await previewLinkPluggyAccount(ctx, {
        itemId: 'item-savings',
        pluggyAccountId: 'acc-sav-2',
        accountId: sixth.id,
        cutoffDate: cutoff,
      });
      expect(preview.canConfirm).toBe(true);
    });

    it('desvincular volta a conta para manual e libera a vaga da conexão', async () => {
      await unlinkPluggyAccount(ctx, brokenId);
      const account = await getAccount(ctx, brokenId);
      expect(account).toMatchObject({ provider: 'manual', pluggyItemId: null, pluggyAccountId: null, syncStatus: null });
      const [conn] = await db.select().from(pluggyConnections).where(eq(pluggyConnections.itemId, 'item-broken'));
      expect(conn!.status).toBe('disconnected');
      // Conexão desligada não é mais sincronizada.
      await resetSyncWindow();
      const { body } = await postSync();
      expect(body.errors).toEqual([]);
      // Vaga liberada: a 6ª conexão agora passa no limite.
      const sixth = await newManualAccount('Sexta bis');
      const preview = await previewLinkPluggyAccount(ctx, {
        itemId: 'item-sixth',
        pluggyAccountId: 'acc-6',
        accountId: sixth.id,
        cutoffDate: cutoff,
      });
      expect(preview.accountId).toBe(sixth.id);
      await expectPluggyError(unlinkPluggyAccount(ctx, brokenId), 'pluggy_account_not_linked');
    });

    it('A1: revincular com corte anterior ao último import não exige apagar os já importados nem perde saldo', async () => {
      // `s-in` (cutoff+2) já foi importado na vinculação anterior.
      expect((await pluggyRows(savingsLinkedId)).map((r) => r.externalId)).toEqual(['s-in']);
      await unlinkPluggyAccount(ctx, savingsLinkedId);

      const earlier = addDays(cutoff, -1);
      const relink = { itemId: 'item-savings', pluggyAccountId: 'acc-sav', accountId: savingsLinkedId, cutoffDate: earlier };

      // Lançamento `pluggy` que o banco NÃO reporta mais continua bloqueando.
      const [ghost] = await db
        .insert(transactions)
        .values({ walletId, accountId: savingsLinkedId, createdByUserId: ownerId, type: 'expense', amountCents: 100, occurredOn: addDays(cutoff, 1), description: 'Sumiu do banco', source: 'pluggy', externalId: 's-ghost' })
        .returning();
      const blocked = await previewLinkPluggyAccount(ctx, relink);
      expect(blocked.canConfirm).toBe(false);
      expect(blocked.postCutoffTransactions.map((t) => t.id)).toEqual([ghost!.id]);
      await softDeleteTransaction(ctx, ghost!.id);

      const preview = await previewLinkPluggyAccount(ctx, relink);
      expect(preview.canConfirm).toBe(true);
      expect(preview.postCutoffTransactions).toEqual([]);
      await linkPluggyAccount(ctx, { ...relink, expectedNewInitialBalanceCents: preview.newInitialBalanceCents });

      await resetSyncWindow();
      await postSync();
      const rows = await pluggyRows(savingsLinkedId);
      expect(rows.filter((r) => r.externalId === 's-in' && r.deletedAt === null)).toHaveLength(1);
      // Saldo do app fecha com o saldo do banco (R$ 500,00).
      expect((await getAccount(ctx, savingsLinkedId))!.balanceCents).toBe(50_000);
    });

    it('falha inesperada da Pluggy vira erro "unavailable" sem derrubar a resposta', async () => {
      setPluggyClientFactoryForTests(() => ({
        getItem: () => Promise.reject(new PluggyApiError('unavailable')),
        listAccounts: () => Promise.reject(new PluggyApiError('unavailable')),
        listTransactions: () => Promise.reject(new PluggyApiError('unavailable')),
        createConnectToken: () => Promise.reject(new PluggyApiError('unavailable')),
      }));
      try {
        await resetSyncWindow();
        const { status, body } = await postSync();
        expect(status).toBe(200);
        expect(body.synced).toBe(0);
        expect(body.errors.every((e) => e.code === 'unavailable')).toBe(true);
        const rows = await db
          .select({ claimed: financialAccounts.syncClaimedAt })
          .from(financialAccounts)
          .where(and(eq(financialAccounts.walletId, walletId), eq(financialAccounts.provider, 'pluggy')));
        expect(rows.every((r) => r.claimed === null)).toBe(true);
      } finally {
        installFakePluggy();
      }
    });

    it('só sincroniza conexões da carteira da chave', async () => {
      const calls = pluggyCalls;
      await runPluggySync(createTestWalletContext({ db, walletId: (await db.insert(wallets).values({ name: 'Vazia' }).returning())[0]!.id, userId: ownerId }));
      expect(pluggyCalls).toBe(calls);
    });
  });
});

// ---------------------------------------------------------------------------
// GET /api/v1/lancamentos — paginação por cursor
// ---------------------------------------------------------------------------

describe('GET /api/v1/lancamentos com cursor (AC7)', () => {
  let pageAccountId = '';
  const ids: string[] = [];

  beforeAll(async () => {
    const account = await newManualAccount('Paginada', { provider: 'pluggy', pluggyItemId: 'item-page', pluggyAccountId: 'acc-page' });
    pageAccountId = account.id;
    // Mesma data e MESMO created_at: só o id desempata.
    const sameInstant = new Date('2030-06-01T12:00:00.123Z');
    const rows = await db
      .insert(transactions)
      .values(
        Array.from({ length: 7 }, (_, i) => ({
          walletId,
          accountId: pageAccountId,
          createdByUserId: ownerId,
          type: 'expense' as const,
          amountCents: 100 + i,
          occurredOn: i < 5 ? '2030-06-01' : '2030-05-31',
          description: `Página ${i}`,
          source: 'pluggy' as const,
          externalId: `page-${i}`,
          createdAt: sameInstant,
        })),
      )
      .returning({ id: transactions.id });
    ids.push(...rows.map((r) => r.id));
  });

  async function page(query: string) {
    const res = await lancamentosRoute.GET(req(`/lancamentos?${query}`), noParams);
    expect(res.status).toBe(200);
    return (await res.json()) as { data: { id: string }[]; count: number; next_cursor: string | null };
  }

  it('percorre todas as páginas sem pular nem duplicar', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = `account_id=${pageAccountId}&source=pluggy&needs_review=true&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const body = await page(q);
      seen.push(...body.data.map((t) => t.id));
      cursor = body.next_cursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(4);
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it('ordem determinística: data desc, depois id desc (empate de created_at)', async () => {
    const body = await page(`account_id=${pageAccountId}&limit=100`);
    const rows = await db
      .select({ id: transactions.id, occurredOn: transactions.occurredOn })
      .from(transactions)
      .where(inArray(transactions.id, ids));
    const expected = [...rows]
      .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      .map((r) => r.id);
    expect(body.data.map((t) => t.id)).toEqual(expected);
    expect(body.next_cursor).toBeNull();
  });

  it('cursor inválido ⇒ 400 invalid_cursor; needs_review inválido ⇒ 400', async () => {
    const bad = await lancamentosRoute.GET(req('/lancamentos?cursor=nao-e-cursor'), noParams);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('invalid_cursor');
    const badBool = await lancamentosRoute.GET(req('/lancamentos?needs_review=sim'), noParams);
    expect(badBool.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// Notificação agrupada
// ---------------------------------------------------------------------------

describe('pluggy_sync_batch (push)', () => {
  const batch = (createdCount: number, errorCount: number): NotificationEvent => ({
    kind: 'pluggy_sync_batch',
    walletId: 'w1',
    createdCount,
    errorCount,
  });

  it('texto só com contadores (nada do extrato)', () => {
    expect(buildPushPayload(batch(3, 0), new Map())).toEqual({
      title: 'Extrato do banco',
      body: '3 lançamentos importados do banco para revisar',
      url: '/lancamentos',
    });
    expect(buildPushPayload(batch(1, 1), new Map())!.body).toBe(
      '1 lançamento importado do banco para revisar\n1 conexão com o banco precisa de atenção',
    );
    expect(buildPushPayload(batch(0, 2), new Map())!.url).toBe('/contas');
    expect(buildPushPayload(batch(0, 0), new Map())).toBeNull();
  });

  it('vários eventos da mesma carteira viram um só (somando)', () => {
    const merged = dedupeNotificationEvents([batch(2, 0), batch(1, 1), { ...batch(5, 0), walletId: 'w2' }]);
    expect(merged).toEqual([batch(3, 1), { ...batch(5, 0), walletId: 'w2' }]);
  });
});
