import 'server-only';
import crypto from 'node:crypto';
import type { NextRequest, NextResponse } from 'next/server';
import type { Database, WalletContext } from '@/server/dal/context';
import { type ApiScope, getApiDatabase, touchApiKeyLastUsed, verifyApiKey } from '@/server/dal/apiKeys';
import { scheduleNotificationFlush } from '@/server/notifications/schedule';
import { logger } from '@/server/security/logger';
import { createRateLimiter, type RateLimiter } from '@/server/security/ratelimit';
import {
  apiError,
  apiTooManyRequests,
  apiUnauthorized,
  cardInvoiceErrorResponse,
  pluggyErrorResponse,
  zeroBasedErrorResponse,
  type ApiErrorBody,
} from './respond';

/**
 * Autenticação Bearer da API v1 (§3.3 / §7.3 / §7.4).
 *
 * - Lê SOMENTE `Authorization: Bearer <chave>` — cookies de sessão são
 *   ignorados e não há CORS (servidor-a-servidor).
 * - A chave é verificada pelo HMAC-SHA256 (pepper `API_KEY_PEPPER`) contra
 *   `api_keys.key_hash` no DAL; nunca comparada em texto plano.
 * - 401 genérico (não distingue inexistente/revogada/expirada).
 * - Rate limit: Bearer inválido por IP (10/15min, fail-closed → 429 +
 *   Retry-After); chave válida por `api_keys.id` (60/min e 2.000/dia,
 *   fail-open).
 * - Escopo insuficiente → 403.
 */

export interface ApiRuntime {
  db: Database;
  invalidBearerLimiter: RateLimiter;
  keyMinuteLimiter: RateLimiter;
  keyDayLimiter: RateLimiter;
}

let runtime: ApiRuntime | undefined;
let testRuntime: ApiRuntime | null = null;

function getRuntime(): ApiRuntime {
  if (testRuntime) return testRuntime;
  runtime ??= {
    db: getApiDatabase(),
    invalidBearerLimiter: createRateLimiter({ name: 'api-invalid-bearer', limit: 10, window: '15 m', mode: 'fail-closed' }),
    keyMinuteLimiter: createRateLimiter({ name: 'api-key-minute', limit: 60, window: '1 m', mode: 'fail-open' }),
    keyDayLimiter: createRateLimiter({ name: 'api-key-day', limit: 2000, window: '1 d', mode: 'fail-open' }),
  };
  return runtime;
}

/** Somente testes: injeta banco (PGlite) e limiters em memória. `null` desfaz. */
export function setApiRuntimeForTests(override: ApiRuntime | null): void {
  testRuntime = override;
}

export interface ApiAuth {
  /** Contexto de carteira derivado da chave (walletId/userId/apiKeyId). */
  ctx: WalletContext;
  scopes: ApiScope[];
  requestId: string;
}

type AuthResult = { ok: true; auth: ApiAuth } | { ok: false; response: NextResponse<ApiErrorBody> };

function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  return first || request.headers.get('x-real-ip')?.trim() || 'unknown';
}

function retryAfterSeconds(reset: number): number {
  return Math.max(1, Math.ceil((reset - Date.now()) / 1000));
}

/** Extrai a chave do header Authorization (esquema Bearer, case-insensitive). */
export function extractBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}

/**
 * Autentica a requisição e exige `scope` (se informado). Em falha retorna a
 * resposta pronta (401/403/429); em sucesso, o contexto da carteira.
 */
