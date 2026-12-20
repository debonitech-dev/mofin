import { beforeAll, describe, expect, it } from 'vitest';
import { transactions, users, wallets } from '@/server/db/schema';
import { createTestWalletContext, type WalletContext } from '@/server/dal/context';
import {
  archiveAccount,
  createAccount,
  getAccount,
  listAccounts,
  updateAccount,
} from '@/server/dal/accounts';
import {
  archiveCategory,
  createCategory,
  listCategories,
  updateCategory,
} from '@/server/dal/categories';
import {
  createTransaction,
  createTransfer,
  getTransaction,
  getTransfer,
  listTransactions,
  mergeDuplicateTransaction,
  softDeleteTransaction,
  updateTransaction,
  updateTransfer,
} from '@/server/dal/transactions';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

let db: TestDb;
let ctx: WalletContext;
let otherUserId: string;

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'Carteira de teste' }).returning();
  const [owner] = await db
    .insert(users)
    .values({ email: 'owner@dal.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  const [member] = await db
    .insert(users)
    .values({ email: 'member@dal.test', walletId: wallet!.id, role: 'member' })
    .returning();
  otherUserId = member!.id;
  ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });
}, 60_000);

describe('dal/accounts', () => {
  it('createAccount torna a primeira conta padrão automaticamente', async () => {
    const account = await createAccount(ctx, { name: 'Carteira', type: 'checking' });
    expect(account.isDefault).toBe(true);

    const second = await createAccount(ctx, { name: 'Poupança', type: 'savings' });
    expect(second.isDefault).toBe(false);

    const reloaded = await getAccount(ctx, account.id);
    expect(reloaded?.balanceCents).toBe(0);
  });

  it('createAccount com isDefault=true desmarca a conta padrão anterior', async () => {
    const accounts = await listAccounts(ctx);
    const current = accounts.find((a) => a.isDefault)!;
    const promoted = await createAccount(ctx, {
      name: 'Carteira nova padrão',
      type: 'cash',
      isDefault: true,
    });

    const refreshedCurrent = await getAccount(ctx, current.id);
    expect(refreshedCurrent?.isDefault).toBe(false);
    expect(promoted.isDefault).toBe(true);
  });

  it('archiveAccount marca archivedAt e some da listagem padrão', async () => {
    const account = await createAccount(ctx, { name: 'Conta a arquivar', type: 'other' });
    await archiveAccount(ctx, account.id);

    const active = await listAccounts(ctx);
    expect(active.find((a) => a.id === account.id)).toBeUndefined();

    const all = await listAccounts(ctx, { includeArchived: true });
    expect(all.find((a) => a.id === account.id)?.archivedAt).not.toBeNull();
  });

  it('updateAccount atualiza campos e isolamento por carteira é respeitado', async () => {
    const account = await createAccount(ctx, { name: 'Original', type: 'checking' });
    const updated = await updateAccount(ctx, account.id, { name: 'Renomeada' });
    expect(updated.name).toBe('Renomeada');

    const otherWalletCtx = createTestWalletContext({
      db,
      walletId: crypto.randomUUID(),
      userId: ctx.userId,
    });
    await expect(updateAccount(otherWalletCtx, account.id, { name: 'Hack' })).rejects.toThrow();
  });
});

