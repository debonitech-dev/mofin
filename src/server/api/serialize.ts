import 'server-only';
import type { AccountWithBalance, FinancialAccount } from '@/server/dal/accounts';
import type { ApiTransactionView, BudgetSnapshot } from '@/server/dal/apiV1';
import type { BillView } from '@/server/dal/bills';
import type { BudgetRow } from '@/server/dal/budgets';
import type { Category } from '@/server/dal/categories';
import type { PossibleDuplicate } from '@/server/dal/context';
import type { DebtWithProgress, ProjectedInstallment } from '@/server/dal/debts';
import type { GoalWithProgress } from '@/server/dal/goals';
import type { PhoneContactView } from '@/server/dal/phoneContacts';
import type { RecurringRuleView } from '@/server/dal/recurring';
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
