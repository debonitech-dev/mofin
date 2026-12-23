import { beforeAll, describe, expect, it, vi } from 'vitest';
import { financialAccounts, users, wallets } from '@/server/db/schema';
import { registerSessionUserResolver } from '@/server/dal/context';
import { createTransaction } from '@/server/dal/transactions';
import { domainErrorMessage, GENERIC_ACTION_ERROR_MESSAGE } from '@/lib/domain-error-messages';
import { pluggyErrorResponse } from '@/server/api/respond';
import { accountSyncedError } from '@/server/dal/pluggyCore';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/**
 * Trava de conta sincronizada (Open Finance) vista pelas Server Actions de
 * `/lancamentos`: erro amigável, nada gravado.
 */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId: string;
let manualId: string;
let pluggyId: string;

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions pluggy' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-pluggy.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  registerSessionUserResolver(async () => userId);
  const [manual] = await testDb
    .insert(financialAccounts)
    .values({ walletId: wallet!.id, name: 'Carteira', type: 'cash', isDefault: true })
    .returning();
  manualId = manual!.id;
  const [plg] = await testDb
    .insert(financialAccounts)
    .values({ walletId: wallet!.id, name: 'Banco', type: 'checking', provider: 'pluggy' })
    .returning();
  pluggyId = plg!.id;
}, 60_000);

describe('mensagens e mapeamento de account_synced', () => {
  it('domain-error-messages tem mensagem própria para account_synced', () => {
    expect(domainErrorMessage('account_synced')).not.toBe(GENERIC_ACTION_ERROR_MESSAGE);
  });

  it('pluggyErrorResponse converte PluggyError em 409 { error: { code } }', async () => {
    const res = pluggyErrorResponse(accountSyncedError());
    expect(res?.status).toBe(409);
    expect((await res!.json()).error.code).toBe('account_synced');
    expect(pluggyErrorResponse(new Error('outro'))).toBeNull();
  });
});

describe('server/actions/transactions — conta sincronizada', () => {
  it('createTransactionAction na conta pluggy retorna erro e não grava', async () => {
    const { createTransactionAction } = await import('@/server/actions/transactions');
    const result = await createTransactionAction(
      { status: 'idle' },
      buildFormData({
        type: 'expense',
        amount: '10,00',
        description: 'Manual na conta sync',
        occurredOn: '2030-01-05',
        accountId: pluggyId,
      }),
    );
    expect(result).toMatchObject({ status: 'error', message: accountSyncedError().message });
  });

  it('updateTransactionAction movendo lançamento manual para a conta pluggy retorna erro', async () => {
    const { createTransactionAction, updateTransactionAction } = await import('@/server/actions/transactions');
    const created = await createTransactionAction(
      { status: 'idle' },
      buildFormData({
        type: 'expense',
        amount: '12,00',
        description: 'Padaria',
        occurredOn: '2030-01-06',
        accountId: manualId,
      }),
    );
    expect(created.status).toBe('ok');
    const id = (created as { id: string }).id;

    const result = await updateTransactionAction(
      { status: 'idle' },
      buildFormData({
        id,
        type: 'expense',
        amount: '12,00',
        description: 'Padaria',
        occurredOn: '2030-01-06',
        accountId: pluggyId,
      }),
    );
    expect(result).toMatchObject({ status: 'error', message: accountSyncedError().message });
  });

  it('updateTransactionAction (formulário completo) em lançamento importado: só a descrição muda ⇒ ok', async () => {
    const { requireWalletContext } = await import('@/server/dal/context');
    const ctx = await requireWalletContext();
    const imported = await createTransaction(
      ctx,
      {
        type: 'expense',
        amountCents: 4590,
        occurredOn: '2030-01-07',
        description: 'PAG*MERCADO',
        source: 'pluggy',
        externalId: 'pluggy-action-1',
        accountId: pluggyId,
      },
      { internalPluggySync: true },
    );
    const { updateTransactionAction } = await import('@/server/actions/transactions');
    const ok = await updateTransactionAction(
      { status: 'idle' },
      buildFormData({
        id: imported.id,
        type: 'expense',
        amount: '45,90',
        description: 'Mercado',
        occurredOn: '2030-01-07',
        accountId: pluggyId,
      }),
    );
    expect(ok).toMatchObject({ status: 'ok', id: imported.id });

    const denied = await updateTransactionAction(
      { status: 'idle' },
      buildFormData({
        id: imported.id,
        type: 'expense',
        amount: '50,00',
        description: 'Mercado',
        occurredOn: '2030-01-07',
        accountId: pluggyId,
      }),
    );
    expect(denied).toMatchObject({ status: 'error' });
  });

  it('createTransferAction com conta pluggy retorna erro', async () => {
    const { createTransferAction } = await import('@/server/actions/transactions');
    const result = await createTransferAction(
      { status: 'idle' },
      buildFormData({
        fromAccountId: pluggyId,
        toAccountId: manualId,
        amount: '30,00',
        occurredOn: '2030-01-08',
      }),
    );
    expect(result).toMatchObject({ status: 'error', message: accountSyncedError().message });
  });
});
