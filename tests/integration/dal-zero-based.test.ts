import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { budgetAllocations, budgets, users, wallets } from '@/server/db/schema';
import { createAccount, listAccounts, updateAccount } from '@/server/dal/accounts';
import { activateCardCycle, closeCardInvoice, payCardInvoice } from '@/server/dal/cardInvoices';
import { archiveCategory, createCategory, unarchiveCategory, updateCategory } from '@/server/dal/categories';
import { createTestWalletContext, type WalletContext } from '@/server/dal/context';
import { createTransaction, createTransfer } from '@/server/dal/transactions';
import {
  activateZeroBased,
  allocate,
  autoFillFromTargets,
  deactivateZeroBased,
  getZeroBasedState,
  listAllocationGroups,
  moveBetweenCategories,
  previewZeroBasedActivation,
  reverseAllocationGroup,
  ZeroBasedError,
  type ZeroBasedState,
} from '@/server/dal/zeroBased';
import { IN_BUDGET_ACCOUNT_TYPES } from '@/server/dal/zeroBasedCore';
import { todayIso } from '@/server/api/schemas';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

/**
 * Orçamento base zero (.omc/specs/spec-orcamento-base-zero.md) contra PGlite.
 * Datas fixas no futuro (2031); as funções do DAL recebem `today`
 * explicitamente. Início do orçamento: 2031-01; "hoje" = 2031-03-15.
 */

const TODAY = '2031-03-15';
let db: TestDb;

async function expectZbbError(promise: Promise<unknown>, code: string, status?: number) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ZeroBasedError);
  expect((error as ZeroBasedError).code).toBe(code);
  if (status) expect((error as ZeroBasedError).status).toBe(status);
  return error as ZeroBasedError;
}

async function newWallet(name: string, role: 'owner' | 'member' = 'owner'): Promise<WalletContext> {
  const [wallet] = await db.insert(wallets).values({ name }).returning();
  const [user] = await db
    .insert(users)
    .values({ email: `${crypto.randomUUID()}@zbb.test`, walletId: wallet!.id, role })
    .returning();
  return createTestWalletContext({ db, walletId: wallet!.id, userId: user!.id, role });
}

async function expense(
  ctx: WalletContext,
  accountId: string,
  amountCents: number,
  occurredOn: string,
  categoryId: string | null,
) {
  return createTransaction(ctx, {
    type: 'expense',
    amountCents,
    occurredOn,
    description: `despesa ${amountCents}`,
    categoryId,
    source: 'manual',
    accountId,
  });
}

async function income(
  ctx: WalletContext,
  accountId: string,
  amountCents: number,
  occurredOn: string,
  categoryId: string | null = null,
) {
  return createTransaction(ctx, {
    type: 'income',
    amountCents,
    occurredOn,
    description: `receita ${amountCents}`,
    categoryId,
    source: 'manual',
    accountId,
  });
}

/** Σ saldo das contas dentro do orçamento (todas as datas ≤ fim do mês corrente nos cenários). */
async function inBudgetCash(ctx: WalletContext): Promise<number> {
  const accounts = await listAccounts(ctx, { includeArchived: true });
  return accounts
    .filter((a) => (IN_BUDGET_ACCOUNT_TYPES as readonly string[]).includes(a.type))
    .reduce((sum, a) => sum + a.balanceCents, 0);
}

/**
 * INVARIANTE (correção 3 do Critic): RTA(T) + Σ_c available(c,T) +
 * Σ alocações de meses > T = caixa + cartões dentro do orçamento, para T = mês
 * corrente (cenários sem lançamento com data depois do fim de T).
 */
async function expectConservation(ctx: WalletContext, today = TODAY) {
  const state = await getZeroBasedState(ctx, { today });
  const future = (
    await db.select().from(budgetAllocations).where(eq(budgetAllocations.walletId, ctx.walletId))
  )
    .filter((a) => a.month > state.month && a.month >= state.startMonth)
    .reduce((s, a) => s + a.amountCents, 0);
  expect(state.readyToAssignCents + state.totals.availableCents + future).toBe(await inBudgetCash(ctx));
  return state;
}

function envelope(state: ZeroBasedState, categoryId: string) {
  return state.envelopes.find((e) => e.categoryId === categoryId);
}

beforeAll(async () => {
  db = await createMigratedTestDb();
}, 60_000);

