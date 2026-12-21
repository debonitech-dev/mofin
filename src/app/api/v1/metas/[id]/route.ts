import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, idParamSchema, patchGoalSchema, resolveAmountCentsValue, zodErrorMessage } from '@/server/api/schemas';
import { serializeGoal } from '@/server/api/serialize';
import { archiveGoal, getGoal, hardDeleteGoal, updateGoal } from '@/server/dal/goals';

/** GET /api/v1/metas/{id} (escopo goals:read). */
export const GET = apiRoute<{ id: string }>('v1.metas.get', 'goals:read', async (_request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const goal = await getGoal(auth.ctx, idParsed.data.id);
  if (!goal) return apiNotFound();
  return apiSuccess({ goal: serializeGoal(goal) });
});

/** PATCH /api/v1/metas/{id} (escopo goals:write) — categoria dedicada não muda; mudar valor-alvo/prazo recalcula o aporte mensal. */
export const PATCH = apiRoute<{ id: string }>('v1.metas.update', 'goals:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchGoalSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  let targetAmountCents: number | undefined;
  if (body.target !== undefined || body.target_cents !== undefined) {
    const resolved = resolveAmountCentsValue(body.target, body.target_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'target inválido.');
    targetAmountCents = resolved;
  }

  let monthlyAmountCents: number | undefined;
  if (body.monthly_amount !== undefined || body.monthly_amount_cents !== undefined) {
    const resolved = resolveAmountCentsValue(body.monthly_amount, body.monthly_amount_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'monthly_amount inválido.');
    monthlyAmountCents = resolved;
  }

  try {
    await updateGoal(auth.ctx, idParsed.data.id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.kind !== undefined ? { kind: body.kind } : {}),
      ...(targetAmountCents !== undefined ? { targetAmountCents } : {}),
      // target_date e monthly_amount(_cents) são mutuamente exclusivos (zod refine);
      // escolher um explicitamente limpa o outro no plano da meta.
      ...(body.target_date !== undefined ? { targetDate: body.target_date, monthlyAmountCents: null } : {}),
      ...(monthlyAmountCents !== undefined ? { monthlyAmountCents, targetDate: null } : {}),
    });
    const goal = await getGoal(auth.ctx, idParsed.data.id);
    return apiSuccess({ goal: serializeGoal(goal!) });
  } catch (error) {
    if (error instanceof Error && error.message === 'Meta não encontrada.') return apiNotFound();
    if (error instanceof Error) return apiError(422, 'invalid_goal', error.message);
    throw error;
  }
});

/**
 * DELETE /api/v1/metas/{id} (escopo goals:write).
 * - Sem `?force=true`: arquivamento soft; a conta e o histórico ficam intactos.
 * - Com `?force=true`: remove a meta do banco. Tem aporte lançado ⇒
 *   `409 has_linked_records` (apague os lançamentos antes, um a um).
 */
export const DELETE = apiRoute<{ id: string }>('v1.metas.delete', 'goals:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  if (request.nextUrl.searchParams.get('force') === 'true') {
    try {
      const result = await hardDeleteGoal(auth.ctx, idParsed.data.id);
      if (!result.ok) {
        return apiError(409, 'has_linked_records', `Meta tem ${result.linkedCount} lançamento(s) vinculado(s). Apague-os antes.`);
      }
      return apiSuccess({ deleted: true });
    } catch (error) {
      if (error instanceof Error && error.message === 'Meta não encontrada.') return apiNotFound();
      throw error;
    }
  }

  const current = await getGoal(auth.ctx, idParsed.data.id);
  if (!current) return apiNotFound();
  if (current.archivedAt) return apiError(409, 'already_archived', 'Meta já arquivada.');

  await archiveGoal(auth.ctx, idParsed.data.id);
  return apiSuccess({ archived: true });
});