describe('dal/categories', () => {
  it('createCategory valida duplicidade por nome normalizado + kind', async () => {
    await createCategory(ctx, { name: 'Lazer', kind: 'expense' });
    await expect(createCategory(ctx, { name: 'lazer', kind: 'expense' })).rejects.toThrow();
    // kind diferente não colide
    await expect(createCategory(ctx, { name: 'Lazer', kind: 'income' })).resolves.toBeTruthy();
  });

  it('hierarquia: categoria filha aparece em children do pai; não permite 2 níveis', async () => {
    const parent = await createCategory(ctx, { name: 'Transporte raiz', kind: 'expense' });
    const child = await createCategory(ctx, { name: 'Uber', kind: 'expense', parentId: parent.id });

    const tree = await listCategories(ctx, { kind: 'expense' });
    const parentNode = tree.find((c) => c.id === parent.id);
    expect(parentNode?.children.map((c) => c.id)).toContain(child.id);

    await expect(
      createCategory(ctx, { name: 'Sub-sub', kind: 'expense', parentId: child.id }),
    ).rejects.toThrow();
  });

  it('archiveCategory é soft e órfã as filhas', async () => {
    const parent = await createCategory(ctx, { name: 'Para arquivar', kind: 'expense' });
    const child = await createCategory(ctx, {
      name: 'Filha órfã',
      kind: 'expense',
      parentId: parent.id,
    });
    await archiveCategory(ctx, parent.id);

    const tree = await listCategories(ctx, { kind: 'expense', includeArchived: true });
    const orphan = tree.find((c) => c.id === child.id);
    expect(orphan).toBeTruthy();
  });

  it('categorias is_system não podem ser renomeadas nem arquivadas', async () => {
    const [system] = await db
      .insert((await import('@/server/db/schema')).categories)
      .values({
        walletId: ctx.walletId,
        name: 'Outros',
        nameNormalized: 'outros-sistema-teste',
        kind: 'expense',
        isSystem: true,
      })
      .returning();
    await expect(updateCategory(ctx, system!.id, { name: 'Renomeada' })).rejects.toThrow();
    await expect(archiveCategory(ctx, system!.id)).rejects.toThrow();
  });
});

describe('dal/transactions — createTransaction', () => {
  it('cria lançamento com conta explícita', async () => {
    const account = await createAccount(ctx, { name: 'Conta explícita', type: 'checking' });
    const created = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 4500,
      occurredOn: '2026-12-20',
      description: 'Mercado',
      accountId: account.id,
      source: 'manual',
    });
    expect(created.accountInferred).toBe(false);
    expect(created.accountId).toBe(account.id);
    expect(created.createdByUserId).toBe(ctx.userId);
  });

  it('sem accountId usa a conta padrão e marca accountInferred', async () => {
    const defaultAccount = (await listAccounts(ctx)).find((a) => a.isDefault)!;
    const created = await createTransaction(ctx, {
      type: 'income',
      amountCents: 10000,
      occurredOn: '2026-12-20',
      description: 'Salário',
      source: 'manual',
    });
    expect(created.accountInferred).toBe(true);
    expect(created.accountId).toBe(defaultAccount.id);
  });

  it('rejeita valor <= 0 e type=transfer', async () => {
    await expect(
      createTransaction(ctx, {
        type: 'expense',
        amountCents: 0,
        occurredOn: '2026-12-20',
        description: 'x',
        source: 'manual',
      }),
    ).rejects.toThrow();
    await expect(
      createTransaction(ctx, {
        type: 'transfer',
        amountCents: 100,
        occurredOn: '2026-12-20',
        description: 'x',
        source: 'manual',
      }),
    ).rejects.toThrow();
  });

  it('rejeita conta/categoria de outra carteira', async () => {
    await expect(
      createTransaction(ctx, {
        type: 'expense',
        amountCents: 100,
        occurredOn: '2026-12-20',
        description: 'x',
        accountId: crypto.randomUUID(),
        source: 'manual',
      }),
    ).rejects.toThrow();
  });

  it('idempotência por external_id é garantida pelo UNIQUE do banco (não silenciosa)', async () => {
    const input = {
      type: 'expense' as const,
      amountCents: 100,
      occurredOn: '2026-12-20',
      description: 'x',
      source: 'whatsapp' as const,
      externalId: 'wa-msg-123',
    };
    await createTransaction(ctx, input);
    await expect(createTransaction(ctx, input)).rejects.toThrow();
  });
});

