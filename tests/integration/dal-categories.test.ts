import { beforeAll, describe, expect, it } from 'vitest';
import { categories, users, wallets } from '@/server/db/schema';
import {
  archiveCategory,
  createCategory,
  getCategory,
  listCategories,
  listCategoriesFlat,
  unarchiveCategory,
  updateCategory,
} from '@/server/dal/categories';
import { createTestWalletContext, type WalletContext } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

let db: TestDb;
let ctx: WalletContext;

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'Carteira categorias' }).returning();
  const [owner] = await db
    .insert(users)
    .values({ email: 'owner@categories.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });
}, 60_000);

describe('dal/categories — criação', () => {
  it('cria categoria de topo e subcategoria do mesmo kind', async () => {
    const parent = await createCategory(ctx, { name: 'Mercado', kind: 'expense' });
    expect(parent.parentId).toBeNull();

    const child = await createCategory(ctx, { name: 'Hortifruti', kind: 'expense', parentId: parent.id });
    expect(child.parentId).toBe(parent.id);
  });

  it('rejeita nome vazio, duplicado (mesmo kind) e pai de kind diferente', async () => {
    await createCategory(ctx, { name: 'Transporte', kind: 'expense' });
    await expect(createCategory(ctx, { name: '   ', kind: 'expense' })).rejects.toThrow(
      'Nome da categoria é obrigatório.',
    );
    await expect(createCategory(ctx, { name: 'transporte', kind: 'expense' })).rejects.toThrow(
      'Já existe uma categoria com esse nome.',
    );
    // Mesmo nome, kind diferente: permitido (não colide).
    const income = await createCategory(ctx, { name: 'Transporte', kind: 'income' });
    expect(income.kind).toBe('income');

    const expenseParent = await createCategory(ctx, { name: 'Pai Despesa', kind: 'expense' });
    await expect(
      createCategory(ctx, { name: 'Filha Receita', kind: 'income', parentId: expenseParent.id }),
    ).rejects.toThrow('A categoria pai precisa ser do mesmo tipo (despesa/receita).');
  });

  it('rejeita hierarquia de mais de um nível e pai inexistente', async () => {
    const parent = await createCategory(ctx, { name: 'Pai Nível 2', kind: 'expense' });
    const child = await createCategory(ctx, { name: 'Filha Nível 2', kind: 'expense', parentId: parent.id });
    await expect(
      createCategory(ctx, { name: 'Neta', kind: 'expense', parentId: child.id }),
    ).rejects.toThrow('Só é permitido um nível de subcategoria.');
    await expect(
      createCategory(ctx, { name: 'Órfã', kind: 'expense', parentId: crypto.randomUUID() }),
    ).rejects.toThrow('Categoria pai não encontrada.');
  });
});

describe('dal/categories — listagem', () => {
  it('listCategories agrupa em árvore (pai → filhas) e filtra por kind', async () => {
    const tree = await listCategories(ctx, { kind: 'expense' });
    const mercado = tree.find((c) => c.name === 'Mercado')!;
    expect(mercado.children.map((c) => c.name)).toContain('Hortifruti');
    expect(tree.every((c) => c.kind === 'expense')).toBe(true);
  });

  it('listCategoriesFlat retorna lista plana sem agrupar', async () => {
    const flat = await listCategoriesFlat(ctx, { kind: 'expense' });
    expect(flat.some((c) => c.name === 'Hortifruti')).toBe(true);
    expect(flat.every((c) => !('children' in c))).toBe(true);
  });

  it('categoria arquivada só aparece com includeArchived', async () => {
    const category = await createCategory(ctx, { name: 'Lazer Arquivada', kind: 'expense' });
    await archiveCategory(ctx, category.id);

    const visible = await listCategoriesFlat(ctx, { kind: 'expense' });
    expect(visible.find((c) => c.id === category.id)).toBeUndefined();

    const withArchived = await listCategoriesFlat(ctx, { kind: 'expense', includeArchived: true });
    expect(withArchived.find((c) => c.id === category.id)).toBeDefined();
  });
});