describe('cenário completo (AC1–AC4, AC8–AC10) + invariante', () => {
  let ctx: WalletContext;
  let checking: string;
  let card: string;
  let investment: string;
  let voucher: string;
  let mercado: string;
  let feira: string;
  let lazer: string;
  let salario: string;

  beforeAll(async () => {
    ctx = await newWallet('ZBB cenário');
    checking = (await createAccount(ctx, { name: 'Corrente', type: 'checking', currency: 'BRL', initialBalanceCents: 100_000 })).id;
    card = (await createAccount(ctx, { name: 'Cartão', type: 'credit_card', currency: 'BRL' })).id;
    investment = (await createAccount(ctx, { name: 'Invest', type: 'investment', currency: 'BRL', initialBalanceCents: 50_000 })).id;
    voucher = (await createAccount(ctx, { name: 'VR', type: 'voucher', currency: 'BRL' })).id;
    mercado = (await createCategory(ctx, { name: 'Mercado', kind: 'expense' })).id;
    feira = (await createCategory(ctx, { name: 'Feira', kind: 'expense', parentId: mercado })).id;
    lazer = (await createCategory(ctx, { name: 'Lazer', kind: 'expense' })).id;
    salario = (await createCategory(ctx, { name: 'Salário', kind: 'income' })).id;
    // Antes do início: entra no opening.
    await income(ctx, checking, 20_000, '2030-12-20');
    await expense(ctx, investment, 1_000, '2030-12-21', null); // fora do orçamento: ignorado
  });

  it('modo clássico: leitura recusa com zero_based_disabled', async () => {
    await expectZbbError(getZeroBasedState(ctx, { today: TODAY }), 'zero_based_disabled', 409);
  });

  it('AC1: ativar calcula opening (só contas dentro do orçamento) e RTA', async () => {
    const result = await activateZeroBased(ctx, { startMonth: '2031-01-01', today: TODAY });
    expect(result.activated).toBe(true);
    expect(result.state.openingCents).toBe(120_000);
    expect(result.state.readyToAssignCents).toBe(120_000);
    const again = await activateZeroBased(ctx, { startMonth: '2031-02-01', today: TODAY });
    expect(again.alreadyActive).toBe(true);
    expect(again.state.startMonth).toBe('2031-01-01');
    await expectConservation(ctx);
  });

  it('AC2/AC3/AC4: receita, alocação, gasto (inclusive cartão e subcategoria), carry e excesso', async () => {
    await income(ctx, checking, 300_000, '2031-01-05', salario);
    let r = await allocate(ctx, { categoryId: mercado, month: '2031-01-01', operation: 'assign', amountCents: 50_000, externalId: 'k1', today: TODAY });
    expect(r.category.availableCents).toBe(50_000);
    expect(r.readyToAssignCents).toBe(370_000);

    await expense(ctx, card, 30_000, '2031-01-10', feira); // subcategoria soma no pai
    await expense(ctx, checking, 45_000, '2031-02-10', mercado);

    const jan = await getZeroBasedState(ctx, { month: '2031-01-01', today: TODAY });
    expect(envelope(jan, mercado)).toMatchObject({ assignedCents: 50_000, spentCents: 30_000, availableCents: 20_000 });
    const feb = await getZeroBasedState(ctx, { month: '2031-02-01', today: TODAY });
    expect(envelope(feb, mercado)).toMatchObject({ carryCents: 20_000, spentCents: 45_000, availableCents: -25_000, status: 'overspent' });
    // Excesso de fevereiro NÃO rola para março na categoria; abate o RTA de março.
    const mar = await getZeroBasedState(ctx, { month: '2031-03-01', today: TODAY });
    expect(envelope(mar, mercado)).toMatchObject({ carryCents: 0, availableCents: 0 });
    expect(mar.overspentPriorCents).toBe(25_000);
    expect(mar.readyToAssignCents).toBe(120_000 + 300_000 - 50_000 - 25_000);
    // RTA de mês passado é histórico ("as of"): fevereiro ainda não sofreu o próprio excesso.
    expect(feb.readyToAssignCents).toBe(370_000);
    expect(feb.month < feb.currentMonth).toBe(true);
    r = await allocate(ctx, { categoryId: lazer, month: '2031-03-01', operation: 'set', amountCents: 0, today: TODAY });
    expect(r.changed).toBe(false);
    await expectConservation(ctx);
  });

  it('AC9: despesa sem categoria reduz o RTA já no mês corrente', async () => {
    const before = (await getZeroBasedState(ctx, { today: TODAY })).readyToAssignCents;
    await expense(ctx, checking, 5_000, '2031-03-02', null);
    const after = await expectConservation(ctx);
    expect(after.readyToAssignCents).toBe(before - 5_000);
    expect(after.uncategorizedCents).toBe(5_000);
  });

  it('AC10: transferência para investimento e recarga de vale reduzem o RTA; gasto no vale não afeta nada', async () => {
    const before = await getZeroBasedState(ctx, { today: TODAY });
    await createTransfer(ctx, { fromAccountId: checking, toAccountId: investment, amountCents: 10_000, occurredOn: '2031-03-03' });
    await createTransfer(ctx, { fromAccountId: checking, toAccountId: voucher, amountCents: 7_000, occurredOn: '2031-03-03' });
    await expense(ctx, voucher, 3_000, '2031-03-04', mercado);
    const after = await expectConservation(ctx);
    expect(after.readyToAssignCents).toBe(before.readyToAssignCents - 17_000);
    expect(after.netOffBudgetCents).toBe(before.netOffBudgetCents - 17_000);
    expect(envelope(after, mercado)?.spentCents).toBe(envelope(before, mercado)?.spentCents);
  });

  it('AC8: transferência entre contas do orçamento (pagar cartão) não altera RTA nem disponíveis', async () => {
    const before = await getZeroBasedState(ctx, { today: TODAY });
    await createTransfer(ctx, { fromAccountId: checking, toAccountId: card, amountCents: 30_000, occurredOn: '2031-03-05', source: 'whatsapp', externalId: 'pay-card-1' });
    const after = await expectConservation(ctx);
    expect(after.readyToAssignCents).toBe(before.readyToAssignCents);
    expect(after.envelopes).toEqual(before.envelopes);
  });

  it('conta nova dentro do orçamento depois da ativação entra no RTA com o saldo inicial (correção 4)', async () => {
    const before = (await getZeroBasedState(ctx, { today: TODAY })).readyToAssignCents;
    await createAccount(ctx, { name: 'Poupança nova', type: 'savings', currency: 'BRL', initialBalanceCents: 12_345 });
    await createAccount(ctx, { name: 'Invest novo', type: 'investment', currency: 'BRL', initialBalanceCents: 99_999 });
    const after = await expectConservation(ctx);
    expect(after.readyToAssignCents).toBe(before + 12_345);
  });

  it('receita com categoria de despesa é bloqueada no DAL (correção 3)', async () => {
    await expect(income(ctx, checking, 1_000, '2031-03-06', mercado)).rejects.toThrow(
      'Receita não pode usar uma categoria de despesa.',
    );
    await expect(expense(ctx, checking, 1_000, '2031-03-06', salario)).rejects.toThrow(
      'Despesa não pode usar uma categoria de receita.',
    );
  });

  it('mudar o tipo de conta entre dentro/fora do orçamento é bloqueado (correção 4)', async () => {
    await expectZbbError(updateAccount(ctx, checking, { type: 'investment' }), 'account_type_changes_budget', 409);
    await updateAccount(ctx, checking, { type: 'savings' }); // dentro → dentro: ok
    await updateAccount(ctx, checking, { type: 'checking' });
  });

  it('AC5: retirar/mover sem saldo ⇒ insufficient_category_balance com available_cents; allow_negative permite', async () => {
    // Janeiro tem 20.000 disponíveis, mas foram consumidos pelo carry em fevereiro (negativo).
    const err = await expectZbbError(
      allocate(ctx, { categoryId: mercado, month: '2031-01-01', operation: 'unassign', amountCents: 1, externalId: 'k-un', today: TODAY }),
      'insufficient_category_balance',
      422,
    );
    expect(err.details.available_cents).toBe(0);

    await allocate(ctx, { categoryId: lazer, month: '2031-03-01', operation: 'assign', amountCents: 8_000, externalId: 'k-lazer', today: TODAY });
    const moveErr = await expectZbbError(
      moveBetweenCategories(ctx, { fromCategoryId: lazer, toCategoryId: mercado, month: '2031-03-01', amountCents: 9_000, externalId: 'm-1', today: TODAY }),
      'insufficient_category_balance',
    );
    expect(moveErr.details.available_cents).toBe(8_000);
    const forced = await moveBetweenCategories(ctx, { fromCategoryId: lazer, toCategoryId: mercado, month: '2031-03-01', amountCents: 9_000, allowNegative: true, externalId: 'm-2', today: TODAY });
    expect(forced.from.availableCents).toBe(-1_000);
    expect(forced.to.availableCents).toBe(9_000); // gasto no vale não conta
    await expectZbbError(
      moveBetweenCategories(ctx, { fromCategoryId: lazer, toCategoryId: lazer, month: '2031-03-01', amountCents: 1, externalId: 'm-3', today: TODAY }),
      'same_category',
    );
    await expectConservation(ctx);
  });

  it('AC7: idempotência por Idempotency-Key (assign e move) — repetição não duplica; corpo diferente ⇒ 409', async () => {
    const countRows = async () =>
      (await db.select().from(budgetAllocations).where(eq(budgetAllocations.walletId, ctx.walletId))).length;
    const before = await countRows();
    const replay = await allocate(ctx, { categoryId: mercado, month: '2031-01-01', operation: 'assign', amountCents: 50_000, externalId: 'k1', today: TODAY });
    expect(replay.idempotentReplay).toBe(true);
    await expectZbbError(
      allocate(ctx, { categoryId: mercado, month: '2031-01-01', operation: 'assign', amountCents: 50_001, externalId: 'k1', today: TODAY }),
      'idempotency_key_conflict',
      409,
    );
    await expectZbbError(
      allocate(ctx, { categoryId: mercado, month: '2031-01-01', operation: 'unassign', amountCents: 50_000, externalId: 'k1', today: TODAY }),
      'idempotency_key_conflict',
    );
    const moveReplay = await moveBetweenCategories(ctx, { fromCategoryId: lazer, toCategoryId: mercado, month: '2031-03-01', amountCents: 9_000, allowNegative: true, externalId: 'm-2', today: TODAY });
    expect(moveReplay.idempotentReplay).toBe(true);
    await expectZbbError(
      moveBetweenCategories(ctx, { fromCategoryId: mercado, toCategoryId: lazer, month: '2031-03-01', amountCents: 9_000, externalId: 'm-2', today: TODAY }),
      'idempotency_key_conflict',
    );
    // A chave de uma movimentação não pode ser reaproveitada numa atribuição.
    await expectZbbError(
      allocate(ctx, { categoryId: mercado, month: '2031-03-01', operation: 'assign', amountCents: 9_000, externalId: 'm-2', today: TODAY }),
      'idempotency_key_conflict',
    );
    expect(await countRows()).toBe(before);
    // As duas pernas NÃO compartilham a external_id (UNIQUE por carteira).
    const legs = (await db.select().from(budgetAllocations).where(eq(budgetAllocations.groupId, moveReplay.groupId))).map((l) => l.externalId).sort();
    expect(legs).toEqual(['move:m-2:from', 'move:m-2:to']);
  });

  it('AC7: desfazer (estorno) insere linhas inversas e é idempotente', async () => {
    const moved = await moveBetweenCategories(ctx, { fromCategoryId: mercado, toCategoryId: lazer, month: '2031-03-01', amountCents: 500, externalId: 'm-undo', today: TODAY });
    const before = await getZeroBasedState(ctx, { today: TODAY });
    // Lazer estava negativo: retirar os 500 de volta deixaria pior ⇒ recusa, salvo allowNegative.
    await expectZbbError(reverseAllocationGroup(ctx, { groupId: moved.groupId, today: TODAY }), 'insufficient_category_balance');
    const first = await reverseAllocationGroup(ctx, { groupId: moved.groupId, allowNegative: true, today: TODAY });
    expect(first.changed).toBe(true);
    expect(first.group.reversed).toBe(true);
    expect(first.group.legs).toHaveLength(4);
    const second = await reverseAllocationGroup(ctx, { groupId: moved.groupId, today: TODAY });
    expect(second.changed).toBe(false);
    const after = await expectConservation(ctx);
    expect(envelope(after, mercado)!.availableCents).toBe(envelope(before, mercado)!.availableCents + 500);
    expect(envelope(after, lazer)!.availableCents).toBe(envelope(before, lazer)!.availableCents - 500);
    await expectZbbError(reverseAllocationGroup(ctx, { groupId: crypto.randomUUID(), today: TODAY }), 'not_found', 404);
    const history = await listAllocationGroups(ctx, { month: '2031-03-01' });
    expect(history[0]!.groupId).toBe(moved.groupId);
  });

  it('valida mês e categoria (raiz de despesa)', async () => {
    await expectZbbError(
      allocate(ctx, { categoryId: mercado, month: '2030-12-01', operation: 'assign', amountCents: 1, externalId: 'x1', today: TODAY }),
      'month_before_start',
    );
    await expectZbbError(
      allocate(ctx, { categoryId: mercado, month: '2032-04-01', operation: 'assign', amountCents: 1, externalId: 'x2', today: TODAY }),
      'month_out_of_range',
    );
    await expectZbbError(
      allocate(ctx, { categoryId: feira, month: '2031-03-01', operation: 'assign', amountCents: 1, externalId: 'x3', today: TODAY }),
      'category_not_root',
    );
    await expectZbbError(
      allocate(ctx, { categoryId: salario, month: '2031-03-01', operation: 'assign', amountCents: 1, externalId: 'x4', today: TODAY }),
      'category_not_expense',
    );
  });

  it('alocação em mês futuro: RTA do mês corrente já desconta (invariante com alocações futuras)', async () => {
    const before = (await getZeroBasedState(ctx, { today: TODAY })).readyToAssignCents;
    await allocate(ctx, { categoryId: lazer, month: '2031-05-01', operation: 'assign', amountCents: 2_000, externalId: 'future-1', today: TODAY });
    const after = await expectConservation(ctx);
    expect(after.readyToAssignCents).toBe(before - 2_000);
  });

  it('atribuir mais que o RTA é permitido e sinaliza over_assigned', async () => {
    const rta = (await getZeroBasedState(ctx, { today: TODAY })).readyToAssignCents;
    const r = await allocate(ctx, { categoryId: lazer, month: '2031-03-01', operation: 'assign', amountCents: rta + 1, externalId: 'over-1', today: TODAY });
    expect(r.overAssigned).toBe(true);
    expect(r.readyToAssignCents).toBe(-1);
    await expectConservation(ctx);
  });
});

