import { and, eq, sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bills, categories, financialAccounts, pushSubscriptions, transactions, users, wallets } from '@/server/db/schema';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';
import { buildFormData } from '../helpers/action-context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

/**
 * Notificações push (plano `.omc/plans/ralplan-notificacoes-push.md`,
 * Verification Steps 3–4): o DAL registra eventos no coletor `ctx.events`
 * (sem I/O), os pontos de entrada criam o coletor e agendam o envio, e
 * `flushNotificationEvents` resolve destinatários/poda inscrições mortas.
 * Critérios de não-duplicação e de não-notificar-rollback cobertos aqui.
 */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

const { createTestWalletContext, registerSessionUserResolver } = await import('@/server/dal/context');
type WalletContext = import('@/server/dal/context').WalletContext;
type NotificationEvent = import('@/server/dal/context').NotificationEvent;
const { createTransaction, createTransfer, softDeleteTransaction, updateTransaction } = await import(
  '@/server/dal/transactions'
);
const { createBill, createRecurringBill, markBillStatus } = await import('@/server/dal/bills');
const { createRecurringRule, materializeDueRecurring } = await import('@/server/dal/recurring');
const { createApiKey } = await import('@/server/dal/apiKeys');
const { setApiRuntimeForTests } = await import('@/server/api/bearer');
const { setNotificationSchedulerForTests } = await import('@/server/notifications/schedule');
type NotificationSink = import('@/server/notifications/schedule').NotificationSink;
const { buildPushPayload, dedupeNotificationEvents, flushNotificationEvents, setPushRuntimeForTests } = await import(
  '@/server/notifications/push'
);
type PushTransport = import('@/server/notifications/push').PushTransport;
const lancamentosRoute = await import('@/app/api/v1/lancamentos/route');
const lancamentoRoute = await import('@/app/api/v1/lancamentos/[id]/route');
const billRoute = await import('@/app/api/v1/bills/[id]/route');
const cronRoute = await import('@/app/api/cron/recorrentes/route');

const w = { walletId: '', ownerId: '', memberId: '', accountId: '', otherAccountId: '', incomeCategoryId: '' };
const w2 = { walletId: '', ownerId: '', accountId: '' };
let apiKey = '';

/** Coletores criados pelos pontos de entrada (via `setNotificationSchedulerForTests`). */
let sinks: NotificationSink[] = [];

function collectingCtx(overrides: Partial<WalletContext> = {}): WalletContext & { events: NotificationEvent[] } {
  return {
    ...createTestWalletContext({ db: testDb, walletId: w.walletId, userId: w.ownerId }),
    events: [],
    ...overrides,
  } as WalletContext & { events: NotificationEvent[] };
}

function allSinkEvents(): NotificationEvent[] {
  return sinks.flatMap((s) => s.events ?? []);
}

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  testDb = await createMigratedTestDb();

  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira push' }).returning();
  w.walletId = wallet!.id;
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@push.test', name: 'Diego', walletId: w.walletId, role: 'owner' })
    .returning();
  const [member] = await testDb
    .insert(users)
    .values({ email: 'member@push.test', name: 'Débora', walletId: w.walletId, role: 'member' })
    .returning();
  w.ownerId = owner!.id;
  w.memberId = member!.id;
  const [acc] = await testDb
    .insert(financialAccounts)
    .values({ walletId: w.walletId, name: 'Conta push', type: 'checking', isDefault: true })
    .returning();
  const [acc2] = await testDb
    .insert(financialAccounts)
    .values({ walletId: w.walletId, name: 'Poupança push', type: 'savings' })
    .returning();
  w.accountId = acc!.id;
  w.otherAccountId = acc2!.id;
  const [incomeCat] = await testDb
    .insert(categories)
    .values({ walletId: w.walletId, name: 'Freela', nameNormalized: 'freela', kind: 'income' })
    .returning();
  w.incomeCategoryId = incomeCat!.id;

  const [wallet2] = await testDb.insert(wallets).values({ name: 'Outra carteira push' }).returning();
  w2.walletId = wallet2!.id;
  const [owner2] = await testDb
    .insert(users)
    .values({ email: 'owner2@push.test', name: 'Zé', walletId: w2.walletId, role: 'owner' })
    .returning();
  w2.ownerId = owner2!.id;
  const [acc3] = await testDb
    .insert(financialAccounts)
    .values({ walletId: w2.walletId, name: 'Conta W2', type: 'checking', isDefault: true })
    .returning();
  w2.accountId = acc3!.id;

  const ownerCtx = createTestWalletContext({ db: testDb, walletId: w.walletId, userId: w.ownerId });
  apiKey = (
    await createApiKey(ownerCtx, {
      name: 'Assistente push',
      scopes: ['transactions:write', 'transactions:read', 'bills:write', 'bills:read'],
    })
  ).plaintext;

  registerSessionUserResolver(async () => w.ownerId);

  // Simula uma falha DENTRO da transação de `markBillStatus`, depois que o
  // lançamento da baixa já foi inserido (mesma transação): o UPDATE da conta
  // para `paid` aborta ⇒ rollback de tudo.
  await testDb.execute(sql`
    create function fail_paid_update() returns trigger language plpgsql as $$
    begin
      if new.status = 'paid' and new.description = 'FALHA-ROLLBACK' then
        raise exception 'falha simulada';
      end if;
      return new;
    end $$;
  `);
  await testDb.execute(sql`
    create trigger bills_fail_paid before update on bills
    for each row execute function fail_paid_update();
  `);
}, 60_000);

