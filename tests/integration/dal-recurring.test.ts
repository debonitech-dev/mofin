import { beforeAll, describe, expect, it } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import { createCategory } from '@/server/dal/categories';
import { createTestWalletContext, type WalletContext } from '@/server/dal/context';
import {
  createRecurringRule,
  deactivateRecurringRule,
  getRecurringRule,
  listRecurringRules,
  materializeDueRecurring,
  materializeDueRecurringForAllWallets,
  reactivateRecurringRule,
  updateRecurringRule,
} from '@/server/dal/recurring';
import { listTransactions } from '@/server/dal/transactions';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

let db: TestDb;
let ctx: WalletContext;
let accountId: string;
let categoryId: string;

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'Carteira recorrentes' }).returning();
  const [owner] = await db
    .insert(users)
    .values({ email: 'owner@recurring.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });

  const account = await createAccount(ctx, { name: 'Conta recorrente', type: 'checking' });
  accountId = account.id;
  const category = await createCategory(ctx, { name: 'Assinaturas', kind: 'expense' });
  categoryId = category.id;
}, 60_000);

describe('dal/recurring — CRUD', () => {
  it('createRecurringRule valida conta/categoria/valor/intervalo e cria com next_occurrence = startDate', async () => {
    await expect(
      createRecurringRule(ctx, {
        accountId: crypto.randomUUID(),
        type: 'expense',
        amountCents: 1000,
        description: 'Netflix',
        frequency: 'monthly',
        startDate: '2026-01-05',
      }),
    ).rejects.toThrow('Conta não encontrada.');

    await expect(
      createRecurringRule(ctx, {
        accountId,
        categoryId: crypto.randomUUID(),
        type: 'expense',
        amountCents: 1000,
        description: 'Netflix',
        frequency: 'monthly',
        startDate: '2026-01-05',
      }),
    ).rejects.toThrow('Categoria não encontrada.');

    await expect(
      createRecurringRule(ctx, {
        accountId,
        type: 'expense',
        amountCents: 0,
        description: 'Netflix',
        frequency: 'monthly',
        startDate: '2026-01-05',
      }),
    ).rejects.toThrow('O valor da regra precisa ser maior que zero.');

    await expect(
      createRecurringRule(ctx, {
        accountId,
        type: 'expense',
        amountCents: 1000,
        description: 'Netflix',
        frequency: 'monthly',
        interval: 0,
        startDate: '2026-01-05',
      }),
    ).rejects.toThrow('O intervalo precisa ser um número inteiro maior que zero.');

    await expect(
      createRecurringRule(ctx, {
        accountId,
        type: 'expense',
        amountCents: 1000,
        description: 'Netflix',
        frequency: 'monthly',
        dayOfMonth: 32,
        startDate: '2026-01-05',
      }),
    ).rejects.toThrow('O dia do mês precisa estar entre 1 e 31.');

    await expect(
      createRecurringRule(ctx, {
        accountId,
        type: 'expense',
        amountCents: 1000,
        description: 'Netflix',
        frequency: 'monthly',
        startDate: '2026-01-05',
        endDate: '2026-01-01',
      }),
    ).rejects.toThrow('A data final não pode ser anterior à data de início.');

    await expect(
      createRecurringRule(ctx, {
        accountId,
        type: 'expense',
        amountCents: 1000,
        description: '   ',
        frequency: 'monthly',
        startDate: '2026-01-05',
      }),
    ).rejects.toThrow('Descrição é obrigatória.');

    const rule = await createRecurringRule(ctx, {
      accountId,
      categoryId,
      type: 'expense',
      amountCents: 1500,
      description: 'Netflix',
      frequency: 'monthly',
      dayOfMonth: 5,
      startDate: '2026-01-05',
    });
    expect(rule.nextOccurrence).toBe('2026-01-05');
    expect(rule.active).toBe(true);

    const fetched = await getRecurringRule(ctx, rule.id);
    expect(fetched?.id).toBe(rule.id);

    const otherCtx = createTestWalletContext({ db, walletId: crypto.randomUUID(), userId: ctx.userId });
    expect(await getRecurringRule(otherCtx, rule.id)).toBeNull();
  });

  it('listRecurringRules filtra por ativas e inclui inativas sob demanda', async () => {
    const rule = await createRecurringRule(ctx, {
      accountId,
      type: 'expense',
      amountCents: 500,
      description: 'Academia',
      frequency: 'monthly',
      startDate: '2026-02-01',
    });
    await deactivateRecurringRule(ctx, rule.id);

    const activeOnly = await listRecurringRules(ctx);
    expect(activeOnly.find((r) => r.id === rule.id)).toBeUndefined();

    const all = await listRecurringRules(ctx, { includeInactive: true });
    expect(all.find((r) => r.id === rule.id)).toBeDefined();

    await reactivateRecurringRule(ctx, rule.id);
    const reactivated = await listRecurringRules(ctx);
    expect(reactivated.find((r) => r.id === rule.id)).toBeDefined();

    await expect(deactivateRecurringRule(ctx, crypto.randomUUID())).rejects.toThrow(
      'Regra recorrente não encontrada.',
    );
  });

  it('updateRecurringRule valida e aplica patch parcial; rejeita inexistente', async () => {
    const rule = await createRecurringRule(ctx, {
      accountId,
      type: 'expense',
      amountCents: 2000,
      description: 'Streaming',
      frequency: 'monthly',
      startDate: '2026-01-10',
      endDate: '2026-12-10',
    });

    const updated = await updateRecurringRule(ctx, rule.id, { amountCents: 2500, description: 'Streaming Plus' });
    expect(updated.amountCents).toBe(2500);
    expect(updated.description).toBe('Streaming Plus');

    await expect(updateRecurringRule(ctx, rule.id, { amountCents: -1 })).rejects.toThrow();
    await expect(updateRecurringRule(ctx, rule.id, { interval: 0 })).rejects.toThrow();
    await expect(updateRecurringRule(ctx, rule.id, { dayOfMonth: 40 })).rejects.toThrow();
    await expect(updateRecurringRule(ctx, rule.id, { accountId: crypto.randomUUID() })).rejects.toThrow(
      'Conta não encontrada.',
    );
    await expect(updateRecurringRule(ctx, rule.id, { categoryId: crypto.randomUUID() })).rejects.toThrow(
      'Categoria não encontrada.',
    );
    await expect(updateRecurringRule(ctx, rule.id, { endDate: '2020-01-01' })).rejects.toThrow(
      'A data final não pode ser anterior à data de início.',
    );
    await expect(updateRecurringRule(ctx, rule.id, { description: '   ' })).rejects.toThrow(
      'Descrição é obrigatória.',
    );
    await expect(
      updateRecurringRule(ctx, crypto.randomUUID(), { amountCents: 100 }),
    ).rejects.toThrow('Regra recorrente não encontrada.');
  });
});

