import { apiRoute } from '@/server/api/bearer';
import { apiSuccess } from '@/server/api/respond';

/**
 * GET /api/v1/health — ping autenticado (qualquer escopo). Serve como
 * warm-up do banco e como teste da chave pelo assistente.
 */
export const GET = apiRoute('v1.health', null, async (_request, auth) =>
  apiSuccess({ status: 'ok', scopes: auth.scopes }),
);
