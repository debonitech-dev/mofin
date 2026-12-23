import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import { createCategory } from '@/server/dal/categories';
import { createTestWalletContext, registerSessionUserResolver } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/** Testa `src/server/actions/transactions.ts` ponta a ponta contra PGlite. */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId: string;
let walletId: string;
let accountAId: string;
let accountBId: string;
let incomeCategoryId: string;

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions transactions' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-transactions.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  walletId = wallet!.id;
  registerSessionUserResolver(async () => userId);
  const ctx = createTestWalletContext({ db: testDb, walletId, userId });
  accountAId = (await createAccount(ctx, { name: 'Conta A', type: 'checking' })).id;
  accountBId = (await createAccount(ctx, { name: 'Conta B', type: 'savings' })).id;
  incomeCategoryId = (await createCategory(ctx, { name: 'Salário', kind: 'income' })).id;
}, 60_000);

describe('server/actions/transactions — lançamentos', () => {
  it('createTransactionAction: dados inválidos retorna erro', async () => {
    const { createTransactionAction } = await import('@/server/actions/transactions');
    const result = await createTransactionAction(
      { status: 'idle' },
      buildFormData({ type: 'expense', amount: '', description: '', occurredOn: '' }),
    );
    expect(result).toMatchObject({ status: 'error' });
  });

  it('createTransactionAction: valor zero retorna erro amigável', async () => {
    const { createTransactionAction } = await import('@/server/actions/transactions');
    const result = await createTransactionAction(
      { status: 'idle' },
      buildFormData({
        type: 'expense',
        amount: '0',
        description: 'Teste',
        occurredOn: '2030-01-01',
        accountId: accountAId,
      }),
    );
    expect(result).toMatchObject({ status: 'error', message: 'O valor precisa ser maior que zero.' });
  });

  it('createTransactionAction: sucesso retorna id criado', async () => {
    const { createTransactionAction } = await import('@/server/actions/transactions');
    const result = await createTransactionAction(
      { status: 'idle' },
      buildFormData({
        type: 'expense',
        amount: '50,00',
        description: 'Mercado',
        occurredOn: '2030-01-05',
        accountId: accountAId,
      }),
    );
    expect(result.status).toBe('ok');
    expect((result as { id: string }).id).toBeTruthy();
  });

  it('updateTransactionAction: edita o lançamento criado; id inexistente retorna erro', async () => {
    const { createTransactionAction, updateTransactionAction } = await import('@/server/actions/transactions');
    const created = await createTransactionAction(
      { status: 'idle' },
      buildFormData({
        type: 'expense',
        amount: '30,00',
        description: 'Para editar',
        occurredOn: '2030-01-06',
        accountId: accountAId,
      }),
    );
    const id = (created as { id: string }).id;

    const updated = await updateTransactionAction(
      { status: 'idle' },
      buildFormData({
        id,
        type: 'expense',
        amount: '35,00',
        description: 'Editado',
        occurredOn: '2030-01-06',
        accountId: accountAId,
      }),
    );
    expect(updated).toMatchObject({ status: 'ok', id });

    const notFound = await updateTransactionAction(
      { status: 'idle' },
      buildFormData({
        id: crypto.randomUUID(),
        type: 'expense',
        amount: '10,00',
        description: 'X',
        occurredOn: '2030-01-06',
      }),
    );
    expect(notFound.status).toBe('error');
  });

  it('createTransactionAction: receita sem categoria é recusada', async () => {
    const { createTransactionAction } = await import('@/server/actions/transactions');
    const result = await createTransactionAction(
      { status: 'idle' },
      buildFormData({
        type: 'income',
        amount: '100,00',
        description: 'Sem origem',
        occurredOn: '2030-01-08',
        accountId: accountAId,
      }),
    );
    expect(result).toMatchObject({ status: 'error', message: 'Escolha a origem da receita (categoria).' });
  });

  it('deleteTransactionAction: id inválido, inexistente e sucesso', async () => {
    const { createTransactionAction, deleteTransactionAction } = await import('@/server/actions/transactions');
    expect(await deleteTransactionAction('not-a-uuid')).toMatchObject({ ok: false });
    expect(await deleteTransactionAction(crypto.randomUUID())).toMatchObject({ ok: false });

    const created = await createTransactionAction(
      { status: 'idle' },
      buildFormData({
        type: 'income',
        amount: '20,00',
        description: 'Para excluir',
        occurredOn: '2030-01-07',
        accountId: accountAId,
        categoryId: incomeCategoryId,
      }),
    );
    const id = (created as { id: string }).id;
    expect(await deleteTransactionAction(id)).toEqual({ ok: true });
  });

  it('mergeTransactionAction: ids inválidos e sucesso mesclando dois lançamentos', async () => {
    const { createTransactionAction, mergeTransactionAction } = await import('@/server/actions/transactions');
    expect(await mergeTransactionAction('not-a-uuid', 'also-not')).toMatchObject({ ok: false });

    const existing = await createTransactionAction(
      { status: 'idle' },
      buildFormData({
        type: 'expense',
        amount: '45,00',
        description: 'Existente',
        occurredOn: '2030-01-08',
        accountId: accountAId,
      }),
    );
    const duplicate = await createTransactionAction(
      { status: 'idle' },
      buildFormData({
        type: 'expense',
        amount: '45,00',
        description: 'Existente',
        occurredOn: '2030-01-08',
        accountId: accountAId,
      }),
    );
    const existingId = (existing as { id: string }).id;
    const duplicateId = (duplicate as { id: string }).id;

    const merged = await mergeTransactionAction(duplicateId, existingId);
    expect(merged).toEqual({ ok: true });
  });
});

