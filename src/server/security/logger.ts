/**
 * Logger estruturado com allowlist estrita de campos (ver
 * .omc/plans/autopilot-impl.md §7.5). Qualquer campo fora da allowlist é
 * descartado silenciosamente — nunca aparece na saída, nem em mensagens de
 * erro. Nunca logar: valores monetários, saldos, descrições, e-mails,
 * telefones, tokens, OTP, `Authorization`/`Cookie`, corpos de requisição,
 * URLs de `/api/auth/*`.
 *
 * Este é o único arquivo em `src/server/**` autorizado a usar `console.*`
 * (ver eslint.config.mjs — exceção de `no-console`).
 */

export const LOG_FIELD_ALLOWLIST = [
  'event',
  'requestId',
  'walletId',
  'userId',
  'apiKeyId',
  'route',
  'status',
  'durationMs',
  'count',
] as const;

export type LogField = (typeof LOG_FIELD_ALLOWLIST)[number];

export type LogFields = Partial<Record<LogField, string | number | boolean>>;

export type LogLevel = 'info' | 'warn' | 'error';

/**
 * Filtra `fields` para conter apenas chaves da allowlist. Usado também pelos
 * testes para provar o descarte de campos sensíveis.
 */
export function sanitizeLogFields(fields: Record<string, unknown>): LogFields {
  const safe: LogFields = {};
  for (const field of LOG_FIELD_ALLOWLIST) {
    if (Object.prototype.hasOwnProperty.call(fields, field)) {
      const value = fields[field];
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        safe[field] = value;
      }
    }
  }
  return safe;
}

function write(level: LogLevel, fields: Record<string, unknown>): void {
  const entry = {
    level,
    timestamp: new Date().toISOString(),
    ...sanitizeLogFields(fields),
  };
  const line = JSON.stringify(entry);

  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info: (fields: Record<string, unknown>) => write('info', fields),
  warn: (fields: Record<string, unknown>) => write('warn', fields),
  error: (fields: Record<string, unknown>) => write('error', fields),
};
