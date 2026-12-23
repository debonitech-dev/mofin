import { z } from 'zod';
import { apiRoute } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import {
  desfazerMovimentacaoQuerySchema,
  searchParamsToObject,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeAllocationGroup } from '@/server/api/serialize';
import { reverseAllocationGroup } from '@/server/dal/zeroBased';

const groupParamSchema = z.object({ group_id: z.uuid() });

/**
 * DELETE /api/v1/orcamentos/base-zero/movimentacoes/{group_id}?allow_negative=true
 * (escopo budgets:write) — desfaz a operação inserindo as linhas inversas
 * (nada é apagado). Idempotente: já desfeita ⇒ 200 `reversed: false`.
 * Retirar de uma categoria que já gastou o dinheiro ⇒ 422
 * `insufficient_category_balance`, salvo `allow_negative=true`.
 */
export const DELETE = apiRoute<{ group_id: string }>(
  'v1.orcamentos.base_zero.desfazer',
  'budgets:write',
  async (request, auth, params) => {
    const idParsed = groupParamSchema.safeParse(params);
    if (!idParsed.success) return apiNotFound('Operação não encontrada.');
    const parsed = desfazerMovimentacaoQuerySchema.safeParse(searchParamsToObject(request.nextUrl.searchParams));
    if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

    const result = await reverseAllocationGroup(auth.ctx, {
      groupId: idParsed.data.group_id,
      allowNegative: parsed.data.allow_negative === 'true',
      today: todayIso(),
    });
    return apiSuccess({ reversed: result.changed, group: serializeAllocationGroup(result.group) });
  },
);
