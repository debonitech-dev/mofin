import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import { createBudget } from '@/server/dal/budgets';
import { createCategory } from '@/server/dal/categories';
import { createTestWalletContext, registerSessionUserResolver, type WalletContext } from '@/server/dal/context';
import { getZeroBasedState } from '@/server/dal/zeroBased';
import { getWalletBudgetMode } from '@/server/dal/zeroBasedCore';
import { todayIso } from '@/server/api/schemas';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

/**
 * Testa `src/server/actions/zeroBased.ts` ponta a ponta contra PGlite: erro
 * tipado → `{ok:false, code, message}` amigável (nunca a mensagem crua da
 * API), zod rejeitando ids/valores, gating de owner, prévia sem escrita,
 * idempotência por `externalId` e desfazer. Usa a data real (`todayIso()`).
 */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let ctx: WalletContext;
let ownerId: string;
let memberId: string;
let sessionUserId: string;
let mercado: string;
let lazer: string;
let feira: string;

/** Mensagem amigável: nunca cita rotas/campos da API v1. */
function expectFriendly(message: string) {
  expect(message).not.toMatch(/\/api\/|PATCH|POST|Idempotency-Key|confirm: true/);
}

async function actions() {
  return import('@/server/actions/zeroBased');
}

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions base zero' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-zbb.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  const [member] = await testDb
    .insert(users)
    .values({ email: 'member@actions-zbb.test', walletId: wallet!.id, role: 'member' })
    .returning();
  ownerId = owner!.id;
  memberId = member!.id;
  sessionUserId = ownerId;
  registerSessionUserResolver(async () => sessionUserId);
  ctx = createTestWalletContext({ db: testDb, walletId: wallet!.id, userId: ownerId });
  await createAccount(ctx, {
    name: 'Conta corrente',
    type: 'checking',
    currency: 'BRL',
    isDefault: true,
    initialBalanceCents: 100_000,
  });
  mercado = (await createCategory(ctx, { name: 'Mercado', kind: 'expense' })).id;
  lazer = (await createCategory(ctx, { name: 'Lazer', kind: 'expense' })).id;
  feira = (await createCategory(ctx, { name: 'Feira', kind: 'expense', parentId: mercado })).id;
  await createBudget(ctx, { categoryId: lazer, limitCents: 20_000 });
}, 60_000);

