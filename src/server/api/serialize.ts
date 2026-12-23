import 'server-only';
import type { AccountWithBalance, FinancialAccount } from '@/server/dal/accounts';
import type { ApiTransactionView, BudgetSnapshot } from '@/server/dal/apiV1';
import type { BillView } from '@/server/dal/bills';
import type {
  ActivateCardCycleResult,
  CardInvoiceTransaction,
  CardInvoiceView,
  InvoiceWarning,
} from '@/server/dal/cardInvoices';
import type { BudgetRow } from '@/server/dal/budgets';
import type { Category } from '@/server/dal/categories';
import type { PossibleDuplicate } from '@/server/dal/context';
import type { DebtWithProgress, ProjectedInstallment } from '@/server/dal/debts';
import type { GoalWithProgress } from '@/server/dal/goals';
import type { PhoneContactView } from '@/server/dal/phoneContacts';
import type { RecurringRuleView } from '@/server/dal/recurring';
import type {
  AllocationGroupView,
  AllocationWriteResult,
  AutoFillResult,
  EnvelopeSnapshot,
  MoveResult,
  ZeroBasedState,
} from '@/server/dal/zeroBased';
import { diffDays, money } from './schemas';

/** Formato JSON (snake_case) das entidades expostas pela API v1. */

/** Telefone do WhatsApp → membro (`/api/v1/contatos`). */
export function serializePhoneContact(c: PhoneContactView) {
  return {
    id: c.id,
    phone_number: c.phoneNumber,
    user_id: c.userId,
    user_name: c.userName,
    created_at: c.createdAt.toISOString(),
  };
}

export function serializeTransaction(t: ApiTransactionView) {
  return {
    id: t.id,
    type: t.type,
    ...money(t.amountCents),
    description: t.description,
    notes: t.notes,
    occurred_on: t.occurredOn,
    source: t.source,
    category: t.category,
    account: t.account,
    account_inferred: t.accountInferred,
    author_user_id: t.authorUserId,
    created_at: t.createdAt.toISOString(),
    card_invoice_id: t.cardInvoiceId,
  };
}

/** `possible_duplicate_of` da criação de lançamento (§5.4). */
export function serializePossibleDuplicate(d: PossibleDuplicate | null) {
  if (!d) return null;
  return {
    id: d.transactionId,
    occurred_on: d.occurredOn,
    ...money(d.amountCents),
    source: d.source,
  };
}

export function serializeBudget(b: BudgetSnapshot) {
  return {
    category: { id: b.categoryId, name: b.categoryName },
    spent_cents: b.spentCents,
    spent: money(b.spentCents).amount,
    limit_cents: b.limitCents,
    limit: money(b.limitCents).amount,
    status: b.status,
  };
}

export function serializeBill(b: BillView, today: string) {
  return {
    id: b.id,
    description: b.description,
    ...money(b.amountCents),
    due_date: b.dueDate,
    status: b.status,
    is_overdue: b.isOverdue,
    days_until_due: diffDays(today, b.dueDate),
    category: b.category,
    account_id: b.accountId,
    paid_transaction_id: b.paidTransactionId,
    paid_at: b.paidAt ? b.paidAt.toISOString() : null,
    recurrence_id: b.recurrenceId,
    auto_pay: b.autoPay,
    card_invoice_id: b.cardInvoiceId,
  };
}

/** Parcela futura de dívida ainda não materializada em `bills` (ver `listProjectedInstallments`) — só em `/api/v1/pendencias`. */
export function serializeProjectedInstallment(p: ProjectedInstallment, today: string) {
  return {
    id: null,
    description: `Parcela: ${p.name}`,
    ...money(p.amountCents),
    due_date: p.dueDate,
    status: 'pending' as const,
    is_overdue: false,
    days_until_due: diffDays(today, p.dueDate),
    category: { id: p.categoryId, name: p.categoryName },
    account_id: p.accountId,
    paid_transaction_id: null,
    paid_at: null,
    recurrence_id: null,
    projected: true,
    debt_id: p.debtId,
  };
}

export function serializeAccount(a: FinancialAccount | AccountWithBalance) {
  const balanceCents = 'balanceCents' in a ? a.balanceCents : a.initialBalanceCents;
  return {
    id: a.id,
    name: a.name,
    type: a.type,
    currency: a.currency,
    balance_cents: balanceCents,
    balance: money(balanceCents).amount,
    initial_balance_cents: a.initialBalanceCents,
    credit_limit_cents: a.creditLimitCents,
    closing_day: a.closingDay,
    due_day: a.dueDay,
    is_default: a.isDefault,
    color: a.color,
    icon: a.icon,
    archived_at: a.archivedAt ? a.archivedAt.toISOString() : null,
    // Open Finance: `pluggy` = espelho do banco (lançamentos só via POST /sync).
    provider: a.provider,
    sync_status: a.syncStatus,
    last_synced_at: a.lastSyncedAt ? a.lastSyncedAt.toISOString() : null,
  };
}

