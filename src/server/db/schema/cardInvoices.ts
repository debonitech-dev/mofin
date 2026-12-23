import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { users } from './auth';
import { cardInvoiceStatus } from './enums';
import { financialAccounts } from './financialAccounts';
import { wallets } from './wallets';

/**
 * Fatura de cartão de crédito (spec `.omc/specs/spec-fatura-cartao.md`).
 *
 * O total NUNCA é armazenado enquanto a fatura está aberta: é sempre
 * `carried_balance_cents + Σ despesas − Σ receitas` dos lançamentos ligados
 * (`transactions.card_invoice_id`, `deleted_at IS NULL`). `closed_total_cents`
 * é só o retrato do momento do fechamento.
 *
 * Período: `[period_start, closing_date)` — `closing_date` é EXCLUSIVO (uma
 * compra no próprio dia do fechamento cai na fatura seguinte).
 */
export const cardInvoices = pgTable(
  'card_invoices',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    accountId: uuid('account_id').notNull(),
    /** 1º dia do mês do vencimento — identifica a fatura ("fatura de março"). */
    referenceMonth: date('reference_month', { mode: 'string' }).notNull(),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    /** Exclusivo. */
    closingDate: date('closing_date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    status: cardInvoiceStatus('status').notNull().default('open'),
    /** Crédito herdado da fatura anterior (estorno maior que as compras). Sempre ≤ 0. */
    carriedBalanceCents: bigint('carried_balance_cents', { mode: 'number' }).notNull().default(0),
    /** Total no momento do fechamento (informativo). */
    closedTotalCents: bigint('closed_total_cents', { mode: 'number' }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** `null` = fechamento automático (cron/fallback). */
    closedByUserId: uuid('closed_by_user_id').references(() => users.id),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    check('card_invoices_carried_balance_non_positive', sql`${t.carriedBalanceCents} <= 0`),
    check('card_invoices_period_valid', sql`${t.periodStart} < ${t.closingDate}`),
    foreignKey({
      name: 'card_invoices_account_fk',
      columns: [t.walletId, t.accountId],
      foreignColumns: [financialAccounts.walletId, financialAccounts.id],
    }),
    // Alvo das FKs compostas (transactions/bills → card_invoices).
    unique('card_invoices_wallet_id_id_uq').on(t.walletId, t.id),
    unique('card_invoices_account_reference_month_uq').on(t.accountId, t.referenceMonth),
    index('card_invoices_wallet_status_due_idx').on(t.walletId, t.status, t.dueDate),
    index('card_invoices_account_period_idx').on(t.accountId, t.periodStart),
  ],
);
