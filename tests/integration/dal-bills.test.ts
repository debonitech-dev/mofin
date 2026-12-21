import { beforeAll, describe, expect, it } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import {
  cancelBill,
  createBill,
  getBill,
  getBillTotals,
  listBills,
  markBillStatus,
  updateBill,
} from '@/server/dal/bills';
import { createCategory } from '@/server/dal/categories';
import { createTestWalletContext, type WalletContext } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

let db: TestDb;
let ctx: WalletContext;
let accountId: string;
let categoryId: string;

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'Carteira contas a pagar' }).returning();
  const [owner] = await db
    .insert(users)
    .values({ email: 'owner@bills.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });
  const account = await createAccount(ctx, { name: 'Conta contas a pagar', type: 'checking' });
  accountId = account.id;
  const category = await createCategory(ctx, { name: 'Boletos', kind: 'expense' });
  categoryId = category.id;
}, 60_000);

describe('dal/bills — criação e edição', () => {
  it('createBill valida valor e vínculos de categoria/conta', async () => {
    await expect(
      createBill(ctx, { description: 'Água', amountCents: 0, dueDate: '2030-01-10' }),
    ).rejects.toThrow('O valor da conta precisa ser maior que zero.');
    await expect(
      createBill(ctx, {
        description: 'Água',
        amountCents: 1000,
        dueDate: '2030-01-10',
        categoryId: crypto.randomUUID(),
      }),
    ).rejects.toThrow('Categoria não encontrada.');
    await expect(
      createBill(ctx, {
        description: 'Água',
        amountCents: 1000,
        dueDate: '2030-01-10',
        accountId: crypto.randomUUID(),
      }),
    ).rejects.toThrow('Conta não encontrada.');

    const bill = await createBill(ctx, {
      description: 'Água',
      amountCents: 1_000,
      dueDate: '2030-01-10',
      categoryId,
      accountId,
    });
    expect(bill.status).toBe('pending');

    const fetched = await getBill(ctx, bill.id, '2030-01-01');
    expect(fetched).toMatchObject({ id: bill.id, isOverdue: false, category: { id: categoryId, name: 'Boletos' } });

    const otherCtx = createTestWalletContext({ db, walletId: crypto.randomUUID(), userId: ctx.userId });
    expect(await getBill(otherCtx, bill.id, '2030-01-01')).toBeNull();
  });

  it('getBill calcula isOverdue só quando pendente e vencida', async () => {
    const bill = await createBill(ctx, { description: 'Luz', amountCents: 5_000, dueDate: '2030-02-10' });
    expect((await getBill(ctx, bill.id, '2030-02-05'))?.isOverdue).toBe(false);
    expect((await getBill(ctx, bill.id, '2030-02-11'))?.isOverdue).toBe(true);
  });

  it('updateBill valida, aplica patch e rejeita edição de conta paga/cancelada', async () => {
    const bill = await createBill(ctx, { description: 'Internet', amountCents: 2_000, dueDate: '2030-03-10' });
    const updated = await updateBill(ctx, bill.id, { amountCents: 2_500, description: 'Internet fibra' });
    expect(updated.amountCents).toBe(2_500);
    expect(updated.description).toBe('Internet fibra');

    await expect(updateBill(ctx, bill.id, { amountCents: -1 })).rejects.toThrow(
      'O valor da conta precisa ser maior que zero.',
    );
    await expect(updateBill(ctx, crypto.randomUUID(), { amountCents: 100 })).rejects.toThrow(
      'Conta a pagar não encontrada.',
    );

    await markBillStatus(ctx, bill.id, { status: 'paid', paidDate: '2030-03-10' }, '2030-03-10');
    await expect(updateBill(ctx, bill.id, { amountCents: 100 })).rejects.toThrow(
      'Só é possível editar uma conta pendente.',
    );
  });
});