describe('hierarquia de categoria mutável (correção 2)', () => {
  it('trocar pai / arquivar / desarquivar com alocações ⇒ 409; modo clássico continua livre', async () => {
    const today = todayIso();
    const ctx = await newWallet('ZBB hierarquia');
    const acc = (await createAccount(ctx, { name: 'C', type: 'checking', currency: 'BRL', initialBalanceCents: 10_000 })).id;
    const casa = (await createCategory(ctx, { name: 'Casa', kind: 'expense' })).id;
    const luz = (await createCategory(ctx, { name: 'Luz', kind: 'expense', parentId: casa })).id;
    const outra = (await createCategory(ctx, { name: 'Outra', kind: 'expense' })).id;
    const vazia = (await createCategory(ctx, { name: 'Vazia', kind: 'expense' })).id;

    // Clássico: nada muda (regressão — AC13).
    await updateCategory(ctx, luz, { parentId: outra });
    await updateCategory(ctx, luz, { parentId: casa });

    await activateZeroBased(ctx, { today });
    await allocate(ctx, { categoryId: casa, month: `${today.slice(0, 7)}-01`, operation: 'assign', amountCents: 3_000, externalId: 'h1', today });
    await expense(ctx, acc, 1_000, today, luz);

    await expectZbbError(updateCategory(ctx, luz, { parentId: outra }), 'category_has_allocations', 409);
    await expectZbbError(updateCategory(ctx, luz, { parentId: null }), 'category_has_allocations', 409);
    await expectZbbError(updateCategory(ctx, vazia, { parentId: casa }), 'category_has_allocations', 409);
    const balanceErr = await expectZbbError(archiveCategory(ctx, casa), 'category_has_balance', 409);
    expect(balanceErr.details.available_cents).toBe(2_000);
    await expectZbbError(archiveCategory(ctx, luz), 'category_has_allocations', 409);

    // Mover o saldo todo não libera o arquivamento (o histórico de alocações continua).
    await moveBetweenCategories(ctx, { fromCategoryId: casa, toCategoryId: outra, month: `${today.slice(0, 7)}-01`, amountCents: 2_000, externalId: 'h2', today });
    await expectZbbError(archiveCategory(ctx, casa), 'category_has_allocations', 409);

    // Sem alocações: muda livremente; arquivar e desarquivar funcionam.
    await updateCategory(ctx, vazia, { name: 'Vazia 2' });
    await archiveCategory(ctx, vazia);
    await unarchiveCategory(ctx, vazia);
    await expectConservation(ctx, today);
  });
});

