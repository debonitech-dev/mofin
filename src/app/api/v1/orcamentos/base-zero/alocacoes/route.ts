import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  MAX_AMOUNT_CENTS,
  MAX_BODY_BYTES,
  alocacaoSchema,
  resolveAmountCentsValue,
  resolveSignedAmountCentsValue,
  todayIso,
  yearMonthToIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeAllocationResult } from '@/server/api/serialize';
import { resolveBudgetCategory, resolveIdempotencyKey } from '@/server/api/zeroBased';
import { allocate, monthOf } from '@/server/dal/zeroBased';

/**
 * POST /api/v1/orcamentos/base-zero/alocacoes (escopo budgets:write).
 * `operation`: `assign` (+valor), `unassign` (−valor; 422
 * `insufficient_category_balance` com `available_cents` se a categoria
 * ficaria negativa) ou `set` (define o alocado do mês; insere a diferença).
 * `Idempotency-Key` OBRIGATÓRIA em assign/unassign (header ou
 * `idempotency_key`); repetir com corpo diferente ⇒ 409
 * `idempotency_key_conflict`. `set` dispensa a chave (repetir ⇒ diferença 0).
 * Atribuir mais que o valor a distribuir é permitido (`over_assigned: true`).
 */
export const POST = apiRoute('v1.orcamentos.base_zero.alocacoes', 'budgets:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = alocacaoSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const idem = resolveIdempotencyKey(request, body.idempotency_key, body.operation !== 'set');
  if (!idem.ok) return idem.response;

  let amountCents: number | null;
  if (body.operation === 'set') {
    amountCents = resolveSignedAmountCentsValue(body.amount, body.amount_cents);
    if (amountCents !== null && (amountCents < 0 || amountCents > MAX_AMOUNT_CENTS)) amountCents = null;
  } else {
    amountCents = resolveAmountCentsValue(body.amount, body.amount_cents);
  }
  if (amountCents === null) {
    return apiError(400, 'invalid_amount', 'Valor inválido: deve ser positivo (ou zero em set) e no máximo 10000000.00.');
  }

  const category = await resolveBudgetCategory(
    auth.ctx,
    { ...(body.category ? { name: body.category } : {}), ...(body.category_id ? { id: body.category_id } : {}) },
    'category',
  );
  if (!category.ok) return category.response;

  const today = todayIso();
  const result = await allocate(auth.ctx, {
    categoryId: category.id,
    month: body.month ? yearMonthToIso(body.month) : monthOf(today),
    operation: body.operation,
    amountCents,
    ...(idem.key ? { externalId: idem.key } : {}),
    note: body.note ?? null,
    today,
  });
  return apiSuccess(serializeAllocationResult(result), result.changed ? 201 : 200);
});
