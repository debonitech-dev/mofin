import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, createRecurringRuleSchema, resolveAmountCentsValue, zodErrorMessage } from '@/server/api/schemas';
import { serializeRecurringRule } from '@/server/api/serialize';
import { createRecurringRule, listRecurringRules } from '@/server/dal/recurring';

/** GET /api/v1/recorrentes?include_inactive=true (escopo recurring:read). */
export const GET = apiRoute('v1.recorrentes.list', 'recurring:read', async (request, auth) => {
  const includeInactive = request.nextUrl.searchParams.get('include_inactive') === 'true';
  const rules = await listRecurringRules(auth.ctx, { includeInactive });
  return apiSuccess({ data: rules.map(serializeRecurringRule), count: rules.length });
});

/** POST /api/v1/recorrentes (escopo recurring:write) — cria uma regra de lançamento recorrente. */
export const POST = apiRoute('v1.recorrentes.create', 'recurring:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;

  const parsed = createRecurringRuleSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const amountCents = resolveAmountCentsValue(body.amount, body.amount_cents);
  if (amountCents === null) return apiError(400, 'invalid_amount', 'Valor inválido: deve ser positivo e no máximo 10000000.00.');

  try {
    const created = await createRecurringRule(auth.ctx, {
      accountId: body.account_id,
      categoryId: body.category_id ?? null,
      type: body.type,
      amountCents,
      description: body.description,
      frequency: body.frequency,
      ...(body.interval !== undefined ? { interval: body.interval } : {}),
      ...(body.day_of_month !== undefined ? { dayOfMonth: body.day_of_month } : {}),
      startDate: body.start_date,
      ...(body.end_date !== undefined ? { endDate: body.end_date } : {}),
    });
    const rules = await listRecurringRules(auth.ctx, { includeInactive: true });
    const view = rules.find((r) => r.id === created.id);
    return apiSuccess({ recurring_rule: view ? serializeRecurringRule(view) : { id: created.id } }, 201);
  } catch (error) {
    if (error instanceof Error) return apiError(422, 'invalid_recurring_rule', error.message);
    throw error;
  }
});