beforeEach(() => {
  sinks = [];
  setNotificationSchedulerForTests((sink) => sinks.push(sink));
  setApiRuntimeForTests({
    db: testDb,
    invalidBearerLimiter: new InMemoryRateLimiter({ limit: 10, window: '15 m' }),
    keyMinuteLimiter: new InMemoryRateLimiter({ limit: 60, window: '1 m' }),
    keyDayLimiter: new InMemoryRateLimiter({ limit: 2000, window: '1 d' }),
  });
});

afterAll(() => {
  setNotificationSchedulerForTests(null);
  setApiRuntimeForTests(null);
  setPushRuntimeForTests(null);
});

// ---------------------------------------------------------------------------
// DAL: registro de eventos
// ---------------------------------------------------------------------------

describe('DAL — registro de eventos de lançamento', () => {
  it('criar/editar/excluir lançamento ⇒ 1 evento cada, com ação distinta', async () => {
    const ctx = collectingCtx();
    const created = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 4500,
      occurredOn: '2030-01-10',
      description: 'Mercado',
      source: 'manual',
      accountId: w.accountId,
    });
    expect(ctx.events).toEqual([
      {
        kind: 'transaction',
        action: 'created',
        walletId: w.walletId,
        actorId: w.ownerId,
        transactionId: created.id,
        type: 'expense',
        amountCents: 4500,
        description: 'Mercado',
      },
    ]);

    const memberCtx = collectingCtx({ userId: w.memberId });
    await updateTransaction(memberCtx, created.id, { amountCents: 5000, description: 'Mercado do mês' });
    expect(memberCtx.events).toEqual([
      expect.objectContaining({
        kind: 'transaction',
        action: 'updated',
        actorId: w.memberId,
        amountCents: 5000,
        description: 'Mercado do mês',
      }),
    ]);

    const delCtx = collectingCtx();
    await softDeleteTransaction(delCtx, created.id);
    expect(delCtx.events).toEqual([
      expect.objectContaining({
        kind: 'transaction',
        action: 'deleted',
        transactionId: created.id,
        amountCents: 5000,
        description: 'Mercado do mês',
      }),
    ]);
  });

  it('transferências (criar/excluir) e ocorrências recorrentes não registram evento', async () => {
    const ctx = collectingCtx();
    const transfer = await createTransfer(ctx, {
      fromAccountId: w.accountId,
      toAccountId: w.otherAccountId,
      amountCents: 1000,
      occurredOn: '2030-01-11',
    });
    await softDeleteTransaction(ctx, transfer.from.transactionId);
    await createTransaction(ctx, {
      type: 'expense',
      amountCents: 999,
      occurredOn: '2030-01-11',
      description: 'Ocorrência recorrente',
      source: 'recurring',
      externalId: 'recurring:teste:2030-01-11',
      accountId: w.accountId,
    });
    expect(ctx.events).toEqual([]);
  });

  it('contexto sem coletor (createTestWalletContext) continua funcionando — registro é no-op', async () => {
    const ctx = createTestWalletContext({ db: testDb, walletId: w.walletId, userId: w.ownerId });
    expect(ctx.events).toBeUndefined();
    const created = await createTransaction(ctx, {
      type: 'income',
      amountCents: 100,
      occurredOn: '2030-01-12',
      description: 'Sem coletor',
      source: 'manual',
    });
    expect(created.id).toBeTruthy();
  });
});

