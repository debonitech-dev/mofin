import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  movimentacaoSchema,
  movimentacoesQuerySchema,
  resolveAmountCentsValue,
  searchParamsToObject,
  todayIso,
  yearMonthToIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeAllocationGroup, serializeMoveResult } from '@/server/api/serialize';
import { resolveBudgetCategory, resolveIdempotencyKey } from '@/server/api/zeroBased';
import { listAllocationGroups, monthOf, moveBetweenCategories } from '@/server/dal/zeroBased';

/**
 * POST /api/v1/orcamentos/base-zero/movimentacoes (escopo budgets:write) —
 * move dinheiro entre duas categorias no mesmo mês. `Idempotency-Key`
 * OBRIGATÓRIA. Origem sem saldo ⇒ 422 `insufficient_category_balance` com
 * `available_cents`, salvo `allow_negative: true`.
 */
export const POST = apiRoute('v1.orcamentos.base_zero.mover', 'budgets:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = movimentacaoSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const idem = resolveIdempotencyKey(request, body.idempotency_key, true);
  if (!idem.ok) return idem.response;

  const amountCents = resolveAmountCentsValue(body.amount, body.amount_cents);
  if (amountCents === null) {
    return apiError(400, 'invalid_amount', 'Valor inválido: deve ser positivo e no máximo 10000000.00.');
  }

  const from = await resolveBudgetCategory(
    auth.ctx,
    {
      ...(body.from_category ? { name: body.from_category } : {}),
      ...(body.from_category_id ? { id: body.from_category_id } : {}),
    },
    'from_category',
  );
  if (!from.ok) return from.response;
  const to = await resolveBudgetCategory(
    auth.ctx,
    {
      ...(body.to_category ? { name: body.to_category } : {}),
      ...(body.to_category_id ? { id: body.to_category_id } : {}),
    },
    'to_category',
  );
  if (!to.ok) return to.response;

  const today = todayIso();
  const result = await moveBetweenCategories(auth.ctx, {
    fromCategoryId: from.id,
    toCategoryId: to.id,
    month: body.month ? yearMonthToIso(body.month) : monthOf(today),
    amountCents,
    allowNegative: body.allow_negative === true,
    ...(idem.key ? { externalId: idem.key } : {}),
    note: body.note ?? null,
    today,
  });
  return apiSuccess(serializeMoveResult(result), result.changed ? 201 : 200);
});

/**
 * GET /api/v1/orcamentos/base-zero/movimentacoes?month=YYYY-MM&limit (escopo
 * budgets:read) — histórico de operações do ledger (atribuições,
 * movimentações, distribuições, estornos) agrupadas por `group_id`, mais
 * recentes primeiro.
 */
export const GET = apiRoute('v1.orcamentos.base_zero.historico', 'budgets:read', async (request, auth) => {
  const parsed = movimentacoesQuerySchema.safeParse(searchParamsToObject(request.nextUrl.searchParams));
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const groups = await listAllocationGroups(auth.ctx, {
    ...(parsed.data.month ? { month: yearMonthToIso(parsed.data.month) } : {}),
    limit: parsed.data.limit,
  });
  return apiSuccess({ data: groups.map(serializeAllocationGroup), count: groups.length });
});
