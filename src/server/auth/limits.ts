import 'server-only';
import {
  createRateLimiter,
  InMemoryRateLimiter,
  type RateLimitConfig,
  type RateLimiter,
} from '@/server/security/ratelimit';
import { isTestMailboxEnabled } from './otp-mailer';

/**
 * Rate limits do login por OTP (§4.3 / §7.3), sobre `security/ratelimit.ts`.
 *
 * | Alvo                         | Chave           | Limite             |
 * |------------------------------|-----------------|--------------------|
 * | Envio de OTP                 | e-mail · IP     | 3/15min · 10/15min |
 * | Verificação (callback OTP)   | e-mail · IP     | 5/15min · 20/15min |
 *
 * - A chave de e-mail é SEMPRE o e-mail normalizado (lowercase/trim/NFKC)
 *   ANTES do HMAC (correção do Critic): variar maiúsculas não gera um
 *   contador novo. O HMAC em si é aplicado por `RateLimiter.limit()`.
 * - Fail-closed: sem Redis (ou Redis fora do ar) o OTP é negado.
 *   Exceção: fora de deploy Vercel, em `next dev` ou com a mailbox de teste
 *   ativa, usa contadores em memória (mesmas regras) para dev/E2E sem Redis.
 */

const LIMITS = {
  otpSendEmail: { name: 'otp-send-email', limit: 3, window: '15 m' },
  otpSendIp: { name: 'otp-send-ip', limit: 10, window: '15 m' },
  otpVerifyEmail: { name: 'otp-verify-email', limit: 5, window: '15 m' },
  otpVerifyIp: { name: 'otp-verify-ip', limit: 20, window: '15 m' },
} as const satisfies Record<string, RateLimitConfig>;

type LimiterName = keyof typeof LIMITS;

function redisConfigured(): boolean {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  return Boolean(url && token);
}

function allowInMemoryFallback(): boolean {
  if (process.env.VERCEL || process.env.VERCEL_ENV) return false;
  return process.env.NODE_ENV === 'development' || isTestMailboxEnabled();
}

const LIMITERS_KEY = Symbol.for('app-finance.auth-rate-limiters');
type GlobalWithLimiters = typeof globalThis & { [LIMITERS_KEY]?: Record<LimiterName, RateLimiter> };

function buildLimiters(): Record<LimiterName, RateLimiter> {
  const useMemory = !redisConfigured() && allowInMemoryFallback();
  const make = (cfg: RateLimitConfig): RateLimiter =>
    useMemory ? new InMemoryRateLimiter(cfg) : createRateLimiter({ ...cfg, mode: 'fail-closed' });
  return {
    otpSendEmail: make(LIMITS.otpSendEmail),
    otpSendIp: make(LIMITS.otpSendIp),
    otpVerifyEmail: make(LIMITS.otpVerifyEmail),
    otpVerifyIp: make(LIMITS.otpVerifyIp),
  };
}

let override: Record<LimiterName, RateLimiter> | undefined;

function limiters(): Record<LimiterName, RateLimiter> {
  if (override) return override;
  // Em globalThis: route handlers e Server Actions compartilham os contadores
  // em memória (fallback de dev) mesmo se o bundler duplicar o módulo.
  const g = globalThis as GlobalWithLimiters;
  g[LIMITERS_KEY] ??= buildLimiters();
  return g[LIMITERS_KEY];
}

/** Somente testes: injeta limiters (ex.: `InMemoryRateLimiter`). `undefined` restaura. */
export function setAuthRateLimitersForTests(value: Record<LimiterName, RateLimiter> | undefined): void {
  override = value;
}

export interface LimitDecision {
  ok: boolean;
  /** Segundos até liberar (para `Retry-After`), quando bloqueado. */
  retryAfterSeconds: number;
}

async function check(
  emailLimiter: LimiterName,
  ipLimiter: LimiterName,
  normalizedEmail: string,
  ip: string,
): Promise<LimitDecision> {
  const l = limiters();
  const [byEmail, byIp] = await Promise.all([
    l[emailLimiter].limit(`email:${normalizedEmail}`),
    l[ipLimiter].limit(`ip:${ip}`),
  ]);
  if (byEmail.success && byIp.success) return { ok: true, retryAfterSeconds: 0 };
  const resets = [byEmail, byIp].filter((r) => !r.success).map((r) => r.reset);
  const reset = Math.max(...resets);
  const retryAfterSeconds = reset > Date.now() ? Math.ceil((reset - Date.now()) / 1000) : 15 * 60;
  return { ok: false, retryAfterSeconds };
}

/** Envio (e reenvio) de código. `normalizedEmail` DEVE vir de `normalizeEmail`. */
export function limitOtpSend(normalizedEmail: string, ip: string): Promise<LimitDecision> {
  return check('otpSendEmail', 'otpSendIp', normalizedEmail, ip);
}

/** Verificação de código (callback `email-otp`). `normalizedEmail` DEVE vir de `normalizeEmail`. */
export function limitOtpVerify(normalizedEmail: string, ip: string): Promise<LimitDecision> {
  return check('otpVerifyEmail', 'otpVerifyIp', normalizedEmail, ip);
}

/** IP do cliente (Vercel define `x-forwarded-for`; primeiro valor = cliente). */
export function clientIpFromHeaders(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  return first || headers.get('x-real-ip')?.trim() || 'unknown';
}