describe('server/actions/zeroBased', () => {
  it('antes de ativar: escrita no ledger ⇒ zero_based_disabled amigável', async () => {
    const { allocateAction } = await actions();
    const result = await allocateAction({ categoryId: mercado, operation: 'set', amount: '10,00' });
    expect(result).toMatchObject({ ok: false, code: 'zero_based_disabled' });
    if (!result.ok) expectFriendly(result.message);
  });

  it('não-owner: prévia, ativar e desativar ⇒ owner_required', async () => {
    const { previewActivateZeroBasedAction, activateZeroBasedAction, deactivateZeroBasedAction } = await actions();
    sessionUserId = memberId;
    try {
      for (const result of [
        await previewActivateZeroBasedAction(),
        await activateZeroBasedAction(),
        await deactivateZeroBasedAction(),
      ]) {
        expect(result).toMatchObject({ ok: false, code: 'owner_required' });
        if (!result.ok) expectFriendly(result.message);
      }
    } finally {
      sessionUserId = ownerId;
    }
    expect((await getWalletBudgetMode(ctx)).mode).toBe('classic');
  });

  it('prévia não grava; startMonth inválido é recusado; confirmação ativa', async () => {
    const { previewActivateZeroBasedAction, activateZeroBasedAction } = await actions();
    expect(await previewActivateZeroBasedAction({ startMonth: 'abc' })).toMatchObject({
      ok: false,
      code: 'month_out_of_range',
    });
    expect(await previewActivateZeroBasedAction({ startMonth: '2999-01' })).toMatchObject({
      ok: false,
      code: 'month_out_of_range',
    });

    const preview = await previewActivateZeroBasedAction();
    expect(preview).toMatchObject({
      ok: true,
      preview: { alreadyActive: false, openingCents: 100_000, readyToAssignCents: 100_000, pendingCards: [] },
    });
    expect((await getWalletBudgetMode(ctx)).mode).toBe('classic');

    const activated = await activateZeroBasedAction();
    expect(activated).toMatchObject({ ok: true, activated: true, readyToAssignCents: 100_000 });
    expect((await getWalletBudgetMode(ctx)).mode).toBe('zero_based');
  });

  it('atribuir: validação de id/valor/operação; subcategoria ⇒ category_not_root; set é idempotente', async () => {
    const { allocateAction } = await actions();
    expect(await allocateAction({ categoryId: 'x', operation: 'set', amount: '1,00' })).toMatchObject({
      ok: false,
      code: 'category_not_found',
    });
    expect(await allocateAction({ categoryId: mercado, operation: 'assign', amount: '0,00' })).toMatchObject({
      ok: false,
      code: 'invalid_amount',
    });
    expect(await allocateAction({ categoryId: mercado, operation: 'set', amount: 'abc' })).toMatchObject({
      ok: false,
      code: 'invalid_amount',
    });
    expect(
      await allocateAction({ categoryId: mercado, operation: 'bogus' as never, amount: '1,00' }),
    ).toMatchObject({ ok: false, code: 'invalid_request' });
    const sub = await allocateAction({ categoryId: feira, operation: 'set', amount: '1,00' });
    expect(sub).toMatchObject({ ok: false, code: 'category_not_root' });
    if (!sub.ok) expectFriendly(sub.message);

    const set = await allocateAction({ categoryId: mercado, operation: 'set', amount: '300,00' });
    expect(set).toMatchObject({ ok: true, changed: true, deltaCents: 30_000, availableCents: 30_000 });
    const again = await allocateAction({ categoryId: mercado, operation: 'set', amount: '300,00' });
    expect(again).toMatchObject({ ok: true, changed: false, deltaCents: 0 });
  });

  it('assign com externalId repetido não duplica', async () => {
    const { allocateAction } = await actions();
    const externalId = crypto.randomUUID();
    const first = await allocateAction({ categoryId: mercado, operation: 'assign', amount: '50,00', externalId });
    expect(first).toMatchObject({ ok: true, changed: true });
    const replay = await allocateAction({ categoryId: mercado, operation: 'assign', amount: '50,00', externalId });
    expect(replay).toMatchObject({ ok: true, changed: false });
    const state = await getZeroBasedState(ctx, { today: todayIso() });
    expect(state.envelopes.find((e) => e.categoryId === mercado)?.assignedCents).toBe(35_000);
  });

  it('mover: mesma categoria, saldo insuficiente, sucesso idempotente e desfazer', async () => {
    const { moveBetweenCategoriesAction, reverseAllocationGroupAction } = await actions();
    const same = await moveBetweenCategoriesAction({
      fromCategoryId: mercado,
      toCategoryId: mercado,
      amount: '1,00',
      externalId: crypto.randomUUID(),
    });
    expect(same).toMatchObject({ ok: false, code: 'same_category' });

    expect(
      await moveBetweenCategoriesAction({
        fromCategoryId: mercado,
        toCategoryId: lazer,
        amount: '1,00',
        externalId: 'not-a-uuid',
      }),
    ).toMatchObject({ ok: false, code: 'invalid_request' });

    const tooMuch = await moveBetweenCategoriesAction({
      fromCategoryId: mercado,
      toCategoryId: lazer,
      amount: '9.999,00',
      externalId: crypto.randomUUID(),
    });
    expect(tooMuch).toMatchObject({ ok: false, code: 'insufficient_category_balance' });
    if (!tooMuch.ok) expectFriendly(tooMuch.message);

    const externalId = crypto.randomUUID();
    const moved = await moveBetweenCategoriesAction({
      fromCategoryId: mercado,
      toCategoryId: lazer,
      amount: '100,00',
      externalId,
    });
    expect(moved).toMatchObject({ ok: true, changed: true, amountCents: 10_000 });
    const replay = await moveBetweenCategoriesAction({
      fromCategoryId: mercado,
      toCategoryId: lazer,
      amount: '100,00',
      externalId,
    });
    expect(replay).toMatchObject({ ok: true, changed: false });

    expect(await reverseAllocationGroupAction({ groupId: 'x' })).toMatchObject({ ok: false, code: 'not_found' });
    expect(await reverseAllocationGroupAction({ groupId: crypto.randomUUID() })).toMatchObject({
      ok: false,
      code: 'not_found',
    });
    if (!moved.ok) throw new Error('move falhou');
    expect(await reverseAllocationGroupAction({ groupId: moved.groupId })).toMatchObject({
      ok: true,
      changed: true,
    });
    expect(await reverseAllocationGroupAction({ groupId: moved.groupId })).toMatchObject({
      ok: true,
      changed: false,
    });
    const state = await getZeroBasedState(ctx, { today: todayIso() });
    expect(state.envelopes.find((e) => e.categoryId === lazer)?.assignedCents).toBe(0);
  });

  it('distribuir pelas metas preenche a meta e repetir não duplica', async () => {
    const { autoFillAction, reverseAllocationGroupAction } = await actions();
    const filled = await autoFillAction();
    expect(filled).toMatchObject({ ok: true, filledCount: 1, filledCents: 20_000, unfunded: [] });
    const again = await autoFillAction();
    expect(again).toMatchObject({ ok: true, groupId: null, filledCount: 0 });
    expect(await autoFillAction({ month: '13-2020' })).toMatchObject({ ok: false, code: 'month_out_of_range' });
    if (!filled.ok || !filled.groupId) throw new Error('autofill falhou');
    expect(await reverseAllocationGroupAction({ groupId: filled.groupId })).toMatchObject({ ok: true, changed: true });
  });

  it('desativar volta ao clássico (idempotente)', async () => {
    const { deactivateZeroBasedAction } = await actions();
    expect(await deactivateZeroBasedAction()).toMatchObject({ ok: true, deactivated: true });
    expect(await deactivateZeroBasedAction()).toMatchObject({ ok: true, deactivated: false });
    expect((await getWalletBudgetMode(ctx)).mode).toBe('classic');
  });
});
