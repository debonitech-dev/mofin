import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createTestWalletContext, registerSessionUserResolver } from '@/server/dal/context';
import { listPendingInvitations } from '@/server/dal/members';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { buildFormData } from '../helpers/action-context';

/**
 * Testa as Server Actions de convite/remoção de membros
 * (`src/server/actions/members.ts`) que passam por `requireWalletContext()`
 * — `createWalletAction`/`acceptInvitationAction` chamam `auth()` e
 * `getEnv()` diretamente (fora do escopo deste arquivo: exigiriam mockar
 * `@/server/auth` e todas as variáveis de ambiente obrigatórias).
 */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));
// `@/server/actions/members` importa `@/server/auth` (Auth.js) só para
// `createWalletAction`/`acceptInvitationAction` (fora do escopo deste
// arquivo — ver nota de topo). Mocamos para não puxar `next-auth` de
// verdade, que falha ao resolver `next/server` neste ambiente Vitest.
vi.mock('@/server/auth', () => ({ auth: vi.fn() }));

let ownerId: string;
let memberId: string;
let walletId: string;

beforeAll(async () => {
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions members' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-members.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  const [member] = await testDb
    .insert(users)
    .values({ email: 'member@actions-members.test', walletId: wallet!.id, role: 'member' })
    .returning();
  ownerId = owner!.id;
  memberId = member!.id;
  walletId = wallet!.id;
}, 60_000);

describe('server/actions/members', () => {
  it('inviteMemberAction: owner convida com sucesso; membro comum é proibido', async () => {
    const { inviteMemberAction } = await import('@/server/actions/members');

    registerSessionUserResolver(async () => ownerId);
    const invited = await inviteMemberAction(undefined, buildFormData({ email: 'novo@convidado.test' }));
    expect(invited).toMatchObject({ notice: expect.stringContaining('Convite criado') });

    registerSessionUserResolver(async () => memberId);
    const forbidden = await inviteMemberAction(undefined, buildFormData({ email: 'outro@convidado.test' }));
    expect(forbidden).toEqual({ error: 'Apenas o dono da carteira pode convidar.' });
  });

  it('inviteMemberAction: e-mail inválido ou já membro retorna erro específico', async () => {
    registerSessionUserResolver(async () => ownerId);
    const { inviteMemberAction } = await import('@/server/actions/members');

    expect(await inviteMemberAction(undefined, buildFormData({ email: 'invalido' }))).toEqual({
      error: 'Informe um e-mail válido.',
    });
    expect(
      await inviteMemberAction(undefined, buildFormData({ email: 'member@actions-members.test' })),
    ).toEqual({ error: 'Esse e-mail já participa de uma carteira.' });
  });

  it('revokeInvitationAction: id ausente/inválido é no-op; owner revoga convite existente', async () => {
    const { revokeInvitationAction } = await import('@/server/actions/members');

    registerSessionUserResolver(async () => ownerId);
    await revokeInvitationAction(buildFormData({ invitationId: 'not-a-uuid' })); // não lança

    const ctx = createTestWalletContext({ db: testDb, walletId, userId: ownerId });
    const [invitation] = await listPendingInvitations(ctx);
    expect(invitation).toBeDefined();

    await revokeInvitationAction(buildFormData({ invitationId: invitation!.id }));
    const afterRevoke = await listPendingInvitations(ctx);
    expect(afterRevoke.find((i) => i.id === invitation!.id)).toBeUndefined();
  });

  it('removeMemberAction: id ausente/inválido é no-op; owner remove membro (zera wallet_id)', async () => {
    const { removeMemberAction } = await import('@/server/actions/members');
    registerSessionUserResolver(async () => ownerId);

    await removeMemberAction(buildFormData({ userId: 'not-a-uuid' })); // não lança
    await removeMemberAction(buildFormData({ userId: memberId }));

    const [row] = await testDb.select({ walletId: users.walletId }).from(users).where(eq(users.id, memberId));
    expect(row?.walletId).toBeNull();
  });
});
