import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import { createCategory } from '@/server/dal/categories';
import { createTestWalletContext, registerSessionUserResolver } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/**
 * Testa as Server Actions de `/orcamentos` (`src/server/actions/budgets.ts`)
 * ponta a ponta contra um PGlite real: mocka só `next/cache` (no-op) e
 * `@/server/db/client` (devolve o banco de teste), e usa
 * `registerSessionUserResolver` para simular a sessão — o resto (zod,
 * rate limit "fail-open", DAL) roda de verdade.
 */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId: string;
let walletId: string;
let categoryId: string;

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions budgets' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-budgets.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  walletId = wallet!.id;
  registerSessionUserResolver(async () => userId);

  const ctx = createTestWalletContext({ db: testDb, walletId, userId });
  const category = await createCategory(ctx, { name: 'Mercado Actions', kind: 'expense' });
  categoryId = category.id;
  await createAccount(ctx, { name: 'Conta Actions', type: 'checking' });
}, 60_000);

describe('server/actions/budgets', () => {
  it('createBudgetAction: dados inválidos retorna erro sem chamar o DAL', async () => {
    const { createBudgetAction } = await import('@/server/actions/budgets');
    const result = await createBudgetAction(
      { status: 'idle' },
      buildFormData({ categoryId: 'not-a-uuid', limit: '100,00' }),
    );
    expect(result).toMatchObject({ status: 'error' });
  });

  it('createBudgetAction: sucesso cria o orçamento; limite zero é rejeitado', async () => {
    const { createBudgetAction } = await import('@/server/actions/budgets');

    const zero = await createBudgetAction(
      { status: 'idle' },
      buildFormData({ categoryId, limit: '0' }),
    );
    expect(zero).toMatchObject({ status: 'error', message: 'O limite precisa ser maior que zero.' });

    const ok = await createBudgetAction(
      { status: 'idle' },
      buildFormData({ categoryId, limit: '150,00' }),
    );
    expect(ok).toEqual({ status: 'ok' });

    // Duplicata do mesmo orçamento padrão → erro vindo do DAL, não do zod.
    const duplicate = await createBudgetAction(
      { status: 'idle' },
      buildFormData({ categoryId, limit: '200,00' }),
    );
    expect(duplicate.status).toBe('error');
  });

  it('createBudgetAction: aceita mês (YYYY-MM → YYYY-MM-01)', async () => {
    const { createBudgetAction } = await import('@/server/actions/budgets');
    const category2 = await createCategory(
      createTestWalletContext({ db: testDb, walletId, userId }),
      { name: 'Transporte Actions', kind: 'expense' },
    );
    const result = await createBudgetAction(
      { status: 'idle' },
      buildFormData({ categoryId: category2.id, limit: '80,00', month: '2030-05' }),
    );
    expect(result).toEqual({ status: 'ok' });
  });

  it('updateBudgetAction e deleteBudgetAction operam sobre o id retornado pelo DAL', async () => {
    const { listBudgets } = await import('@/server/dal/budgets');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const [budget] = await listBudgets(ctx);
    expect(budget).toBeDefined();

    const { updateBudgetAction, deleteBudgetAction } = await import('@/server/actions/budgets');

    const updated = await updateBudgetAction(
      { status: 'idle' },
      buildFormData({ id: budget!.id, limit: '999,00' }),
    );
    expect(updated).toEqual({ status: 'ok' });

    const invalidId = await deleteBudgetAction('not-a-uuid');
    expect(invalidId).toMatchObject({ ok: false });

    const deleted = await deleteBudgetAction(budget!.id);
    expect(deleted).toEqual({ ok: true });

    // Segunda tentativa de deletar o mesmo id: já não existe → erro do DAL.
    const deleteAgain = await deleteBudgetAction(budget!.id);
    expect(deleteAgain.ok).toBe(false);
  });

  it('updateBudgetAction com id inexistente retorna erro do DAL (não lança)', async () => {
    const { updateBudgetAction } = await import('@/server/actions/budgets');
    const result = await updateBudgetAction(
      { status: 'idle' },
      buildFormData({ id: crypto.randomUUID(), limit: '10,00' }),
    );
    expect(result.status).toBe('error');
  });
});
