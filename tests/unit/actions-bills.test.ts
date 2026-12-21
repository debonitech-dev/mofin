import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import { createTestWalletContext, registerSessionUserResolver } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/** Testa `src/server/actions/bills.ts` ponta a ponta contra PGlite (AC6b). */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId: string;
let walletId: string;
let accountId: string;

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions bills' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-bills.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  walletId = wallet!.id;
  registerSessionUserResolver(async () => userId);
  const account = await createAccount(
    createTestWalletContext({ db: testDb, walletId, userId }),
    { name: 'Conta actions bills', type: 'checking' },
  );
  accountId = account.id;
}, 60_000);

describe('server/actions/bills', () => {
  it('createBillAction: dados inválidos (sem descrição/valor/vencimento) retorna erro', async () => {
    const { createBillAction } = await import('@/server/actions/bills');
    const result = await createBillAction(
      { status: 'idle' },
      buildFormData({ description: '', amount: '', dueDate: '' }),
    );
    expect(result).toMatchObject({ status: 'error' });
  });

  it('createBillAction: sucesso cria a conta a pagar pendente', async () => {
    const { createBillAction } = await import('@/server/actions/bills');
    const result = await createBillAction(
      { status: 'idle' },
      buildFormData({ description: 'Água', amount: '120,00', dueDate: '2030-01-10', accountId }),
    );
    expect(result).toEqual({ status: 'ok' });
  });

  it('markBillPaidAction: id inválido, não encontrado e sucesso', async () => {
    const { markBillPaidAction } = await import('@/server/actions/bills');
    const { listBills } = await import('@/server/dal/bills');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });

    expect(await markBillPaidAction('not-a-uuid')).toMatchObject({ ok: false });
    expect(await markBillPaidAction(crypto.randomUUID())).toMatchObject({ ok: false });

    const [bill] = await listBills(ctx, { status: 'pending', today: '2030-01-01' });
    const result = await markBillPaidAction(bill!.id, accountId);
    expect(result).toEqual({ ok: true });

    // Idempotente: marcar de novo retorna ok (unchanged no DAL, mas a action não distingue).
    const again = await markBillPaidAction(bill!.id, accountId);
    expect(again).toEqual({ ok: true });
  });

  it('cancelBillAction: id inválido, não encontrado, conflito com conta paga, e sucesso', async () => {
    const { createBillAction, cancelBillAction } = await import('@/server/actions/bills');
    const { listBills } = await import('@/server/dal/bills');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });

    expect(await cancelBillAction('not-a-uuid')).toMatchObject({ ok: false });
    expect(await cancelBillAction(crypto.randomUUID())).toMatchObject({ ok: false });

    await createBillAction(
      { status: 'idle' },
      buildFormData({ description: 'Internet', amount: '99,90', dueDate: '2030-02-10' }),
    );
    const [bill] = await listBills(ctx, { status: 'pending', today: '2030-01-01' });
    const canceled = await cancelBillAction(bill!.id);
    expect(canceled).toEqual({ ok: true });

    // A conta já paga do teste anterior (Água) não pode ser cancelada.
    const paid = (await listBills(ctx, { status: 'paid', today: '2030-01-01' }))[0]!;
    const conflict = await cancelBillAction(paid.id);
    expect(conflict).toMatchObject({ ok: false });
    expect(conflict.message).toContain('paid');
  });
});
