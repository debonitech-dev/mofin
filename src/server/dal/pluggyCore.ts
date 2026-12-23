import 'server-only';

/**
 * Primitivas do Open Finance via Pluggy (spec
 * `.omc/specs/spec-openfinance-pluggy.md`) sem dependência de outros módulos
 * do DAL — usadas por `dal/transactions.ts` e `dal/accounts.ts` sem criar
 * ciclo de import.
 *
 * Trava de conta sincronizada: conta `provider='pluggy'` é espelho do banco.
 * Lançamentos/transferências nela só entram pelo sync, que passa
 * `{ internalPluggySync: true }` — o ÚNICO bypass, nunca derivado de
 * `source` nem de outro campo do payload.
 */

/**
 * Erro de regra de negócio do Open Finance, com status HTTP e `code`
 * estáveis (API v1 responde `{error:{code,message}}` via `apiRoute`; Server
 * Actions exibem a mensagem de `lib/domain-error-messages.ts` pelo `code`).
 */
export class PluggyError extends Error {
  constructor(
    readonly status: 404 | 409 | 422 | 502,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'PluggyError';
  }
}

export function accountSyncedError(): PluggyError {
  return new PluggyError(
    409,
    'account_synced',
    'Esta conta é sincronizada com o banco via Open Finance: lançamentos e transferências nela entram só pela sincronização. Em lançamentos importados, só a categoria, a descrição e as observações podem ser editadas.',
  );
}

/** Opção interna das funções de escrita do DAL. Só o sync do Pluggy passa `true`. */
export interface PluggySyncOptions {
  internalPluggySync?: boolean;
}
