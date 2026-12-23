import 'server-only';
import { z } from 'zod';

/**
 * Validação de variáveis de ambiente (ver .omc/plans/autopilot-impl.md §6).
 * Falha o build/boot se faltar variável obrigatória — a mensagem de erro
 * cita apenas o NOME da variável, nunca valores.
 *
 * NUNCA logar ou imprimir o resultado de `env` inteiro: apenas o nome das
 * chaves ausentes pode aparecer em mensagens de erro.
 */

const isProd = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
const isBuildPhase = process.env.NEXT_PHASE === 'phase-production-build';

const nonEmptyString = (name: string) =>
  z
    .string({ error: () => `Variável de ambiente ausente: ${name}` })
    .min(1, `Variável de ambiente vazia: ${name}`);

const envSchema = z.object({
  // Neon Postgres
  DATABASE_URL: nonEmptyString('DATABASE_URL'),
  DATABASE_URL_UNPOOLED: isProd || isBuildPhase ? nonEmptyString('DATABASE_URL_UNPOOLED') : z.string().optional(),

  // Auth.js
  AUTH_SECRET: nonEmptyString('AUTH_SECRET'),
  AUTH_GOOGLE_ID: nonEmptyString('AUTH_GOOGLE_ID'),
  AUTH_GOOGLE_SECRET: nonEmptyString('AUTH_GOOGLE_SECRET'),
  AUTH_TRUST_HOST: z.string().optional(),

  // SMTP (OTP por e-mail)
  SMTP_HOST: nonEmptyString('SMTP_HOST'),
  SMTP_PORT: nonEmptyString('SMTP_PORT'),
  SMTP_USER: nonEmptyString('SMTP_USER'),
  SMTP_PASSWORD: nonEmptyString('SMTP_PASSWORD'),
  EMAIL_FROM: nonEmptyString('EMAIL_FROM'),

  // Upstash Redis (rate limit) — aceita nomes legados KV_*
  UPSTASH_REDIS_REST_URL: z.string().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
  KV_REST_API_URL: z.string().optional(),
  KV_REST_API_TOKEN: z.string().optional(),

  // Chaves de API (WhatsApp)
  API_KEY_PEPPER: nonEmptyString('API_KEY_PEPPER'),

  // Cron
  CRON_SECRET: isProd ? nonEmptyString('CRON_SECRET') : z.string().optional(),

  // Bootstrap / app
  BOOTSTRAP_OWNER_EMAIL: nonEmptyString('BOOTSTRAP_OWNER_EMAIL'),
  APP_TIMEZONE: z.string().default('America/Sao_Paulo'),

  // Sentry (opcional, P2)
  SENTRY_DSN: z.string().optional(),
  NEXT_PUBLIC_SENTRY_DSN: z.string().optional(),

  // Web Push (opcional) — sem as três chaves, o envio de notificações fica
  // inerte (ver server/notifications/push.ts), sem quebrar boot/testes.
  // A chave pública para o navegador é `NEXT_PUBLIC_VAPID_PUBLIC_KEY`.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().optional(),

  // Open Finance / Pluggy (opcional por enquanto) — chave AES-256-GCM (32
  // bytes em base64) das credenciais Passport dos usuários. Lida em
  // server/security/pluggyCrypto.ts só quando uma credencial é cifrada/decifrada.
  PLUGGY_CRED_KEY: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

function loadEnv(): Env {
  const parsed = envSchema.safeParse(process.env);

  if (!parsed.success) {
    const missing = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(
      `Configuração de ambiente inválida. Variáveis ausentes ou vazias: ${missing}. ` +
        'Consulte .env.example e docs/DEPLOY.md.',
    );
  }

  const data = parsed.data;

  if (!data.UPSTASH_REDIS_REST_URL && !data.KV_REST_API_URL) {
    throw new Error(
      'Configuração de ambiente inválida. Variável ausente: UPSTASH_REDIS_REST_URL (ou KV_REST_API_URL).',
    );
  }
  if (!data.UPSTASH_REDIS_REST_TOKEN && !data.KV_REST_API_TOKEN) {
    throw new Error(
      'Configuração de ambiente inválida. Variável ausente: UPSTASH_REDIS_REST_TOKEN (ou KV_REST_API_TOKEN).',
    );
  }

  return data;
}

let cached: Env | undefined;

/**
 * Acesso preguiçoso e validado às variáveis de ambiente. Evita falhar
 * em tempo de import (ex.: linting, testes que não precisam de todas
 * as variáveis) — a validação ocorre no primeiro uso real.
 */
export function getEnv(): Env {
  if (!cached) {
    cached = loadEnv();
  }
  return cached;
}
