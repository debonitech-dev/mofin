import { beforeAll, describe, expect, it } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import { createBudget } from '@/server/dal/budgets';
import { createCategory } from '@/server/dal/categories';
import { createTestWalletContext, type WalletContext } from '@/server/dal/context';
import {
  getBudgetProgress,
  getCategoryBreakdown,
  getMonthlyIncomeExpense,
  getWalletBalanceSummary,
} from '@/server/dal/reports';
import { createTransaction, createTransfer } from '@/server/dal/transactions';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

/**
 * AC7: fixture de 3 meses (out/nov/dez 2030) com despesas em 2 categorias,
 * receita e uma transferência, batendo exatamente nas agregações do dashboard.
 */

let db: TestDb;
let ctx: WalletContext;
let accountId: string;
let accountBId: string;
let marketId: string;
let transportId: string;
let salaryId: string;

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'Carteira relatórios' }).returning();
  const [owner] = await db
    .insert(users)
    .values({ email: 'owner@reports.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });

  const account = await createAccount(ctx, { name: 'Conta corrente', type: 'checking' });
  accountId = account.id;
  const accountB = await createAccount(ctx, { name: 'Poupança', type: 'savings' });
  accountBId = accountB.id;

  const market = await createCategory(ctx, { name: 'Mercado Relatórios', kind: 'expense' });
  marketId = market.id;
  const transport = await createCategory(ctx, { name: 'Transporte Relatórios', kind: 'expense' });
  transportId = transport.id;
  const salary = await createCategory(ctx, { name: 'Salário Relatórios', kind: 'income' });
  salaryId = salary.id;

  // Outubro/2030: 1 despesa de mercado.
  await createTransaction(ctx, {
    accountId,
    categoryId: marketId,
    type: 'expense',
    amountCents: 10_000,
    occurredOn: '2030-10-15',
    description: 'Mercado out',
    source: 'manual',
  });

  // Novembro/2030: mercado + transporte + salário + transferência (não conta como receita/despesa).
  await createTransaction(ctx, {
    accountId,
    categoryId: marketId,
    type: 'expense',
    amountCents: 20_000,
    occurredOn: '2030-11-05',
    description: 'Mercado nov',
    source: 'manual',
  });
  await createTransaction(ctx, {
    accountId,
    categoryId: transportId,
    type: 'expense',
    amountCents: 5_000,
    occurredOn: '2030-11-10',
    description: 'Uber nov',
    source: 'manual',
  });
  await createTransaction(ctx, {
    accountId,
    categoryId: salaryId,
    type: 'income',
    amountCents: 300_000,
    occurredOn: '2030-11-01',
    description: 'Salário nov',
    source: 'manual',
  });
  await createTransfer(ctx, {
    fromAccountId: accountId,
    toAccountId: accountBId,
    amountCents: 50_000,
    occurredOn: '2030-11-20',
    description: 'Poupança nov',
  });

  // Dezembro/2030: só mercado, estourando o orçamento.
  await createTransaction(ctx, {
    accountId,
    categoryId: marketId,
    type: 'expense',
    amountCents: 30_000,
    occurredOn: '2030-12-02',
    description: 'Mercado dez',
    source: 'manual',
  });

  await createBudget(ctx, { categoryId: marketId, limitCents: 25_000, month: '2030-12-01' });
}, 60_000);

describe('dal/reports — getWalletBalanceSummary', () => {
  it('soma o saldo de todas as contas e lista por conta', async () => {
    const summary = await getWalletBalanceSummary(ctx);
    const accountBalance = summary.accounts.find((a) => a.id === accountId)!;
    const accountBBalance = summary.accounts.find((a) => a.id === accountBId)!;

    // Conta corrente: -10000 -20000 -5000 +300000 -50000 (transferência) -30000 (dez) = 185000
    expect(accountBalance.balanceCents).toBe(185_000);
    // Poupança: +50000 (entrada da transferência)
    expect(accountBBalance.balanceCents).toBe(50_000);
    expect(summary.totalCents).toBe(accountBalance.balanceCents + accountBBalance.balanceCents);
  });

  it('exclui voucher/voucher_fuel do saldo total, mas lista o saldo da própria conta', async () => {
    const before = await getWalletBalanceSummary(ctx);
    const voucher = await createAccount(ctx, { name: 'Vale-alimentação', type: 'voucher', initialBalanceCents: 10_000 });

    const after = await getWalletBalanceSummary(ctx);
    const voucherAccount = after.accounts.find((a) => a.id === voucher.id);
    expect(voucherAccount?.balanceCents).toBe(10_000);
    // Saldo total não muda com a entrada do voucher.
    expect(after.totalCents).toBe(before.totalCents);
  });
});

