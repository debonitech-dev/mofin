import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, foreignKey, index, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { apiKeys } from './apiKeys';
import { users } from './auth';
import { cardInvoices } from './cardInvoices';
import { categories } from './categories';
import { transactionSource, transactionType } from './enums';
import { financialAccounts } from './financialAccounts';
import { recurringRules } from './recurringRules';
import { wallets } from './wallets';

/** "Lançamento". Valor sempre positivo; o sinal vem de `type`. */
export const transactions = pgTable(
  'transactions',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    accountId: uuid('account_id').notNull(),
    /** NULL ⇒ "A revisar". */
    categoryId: uuid('category_id'),
    /** Autor (atribuição por pessoa). */
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    type: transactionType('type').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    occurredOn: date('occurred_on', { mode: 'string' }).notNull(),
    /** Horário opcional do lançamento, `HH:MM` (24h). NULL ⇒ sem horário informado. */
    occurredAtTime: text('occurred_at_time'),
    description: text('description').notNull(),
    notes: text('notes'),
    source: transactionSource('source').notNull(),
    /** Qual chave de API criou (para undo via API). */
    apiKeyId: uuid('api_key_id'),
    /** Idempotency-Key do WhatsApp. */
    externalId: text('external_id'),
    /** Conta não informada (usou a conta padrão). */
    accountInferred: boolean('account_inferred').notNull().default(false),
    recurringRuleId: uuid('recurring_rule_id'),
    recurringOccurrence: date('recurring_occurrence', { mode: 'string' }),
    transferGroupId: uuid('transfer_group_id'),
    /**
     * Fatura de cartão à qual a compra/estorno pertence (ver
     * `schema/cardInvoices.ts`). Gravada na criação (não recalculada por
     * intervalo de datas depois). Só expense/income em cartão com ciclo
     * ativo — nunca em pernas de transferência.
     */
    cardInvoiceId: uuid('card_invoice_id'),
    /**
     * Open Finance (Pluggy): lançamento manual que parece ser o mesmo que
     * este importado (para o assistente perguntar/mesclar). Só marcação.
     */
    possibleDuplicateOfId: uuid('possible_duplicate_of_id'),
    /**
     * Open Finance (Pluggy): perna candidata de transferência entre duas
     * contas sincronizadas da carteira (mesmo valor, tipos opostos, ±2 dias).
     * Só marcação — não vira `transfer_group_id` automaticamente.
     */
    transferPairCandidateId: uuid('transfer_pair_candidate_id'),
    /** Soft delete. */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    check('transactions_amount_positive', sql`${t.amountCents} > 0`),
    check(
      'transactions_occurred_at_time_format',
      sql`${t.occurredAtTime} IS NULL OR ${t.occurredAtTime} ~ '^([01]\\d|2[0-3]):[0-5]\\d$'`,
    ),

    // FKs compostas: um lançamento nunca referencia algo de outra carteira.
    foreignKey({
      name: 'transactions_account_fk',
      columns: [t.walletId, t.accountId],
      foreignColumns: [financialAccounts.walletId, financialAccounts.id],
    }),
    foreignKey({
      name: 'transactions_category_fk',
      columns: [t.walletId, t.categoryId],
      foreignColumns: [categories.walletId, categories.id],
    }),
    foreignKey({
      name: 'transactions_recurring_rule_fk',
      columns: [t.walletId, t.recurringRuleId],
      foreignColumns: [recurringRules.walletId, recurringRules.id],
    }),
    foreignKey({
      name: 'transactions_card_invoice_fk',
      columns: [t.walletId, t.cardInvoiceId],
      foreignColumns: [cardInvoices.walletId, cardInvoices.id],
    }),
    foreignKey({
      name: 'transactions_api_key_fk',
      columns: [t.walletId, t.apiKeyId],
      foreignColumns: [apiKeys.walletId, apiKeys.id],
    }),
    foreignKey({
      name: 'transactions_possible_duplicate_fk',
      columns: [t.walletId, t.possibleDuplicateOfId],
      foreignColumns: [t.walletId, t.id],
    }),
    foreignKey({
      name: 'transactions_transfer_pair_candidate_fk',
      columns: [t.walletId, t.transferPairCandidateId],
      foreignColumns: [t.walletId, t.id],
    }),

    // Idempotência (§5.1): "AND deleted_at IS NULL" para que reativar após
    // soft-delete permita reinserir.
    uniqueIndex('transactions_source_external_id_uq')
      .on(t.walletId, t.source, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    uniqueIndex('transactions_recurring_occurrence_uq')
      .on(t.recurringRuleId, t.recurringOccurrence)
      .where(sql`${t.recurringRuleId} IS NOT NULL AND ${t.deletedAt} IS NULL`),

    // Necessária p/ FK composta bills.paid_transaction_id.
    unique('transactions_wallet_id_id_uq').on(t.walletId, t.id),

    index('transactions_wallet_occurred_idx').on(t.walletId, t.occurredOn.desc()),
    index('transactions_wallet_category_occurred_idx').on(t.walletId, t.categoryId, t.occurredOn),
    // Candidatos de dedup (§5.2).
    index('transactions_account_amount_occurred_idx').on(t.accountId, t.amountCents, t.occurredOn),
    index('transactions_card_invoice_idx').on(t.cardInvoiceId),
  ],
);
