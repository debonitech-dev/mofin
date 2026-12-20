import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { users } from './auth';
import { categories } from './categories';
import { billStatus } from './enums';
import { financialAccounts } from './financialAccounts';
import { recurringRules } from './recurringRules';
import { transactions } from './transactions';
import { wallets } from './wallets';

/**
 * "Conta a pagar" (escopo Kafas). "overdue" é calculado no SELECT
 * (due_date < hoje AND status='pending') — não armazenado.
 */
export const bills = pgTable(
  'bills',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id),
    categoryId: uuid('category_id'),
    /** Conta pretendida para o pagamento. */
    accountId: uuid('account_id'),
    description: text('description').notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    status: billStatus('status').notNull().default('pending'),
    /** Lançamento real criado ao marcar como pago. */
    paidTransactionId: uuid('paid_transaction_id'),
    /** Opcional: conta gerada por uma regra recorrente (ex.: fatura mensal). */
    recurringRuleId: uuid('recurring_rule_id'),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    check('bills_amount_positive', sql`${t.amountCents} > 0`),
    foreignKey({
      name: 'bills_category_fk',
      columns: [t.walletId, t.categoryId],
      foreignColumns: [categories.walletId, categories.id],
    }),
    foreignKey({
      name: 'bills_account_fk',
      columns: [t.walletId, t.accountId],
      foreignColumns: [financialAccounts.walletId, financialAccounts.id],
    }),
    foreignKey({
      name: 'bills_paid_transaction_fk',
      columns: [t.walletId, t.paidTransactionId],
      foreignColumns: [transactions.walletId, transactions.id],
    }),
    foreignKey({
      name: 'bills_recurring_rule_fk',
      columns: [t.walletId, t.recurringRuleId],
      foreignColumns: [recurringRules.walletId, recurringRules.id],
    }),
    unique('bills_wallet_id_id_uq').on(t.walletId, t.id),
    // Consulta de pendências (o Kafas faz polling nisso).
    index('bills_wallet_status_due_idx').on(t.walletId, t.status, t.dueDate),
  ],
);
