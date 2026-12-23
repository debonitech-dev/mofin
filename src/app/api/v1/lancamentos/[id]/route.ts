import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  idParamSchema,
  isOccurredOnInRange,
  patchLancamentoSchema,
  resolveAmountCentsValue,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeTransaction } from '@/server/api/serialize';
import { getTransactionView } from '@/server/dal/apiV1';
import { softDeleteTransaction, updateTransaction } from '@/server/dal/transactions';

/**
 * PATCH /api/v1/lancamentos/{id} (escopo transactions:write) — edita um
 * lançamento manual/de importação. Transferências não podem ser editadas
 * por aqui (ver `updateTransaction`, que rejeita `type='transfer'`).
 */
export const PATCH = apiRoute<{ id: string }>('v1.lancamentos.update', 'transactions:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchLancamentoSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  let amountCents: number | undefined;
  if (body.amount !== undefined || body.amount_cents !== undefined) {
    const resolved = resolveAmountCentsValue(body.amount, body.amount_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'Valor inválido: deve ser positivo e no máximo 10000000.00.');
    amountCents = resolved;
  }

  const today = todayIso();
  if (body.occurred_on !== undefined && !isOccurredOnInRange(body.occurred_on, today)) {
    return apiError(400, 'invalid_date', 'occurred_on deve estar entre hoje−3 anos e hoje+1 ano.');
  }

  try {
    await updateTransaction(auth.ctx, idParsed.data.id, {
      ...(amountCents !== undefined ? { amountCents } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.occurred_on !== undefined ? { occurredOn: body.occurred_on } : {}),
      ...(body.category_id !== undefined ? { categoryId: body.category_id } : {}),
      ...(body.account_id !== undefined ? { accountId: body.account_id } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'Lançamento não encontrado.') return apiNotFound();
    if (error instanceof Error && error.message === 'Conta não encontrada.') {
      return apiError(422, 'account_not_found', 'account_id não encontrada.');
    }
    if (error instanceof Error && error.message === 'Categoria não encontrada.') {
      return apiError(422, 'category_not_found', 'category_id não encontrada.');
    }
    if (error instanceof Error && error.message.includes('não pode usar uma categoria de')) {
      return apiError(422, 'category_kind_mismatch', error.message);
    }
    if (error instanceof Error && error.message === 'Use updateTransfer para editar uma transferência.') {
      return apiError(409, 'not_editable', 'Transferências não podem ser editadas por aqui.');
    }
    throw error;
  }

  const view = await getTransactionView(auth.ctx, idParsed.data.id);
  return apiSuccess({ transaction: view ? serializeTransaction(view) : { id: idParsed.data.id } });
});

/**
 * DELETE /api/v1/lancamentos/{id} (escopo transactions:write) — soft delete.
 * Se for uma perna de transferência, apaga as duas (ver `softDeleteTransaction`).
 */
export const DELETE = apiRoute<{ id: string }>('v1.lancamentos.delete', 'transactions:write', async (_request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  try {
    await softDeleteTransaction(auth.ctx, idParsed.data.id);
  } catch (error) {
    if (error instanceof Error && error.message === 'Lançamento não encontrado.') return apiNotFound();
    throw error;
  }

  return apiSuccess({ deleted: true });
});
