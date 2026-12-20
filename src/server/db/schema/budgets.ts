import { sql } from 'drizzle-orm';
import { bigint, check, date, foreignKey, pgTable, smallint, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { categories } from './categories';
import { wallets } from './wallets';

/**
 * "Orçamento/Meta". Orçamento efetivo do mês M = linha month=M, senão a
 * linha month=NULL (padrão de todo mês).
 */
export const budgets = pgTable(
  'budgets',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    categoryId: uuid('category_id').notNull(),
    limitCents: bigint('limit_cents', { mode: 'number' }).notNull(),
    /** 1º dia do mês; NULL = orçamento padrão de todo mês. */
    month: date('month', { mode: 'string' }),
    warnThresholdPct: smallint('warn_threshold_pct').notNull().default(80),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    check('budgets_limit_positive', sql`${t.limitCents} > 0`),
    check('budgets_month_first_day', sql`${t.month} IS NULL OR extract(day from ${t.month}) = 1`),
    foreignKey({
      name: 'budgets_category_fk',
      columns: [t.walletId, t.categoryId],
      foreignColumns: [categories.walletId, categories.id],
    }),
    // PG15+: duas linhas month=NULL para a mesma categoria conflitam.
    unique('budgets_wallet_category_month_uq').on(t.walletId, t.categoryId, t.month).nullsNotDistinct(),
  ],
);
