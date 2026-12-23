import { sql } from 'drizzle-orm';
import { bigint, check, date, foreignKey, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn } from './_columns';
import { apiKeys } from './apiKeys';
import { users } from './auth';
import { categories } from './categories';
import { budgetAllocationKind } from './enums';
import { wallets } from './wallets';

/**
 * Ledger de alocações do orçamento base zero (.omc/specs/spec-orcamento-base-zero.md).
 * Só se insere — desfazer é inserir as linhas inversas (`kind='reversal'`).
 * Disponível/RTA são sempre calculados na leitura (`dal/zeroBased.ts`).
 *
 * `group_id` agrupa as linhas de UMA operação (as duas pernas de uma
 * movimentação, todas as linhas de um "distribuir pelas metas") e é o alvo do
 * estorno. `external_id` (Idempotency-Key) nunca se repete entre as linhas de
 * um grupo: a perna de saída grava `<chave>:from` e a de entrada `<chave>:to`.
 */
export const budgetAllocations = pgTable(
  'budget_allocations',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    /** 1º dia do mês. */
    month: date('month', { mode: 'string' }).notNull(),
    /** Categoria RAIZ de despesa (validado no DAL). */
    categoryId: uuid('category_id').notNull(),
    /** Com sinal; nunca zero. */
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    kind: budgetAllocationKind('kind').notNull(),
    groupId: uuid('group_id').notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    apiKeyId: uuid('api_key_id'),
    externalId: text('external_id'),
    note: text('note'),
    createdAt: createdAtColumn(),
  },
  (t) => [
    check('budget_allocations_amount_nonzero', sql`${t.amountCents} <> 0`),
    check('budget_allocations_month_first_day', sql`extract(day from ${t.month}) = 1`),
    foreignKey({
      name: 'budget_allocations_category_fk',
      columns: [t.walletId, t.categoryId],
      foreignColumns: [categories.walletId, categories.id],
    }),
    foreignKey({
      name: 'budget_allocations_api_key_fk',
      columns: [t.walletId, t.apiKeyId],
      foreignColumns: [apiKeys.walletId, apiKeys.id],
    }),
    uniqueIndex('budget_allocations_wallet_external_id_uq')
      .on(t.walletId, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
    index('budget_allocations_wallet_month_idx').on(t.walletId, t.month),
    index('budget_allocations_wallet_group_idx').on(t.walletId, t.groupId),
  ],
);
