import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, idParamSchema, patchBudgetSchema, resolveAmountCentsValue, zodErrorMessage } from '@/server/api/schemas';
import { serializeBudgetRow } from '@/server/api/serialize';
import { deleteBudget, getBudget, updateBudget } from '@/server/dal/budgets';
import { getCategory } from '@/server/dal/categories';

/** PATCH /api/v1/orcamentos/{id} (escopo budgets:write) — edita limite/limiar; categoria/mês não mudam. */
export const PATCH = apiRoute<{ id: string }>('v1.orcamentos.update', 'budgets:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchBudgetSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  let limitCents: number | undefined;
  if (body.limit !== undefined || body.limit_cents !== undefined) {
    const resolved = resolveAmountCentsValue(body.limit, body.limit_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'limit inválido.');
    limitCents = resolved;
  }

  try {
    const updated = await updateBudget(auth.ctx, idParsed.data.id, {
      ...(limitCents !== undefined ? { limitCents } : {}),
      ...(body.warn_threshold_pct !== undefined ? { warnThresholdPct: body.warn_threshold_pct } : {}),
    });
    const category = await getCategory(auth.ctx, updated.categoryId);
    return apiSuccess({ budget: serializeBudgetRow({ ...updated, categoryName: category?.name ?? '' }) });
  } catch (error) {
    if (error instanceof Error && error.message === 'Orçamento não encontrado.') return apiNotFound();
    if (error instanceof Error) return apiError(422, 'invalid_budget', error.message);
    throw error;
  }
});

/** DELETE /api/v1/orcamentos/{id} (escopo budgets:write). */
export const DELETE = apiRoute<{ id: string }>('v1.orcamentos.delete', 'budgets:write', async (_request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const current = await getBudget(auth.ctx, idParsed.data.id);
  if (!current) return apiNotFound();

  await deleteBudget(auth.ctx, idParsed.data.id);
  return apiSuccess({ deleted: true });
});