describe('ativação: dono, reconciliação de cartão e reativação', () => {
  it('não-owner ⇒ 403 owner_required (AC11)', async () => {
    const member = await newWallet('ZBB membro', 'member');
    await expectZbbError(activateZeroBased(member, { today: TODAY }), 'owner_required', 403);
    await expectZbbError(deactivateZeroBased(member), 'owner_required', 403);
  });

  it('cartão com ciclo configurado e sem reconciliação ⇒ 409 card_reconciliation_pending com a prévia', async () => {
    const ctx = await newWallet('ZBB cartão pendente');
    await createAccount(ctx, { name: 'Corrente', type: 'checking', currency: 'BRL', isDefault: true });
    const card = (await createAccount(ctx, { name: 'Nubank', type: 'credit_card', currency: 'BRL', closingDay: 5, dueDay: 12, initialBalanceCents: -80_000 })).id;
    await createAccount(ctx, { name: 'Sem ciclo', type: 'credit_card', currency: 'BRL' }); // sem dias ⇒ não exige
    const err = await expectZbbError(activateZeroBased(ctx, { today: TODAY }), 'card_reconciliation_pending', 409);
    const pending = err.details.pending_cards as Array<{ account: { id: string }; balance_adjustment_cents: number }>;
    expect(pending.map((p) => p.account.id)).toEqual([card]);
    expect(pending[0]!.balance_adjustment_cents).toBe(80_000);

    await activateCardCycle(ctx, card, { confirm: true, today: TODAY });
    const ok = await activateZeroBased(ctx, { today: TODAY });
    expect(ok.activated).toBe(true);
    expect(ok.state.openingCents).toBe(0); // saldo legado do cartão foi reconciliado antes
  });

  it('desativar mantém histórico; reativar com início posterior ignora alocações anteriores', async () => {
    const ctx = await newWallet('ZBB reativação');
    const acc = (await createAccount(ctx, { name: 'C', type: 'checking', currency: 'BRL', initialBalanceCents: 10_000 })).id;
    const cat = (await createCategory(ctx, { name: 'X', kind: 'expense' })).id;
    await activateZeroBased(ctx, { startMonth: '2031-01-01', today: TODAY });
    await allocate(ctx, { categoryId: cat, month: '2031-01-01', operation: 'assign', amountCents: 4_000, externalId: 'r1', today: TODAY });
    expect((await deactivateZeroBased(ctx)).deactivated).toBe(true);
    expect((await deactivateZeroBased(ctx)).deactivated).toBe(false);
    await expectZbbError(
      allocate(ctx, { categoryId: cat, month: '2031-03-01', operation: 'assign', amountCents: 1, externalId: 'r2', today: TODAY }),
      'zero_based_disabled',
      409,
    );
    void acc;
    const re = await activateZeroBased(ctx, { startMonth: '2031-02-01', today: TODAY });
    expect(re.reusedAllocationCount).toBe(0);
    expect(re.state.allocatedCents).toBe(0);
    expect(re.state.readyToAssignCents).toBe(10_000);
    expect(await db.select().from(budgetAllocations).where(eq(budgetAllocations.walletId, ctx.walletId))).toHaveLength(1);
    await expectConservation(ctx);
  });

  it('ativar no meio do mês: gasto já lançado aparece em unbudgeted_spent_cents', async () => {
    const ctx = await newWallet('ZBB meio do mês');
    const acc = (await createAccount(ctx, { name: 'C', type: 'checking', currency: 'BRL', initialBalanceCents: 10_000 })).id;
    const cat = (await createCategory(ctx, { name: 'Y', kind: 'expense' })).id;
    await expense(ctx, acc, 2_500, '2031-03-02', cat);
    const r = await activateZeroBased(ctx, { today: TODAY });
    expect(r.unbudgetedSpentCents).toBe(2_500);
  });
});