describe('DAL — baixa de conta a pagar', () => {
  it('baixa manual ⇒ exatamente 1 evento (bill_paid), não 2', async () => {
    const bill = await createBill(collectingCtx(), {
      description: 'Internet',
      amountCents: 12000,
      dueDate: '2030-02-10',
      accountId: w.accountId,
    });
    const ctx = collectingCtx({ userId: w.memberId });
    const result = await markBillStatus(ctx, bill.id, { status: 'paid', paidDate: '2030-02-10' }, '2030-02-10');
    expect(result.outcome).toBe('updated');
    if (result.outcome !== 'updated') throw new Error('unreachable');

    expect(ctx.events).toEqual([
      {
        kind: 'bill_paid',
        walletId: w.walletId,
        actorId: w.memberId,
        billId: bill.id,
        paidTransactionId: result.bill.paidTransactionId,
        amountCents: 12000,
        description: 'Internet',
      },
    ]);
    // O lançamento da baixa existe de verdade (só não notifica separadamente).
    const [tx] = await testDb.select().from(transactions).where(eq(transactions.id, result.bill.paidTransactionId!));
    expect(tx?.description).toBe('Internet');
  });

  it('baixa repetida (unchanged), cancelamento e conflito ⇒ 0 eventos', async () => {
    const paid = await createBill(collectingCtx(), { description: 'Água', amountCents: 5000, dueDate: '2030-02-11' });
    await markBillStatus(collectingCtx(), paid.id, { status: 'paid', paidDate: '2030-02-11' }, '2030-02-11');

    const ctx = collectingCtx();
    const again = await markBillStatus(ctx, paid.id, { status: 'paid', paidDate: '2030-02-11' }, '2030-02-11');
    expect(again.outcome).toBe('unchanged');

    const toCancel = await createBill(collectingCtx(), { description: 'Luz', amountCents: 7000, dueDate: '2030-02-12' });
    expect((await markBillStatus(ctx, toCancel.id, { status: 'canceled' }, '2030-02-12')).outcome).toBe('updated');
    expect((await markBillStatus(ctx, toCancel.id, { status: 'canceled' }, '2030-02-12')).outcome).toBe('unchanged');
    expect(
      (await markBillStatus(ctx, toCancel.id, { status: 'paid', paidDate: '2030-02-12' }, '2030-02-12')).outcome,
    ).toBe('conflict');

    expect(ctx.events).toEqual([]);
  });

  it('rollback dentro de markBillStatus ⇒ 0 eventos e nada persistido', async () => {
    const bill = await createBill(collectingCtx(), {
      description: 'FALHA-ROLLBACK',
      amountCents: 3300,
      dueDate: '2030-02-13',
      accountId: w.accountId,
    });
    const ctx = collectingCtx();
    await expect(
      markBillStatus(ctx, bill.id, { status: 'paid', paidDate: '2030-02-13' }, '2030-02-13'),
    ).rejects.toThrow();

    expect(ctx.events).toEqual([]);
    const rows = await testDb
      .select()
      .from(transactions)
      .where(and(eq(transactions.walletId, w.walletId), eq(transactions.externalId, `bill-paid:${bill.id}`)));
    expect(rows).toHaveLength(0);
    const [still] = await testDb.select().from(bills).where(eq(bills.id, bill.id));
    expect(still?.status).toBe('pending');
  });
});

