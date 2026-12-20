import { beforeAll, describe, expect, it } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import {
  createBudget,
  deleteBudget,
  getBudgetStatus,
  listBudgets,
  updateBudget,
} from '@/server/dal/budgets';
import { createCategory } from '@/server/dal/categories';
import { createTestWalletContext, type WalletContext } from '@/server/dal/context';
import { createTransaction, createTransfer } from '@/server/dal/transactions';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

let db: TestDb;
let ctx: WalletContext;
let accountId: string;
let accountBId: string;

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'Carteira de teste' }).returning();
  const [owner] = await db
    .insert(users)
    .values({ email: 'owner@budgets.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });

  const account = await createAccount(ctx, { name: 'Conta corrente', type: 'checking' });
  accountId = account.id;
  const accountB = await createAccount(ctx, { name: 'Poupança', type: 'savings' });
  accountBId = accountB.id;
}, 60_000);

describe('dal/budgets — CRUD', () => {
  it('createBudget cria orçamento padrão e override; rejeita duplicata', async () => {
    const category = await createCategory(ctx, { name: 'Mercado CRUD', kind: 'expense' });

    const defaultBudget = await createBudget(ctx, { categoryId: category.id, limitCents: 10_000 });
    expect(defaultBudget.month).toBeNull();

    const override = await createBudget(ctx, {
      categoryId: category.id,
      limitCents: 15_000,
      month: '2026-01-01',
    });
    expect(override.month).toBe('2026-01-01');

    await expect(
      createBudget(ctx, { categoryId: category.id, limitCents: 20_000 }),
    ).rejects.toThrow();
    await expect(
      createBudget(ctx, { categoryId: category.id, limitCents: 20_000, month: '2026-01-01' }),
    ).rejects.toThrow();
  });

  it('createBudget rejeita categoria de receita e limite não positivo', async () => {
    const income = await createCategory(ctx, { name: 'Salário CRUD', kind: 'income' });
    await expect(createBudget(ctx, { categoryId: income.id, limitCents: 1000 })).rejects.toThrow();

    const expense = await createCategory(ctx, { name: 'Lazer CRUD', kind: 'expense' });
    await expect(createBudget(ctx, { categoryId: expense.id, limitCents: 0 })).rejects.toThrow();
  });

  it('updateBudget altera limite/limiar; deleteBudget remove', async () => {
    const category = await createCategory(ctx, { name: 'Transporte CRUD', kind: 'expense' });
    const budget = await createBudget(ctx, { categoryId: category.id, limitCents: 5_000 });

    const updated = await updateBudget(ctx, budget.id, { limitCents: 7_000, warnThresholdPct: 90 });
    expect(updated.limitCents).toBe(7_000);
    expect(updated.warnThresholdPct).toBe(90);

    await deleteBudget(ctx, budget.id);
    const rows = await listBudgets(ctx);
    expect(rows.find((r) => r.id === budget.id)).toBeUndefined();
  });

  it('isolamento por carteira: contexto de outra carteira não enxerga nem edita', async () => {
    const category = await createCategory(ctx, { name: 'Isolamento CRUD', kind: 'expense' });
    const budget = await createBudget(ctx, { categoryId: category.id, limitCents: 1_000 });

    const otherCtx = createTestWalletContext({ db, walletId: crypto.randomUUID(), userId: ctx.userId });
    await expect(updateBudget(otherCtx, budget.id, { limitCents: 2_000 })).rejects.toThrow();
    await expect(deleteBudget(otherCtx, budget.id)).rejects.toThrow();
  });
});

