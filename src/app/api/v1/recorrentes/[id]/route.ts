import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, idParamSchema, patchRecurringRuleSchema, resolveAmountCentsValue, zodErrorMessage } from '@/server/api/schemas';
import { serializeRecurringRule } from '@/server/api/serialize';
import {
  deactivateRecurringRule,
  getRecurringRule,
  listRecurringRules,
  reactivateRecurringRule,
  updateRecurringRule,
} from '@/server/dal/recurring';

/**
 * PATCH /api/v1/recorrentes/{id} (escopo recurring:write) — edita campos da
 * regra e/ou ativa/desativa (`active: true|false`). `startDate`/
 * `next_occurrence` nunca mudam por aqui (ver `updateRecurringRule`).
 */
export const PATCH = apiRoute<{ id: string }>('v1.recorrentes.update', 'recurring:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchRecurringRuleSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  let amountCents: number | undefined;
  if (body.amount !== undefined || body.amount_cents !== undefined) {
    const resolved = resolveAmountCentsValue(body.amount, body.amount_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'Valor inválido: deve ser positivo e no máximo 10000000.00.');
    amountCents = resolved;
  }

  try {
    const current = await getRecurringRule(auth.ctx, idParsed.data.id);
    if (!current) return apiNotFound();

    const hasFieldPatch =
      amountCents !== undefined ||
      body.account_id !== undefined ||
      body.category_id !== undefined ||
      body.type !== undefined ||
      body.description !== undefined ||
      body.frequency !== undefined ||
      body.interval !== undefined ||
      body.day_of_month !== undefined ||
      body.end_date !== undefined;

    if (hasFieldPatch) {
      await updateRecurringRule(auth.ctx, idParsed.data.id, {
        ...(body.account_id !== undefined ? { accountId: body.account_id } : {}),
        ...(body.category_id !== undefined ? { categoryId: body.category_id } : {}),
        ...(body.type !== undefined ? { type: body.type } : {}),
        ...(amountCents !== undefined ? { amountCents } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.frequency !== undefined ? { frequency: body.frequency } : {}),
        ...(body.interval !== undefined ? { interval: body.interval } : {}),
        ...(body.day_of_month !== undefined ? { dayOfMonth: body.day_of_month } : {}),
        ...(body.end_date !== undefined ? { endDate: body.end_date } : {}),
      });
    }

    if (body.active === false) await deactivateRecurringRule(auth.ctx, idParsed.data.id);
    else if (body.active === true) await reactivateRecurringRule(auth.ctx, idParsed.data.id);
  } catch (error) {
    if (error instanceof Error && error.message === 'Regra recorrente não encontrada.') return apiNotFound();
    if (error instanceof Error) return apiError(422, 'invalid_recurring_rule', error.message);
    throw error;
  }

  const rules = await listRecurringRules(auth.ctx, { includeInactive: true });
  const view = rules.find((r) => r.id === idParsed.data.id);
  return apiSuccess({ recurring_rule: view ? serializeRecurringRule(view) : { id: idParsed.data.id } });
});
