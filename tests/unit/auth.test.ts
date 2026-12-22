import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isBootstrapOwnerEmail, isSignInAllowed, normalizeEmail, tryNormalizeEmail } from '@/server/auth/allowlist';
import {
  buildOtpMessage,
  clearTestMailbox,
  generateOtp,
  isTestMailboxEnabled,
  readTestMailbox,
  sendOtpEmail,
} from '@/server/auth/otp-mailer';
import { clientIpFromHeaders, limitOtpSend, limitOtpVerify, setAuthRateLimitersForTests } from '@/server/auth/limits';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';

describe('normalizeEmail', () => {
  it('lowercase + trim + NFKC', () => {
    expect(normalizeEmail('  Fulano@Exemplo.COM ')).toBe('fulano@exemplo.com');
    expect(normalizeEmail('a\uFF20b.com')).toBe('a@b.com');
  });

  it('rejeita formatos inválidos', () => {
    for (const bad of ['', 'sem-arroba', 'a@b@c.com', '"x"@y.com', 'a@semponto', '@b.com', 'a b@c.com']) {
      expect(tryNormalizeEmail(bad)).toBeNull();
    }
    expect(tryNormalizeEmail(undefined)).toBeNull();
    expect(tryNormalizeEmail('x'.repeat(250) + '@b.com')).toBeNull();
  });
});

describe('isBootstrapOwnerEmail', () => {
  it('compara normalizado (case/espaço)', () => {
    expect(isBootstrapOwnerEmail(' Dono@B.com ', 'dono@b.com')).toBe(true);
    expect(isBootstrapOwnerEmail('dono@b.com', ' Dono@B.com ')).toBe(true);
  });

  it('e-mail diferente retorna false', () => {
    expect(isBootstrapOwnerEmail('outro@b.com', 'dono@b.com')).toBe(false);
  });

  it('null/undefined/inválido retorna false', () => {
    expect(isBootstrapOwnerEmail(null, 'dono@b.com')).toBe(false);
    expect(isBootstrapOwnerEmail(undefined, 'dono@b.com')).toBe(false);
    expect(isBootstrapOwnerEmail('dono@b.com', undefined)).toBe(false);
    expect(isBootstrapOwnerEmail('invalido', 'dono@b.com')).toBe(false);
  });
});

describe('isSignInAllowed (allowlist)', () => {
  const none = { memberOfWallet: false, hasPendingInvitation: false, anyWalletExists: false };

  it('membro de carteira ou convite pendente entra', () => {
    expect(isSignInAllowed('a@b.com', { ...none, memberOfWallet: true, anyWalletExists: true }, undefined)).toBe(true);
    expect(isSignInAllowed('a@b.com', { ...none, hasPendingInvitation: true, anyWalletExists: true }, undefined)).toBe(true);
  });

  it('bootstrap só entra se nenhuma carteira existe (comparação normalizada)', () => {
    expect(isSignInAllowed('dono@b.com', none, ' Dono@B.com ')).toBe(true);
    expect(isSignInAllowed('dono@b.com', { ...none, anyWalletExists: true }, 'dono@b.com')).toBe(false);
  });

  it('não convidado é negado (sem cadastro público)', () => {
    expect(isSignInAllowed('x@b.com', none, 'dono@b.com')).toBe(false);
    expect(isSignInAllowed('x@b.com', none, undefined)).toBe(false);
  });
});

describe('OTP', () => {
  it('generateOtp gera sempre 6 dígitos', () => {
    for (let i = 0; i < 500; i++) expect(generateOtp()).toMatch(/^\d{6}$/);
  });

  it('mensagem contém só o código, nunca URL', () => {
    const msg = buildOtpMessage('012345');
    expect(msg.text).toContain('012345');
    expect(msg.text + msg.html + msg.subject).not.toMatch(/https?:|callback|token=/);
    expect(msg.subject).not.toContain('012345');
  });
});

