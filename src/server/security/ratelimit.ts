import 'server-only';
import crypto from 'node:crypto';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { logger } from './logger';

/**
 * Rate limiting (ver .omc/plans/autopilot-impl.md §7.3), sobre
 * `@upstash/ratelimit` + `@upstash/redis` (sliding window).
 *
 * - Chaves de rate limit nunca contêm e-mail/IP em texto puro: todo
 *   identificador passa por `hmacIdentifier` antes de virar chave no Redis.
 * - Redis indisponível: comportamento configurável por limiter —
 *   `fail-closed` (nega, usado em OTP/Bearer inválido) ou `fail-open`
 *   (permite, registrando o evento; usado para usuários já autenticados).
 * - Aceita variáveis `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` ou
 *   `KV_REST_API_URL`/`KV_REST_API_TOKEN` (nomes legados da integração Vercel
 *   KV/Upstash) — nunca valores hardcoded.
 */

export type RateLimitMode = 'fail-open' | 'fail-closed';

export type RateLimitResult = {
  success: boolean;
  limit: number;
  remaining: number;
  /** epoch ms em que a janela/reset ocorre */
  reset: number;
};

export interface RateLimiter {
  limit(identifier: string): Promise<RateLimitResult>;
}

export type RateLimitWindow = `${number} ${'ms' | 's' | 'm' | 'h' | 'd'}`;

export type RateLimitConfig = {
  /** Nome curto do limiter; vira prefixo da chave no Redis (ex.: "otp-send"). */
  name: string;
  /** Máximo de requisições na janela. */
  limit: number;
  /** Duração da janela deslizante (ex.: "15 m", "1 h"). */
  window: RateLimitWindow;
  /** Comportamento quando o Redis está indisponível. Padrão: "fail-closed". */
  mode?: RateLimitMode;
};

/**
 * HMAC de um identificador (e-mail, IP, etc.) usando `API_KEY_PEPPER` como
 * segredo. Garante que nenhuma chave de rate limit no Redis carregue a
 * string crua do identificador.
 */
export function hmacIdentifier(raw: string): string {
  const pepper = process.env.API_KEY_PEPPER;
  if (!pepper) {
    throw new Error('Variável de ambiente ausente: API_KEY_PEPPER (necessária para HMAC de rate limit).');
  }
  return crypto.createHmac('sha256', pepper).update(raw).digest('hex');
}

function resolveRedisEnv(): { url: string; token: string } | undefined {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  if (!url || !token) return undefined;
  return { url, token };
}

let sharedRedis: Redis | undefined;

function getSharedRedis(): Redis | undefined {
  const env = resolveRedisEnv();
  if (!env) return undefined;
  sharedRedis ??= new Redis({ url: env.url, token: env.token });
  return sharedRedis;
}

const FAIL_OPEN_RESULT: RateLimitResult = {
  success: true,
  limit: Number.POSITIVE_INFINITY,
  remaining: Number.POSITIVE_INFINITY,
  reset: 0,
};

const FAIL_CLOSED_RESULT: RateLimitResult = {
  success: false,
  limit: 0,
  remaining: 0,
  reset: 0,
};

class UpstashRateLimiter implements RateLimiter {
  private readonly ratelimit: Ratelimit;
  private readonly mode: RateLimitMode;
  private readonly name: string;

  constructor(redis: Redis, config: RateLimitConfig) {
    this.mode = config.mode ?? 'fail-closed';
    this.name = config.name;
    this.ratelimit = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(config.limit, config.window),
      prefix: `ratelimit:${config.name}`,
    });
  }

  async limit(identifier: string): Promise<RateLimitResult> {
    const key = hmacIdentifier(identifier);
    try {
      const result = await this.ratelimit.limit(key);
      return {
        success: result.success,
        limit: result.limit,
        remaining: result.remaining,
        reset: result.reset,
      };
    } catch {
      logger.error({ event: 'ratelimit_redis_error', route: this.name });
      return this.mode === 'fail-open' ? { ...FAIL_OPEN_RESULT } : { ...FAIL_CLOSED_RESULT };
    }
  }
}

/**
 * Rate limiter que sempre aplica o comportamento de indisponibilidade
 * (fail-open/fail-closed) — usado quando não há Redis configurado.
 */
class UnavailableRateLimiter implements RateLimiter {
  constructor(
    private readonly mode: RateLimitMode,
    private readonly name: string,
  ) {}

  async limit(identifier: string): Promise<RateLimitResult> {
    void identifier;
    logger.warn({ event: 'ratelimit_redis_unconfigured', route: this.name });
    return this.mode === 'fail-open' ? { ...FAIL_OPEN_RESULT } : { ...FAIL_CLOSED_RESULT };
  }
}

/**
 * Cria um rate limiter de produção (Upstash Redis). Se nenhuma variável
 * `UPSTASH_*`/`KV_*` estiver configurada, degrada para o comportamento de
 * indisponibilidade (`mode`) em vez de lançar — quem chama decide se isso é
 * aceitável (ex.: dev local sem Redis).
 */
export function createRateLimiter(config: RateLimitConfig): RateLimiter {
  const redis = getSharedRedis();
  if (!redis) {
    return new UnavailableRateLimiter(config.mode ?? 'fail-closed', config.name);
  }
  return new UpstashRateLimiter(redis, config);
}

function parseWindowMs(window: RateLimitWindow): number {
  const match = /^(\d+)\s*(ms|s|m|h|d)$/.exec(window.trim());
  if (!match) throw new Error(`Janela de rate limit inválida: ${window}`);
  const [, amountRaw, unit] = match;
  const amount = Number(amountRaw);
  const unitMs = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const satisfies Record<
    string,
    number
  >;
  return amount * unitMs[unit as keyof typeof unitMs];
}

/**
 * Rate limiter em memória com a mesma interface (`RateLimiter`), para testes
 * — não depende de Redis real. Implementa sliding window por contagem de
 * timestamps dentro da janela.
 */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly windowMs: number;

  constructor(private readonly config: Pick<RateLimitConfig, 'limit' | 'window'>) {
    this.windowMs = parseWindowMs(config.window);
  }

  async limit(identifier: string): Promise<RateLimitResult> {
    const key = hmacIdentifier(identifier);
    const now = Date.now();
    const windowStart = now - this.windowMs;
    const existing = (this.hits.get(key) ?? []).filter((ts) => ts > windowStart);

    const success = existing.length < this.config.limit;
    if (success) {
      existing.push(now);
    }
    this.hits.set(key, existing);

    return {
      success,
      limit: this.config.limit,
      remaining: Math.max(0, this.config.limit - existing.length),
      reset: now + this.windowMs,
    };
  }

  /** Apaga todo o estado acumulado — útil entre testes. */
  reset(): void {
    this.hits.clear();
  }
}
