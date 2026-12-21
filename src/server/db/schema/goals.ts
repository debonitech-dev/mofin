import { date, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { financialAccounts } from './financialAccounts';
import { goalKind } from './enums';
import { wallets } from './wallets';

/**
 * Metas financeiras (viagem, poupança, quitar dívida, etc.). O progresso
 * nunca é um contador separado: é sempre o saldo calculado da conta
 * vinculada (mesma convenção de `financial_accounts` — ver `dal/accounts.ts`
 * `selectBalances`), para reaproveitar o motor de saldo já existente em vez
 * de duplicar lógica de "quanto já guardei".
 */
export const goals = pgTable('goals', {
  id: idColumn(),
  walletId: uuid('wallet_id')
    .notNull()
    .references(() => wallets.id),
  name: text('name').notNull(),
  kind: goalKind('kind').notNull().default('saving'),
  targetAmountCents: integer('target_amount_cents').notNull(),
  /** `YYYY-MM-DD`, opcional. */
  targetDate: date('target_date', { mode: 'string' }),
  /** Conta cujo saldo mede o progresso (ex.: poupança dedicada à meta). */
  accountId: uuid('account_id')
    .notNull()
    .references(() => financialAccounts.id),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});
