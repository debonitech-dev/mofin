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
import { cancelBill, editBillAmount, hardDeleteBill, markBillStatus } from '@/server/dal/bills';

/**
 * PATCH /api/v1/bills/{id} (escopo bills:write)
 * - `{"status":"paid","paid_date"?,"account_id"?}` ⇒ cria o lançamento real
 *   (despesa, via `createTransaction`) e linka em `paid_transaction_id`.
 * - `{"status":"canceled"}` ⇒ cancela uma conta pendente.
 * - `{"status":"pending","amount_cents"}` ⇒ edita o valor de uma conta
 *   pendente. Se for parcela de dívida, recalcula o prazo da dívida
 *   inteira (ver `dal/bills.ts` `editBillAmount`).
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

  if (body.status === 'pending') {
    const result = await editBillAmount(auth.ctx, idParsed.data.id, body.amount_cents);
    switch (result.outcome) {
      case 'not_found':
        return apiNotFound();
      case 'conflict':
        return apiError(409, 'invalid_transition', `Conta está com status "${result.currentStatus}".`);
      default:
        return apiSuccess({ bill: serializeBill(result.bill, today) });
    }
  }

  let change: Parameters<typeof markBillStatus>[2];
  if (body.status === 'paid') {
    // Marcar como paga sempre cria o lançamento real: `bills:write` sozinho
    // deixaria uma chave "só para contas a pagar" lançar despesas arbitrárias.
    if (!auth.scopes.includes('transactions:write')) {
      return apiError(403, 'forbidden', 'Marcar como paga requer também o escopo transactions:write.');
    }
    const paidDate = body.paid_date ?? today;
    if (!isOccurredOnInRange(paidDate, today)) {
      return apiError(400, 'invalid_date', 'paid_date deve estar entre hoje−3 anos e hoje+1 ano.');
    }
    change = { status: 'paid', paidDate, ...(body.account_id ? { accountId: body.account_id } : {}) };
  } else {
    change = { status: 'canceled' };
  }

  const result = await markBillStatus(auth.ctx, idParsed.data.id, change, today);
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

/**
 * DELETE /api/v1/bills/{id} (escopo bills:write).
 * - Sem `?force=true`: cancela (mesmo efeito de `PATCH {"status":"canceled"}`).
 * - Com `?force=true`: remove a linha do banco. Conta paga tem lançamento
 *   vinculado ⇒ `409 has_linked_records` (apague o lançamento antes).
 */
export const DELETE = apiRoute<{ id: string }>('v1.bills.delete', 'bills:write', async (request, auth, params) => {
  const idParsed = billIdParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  if (request.nextUrl.searchParams.get('force') === 'true') {
    const result = await hardDeleteBill(auth.ctx, idParsed.data.id);
    if (result.outcome === 'not_found') return apiNotFound();
    if (result.outcome === 'linked') {
      return apiError(409, 'has_linked_records', `Conta paga tem ${result.linkedCount} lançamento vinculado. Apague-o antes.`);
    }
    return apiSuccess({ deleted: true });
  }

  const result = await cancelBill(auth.ctx, idParsed.data.id, todayIso());
  switch (result.outcome) {
    case 'not_found':
      return apiNotFound();
    case 'conflict':
      return apiError(409, 'invalid_transition', `Conta está com status "${result.currentStatus}".`);
    default:
      return apiSuccess({ canceled: true });
  }
});
