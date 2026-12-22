import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createLinkedWallet } from '@/server/dal/members';
import { createTestWalletContext, registerSessionUserResolver } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/** Testa `src/server/actions/apiKeys.ts` ponta a ponta contra PGlite. */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId: string;
let walletId: string;

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions api keys' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-apikeys.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  walletId = wallet!.id;
  registerSessionUserResolver(async () => userId);
}, 60_000);

describe('server/actions/apiKeys', () => {
  it('createApiKeyAction: nome vazio ou sem escopos retorna erro', async () => {
    const { createApiKeyAction } = await import('@/server/actions/apiKeys');
    expect(
      await createApiKeyAction({ status: 'idle' }, buildFormData({ name: '', scopes: 'transactions:write' })),
    ).toMatchObject({ status: 'error' });
    expect(
      await createApiKeyAction({ status: 'idle' }, buildFormData({ name: 'Assistente' })),
    ).toMatchObject({ status: 'error' });
  });

  it('createApiKeyAction: sucesso retorna o texto plano uma única vez', async () => {
    const { createApiKeyAction } = await import('@/server/actions/apiKeys');
    const fd = new FormData();
    fd.append('name', 'Assistente WhatsApp');
    fd.append('scopes', 'transactions:write');
    fd.append('scopes', 'transactions:read');

    const result = await createApiKeyAction({ status: 'idle' }, fd);
    expect(result.status).toBe('created');
    if (result.status !== 'created') throw new Error('unreachable');
    expect(result.plaintext).toBeTruthy();
    expect(result.name).toBe('Assistente WhatsApp');
    expect(result.prefix).toBeTruthy();
  });

  it('updateApiKeyScopesAction: edita os escopos sem revogar/recriar a chave', async () => {
    const { createApiKeyAction, updateApiKeyScopesAction } = await import('@/server/actions/apiKeys');
    const { listApiKeys } = await import('@/server/dal/apiKeys');

    const fd = new FormData();
    fd.append('name', 'Assistente editável');
    fd.append('scopes', 'transactions:write');
    const created = await createApiKeyAction({ status: 'idle' }, fd);
    if (created.status !== 'created') throw new Error('unreachable');

    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const [key] = await listApiKeys(ctx);
    expect(key).toBeDefined();

    expect(await updateApiKeyScopesAction('not-a-uuid', ['transactions:write'])).toMatchObject({ ok: false });
    expect(await updateApiKeyScopesAction(key!.id, [])).toMatchObject({ ok: false });

    const updated = await updateApiKeyScopesAction(key!.id, ['transactions:read', 'bills:read']);
    expect(updated).toEqual({ ok: true });

    const [refreshed] = await listApiKeys(ctx);
    expect(refreshed!.scopes.sort()).toEqual(['bills:read', 'transactions:read']);
  });

  it('revokeApiKeyAction: id inválido, inexistente e sucesso revogando a chave criada', async () => {
    const { listApiKeys } = await import('@/server/dal/apiKeys');

    const { revokeApiKeyAction } = await import('@/server/actions/apiKeys');
    expect(await revokeApiKeyAction('not-a-uuid')).toMatchObject({ ok: false });
    expect(await revokeApiKeyAction(crypto.randomUUID())).toMatchObject({ ok: false });

    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const [key] = await listApiKeys(ctx);
    expect(key).toBeDefined();

    const revoked = await revokeApiKeyAction(key!.id);
    expect(revoked).toEqual({ ok: true });

    const revokedAgain = await revokeApiKeyAction(key!.id);
    expect(revokedAgain).toMatchObject({ ok: false });
  });

  it('chaves de carteira vinculada: owner gerencia sem ser membro, e a chave autentica via verifyApiKey', async () => {
    const { createManagedApiKeyAction, updateManagedApiKeyScopesAction, revokeManagedApiKeyAction } = await import(
      '@/server/actions/apiKeys'
    );
    const { verifyApiKey } = await import('@/server/dal/apiKeys');

    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const linked = await createLinkedWallet(ctx, 'Carteira dos pais', 'pais@actions-apikeys.test', 'owner@actions-apikeys.test');
    expect(linked.kind).toBe('created');
    if (linked.kind !== 'created') throw new Error('unreachable');

    const fd = new FormData();
    fd.append('walletId', linked.walletId);
    fd.append('name', 'Assistente dos pais');
    fd.append('scopes', 'transactions:write');
    const created = await createManagedApiKeyAction({ status: 'idle' }, fd);
    expect(created.status).toBe('created');
    if (created.status !== 'created') throw new Error('unreachable');

    const verified = await verifyApiKey(testDb, created.plaintext);
    expect(verified).toMatchObject({ walletId: linked.walletId, userId });

    const managedCtx = createTestWalletContext({ db: testDb, walletId: linked.walletId, userId });
    const { listManagedApiKeys } = await import('@/server/dal/apiKeys');
    const [key] = await listManagedApiKeys(managedCtx, linked.walletId);
    expect(key).toBeDefined();

    const updated = await updateManagedApiKeyScopesAction(linked.walletId, key!.id, ['transactions:read']);
    expect(updated).toEqual({ ok: true });

    const revoked = await revokeManagedApiKeyAction(linked.walletId, key!.id);
    expect(revoked).toEqual({ ok: true });
    expect(await verifyApiKey(testDb, created.plaintext)).toBeNull();

    // Outro usuário (não criou a carteira) não pode gerenciar as chaves dela.
    const [stranger] = await testDb
      .insert(users)
      .values({ email: 'estranho@actions-apikeys.test', walletId, role: 'member' })
      .returning();
    const strangerCtx = createTestWalletContext({ db: testDb, walletId, userId: stranger!.id });
    await expect(
      (await import('@/server/dal/apiKeys')).createManagedApiKey(strangerCtx, linked.walletId, {
        name: 'Invasor',
        scopes: ['transactions:write'],
      }),
    ).rejects.toThrow();
  });
});
