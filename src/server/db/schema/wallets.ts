import { char, pgTable, text } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';

export const wallets = pgTable('wallets', {
  id: idColumn(),
  name: text('name').notNull(),
  defaultCurrency: char('default_currency', { length: 3 }).notNull().default('BRL'),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});