describe('dal/recurring — materialização (§3.4, AC5)', () => {
  // Carteira dedicada: isola das regras criadas no describe de CRUD acima
  // (que ficariam ativas com `next_occurrence` no passado e seriam
  // varridas por `materializeDueRecurring`, inflando as contagens aqui).
  let matCtx: WalletContext;
  let matAccountId: string;
  let matCategoryId: string;

  beforeAll(async () => {
    const [wallet] = await db.insert(wallets).values({ name: 'Carteira materialização' }).returning();
    const [owner] = await db
      .insert(users)
      .values({ email: 'owner@materialize.test', walletId: wallet!.id, role: 'owner' })
      .returning();
    matCtx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });
    const account = await createAccount(matCtx, { name: 'Conta materialização', type: 'checking' });
    matAccountId = account.id;
    const category = await createCategory(matCtx, { name: 'Categoria materialização', kind: 'expense' });
    matCategoryId = category.id;
  });

  it('cria 1 ocorrência por mês vencido, respeita end_date e desativa a regra sozinha', async () => {
    const rule = await createRecurringRule(matCtx, {
      accountId: matAccountId,
      categoryId: matCategoryId,
      type: 'expense',
      amountCents: 999,
      description: 'Regra mensal dia 5',
      frequency: 'monthly',
      dayOfMonth: 5,
      startDate: '2030-01-05',
      endDate: '2030-03-05',
    });

    const result = await materializeDueRecurring(matCtx, { today: '2030-04-01' });
    expect(result.rulesProcessed).toBe(1);
    expect(result.created).toBe(3); // jan, fev, mar

    const after = await getRecurringRule(matCtx, rule.id);
    expect(after?.active).toBe(false); // passou de end_date

    const txs = await listTransactions(matCtx, { limit: 50 });
    const createdForRule = txs.rows.filter((t) => t.description === 'Regra mensal dia 5');
    expect(createdForRule).toHaveLength(3);
  });

  it('rodar a materialização 2x não duplica (idempotência via external_id único)', async () => {
    const rule = await createRecurringRule(matCtx, {
      accountId: matAccountId,
      type: 'income',
      amountCents: 500_00,
      description: 'Salário recorrente',
      frequency: 'monthly',
      startDate: '2030-05-05',
    });

    const first = await materializeDueRecurring(matCtx, { today: '2030-05-05' });
    expect(first.created).toBe(1);

    const second = await materializeDueRecurring(matCtx, { today: '2030-05-05' });
    expect(second.created).toBe(0);
    expect(second.rulesProcessed).toBe(0); // next_occurrence já avançou além de hoje

    const txs = await listTransactions(matCtx, { limit: 50 });
    const createdForRule = txs.rows.filter((t) => t.description === 'Salário recorrente');
    expect(createdForRule).toHaveLength(1);

    await deactivateRecurringRule(matCtx, rule.id);
  });

  it('frequência semanal e anual avançam corretamente; sem ocorrências vencidas não cria nada', async () => {
    const weekly = await createRecurringRule(matCtx, {
      accountId: matAccountId,
      type: 'expense',
      amountCents: 100,
      description: 'Assinatura semanal',
      frequency: 'weekly',
      startDate: '2030-06-01',
    });
    const yearly = await createRecurringRule(matCtx, {
      accountId: matAccountId,
      type: 'expense',
      amountCents: 100,
      description: 'Anuidade',
      frequency: 'yearly',
      startDate: '2030-06-01',
    });

    const result = await materializeDueRecurring(matCtx, { today: '2030-06-01' });
    expect(result.created).toBe(2);

    const weeklyAfter = await getRecurringRule(matCtx, weekly.id);
    expect(weeklyAfter?.nextOccurrence).toBe('2030-06-08');
    const yearlyAfter = await getRecurringRule(matCtx, yearly.id);
    expect(yearlyAfter?.nextOccurrence).toBe('2031-06-01');

    const noop = await materializeDueRecurring(matCtx, { today: '2030-06-01' });
    expect(noop.rulesProcessed).toBe(0);
    expect(noop.created).toBe(0);

    await deactivateRecurringRule(matCtx, weekly.id);
    await deactivateRecurringRule(matCtx, yearly.id);
  });

  it('dia do mês 31 clampa para fevereiro corretamente, sem pular o mês (regressão T4.1/T4.4)', async () => {
    // `advanceOccurrence` ancorava em `addToIsoDate(current, {months})`, que
    // soma mês e dia num único `Date.UTC`: partindo de 31/01, "+1 mês" já
    // rolava para 03/03 (fevereiro não tem dia 31) e o clamp então calculava
    // o "último dia do mês" sobre MARÇO, pulando fevereiro inteiro. A
    // correção ancora no dia 1 do mês antes de somar o intervalo, então o
    // clamp sempre vê o mês de destino certo.
    const rule = await createRecurringRule(matCtx, {
      accountId: matAccountId,
      type: 'expense',
      amountCents: 100,
      description: 'Dia 31 clampado',
      frequency: 'monthly',
      dayOfMonth: 31,
      startDate: '2030-01-31',
    });

    await materializeDueRecurring(matCtx, { today: '2030-01-31' });
    const after = await getRecurringRule(matCtx, rule.id);
    expect(after?.nextOccurrence).toBe('2030-02-28');

    await deactivateRecurringRule(matCtx, rule.id);
  });

  it('materializeDueRecurringForAllWallets processa todas as carteiras, inclusive outras ativas', async () => {
    const [wallet2] = await db.insert(wallets).values({ name: 'Carteira 2' }).returning();
    const [owner2] = await db
      .insert(users)
      .values({ email: 'owner2@recurring.test', walletId: wallet2!.id, role: 'owner' })
      .returning();
    const ctx2 = createTestWalletContext({ db, walletId: wallet2!.id, userId: owner2!.id });
    const account2 = await createAccount(ctx2, { name: 'Conta 2', type: 'checking' });

    await createRecurringRule(ctx2, {
      accountId: account2.id,
      type: 'expense',
      amountCents: 100,
      description: 'Regra carteira 2',
      frequency: 'monthly',
      startDate: '2030-07-01',
    });

    const result = await materializeDueRecurringForAllWallets(db, '2030-07-01');
    expect(result.created).toBeGreaterThanOrEqual(1);

    const otherWalletTxs = await listTransactions(ctx2, { limit: 50 });
    expect(otherWalletTxs.rows.some((t) => t.description === 'Regra carteira 2')).toBe(true);
    // Carteira isolada (matCtx) não ganha o lançamento da regra de wallet2.
    const matWalletTxs = await listTransactions(matCtx, { limit: 50 });
    expect(matWalletTxs.rows.some((t) => t.description === 'Regra carteira 2')).toBe(false);
  });
});
