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

export const transactionType = pgEnum('transaction_type', ['expense', 'income', 'transfer']);

export const transactionSource = pgEnum('transaction_source', [
  'manual',
  'whatsapp',
  'import_csv',
  'import_ofx',
  'recurring',
  /** Importado do banco via Open Finance (Pluggy) — só o sync cria (ver `dal/pluggyCore.ts`). */
  'pluggy',
]);

/** Origem de uma conta financeira: `pluggy` = espelho de conta bancária via Open Finance. */
export const accountProvider = pgEnum('account_provider', ['manual', 'pluggy']);

/** Resultado do último sync de uma conta `provider='pluggy'`. */
export const accountSyncStatus = pgEnum('account_sync_status', ['ok', 'error', 'login_required']);

/**
 * Estado de uma conexão Pluggy (`pluggy_connections`). O limite de 5 conexões
 * por usuário conta só `active`; `disconnected` = desvinculada pelo usuário.
 */
export const pluggyConnectionStatus = pgEnum('pluggy_connection_status', [
  'active',
  'login_required',
  'error',
  'disconnected',
]);

export const billStatus = pgEnum('bill_status', ['pending', 'paid', 'canceled']);

/** Ciclo de fatura de cartão (ver `schema/cardInvoices.ts`). */
export const cardInvoiceStatus = pgEnum('card_invoice_status', ['open', 'closed', 'paid']);

/** Modo de orçamento da carteira (ver `dal/zeroBased.ts`). `classic` = limite mensal por categoria. */
export const budgetMode = pgEnum('budget_mode', ['classic', 'zero_based']);

/**
 * Natureza de uma linha do ledger de alocações do orçamento base zero
 * (`budget_allocations`): `assign` (atribuir/retirar/definir), `move` (perna
 * de movimentação entre categorias), `auto_fill` (distribuir pelas metas),
 * `reversal` (estorno de um grupo — nunca se apaga linha).
 */
export const budgetAllocationKind = pgEnum('budget_allocation_kind', [
  'assign',
  'move',
  'auto_fill',
  'reversal',
]);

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
