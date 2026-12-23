import { apiRoute } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  baseZeroQuerySchema,
  searchParamsToObject,
  todayIso,
  yearMonthToIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeZeroBasedState } from '@/server/api/serialize';
import { getZeroBasedState } from '@/server/dal/zeroBased';
import { getWalletBudgetMode } from '@/server/dal/zeroBasedCore';

/**
 * GET /api/v1/orcamentos/base-zero?month=YYYY-MM (escopo budgets:read) —
 * estado do orçamento base zero no mês (padrão: mês atual): valor a
 * distribuir (RTA) com a decomposição, totais e, por categoria raiz de
 * despesa, carry/assigned/spent/available/target/status. Mês passado ⇒
 * estado "as of" aquele mês (`is_historical: true`).
 *
 * Modo clássico ⇒ 200 `{ mode: "classic" }` (o assistente descobre o modo
 * por aqui antes de ativar).
 */
export const GET = apiRoute('v1.orcamentos.base_zero.get', 'budgets:read', async (request, auth) => {
  const parsed = baseZeroQuerySchema.safeParse(searchParamsToObject(request.nextUrl.searchParams));
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const mode = await getWalletBudgetMode(auth.ctx);
  if (mode.mode !== 'zero_based') {
    return apiSuccess({
      mode: 'classic',
      start_month: null,
      message:
        'O orçamento base zero não está ativo. O dono da carteira ativa com POST /api/v1/orcamentos/base-zero/ativar.',
    });
  }

  const state = await getZeroBasedState(auth.ctx, {
    ...(parsed.data.month ? { month: yearMonthToIso(parsed.data.month) } : {}),
    today: todayIso(),
  });
  return apiSuccess(serializeZeroBasedState(state));
});
