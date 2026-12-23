import { pgTable, primaryKey, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn } from './_columns';
import { users } from './auth';
import { userRole } from './enums';
import { wallets } from './wallets';

/**
 * Vínculos EXTRAS usuário → carteira (ex.: carteira do condomínio do mesmo
 * usuário). `users.wallet_id` continua sendo a carteira "home" e NÃO é
 * espelhada aqui (sem backfill): membership = home OU linha nesta tabela —
 * sempre via `isMemberOfWallet`/`isMemberOfWalletCondition`
 * (`dal/walletMembership.ts`), nunca `eq(users.walletId, ...)` solto.
 */
export const walletMembers = pgTable(
  'wallet_members',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id, { onDelete: 'cascade' }),
    role: userRole('role').notNull().default('member'),
    createdAt: createdAtColumn(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.walletId] })],
);