describe('server/actions/transactions — transferências', () => {
  it('createTransferAction: mesma conta de origem/destino retorna erro de validação', async () => {
    const { createTransferAction } = await import('@/server/actions/transactions');
    const result = await createTransferAction(
      { status: 'idle' },
      buildFormData({
        fromAccountId: accountAId,
        toAccountId: accountAId,
        amount: '10,00',
        occurredOn: '2030-01-10',
      }),
    );
    expect(result).toMatchObject({
      status: 'error',
      message: 'A conta de origem e destino precisam ser diferentes.',
    });
  });

  it('createTransferAction: sucesso retorna transferGroupId', async () => {
    const { createTransferAction } = await import('@/server/actions/transactions');
    const result = await createTransferAction(
      { status: 'idle' },
      buildFormData({
        fromAccountId: accountAId,
        toAccountId: accountBId,
        amount: '100,00',
        occurredOn: '2030-01-11',
        description: 'Poupança',
      }),
    );
    expect(result.status).toBe('ok');
    expect((result as { transferGroupId: string }).transferGroupId).toBeTruthy();
  });

  it('updateTransferAction e deleteTransferAction operam sobre a transferência criada', async () => {
    const { createTransferAction, deleteTransferAction, updateTransferAction } = await import(
      '@/server/actions/transactions'
    );
    const created = await createTransferAction(
      { status: 'idle' },
      buildFormData({
        fromAccountId: accountAId,
        toAccountId: accountBId,
        amount: '60,00',
        occurredOn: '2030-01-12',
        description: 'Transferência editável',
      }),
    );
    const transferGroupId = (created as { transferGroupId: string }).transferGroupId;

    const updated = await updateTransferAction(
      { status: 'idle' },
      buildFormData({
        transferGroupId,
        amount: '65,00',
        occurredOn: '2030-01-12',
        description: 'Transferência editada',
      }),
    );
    expect(updated).toEqual({ status: 'ok', transferGroupId });

    expect(await deleteTransferAction('not-a-uuid')).toMatchObject({ ok: false });
    expect(await deleteTransferAction(crypto.randomUUID())).toMatchObject({ ok: false });
    expect(await deleteTransferAction(transferGroupId)).toEqual({ ok: true });
  });
});