export function serializeCategory(c: Category) {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    parent_id: c.parentId,
    color: c.color,
    icon: c.icon,
    is_system: c.isSystem,
    archived_at: c.archivedAt ? c.archivedAt.toISOString() : null,
  };
}

export function serializeBudgetRow(b: BudgetRow) {
  return {
    id: b.id,
    category: { id: b.categoryId, name: b.categoryName },
    ...money(b.limitCents),
    month: b.month,
    warn_threshold_pct: b.warnThresholdPct,
  };
}

export function serializeGoal(g: GoalWithProgress) {
  return {
    id: g.id,
    name: g.name,
    kind: g.kind,
    target: money(g.targetAmountCents),
    current: money(g.currentAmountCents),
    progress_pct: g.progressPct,
    target_date: g.targetDate,
    monthly_amount: g.monthlyAmountCents !== null ? money(g.monthlyAmountCents) : null,
    category: { id: g.categoryId, name: g.categoryName },
    monthly_contribution: g.monthlyContributionCents !== null ? money(g.monthlyContributionCents) : null,
    archived_at: g.archivedAt ? g.archivedAt.toISOString() : null,
  };
}

export function serializeDebt(d: DebtWithProgress) {
  return {
    id: d.id,
    name: d.name,
    status: d.status,
    target: money(d.totalAmountCents),
    paid: money(d.paidAmountCents),
    remaining: money(d.remainingCents),
    percent_paid: d.percentPaid,
    monthly_amount: money(d.monthlyAmountCents),
    target_date: d.targetDate,
    due_day: d.dueDay,
    first_due_date: d.firstDueDate,
    boost_months: d.boostMonths ?? [],
    boost_amount: d.boostAmountCents !== null ? money(d.boostAmountCents) : null,
    amortization_mode: d.amortizationMode,
    category: { id: d.categoryId, name: d.categoryName },
    account_id: d.accountId,
    next_installment:
      d.nextDueDate !== null && d.nextAmountCents !== null
        ? { due_date: d.nextDueDate, ...money(d.nextAmountCents) }
        : null,
    projected_payoff_date: d.projectedPayoffDate,
    archived_at: d.archivedAt ? d.archivedAt.toISOString() : null,
  };
}

export function serializeRecurringRule(r: RecurringRuleView) {
  return {
    id: r.id,
    account: { id: r.accountId, name: r.accountName },
    category: r.categoryId ? { id: r.categoryId, name: r.categoryName } : null,
    type: r.type,
    ...money(r.amountCents),
    description: r.description,
    frequency: r.frequency,
    interval: r.interval,
    day_of_month: r.dayOfMonth,
    start_date: r.startDate,
    end_date: r.endDate,
    next_occurrence: r.nextOccurrence,
    active: r.active,
  };
}

// ---------------------------------------------------------------------------
// Faturas de cartão (/api/v1/faturas*)
// ---------------------------------------------------------------------------

