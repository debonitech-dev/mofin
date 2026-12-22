import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, patchNotificacoesSchema, zodErrorMessage } from '@/server/api/schemas';
import { isWalletMember } from '@/server/dal/apiV1';
import { getPushEnabled, setPushEnabled, setPushEnabledForUser } from '@/server/dal/pushSubscriptions';

/**
 * PATCH /api/v1/notificacoes (escopo `notifications:write`) — liga/desliga
 * o interruptor "Receber notificações" (`users.push_enabled`) de um membro
 * da carteira. Sem `author_user_id`, afeta o dono da chave; com
 * `author_user_id`, afeta esse membro (mesmo padrão de `/lancamentos`),
 * para o assistente (Muse) atender "desativa minhas notificações" a
 * pedido de quem mandou a mensagem, não de quem criou a chave.
 */
export const PATCH = apiRoute('v1.notificacoes.patch', 'notifications:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchNotificacoesSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const { ctx } = auth;
  const { push_enabled, author_user_id } = parsed.data;

  if (author_user_id) {
    if (!(await isWalletMember(ctx, author_user_id))) {
      return apiError(422, 'author_not_found', 'author_user_id não pertence à carteira.');
    }
    await setPushEnabledForUser(ctx, author_user_id, push_enabled);
    return apiSuccess({ user_id: author_user_id, push_enabled });
  }

  await setPushEnabled(ctx, push_enabled);
  return apiSuccess({ user_id: ctx.userId, push_enabled });
});

/** GET /api/v1/notificacoes?user_id=... — consulta o estado atual do interruptor. */
export const GET = apiRoute('v1.notificacoes.get', 'notifications:write', async (request, auth) => {
  const userId = request.nextUrl.searchParams.get('user_id');
  const { ctx } = auth;

  if (userId) {
    if (!(await isWalletMember(ctx, userId))) {
      return apiError(422, 'author_not_found', 'user_id não pertence à carteira.');
    }
    const pushEnabled = await getPushEnabled({ ...ctx, userId });
    return apiSuccess({ user_id: userId, push_enabled: pushEnabled });
  }

  const pushEnabled = await getPushEnabled(ctx);
  return apiSuccess({ user_id: ctx.userId, push_enabled: pushEnabled });
});
