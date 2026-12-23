import 'server-only';

/**
 * Cliente HTTP mínimo da API da Pluggy (Open Finance — spec
 * `.omc/specs/spec-openfinance-pluggy.md`), usando a credencial Passport do
 * PRÓPRIO usuário (`pluggy_credentials`, decifrada só no momento do uso).
 *
 * - Nada daqui é logado: respostas da Pluggy carregam dados bancários.
 * - Erros saem como `PluggyApiError` com um `kind` estável e mensagem
 *   genérica (sem corpo da resposta), seguros para gravar em `sync_error`.
 * - Testes injetam um cliente falso via `setPluggyClientFactoryForTests`.
 */

const PLUGGY_API_URL = 'https://api.pluggy.ai';
/** Máximo aceito pela Pluggy em `GET /transactions`. */
const TRANSACTIONS_PAGE_SIZE = 500;
/** Trava contra paginação infinita (500 × 20 = 10.000 transações por conta por chamada). */
const MAX_TRANSACTION_PAGES = 20;

export interface PluggyCredentials {
  clientId: string;
  clientSecret: string;
}

/**
 * Estado de um item (login do usuário numa instituição). `LOGIN_ERROR` e
 * `WAITING_USER_INPUT` exigem o usuário reconectar no widget.
 */
export interface PluggyItem {
  id: string;
  status: string;
  connectorName: string | null;
}

export interface PluggyAccount {
  id: string;
  /** `BANK` | `CREDIT` */
  type: string;
  /** `CHECKING_ACCOUNT` | `SAVINGS_ACCOUNT` | `CREDIT_CARD` */
  subtype: string;
  name: string;
  number: string | null;
  /** Saldo em reais (decimal), como a Pluggy devolve. */
  balance: number;
  currencyCode: string;
}

export interface PluggyTransaction {
  id: string;
  description: string;
  /** Em reais (decimal); o sinal da Pluggy não é usado — a direção vem de `type`. */
  amount: number;
  /** ISO 8601 (a parte `YYYY-MM-DD` é a data da transação). */
  date: string;
  /** `POSTED` | `PENDING` */
  status: string;
  /** `DEBIT` | `CREDIT` */
  type: string;
}

export interface PluggyClient {
  getItem(itemId: string): Promise<PluggyItem>;
  listAccounts(itemId: string): Promise<PluggyAccount[]>;
  /** Todas as páginas de transações da conta com data em `[from, to]` (YYYY-MM-DD). */
  listTransactions(accountId: string, from: string, to: string): Promise<PluggyTransaction[]>;
  /** Token curto para o widget Pluggy Connect (seguro de entregar ao navegador). */
  createConnectToken(itemId?: string): Promise<string>;
}

export type PluggyApiErrorKind = 'auth_failed' | 'not_found' | 'login_required' | 'unavailable';

export class PluggyApiError extends Error {
  constructor(readonly kind: PluggyApiErrorKind) {
    super(
      {
        auth_failed: 'Credencial Pluggy recusada.',
        not_found: 'Item ou conta não encontrado na Pluggy.',
        login_required: 'A conexão com o banco precisa ser refeita.',
        unavailable: 'Pluggy indisponível no momento.',
      }[kind],
    );
    this.name = 'PluggyApiError';
  }
}

