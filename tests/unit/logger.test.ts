import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger, sanitizeLogFields } from '@/server/security/logger';

describe('sanitizeLogFields — allowlist estrita', () => {
  it('mantém apenas campos da allowlist e descarta o resto', () => {
    const input = {
      event: 'transaction_created',
      requestId: 'req-1',
      walletId: 'wallet-1',
      userId: 'user-1',
      apiKeyId: 'key-1',
      route: '/api/v1/lancamentos',
      status: 201,
      durationMs: 42,
      count: 1,
      // campos sensíveis que nunca devem sobreviver:
      amount: 8000,
      email: 'pessoa@example.com',
      token: 'super-secret-token',
      authorization: 'Bearer abc123',
      description: 'Mercado - compra de arroz',
    };

    const safe = sanitizeLogFields(input);

    expect(safe).toEqual({
      event: 'transaction_created',
      requestId: 'req-1',
      walletId: 'wallet-1',
      userId: 'user-1',
      apiKeyId: 'key-1',
      route: '/api/v1/lancamentos',
      status: 201,
      durationMs: 42,
      count: 1,
    });
    expect(safe).not.toHaveProperty('amount');
    expect(safe).not.toHaveProperty('email');
    expect(safe).not.toHaveProperty('token');
    expect(safe).not.toHaveProperty('authorization');
    expect(safe).not.toHaveProperty('description');
  });

  it('ignora campos desconhecidos mesmo quando é o único conteúdo', () => {
    const safe = sanitizeLogFields({ secret: 'nope', another: 'also-nope' });
    expect(safe).toEqual({});
  });
});

describe('logger — saída nunca contém campos fora da allowlist', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it('não emite valores sensíveis passados junto com campos válidos', () => {
    logger.info({
      event: 'login_attempt',
      route: '/api/auth/callback',
      status: 200,
      email: 'pessoa@example.com',
      token: 'segredo-nao-pode-vazar',
      authorization: 'Bearer abc123',
      description: 'descricao qualquer',
      amount: 12345,
    });

    expect(logSpy).toHaveBeenCalledTimes(1);
    const output = logSpy.mock.calls[0]?.[0] as string;

    expect(output).not.toContain('pessoa@example.com');
    expect(output).not.toContain('segredo-nao-pode-vazar');
    expect(output).not.toContain('Bearer abc123');
    expect(output).not.toContain('descricao qualquer');
    expect(output).not.toContain('12345');

    const parsed = JSON.parse(output);
    expect(parsed.event).toBe('login_attempt');
    expect(parsed.route).toBe('/api/auth/callback');
    expect(parsed.status).toBe(200);
    expect(parsed).not.toHaveProperty('email');
    expect(parsed).not.toHaveProperty('token');
    expect(parsed).not.toHaveProperty('authorization');
    expect(parsed).not.toHaveProperty('description');
    expect(parsed).not.toHaveProperty('amount');
  });

  it('usa console.error para level "error" e console.warn para "warn"', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    logger.error({ event: 'db_error' });
    logger.warn({ event: 'slow_query' });

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });
});