export async function authenticateApiRequest(
  request: Request,
  scope: ApiScope | null,
  requestId: string = crypto.randomUUID(),
): Promise<AuthResult> {
  const rt = getRuntime();
  const token = extractBearerToken(request.headers.get('authorization'));
  const key = token ? await verifyApiKey(rt.db, token) : null;

  if (!key) {
    const limited = await rt.invalidBearerLimiter.limit(`ip:${clientIp(request)}`);
    if (!limited.success) {
      return { ok: false, response: apiTooManyRequests(retryAfterSeconds(limited.reset || Date.now() + 900_000)) };
    }
    return { ok: false, response: apiUnauthorized() };
  }

  for (const limiter of [rt.keyMinuteLimiter, rt.keyDayLimiter]) {
    const limited = await limiter.limit(`key:${key.id}`);
    if (!limited.success) {
      return { ok: false, response: apiTooManyRequests(retryAfterSeconds(limited.reset)) };
    }
  }

  if (scope && !key.scopes.includes(scope)) {
    return { ok: false, response: apiError(403, 'forbidden', `Escopo insuficiente: requer ${scope}.`) };
  }

  await touchApiKeyLastUsed(rt.db, key);

  // Coletor de notificações push da requisição: o DAL só registra eventos
  // (já commitados) e o envio roda via `after()`, depois da resposta.
  const ctx: WalletContext = {
    db: rt.db,
    walletId: key.walletId,
    userId: key.userId,
    role: key.role,
    apiKeyId: key.id,
    events: [],
  };
  scheduleNotificationFlush(ctx);

  return {
    ok: true,
    auth: {
      ctx,
      scopes: key.scopes,
      requestId,
    },
  };
}

type RouteContext<P> = { params: Promise<P> };

/**
 * Envolve um Route Handler da API v1: autentica, exige escopo, converte
 * `CardInvoiceError`/`ZeroBasedError`/`PluggyError` na resposta padrão (status/code do erro), trata erros
 * inesperados (500 genérico + requestId) e registra a requisição no logger
 * (só campos da allowlist — nunca corpo, valores ou headers de auth).
 */
export function apiRoute<P = Record<string, never>>(
  routeName: string,
  scope: ApiScope | null,
  handler: (request: NextRequest, auth: ApiAuth, params: P) => Promise<Response>,
) {
  return async (request: NextRequest, context: RouteContext<P>): Promise<Response> => {
    const started = Date.now();
    const requestId = crypto.randomUUID();
    let response: Response;
    let walletId: string | undefined;
    let apiKeyId: string | undefined;

    try {
      const result = await authenticateApiRequest(request, scope, requestId);
      if (!result.ok) {
        response = result.response;
      } else {
        walletId = result.auth.ctx.walletId;
        apiKeyId = result.auth.ctx.apiKeyId;
        response = await handler(request, result.auth, await context.params);
      }
    } catch (error) {
      // Regra de fatura de cartão violada em qualquer rota (ex.: editar a
      // transferência de pagamento ⇒ 409 managed_by_invoice): resposta
      // padrão com o code/mensagem do erro, não 500.
      // Idem para regras do orçamento base zero (ex.: 409 category_has_balance
      // ao arquivar categoria, 409 account_type_changes_budget).
      // Idem para a trava de conta sincronizada (409 account_synced).
      const domainResponse =
        cardInvoiceErrorResponse(error) ?? zeroBasedErrorResponse(error) ?? pluggyErrorResponse(error);
      if (domainResponse) {
        response = domainResponse;
      } else {
        logger.error({ event: 'api_unhandled_error', requestId, route: routeName, walletId, apiKeyId });
        response = apiError(500, 'internal_error', 'Erro interno. Tente novamente.');
      }
    }

    response.headers.set('X-Request-Id', requestId);
    response.headers.set('Cache-Control', 'no-store');
    logger.info({
      event: 'api_request',
      requestId,
      route: routeName,
      status: response.status,
      durationMs: Date.now() - started,
      walletId,
      apiKeyId,
    });
    return response;
  };
}

/**
 * Lê e faz parse do corpo JSON respeitando o limite de tamanho. Retorna a
 * resposta de erro pronta em caso de corpo grande/ inválido.
 */
export async function readJsonBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; body: unknown } | { ok: false; response: NextResponse<ApiErrorBody> }> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > maxBytes) {
    return { ok: false, response: apiError(413, 'payload_too_large', `Corpo excede ${maxBytes} bytes.`) };
  }
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    return { ok: false, response: apiError(413, 'payload_too_large', `Corpo excede ${maxBytes} bytes.`) };
  }
  try {
    return { ok: true, body: text.length === 0 ? {} : (JSON.parse(text) as unknown) };
  } catch {
    return { ok: false, response: apiError(400, 'invalid_json', 'Corpo JSON inválido.') };
  }
}
