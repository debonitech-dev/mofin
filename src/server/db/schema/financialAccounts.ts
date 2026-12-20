import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { financialAccountType } from './enums';
import { wallets } from './wallets';

/**
 * Preset de mapeamento de colunas CSV salvo por conta (T3.1, §5.5 "P2:
 * Nubank, Inter, Itaú, BB" — aqui genérico e editável pelo usuário, sem
 * nomes de banco fixos). Reaproveita `financial_accounts` (decisão de
 * schema: um array jsonb em vez de tabela nova, já que o preset só faz
 * sentido associado a uma conta e não precisa de suas próprias queries).
 */
export interface CsvImportPreset {
  name: string;
  delimiter: ',' | ';';
  dateColumn: string;
  descriptionColumn: string;
  /** Valor único com sinal (exclusivo com débito/crédito). */
  amountColumn?: string;
  debitColumn?: string;
  creditColumn?: string;
  /** Fatura de cartão: valores positivos no arquivo são despesas. */
  invertAmountSign?: boolean;
}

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
    /** Usada quando o WhatsApp não informa a conta. */
    isDefault: boolean('is_default').notNull().default(false),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    color: text('color'),
    icon: text('icon'),
    /** Presets de mapeamento de colunas CSV salvos para esta conta (T3.1). */
    csvImportPresets: jsonb('csv_import_presets').$type<CsvImportPreset[]>().notNull().default([]),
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
