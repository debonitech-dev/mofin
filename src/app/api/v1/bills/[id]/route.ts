import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  billIdParamSchema,
  isOccurredOnInRange,
  patchBillSchema,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeBill } from '@/server/api/serialize';
import { updateApiBillStatus } from '@/server/dal/apiV1';

/**
 * PATCH /api/v1/bills/{id} (escopo bills:write)
 * - `{"status":"paid","paid_date"?,"account_id"?}` ⇒ cria o lançamento real
 *   (despesa, via `createTransaction`) e linka em `paid_transaction_id`.
 * - `{"status":"canceled"}` ⇒ cancela uma conta pendente.
 *
 * Idempotência: natural pelo estado — repetir "paid" numa conta já paga
 * responde 200 com o mesmo `paid_transaction_id` (nenhum lançamento novo);
 * corrida entre duas requisições é barrada pelo UNIQUE de `external_id`
 * (`bill-paid:<id>`). O header `Idempotency-Key` não é necessário aqui.
 * Transições inválidas (pagar cancelada / cancelar paga) ⇒ 409.
 */
export const PATCH = apiRoute<{ id: string }>('v1.bills.update', 'bills:write', async (request, auth, params) => {
  const idParsed = billIdParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchBillSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const today = todayIso();
  const body = parsed.data;
  let change: Parameters<typeof updateApiBillStatus>[2];
  if (body.status === 'paid') {
    const paidDate = body.paid_date ?? today;
    if (!isOccurredOnInRange(paidDate, today)) {
      return apiError(400, 'invalid_date', 'paid_date deve estar entre hoje−3 anos e hoje+1 ano.');
    }
    change = { status: 'paid', paidDate, ...(body.account_id ? { accountId: body.account_id } : {}) };
  } else {
    change = { status: 'canceled' };
  }

  const result = await updateApiBillStatus(auth.ctx, idParsed.data.id, change, today);
  switch (result.outcome) {
    case 'not_found':
      return apiNotFound();
    case 'account_not_found':
      return apiError(422, 'account_not_found', 'account_id não encontrada.');
    case 'conflict':
      return apiError(409, 'invalid_transition', `Conta está com status "${result.currentStatus}".`);
    default:
      return apiSuccess({ bill: serializeBill(result.bill, today), changed: result.outcome === 'updated' });
  }
});
