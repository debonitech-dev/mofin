import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createTestWalletContext, registerSessionUserResolver } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/** Testa `src/server/actions/accounts.ts` ponta a ponta contra PGlite. */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId: string;
let walletId: string;

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions accounts' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-accounts.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  walletId = wallet!.id;
  registerSessionUserResolver(async () => userId);
}, 60_000);

describe('server/actions/accounts', () => {
  it('createAccountAction: dados inválidos retorna erro', async () => {
    const { createAccountAction } = await import('@/server/actions/accounts');
    const result = await createAccountAction(
      { status: 'idle' },
      buildFormData({ name: '', type: 'checking' }),
    );
    expect(result).toMatchObject({ status: 'error' });
  });

  it('createAccountAction: tipo inválido retorna erro', async () => {
    const { createAccountAction } = await import('@/server/actions/accounts');
    const result = await createAccountAction(
      { status: 'idle' },
      buildFormData({ name: 'Conta X', type: 'bitcoin' }),
    );
    expect(result).toMatchObject({ status: 'error' });
  });

  it('createAccountAction: saldo inicial inválido retorna erro amigável', async () => {
    const { createAccountAction } = await import('@/server/actions/accounts');
    const result = await createAccountAction(
      { status: 'idle' },
      buildFormData({ name: 'Conta Y', type: 'checking', initialBalance: 'abc' }),
    );
    expect(result).toMatchObject({ status: 'error', message: 'Saldo inicial inválido.' });
  });

  it('createAccountAction: sucesso cria a conta com saldo inicial', async () => {
    const { createAccountAction } = await import('@/server/actions/accounts');
    const result = await createAccountAction(
      { status: 'idle' },
      buildFormData({ name: 'Conta Corrente', type: 'checking', initialBalance: '1.000,00', isDefault: 'on' }),
    );
    expect(result).toEqual({ status: 'ok' });

    const { listAccounts } = await import('@/server/dal/accounts');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const accounts = await listAccounts(ctx);
    const created = accounts.find((a) => a.name === 'Conta Corrente')!;
    expect(created.initialBalanceCents).toBe(100_000);
    expect(created.isDefault).toBe(true);
  });

  it('updateAccountAction e archiveAccountAction operam sobre o id criado', async () => {
    const { listAccounts } = await import('@/server/dal/accounts');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const [account] = await listAccounts(ctx);

    const { archiveAccountAction, updateAccountAction } = await import('@/server/actions/accounts');

    const updated = await updateAccountAction(
      { status: 'idle' },
      buildFormData({ id: account!.id, name: 'Conta Renomeada', type: account!.type }),
    );
    expect(updated).toEqual({ status: 'ok' });

    const invalidId = await archiveAccountAction('not-a-uuid');
    expect(invalidId).toMatchObject({ ok: false });

    const archived = await archiveAccountAction(account!.id);
    expect(archived).toEqual({ ok: true });
  });

  it('updateAccountAction com id inexistente retorna erro do DAL', async () => {
    const { updateAccountAction } = await import('@/server/actions/accounts');
    const result = await updateAccountAction(
      { status: 'idle' },
      buildFormData({ id: crypto.randomUUID(), name: 'X', type: 'checking' }),
    );
    expect(result.status).toBe('error');
  });
});
