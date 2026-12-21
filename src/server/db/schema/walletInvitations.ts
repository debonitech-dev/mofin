import { sql } from 'drizzle-orm';
import { pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn } from './_columns';
import { users } from './auth';
import { userRole } from './enums';
import { wallets } from './wallets';

export const walletInvitations = pgTable(
  'wallet_invitations',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    /** Sempre lowercase. */
    email: text('email').notNull(),
    /** Papel que o convidado assume ao aceitar (§4.4.5): 'owner' só no 1º convite de uma carteira vinculada criada por outra pessoa. */
    role: userRole('role').notNull().default('member'),
    invitedByUserId: uuid('invited_by_user_id')
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
  },
  (t) => [
    uniqueIndex('wallet_invitations_pending_email_uq')
      .on(t.walletId, t.email)
      .where(sql`${t.acceptedAt} IS NULL AND ${t.revokedAt} IS NULL`),
  ],
);
