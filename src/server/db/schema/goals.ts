import { date, foreignKey, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { billRecurrences } from './bills';
import { categories } from './categories';
import { goalKind } from './enums';
import { wallets } from './wallets';

/**
 * Metas financeiras (viagem, poupança, quitar dívida, etc.). O progresso
 * NUNCA é um saldo ou contador separado: é sempre a soma dos lançamentos
 * (despesa − receita) de `categoryId`, uma categoria dedicada criada junto
 * com a meta — os aportes são lançamentos normais feitos em `/lancamentos`,
 * nunca algo digitado só na tela de metas.
 *
 * `billRecurrenceId`, quando a meta tem prazo, aponta para a série mensal de
 * "conta a pagar" (motor já existente em `bills`/`bill_recurrences`) que
 * lembra o valor a aportar todo mês para cumprir o prazo — pagar essa conta
 * cria o lançamento real na categoria da meta (ver `dal/bills.ts`
 * `markBillStatus`).
 */
export const goals = pgTable(
  'goals',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    name: text('name').notNull(),
    kind: goalKind('kind').notNull().default('saving'),
    targetAmountCents: integer('target_amount_cents').notNull(),
    /**
     * `YYYY-MM-DD`, opcional — sem prazo/aporte fixo não gera conta a pagar
     * recorrente. Quando `monthlyAmountCents` está definido, esta data é
     * CALCULADA (projeção de quando a meta é atingida no ritmo do aporte
     * fixo) em vez de digitada pelo usuário.
     */
    targetDate: date('target_date', { mode: 'string' }),
    /**
     * Aporte mensal FIXO escolhido pelo usuário (modo "por valor"), em vez de
     * prazo. Quando definido, `targetDate` é só a projeção; mudar o aporte ou
     * o progresso recalcula a projeção, nunca o aporte. Mutuamente exclusivo
     * com o modo "por prazo" (onde o aporte é o calculado).
     */
    monthlyAmountCents: integer('monthly_amount_cents'),
    /** Categoria dedicada (despesa, sistema) onde os aportes são lançados. */
    categoryId: uuid('category_id').notNull(),
    /** Série de "conta a pagar" mensal do aporte (null = sem prazo ou cancelada). */
    billRecurrenceId: uuid('bill_recurrence_id'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    unique('goals_wallet_id_id_uq').on(t.walletId, t.id),
    foreignKey({
      name: 'goals_category_fk',
      columns: [t.walletId, t.categoryId],
      foreignColumns: [categories.walletId, categories.id],
    }),
    foreignKey({
      name: 'goals_bill_recurrence_fk',
      columns: [t.walletId, t.billRecurrenceId],
      foreignColumns: [billRecurrences.walletId, billRecurrences.id],
    }),
  ],
);