describe('prévia de ativação (previewZeroBasedActivation)', () => {
  it('não-owner ⇒ 403 owner_required; startMonth fora do intervalo ⇒ month_out_of_range', async () => {
    const member = await newWallet('ZBB prévia membro', 'member');
    await expectZbbError(previewZeroBasedActivation(member, { today: TODAY }), 'owner_required', 403);
    const ctx = await newWallet('ZBB prévia intervalo');
    await expectZbbError(
      previewZeroBasedActivation(ctx, { startMonth: '2031-04-01', today: TODAY }),
      'month_out_of_range',
      422,
    );
  });

  it('sem cartões pendentes: mesmos números da ativação e nada gravado', async () => {
    const ctx = await newWallet('ZBB prévia ok');
    const acc = (await createAccount(ctx, { name: 'C', type: 'checking', currency: 'BRL', initialBalanceCents: 10_000 })).id;
    const cat = (await createCategory(ctx, { name: 'Z', kind: 'expense' })).id;
    await expense(ctx, acc, 2_500, '2031-03-02', cat);

    const preview = await previewZeroBasedActivation(ctx, { today: TODAY });
    expect(preview).toMatchObject({
      alreadyActive: false,
      startMonth: '2031-03-01',
      openingCents: 10_000,
      unbudgetedSpentCents: 2_500,
      reusedAllocationCount: 0,
      pendingCards: [],
    });
    await expectZbbError(getZeroBasedState(ctx, { today: TODAY }), 'zero_based_disabled', 409);

    const activated = await activateZeroBased(ctx, { today: TODAY });
    expect(activated.unbudgetedSpentCents).toBe(preview.unbudgetedSpentCents);
    expect(activated.state.openingCents).toBe(preview.openingCents);
    expect(activated.state.readyToAssignCents).toBe(preview.readyToAssignCents);

    const after = await previewZeroBasedActivation(ctx, { startMonth: '2031-01-01', today: TODAY });
    expect(after.alreadyActive).toBe(true);
    expect(after.startMonth).toBe('2031-03-01');
  });

  it('com cartão pendente: lista a prévia da reconciliação sem gravar nada', async () => {
    const ctx = await newWallet('ZBB prévia cartão');
    await createAccount(ctx, { name: 'Corrente', type: 'checking', currency: 'BRL', isDefault: true });
    const card = (
      await createAccount(ctx, { name: 'Inter', type: 'credit_card', currency: 'BRL', closingDay: 5, dueDay: 12, initialBalanceCents: -30_000 })
    ).id;
    const preview = await previewZeroBasedActivation(ctx, { today: TODAY });
    expect(preview.pendingCards.map((p) => p.accountId)).toEqual([card]);
    expect(preview.pendingCards[0]!.balanceAdjustmentCents).toBe(30_000);
    // Nada mudou: a ativação continua bloqueada pela mesma reconciliação.
    await expectZbbError(activateZeroBased(ctx, { today: TODAY }), 'card_reconciliation_pending', 409);
  });
});