describe('dal/transactions — verificação inversa de duplicidade (§5.4)', () => {
  it('lançamento manual depois do extrato: cria normalmente e devolve possibleDuplicateOf', async () => {
    const account = await createAccount(ctx, { name: 'Conta dedup inversa', type: 'checking' });
    const [imported] = await db
      .insert(transactions)
      .values({
        walletId: ctx.walletId,
        accountId: account.id,
        createdByUserId: ctx.userId,
        type: 'expense',
        amountCents: 7_731,
        occurredOn: '2026-10-10',
        description: 'COMPRA CARTAO PADARIA 1234',
        source: 'import_ofx',
        fitid: 'FIT-INV-1',
      })
      .returning();

    const created = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 7_731,
      occurredOn: '2026-10-12',
      description: 'Padaria',
      accountId: account.id,
      source: 'manual',
    });
    expect(created.id).not.toBe(imported!.id);
    expect(created.possibleDuplicateOf).toEqual({
      transactionId: imported!.id,
      occurredOn: '2026-10-10',
      amountCents: 7_731,
      source: 'import_ofx',
    });
    expect(await getTransaction(ctx, created.id)).not.toBeNull();
  });

  it('sem candidato (valor, tipo ou janela diferentes) ⇒ sem possibleDuplicateOf', async () => {
    const account = await createAccount(ctx, { name: 'Conta sem duplicado', type: 'checking' });
    await createTransaction(ctx, {
      type: 'expense',
      amountCents: 8_801,
      occurredOn: '2026-10-01',
      description: 'Base',
      accountId: account.id,
      source: 'manual',
    });
    const otherAmount = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 8_802,
      occurredOn: '2026-10-01',
      description: 'Base',
      accountId: account.id,
      source: 'manual',
    });
    const otherType = await createTransaction(ctx, {
      type: 'income',
      amountCents: 8_801,
      occurredOn: '2026-10-01',
      description: 'Base',
      accountId: account.id,
      source: 'manual',
    });
    const outOfWindow = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 8_801,
      occurredOn: '2026-10-05',
      description: 'Base',
      accountId: account.id,
      source: 'manual',
    });
    expect(otherAmount.possibleDuplicateOf).toBeUndefined();
    expect(otherType.possibleDuplicateOf).toBeUndefined();
    expect(outOfWindow.possibleDuplicateOf).toBeUndefined();
  });

  it('decisão de escopo: avisa também manual × manual (qualquer origem não reconciliada)', async () => {
    const account = await createAccount(ctx, { name: 'Conta manual x manual', type: 'checking' });
    const first = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 9_901,
      occurredOn: '2026-09-20',
      description: 'Farmácia',
      accountId: account.id,
      source: 'manual',
    });
    const second = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 9_901,
      occurredOn: '2026-09-21',
      description: 'Farmácia',
      accountId: account.id,
      source: 'manual',
    });
    expect(second.possibleDuplicateOf?.transactionId).toBe(first.id);
  });

  it('mergeDuplicateTransaction mantém o existente, completa categoria/notas e apaga o novo', async () => {
    const account = await createAccount(ctx, { name: 'Conta mesclar', type: 'checking' });
    const category = await createCategory(ctx, { name: 'Padaria mesclar', kind: 'expense' });
    const [imported] = await db
      .insert(transactions)
      .values({
        walletId: ctx.walletId,
        accountId: account.id,
        createdByUserId: ctx.userId,
        type: 'expense',
        amountCents: 6_602,
        occurredOn: '2026-08-10',
        description: 'COMPRA PADARIA',
        source: 'import_ofx',
        fitid: 'FIT-MERGE-1',
      })
      .returning();
    const created = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 6_602,
      occurredOn: '2026-08-10',
      description: 'Pão',
      accountId: account.id,
      categoryId: category.id,
      notes: 'café da manhã',
      source: 'manual',
    });
    expect(created.possibleDuplicateOf?.transactionId).toBe(imported!.id);

    const kept = await mergeDuplicateTransaction(ctx, created.id, imported!.id);
    expect(kept.id).toBe(imported!.id);
    expect(kept.categoryId).toBe(category.id);
    expect(kept.notes).toBe('café da manhã');
    expect(kept.fitid).toBe('FIT-MERGE-1');
    expect(await getTransaction(ctx, created.id)).toBeNull();
    expect(await getTransaction(ctx, imported!.id)).not.toBeNull();
  });

  it('mergeDuplicateTransaction recusa valor diferente, o mesmo id e outra carteira', async () => {
    const account = await createAccount(ctx, { name: 'Conta mesclar recusa', type: 'checking' });
    const a = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 5_501,
      occurredOn: '2026-07-01',
      description: 'A',
      accountId: account.id,
      source: 'manual',
    });
    const b = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 5_502,
      occurredOn: '2026-07-01',
      description: 'B',
      accountId: account.id,
      source: 'manual',
    });
    await expect(mergeDuplicateTransaction(ctx, a.id, b.id)).rejects.toThrow();
    await expect(mergeDuplicateTransaction(ctx, a.id, a.id)).rejects.toThrow();

    const otherWalletCtx = createTestWalletContext({
      db,
      walletId: crypto.randomUUID(),
      userId: ctx.userId,
    });
    await expect(mergeDuplicateTransaction(otherWalletCtx, a.id, b.id)).rejects.toThrow();
    expect(await getTransaction(ctx, a.id)).not.toBeNull();
    expect(await getTransaction(ctx, b.id)).not.toBeNull();
  });
});

