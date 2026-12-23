import 'server-only';
import { NextResponse } from 'next/server';
import { CardInvoiceError } from '@/server/dal/cardInvoiceCore';
import { PluggyError } from '@/server/dal/pluggyCore';
import { ZeroBasedError } from '@/server/dal/zeroBasedCore';

/**
 * Helpers de resposta padronizada da API v1 (ver
 * .omc/plans/autopilot-impl.md §3.3 / §7.4). Toda rota `src/app/api/v1/**`
 * deve responder através destes helpers — erro sempre no formato
 * `{ "error": { "code", "message" } }`, nunca stack traces ou detalhes
 * internos.
 */

export type ApiErrorBody = {
  error: {
    code: string;
    message: string;
  };
};

export function apiError(status: number, code: string, message: string): NextResponse<ApiErrorBody> {
  return NextResponse.json({ error: { code, message } }, { status });
}

export function apiSuccess<T>(data: T, status = 200): NextResponse<T> {
  return NextResponse.json(data, { status });
}

/** 401 genérico (ver §7.4): nunca distingue chave inexistente/revogada/expirada. */
export function apiUnauthorized(): NextResponse<ApiErrorBody> {
  return apiError(401, 'unauthorized', 'Credenciais inválidas.');
}

export function apiTooManyRequests(retryAfterSeconds?: number): NextResponse<ApiErrorBody> {
  const response = apiError(429, 'rate_limited', 'Muitas requisições. Tente novamente mais tarde.');
  if (typeof retryAfterSeconds === 'number') {
    response.headers.set('Retry-After', String(retryAfterSeconds));
  }
  return response;
}

export function apiNotFound(message = 'Recurso não encontrado.'): NextResponse<ApiErrorBody> {
  return apiError(404, 'not_found', message);
}

/**
 * Converte um erro de regra de fatura de cartão (`CardInvoiceError`, com
 * status/code estáveis e mensagem pronta para o assistente) na resposta
 * padrão. `null` para qualquer outro erro (quem chama relança).
 */
export function cardInvoiceErrorResponse(error: unknown): NextResponse<ApiErrorBody> | null {
  if (error instanceof CardInvoiceError) return apiError(error.status, error.code, error.message);
  return null;
}

/**
 * Converte um erro de regra do Open Finance (`PluggyError`, ex. 409
 * `account_synced`) na resposta padrão. `null` para qualquer outro erro.
 */
export function pluggyErrorResponse(error: unknown): NextResponse<ApiErrorBody> | null {
  if (error instanceof PluggyError) return apiError(error.status, error.code, error.message);
  return null;
}

/**
 * Converte um erro de regra do orçamento base zero (`ZeroBasedError`) na
 * resposta padrão, com os campos extras do erro (ex. `available_cents`,
 * `pending_cards`) ao lado de `error`. `null` para qualquer outro erro.
 */
export function zeroBasedErrorResponse(error: unknown): NextResponse<ApiErrorBody> | null {
  if (!(error instanceof ZeroBasedError)) return null;
  return NextResponse.json(
    { ...error.details, error: { code: error.code, message: error.message } },
    { status: error.status },
  );
}