describe('mailbox de teste (guard)', () => {
  it('é impossível ativar em produção na Vercel ou em qualquer deploy Vercel', () => {
    expect(isTestMailboxEnabled({ AUTH_TEST_MAILBOX: '1', VERCEL_ENV: 'production' })).toBe(false);
    expect(isTestMailboxEnabled({ AUTH_TEST_MAILBOX: '1', VERCEL_ENV: 'preview' })).toBe(false);
    expect(isTestMailboxEnabled({ AUTH_TEST_MAILBOX: '1', VERCEL: '1' })).toBe(false);
    expect(isTestMailboxEnabled({})).toBe(false);
    expect(isTestMailboxEnabled({ AUTH_TEST_MAILBOX: '1' })).toBe(true);
  });

  describe('com a mailbox ativa', () => {
    beforeEach(() => {
      process.env.AUTH_TEST_MAILBOX = '1';
      clearTestMailbox();
    });
    afterEach(() => {
      delete process.env.AUTH_TEST_MAILBOX;
    });

    it('sendOtpEmail grava na mailbox em memória (sem SMTP)', async () => {
      await sendOtpEmail({ identifier: 'a@b.com', token: '111111' });
      await sendOtpEmail({ identifier: 'a@b.com', token: '222222' });
      expect(readTestMailbox('a@b.com')?.code).toBe('222222');
      expect(readTestMailbox('outro@b.com')).toBeNull();
    });

    it('não lê nada se a flag for desligada', async () => {
      await sendOtpEmail({ identifier: 'a@b.com', token: '333333' });
      process.env.VERCEL_ENV = 'production';
      try {
        expect(readTestMailbox('a@b.com')).toBeNull();
      } finally {
        delete process.env.VERCEL_ENV;
      }
    });
  });
});

describe('rate limit do OTP', () => {
  beforeEach(() => {
    process.env.API_KEY_PEPPER = 'test-pepper';
    setAuthRateLimitersForTests({
      otpSendEmail: new InMemoryRateLimiter({ limit: 3, window: '15 m' }),
      otpSendIp: new InMemoryRateLimiter({ limit: 10, window: '15 m' }),
      otpVerifyEmail: new InMemoryRateLimiter({ limit: 5, window: '15 m' }),
      otpVerifyIp: new InMemoryRateLimiter({ limit: 20, window: '15 m' }),
    });
  });
  afterEach(() => setAuthRateLimitersForTests(undefined));

  it('verificação: 5 por e-mail; variar maiúsculas não cria contador novo', async () => {
    const variants = ['a@b.com', 'A@B.com', ' a@B.COM', 'A@b.com', 'a@b.COM'];
    for (const v of variants) {
      expect((await limitOtpVerify(normalizeEmail(v), `10.0.0.${v.length}`)).ok).toBe(true);
    }
    const blocked = await limitOtpVerify(normalizeEmail('A@B.COM'), '10.0.0.99');
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('envio: 3 por e-mail e 10 por IP', async () => {
    for (let i = 0; i < 3; i++) expect((await limitOtpSend('x@b.com', '1.1.1.1')).ok).toBe(true);
    expect((await limitOtpSend('x@b.com', '1.1.1.1')).ok).toBe(false);

    for (let i = 0; i < 9; i++) await limitOtpSend(`u${i}@b.com`, '2.2.2.2');
    expect((await limitOtpSend('u9@b.com', '2.2.2.2')).ok).toBe(true);
    expect((await limitOtpSend('u10@b.com', '2.2.2.2')).ok).toBe(false);
  });

  it('clientIpFromHeaders usa o primeiro x-forwarded-for', () => {
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': '9.9.9.9, 10.0.0.1' }))).toBe('9.9.9.9');
    expect(clientIpFromHeaders(new Headers({ 'x-real-ip': '8.8.8.8' }))).toBe('8.8.8.8');
    expect(clientIpFromHeaders(new Headers())).toBe('unknown');
  });
});