describe('DAL — lote de recorrência', () => {
  it('N lançamentos recorrentes + M baixas automáticas ⇒ nenhum evento individual; contagens sobem pelo retorno', async () => {
    const ctx = collectingCtx();
    for (const description of ['Netflix', 'Academia', 'Spotify']) {
      await createRecurringRule(ctx, {
        accountId: w.accountId,
        type: 'expense',
        amountCents: 1000,
        description,
        frequency: 'monthly',
        startDate: '2031-03-01',
      });
    }
    for (const description of ['Pix auto 1', 'Pix auto 2']) {
      await createBill(ctx, {
        description,
        amountCents: 2000,
        dueDate: '2031-03-01',
        accountId: w.accountId,
        autoPay: true,
      });
    }
    ctx.events.length = 0;

    const result = await materializeDueRecurring(ctx, { today: '2031-03-01' });
    expect(result.created).toBe(3);
    expect(result.autoPaid).toBe(2);
    expect(ctx.events).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Pontos de entrada: cron, API v1, Server Actions
// ---------------------------------------------------------------------------

describe('pontos de entrada', () => {
  it('cron: lote com N lançamentos + M baixas automáticas ⇒ exatamente 1 evento agregado por carteira', async () => {
    // Carteira própria deste teste (as regras dos testes anteriores também
    // venceriam nesta data e inflariam a contagem).
    const [wallet3] = await testDb.insert(wallets).values({ name: 'Carteira cron push' }).returning();
    const [owner3] = await testDb
      .insert(users)
      .values({ email: 'owner3@push.test', name: 'Cron', walletId: wallet3!.id, role: 'owner' })
      .returning();
    const [acc] = await testDb
      .insert(financialAccounts)
      .values({ walletId: wallet3!.id, name: 'Conta cron', type: 'checking', isDefault: true })
      .returning();
    const w3 = { walletId: wallet3!.id, accountId: acc!.id };
    const ctx = createTestWalletContext({ db: testDb, walletId: w3.walletId, userId: owner3!.id });
    for (const description of ['Cron A', 'Cron B']) {
      await createRecurringRule(ctx, {
        accountId: w3.accountId,
        type: 'expense',
        amountCents: 1500,
        description,
        frequency: 'monthly',
        startDate: '2032-05-01',
      });
    }
    await createBill(ctx, {
      description: 'Cron Pix',
      amountCents: 2500,
      dueDate: '2032-05-01',
      accountId: w3.accountId,
      autoPay: true,
    });
    // Outra carteira com só uma baixa automática.
    await createBill(createTestWalletContext({ db: testDb, walletId: w2.walletId, userId: w2.ownerId }), {
      description: 'Pix W2',
      amountCents: 900,
      dueDate: '2032-05-01',
      accountId: w2.accountId,
      autoPay: true,
    });

    process.env.CRON_SECRET = 'cron-secret-de-teste';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2032-05-01T15:00:00Z'));
    try {
      const res = await cronRoute.GET(
        new Request('http://localhost/api/cron/recorrentes', { headers: { authorization: 'Bearer cron-secret-de-teste' } }),
      );
      expect(res.status).toBe(200);
    } finally {
      vi.useRealTimers();
    }

    expect(sinks).toHaveLength(1);
    const events = allSinkEvents();
    expect(events.filter((e) => e.walletId === w3.walletId)).toEqual([
      { kind: 'recurring_batch', walletId: w3.walletId, createdCount: 2, autoPaidCount: 1 },
    ]);
    // Exatamente um evento por carteira (nunca um por lançamento/baixa).
    expect(new Set(events.map((e) => e.walletId)).size).toBe(events.length);
    expect(events.filter((e) => e.walletId === w2.walletId)).toEqual([
      { kind: 'recurring_batch', walletId: w2.walletId, createdCount: 0, autoPaidCount: 1 },
    ]);
    // Carteiras sem nada novo no lote não geram evento.
    expect(events.every((e) => e.kind === 'recurring_batch' && e.createdCount + e.autoPaidCount > 0)).toBe(true);
  });

  it('fallback do layout (RecurringMaterializer) ⇒ 1 evento agregado no coletor da requisição', async () => {
    const ctx = collectingCtx();
    await createRecurringRule(ctx, {
      accountId: w.accountId,
      type: 'income',
      amountCents: 500000,
      description: 'Salário',
      frequency: 'monthly',
      startDate: '2000-01-01',
    });
    const { RecurringMaterializer } = await import('@/components/recurring-materializer');
    await RecurringMaterializer();

    const events = allSinkEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'recurring_batch', walletId: w.walletId });
    expect((events[0] as { createdCount: number }).createdCount).toBeGreaterThan(0);
  });

  it('API v1: replay de POST /lancamentos com a mesma Idempotency-Key ⇒ 0 eventos adicionais', async () => {
    const post = () =>
      lancamentosRoute.POST(
        new NextRequest('http://localhost/api/v1/lancamentos', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            'idempotency-key': 'wamid.push-1',
          },
          body: JSON.stringify({ type: 'expense', amount_cents: 2350, description: 'padaria' }),
        }),
        { params: Promise.resolve({}) } as { params: Promise<Record<string, never>> },
      );

    const first = await post();
    expect(first.status).toBe(201);
    const again = await post();
    expect(again.status).toBe(200);

    expect(sinks).toHaveLength(2);
    expect(sinks[0]!.events).toEqual([
      expect.objectContaining({ kind: 'transaction', action: 'created', amountCents: 2350, description: 'padaria' }),
    ]);
    expect(sinks[1]!.events).toEqual([]);
  });

  it('API v1: PATCH /lancamentos/{id} e DELETE ⇒ 1 evento cada; PATCH /bills/{id} paid ⇒ 1 evento bill_paid', async () => {
    const ctx = collectingCtx();
    const tx = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 800,
      occurredOn: '2030-03-01',
      description: 'Café',
      source: 'manual',
    });
    const bill = await createBill(ctx, { description: 'Gás', amountCents: 11000, dueDate: '2030-03-05' });
    const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' };

    const patch = await lancamentoRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/lancamentos/${tx.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ amount_cents: 900 }),
      }),
      { params: Promise.resolve({ id: tx.id }) },
    );
    expect(patch.status).toBe(200);
    const del = await lancamentoRoute.DELETE(
      new NextRequest(`http://localhost/api/v1/lancamentos/${tx.id}`, { method: 'DELETE', headers }),
      { params: Promise.resolve({ id: tx.id }) },
    );
    expect([200, 204]).toContain(del.status);
    const pay = await billRoute.PATCH(
      new NextRequest(`http://localhost/api/v1/bills/${bill.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ status: 'paid' }),
      }),
      { params: Promise.resolve({ id: bill.id }) },
    );
    expect(pay.status).toBe(200);

    expect(sinks.map((s) => s.events)).toEqual([
      [expect.objectContaining({ kind: 'transaction', action: 'updated', amountCents: 900 })],
      [expect.objectContaining({ kind: 'transaction', action: 'deleted', transactionId: tx.id })],
      [expect.objectContaining({ kind: 'bill_paid', billId: bill.id, amountCents: 11000 })],
    ]);
  });

  it('Server Actions: criar lançamento ⇒ 1 evento; baixa manual pela UI ⇒ exatamente 1 evento', async () => {
    const { createTransactionAction } = await import('@/server/actions/transactions');
    const { markBillPaidAction } = await import('@/server/actions/bills');

    const created = await createTransactionAction(
      { status: 'idle' },
      buildFormData({ type: 'income', amount: '100,00', description: 'Freela', occurredOn: '2030-04-01', accountId: w.accountId, categoryId: w.incomeCategoryId }),
    );
    expect(created.status).toBe('ok');

    const bill = await createBill(collectingCtx(), {
      description: 'Condomínio',
      amountCents: 60000,
      dueDate: '2030-04-05',
      accountId: w.accountId,
    });
    const paid = await markBillPaidAction(bill.id);
    expect(paid.ok).toBe(true);

    const withEvents = sinks.filter((s) => (s.events ?? []).length > 0);
    expect(withEvents.map((s) => s.events)).toEqual([
      [expect.objectContaining({ kind: 'transaction', action: 'created', type: 'income', amountCents: 10000 })],
      [expect.objectContaining({ kind: 'bill_paid', billId: bill.id })],
    ]);
  });

  it('série sem fim: pagar a conta recorrente ⇒ 1 evento, mesmo gerando a próxima conta', async () => {
    const series = await createRecurringBill(collectingCtx(), {
      description: 'Aluguel',
      amountCents: 150000,
      dueDate: '2030-05-10',
      accountId: w.accountId,
      recurrence: { frequency: 'monthly' },
    });
    const ctx = collectingCtx();
    await markBillStatus(ctx, series.first.id, { status: 'paid', paidDate: '2030-05-10' }, '2030-05-10');
    expect(ctx.events).toHaveLength(1);
    expect(ctx.events[0]).toMatchObject({ kind: 'bill_paid', billId: series.first.id });
  });
});

// ---------------------------------------------------------------------------
// Envio (flushNotificationEvents)
// ---------------------------------------------------------------------------

describe('envio — flushNotificationEvents', () => {
  const vapid = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:teste@example.test' };

  async function addSubscription(userId: string, endpoint: string) {
    await testDb.insert(pushSubscriptions).values({ userId, endpoint, p256dh: 'p', auth: 'a' });
  }

  it('envia para todos os membros com push ligado (inclusive o autor), poda 404/410 e mantém 429', async () => {
    await testDb.delete(pushSubscriptions);
    await addSubscription(w.ownerId, 'https://push.example/owner-phone');
    await addSubscription(w.ownerId, 'https://push.example/owner-dead');
    await addSubscription(w.memberId, 'https://push.example/member-throttled');
    await addSubscription(w2.ownerId, 'https://push.example/outra-carteira');

    const sent: Array<{ endpoint: string; payload: unknown }> = [];
    const transport: PushTransport = async (target, payload) => {
      sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload) });
      if (target.endpoint.endsWith('dead')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      if (target.endpoint.endsWith('throttled')) throw Object.assign(new Error('slow'), { statusCode: 429 });
    };
    setPushRuntimeForTests({ transport, vapid });

    const events: NotificationEvent[] = [
      {
        kind: 'transaction',
        action: 'created',
        walletId: w.walletId,
        actorId: w.memberId,
        transactionId: crypto.randomUUID(),
        type: 'expense',
        amountCents: 4500,
        description: 'Alimentação',
      },
    ];
    await flushNotificationEvents({ db: testDb, events });

    expect(events).toEqual([]); // consumido
    expect(sent.map((s) => s.endpoint).sort()).toEqual([
      'https://push.example/member-throttled',
      'https://push.example/owner-dead',
      'https://push.example/owner-phone',
    ]);
    expect(sent[0]!.payload).toEqual({
      title: 'Nova despesa',
      body: 'Despesa de R$\u00a045,00 em Alimentação lançada por Débora',
      url: '/lancamentos',
    });

    const remaining = await testDb.select().from(pushSubscriptions);
    const byEndpoint = new Map(remaining.map((r) => [r.endpoint, r]));
    expect(byEndpoint.has('https://push.example/owner-dead')).toBe(false); // 410 ⇒ podada
    expect(byEndpoint.get('https://push.example/member-throttled')?.lastSuccessAt).toBeNull(); // 429 ⇒ mantida
    expect(byEndpoint.get('https://push.example/owner-phone')?.lastSuccessAt).toBeInstanceOf(Date);
  });

  it('interruptor desligado ou membro removido ⇒ não recebe', async () => {
    await testDb.delete(pushSubscriptions);
    await addSubscription(w.ownerId, 'https://push.example/owner');
    await addSubscription(w.memberId, 'https://push.example/member');
    await testDb.update(users).set({ pushEnabled: false }).where(eq(users.id, w.memberId));

    const [removed] = await testDb.insert(users).values({ email: 'ex@push.test', name: 'Ex' }).returning();
    await addSubscription(removed!.id, 'https://push.example/ex-membro');

    const sent: string[] = [];
    setPushRuntimeForTests({ transport: async (t) => void sent.push(t.endpoint), vapid });
    await flushNotificationEvents({
      db: testDb,
      events: [{ kind: 'recurring_batch', walletId: w.walletId, createdCount: 3, autoPaidCount: 0 }],
    });
    expect(sent).toEqual(['https://push.example/owner']);

    await testDb.update(users).set({ pushEnabled: true }).where(eq(users.id, w.memberId));
  });

  it('sem VAPID configurado ⇒ inerte (não envia, não lança)', async () => {
    const transport = vi.fn<PushTransport>(async () => {});
    setPushRuntimeForTests({ transport, vapid: null });
    await expect(
      flushNotificationEvents({
        db: testDb,
        events: [{ kind: 'recurring_batch', walletId: w.walletId, createdCount: 1, autoPaidCount: 0 }],
      }),
    ).resolves.toBeUndefined();
    expect(transport).not.toHaveBeenCalled();
  });

  it('falha inesperada do banco/transporte nunca propaga', async () => {
    setPushRuntimeForTests({
      transport: async () => {
        throw new Error('boom');
      },
      vapid,
    });
    const brokenDb = new Proxy(testDb, {
      get() {
        throw new Error('db fora do ar');
      },
    });
    await expect(
      flushNotificationEvents({
        db: brokenDb,
        events: [{ kind: 'recurring_batch', walletId: w.walletId, createdCount: 1, autoPaidCount: 1 }],
      }),
    ).resolves.toBeUndefined();
  });
});

describe('texto e dedupe', () => {
  const names = new Map([['u1', 'Diego']]);
  const base = { walletId: 'w', actorId: 'u1', transactionId: 't1', amountCents: 4500, description: 'Mercado' };

  it('texto distinto por ação e destino por tipo', () => {
    expect(buildPushPayload({ kind: 'transaction', action: 'created', type: 'income', ...base }, names)).toEqual({
      title: 'Nova receita',
      body: 'Receita de R$\u00a045,00 em Mercado lançada por Diego',
      url: '/lancamentos',
    });
    expect(buildPushPayload({ kind: 'transaction', action: 'updated', type: 'expense', ...base }, names)).toEqual({
      title: 'Despesa editada',
      body: 'Despesa de R$\u00a045,00 em Mercado editada por Diego',
      url: '/lancamentos',
    });
    expect(buildPushPayload({ kind: 'transaction', action: 'deleted', type: 'expense', ...base }, new Map())).toEqual({
      title: 'Lançamento excluído',
      body: 'Lançamento de R$\u00a045,00 em Mercado excluído por um membro',
      url: '/lancamentos',
    });
    expect(
      buildPushPayload(
        { kind: 'bill_paid', walletId: 'w', actorId: 'u1', billId: 'b', paidTransactionId: 't', amountCents: 12000, description: 'Internet' },
        names,
      ),
    ).toEqual({ title: 'Conta paga', body: 'Conta de R$\u00a0120,00 em Internet paga por Diego', url: '/contas-a-pagar' });
  });

  it('resumo do lote: linhas por contagem e destino conforme o conteúdo, sem autor', () => {
    const batch = (createdCount: number, autoPaidCount: number) =>
      buildPushPayload({ kind: 'recurring_batch', walletId: 'w', createdCount, autoPaidCount }, names);
    expect(batch(3, 0)).toEqual({
      title: 'Movimentações automáticas',
      body: '3 lançamentos recorrentes lançados',
      url: '/lancamentos',
    });
    expect(batch(0, 1)).toMatchObject({ body: '1 conta paga automaticamente', url: '/contas-a-pagar' });
    expect(batch(1, 2)).toMatchObject({
      body: '1 lançamento recorrente lançado\n2 contas pagas automaticamente',
      url: '/dashboard',
    });
    expect(batch(0, 0)).toBeNull();
  });

  it('dedupe: lançamento criado que é o da baixa é descartado; lotes da mesma carteira somam', () => {
    const events: NotificationEvent[] = [
      { kind: 'transaction', action: 'created', type: 'expense', ...base, transactionId: 'pt' },
      { kind: 'bill_paid', walletId: 'w', actorId: 'u1', billId: 'b', paidTransactionId: 'pt', amountCents: 1, description: 'x' },
      { kind: 'transaction', action: 'created', type: 'expense', ...base, transactionId: 'outro' },
      { kind: 'recurring_batch', walletId: 'w', createdCount: 1, autoPaidCount: 0 },
      { kind: 'recurring_batch', walletId: 'w', createdCount: 2, autoPaidCount: 1 },
    ];
    const result = dedupeNotificationEvents(events);
    expect(result.map((e) => e.kind)).toEqual(['bill_paid', 'transaction', 'recurring_batch']);
    expect(result[2]).toMatchObject({ createdCount: 3, autoPaidCount: 1 });
    // Não muta os eventos de entrada.
    expect(events[3]).toMatchObject({ createdCount: 1 });
  });
});
