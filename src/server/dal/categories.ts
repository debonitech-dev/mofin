import 'server-only';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { categories } from '@/server/db/schema';
import { todayIso } from '@/server/api/schemas';
import { normalizeCategoryName } from '@/server/db/seed/categories';
import type { WalletContext } from './context';
import { assertCategoryArchiveAllowed, assertCategoryHierarchyChangeAllowed } from './zeroBased';

/**
 * CRUD de categorias (§2.2 `categories`): hierarquia simples (um nível de
 * pai/filha, mesma carteira e mesmo `kind`) e arquivamento soft (nunca
 * exclusão — preserva o histórico de lançamentos que apontam para a
 * categoria).
 */

export type Category = typeof categories.$inferSelect;

export interface CategoryWithChildren extends Category {
  children: Category[];
}

export interface NewCategoryInput {
  name: string;
  kind: Category['kind'];
  parentId?: string | null;
  color?: string | null;
  icon?: string | null;
}

export interface CategoryPatch {
  name?: string;
  color?: string | null;
  icon?: string | null;
  parentId?: string | null;
}

/** Lista categorias da carteira, agrupadas em árvore (pai -> filhas), por `kind`. */
export async function listCategories(
  ctx: WalletContext,
  options: { kind?: Category['kind']; includeArchived?: boolean } = {},
): Promise<CategoryWithChildren[]> {
  const conditions = [eq(categories.walletId, ctx.walletId)];
  if (options.kind) conditions.push(eq(categories.kind, options.kind));
  if (!options.includeArchived) conditions.push(isNull(categories.archivedAt));

  const rows = await ctx.db
    .select()
    .from(categories)
    .where(and(...conditions))
    .orderBy(asc(categories.name));

  const byId = new Map<string, CategoryWithChildren>();
  for (const row of rows) byId.set(row.id, { ...row, children: [] });

  const roots: CategoryWithChildren[] = [];
  for (const row of rows) {
    const node = byId.get(row.id)!;
    if (row.parentId && byId.has(row.parentId)) {
      byId.get(row.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

/** Lista plana (sem agrupar em árvore) — útil para `<select>` de categoria no formulário de lançamento. */
export async function listCategoriesFlat(
  ctx: WalletContext,
  options: { kind?: Category['kind']; includeArchived?: boolean } = {},
): Promise<Category[]> {
  const conditions = [eq(categories.walletId, ctx.walletId)];
  if (options.kind) conditions.push(eq(categories.kind, options.kind));
  if (!options.includeArchived) conditions.push(isNull(categories.archivedAt));

  return ctx.db
    .select()
    .from(categories)
    .where(and(...conditions))
    .orderBy(asc(categories.name));
}

export async function getCategory(
  ctx: WalletContext,
  categoryId: string,
): Promise<Category | null> {
  const [row] = await ctx.db
    .select()
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)))
    .limit(1);
  return row ?? null;
}

async function assertParentIsValid(
  ctx: WalletContext,
  parentId: string,
  kind: Category['kind'],
  excludeId?: string,
): Promise<void> {
  const [parent] = await ctx.db
    .select()
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, parentId)))
    .limit(1);
  if (!parent) throw new Error('Categoria pai não encontrada.');
  if (parent.kind !== kind)
    throw new Error('A categoria pai precisa ser do mesmo tipo (despesa/receita).');
  if (parent.parentId) throw new Error('Só é permitido um nível de subcategoria.');
  if (excludeId && parent.id === excludeId)
    throw new Error('Uma categoria não pode ser pai dela mesma.');
}

/** Cria uma categoria. `parentId`, se informado, precisa ser uma categoria "de primeiro nível" do mesmo `kind`. */
export async function createCategory(
  ctx: WalletContext,
  input: NewCategoryInput,
): Promise<Category> {
  const name = input.name.trim();
  if (!name) throw new Error('Nome da categoria é obrigatório.');
  if (input.parentId) await assertParentIsValid(ctx, input.parentId, input.kind);

  const nameNormalized = normalizeCategoryName(name);
  const [duplicate] = await ctx.db
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        eq(categories.walletId, ctx.walletId),
        eq(categories.kind, input.kind),
        eq(categories.nameNormalized, nameNormalized),
      ),
    )
    .limit(1);
  if (duplicate) throw new Error('Já existe uma categoria com esse nome.');

  const [row] = await ctx.db
    .insert(categories)
    .values({
      walletId: ctx.walletId,
      name,
      nameNormalized,
      kind: input.kind,
      parentId: input.parentId ?? null,
      color: input.color ?? null,
      icon: input.icon ?? null,
      isSystem: false,
    })
    .returning();
  return row!;
}

