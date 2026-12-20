import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryRateLimiter, createRateLimiter, hmacIdentifier } from '@/server/security/ratelimit';

describe('hmacIdentifier', () => {
  beforeEach(() => {
    process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  });

  it('nunca retorna a string crua de entrada', () => {
    const hashed = hmacIdentifier('pessoa@example.com');
    expect(hashed).not.toContain('pessoa@example.com');
    expect(hashed).toMatch(/^[0-9a-f]{64}$/);
  });

  it('é determinístico para a mesma entrada e o mesmo pepper', () => {
    expect(hmacIdentifier('1.2.3.4')).toBe(hmacIdentifier('1.2.3.4'));
  });

  it('entradas diferentes produzem chaves diferentes', () => {
    expect(hmacIdentifier('a@example.com')).not.toBe(hmacIdentifier('b@example.com'));
  });

  it('lança erro claro se API_KEY_PEPPER não estiver configurado', () => {
    delete process.env.API_KEY_PEPPER;
    expect(() => hmacIdentifier('x')).toThrow(/API_KEY_PEPPER/);
  });
});

describe('InMemoryRateLimiter — mesma interface do limiter de produção', () => {
  beforeEach(() => {
    process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  });

  it('permite até o limite configurado e nega depois', async () => {
    const limiter = new InMemoryRateLimiter({ limit: 3, window: '1 m' });

    const results = await Promise.all([
      limiter.limit('user-1'),
      limiter.limit('user-1'),
      limiter.limit('user-1'),
    ]);
    expect(results.every((r) => r.success)).toBe(true);

    const fourth = await limiter.limit('user-1');
    expect(fourth.success).toBe(false);
    expect(fourth.remaining).toBe(0);
  });

  it('identificadores diferentes têm limites independentes', async () => {
    const limiter = new InMemoryRateLimiter({ limit: 1, window: '1 m' });

    const first = await limiter.limit('user-a');
    const second = await limiter.limit('user-b');

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
  });

  it('reset() limpa todo o estado acumulado', async () => {
    const limiter = new InMemoryRateLimiter({ limit: 1, window: '1 m' });

    await limiter.limit('user-1');
    const second = await limiter.limit('user-1');
    expect(second.success).toBe(false);

    limiter.reset();

    const afterReset = await limiter.limit('user-1');
    expect(afterReset.success).toBe(true);
  });
});

describe('createRateLimiter — sem Redis configurado (dev/CI)', () => {
  beforeEach(() => {
    process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  });

  afterEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  });

  it('nega (fail-closed) quando mode é "fail-closed"', async () => {
    const limiter = createRateLimiter({ name: 'otp-send', limit: 3, window: '15 m', mode: 'fail-closed' });
    const result = await limiter.limit('pessoa@example.com');
    expect(result.success).toBe(false);
  });

  it('permite (fail-open) quando mode é "fail-open"', async () => {
    const limiter = createRateLimiter({ name: 'server-action', limit: 120, window: '1 m', mode: 'fail-open' });
    const result = await limiter.limit('user-1');
    expect(result.success).toBe(true);
  });

  it('o padrão é fail-closed quando mode não é informado', async () => {
    const limiter = createRateLimiter({ name: 'bearer-invalido', limit: 10, window: '15 m' });
    const result = await limiter.limit('1.2.3.4');
    expect(result.success).toBe(false);
  });
});
