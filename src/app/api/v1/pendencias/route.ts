import { apiRoute } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { addToIsoDate, pendenciasQuerySchema, searchParamsToObject, todayIso, zodErrorMessage } from '@/server/api/schemas';
import { serializeBill } from '@/server/api/serialize';
import { listApiBills } from '@/server/dal/apiV1';

/**
 * GET /api/v1/pendencias?status=pending|overdue|paid|canceled|all&due_within_days=N
 * (escopo bills:read). Contas a pagar — o assistente consulta
 * periodicamente para avisar vencimentos (o app não tem webhook de saída).
 * `overdue` é calculado (vencimento < hoje e pendente), nunca armazenado.
 */
export const GET = apiRoute('v1.pendencias', 'bills:read', async (request, auth) => {
  const parsed = pendenciasQuerySchema.safeParse(searchParamsToObject(request.nextUrl.searchParams));
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const today = todayIso();
  const q = parsed.data;
  const bills = await listApiBills(auth.ctx, {
    status: q.status,
    today,
    limit: q.limit,
    ...(q.due_within_days !== undefined ? { dueUntil: addToIsoDate(today, { days: q.due_within_days }) } : {}),
  });

  return apiSuccess({
    today,
    data: bills.map((b) => serializeBill(b, today)),
    count: bills.length,
    total_cents: bills.reduce((sum, b) => sum + b.amountCents, 0),
  });
});