describe('dal/budgets — getBudgetStatus (AC6)', () => {
  it('status ok (<80%), warning (80-99%) e exceeded (>=100%)', async () => {
    const month = '2030-03-01';
    const ok = await createCategory(ctx, { name: 'Status Ok', kind: 'expense' });
    const warn = await createCategory(ctx, { name: 'Status Warning', kind: 'expense' });
    const exceeded = await createCategory(ctx, { name: 'Status Exceeded', kind: 'expense' });

    await createBudget(ctx, { categoryId: ok.id, limitCents: 10_000, month });
    await createBudget(ctx, { categoryId: warn.id, limitCents: 10_000, month });
    await createBudget(ctx, { categoryId: exceeded.id, limitCents: 10_000, month });

    await createTransaction(ctx, {
      accountId,
      categoryId: ok.id,
      type: 'expense',
      amountCents: 5_000, // 50%
      occurredOn: '2030-03-10',
      description: 'Gasto ok',
      source: 'manual',
    });
    await createTransaction(ctx, {
      accountId,
      categoryId: warn.id,
      type: 'expense',
      amountCents: 8_500, // 85%
      occurredOn: '2030-03-10',
      description: 'Gasto warning',
      source: 'manual',
    });
    await createTransaction(ctx, {
      accountId,
      categoryId: exceeded.id,
      type: 'expense',
      amountCents: 12_000, // 120%
      occurredOn: '2030-03-10',
      description: 'Gasto exceeded',
      source: 'manual',
    });

    const statuses = await getBudgetStatus(ctx, { month });
    const byId = new Map(statuses.map((s) => [s.categoryId, s]));

    expect(byId.get(ok.id)?.health).toBe('ok');
    expect(byId.get(warn.id)?.health).toBe('warning');
    expect(byId.get(exceeded.id)?.health).toBe('exceeded');
  });

  it('override mensal tem prioridade sobre o orçamento padrão', async () => {
    const month = '2030-04-01';
    const category = await createCategory(ctx, { name: 'Override Prioridade', kind: 'expense' });
    await createBudget(ctx, { categoryId: category.id, limitCents: 10_000 }); // padrão
    await createBudget(ctx, { categoryId: category.id, limitCents: 20_000, month }); // override de abril

    await createTransaction(ctx, {
      accountId,
      categoryId: category.id,
      type: 'expense',
      amountCents: 15_000,
      occurredOn: '2030-04-05',
      description: 'Gasto de abril',
      source: 'manual',
    });

    const aprilStatus = await getBudgetStatus(ctx, { month });
    const april = aprilStatus.find((s) => s.categoryId === category.id)!;
    expect(april.limitCents).toBe(20_000);
    expect(april.isOverride).toBe(true);
    expect(april.health).toBe('ok'); // 75% do override, estouraria o padrão (150%)

    const mayStatus = await getBudgetStatus(ctx, { month: '2030-05-01' });
    const may = mayStatus.find((s) => s.categoryId === category.id)!;
    expect(may.limitCents).toBe(10_000);
    expect(may.isOverride).toBe(false);
  });

  it('transferências são excluídas do cálculo de gasto', async () => {
    const month = '2030-06-01';
    const category = await createCategory(ctx, { name: 'Sem Transferência', kind: 'expense' });
    await createBudget(ctx, { categoryId: category.id, limitCents: 10_000, month });

    await createTransaction(ctx, {
      accountId,
      categoryId: category.id,
      type: 'expense',
      amountCents: 3_000,
      occurredOn: '2030-06-10',
      description: 'Gasto real',
      source: 'manual',
    });
    // Transferência de valor alto: não deve contar como gasto da categoria.
    await createTransfer(ctx, {
      fromAccountId: accountId,
      toAccountId: accountBId,
      amountCents: 50_000,
      occurredOn: '2030-06-11',
      description: 'Transferência entre contas',
    });

    const statuses = await getBudgetStatus(ctx, { month });
    const status = statuses.find((s) => s.categoryId === category.id)!;
    expect(status.spentCents).toBe(3_000);
    expect(status.health).toBe('ok');
  });

  it('subcategorias somam no gasto da categoria pai', async () => {
    const month = '2030-07-01';
    const parent = await createCategory(ctx, { name: 'Mercado Pai', kind: 'expense' });
    const child = await createCategory(ctx, {
      name: 'Hortifruti Filho',
      kind: 'expense',
      parentId: parent.id,
    });
    await createBudget(ctx, { categoryId: parent.id, limitCents: 10_000, month });

    await createTransaction(ctx, {
      accountId,
      categoryId: parent.id,
      type: 'expense',
      amountCents: 4_000,
      occurredOn: '2030-07-05',
      description: 'Gasto direto no pai',
      source: 'manual',
    });
    await createTransaction(ctx, {
      accountId,
      categoryId: child.id,
      type: 'expense',
      amountCents: 7_000,
      occurredOn: '2030-07-06',
      description: 'Gasto na subcategoria',
      source: 'manual',
    });

    const statuses = await getBudgetStatus(ctx, { month });
    const status = statuses.find((s) => s.categoryId === parent.id)!;
    expect(status.spentCents).toBe(11_000); // 4.000 + 7.000
    expect(status.health).toBe('exceeded');
  });

  it('categoria sem orçamento não aparece no resultado', async () => {
    const month = '2030-08-01';
    const category = await createCategory(ctx, { name: 'Sem Orçamento', kind: 'expense' });
    await createTransaction(ctx, {
      accountId,
      categoryId: category.id,
      type: 'expense',
      amountCents: 1_000,
      occurredOn: '2030-08-01',
      description: 'Gasto qualquer',
      source: 'manual',
    });

    const statuses = await getBudgetStatus(ctx, { month });
    expect(statuses.find((s) => s.categoryId === category.id)).toBeUndefined();
  });
});