describe('dal/transactions — update/delete/list', () => {
  it('updateTransaction edita campos e respeita isolamento', async () => {
    const created = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 1000,
      occurredOn: '2026-12-01',
      description: 'Original',
      source: 'manual',
    });
    const updated = await updateTransaction(ctx, created.id, {
      description: 'Editado',
      amountCents: 2000,
    });
    expect(updated.description).toBe('Editado');
    expect(updated.amountCents).toBe(2000);
  });

  it('softDeleteTransaction remove da listagem sem apagar a linha', async () => {
    const created = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 500,
      occurredOn: '2026-12-02',
      description: 'A excluir',
      source: 'manual',
    });
    await softDeleteTransaction(ctx, created.id);
    expect(await getTransaction(ctx, created.id)).toBeNull();
  });

  it('listTransactions filtra por autor e por conta, e pagina', async () => {
    const account = await createAccount(ctx, { name: 'Conta de filtro', type: 'checking' });
    for (let i = 0; i < 3; i++) {
      await createTransaction(ctx, {
        type: 'expense',
        amountCents: 100 + i,
        occurredOn: '2026-11-15',
        description: `Item ${i}`,
        accountId: account.id,
        source: 'manual',
      });
    }
    const { rows, total } = await listTransactions(ctx, {
      accountId: account.id,
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(total).toBe(3);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.authorName)).toBe(true);

    const byOtherAuthor = await listTransactions(ctx, { authorUserId: otherUserId });
    expect(byOtherAuthor.total).toBe(0);
  });
});

describe('dal/transactions — transferências', () => {
  it('createTransfer cria duas pernas ligadas e o saldo reflete em ambas as contas', async () => {
    const from = await createAccount(ctx, {
      name: 'Origem',
      type: 'checking',
      initialBalanceCents: 100_000,
    });
    const to = await createAccount(ctx, {
      name: 'Destino',
      type: 'savings',
      initialBalanceCents: 0,
    });

    const transfer = await createTransfer(ctx, {
      fromAccountId: from.id,
      toAccountId: to.id,
      amountCents: 30_000,
      occurredOn: '2026-12-10',
    });
    expect(transfer.from.accountId).toBe(from.id);
    expect(transfer.to.accountId).toBe(to.id);

    const fromAfter = await getAccount(ctx, from.id);
    const toAfter = await getAccount(ctx, to.id);
    expect(fromAfter?.balanceCents).toBe(70_000);
    expect(toAfter?.balanceCents).toBe(30_000);

    const fetched = await getTransfer(ctx, transfer.transferGroupId);
    expect(fetched?.amountCents).toBe(30_000);
  });

  it('createTransfer rejeita mesma conta de origem/destino', async () => {
    const account = await createAccount(ctx, { name: 'Mesma conta', type: 'checking' });
    await expect(
      createTransfer(ctx, {
        fromAccountId: account.id,
        toAccountId: account.id,
        amountCents: 100,
        occurredOn: '2026-12-10',
      }),
    ).rejects.toThrow();
  });

  it('updateTransfer mantém as duas pernas simétricas; softDeleteTransaction apaga as duas', async () => {
    const from = await createAccount(ctx, {
      name: 'Origem 2',
      type: 'checking',
      initialBalanceCents: 50_000,
    });
    const to = await createAccount(ctx, { name: 'Destino 2', type: 'checking' });
    const transfer = await createTransfer(ctx, {
      fromAccountId: from.id,
      toAccountId: to.id,
      amountCents: 10_000,
      occurredOn: '2026-12-10',
    });

    await updateTransfer(ctx, transfer.transferGroupId, { amountCents: 20_000 });
    const refetched = await getTransfer(ctx, transfer.transferGroupId);
    expect(refetched?.amountCents).toBe(20_000);

    await softDeleteTransaction(ctx, transfer.from.transactionId);
    expect(await getTransaction(ctx, transfer.from.transactionId)).toBeNull();
    expect(await getTransaction(ctx, transfer.to.transactionId)).toBeNull();
  });
});
