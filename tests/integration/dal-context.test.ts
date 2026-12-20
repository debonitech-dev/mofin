import { beforeAll, describe, expect, it } from 'vitest';
import { financialAccounts, users, wallets } from '@/server/db/schema';
import {
  checkPossibleDuplicate,
  createTestWalletContext,
  createTransaction,
  loadWalletContextForUser,
} from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

let db: TestDb;

beforeAll(async () => {
  db = await createMigratedTestDb();
}, 60_000);

describe('dal/context', () => {
  it('loadWalletContextForUser retorna carteira e papel do usuário', async () => {
    const [wallet] = await db.insert(wallets).values({ name: 'Família' }).returning();
    const [user] = await db
      .insert(users)
      .values({ email: 'owner@example.test', walletId: wallet!.id, role: 'owner' })
      .returning();

    const ctx = await loadWalletContextForUser(db, user!.id);
    expect(ctx).toMatchObject({ walletId: wallet!.id, userId: user!.id, role: 'owner' });
  });

  it('loadWalletContextForUser retorna null para usuário sem carteira ou inexistente', async () => {
    const [user] = await db
      .insert(users)
      .values({ email: 'sem-carteira@example.test' })
      .returning();
    expect(await loadWalletContextForUser(db, user!.id)).toBeNull();
    expect(await loadWalletContextForUser(db, '00000000-0000-0000-0000-000000000000')).toBeNull();
  });

  it('createTestWalletContext monta contexto injetável', () => {
    const ctx = createTestWalletContext({ db, walletId: 'w', userId: 'u', apiKeyId: 'k' });
    expect(ctx).toMatchObject({ walletId: 'w', userId: 'u', role: 'owner', apiKeyId: 'k' });
    expect(ctx.db).toBe(db);
  });

  it('createTransaction (T2.2) cria o lançamento de verdade; checkPossibleDuplicate (T2.5) ainda retorna null', async () => {
    const [wallet] = await db.insert(wallets).values({ name: 'Carteira de teste' }).returning();
    const [user] = await db
      .insert(users)
      .values({ email: 'autor@example.test', walletId: wallet!.id, role: 'owner' })
      .returning();
    const [account] = await db
      .insert(financialAccounts)
      .values({ walletId: wallet!.id, name: 'Carteira', type: 'checking', isDefault: true })
      .returning();

    const ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: user!.id });
    const created = await createTransaction(ctx, {
      type: 'expense',
      amountCents: 100,
      occurredOn: '2026-12-20',
      description: 'x',
      source: 'manual',
    });
    expect(created).toMatchObject({
      walletId: wallet!.id,
      accountId: account!.id,
      accountInferred: true,
      amountCents: 100,
    });

    expect(
      await checkPossibleDuplicate(ctx, {
        accountId: account!.id,
        type: 'expense',
        amountCents: 100,
        occurredOn: '2026-12-20',
        description: 'x',
      }),
    ).toBeNull();
  });
});
