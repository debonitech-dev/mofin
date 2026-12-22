'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { OTP_EMAIL_COOKIE, OTP_PROVIDER_ID, auth, signIn, signOut } from '@/server/auth';
import { isSignInAllowed, tryNormalizeEmail } from '@/server/auth/allowlist';
import { clientIpFromHeaders, limitOtpSend } from '@/server/auth/limits';
import { getSignInEligibility } from '@/server/dal/members';
import { removePushSubscriptionOnSignOut } from '@/server/dal/pushSubscriptions';
import { getEnv } from '@/env';
import { logger } from '@/server/security/logger';

/**
 * Server Actions do login (§4.2 / §4.3).
 *
 * Anti-enumeração: e-mail autorizado e não autorizado recebem exatamente a
 * mesma resposta ("se o e-mail estiver autorizado, enviamos um código") e
 * um tempo mínimo de resposta parecido. O e-mail viaja entre /login e
 * /login/verificar só no cookie `otp_email` (httpOnly, SameSite=Strict,
 * 10 min, path /login) — nunca na URL dessas páginas.
 */

export type OtpFormState = { error?: string; notice?: string } | undefined;
export type VerifyOtpState = { error?: string; redirectTo?: string } | undefined;

const OTP_COOKIE_MAX_AGE = 600;
const OTP_COOKIE_PATH = '/login';
const MIN_SEND_DURATION_MS = 1500;
const AFTER_LOGIN_PATH = '/dashboard';

async function padDuration(startedAt: number): Promise<void> {
  const remaining = MIN_SEND_DURATION_MS - (Date.now() - startedAt);
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
}

/** Rate limit + envio (se autorizado). Retorna mensagem de erro exibível ou `null`. */
async function sendOtpIfAllowed(email: string): Promise<string | null> {
  const startedAt = Date.now();
  const ip = clientIpFromHeaders(await headers());

  const decision = await limitOtpSend(email, ip);
  if (!decision.ok) {
    logger.warn({ event: 'otp_send_rate_limited' });
    return 'Muitas solicitações de código. Aguarde alguns minutos e tente novamente.';
  }

  try {
    const facts = await getSignInEligibility(email);
    if (isSignInAllowed(email, facts, getEnv().BOOTSTRAP_OWNER_EMAIL)) {
      // Auth.js gera o código, grava o hash (apagando códigos anteriores do
      // mesmo e-mail — ver dal/authAdapter.ts) e chama sendOtpEmail.
      await signIn(OTP_PROVIDER_ID, { email, redirect: false, redirectTo: AFTER_LOGIN_PATH });
    } else {
      logger.info({ event: 'otp_request_not_allowed' });
    }
  } catch {
    // Mesma resposta para o usuário em qualquer caso (anti-enumeração).
    logger.error({ event: 'otp_request_failed' });
  }

  await padDuration(startedAt);
  return null;
}

async function setOtpEmailCookie(email: string): Promise<void> {
  (await cookies()).set(OTP_EMAIL_COOKIE, email, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: OTP_COOKIE_MAX_AGE,
    path: OTP_COOKIE_PATH,
  });
}

async function readOtpEmailCookie(): Promise<string | null> {
  return tryNormalizeEmail((await cookies()).get(OTP_EMAIL_COOKIE)?.value);
}

/** /login → e-mail. Sucesso redireciona para /login/verificar. */
export async function requestOtp(_prev: OtpFormState, formData: FormData): Promise<OtpFormState> {
  const email = tryNormalizeEmail(formData.get('email'));
  if (!email) return { error: 'Informe um e-mail válido.' };

  const error = await sendOtpIfAllowed(email);
  if (error) return { error };

  await setOtpEmailCookie(email);
  redirect('/login/verificar');
}

/** "Reenviar código" em /login/verificar (mesmo rate limit do envio). */
export async function resendOtp(): Promise<OtpFormState> {
  const email = await readOtpEmailCookie();
  if (!email) return { error: 'A verificação expirou. Volte e informe seu e-mail novamente.' };

  const error = await sendOtpIfAllowed(email);
  if (error) return { error };

  await setOtpEmailCookie(email);
  return { notice: 'Se o e-mail estiver autorizado, enviamos um novo código. Ele substitui o anterior.' };
}

/**
 * Valida o formato e devolve a URL do callback do Auth.js, que consome o
 * código (uso único), cria a sessão e redireciona. O cliente navega com
 * `window.location` (navegação real, para o cookie de sessão ser gravado).
 * O rate limit de verificação é aplicado no próprio callback
 * (`app/api/auth/[...nextauth]/route.ts`), cobrindo também acesso direto.
 *
 * Nota (§4.3.3): esta URL leva e-mail e código na query string — é o
 * redirect interno do provider de e-mail do Auth.js (mesma origem, HTTPS,
 * código de uso único com 10 min). O cookie `otp_email` continua sendo o
 * único transporte do e-mail entre as páginas /login e /login/verificar.
 */
export async function verifyOtp(_prev: VerifyOtpState, formData: FormData): Promise<VerifyOtpState> {
  const code = String(formData.get('code') ?? '').trim();
  if (!/^\d{6}$/.test(code)) return { error: 'O código tem 6 dígitos.' };

  const email = await readOtpEmailCookie();
  if (!email) return { error: 'A verificação expirou. Volte e informe seu e-mail novamente.' };

  const params = new URLSearchParams({ token: code, email, callbackUrl: AFTER_LOGIN_PATH });
  return { redirectTo: `/api/auth/callback/${OTP_PROVIDER_ID}?${params.toString()}` };
}

export async function signInWithGoogle(): Promise<void> {
  await signIn('google', { redirectTo: AFTER_LOGIN_PATH });
}

/**
 * Logout: o Auth.js (estratégia `database`) apaga a linha de `auth_sessions`.
 * Se o formulário trouxer `pushEndpoint` (ver `SignOutButton`, que também
 * cancela a inscrição no navegador), remove antes a inscrição push deste
 * aparelho do usuário que está saindo — para ele não continuar recebendo
 * notificações da carteira num aparelho deslogado. Falha aqui nunca impede
 * o logout.
 */
export async function signOutAction(formData?: FormData): Promise<void> {
  const endpoint = formData?.get('pushEndpoint');
  if (typeof endpoint === 'string' && endpoint.startsWith('https://') && endpoint.length <= 2048) {
    try {
      const userId = (await auth())?.user?.id;
      if (userId) await removePushSubscriptionOnSignOut(userId, endpoint);
    } catch {
      logger.error({ event: 'push_unsubscribe_on_signout_failed' });
    }
  }
  await signOut({ redirectTo: '/login' });
}