describe('dal/reports — getCategoryBreakdown (AC7 donut)', () => {
  it('soma despesas por categoria no mês informado, maior → menor, ignorando outros meses', async () => {
    const breakdown = await getCategoryBreakdown(ctx, '2030-11');
    expect(breakdown).toHaveLength(2);
    expect(breakdown[0]).toMatchObject({ categoryId: marketId, amountCents: 20_000 });
    expect(breakdown[1]).toMatchObject({ categoryId: transportId, amountCents: 5_000 });
  });

  it('mês sem despesas retorna lista vazia', async () => {
    expect(await getCategoryBreakdown(ctx, '2029-01')).toEqual([]);
  });
});

describe('dal/reports — getMonthlyIncomeExpense (AC7 barras)', () => {
  it('bate exatamente com a fixture de 3 meses e preenche meses vazios com 0', async () => {
    const months = await getMonthlyIncomeExpense(ctx, { reference: '2030-12', monthsBack: 3 });
    expect(months.map((m) => m.month)).toEqual(['2030-10', '2030-11', '2030-12']);

    const oct = months.find((m) => m.month === '2030-10')!;
    expect(oct).toMatchObject({ incomeCents: 0, expenseCents: 10_000 });

    const nov = months.find((m) => m.month === '2030-11')!;
    expect(nov).toMatchObject({ incomeCents: 300_000, expenseCents: 25_000 });

    const dec = months.find((m) => m.month === '2030-12')!;
    expect(dec).toMatchObject({ incomeCents: 0, expenseCents: 30_000 });
  });

  it('mês de referência sem nenhum lançamento aparece zerado', async () => {
    const months = await getMonthlyIncomeExpense(ctx, { reference: '2031-06', monthsBack: 1 });
    expect(months).toEqual([
      { month: '2031-06', incomeCents: 0, expenseCents: 0, pendingExpenseCents: 0 },
    ]);
  });
});

describe('dal/reports — getBudgetProgress (AC6 banner)', () => {
  it('categoria com orçamento estourado aparece com status exceeded e pct correto', async () => {
    const progress = await getBudgetProgress(ctx, '2030-12');
    const market = progress.find((p) => p.categoryId === marketId)!;
    expect(market.limitCents).toBe(25_000);
    expect(market.spentCents).toBe(30_000);
    expect(market.status).toBe('exceeded');
    expect(market.pct).toBeCloseTo(1.2, 5);
  });

  it('categoria sem orçamento no mês não aparece no progresso', async () => {
    const progress = await getBudgetProgress(ctx, '2030-11');
    expect(progress.find((p) => p.categoryId === marketId)).toBeUndefined();
  });

  it('isolamento: carteira sem lançamentos/orçamentos retorna tudo zerado/vazio', async () => {
    const [otherWallet] = await db.insert(wallets).values({ name: 'Outra carteira' }).returning();
    const [otherOwner] = await db
      .insert(users)
      .values({ email: 'owner@other-reports.test', walletId: otherWallet!.id, role: 'owner' })
      .returning();
    const otherCtx = createTestWalletContext({ db, walletId: otherWallet!.id, userId: otherOwner!.id });

    expect(await getBudgetProgress(otherCtx, '2030-12')).toEqual([]);
    expect(await getCategoryBreakdown(otherCtx, '2030-12')).toEqual([]);
    const balance = await getWalletBalanceSummary(otherCtx);
    expect(balance.totalCents).toBe(0);
    expect(balance.accounts).toEqual([]);
  });
});
