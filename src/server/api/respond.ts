import 'server-only';
import { NextResponse } from 'next/server';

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
