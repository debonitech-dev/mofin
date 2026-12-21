import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount, getAccount, updateAccount, archiveAccount } from '@/server/dal/accounts';
import { createBill, getBill, markBillStatus, updateBill } from '@/server/dal/bills';
import { createBudget, deleteBudget, getBudget, updateBudget } from '@/server/dal/budgets';
import { archiveCategory, createCategory, getCategory, updateCategory } from '@/server/dal/categories';
import { createTestWalletContext, createTransaction, type WalletContext } from '@/server/dal/context';
import {
  createRecurringRule,
  deactivateRecurringRule,
  getRecurringRule,
  updateRecurringRule,
} from '@/server/dal/recurring';
import {
  createTransfer,
  getTransaction,
  getTransfer,
  softDeleteTransaction,
  updateTransaction,
} from '@/server/dal/transactions';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

/**
 * AC10 — Isolamento entre carteiras (§9). Seeds de duas carteiras (W1 e W2)
 * e, para os exports de leitura/escrita por id do DAL, usa o contexto de W1
 * com os IDs de W2 (e vice-versa): deve sempre dar 404/vazio/erro, nunca
 * vazar nem alterar dado de outra carteira.
 */

let db: TestDb;
let w1: WalletContext;
let w2: WalletContext;
let w2AccountId: string;
let w2CategoryId: string;

beforeAll(async () => {
  db = await createMigratedTestDb();

  const [wallet1] = await db.insert(wallets).values({ name: 'W1' }).returning();
  const [owner1] = await db
    .insert(users)
    .values({ email: 'owner@w1.isolation.test', walletId: wallet1!.id, role: 'owner' })
    .returning();
  w1 = createTestWalletContext({ db, walletId: wallet1!.id, userId: owner1!.id });

  const [wallet2] = await db.insert(wallets).values({ name: 'W2' }).returning();
  const [owner2] = await db
    .insert(users)
    .values({ email: 'owner@w2.isolation.test', walletId: wallet2!.id, role: 'owner' })
    .returning();
  w2 = createTestWalletContext({ db, walletId: wallet2!.id, userId: owner2!.id });

  // W1 só precisa de uma conta/categoria próprias para os testes de criação
  // cross-wallet (ex.: criar lançamento em W1 referenciando conta de W2);
  // os ids de W1 em si não são usados como alvo de nenhuma asserção.
  await createAccount(w1, { name: 'Conta W1', type: 'checking' });
  await createCategory(w1, { name: 'Categoria W1', kind: 'expense' });
  w2AccountId = (await createAccount(w2, { name: 'Conta W2', type: 'checking' })).id;
  w2CategoryId = (await createCategory(w2, { name: 'Categoria W2', kind: 'expense' })).id;
}, 60_000);

describe('AC10 — contas (financial_accounts)', () => {
  it('getAccount/updateAccount/archiveAccount com id de outra carteira → não encontrado', async () => {
    expect(await getAccount(w1, w2AccountId)).toBeNull();
    await expect(updateAccount(w1, w2AccountId, { name: 'Invadido' })).rejects.toThrow();
    await expect(archiveAccount(w1, w2AccountId)).rejects.toThrow();
  });
});

describe('AC10 — categorias', () => {
  it('getCategory/updateCategory/archiveCategory com id de outra carteira → não encontrado', async () => {
    expect(await getCategory(w1, w2CategoryId)).toBeNull();
    await expect(updateCategory(w1, w2CategoryId, { name: 'Invadido' })).rejects.toThrow();
    await expect(archiveCategory(w1, w2CategoryId)).rejects.toThrow();
  });
});

describe('AC10 — lançamentos e transferências', () => {
  it('getTransaction/updateTransaction/softDeleteTransaction com id de outra carteira → não encontrado', async () => {
    const w2Tx = await createTransaction(w2, {
      accountId: w2AccountId,
      type: 'expense',
      amountCents: 100,
      occurredOn: '2030-01-01',
      description: 'Gasto W2',
      source: 'manual',
    });

    expect(await getTransaction(w1, w2Tx.id)).toBeNull();
    await expect(updateTransaction(w1, w2Tx.id, { description: 'Invadido' })).rejects.toThrow();
    await expect(softDeleteTransaction(w1, w2Tx.id)).rejects.toThrow();

    // Garante que W2 continua intacto.
    expect((await getTransaction(w2, w2Tx.id))?.description).toBe('Gasto W2');
  });

  it('criar lançamento em W1 com account_id de W2 → não encontrado/erro (FK composta não cruza carteira)', async () => {
    await expect(
      createTransaction(w1, {
        accountId: w2AccountId,
        type: 'expense',
        amountCents: 100,
        occurredOn: '2030-01-01',
        description: 'Tentativa cross-wallet',
        source: 'manual',
      }),
    ).rejects.toThrow();
  });

  it('getTransfer com id de outra carteira → não encontrado', async () => {
    const w2AccountB = await createAccount(w2, { name: 'Conta W2 B', type: 'savings' });
    const transfer = await createTransfer(w2, {
      fromAccountId: w2AccountId,
      toAccountId: w2AccountB.id,
      amountCents: 500,
      occurredOn: '2030-01-05',
      description: 'Transferência W2',
    });
    expect(await getTransfer(w1, transfer.transferGroupId)).toBeNull();
  });
});

describe('AC10 — orçamentos', () => {
  it('getBudget/updateBudget/deleteBudget com id de outra carteira → não encontrado', async () => {
    const w2Budget = await createBudget(w2, { categoryId: w2CategoryId, limitCents: 10_000 });

    expect(await getBudget(w1, w2Budget.id)).toBeNull();
    await expect(updateBudget(w1, w2Budget.id, { limitCents: 1 })).rejects.toThrow();
    await expect(deleteBudget(w1, w2Budget.id)).rejects.toThrow();
  });

  it('createBudget em W1 referenciando categoria de W2 → categoria não encontrada', async () => {
    await expect(createBudget(w1, { categoryId: w2CategoryId, limitCents: 10_000 })).rejects.toThrow();
  });
});

