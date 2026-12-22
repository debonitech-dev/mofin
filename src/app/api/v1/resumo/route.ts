import { apiRoute } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  diffDays,
  money,
  monthEndIso,
  monthStartIso,
  resumoQuerySchema,
  searchParamsToObject,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeBudget } from '@/server/api/serialize';
import { getApiSummary, getBudgetSnapshots } from '@/server/dal/apiV1';

/** Período máximo de um resumo (evita varreduras enormes). */
const MAX_RANGE_DAYS = 400;

/**
 * GET /api/v1/resumo?from=YYYY-MM-DD&to=YYYY-MM-DD&group_by=category|month
 * (escopo reports:read). Padrão: mês corrente. Transferências não entram.
 * Inclui status dos orçamentos do mês de `to` e `pending_bills_cents`
 * (contas a pagar pendentes com vencimento no período) +
 * `overdue_bills_cents` (pendentes já vencidas até hoje) +
 * `projected_bills_cents` (parcelas futuras de dívidas ainda não
 * materializadas como conta a pagar, mesma projeção de `/pendencias`) +
 * `combined_pending_bills_cents` (pending + projected, para quem quer um
 * só número de "quanto falta pagar no período").
 */
export const GET = apiRoute('v1.resumo', 'reports:read', async (request, auth) => {
  const parsed = resumoQuerySchema.safeParse(searchParamsToObject(request.nextUrl.searchParams));
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const today = todayIso();
  const from = parsed.data.from ?? monthStartIso(today);
  const to = parsed.data.to ?? monthEndIso(today);
  if (from > to) return apiError(400, 'invalid_range', 'from deve ser anterior ou igual a to.');
  if (diffDays(from, to) > MAX_RANGE_DAYS) {
    return apiError(400, 'invalid_range', `Período máximo de ${MAX_RANGE_DAYS} dias.`);
  }

  const summary = await getApiSummary(auth.ctx, { from, to, groupBy: parsed.data.group_by, today });
  const budgets = await getBudgetSnapshots(auth.ctx, monthStartIso(to), monthEndIso(to));

  return apiSuccess({
    period: { from, to },
    group_by: parsed.data.group_by,
    income_cents: summary.incomeCents,
    income: money(summary.incomeCents).amount,
    expense_cents: summary.expenseCents,
    expense: money(summary.expenseCents).amount,
    net_cents: summary.incomeCents - summary.expenseCents,
    net: money(summary.incomeCents - summary.expenseCents).amount,
    transaction_count: summary.transactionCount,
    ...(summary.byCategory
      ? {
          by_category: summary.byCategory.map((g) => ({
            category: g.categoryId ? { id: g.categoryId, name: g.categoryName } : null,
            type: g.type,
            ...money(g.totalCents),
            count: g.count,
          })),
        }
      : {}),
    ...(summary.byMonth
      ? {
          by_month: summary.byMonth.map((g) => ({
            month: g.month,
            income_cents: g.incomeCents,
            expense_cents: g.expenseCents,
            net_cents: g.incomeCents - g.expenseCents,
          })),
        }
      : {}),
    budgets: { month: monthStartIso(to).slice(0, 7), items: budgets.map(serializeBudget) },
    pending_bills_cents: summary.pendingBillsCents,
    pending_bills: money(summary.pendingBillsCents).amount,
    pending_bills_count: summary.pendingBillsCount,
    overdue_bills_cents: summary.overdueBillsCents,
    overdue_bills_count: summary.overdueBillsCount,
    projected_bills_cents: summary.projectedBillsCents,
    projected_bills: money(summary.projectedBillsCents).amount,
    projected_bills_count: summary.projectedBillsCount,
    combined_pending_bills_cents: summary.pendingBillsCents + summary.projectedBillsCents,
    combined_pending_bills: money(summary.pendingBillsCents + summary.projectedBillsCents).amount,
  });
});
