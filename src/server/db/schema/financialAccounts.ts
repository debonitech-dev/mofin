import { sql } from 'drizzle-orm';
import { bigint, boolean, char, check, date, index, pgTable, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { accountProvider, accountSyncStatus, financialAccountType } from './enums';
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
    /**
     * Open Finance (Pluggy, spec `.omc/specs/spec-openfinance-pluggy.md`):
     * `pluggy` ⇒ conta espelho do banco — lançamentos só entram pelo sync
     * (trava em `dal/transactions.ts`) e a conta nunca é `is_default`.
     */
    provider: accountProvider('provider').notNull().default('manual'),
    pluggyItemId: text('pluggy_item_id'),
    pluggyAccountId: text('pluggy_account_id'),
    /** Sync só importa transações com `occurred_on >= ` esta data (= data de corte + 1 dia). */
    pluggySyncStartedOn: date('pluggy_sync_started_on', { mode: 'string' }),
    /** Saldo informado pelo banco no último sync (informativo; o saldo do app continua calculado). */
    bankBalanceCents: bigint('bank_balance_cents', { mode: 'number' }),
    bankBalanceAt: timestamp('bank_balance_at', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    /** Reivindicação de sync em andamento (UPDATE condicional; expira em 10 min). */
    syncClaimedAt: timestamp('sync_claimed_at', { withTimezone: true }),
    syncStatus: accountSyncStatus('sync_status'),
    /** Detalhe do último erro de sync — NUNCA logado nem enviado em push. */
    syncError: text('sync_error'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    // Alvo das FKs compostas (wallet_id, account_id).
    unique('financial_accounts_wallet_id_id_uq').on(t.walletId, t.id),
    uniqueIndex('financial_accounts_wallet_name_active_uq')
      .on(t.walletId, sql`lower(${t.name})`)
      .where(sql`${t.archivedAt} IS NULL`),
    // Conta sincronizada nunca é a conta padrão (lançamento sem conta cairia nela).
    check(
      'financial_accounts_pluggy_not_default',
      sql`${t.provider} <> 'pluggy' OR ${t.isDefault} = false`,
    ),
    // A mesma conta bancária não pode espelhar duas contas da carteira (contaria em dobro).
    uniqueIndex('financial_accounts_wallet_pluggy_account_uq')
      .on(t.walletId, t.pluggyAccountId)
      .where(sql`${t.pluggyAccountId} IS NOT NULL`),
    index('financial_accounts_wallet_pluggy_item_idx')
      .on(t.walletId, t.pluggyItemId)
      .where(sql`${t.pluggyItemId} IS NOT NULL`),
  ],
);