/** `closing_date` é exclusivo; `last_purchase_date` é o último dia que ainda entra na fatura. */
function dayBefore(value: string): string {
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

export function serializeCardInvoice(i: CardInvoiceView, today: string) {
  return {
    id: i.id,
    account: { id: i.accountId, name: i.accountName },
    reference_month: i.referenceMonth.slice(0, 7),
    period_start: i.periodStart,
    closing_date: i.closingDate,
    last_purchase_date: dayBefore(i.closingDate),
    due_date: i.dueDate,
    days_until_due: diffDays(today, i.dueDate),
    status: i.status,
    total_cents: i.totalCents,
    total: money(i.totalCents).amount,
    expense_cents: i.expenseCents,
    income_cents: i.incomeCents,
    carried_balance_cents: i.carriedBalanceCents,
    transaction_count: i.transactionCount,
    closed_total_cents: i.closedTotalCents,
    closed_at: i.closedAt ? i.closedAt.toISOString() : null,
    closed_automatically: i.closedAt ? i.closedByUserId === null : null,
    paid_at: i.paidAt ? i.paidAt.toISOString() : null,
    bill: i.bill
      ? {
          id: i.bill.id,
          status: i.bill.status,
          ...money(i.bill.amountCents),
          suggested_source_account_id: i.bill.accountId,
          paid_transaction_id: i.bill.paidTransactionId,
        }
      : null,
  };
}

export function serializeCardInvoiceTransaction(t: CardInvoiceTransaction) {
  return {
    id: t.id,
    type: t.type,
    ...money(t.amountCents),
    description: t.description,
    occurred_on: t.occurredOn,
    category: t.category,
  };
}

export function serializeInvoiceWarning(w: InvoiceWarning) {
  return { code: w.code, message: w.message, recurring_rule_id: w.recurringRuleId, description: w.description };
}

export function serializeCardCycleActivation(a: ActivateCardCycleResult, today: string) {
  return {
    activated: a.activated,
    already_active: a.alreadyActive,
    account: { id: a.accountId, name: a.accountName },
    first_invoice: {
      reference_month: a.referenceMonth.slice(0, 7),
      period_start: a.periodStart,
      closing_date: a.closingDate,
      due_date: a.dueDate,
    },
    linked_transaction_count: a.linkedTransactionCount,
    open_total_cents: a.openTotalCents,
    previous_balance_cents: a.previousBalanceCents,
    balance_adjustment_cents: a.balanceAdjustmentCents,
    new_balance_cents: a.newBalanceCents,
    invoice: a.invoice ? serializeCardInvoice(a.invoice, today) : null,
  };
}

// ---------------------------------------------------------------------------
// Orçamento base zero (/api/v1/orcamentos/base-zero*)
// ---------------------------------------------------------------------------

function ym(month: string): string {
  return month.slice(0, 7);
}

function serializeEnvelopeValues(v: {
  carryCents: number;
  assignedCents: number;
  spentCents: number;
  availableCents: number;
}) {
  return {
    carry_cents: v.carryCents,
    assigned_cents: v.assignedCents,
    spent_cents: v.spentCents,
    available_cents: v.availableCents,
    available: money(v.availableCents).amount,
  };
}

export function serializeZeroBasedState(s: ZeroBasedState) {
  return {
    mode: 'zero_based' as const,
    start_month: ym(s.startMonth),
    month: ym(s.month),
    current_month: ym(s.currentMonth),
    /** Mês passado: RTA "as of" aquele mês (histórico). */
    is_historical: s.month < s.currentMonth,
    ready_to_assign_cents: s.readyToAssignCents,
    ready_to_assign: money(s.readyToAssignCents).amount,
    over_assigned: s.overAssigned,
    breakdown: {
      opening_cents: s.openingCents,
      income_cents: s.incomeCents,
      net_off_budget_cents: s.netOffBudgetCents,
      allocated_cents: s.allocatedCents,
      overspent_prior_cents: s.overspentPriorCents,
      uncategorized_cents: s.uncategorizedCents,
    },
    totals: {
      carry_cents: s.totals.carryCents,
      assigned_cents: s.totals.assignedCents,
      spent_cents: s.totals.spentCents,
      available_cents: s.totals.availableCents,
    },
    categories: s.envelopes.map((e) => ({
      category: { id: e.categoryId, name: e.categoryName },
      ...serializeEnvelopeValues(e),
      target_cents: e.targetCents,
      status: e.status,
      archived: e.archived,
    })),
  };
}

export function serializeAllocationResult(r: AllocationWriteResult) {
  return {
    changed: r.changed,
    idempotent_replay: r.idempotentReplay,
    group_id: r.groupId,
    delta_cents: r.deltaCents,
    month: ym(r.month),
    category: { id: r.category.id, name: r.category.name, ...serializeEnvelopeValues(r.category) },
    ready_to_assign_cents: r.readyToAssignCents,
    ready_to_assign: money(r.readyToAssignCents).amount,
    over_assigned: r.overAssigned,
  };
}

export function serializeMoveResult(r: MoveResult) {
  return {
    changed: r.changed,
    idempotent_replay: r.idempotentReplay,
    group_id: r.groupId,
    month: ym(r.month),
    ...money(r.amountCents),
    from: { id: r.from.id, name: r.from.name, ...serializeEnvelopeValues(r.from) },
    to: { id: r.to.id, name: r.to.name, ...serializeEnvelopeValues(r.to) },
    ready_to_assign_cents: r.readyToAssignCents,
  };
}

export function serializeAllocationGroup(g: AllocationGroupView) {
  return {
    group_id: g.groupId,
    kind: g.kind,
    month: ym(g.month),
    created_at: g.createdAt instanceof Date ? g.createdAt.toISOString() : String(g.createdAt),
    created_by_user_id: g.createdByUserId,
    note: g.note,
    reversed: g.reversed,
    legs: g.legs.map((l) => ({
      id: l.id,
      category: { id: l.categoryId, name: l.categoryName },
      amount_cents: l.amountCents,
      kind: l.kind,
    })),
  };
}

export function serializeAutoFill(r: AutoFillResult) {
  return {
    group_id: r.groupId,
    month: ym(r.month),
    filled: r.filled.map((f) => ({
      category: { id: f.categoryId, name: f.categoryName },
      target_cents: f.targetCents,
      amount_cents: f.amountCents,
    })),
    unfunded: r.unfunded.map((u) => ({
      category: { id: u.categoryId, name: u.categoryName },
      missing_cents: u.missingCents,
    })),
    ready_to_assign_cents: r.readyToAssignCents,
  };
}

export function serializeEnvelope(e: EnvelopeSnapshot) {
  return {
    category: { id: e.categoryId, name: e.categoryName },
    available_cents: e.availableCents,
    available: money(e.availableCents).amount,
    month: ym(e.month),
  };
}
