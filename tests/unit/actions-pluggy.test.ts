import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { financialAccounts, pluggyCredentials, users, wallets } from '@/server/db/schema';
import { registerSessionUserResolver } from '@/server/dal/context';
import { domainErrorMessage } from '@/lib/domain-error-messages';
import { PluggyApiError, setPluggyClientFactoryForTests } from '@/server/pluggy/client';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/**
 * Server Actions do Open Finance (`server/actions/pluggy.ts`): credencial
 * validada antes de gravar e nunca devolvida; prévia/confirmação/desvínculo
 * com erros de domínio amigáveis.
 */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId = '';
let accountId = '';
const VALID_CLIENT = 'cli-ok';

beforeAll(async () => {
  process.env.PLUGGY_CRED_KEY = randomBytes(32).toString('base64');
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions OF' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-of.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  registerSessionUserResolver(async () => userId);
  const [account] = await testDb
    .insert(financialAccounts)
    .values({ walletId: wallet!.id, name: 'Corrente', type: 'checking' })
    .returning();
  accountId = account!.id;

  setPluggyClientFactoryForTests((credentials) => {
    const guard = () => {
      if (credentials.clientId !== VALID_CLIENT) throw new PluggyApiError('auth_failed');
    };
    return {
      async getItem(itemId) {
        guard();
        return { id: itemId, status: 'UPDATED', connectorName: 'Banco' };
      },
      async listAccounts() {
        guard();
        return [
          { id: 'acc-1', type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'CC', number: '1', balance: 100, currencyCode: 'BRL' },
        ];
      },
      async listTransactions() {
        guard();
        return [];
      },
      async createConnectToken() {
        guard();
        return 'token-123';
      },
    };
  });
}, 60_000);

afterAll(() => setPluggyClientFactoryForTests(null));

describe('server/actions/pluggy', () => {
  it('sem credencial: prévia devolve erro amigável pluggy_credentials_missing', async () => {
    const { previewLinkPluggyAccountAction } = await import('@/server/actions/pluggy');
    const result = await previewLinkPluggyAccountAction({ itemId: 'item-1', pluggyAccountId: 'acc-1', accountId });
    expect(result).toEqual({
      ok: false,
      code: 'pluggy_credentials_missing',
      message: domainErrorMessage('pluggy_credentials_missing'),
    });
  });

  it('credencial recusada pela Pluggy não é gravada', async () => {
    const { savePluggyCredentialsAction } = await import('@/server/actions/pluggy');
    const result = await savePluggyCredentialsAction(
      { status: 'idle' },
      buildFormData({ clientId: 'errado', clientSecret: 'x' }),
    );
    expect(result).toEqual({ status: 'error', message: domainErrorMessage('pluggy_credentials_invalid') });
    expect(await testDb.select().from(pluggyCredentials)).toHaveLength(0);
  });

  it('credencial válida é gravada cifrada e a resposta não a contém', async () => {
    const { savePluggyCredentialsAction } = await import('@/server/actions/pluggy');
    const result = await savePluggyCredentialsAction(
      { status: 'idle' },
      buildFormData({ clientId: VALID_CLIENT, clientSecret: 'segredo-super' }),
    );
    expect(result).toEqual({ status: 'ok' });
    expect(JSON.stringify(result)).not.toContain('segredo-super');
    const [row] = await testDb.select().from(pluggyCredentials).where(eq(pluggyCredentials.userId, userId));
    expect(row!.clientSecretEnc).not.toContain('segredo-super');
  });

  it('token do widget e lista de contas do item', async () => {
    const { createPluggyConnectTokenAction, listPluggyItemAccountsAction } = await import('@/server/actions/pluggy');
    expect(await createPluggyConnectTokenAction()).toEqual({ ok: true, accessToken: 'token-123' });
    const listed = await listPluggyItemAccountsAction('item-1');
    expect(listed).toMatchObject({ ok: true, accounts: [{ pluggyAccountId: 'acc-1', linkable: true }] });
  });

  it('prévia → confirmação (exige o valor visto na prévia) → desvínculo', async () => {
    const { previewLinkPluggyAccountAction, linkPluggyAccountAction, unlinkPluggyAccountAction } = await import(
      '@/server/actions/pluggy'
    );
    const input = { itemId: 'item-1', pluggyAccountId: 'acc-1', accountId };
    const preview = await previewLinkPluggyAccountAction(input);
    if (!preview.ok) throw new Error(preview.message);
    expect(preview.preview).toMatchObject({ newInitialBalanceCents: 10_000, canConfirm: true });

    // Sem o valor da prévia ⇒ recusado antes de chegar ao DAL.
    expect(await linkPluggyAccountAction(input as never)).toMatchObject({ ok: false, code: 'invalid_request' });

    const linked = await linkPluggyAccountAction({ ...input, expectedNewInitialBalanceCents: 10_000 });
    expect(linked).toMatchObject({ ok: true, result: { accountId, newInitialBalanceCents: 10_000 } });

    expect(await unlinkPluggyAccountAction(accountId)).toEqual({ ok: true });
    expect(await unlinkPluggyAccountAction(accountId)).toMatchObject({ ok: false, code: 'pluggy_account_not_linked' });
  });
});
