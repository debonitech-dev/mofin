import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { todayIso } from '@/server/api/schemas';
import { createAccount } from '@/server/dal/accounts';
import { createTestWalletContext, registerSessionUserResolver } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/** Testa `src/server/actions/recurring.ts` ponta a ponta contra PGlite (AC5). */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId: string;
let walletId: string;
let accountId: string;

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions recurring' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-recurring.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  walletId = wallet!.id;
  registerSessionUserResolver(async () => userId);
  const account = await createAccount(
    createTestWalletContext({ db: testDb, walletId, userId }),
    { name: 'Conta actions recurring', type: 'checking' },
  );
  accountId = account.id;
}, 60_000);

describe('server/actions/recurring', () => {
  it('createRecurringRuleAction: dados inválidos (sem accountId/amount/startDate) retorna erro', async () => {
    const { createRecurringRuleAction } = await import('@/server/actions/recurring');
    const result = await createRecurringRuleAction(
      { status: 'idle' },
      buildFormData({ type: 'expense', description: 'x', frequency: 'monthly' }),
    );
    expect(result).toMatchObject({ status: 'error' });
  });

  it('createRecurringRuleAction: valor zero/negativo retorna erro amigável', async () => {
    const { createRecurringRuleAction } = await import('@/server/actions/recurring');
    const result = await createRecurringRuleAction(
      { status: 'idle' },
      buildFormData({
        accountId,
        type: 'expense',
        amount: '0',
        description: 'Netflix',
        frequency: 'monthly',
        startDate: todayIso(),
      }),
    );
    expect(result).toMatchObject({ status: 'error', message: 'O valor precisa ser maior que zero.' });
  });

  it('createRecurringRuleAction: sucesso cria regra mensal com dayOfMonth; frequência não mensal ignora dayOfMonth', async () => {
    const { createRecurringRuleAction } = await import('@/server/actions/recurring');
    const ok = await createRecurringRuleAction(
      { status: 'idle' },
      buildFormData({
        accountId,
        type: 'expense',
        amount: '49,90',
        description: 'Streaming Actions',
        frequency: 'monthly',
        dayOfMonth: '15',
        startDate: todayIso(),
      }),
    );
    expect(ok).toEqual({ status: 'ok' });

    const { listRecurringRules } = await import('@/server/dal/recurring');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const created = (await listRecurringRules(ctx)).find((r) => r.description === 'Streaming Actions')!;
    expect(created.dayOfMonth).toBe(15);

    const weekly = await createRecurringRuleAction(
      { status: 'idle' },
      buildFormData({
        accountId,
        type: 'expense',
        amount: '10,00',
        description: 'Semanal Actions',
        frequency: 'weekly',
        dayOfMonth: '20', // ignorado para frequência semanal
        startDate: todayIso(),
      }),
    );
    expect(weekly).toEqual({ status: 'ok' });
    const weeklyRule = (await listRecurringRules(ctx)).find((r) => r.description === 'Semanal Actions')!;
    expect(weeklyRule.dayOfMonth).toBeNull();
  });

  it('createRecurringRuleAction: conta de outra carteira retorna erro do DAL (não lança)', async () => {
    const { createRecurringRuleAction } = await import('@/server/actions/recurring');
    const result = await createRecurringRuleAction(
      { status: 'idle' },
      buildFormData({
        accountId: crypto.randomUUID(),
        type: 'expense',
        amount: '10,00',
        description: 'x',
        frequency: 'monthly',
        startDate: todayIso(),
      }),
    );
    expect(result).toMatchObject({ status: 'error', message: 'Conta não encontrada.' });
  });

  it('updateRecurringRuleAction, deactivateRecurringRuleAction e reactivateRecurringRuleAction operam sobre o id criado', async () => {
    const { listRecurringRules } = await import('@/server/dal/recurring');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const rule = (await listRecurringRules(ctx)).find((r) => r.description === 'Streaming Actions')!;

    const {
      deactivateRecurringRuleAction,
      reactivateRecurringRuleAction,
      updateRecurringRuleAction,
    } = await import('@/server/actions/recurring');

    const updated = await updateRecurringRuleAction(
      { status: 'idle' },
      buildFormData({
        id: rule.id,
        accountId,
        type: 'expense',
        amount: '59,90',
        description: 'Streaming Plus Actions',
        frequency: 'monthly',
        dayOfMonth: '20',
      }),
    );
    expect(updated).toEqual({ status: 'ok' });

    expect(await deactivateRecurringRuleAction('not-a-uuid')).toMatchObject({ ok: false });
    const deactivated = await deactivateRecurringRuleAction(rule.id);
    expect(deactivated).toEqual({ ok: true });

    expect(await reactivateRecurringRuleAction('not-a-uuid')).toMatchObject({ ok: false });
    const reactivated = await reactivateRecurringRuleAction(rule.id);
    expect(reactivated).toEqual({ ok: true });
  });

  it('deactivateRecurringRuleAction com id inexistente retorna erro do DAL', async () => {
    const { deactivateRecurringRuleAction } = await import('@/server/actions/recurring');
    const result = await deactivateRecurringRuleAction(crypto.randomUUID());
    expect(result).toMatchObject({ ok: false });
  });
});