describe('pagar fatura de cartão (ciclo de fatura) não altera RTA nem disponíveis (AC8)', () => {
  it('fechar + pagar a fatura', async () => {
    const ctx = await newWallet('ZBB fatura');
    const checking = (await createAccount(ctx, { name: 'Corrente', type: 'checking', currency: 'BRL', isDefault: true, initialBalanceCents: 100_000 })).id;
    const card = (await createAccount(ctx, { name: 'Cartão', type: 'credit_card', currency: 'BRL', closingDay: 5, dueDay: 12 })).id;
    const cat = (await createCategory(ctx, { name: 'Compras', kind: 'expense' })).id;
    const { invoice } = await activateCardCycle(ctx, card, { confirm: true, today: '2031-01-10' });
    await activateZeroBased(ctx, { startMonth: '2031-01-01', today: '2031-01-10' });
    await allocate(ctx, { categoryId: cat, month: '2031-01-01', operation: 'assign', amountCents: 10_000, externalId: 'f1', today: '2031-01-10' });
    await expense(ctx, card, 6_000, '2031-01-11', cat);
    await closeCardInvoice(ctx, { invoiceId: invoice!.id, today: '2031-02-05' });

    const before = await getZeroBasedState(ctx, { today: '2031-02-10' });
    const paid = await payCardInvoice(ctx, { accountId: card, sourceAccountId: checking, paidDate: '2031-02-10', today: '2031-02-10' });
    expect(paid.outcome).toBe('paid');
    const after = await expectConservation(ctx, '2031-02-10');
    expect(after.readyToAssignCents).toBe(before.readyToAssignCents);
    expect(after.envelopes).toEqual(before.envelopes);
    expect(envelope(after, cat)).toMatchObject({ carryCents: 4_000, availableCents: 4_000 });
  });
});

