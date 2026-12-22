import { apiRoute } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { addToIsoDate, pendenciasQuerySchema, searchParamsToObject, todayIso, zodErrorMessage } from '@/server/api/schemas';
import { serializeBill, serializeProjectedInstallment } from '@/server/api/serialize';
import { listBills } from '@/server/dal/bills';
import { listProjectedInstallments } from '@/server/dal/debts';

/**
 * GET /api/v1/pendencias?status=pending|overdue|paid|canceled|all&due_within_days=N
 * (escopo bills:read). Contas a pagar — o assistente consulta
 * periodicamente para avisar vencimentos (o app não tem webhook de saída).
 * `overdue` é calculado (vencimento < hoje e pendente), nunca armazenado.
 *
 * Com `status=pending` ou `all`, inclui também as parcelas FUTURAS de
 * dívidas ainda não materializadas em `bills` (projeção de caixa — a
 * parcela pendente atual de cada dívida já é um item normal) — cada uma
 * marcada com `"projected": true` e `"debt_id"`, nunca persistida.
 */
export const GET = apiRoute('v1.pendencias', 'bills:read', async (request, auth) => {
  const parsed = pendenciasQuerySchema.safeParse(searchParamsToObject(request.nextUrl.searchParams));
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const today = todayIso();
  const q = parsed.data;
  const dueUntil = q.due_within_days !== undefined ? addToIsoDate(today, { days: q.due_within_days }) : undefined;
  const bills = await listBills(auth.ctx, {
    status: q.status,
    today,
    limit: q.limit,
    ...(dueUntil !== undefined ? { dueUntil } : {}),
  });

  const projected =
    q.status === 'pending' || q.status === 'all' ? await listProjectedInstallments(auth.ctx, { dueUntil }) : [];

  const data = [...bills.map((b) => serializeBill(b, today)), ...projected.map((p) => serializeProjectedInstallment(p, today))]
    .sort((a, b) => a.due_date.localeCompare(b.due_date))
    .slice(0, q.limit);

  return apiSuccess({
    today,
    data,
    count: data.length,
    total_cents: data.reduce((sum, b) => sum + b.amount_cents, 0),
  });
});
