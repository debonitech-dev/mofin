import 'server-only';
import crypto from 'node:crypto';
import { createTransport, type Transporter } from 'nodemailer';
import { getEnv } from '@/env';
import { logger } from '@/server/security/logger';

/**
 * Envio do código OTP de 6 dígitos (§4.1 / §4.3) via Nodemailer + SMTP do
 * Gmail ("senha de app").
 *
 * - O e-mail contém APENAS o código — nunca a URL de callback do Auth.js.
 * - Nunca loga código nem e-mail (logger com allowlist, §7.5).
 * - Em dev/teste o transporte pode ser trocado por uma mailbox em memória
 *   (`AUTH_TEST_MAILBOX=1`) para E2E sem SMTP real. O guard
 *   `isTestMailboxEnabled` torna IMPOSSÍVEL ativá-la em qualquer deploy da
 *   Vercel (`VERCEL_ENV=production` ou qualquer `VERCEL` definido).
 */

export const OTP_MAX_AGE_SECONDS = 600;

/** Código de 6 dígitos com CSPRNG (`crypto.randomInt`), com zeros à esquerda. */
export function generateOtp(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export interface OtpMessage {
  subject: string;
  text: string;
  html: string;
}

export function buildOtpMessage(code: string): OtpMessage {
  const minutes = Math.round(OTP_MAX_AGE_SECONDS / 60);
  const text = `Seu código é ${code}. Expira em ${minutes} minutos. Se não foi você, ignore este e-mail.`;
  const html =
    `<p>Seu código de acesso é:</p>` +
    `<p style="font-size:28px;font-weight:700;letter-spacing:6px;font-family:monospace">${code}</p>` +
    `<p>Expira em ${minutes} minutos. Se não foi você, ignore este e-mail.</p>`;
  return { subject: 'Seu código de acesso', text, html };
}

// ---------------------------------------------------------------------------
// Mailbox em memória (somente dev/teste)
// ---------------------------------------------------------------------------

export interface TestMailboxEntry {
  to: string;
  code: string;
  sentAt: number;
}

type EnvLike = Record<string, string | undefined>;

/**
 * A mailbox em memória só pode ser usada quando:
 * - `AUTH_TEST_MAILBOX === '1'`, E
 * - NÃO estamos em nenhum deploy da Vercel (`VERCEL_ENV` de produção nunca;
 *   por defesa em profundidade, nenhum `VERCEL`/`VERCEL_ENV` definido).
 */
export function isTestMailboxEnabled(env: EnvLike = process.env): boolean {
  if (env.VERCEL_ENV === 'production') return false;
  if (env.VERCEL || env.VERCEL_ENV) return false;
  return env.AUTH_TEST_MAILBOX === '1';
}

const MAILBOX_KEY = Symbol.for('app-finance.otp-test-mailbox');
type GlobalWithMailbox = typeof globalThis & { [MAILBOX_KEY]?: TestMailboxEntry[] };

/** Mailbox compartilhada no processo (route handlers e Server Actions). */
function mailbox(): TestMailboxEntry[] {
  const g = globalThis as GlobalWithMailbox;
  g[MAILBOX_KEY] ??= [];
  return g[MAILBOX_KEY];
}

/** Último código enviado para `email` (já normalizado). Só com a mailbox ativa. */
export function readTestMailbox(email: string): TestMailboxEntry | null {
  if (!isTestMailboxEnabled()) return null;
  const entries = mailbox().filter((e) => e.to === email);
  return entries.at(-1) ?? null;
}

export function clearTestMailbox(): void {
  if (!isTestMailboxEnabled()) return;
  mailbox().length = 0;
}

// ---------------------------------------------------------------------------
// SMTP
// ---------------------------------------------------------------------------

let transport: Transporter | undefined;

function getTransport(): Transporter {
  if (transport) return transport;
  const env = getEnv();
  const port = Number(env.SMTP_PORT);
  transport = createTransport({
    host: env.SMTP_HOST,
    port,
    // 465 = TLS implícito (Gmail); demais portas exigem STARTTLS.
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD },
  });
  return transport;
}

/**
 * `sendVerificationRequest` do provider `email-otp`. Recebe só o necessário
 * (`identifier` normalizado e o `token` = código em claro); a URL de
 * callback gerada pelo Auth.js é ignorada de propósito.
 */
export async function sendOtpEmail(params: { identifier: string; token: string }): Promise<void> {
  const { identifier, token } = params;
  const message = buildOtpMessage(token);

  if (isTestMailboxEnabled()) {
    mailbox().push({ to: identifier, code: token, sentAt: Date.now() });
    logger.info({ event: 'otp_sent_test_mailbox' });
    return;
  }
  if (process.env.AUTH_TEST_MAILBOX === '1') {
    // Flag presente onde o guard a proíbe (deploy Vercel): ignora e usa SMTP.
    logger.warn({ event: 'otp_test_mailbox_blocked' });
  }

  const result = await getTransport().sendMail({
    to: identifier,
    from: getEnv().EMAIL_FROM,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
  const failed = [...(result.rejected ?? []), ...(result.pending ?? [])].filter(Boolean);
  if (failed.length > 0) {
    logger.error({ event: 'otp_send_failed', count: failed.length });
    throw new Error('OTP e-mail could not be sent');
  }
  logger.info({ event: 'otp_sent' });
}
