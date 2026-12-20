import { beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import {
  apiKeys,
  bills,
  budgets,
  categories,
  financialAccounts,
  importBatches,
  importRows,
  recurringRules,
  transactions,
  users,
  wallets,
} from '@/server/db/schema';
import { DEFAULT_CATEGORIES, normalizeCategoryName, seedDefaultCategories } from '@/server/db/seed/categories';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

const FK_VIOLATION = '23503';
const UNIQUE_VIOLATION = '23505';
const CHECK_VIOLATION = '23514';

/** Drizzle embrulha o erro do Postgres; o SQLSTATE fica em `cause.code`. */
async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught, `esperava erro SQLSTATE ${code}`).toBeDefined();
  const err = caught as { code?: string; cause?: { code?: string } };
  expect(err.cause?.code ?? err.code).toBe(code);
}

let db: TestDb;

interface Fixture {
  walletId: string;
  userId: string;
  accountId: string;
  categoryId: string;
}

let seq = 0;

async function createWalletFixture(): Promise<Fixture> {
  seq += 1;
  const [wallet] = await db.insert(wallets).values({ name: `Carteira ${seq}` }).returning();
  const [user] = await db
    .insert(users)
    .values({ email: `pessoa${seq}@example.test`, walletId: wallet!.id, role: 'owner' })
    .returning();
  const [account] = await db
    .insert(financialAccounts)
    .values({ walletId: wallet!.id, name: 'Banco', type: 'checking', isDefault: true })
    .returning();
  const [category] = await db
    .insert(categories)
    .values({ walletId: wallet!.id, name: 'Mercado', nameNormalized: 'mercado', kind: 'expense' })
    .returning();
  return { walletId: wallet!.id, userId: user!.id, accountId: account!.id, categoryId: category!.id };
}

function baseTransaction(f: Fixture) {
  return {
    walletId: f.walletId,
    accountId: f.accountId,
    createdByUserId: f.userId,
    type: 'expense' as const,
    amountCents: 8000,
    occurredOn: '2026-12-20',
    description: 'Mercado',
    source: 'manual' as const,
  };
}

beforeAll(async () => {
  db = await createMigratedTestDb();
}, 60_000);

describe('FKs compostas (isolamento entre carteiras no banco)', () => {
  it('não permite criar transaction com account_id de outra carteira', async () => {
    const a = await createWalletFixture();
    const b = await createWalletFixture();
    await expectPgError(
      db.insert(transactions).values({ ...baseTransaction(a), accountId: b.accountId }),
      FK_VIOLATION,
    );
  });

  it('não permite category_id de outra carteira', async () => {
    const a = await createWalletFixture();
    const b = await createWalletFixture();
    await expectPgError(
      db.insert(transactions).values({ ...baseTransaction(a), categoryId: b.categoryId }),
      FK_VIOLATION,
    );
  });

  it('aceita referências da própria carteira e category_id nulo', async () => {
    const a = await createWalletFixture();
    const [withCategory] = await db
      .insert(transactions)
      .values({ ...baseTransaction(a), categoryId: a.categoryId })
      .returning();
    const [withoutCategory] = await db.insert(transactions).values(baseTransaction(a)).returning();
    expect(withCategory?.categoryId).toBe(a.categoryId);
    expect(withoutCategory?.categoryId).toBeNull();
  });

  it('não permite recurring_rule, import_batch e api_key de outra carteira em transactions', async () => {
    const a = await createWalletFixture();
    const b = await createWalletFixture();
    const [ruleB] = await db
      .insert(recurringRules)
      .values({
        walletId: b.walletId,
        createdByUserId: b.userId,
        accountId: b.accountId,
        type: 'expense',
        amountCents: 1000,
        description: 'Aluguel',
        frequency: 'monthly',
        startDate: '2026-01-01',
        nextOccurrence: '2027-01-01',
      })
      .returning();
    const [batchB] = await db
      .insert(importBatches)
      .values({
        walletId: b.walletId,
        accountId: b.accountId,
        uploadedByUserId: b.userId,
        format: 'ofx',
        fileSha256: 'a'.repeat(64),
      })
      .returning();
    const [keyB] = await db
      .insert(apiKeys)
      .values({
        walletId: b.walletId,
        userId: b.userId,
        name: 'Kafas',
        prefix: 'fin_live_ab12',
        keyHash: `${seq}`.padEnd(64, 'f'),
      })
      .returning();

    await expectPgError(
      db.insert(transactions).values({ ...baseTransaction(a), recurringRuleId: ruleB!.id, recurringOccurrence: '2026-12-01' }),
      FK_VIOLATION,
    );
    await expectPgError(
      db.insert(transactions).values({ ...baseTransaction(a), importBatchId: batchB!.id }),
      FK_VIOLATION,
    );
    await expectPgError(db.insert(transactions).values({ ...baseTransaction(a), apiKeyId: keyB!.id }), FK_VIOLATION);
  });

  it('não permite import_batches/import_rows/bills/budgets/categories cruzando carteiras', async () => {
    const a = await createWalletFixture();
    const b = await createWalletFixture();
    const [txB] = await db.insert(transactions).values(baseTransaction(b)).returning();

    await expectPgError(
      db.insert(importBatches).values({
        walletId: a.walletId,
        accountId: b.accountId,
        uploadedByUserId: a.userId,
        format: 'csv',
        fileSha256: 'b'.repeat(64),
      }),
      FK_VIOLATION,
    );

    const [batchA] = await db
      .insert(importBatches)
      .values({
        walletId: a.walletId,
        accountId: a.accountId,
        uploadedByUserId: a.userId,
        format: 'csv',
        fileSha256: 'c'.repeat(64),
      })
      .returning();
    const row = {
      batchId: batchA!.id,
      walletId: a.walletId,
      rowIndex: 0,
      occurredOn: '2026-12-20',
      amountCents: 100,
      type: 'expense' as const,
      description: 'x',
      fingerprint: 'd'.repeat(64),
      decision: 'match' as const,
    };
    await expectPgError(db.insert(importRows).values({ ...row, matchedTransactionId: txB!.id }), FK_VIOLATION);
    await expectPgError(db.insert(importRows).values({ ...row, suggestedCategoryId: b.categoryId }), FK_VIOLATION);

    const bill = {
      walletId: a.walletId,
      createdByUserId: a.userId,
      description: 'Fatura',
      amountCents: 80000,
      dueDate: '2026-12-27',
    };
    await expectPgError(db.insert(bills).values({ ...bill, accountId: b.accountId }), FK_VIOLATION);
    await expectPgError(db.insert(bills).values({ ...bill, categoryId: b.categoryId }), FK_VIOLATION);
    await expectPgError(db.insert(bills).values({ ...bill, paidTransactionId: txB!.id }), FK_VIOLATION);

    await expectPgError(
      db.insert(budgets).values({ walletId: a.walletId, categoryId: b.categoryId, limitCents: 1000 }),
      FK_VIOLATION,
    );
    await expectPgError(
      db.insert(categories).values({
        walletId: a.walletId,
        name: 'Sub',
        nameNormalized: 'sub',
        kind: 'expense',
        parentId: b.categoryId,
      }),
      FK_VIOLATION,
    );
  });
});

