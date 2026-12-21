import type { NextRequest } from 'next/server';
import { handlers, OTP_PROVIDER_ID } from '@/server/auth';
import { tryNormalizeEmail } from '@/server/auth/allowlist';
import { clientIpFromHeaders, limitOtpVerify } from '@/server/auth/limits';

/**
 * Route handler do Auth.js (§3.1 / §4.3), envolvido por:
 *
 * - Rate limit na verificação do OTP (`/callback/email-otp`): 5/15min por
 *   e-mail NORMALIZADO e 20/15min por IP. É o único ponto onde o Auth.js
 *   verifica códigos, então vale tanto para o fluxo da tela
 *   (/login/verificar → callback) quanto para ataques diretos ao callback.
 * - Bloqueio do envio direto (`/signin/email-otp`): o código só pode ser
 *   pedido pela Server Action `requestOtp`, que aplica o rate limit de envio
 *   e a resposta anti-enumeração. (A action chama o Auth.js internamente,
 *   sem passar por este handler.)
 *
 * Nada aqui loga URL, e-mail ou código (§7.5).
 */

const CALLBACK_PATH = `/api/auth/callback/${OTP_PROVIDER_ID}`;
const SIGNIN_PATH = `/api/auth/signin/${OTP_PROVIDER_ID}`;

function stripTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
}

function notFound(): Response {
  return new Response('Not found', { status: 404 });
}

function tooManyAttempts(retryAfterSeconds: number): Response {
  const body =
    '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Muitas tentativas</title></head><body style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem">' +
    '<h1 style="font-size:1.25rem">Muitas tentativas</h1>' +
    '<p>Por segurança, aguarde alguns minutos antes de tentar novamente.</p>' +
    '<p><a href="/login">Voltar ao login</a></p></body></html>';
  return new Response(body, {
    status: 429,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Retry-After': String(retryAfterSeconds),
      'Cache-Control': 'no-store',
    },
  });
}

export async function GET(request: NextRequest): Promise<Response> {
  const path = stripTrailingSlash(request.nextUrl.pathname);

  if (path === SIGNIN_PATH) return notFound();

  if (path === CALLBACK_PATH) {
    const params = request.nextUrl.searchParams;
    const email = tryNormalizeEmail(params.get('email'));
    const token = params.get('token');
    // Sem e-mail o limite por e-mail não se aplicaria — exige-o sempre.
    if (!email || !token || !/^\d{6}$/.test(token)) {
      return Response.redirect(new URL('/login/erro?error=Verification', request.url), 303);
    }
    const decision = await limitOtpVerify(email, clientIpFromHeaders(request.headers));
    if (!decision.ok) return tooManyAttempts(decision.retryAfterSeconds);
  }

  return handlers.GET(request);
}

export async function POST(request: NextRequest): Promise<Response> {
  const path = stripTrailingSlash(request.nextUrl.pathname);
  if (path === SIGNIN_PATH) return notFound();
  // O fluxo real (`requestOtpAction`/`login/verificar`) só navega via GET
  // para este callback (ver `actions/auth.ts`); POST é rejeitado para que
  // nenhum caminho verifique o código sem passar pelo rate limit do GET
  // acima — @auth/core lê `query.token`/`query.email` de `url.searchParams`
  // em qualquer método, então um POST com os mesmos parâmetros bypassaria
  // `limitOtpVerify` por inteiro se fosse repassado a `handlers.POST`.
  if (path === CALLBACK_PATH) {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET' } });
  }
  return handlers.POST(request);
}
