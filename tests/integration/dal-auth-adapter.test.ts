import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { authAccounts, authVerificationTokens, users } from '@/server/db/schema';
import { createAuthAdapter, replaceVerificationToken } from '@/server/dal/authAdapter';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

let db: TestDb;
let userId: string;

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [user] = await db.insert(users).values({ email: 'adapter@auth.test' }).returning();
  userId = user!.id;
}, 60_000);

describe('dal/authAdapter — createAuthAdapter(db).linkAccount (§7.1)', () => {
  it('zera os tokens OAuth antes de persistir a conta vinculada', async () => {
    const adapter = createAuthAdapter(db);
    await adapter.linkAccount?.({
      userId,
      type: 'oauth',
      provider: 'google',
      providerAccountId: 'google-123',
      access_token: 'secret-access',
      refresh_token: 'secret-refresh',
      id_token: 'secret-id',
      expires_at: 123456,
      token_type: 'bearer',
      scope: 'email profile',
      session_state: 'state',
    });

    const [row] = await db
      .select()
      .from(authAccounts)
      .where(eq(authAccounts.providerAccountId, 'google-123'))
      .limit(1);

    expect(row).toBeDefined();
    expect(row?.access_token).toBeNull();
    expect(row?.refresh_token).toBeNull();
    expect(row?.id_token).toBeNull();
    expect(row?.expires_at).toBeNull();
    expect(row?.token_type).toBeNull();
    expect(row?.scope).toBeNull();
    expect(row?.session_state).toBeNull();
    expect(row?.userId).toBe(userId);
  });
});

describe('dal/authAdapter — replaceVerificationToken / createVerificationToken', () => {
  it('apaga tokens anteriores do mesmo identifier antes de gravar o novo', async () => {
    const identifier = 'otp@replace.test';
    const expires = new Date('2030-01-01T00:00:00Z');

    const first = await replaceVerificationToken(db, { identifier, token: '111111', expires });
    expect(first.token).toBe('111111');

    const second = await replaceVerificationToken(db, { identifier, token: '222222', expires });
    expect(second.token).toBe('222222');

    const rows = await db
      .select()
      .from(authVerificationTokens)
      .where(eq(authVerificationTokens.identifier, identifier));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token).toBe('222222');
  });

  it('createAuthAdapter(db).createVerificationToken usa o mesmo comportamento (substitui, não acumula)', async () => {
    const adapter = createAuthAdapter(db);
    const identifier = 'otp@adapter.test';
    const expires = new Date('2030-02-01T00:00:00Z');

    await adapter.createVerificationToken?.({ identifier, token: 'aaaaaa', expires });
    await adapter.createVerificationToken?.({ identifier, token: 'bbbbbb', expires });

    const rows = await db
      .select()
      .from(authVerificationTokens)
      .where(eq(authVerificationTokens.identifier, identifier));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token).toBe('bbbbbb');
  });

  it('identifiers diferentes não se afetam', async () => {
    await replaceVerificationToken(db, {
      identifier: 'a@isolamento.test',
      token: '000001',
      expires: new Date('2030-03-01T00:00:00Z'),
    });
    await replaceVerificationToken(db, {
      identifier: 'b@isolamento.test',
      token: '000002',
      expires: new Date('2030-03-01T00:00:00Z'),
    });

    const a = await db.select().from(authVerificationTokens).where(eq(authVerificationTokens.identifier, 'a@isolamento.test'));
    const b = await db.select().from(authVerificationTokens).where(eq(authVerificationTokens.identifier, 'b@isolamento.test'));
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
  });
});
