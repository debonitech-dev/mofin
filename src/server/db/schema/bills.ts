import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { users } from './auth';
import { cardInvoices } from './cardInvoices';
import { categories } from './categories';
import { debts } from './debts';
import { billStatus, recurringFrequency } from './enums';
import { financialAccounts } from './financialAccounts';
import { recurringRules } from './recurringRules';
import { transactions } from './transactions';
import { wallets } from './wallets';

/**
 * Série de "contas a pagar" recorrentes (API `POST /api/v1/bills`, campo
 * `recurrence`). Distinta de `recurring_rules` (que gera `transactions`
 * diretamente, ex.: fatura de cartão): aqui cada ocorrência é uma `bills`
 * normal, criada de uma vez (quando `occurrences` é informado) ou uma de
 * cada vez ao pagar a anterior (quando a série não tem fim).
 */
export const billRecurrences = pgTable(
  'bill_recurrences',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    frequency: recurringFrequency('frequency').notNull(),
    /** `null` = sem fim (gera a próxima ao pagar a atual). */
    occurrences: smallint('occurrences'),
    createdAt: createdAtColumn(),
  },
  (t) => [
    check('bill_recurrences_occurrences_positive', sql`${t.occurrences} is null or ${t.occurrences} > 0`),
    unique('bill_recurrences_wallet_id_id_uq').on(t.walletId, t.id),
  ],
);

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
    /** Opcional: série de ocorrências criada via `recurrence` na API (ver `billRecurrences`). */
    recurrenceId: uuid('recurrence_id'),
    /** Opcional: parcela mensal de uma dívida (ver `debts`) — próxima parcela gerada ao pagar tem valor recalculado, não copiado. */
    debtId: uuid('debt_id'),
    /**
     * Opcional: conta gerada pelo fechamento de uma fatura de cartão (ver
     * `schema/cardInvoices.ts`). Pagar essa conta cria uma TRANSFERÊNCIA
     * (conta de origem → cartão), nunca uma despesa — as compras já contaram
     * como despesa. `account_id` aqui é só a conta de origem SUGERIDA (nunca
     * o próprio cartão); `auto_pay` é sempre `false`.
     */
    cardInvoiceId: uuid('card_invoice_id'),
    /**
     * Débito automático (pix automático): ao chegar o vencimento, a conta é
     * paga sozinha (cron/fallback — ver `dal/bills.ts` `autoPayDueBills`),
     * sem exigir ação manual. Exige `accountId` preenchido — sem conta, a
     * baixa automática não roda para a conta (fica pendente até alguém
     * marcar como paga manualmente, igual hoje).
     */
    autoPay: boolean('auto_pay').notNull().default(false),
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
    foreignKey({
      name: 'bills_recurrence_fk',
      columns: [t.walletId, t.recurrenceId],
      foreignColumns: [billRecurrences.walletId, billRecurrences.id],
    }),
    foreignKey({
      name: 'bills_debt_fk',
      columns: [t.walletId, t.debtId],
      foreignColumns: [debts.walletId, debts.id],
    }),
    foreignKey({
      name: 'bills_card_invoice_fk',
      columns: [t.walletId, t.cardInvoiceId],
      foreignColumns: [cardInvoices.walletId, cardInvoices.id],
    }),
    unique('bills_wallet_id_id_uq').on(t.walletId, t.id),
    // No máximo 1 conta a pagar por fatura.
    uniqueIndex('bills_card_invoice_uq')
      .on(t.cardInvoiceId)
      .where(sql`${t.cardInvoiceId} IS NOT NULL`),
    // Consulta de pendências (o Kafas faz polling nisso).
    index('bills_wallet_status_due_idx').on(t.walletId, t.status, t.dueDate),
    // Série de uma conta recorrente, em ordem de vencimento.
    index('bills_recurrence_due_idx').on(t.recurrenceId, t.dueDate),
  ],
);