/** Atualiza uma categoria. Categorias `is_system` ("Outros"/"A revisar") não podem mudar de nome/pai. */
export async function updateCategory(
  ctx: WalletContext,
  categoryId: string,
  patch: CategoryPatch,
): Promise<Category> {
  const current = await getCategory(ctx, categoryId);
  if (!current) throw new Error('Categoria não encontrada.');
  if (current.isSystem && (patch.name !== undefined || patch.parentId !== undefined)) {
    throw new Error('Categorias do sistema não podem ter nome ou hierarquia alterados.');
  }

  const values: Partial<typeof categories.$inferInsert> = {};
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw new Error('Nome da categoria é obrigatório.');
    values.name = name;
    values.nameNormalized = normalizeCategoryName(name);

    const [duplicate] = await ctx.db
      .select({ id: categories.id })
      .from(categories)
      .where(
        and(
          eq(categories.walletId, ctx.walletId),
          eq(categories.kind, current.kind),
          eq(categories.nameNormalized, values.nameNormalized),
          ne(categories.id, categoryId),
        ),
      )
      .limit(1);
    if (duplicate) throw new Error('Já existe uma categoria com esse nome.');
  }
  if (patch.color !== undefined) values.color = patch.color;
  if (patch.icon !== undefined) values.icon = patch.icon;
  if (patch.parentId !== undefined) {
    if (patch.parentId === categoryId)
      throw new Error('Uma categoria não pode ser pai dela mesma.');
    if (patch.parentId) await assertParentIsValid(ctx, patch.parentId, current.kind, categoryId);
    values.parentId = patch.parentId;
  }

  // Orçamento base zero: trocar o pai muda o envelope do gasto histórico —
  // a checagem (com a trava da carteira) roda na mesma transação do update.
  const parentChanged = patch.parentId !== undefined && patch.parentId !== current.parentId;
  const [row] = await ctx.db.transaction(async (tx) => {
    if (parentChanged) {
      await assertCategoryHierarchyChangeAllowed({ ...ctx, db: tx }, [
        categoryId,
        current.parentId,
        patch.parentId,
      ]);
    }
    return tx
      .update(categories)
      .set(values)
      .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)))
      .returning();
  });
  if (!row) throw new Error('Categoria não encontrada.');
  return row;
}

/** Arquivamento (soft) — nunca exclusão. Categorias do sistema não podem ser arquivadas. */
export async function archiveCategory(ctx: WalletContext, categoryId: string): Promise<void> {
  const current = await getCategory(ctx, categoryId);
  if (!current) throw new Error('Categoria não encontrada.');
  if (current.isSystem) throw new Error('Categorias do sistema não podem ser arquivadas.');

  await ctx.db.transaction(async (tx) => {
    // Orçamento base zero: recusa arquivar envelope com saldo/alocações (409).
    await assertCategoryArchiveAllowed({ ...ctx, db: tx }, current, todayIso());
    await tx
      .update(categories)
      .set({ archivedAt: new Date() })
      .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)));
    // Subcategorias ficam órfãs de pai arquivado, mas continuam existindo — não cascateia o arquivamento.
    await tx
      .update(categories)
      .set({ parentId: null })
      .where(and(eq(categories.walletId, ctx.walletId), eq(categories.parentId, categoryId)));
  });
}

/** Reverte o arquivamento de uma categoria. */
export async function unarchiveCategory(ctx: WalletContext, categoryId: string): Promise<void> {
  const current = await getCategory(ctx, categoryId);
  if (!current) throw new Error('Categoria não encontrada.');
  await ctx.db.transaction(async (tx) => {
    // Desarquivar devolve o gasto histórico ao envelope (dela ou do pai).
    await assertCategoryHierarchyChangeAllowed({ ...ctx, db: tx }, [categoryId, current.parentId]);
    await tx
      .update(categories)
      .set({ archivedAt: null })
      .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)));
  });
}

void sql; // mantém `sql` disponível para extensões futuras sem warning de import não usado quando não há outro uso direto
