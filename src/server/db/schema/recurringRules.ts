import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  pgTable,
  smallint,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { users } from './auth';
import { categories } from './categories';
import { entryKind, recurringFrequency } from './enums';
import { financialAccounts } from './financialAccounts';
import { wallets } from './wallets';

export const recurringRules = pgTable(
  'recurring_rules',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    accountId: uuid('account_id').notNull(),
    categoryId: uuid('category_id'),
    type: entryKind('type').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    description: text('description').notNull(),
    frequency: recurringFrequency('frequency').notNull(),
    interval: smallint('interval').notNull().default(1),
    dayOfMonth: smallint('day_of_month'),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }),
    nextOccurrence: date('next_occurrence', { mode: 'string' }).notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    check('recurring_rules_amount_positive', sql`${t.amountCents} > 0`),
    // Necessária p/ FKs compostas transactions.recurring_rule_id e bills.recurring_rule_id.
    unique('recurring_rules_wallet_id_id_uq').on(t.walletId, t.id),
    foreignKey({
      name: 'recurring_rules_account_fk',
      columns: [t.walletId, t.accountId],
      foreignColumns: [financialAccounts.walletId, financialAccounts.id],
    }),
    foreignKey({
      name: 'recurring_rules_category_fk',
      columns: [t.walletId, t.categoryId],
      foreignColumns: [categories.walletId, categories.id],
    }),
  ],
);
