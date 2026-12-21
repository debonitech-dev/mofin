import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { apiKeys } from './apiKeys';
import { users } from './auth';
import { categories } from './categories';
import { transactionSource, transactionType } from './enums';
import { financialAccounts } from './financialAccounts';
import { importBatches } from './importBatches';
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
    /** OFX FITID. */
    fitid: text('fitid'),
    /** Hash CSV (§5.1). */
    importFingerprint: char('import_fingerprint', { length: 64 }),
    importBatchId: uuid('import_batch_id'),
    /** Manual/WhatsApp confirmado por extrato. */
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    /** Conta não informada (usou a conta padrão). */
    accountInferred: boolean('account_inferred').notNull().default(false),
    recurringRuleId: uuid('recurring_rule_id'),
    recurringOccurrence: date('recurring_occurrence', { mode: 'string' }),
    transferGroupId: uuid('transfer_group_id'),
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
      name: 'transactions_import_batch_fk',
      columns: [t.walletId, t.importBatchId],
      foreignColumns: [importBatches.walletId, importBatches.id],
    }),
    foreignKey({
      name: 'transactions_api_key_fk',
      columns: [t.walletId, t.apiKeyId],
      foreignColumns: [apiKeys.walletId, apiKeys.id],
    }),

    // Camada 1 de dedup (§5.1). CORRIGIDO (review B1): todos levam
    // "AND deleted_at IS NULL" para que reimportar após "Desfazer importação"
    // (soft-delete) volte a inserir as linhas.
    uniqueIndex('transactions_source_external_id_uq')
      .on(t.walletId, t.source, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    uniqueIndex('transactions_account_fitid_uq')
      .on(t.accountId, t.fitid)
      .where(sql`${t.fitid} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    uniqueIndex('transactions_account_fingerprint_uq')
      .on(t.accountId, t.importFingerprint)
      .where(sql`${t.importFingerprint} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    uniqueIndex('transactions_recurring_occurrence_uq')
      .on(t.recurringRuleId, t.recurringOccurrence)
      .where(sql`${t.recurringRuleId} IS NOT NULL AND ${t.deletedAt} IS NULL`),

    // Necessária p/ FKs compostas import_rows.matched_transaction_id e bills.paid_transaction_id.
    unique('transactions_wallet_id_id_uq').on(t.walletId, t.id),

    index('transactions_wallet_occurred_idx').on(t.walletId, t.occurredOn.desc()),
    index('transactions_wallet_category_occurred_idx').on(t.walletId, t.categoryId, t.occurredOn),
    // Candidatos de dedup (§5.2).
    index('transactions_account_amount_occurred_idx').on(t.accountId, t.amountCents, t.occurredOn),
  ],
);
