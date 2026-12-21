import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, createGoalSchema, resolveAmountCentsValue, zodErrorMessage } from '@/server/api/schemas';
import { serializeGoal } from '@/server/api/serialize';
import { createGoal, getGoal, listGoals } from '@/server/dal/goals';

/** GET /api/v1/metas (escopo goals:read) — lista metas ativas com progresso. */
export const GET = apiRoute('v1.metas.list', 'goals:read', async (_request, auth) => {
  const goals = await listGoals(auth.ctx);
  return apiSuccess({ data: goals.map(serializeGoal), count: goals.length });
});

/** POST /api/v1/metas (escopo goals:write) — cria a meta e sua categoria dedicada. */
export const POST = apiRoute('v1.metas.create', 'goals:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;

  const parsed = createGoalSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const targetAmountCents = resolveAmountCentsValue(body.target, body.target_cents);
  if (targetAmountCents === null) return apiError(400, 'invalid_amount', 'target inválido.');

  let monthlyAmountCents: number | null = null;
  if (body.monthly_amount !== undefined || body.monthly_amount_cents !== undefined) {
    monthlyAmountCents = resolveAmountCentsValue(body.monthly_amount, body.monthly_amount_cents);
    if (monthlyAmountCents === null) return apiError(400, 'invalid_amount', 'monthly_amount inválido.');
  }

  try {
    const created = await createGoal(auth.ctx, {
      name: body.name,
      kind: body.kind,
      targetAmountCents,
      targetDate: body.target_date ?? null,
      monthlyAmountCents,
    });
    const goal = await getGoal(auth.ctx, created.id);
    return apiSuccess({ goal: serializeGoal(goal!) }, 201);
  } catch (error) {
    if (error instanceof Error) return apiError(422, 'invalid_goal', error.message);
    throw error;
  }
});
