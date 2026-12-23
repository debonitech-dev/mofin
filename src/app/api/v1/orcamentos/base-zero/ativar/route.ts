import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, ativarBaseZeroSchema, todayIso, yearMonthToIso, zodErrorMessage } from '@/server/api/schemas';
import { serializeZeroBasedState } from '@/server/api/serialize';
import { activateZeroBased } from '@/server/dal/zeroBased';

/**
 * POST /api/v1/orcamentos/base-zero/ativar (escopo budgets:write + dono da
 * carteira) — ativa o orçamento base zero a partir de `start_month`
 * (padrão: mês atual). Idempotente (já ativo ⇒ `already_active: true`).
 *
 * Exige que a reconciliação do saldo legado de todo cartão com ciclo de
 * fatura configurado já tenha rodado (`POST /api/v1/faturas/ativar` com
 * `confirm: true`); senão 409 `card_reconciliation_pending` com a prévia de
 * cada cartão em `pending_cards`.
 */
export const POST = apiRoute('v1.orcamentos.base_zero.ativar', 'budgets:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = ativarBaseZeroSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const result = await activateZeroBased(auth.ctx, {
    ...(parsed.data.start_month ? { startMonth: yearMonthToIso(parsed.data.start_month) } : {}),
    today: todayIso(),
  });
  return apiSuccess({
    activated: result.activated,
    already_active: result.alreadyActive,
    reused_allocation_count: result.reusedAllocationCount,
    unbudgeted_spent_cents: result.unbudgetedSpentCents,
    state: serializeZeroBasedState(result.state),
  });
});
