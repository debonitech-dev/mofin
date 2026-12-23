import { apiRoute } from '@/server/api/bearer';
import { apiSuccess } from '@/server/api/respond';
import { deactivateZeroBased } from '@/server/dal/zeroBased';

/**
 * POST /api/v1/orcamentos/base-zero/desativar (escopo budgets:write + dono
 * da carteira) — volta ao orçamento clássico. Alocações ficam no histórico;
 * reativar com o mesmo início (ou anterior) volta a contá-las. Idempotente.
 */
export const POST = apiRoute('v1.orcamentos.base_zero.desativar', 'budgets:write', async (_request, auth) => {
  const result = await deactivateZeroBased(auth.ctx);
  return apiSuccess({ deactivated: result.deactivated, mode: 'classic' });
});
