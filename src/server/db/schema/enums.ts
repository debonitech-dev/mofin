import { pgEnum } from 'drizzle-orm/pg-core';

// Enums do modelo de dados (.omc/plans/autopilot-impl.md §2).

export const userRole = pgEnum('user_role', ['owner', 'member']);

export const financialAccountType = pgEnum('financial_account_type', [
  'checking',
  'savings',
  'cash',
  'credit_card',
  'investment',
  'voucher',
  'voucher_fuel',
  'other',
]);

/** Natureza de categorias e de regras recorrentes (sem "transfer"). */
export const entryKind = pgEnum('entry_kind', ['expense', 'income']);

export const recurringFrequency = pgEnum('recurring_frequency', ['weekly', 'monthly', 'yearly']);

export const importFormat = pgEnum('import_format', ['csv', 'ofx']);

export const importStatus = pgEnum('import_status', ['preview', 'committed', 'discarded', 'undone']);

export const importDecision = pgEnum('import_decision', ['new', 'duplicate', 'match', 'possible_match', 'skip']);

export const transactionType = pgEnum('transaction_type', ['expense', 'income', 'transfer']);

export const transactionSource = pgEnum('transaction_source', [
  'manual',
  'whatsapp',
  'import_csv',
  'import_ofx',
  'recurring',
]);

export const billStatus = pgEnum('bill_status', ['pending', 'paid', 'canceled']);

/** Categoria descritiva de uma meta financeira (§ metas): sem efeito no cálculo de progresso. */
export const goalKind = pgEnum('goal_kind', ['saving', 'travel', 'debt', 'other']);

/**
 * `reduce_term`: mantém o valor das parcelas e encurta/estende o prazo quando
 * o pagamento foge do planejado (única implementada no v1). `reduce_installment`
 * mantém o prazo e recalcula o valor das próximas parcelas — reservado para o
 * futuro, ainda não oferecido na UI/API.
 */
export const debtAmortizationMode = pgEnum('debt_amortization_mode', [
  'reduce_term',
  'reduce_installment',
]);

export const debtStatus = pgEnum('debt_status', ['active', 'paid_off']);
