import { sql } from 'drizzle-orm';
import { char, foreignKey, integer, jsonb, pgTable, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn } from './_columns';
import { users } from './auth';
import { importFormat, importStatus } from './enums';
import { financialAccounts } from './financialAccounts';
import { wallets } from './wallets';

export const importBatches = pgTable(
  'import_batches',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    accountId: uuid('account_id').notNull(),
    uploadedByUserId: uuid('uploaded_by_user_id')
      .notNull()
      .references(() => users.id),
    format: importFormat('format').notNull(),
    fileSha256: char('file_sha256', { length: 64 }).notNull(),
    status: importStatus('status').notNull().default('preview'),
    rowsTotal: integer('rows_total').notNull().default(0),
    rowsNew: integer('rows_new').notNull().default(0),
    rowsDuplicate: integer('rows_duplicate').notNull().default(0),
    rowsMatched: integer('rows_matched').notNull().default(0),
    /** Só ids/valores anteriores, sem descrições (§5.3.3). */
    undoPayload: jsonb('undo_payload'),
    createdAt: createdAtColumn(),
    committedAt: timestamp('committed_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'import_batches_account_fk',
      columns: [t.walletId, t.accountId],
      foreignColumns: [financialAccounts.walletId, financialAccounts.id],
    }),
    uniqueIndex('import_batches_committed_file_uq')
      .on(t.walletId, t.accountId, t.fileSha256)
      .where(sql`${t.status} = 'committed'`),
    // Necessária p/ FKs compostas transactions.import_batch_id e import_rows.batch_id.
    unique('import_batches_wallet_id_id_uq').on(t.walletId, t.id),
  ],
);
