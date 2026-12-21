import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, createBudgetSchema, resolveAmountCentsValue, zodErrorMessage } from '@/server/api/schemas';
import { serializeBudgetRow } from '@/server/api/serialize';
import { createBudget, listBudgets } from '@/server/dal/budgets';
import { getCategory } from '@/server/dal/categories';

/** GET /api/v1/orcamentos (escopo budgets:read) — lista orçamentos padrão + overrides mensais. */
export const GET = apiRoute('v1.orcamentos.list', 'budgets:read', async (_request, auth) => {
  const budgets = await listBudgets(auth.ctx);
  return apiSuccess({ data: budgets.map(serializeBudgetRow), count: budgets.length });
});

/** POST /api/v1/orcamentos (escopo budgets:write) — cria um orçamento padrão ou override de um mês. */
export const POST = apiRoute('v1.orcamentos.create', 'budgets:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;

  const parsed = createBudgetSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const limitCents = resolveAmountCentsValue(body.limit, body.limit_cents);
  if (limitCents === null) return apiError(400, 'invalid_amount', 'limit inválido.');

  try {
    const created = await createBudget(auth.ctx, {
      categoryId: body.category_id,
      limitCents,
      ...(body.month !== undefined ? { month: body.month } : {}),
      ...(body.warn_threshold_pct !== undefined ? { warnThresholdPct: body.warn_threshold_pct } : {}),
    });
    const category = await getCategory(auth.ctx, created.categoryId);
    return apiSuccess(
      { budget: serializeBudgetRow({ ...created, categoryName: category?.name ?? '' }) },
      201,
    );
  } catch (error) {
    if (error instanceof Error) return apiError(422, 'invalid_budget', error.message);
    throw error;
  }
});
