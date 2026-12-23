import { apiRoute } from '@/server/api/bearer';
import { apiSuccess } from '@/server/api/respond';
import { runPluggySync } from '@/server/dal/pluggySync';

/**
 * Orçamento: ~8s de I/O na Pluggy por conexão (até 5 conexões por usuário) +
 * inserts. O sync para de iniciar conexões novas aos 45s
 * (`PLUGGY_SYNC_DEADLINE_MS`); as que sobram ficam para a próxima chamada.
 */
export const maxDuration = 60;

/**
 * POST /api/v1/sync — escopo `sync:write` (Open Finance via Pluggy, spec
 * `.omc/specs/spec-openfinance-pluggy.md`).
 *
 * Importa o extrato novo das contas sincronizadas DA CARTEIRA DA CHAVE como
 * lançamentos sem categoria ("a revisar"). Seguro de repetir: conexão
 * sincronizada há menos de 50 min (ou com sync em andamento) é pulada, e
 * transação já importada (mesmo apagada) nunca é recriada. Erro de uma
 * conexão (ex. `login_required`) não impede as demais e volta em `errors`.
 * Sem corpo. Erros de domínio (ex. 409 `account_synced`) são convertidos
 * pelo `apiRoute`.
 *
 * Resposta 200: `{ synced, created, errors: [{ connection_id, code }] }`.
 */
export const POST = apiRoute('v1.sync', 'sync:write', async (_request, auth) => {
  const result = await runPluggySync(auth.ctx);
  return apiSuccess({
    synced: result.synced,
    created: result.created,
    errors: result.errors.map((e) => ({ connection_id: e.connectionId, code: e.code })),
  });
});
