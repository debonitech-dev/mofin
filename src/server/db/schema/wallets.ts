import { sql } from 'drizzle-orm';
import { char, check, date, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { budgetMode } from './enums';

export const wallets = pgTable(
  'wallets',
  {
    id: idColumn(),
    name: text('name').notNull(),
    defaultCurrency: char('default_currency', { length: 3 }).notNull().default('BRL'),
    /**
     * Quem criou esta carteira (nulo para a carteira bootstrap, anterior a esta
     * coluna). Sem FK para `users` (evita import circular com `auth.ts`, que já
     * referencia `wallets`); não implica associação — o criador de uma carteira
     * vinculada (§4.4.5) não é necessariamente membro dela.
     */
    createdByUserId: uuid('created_by_user_id'),
    /** Orçamento clássico (limite por categoria) ou base zero (ver `dal/zeroBased.ts`). */
    budgetMode: budgetMode('budget_mode').notNull().default('classic'),
    /**
     * 1º dia do mês de início do orçamento base zero. Mantido ao desativar
     * (histórico); reativar grava o novo início. Saldo inicial ("opening")
     * NÃO é armazenado: é sempre calculado (saldo das contas dentro do
     * orçamento antes deste mês) — ver `dal/zeroBased.ts`.
     */
    zbbStartMonth: date('zbb_start_month', { mode: 'string' }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    check(
      'wallets_zbb_start_month_first_day',
      sql`${t.zbbStartMonth} IS NULL OR extract(day from ${t.zbbStartMonth}) = 1`,
    ),
    check(
      'wallets_zbb_start_month_required',
      sql`${t.budgetMode} <> 'zero_based' OR ${t.zbbStartMonth} IS NOT NULL`,
    ),
  ],
);
