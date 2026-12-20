import { sql } from 'drizzle-orm';
import { bigint, char, check, date, foreignKey, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn } from './_columns';
import { categories } from './categories';
import { importDecision, transactionType } from './enums';
import { importBatches } from './importBatches';
import { transactions } from './transactions';
import { wallets } from './wallets';

/** Staging temporário: apagado no commit ou em 24h pelo cron (usa created_at). */
export const importRows = pgTable(
  'import_rows',
  {
    id: idColumn(),
    batchId: uuid('batch_id').notNull(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    rowIndex: integer('row_index').notNull(),
    occurredOn: date('occurred_on', { mode: 'string' }).notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    type: transactionType('type').notNull(),
    description: text('description').notNull(),
    fitid: text('fitid'),
    fingerprint: char('fingerprint', { length: 64 }).notNull(),
    decision: importDecision('decision').notNull(),
    matchedTransactionId: uuid('matched_transaction_id'),
    suggestedCategoryId: uuid('suggested_category_id'),
    createdAt: createdAtColumn(),
  },
  (t) => [
    check('import_rows_amount_positive', sql`${t.amountCents} > 0`),
    foreignKey({
      name: 'import_rows_batch_fk',
      columns: [t.walletId, t.batchId],
      foreignColumns: [importBatches.walletId, importBatches.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'import_rows_matched_transaction_fk',
      columns: [t.walletId, t.matchedTransactionId],
      foreignColumns: [transactions.walletId, transactions.id],
    }),
    foreignKey({
      name: 'import_rows_suggested_category_fk',
      columns: [t.walletId, t.suggestedCategoryId],
      foreignColumns: [categories.walletId, categories.id],
    }),
  ],
);