describe('dal/bills — marcar como paga / cancelar (AC6b)', () => {
  it('marca como paga: cria transação ligada, some da lista de pendentes e some idempotente', async () => {
    const bill = await createBill(ctx, {
      description: 'Condomínio',
      amountCents: 80_000,
      dueDate: '2030-04-05',
      categoryId,
      accountId,
    });

    const result = await markBillStatus(ctx, bill.id, { status: 'paid', paidDate: '2030-04-05' }, '2030-04-05');
    expect(result.outcome).toBe('updated');
    if (result.outcome !== 'updated') throw new Error('unreachable');
    expect(result.bill.status).toBe('paid');
    expect(result.bill.paidTransactionId).toBeTruthy();

    const pending = await listBills(ctx, { status: 'pending', today: '2030-04-05' });
    expect(pending.find((b) => b.id === bill.id)).toBeUndefined();

    const paid = await listBills(ctx, { status: 'paid', today: '2030-04-05' });
    expect(paid.find((b) => b.id === bill.id)).toBeDefined();

    // Idempotência: marcar como paga de novo não cria segunda transação.
    const again = await markBillStatus(ctx, bill.id, { status: 'paid', paidDate: '2030-04-05' }, '2030-04-05');
    expect(again.outcome).toBe('unchanged');
    if (again.outcome !== 'unchanged') throw new Error('unreachable');
    expect(again.bill.paidTransactionId).toBe(result.bill.paidTransactionId);
  });

  it('marca como paga com conta diferente da conta padrão da bill', async () => {
    const otherAccount = await createAccount(ctx, { name: 'Outra conta', type: 'checking' });
    const bill = await createBill(ctx, { description: 'Gás', amountCents: 3_000, dueDate: '2030-05-05' });

    const result = await markBillStatus(
      ctx,
      bill.id,
      { status: 'paid', paidDate: '2030-05-05', accountId: otherAccount.id },
      '2030-05-05',
    );
    expect(result.outcome).toBe('updated');
    if (result.outcome !== 'updated') throw new Error('unreachable');
    expect(result.bill.accountId).toBe(otherAccount.id);
  });

  it('marcar como paga com accountId inexistente retorna account_not_found', async () => {
    const bill = await createBill(ctx, { description: 'TV a cabo', amountCents: 4_000, dueDate: '2030-06-05' });
    const result = await markBillStatus(
      ctx,
      bill.id,
      { status: 'paid', paidDate: '2030-06-05', accountId: crypto.randomUUID() },
      '2030-06-05',
    );
    expect(result.outcome).toBe('account_not_found');
  });

  it('cancelBill cancela conta pendente; conflita com conta já paga; idempotente se já cancelada', async () => {
    const bill = await createBill(ctx, { description: 'Streaming', amountCents: 1_000, dueDate: '2030-07-05' });
    const canceled = await cancelBill(ctx, bill.id, '2030-07-01');
    expect(canceled.outcome).toBe('updated');
    if (canceled.outcome !== 'updated') throw new Error('unreachable');
    expect(canceled.bill.status).toBe('canceled');

    const again = await cancelBill(ctx, bill.id, '2030-07-01');
    expect(again.outcome).toBe('unchanged');

    const paidBill = await createBill(ctx, { description: 'Academia', amountCents: 9_000, dueDate: '2030-08-05' });
    await markBillStatus(ctx, paidBill.id, { status: 'paid', paidDate: '2030-08-05' }, '2030-08-05');
    const conflict = await cancelBill(ctx, paidBill.id, '2030-08-05');
    expect(conflict.outcome).toBe('conflict');
    if (conflict.outcome !== 'conflict') throw new Error('unreachable');
    expect(conflict.currentStatus).toBe('paid');

    // Tentar pagar uma conta cancelada também conflita.
    const payCanceled = await markBillStatus(ctx, bill.id, { status: 'paid', paidDate: '2030-07-05' }, '2030-07-05');
    expect(payCanceled.outcome).toBe('conflict');
  });

  it('markBillStatus com id inexistente retorna not_found', async () => {
    const result = await markBillStatus(
      ctx,
      crypto.randomUUID(),
      { status: 'paid', paidDate: '2030-09-01' },
      '2030-09-01',
    );
    expect(result.outcome).toBe('not_found');
  });
});

describe('dal/bills — listBills e getBillTotals', () => {
  // Carteira dedicada: as bills pendentes deixadas pelos describes anteriores
  // (ex.: "TV a cabo" com account_not_found) continuam pendentes na mesma
  // carteira e inflariam os totais somados abaixo.
  let listCtx: WalletContext;

  beforeAll(async () => {
    const [wallet] = await db.insert(wallets).values({ name: 'Carteira listagem bills' }).returning();
    const [owner] = await db
      .insert(users)
      .values({ email: 'owner@list-bills.test', walletId: wallet!.id, role: 'owner' })
      .returning();
    listCtx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });
  });

  it('filtra por overdue (pendente e vencida) e por dueUntil', async () => {
    await createBill(listCtx, { description: 'Vencida', amountCents: 1_000, dueDate: '2030-10-01' });
    await createBill(listCtx, { description: 'A vencer logo', amountCents: 2_000, dueDate: '2030-10-20' });
    await createBill(listCtx, { description: 'Distante', amountCents: 3_000, dueDate: '2030-12-25' });

    const overdue = await listBills(listCtx, { status: 'overdue', today: '2030-10-15' });
    expect(overdue.every((b) => b.isOverdue)).toBe(true);
    expect(overdue.some((b) => b.description === 'Vencida')).toBe(true);
    expect(overdue.some((b) => b.description === 'Distante')).toBe(false);

    const dueWithin = await listBills(listCtx, { status: 'pending', today: '2030-10-15', dueUntil: '2030-10-22' });
    expect(dueWithin.some((b) => b.description === 'A vencer logo')).toBe(true);
    expect(dueWithin.some((b) => b.description === 'Distante')).toBe(false);

    const all = await listBills(listCtx, { status: 'all', today: '2030-10-15' });
    expect(all.length).toBe(3);
  });

  it('getBillTotals soma pendentes no período e vencidas até hoje, por carteira', async () => {
    const [otherWallet] = await db.insert(wallets).values({ name: 'Outra carteira bills' }).returning();
    const [otherOwner] = await db
      .insert(users)
      .values({ email: 'owner@other-bills.test', walletId: otherWallet!.id, role: 'owner' })
      .returning();
    const otherCtx = createTestWalletContext({ db, walletId: otherWallet!.id, userId: otherOwner!.id });
    await createBill(otherCtx, { description: 'De outra carteira', amountCents: 999_999, dueDate: '2030-10-10' });

    const totals = await getBillTotals(listCtx, { from: '2030-10-01', to: '2030-10-31', today: '2030-10-15' });
    // Pendentes com due_date em outubro: "Vencida" (1000) + "A vencer logo" (2000) = 3000.
    expect(totals.pendingCents).toBe(3_000);
    expect(totals.pendingCount).toBe(2);
    // Vencidas (pendente e due_date < hoje): só "Vencida".
    expect(totals.overdueCents).toBe(1_000);
    expect(totals.overdueCount).toBe(1);

    const otherTotals = await getBillTotals(otherCtx, {
      from: '2030-10-01',
      to: '2030-10-31',
      today: '2030-10-15',
    });
    expect(otherTotals.pendingCents).toBe(999_999);
  });
});
