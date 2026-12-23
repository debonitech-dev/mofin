import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, distribuirMetasSchema, todayIso, yearMonthToIso, zodErrorMessage } from '@/server/api/schemas';
import { serializeAutoFill } from '@/server/api/serialize';
import { autoFillFromTargets, monthOf } from '@/server/dal/zeroBased';

/**
 * POST /api/v1/orcamentos/base-zero/distribuir-metas (escopo budgets:write) —
 * para cada categoria com meta (orçamento cadastrado em /api/v1/orcamentos)
 * no mês, em ordem alfabética, atribui o que falta até a meta, limitado pelo
 * valor a distribuir. Repetir não duplica. `unfunded` lista o que ficou sem
 * cobertura.
 */
export const POST = apiRoute('v1.orcamentos.base_zero.distribuir', 'budgets:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = distribuirMetasSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const today = todayIso();
  const result = await autoFillFromTargets(auth.ctx, {
    month: parsed.data.month ? yearMonthToIso(parsed.data.month) : monthOf(today),
    today,
  });
  return apiSuccess(serializeAutoFill(result), result.groupId ? 201 : 200);
});