/** Transação da Pluggy já no formato de lançamento do app. */
export interface PluggyEntry {
  externalId: string;
  type: 'income' | 'expense';
  amountCents: number;
  /** YYYY-MM-DD */
  occurredOn: string;
  description: string;
  posted: boolean;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DESCRIPTION_LENGTH = 200;

/**
 * Converte uma transação da Pluggy. Direção por `type` (`CREDIT` ⇒ receita,
 * `DEBIT` ⇒ despesa; sem `type`, pelo sinal do valor). Valor sempre positivo
 * em centavos. Data = parte `YYYY-MM-DD` do ISO devolvido (a Pluggy informa a
 * data da transação à meia-noite; converter fuso deslocaria o dia).
 * `null` para valor zero/inválido ou data inválida (não importável).
 */
export function toPluggyEntry(t: PluggyTransaction): PluggyEntry | null {
  const amountCents = Math.round(Math.abs(t.amount) * 100);
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return null;
  const occurredOn = t.date.slice(0, 10);
  if (!ISO_DATE_RE.test(occurredOn)) return null;
  const type =
    t.type === 'CREDIT' ? 'income' : t.type === 'DEBIT' ? 'expense' : t.amount < 0 ? 'expense' : 'income';
  const description = t.description.trim().slice(0, MAX_DESCRIPTION_LENGTH) || 'Lançamento bancário';
  return { externalId: t.id, type, amountCents, occurredOn, description, posted: t.status === 'POSTED' };
}

/** Saldo da Pluggy (reais, decimal) em centavos; `null` se ausente/inválido. */
export function balanceToCents(balance: number): number | null {
  const cents = Math.round(balance * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Item que exige o usuário refazer o login no widget. */
export function itemNeedsLogin(item: PluggyItem): boolean {
  return item.status === 'LOGIN_ERROR' || item.status === 'WAITING_USER_INPUT';
}

export interface PluggyClientOptions {
  /** Aborta TODAS as chamadas deste cliente (ex.: orçamento de ~8s por conexão). */
  signal?: AbortSignal;
}

type Factory = (credentials: PluggyCredentials, options: PluggyClientOptions) => PluggyClient;

let testFactory: Factory | null = null;

/** Somente testes: substitui o cliente HTTP. `null` desfaz. */
export function setPluggyClientFactoryForTests(factory: Factory | null): void {
  testFactory = factory;
}

export function createPluggyClient(
  credentials: PluggyCredentials,
  options: PluggyClientOptions = {},
): PluggyClient {
  if (testFactory) return testFactory(credentials, options);
  return new HttpPluggyClient(credentials, options.signal);
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
}

/**
 * `results` de uma listagem da Pluggy: array de objetos. Formato inesperado ⇒
 * `unavailable` (nunca `[]`): saldo e conciliação dependem da lista COMPLETA,
 * então degradar em silêncio gravaria saldo/extrato errados.
 */
function resultsOf(body: Record<string, unknown>): Record<string, unknown>[] {
  const results = body.results;
  if (!Array.isArray(results)) throw new PluggyApiError('unavailable');
  for (const item of results) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new PluggyApiError('unavailable');
  }
  return results as Record<string, unknown>[];
}

class HttpPluggyClient implements PluggyClient {
  private apiKey: string | null = null;

  constructor(
    private readonly credentials: PluggyCredentials,
    private readonly signal?: AbortSignal,
  ) {}

  private async send(path: string, init: { method?: string; body?: unknown; apiKey?: string | null }) {
    let response: Response;
    try {
      response = await fetch(`${PLUGGY_API_URL}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          ...(init.apiKey ? { 'X-API-KEY': init.apiKey } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: this.signal,
        cache: 'no-store',
      });
    } catch {
      // Timeout/abort/rede: nunca propaga a causa (pode conter URL/dados).
      throw new PluggyApiError('unavailable');
    }
    if (response.status === 401 || response.status === 403) throw new PluggyApiError('auth_failed');
    if (response.status === 404) throw new PluggyApiError('not_found');
    if (!response.ok) throw new PluggyApiError('unavailable');
    try {
      return (await response.json()) as Record<string, unknown>;
    } catch {
      throw new PluggyApiError('unavailable');
    }
  }

  private async authenticate(): Promise<string> {
    if (this.apiKey) return this.apiKey;
    const body = await this.send('/auth', {
      method: 'POST',
      body: { clientId: this.credentials.clientId, clientSecret: this.credentials.clientSecret },
    }).catch((error: unknown) => {
      // `/auth` com credencial errada pode responder 400/401/403.
      if (error instanceof PluggyApiError && error.kind !== 'unavailable') throw new PluggyApiError('auth_failed');
      throw error;
    });
    const apiKey = str(body.apiKey);
    if (!apiKey) throw new PluggyApiError('auth_failed');
    this.apiKey = apiKey;
    return apiKey;
  }

  private async get(path: string) {
    return this.send(path, { apiKey: await this.authenticate() });
  }

  async getItem(itemId: string): Promise<PluggyItem> {
    const body = await this.get(`/items/${encodeURIComponent(itemId)}`);
    const connector = body.connector as Record<string, unknown> | undefined;
    return {
      id: str(body.id) ?? itemId,
      status: str(body.status) ?? 'UNKNOWN',
      connectorName: str(connector?.name),
    };
  }

  async listAccounts(itemId: string): Promise<PluggyAccount[]> {
    const body = await this.get(`/accounts?itemId=${encodeURIComponent(itemId)}`);
    return resultsOf(body).map((a) => {
      // Conta sem `id` é resposta fora do contrato: falha em vez de sumir com ela.
      const id = str(a.id);
      if (!id) throw new PluggyApiError('unavailable');
      return {
        id,
        type: str(a.type) ?? '',
        subtype: str(a.subtype) ?? '',
        name: str(a.marketingName) ?? str(a.name) ?? 'Conta',
        number: str(a.number),
        balance: num(a.balance),
        currencyCode: str(a.currencyCode) ?? 'BRL',
      };
    });
  }

  async listTransactions(accountId: string, from: string, to: string): Promise<PluggyTransaction[]> {
    const all: PluggyTransaction[] = [];
    for (let page = 1; page <= MAX_TRANSACTION_PAGES; page++) {
      const query = new URLSearchParams({
        accountId,
        from,
        to,
        pageSize: String(TRANSACTIONS_PAGE_SIZE),
        page: String(page),
      });
      const body = await this.get(`/transactions?${query.toString()}`);
      const results = resultsOf(body);
      for (const t of results) {
        const id = str(t.id);
        const date = str(t.date);
        // Transação sem `id`/`date` é resposta fora do contrato: pular deixaria
        // o extrato (e o saldo calculado) incompleto sem ninguém saber.
        if (!id || !date) throw new PluggyApiError('unavailable');
        all.push({
          id,
          description: str(t.description) ?? str(t.descriptionRaw) ?? '',
          amount: num(t.amount),
          date,
          status: str(t.status) ?? 'POSTED',
          type: str(t.type) ?? '',
        });
      }
      if (typeof body.totalPages !== 'number' || !Number.isFinite(body.totalPages)) {
        // Sem `totalPages`: página cheia indica que provavelmente há mais —
        // falha em vez de importar um extrato parcial. Página incompleta é
        // a última.
        if (results.length >= TRANSACTIONS_PAGE_SIZE) throw new PluggyApiError('unavailable');
        return all;
      }
      if (page >= body.totalPages || results.length === 0) return all;
    }
    // Mais páginas que o teto: falha em vez de importar um extrato parcial.
    throw new PluggyApiError('unavailable');
  }

  async createConnectToken(itemId?: string): Promise<string> {
    const body = await this.send('/connect_token', {
      method: 'POST',
      apiKey: await this.authenticate(),
      body: itemId ? { itemId } : {},
    });
    const token = str(body.accessToken);
    if (!token) throw new PluggyApiError('unavailable');
    return token;
  }
}