describe('distribuir pelas metas (AC12)', () => {
  it('ordem alfabética, limitado pelo RTA, idempotente', async () => {
    const ctx = await newWallet('ZBB metas');
    await createAccount(ctx, { name: 'C', type: 'checking', currency: 'BRL', initialBalanceCents: 15_000 });
    const mercado = (await createCategory(ctx, { name: 'Mercado', kind: 'expense' })).id;
    const lazer = (await createCategory(ctx, { name: 'Lazer', kind: 'expense' })).id;
    const academia = (await createCategory(ctx, { name: 'Academia', kind: 'expense' })).id;
    await db.insert(budgets).values([
      { walletId: ctx.walletId, categoryId: mercado, limitCents: 60_000 },
      { walletId: ctx.walletId, categoryId: lazer, limitCents: 10_000 },
      { walletId: ctx.walletId, categoryId: academia, limitCents: 9_000, month: '2031-04-01' }, // só abril
    ]);
    await activateZeroBased(ctx, { today: TODAY });

    const first = await autoFillFromTargets(ctx, { month: '2031-03-01', today: TODAY });
    expect(first.filled.map((f) => [f.categoryName, f.amountCents])).toEqual([
      ['Lazer', 10_000],
      ['Mercado', 5_000],
    ]);
    expect(first.unfunded).toEqual([{ categoryId: mercado, categoryName: 'Mercado', missingCents: 55_000 }]);
    expect(first.readyToAssignCents).toBe(0);

    const second = await autoFillFromTargets(ctx, { month: '2031-03-01', today: TODAY });
    expect(second.filled).toEqual([]);
    expect(second.groupId).toBeNull();
    const state = await expectConservation(ctx);
    expect(envelope(state, lazer)?.status).toBe('funded');
    expect(envelope(state, mercado)?.status).toBe('underfunded');
  });
});

