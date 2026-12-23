import { sql } from 'drizzle-orm';
import { bigint, boolean, char, date, pgTable, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { financialAccountType } from './enums';
import { wallets } from './wallets';

/**
 * "Conta/Cartão". O saldo NÃO é armazenado: initial_balance + Σ receitas −
 * Σ despesas ± transferências (sem drift).
 */
export const financialAccounts = pgTable(
  'financial_accounts',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    name: text('name').notNull(),
    type: financialAccountType('type').notNull(),
    initialBalanceCents: bigint('initial_balance_cents', { mode: 'number' }).notNull().default(0),
    currency: char('currency', { length: 3 }).notNull().default('BRL'),
    // Só cartão (informativo).
    creditLimitCents: bigint('credit_limit_cents', { mode: 'number' }),
    closingDay: smallint('closing_day'),
    dueDay: smallint('due_day'),
    /**
     * Ciclo de fatura ATIVO (opt-in por cartão — ver `dal/cardInvoices.ts`
     * `activateCardCycle`) a partir desta data = `period_start` da primeira
     * fatura criada. `null` ⇒ cartão funciona como antes (sem faturas).
     * Lançamento com `occurred_on` anterior a esta data nunca recebe
     * `card_invoice_id` (corte para import de extrato antigo/edição retroativa).
     */
    cardInvoicesStartedOn: date('card_invoices_started_on', { mode: 'string' }),
    /** Usada quando o WhatsApp não informa a conta. */
    isDefault: boolean('is_default').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    color: text('color'),
    icon: text('icon'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    // Alvo das FKs compostas (wallet_id, account_id).
    unique('financial_accounts_wallet_id_id_uq').on(t.walletId, t.id),
    uniqueIndex('financial_accounts_wallet_name_active_uq')
      .on(t.walletId, sql`lower(${t.name})`)
      .where(sql`${t.archivedAt} IS NULL`),
  ],
);