describe('UNIQUEs parciais de dedup em transactions (respeitam deleted_at IS NULL)', () => {
  async function softDelete(id: string) {
    await db.update(transactions).set({ deletedAt: new Date() }).where(eq(transactions.id, id));
  }

  it('(wallet_id, source, external_id): retry do WhatsApp não duplica; após soft-delete reinsere', async () => {
    const f = await createWalletFixture();
    const tx = { ...baseTransaction(f), source: 'whatsapp' as const, externalId: 'idem-1' };
    const [first] = await db.insert(transactions).values(tx).returning();
    await expectPgError(db.insert(transactions).values(tx), UNIQUE_VIOLATION);

    const conflict = await db.insert(transactions).values(tx).onConflictDoNothing().returning();
    expect(conflict).toHaveLength(0);

    await softDelete(first!.id);
    const again = await db.insert(transactions).values(tx).returning();
    expect(again).toHaveLength(1);
  });

  it('(account_id, fitid): reimportar OFX após "Desfazer importação" volta a inserir', async () => {
    const f = await createWalletFixture();
    const tx = { ...baseTransaction(f), source: 'import_ofx' as const, fitid: 'FIT123' };
    const [first] = await db.insert(transactions).values(tx).returning();
    expect(await db.insert(transactions).values(tx).onConflictDoNothing().returning()).toHaveLength(0);

    await softDelete(first!.id);
    expect(await db.insert(transactions).values(tx).onConflictDoNothing().returning()).toHaveLength(1);

    const active = await db
      .select()
      .from(transactions)
      .where(and(eq(transactions.accountId, f.accountId), eq(transactions.fitid, 'FIT123'), isNull(transactions.deletedAt)));
    expect(active).toHaveLength(1);
  });

  it('(account_id, import_fingerprint): CSV idem', async () => {
    const f = await createWalletFixture();
    const tx = { ...baseTransaction(f), source: 'import_csv' as const, importFingerprint: 'e'.repeat(64) };
    const [first] = await db.insert(transactions).values(tx).returning();
    await expectPgError(db.insert(transactions).values(tx), UNIQUE_VIOLATION);

    await softDelete(first!.id);
    expect(await db.insert(transactions).values(tx).returning()).toHaveLength(1);
  });

  it('(recurring_rule_id, recurring_occurrence): cron 2x não duplica; após soft-delete reinsere', async () => {
    const f = await createWalletFixture();
    const [rule] = await db
      .insert(recurringRules)
      .values({
        walletId: f.walletId,
        createdByUserId: f.userId,
        accountId: f.accountId,
        type: 'expense',
        amountCents: 150000,
        description: 'Aluguel',
        frequency: 'monthly',
        startDate: '2026-01-05',
        nextOccurrence: '2027-01-05',
      })
      .returning();
    const tx = {
      ...baseTransaction(f),
      source: 'recurring' as const,
      recurringRuleId: rule!.id,
      recurringOccurrence: '2026-12-05',
    };
    const [first] = await db.insert(transactions).values(tx).returning();
    await expectPgError(db.insert(transactions).values(tx), UNIQUE_VIOLATION);

    await softDelete(first!.id);
    expect(await db.insert(transactions).values(tx).returning()).toHaveLength(1);
  });

  it('chaves nulas não conflitam (lançamentos manuais repetidos são legítimos)', async () => {
    const f = await createWalletFixture();
    await db.insert(transactions).values(baseTransaction(f));
    expect(await db.insert(transactions).values(baseTransaction(f)).returning()).toHaveLength(1);
  });

  it('amount_cents precisa ser > 0', async () => {
    const f = await createWalletFixture();
    await expectPgError(db.insert(transactions).values({ ...baseTransaction(f), amountCents: 0 }), CHECK_VIOLATION);
  });
});