describe('dal/categories — edição e arquivamento', () => {
  it('updateCategory renomeia, rejeita nome duplicado e reatribui pai', async () => {
    const a = await createCategory(ctx, { name: 'Categoria A', kind: 'expense' });
    const b = await createCategory(ctx, { name: 'Categoria B', kind: 'expense' });

    const renamed = await updateCategory(ctx, a.id, { name: 'Categoria A Renomeada' });
    expect(renamed.name).toBe('Categoria A Renomeada');

    await expect(updateCategory(ctx, a.id, { name: 'categoria b' })).rejects.toThrow(
      'Já existe uma categoria com esse nome.',
    );
    await expect(updateCategory(ctx, a.id, { name: '  ' })).rejects.toThrow(
      'Nome da categoria é obrigatório.',
    );
    await expect(updateCategory(ctx, a.id, { parentId: a.id })).rejects.toThrow(
      'Uma categoria não pode ser pai dela mesma.',
    );
    await expect(updateCategory(ctx, crypto.randomUUID(), { name: 'X' })).rejects.toThrow(
      'Categoria não encontrada.',
    );

    const reparented = await updateCategory(ctx, b.id, { parentId: a.id });
    expect(reparented.parentId).toBe(a.id);
  });

  it('categorias do sistema não podem renomear/reatribuir pai, mas podem mudar cor/ícone', async () => {
    const [system] = await db
      .insert(categories)
      .values({ walletId: ctx.walletId, name: 'Outros', nameNormalized: 'outros', kind: 'expense', isSystem: true })
      .returning();

    await expect(updateCategory(ctx, system!.id, { name: 'Renomeada' })).rejects.toThrow(
      'Categorias do sistema não podem ter nome ou hierarquia alterados.',
    );
    await expect(updateCategory(ctx, system!.id, { parentId: null })).rejects.toThrow(
      'Categorias do sistema não podem ter nome ou hierarquia alterados.',
    );
    const updated = await updateCategory(ctx, system!.id, { color: '#fff' });
    expect(updated.color).toBe('#fff');

    await expect(archiveCategory(ctx, system!.id)).rejects.toThrow(
      'Categorias do sistema não podem ser arquivadas.',
    );
  });

  it('archiveCategory desvincula subcategorias (ficam órfãs, não cascateia); unarchiveCategory reverte', async () => {
    const parent = await createCategory(ctx, { name: 'Pai a Arquivar', kind: 'expense' });
    const child = await createCategory(ctx, { name: 'Filha Órfã', kind: 'expense', parentId: parent.id });

    await archiveCategory(ctx, parent.id);
    const childAfter = await getCategory(ctx, child.id);
    expect(childAfter?.parentId).toBeNull();
    expect(childAfter?.archivedAt).toBeNull(); // não cascateia

    await unarchiveCategory(ctx, parent.id);
    const parentAfter = await getCategory(ctx, parent.id);
    expect(parentAfter?.archivedAt).toBeNull();

    await expect(archiveCategory(ctx, crypto.randomUUID())).rejects.toThrow('Categoria não encontrada.');
    await expect(unarchiveCategory(ctx, crypto.randomUUID())).rejects.toThrow('Categoria não encontrada.');
  });

  it('isolamento por carteira: contexto de outra carteira não vê nem edita', async () => {
    const category = await createCategory(ctx, { name: 'Isolamento Categoria', kind: 'expense' });
    const otherCtx = createTestWalletContext({ db, walletId: crypto.randomUUID(), userId: ctx.userId });
    expect(await getCategory(otherCtx, category.id)).toBeNull();
    await expect(updateCategory(otherCtx, category.id, { name: 'Invasão' })).rejects.toThrow(
      'Categoria não encontrada.',
    );
  });
});
