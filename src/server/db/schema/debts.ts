import { sql } from 'drizzle-orm';
import { check, date, foreignKey, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { categories } from './categories';
import { debtAmortizationMode, debtStatus } from './enums';
import { financialAccounts } from './financialAccounts';
import { wallets } from './wallets';

/**
 * Dívida (financiamento, empréstimo — "meta ao contrário": abate até zerar
 * em vez de juntar até atingir). Saldo devedor NUNCA é armazenado: é sempre
 * `total_amount_cents − soma dos lançamentos de despesa em categoryId` (mesma
 * convenção de `goals` — os pagamentos são lançamentos normais; pagar a
 * conta a pagar mensal gerada aqui, ou lançar manualmente na categoria da
 * dívida, têm o mesmo efeito no saldo).
 *
 * Plano (mesma dualidade de `goals`): ou o usuário informa `targetDate`
 * (prazo) e `monthlyAmountCents` é CALCULADO para zerar o saldo até lá, ou
 * informa `monthlyAmountCents` (aporte fixo) e a data de quitação vira só
 * uma projeção exibida (não armazenada) — `targetDate` fica `null` nesse
 * modo. A parcela efetiva de cada mês (calculada em `dal/debts.ts`) é sempre
 * `min(saldo devedor, valor do plano para aquele mês)` — é esse clamp, não um
 * contador de parcelas, que faz o prazo encurtar sozinho quando o usuário
 * paga a mais (modo `reduce_term`, único implementado no v1).
 */
export const debts = pgTable(
  'debts',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    name: text('name').notNull(),
    totalAmountCents: integer('total_amount_cents').notNull(),
    monthlyAmountCents: integer('monthly_amount_cents').notNull(),
    /** Preenchido só no modo "por prazo" — no modo "por valor" é `null` (a data é só projetada). */
    targetDate: date('target_date', { mode: 'string' }),
    /** Meses (1-12) com parcela reforçada (ex.: 13º salário). `null`/vazio = nenhum. */
    boostMonths: integer('boost_months').array(),
    /** Obrigatório quando `boostMonths` não é vazio. */
    boostAmountCents: integer('boost_amount_cents'),
    /** Dia de vencimento (1-31, clampado ao último dia do mês quando ele é mais curto). */
    dueDay: integer('due_day').notNull(),
    /**
     * Opcional: início da dívida no futuro (ex.: parcela só começa a vencer
     * daqui a meses). O dia precisa bater com `dueDay` (clamp de fim de mês
     * aceito). Enquanto preenchida e nenhum pagamento foi lançado, a primeira
     * parcela NÃO é materializada em `bills` até a data chegar — só então
     * (leitura em `dal/debts.ts`) vira conta a pagar de verdade. `null` =
     * comportamento padrão (primeira parcela no próximo `dueDay`).
     */
    firstDueDate: date('first_due_date', { mode: 'string' }),
    amortizationMode: debtAmortizationMode('amortization_mode').notNull().default('reduce_term'),
    status: debtStatus('status').notNull().default('active'),
    /** Categoria dedicada (despesa, sistema) onde os pagamentos são lançados. */
    categoryId: uuid('category_id').notNull(),
    /** Conta padrão sugerida ao pagar a parcela (opcional). */
    accountId: uuid('account_id'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    unique('debts_wallet_id_id_uq').on(t.walletId, t.id),
    check('debts_total_amount_positive', sql`${t.totalAmountCents} > 0`),
    check('debts_monthly_amount_positive', sql`${t.monthlyAmountCents} > 0`),
    check('debts_due_day_range', sql`${t.dueDay} between 1 and 31`),
    check(
      'debts_boost_amount_required',
      sql`${t.boostMonths} is null or cardinality(${t.boostMonths}) = 0 or ${t.boostAmountCents} > 0`,
    ),
    foreignKey({
      name: 'debts_category_fk',
      columns: [t.walletId, t.categoryId],
      foreignColumns: [categories.walletId, categories.id],
    }),
    foreignKey({
      name: 'debts_account_fk',
      columns: [t.walletId, t.accountId],
      foreignColumns: [financialAccounts.walletId, financialAccounts.id],
    }),
  ],
);