describe('concorrência (PGlite)', () => {
  /*
   * LIMITAÇÃO CONHECIDA (correção 6 do Critic): PGlite usa UMA única conexão
   * e serializa as queries de `Promise.all`, então este teste NÃO prova que
   * `pg_advisory_xact_lock(hashtext('zbb:'||wallet_id))` serializa
   * transações concorrentes sob Postgres real — só que a checagem de saldo
   * roda DEPOIS da trava, dentro da mesma transação, e que duas
   * movimentações intercaladas disputando o mesmo saldo não deixam a origem
   * negativa. O teste equivalente contra Postgres real (ex. branch Neon de
   * teste, com conexões separadas) ainda precisa ser rodado — o projeto não
   * tem infraestrutura de teste com Postgres real.
   */
  it('duas movimentações simultâneas disputando o mesmo saldo: só uma passa (AC6)', async () => {
    const ctx = await newWallet('ZBB concorrência');
    await createAccount(ctx, { name: 'C', type: 'checking', currency: 'BRL', initialBalanceCents: 10_000 });
    const a = (await createCategory(ctx, { name: 'A', kind: 'expense' })).id;
    const b = (await createCategory(ctx, { name: 'B', kind: 'expense' })).id;
    const c = (await createCategory(ctx, { name: 'C', kind: 'expense' })).id;
    await activateZeroBased(ctx, { today: TODAY });
    await allocate(ctx, { categoryId: a, month: '2031-03-01', operation: 'assign', amountCents: 6_000, externalId: 'c0', today: TODAY });

    const results = await Promise.allSettled([
      moveBetweenCategories(ctx, { fromCategoryId: a, toCategoryId: b, month: '2031-03-01', amountCents: 5_000, externalId: 'c1', today: TODAY }),
      moveBetweenCategories(ctx, { fromCategoryId: a, toCategoryId: c, month: '2031-03-01', amountCents: 5_000, externalId: 'c2', today: TODAY }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((rejected.reason as ZeroBasedError).code).toBe('insufficient_category_balance');
    const state = await expectConservation(ctx);
    expect(envelope(state, a)?.availableCents).toBe(1_000);
  });
});

describe('isolamento', () => {
  it('outra carteira não enxerga nem estorna o grupo', async () => {
    const ctx = await newWallet('ZBB iso A');
    await createAccount(ctx, { name: 'C', type: 'checking', currency: 'BRL', initialBalanceCents: 1_000 });
    const cat = (await createCategory(ctx, { name: 'Z', kind: 'expense' })).id;
    await activateZeroBased(ctx, { today: TODAY });
    const r = await allocate(ctx, { categoryId: cat, month: '2031-03-01', operation: 'assign', amountCents: 500, externalId: 'iso', today: TODAY });
    const other = await newWallet('ZBB iso B');
    await activateZeroBased(other, { today: TODAY });
    await expectZbbError(reverseAllocationGroup(other, { groupId: r.groupId!, today: TODAY }), 'not_found', 404);
    await expectZbbError(
      allocate(other, { categoryId: cat, month: '2031-03-01', operation: 'assign', amountCents: 1, externalId: 'iso2', today: TODAY }),
      'category_not_found',
    );
    expect(await listAllocationGroups(other)).toEqual([]);
  });
});

describe('invariante de conservação em cenário aleatório (correção 3)', () => {
  it('RTA + Σ disponível (+ alocações futuras) = caixa+cartões dentro do orçamento após cada operação', async () => {
    let seed = 20311;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const ctx = await newWallet('ZBB aleatório');
    const accounts = [
      (await createAccount(ctx, { name: 'Corrente', type: 'checking', currency: 'BRL', initialBalanceCents: 50_000 })).id,
      (await createAccount(ctx, { name: 'Cartão', type: 'credit_card', currency: 'BRL', initialBalanceCents: -5_000 })).id,
      (await createAccount(ctx, { name: 'Dinheiro', type: 'cash', currency: 'BRL' })).id,
    ];
    const outside = [
      (await createAccount(ctx, { name: 'Invest', type: 'investment', currency: 'BRL' })).id,
      (await createAccount(ctx, { name: 'VA', type: 'voucher_fuel', currency: 'BRL' })).id,
    ];
    const roots = [
      (await createCategory(ctx, { name: 'R1', kind: 'expense' })).id,
      (await createCategory(ctx, { name: 'R2', kind: 'expense' })).id,
      (await createCategory(ctx, { name: 'R3', kind: 'expense' })).id,
    ];
    const child = (await createCategory(ctx, { name: 'R1 filha', kind: 'expense', parentId: roots[0] })).id;
    const archived = (await createCategory(ctx, { name: 'Arquivada', kind: 'expense' })).id;
    const incomeCat = (await createCategory(ctx, { name: 'Renda', kind: 'income' })).id;
    await income(ctx, accounts[0]!, 7_000, '2030-11-02'); // antes do início
    await activateZeroBased(ctx, { startMonth: '2031-01-01', today: TODAY });
    await archiveCategory(ctx, archived); // sem alocações: permitido; gasto nela vira "sem categoria"
    const months = ['2031-01', '2031-02', '2031-03'];
    const expenseCats = [...roots, child, archived, null];

    for (let i = 0; i < 45; i++) {
      const day = `${months[rand(3)]}-${String(1 + rand(28)).padStart(2, '0')}`;
      const amount = 100 + rand(9_000);
      const op = rand(7);
      if (op === 0) await income(ctx, accounts[rand(3)]!, amount, day, rand(2) ? incomeCat : null);
      else if (op === 1 || op === 2) await expense(ctx, accounts[rand(3)]!, amount, day, expenseCats[rand(expenseCats.length)]!);
      else if (op === 3) await expense(ctx, outside[rand(2)]!, amount, day, roots[rand(3)]!);
      else if (op === 4) {
        const inBudget = accounts[rand(3)]!;
        const other = rand(2) ? outside[rand(2)]! : accounts[(accounts.indexOf(inBudget) + 1) % 3]!;
        const [from, to] = rand(2) ? [inBudget, other] : [other, inBudget];
        await createTransfer(ctx, { fromAccountId: from, toAccountId: to, amountCents: amount, occurredOn: day });
      } else if (op === 5) {
        await allocate(ctx, { categoryId: roots[rand(3)]!, month: `${months[rand(3)]}-01`, operation: 'assign', amountCents: amount, externalId: `rnd-${i}`, today: TODAY });
      } else {
        await moveBetweenCategories(ctx, { fromCategoryId: roots[0]!, toCategoryId: roots[1 + rand(2)]!, month: `${months[rand(3)]}-01`, amountCents: amount, allowNegative: true, externalId: `rnd-mv-${i}`, today: TODAY });
      }
      await expectConservation(ctx);
    }
  });
});