describe('budgets UNIQUE NULLS NOT DISTINCT (wallet_id, category_id, month)', () => {
  it('duas linhas month=NULL na mesma categoria conflitam', async () => {
    const f = await createWalletFixture();
    await db.insert(budgets).values({ walletId: f.walletId, categoryId: f.categoryId, limitCents: 50000 });
    await expectPgError(
      db.insert(budgets).values({ walletId: f.walletId, categoryId: f.categoryId, limitCents: 60000 }),
      UNIQUE_VIOLATION,
    );
  });

  it('padrão (NULL) + override por mês convivem; mesmo mês duplicado conflita', async () => {
    const f = await createWalletFixture();
    await db.insert(budgets).values({ walletId: f.walletId, categoryId: f.categoryId, limitCents: 50000 });
    await db
      .insert(budgets)
      .values({ walletId: f.walletId, categoryId: f.categoryId, limitCents: 70000, month: '2026-12-01' });
    await expectPgError(
      db.insert(budgets).values({ walletId: f.walletId, categoryId: f.categoryId, limitCents: 1, month: '2026-12-01' }),
      UNIQUE_VIOLATION,
    );
  });

  it('month precisa ser o 1º dia do mês', async () => {
    const f = await createWalletFixture();
    await expectPgError(
      db.insert(budgets).values({ walletId: f.walletId, categoryId: f.categoryId, limitCents: 1, month: '2026-12-15' }),
      CHECK_VIOLATION,
    );
  });
});

describe('outras constraints', () => {
  it('import_batches: mesmo arquivo só pode estar committed uma vez por conta', async () => {
    const f = await createWalletFixture();
    const batch = {
      walletId: f.walletId,
      accountId: f.accountId,
      uploadedByUserId: f.userId,
      format: 'ofx' as const,
      fileSha256: '1'.repeat(64),
    };
    await db.insert(importBatches).values({ ...batch, status: 'committed' });
    await db.insert(importBatches).values({ ...batch, status: 'preview' });
    await expectPgError(db.insert(importBatches).values({ ...batch, status: 'committed' }), UNIQUE_VIOLATION);
  });

  it('financial_accounts: nome único (case-insensitive) entre contas ativas', async () => {
    const f = await createWalletFixture();
    await expectPgError(
      db.insert(financialAccounts).values({ walletId: f.walletId, name: 'BANCO', type: 'checking' }),
      UNIQUE_VIOLATION,
    );
    await db.update(financialAccounts).set({ archivedAt: new Date() }).where(eq(financialAccounts.id, f.accountId));
    expect(
      await db.insert(financialAccounts).values({ walletId: f.walletId, name: 'BANCO', type: 'checking' }).returning(),
    ).toHaveLength(1);
  });
});

describe('seed de categorias padrão', () => {
  it('cria as 16 categorias da §4.4 e é idempotente', async () => {
    const f = await createWalletFixture();
    // A fixture já criou "Mercado"; o seed não deve falhar nem duplicar.
    await seedDefaultCategories(db, f.walletId);
    await seedDefaultCategories(db, f.walletId);

    const rows = await db.select().from(categories).where(eq(categories.walletId, f.walletId));
    expect(rows).toHaveLength(DEFAULT_CATEGORIES.length);
    expect(rows.filter((c) => c.kind === 'expense')).toHaveLength(12);
    expect(rows.filter((c) => c.kind === 'income')).toHaveLength(4);
    expect(rows.filter((c) => c.isSystem).map((c) => `${c.kind}:${c.name}`).sort()).toEqual([
      'expense:A revisar',
      'expense:Outros',
      'income:Outros',
    ]);
    expect(rows.find((c) => c.name === 'Saúde')?.nameNormalized).toBe('saude');
  });

  it('normalizeCategoryName remove acentos, caixa e espaços extras', () => {
    expect(normalizeCategoryName('  Educação   Infantil ')).toBe('educacao infantil');
  });
});
