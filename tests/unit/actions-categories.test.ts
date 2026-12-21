import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createTestWalletContext, registerSessionUserResolver } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/** Testa `src/server/actions/categories.ts` ponta a ponta contra PGlite. */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId: string;
let walletId: string;

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions categorias' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-categories.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  walletId = wallet!.id;
  registerSessionUserResolver(async () => userId);
}, 60_000);

describe('server/actions/categories', () => {
  it('createCategoryAction: nome vazio ou kind inválido retorna erro', async () => {
    const { createCategoryAction } = await import('@/server/actions/categories');
    expect(
      await createCategoryAction({ status: 'idle' }, buildFormData({ name: '', kind: 'expense' })),
    ).toMatchObject({ status: 'error' });
    expect(
      await createCategoryAction({ status: 'idle' }, buildFormData({ name: 'X', kind: 'transfer' })),
    ).toMatchObject({ status: 'error' });
  });

  it('createCategoryAction: sucesso cria categoria de topo', async () => {
    const { createCategoryAction } = await import('@/server/actions/categories');
    const result = await createCategoryAction(
      { status: 'idle' },
      buildFormData({ name: 'Mercado Actions', kind: 'expense' }),
    );
    expect(result).toEqual({ status: 'ok' });
  });

  it('createCategoryAction: subcategoria com parentId válido; parentId vazio é tratado como ausente', async () => {
    const { listCategoriesFlat } = await import('@/server/dal/categories');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const parent = (await listCategoriesFlat(ctx)).find((c) => c.name === 'Mercado Actions')!;

    const { createCategoryAction } = await import('@/server/actions/categories');
    const child = await createCategoryAction(
      { status: 'idle' },
      buildFormData({ name: 'Hortifruti Actions', kind: 'expense', parentId: parent.id }),
    );
    expect(child).toEqual({ status: 'ok' });

    const noParent = await createCategoryAction(
      { status: 'idle' },
      buildFormData({ name: 'Transporte Actions', kind: 'expense', parentId: '' }),
    );
    expect(noParent).toEqual({ status: 'ok' });
  });

  it('createCategoryAction: nome duplicado retorna erro do DAL', async () => {
    const { createCategoryAction } = await import('@/server/actions/categories');
    const result = await createCategoryAction(
      { status: 'idle' },
      buildFormData({ name: 'mercado actions', kind: 'expense' }),
    );
    expect(result.status).toBe('error');
  });

  it('updateCategoryAction e archiveCategoryAction operam sobre o id criado', async () => {
    const { listCategoriesFlat } = await import('@/server/dal/categories');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const category = (await listCategoriesFlat(ctx)).find((c) => c.name === 'Transporte Actions')!;

    const { archiveCategoryAction, updateCategoryAction } = await import('@/server/actions/categories');

    const updated = await updateCategoryAction(
      { status: 'idle' },
      buildFormData({ id: category.id, name: 'Transporte Renomeado' }),
    );
    expect(updated).toEqual({ status: 'ok' });

    const invalidId = await archiveCategoryAction('not-a-uuid');
    expect(invalidId).toMatchObject({ ok: false });

    const archived = await archiveCategoryAction(category.id);
    expect(archived).toEqual({ ok: true });
  });

  it('updateCategoryAction com id inexistente retorna erro do DAL', async () => {
    const { updateCategoryAction } = await import('@/server/actions/categories');
    const result = await updateCategoryAction(
      { status: 'idle' },
      buildFormData({ id: crypto.randomUUID(), name: 'X' }),
    );
    expect(result.status).toBe('error');
  });
});
