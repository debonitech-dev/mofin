import 'server-only';
import type { ApiTransactionView, BudgetSnapshot } from '@/server/dal/apiV1';
import type { BillView } from '@/server/dal/bills';
import type { PossibleDuplicate } from '@/server/dal/context';
import { diffDays, money } from './schemas';

/** Formato JSON (snake_case) das entidades expostas pela API v1. */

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
  };
}