describe('AC10 — contas a pagar (bills)', () => {
  it('getBill/updateBill/markBillStatus com id de outra carteira → não encontrado', async () => {
    const w2Bill = await createBill(w2, { description: 'Conta W2', amountCents: 1_000, dueDate: '2030-01-10' });

    expect(await getBill(w1, w2Bill.id, '2030-01-01')).toBeNull();
    await expect(updateBill(w1, w2Bill.id, { amountCents: 1 })).rejects.toThrow();
    const result = await markBillStatus(w1, w2Bill.id, { status: 'paid', paidDate: '2030-01-10' }, '2030-01-10');
    expect(result.outcome).toBe('not_found');
  });

  it('createBill em W1 referenciando conta/categoria de W2 → não encontrada', async () => {
    await expect(
      createBill(w1, { description: 'x', amountCents: 100, dueDate: '2030-01-01', accountId: w2AccountId }),
    ).rejects.toThrow('Conta não encontrada.');
    await expect(
      createBill(w1, { description: 'x', amountCents: 100, dueDate: '2030-01-01', categoryId: w2CategoryId }),
    ).rejects.toThrow('Categoria não encontrada.');
  });
});

describe('AC10 — regras recorrentes', () => {
  it('getRecurringRule/updateRecurringRule/deactivateRecurringRule com id de outra carteira → não encontrado', async () => {
    const w2Rule = await createRecurringRule(w2, {
      accountId: w2AccountId,
      type: 'expense',
      amountCents: 500,
      description: 'Regra W2',
      frequency: 'monthly',
      startDate: '2030-01-01',
    });

    expect(await getRecurringRule(w1, w2Rule.id)).toBeNull();
    await expect(updateRecurringRule(w1, w2Rule.id, { amountCents: 1 })).rejects.toThrow();
    await expect(deactivateRecurringRule(w1, w2Rule.id)).rejects.toThrow();
  });

  it('createRecurringRule em W1 referenciando conta de W2 → não encontrada', async () => {
    await expect(
      createRecurringRule(w1, {
        accountId: w2AccountId,
        type: 'expense',
        amountCents: 100,
        description: 'x',
        frequency: 'monthly',
        startDate: '2030-01-01',
      }),
    ).rejects.toThrow('Conta não encontrada.');
  });
});

describe('AC10 — rotas /api/v1 (dal/apiV1)', () => {
  it('getTransactionView/findAccount/findCategoryById não enxergam dado de outra carteira', async () => {
    const { findAccount, findCategoryById, getTransactionView } = await import('@/server/dal/apiV1');

    const w2Tx = await createTransaction(w2, {
      accountId: w2AccountId,
      type: 'expense',
      amountCents: 100,
      occurredOn: '2030-01-01',
      description: 'Gasto view W2',
      source: 'manual',
    });

    expect(await getTransactionView(w1, w2Tx.id)).toBeNull();
    expect(await findAccount(w1, { id: w2AccountId })).toBeNull();
    expect(await findCategoryById(w1, w2CategoryId, 'expense')).toBeNull();
  });
});

describe('AC10 — presets de importação', () => {
  it('listCsvImportPresets/saveCsvImportPreset com conta de outra carteira → não encontrada', async () => {
    const { listCsvImportPresets, saveCsvImportPreset } = await import('@/server/dal/importPresets');
    await expect(listCsvImportPresets(w1, w2AccountId)).rejects.toThrow('Conta não encontrada.');
    await expect(
      saveCsvImportPreset(w1, w2AccountId, { name: 'x', delimiter: ',', dateColumn: 'd', descriptionColumn: 'desc' }),
    ).rejects.toThrow('Conta não encontrada.');
  });
});

describe('AC10 — meta-teste: nenhuma Server Action aceita walletId do cliente', () => {
  const ACTION_FILES = [
    'accounts.ts',
    'apiKeys.ts',
    'auth.ts',
    'bills.ts',
    'budgets.ts',
    'categories.ts',
    'imports.ts',
    'members.ts',
    'recurring.ts',
    'transactions.ts',
  ];

  for (const file of ACTION_FILES) {
    it(`server/actions/${file} nunca lê "walletId" de formData/params do cliente`, () => {
      const source = readFileSync(path.resolve(__dirname, `../../src/server/actions/${file}`), 'utf8');
      // `walletId` da CARTEIRA ATIVA só pode vir do `WalletContext` resolvido
      // por `requireWalletContext()` — nunca de `formData.get('walletId')` ou
      // de um parâmetro de função pego direto do cliente.
      //
      // Exceção: `apiKeys.ts` também usa "walletId" como SELETOR de qual
      // carteira VINCULADA gerenciar (owner administrando chaves de carteiras
      // que criou para terceiros, §4.4.5) — não é a carteira ativa da
      // requisição. Esse valor é sempre revalidado em `requireManagedWallet`
      // (`wallets.createdByUserId = ctx.userId`) antes de qualquer leitura ou
      // escrita, então o padrão genérico seria um falso positivo aqui.
      if (file === 'apiKeys.ts') {
        expect(source).toMatch(/requireManagedWallet|createManagedApiKey|listManagedApiKeys|updateManagedApiKeyScopes|revokeManagedApiKey/);
        return;
      }
      expect(source).not.toMatch(/formData\.get\(['"]walletId['"]\)/);
      expect(source).not.toMatch(/searchParams\.get\(['"]walletId['"]\)/);
    });
  }
});
