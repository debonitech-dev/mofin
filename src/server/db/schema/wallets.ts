import { char, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';

export const wallets = pgTable('wallets', {
  id: idColumn(),
  name: text('name').notNull(),
  defaultCurrency: char('default_currency', { length: 3 }).notNull().default('BRL'),
  /**
   * Quem criou esta carteira (nulo para a carteira bootstrap, anterior a esta
   * coluna). Sem FK para `users` (evita import circular com `auth.ts`, que já
   * referencia `wallets`); não implica associação — o criador de uma carteira
   * vinculada (§4.4.5) não é necessariamente membro dela.
   */
  createdByUserId: uuid('created_by_user_id'),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});
