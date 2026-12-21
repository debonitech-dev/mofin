import 'server-only';
import { z } from 'zod';
import { parseBRL } from '@/lib/money';
import { APP_TIME_ZONE } from '@/lib/dates';

/**
 * Schemas zod e utilidades de serialização da API v1 (§3.3).
 * Toda entrada de `/api/v1/*` (body, query, params, headers relevantes)
 * passa por aqui antes de chegar ao DAL.
 */

/** Limite de valor: R$ 10.000.000,00 (§3.3). */
export const MAX_AMOUNT_CENTS = 1_000_000_000;
/** Corpo máximo aceito: 8 KB (§3.3). */
export const MAX_BODY_BYTES = 8 * 1024;

// ---------------------------------------------------------------------------
// Datas (YYYY-MM-DD, sem hora, fuso America/Sao_Paulo)
// ---------------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const isoDateSchema = z.string().refine(isValidIsoDate, { message: 'Data inválida (use YYYY-MM-DD).' });

/** Hoje em America/Sao_Paulo como YYYY-MM-DD. */
export function todayIso(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Soma dias/meses/anos a uma data YYYY-MM-DD (aritmética em UTC, sem fuso). */
export function addToIsoDate(value: string, delta: { days?: number; months?: number; years?: number }): string {
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y + (delta.years ?? 0), m - 1 + (delta.months ?? 0), d + (delta.days ?? 0)));
  return dt.toISOString().slice(0, 10);
}

export function monthStartIso(value: string): string {
  return `${value.slice(0, 7)}-01`;
}

export function monthEndIso(value: string): string {
  return addToIsoDate(addToIsoDate(monthStartIso(value), { months: 1 }), { days: -1 });
}

/** Diferença em dias (b − a) entre duas datas YYYY-MM-DD. */
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

// ---------------------------------------------------------------------------
// Dinheiro
// ---------------------------------------------------------------------------

/** 4500 → "45.00" (string decimal com ponto, como no contrato §3.3). */
export function centsToAmount(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** `{ amount_cents, amount }` para respostas. */
export function money(cents: number): { amount_cents: number; amount: string } {
  return { amount_cents: cents, amount: centsToAmount(cents) };
}

// ---------------------------------------------------------------------------
// Idempotência
// ---------------------------------------------------------------------------

/** ASCII imprimível sem espaço, 1–128 chars (ex.: ID da mensagem do WhatsApp). */
export const idempotencyKeySchema = z
  .string()
  .trim()
  .regex(/^[\x21-\x7E]{1,128}$/, 'Idempotency-Key inválida (1–128 caracteres ASCII sem espaços).');

// ---------------------------------------------------------------------------
// POST /api/v1/lancamentos
// ---------------------------------------------------------------------------

const optionalName = z.string().trim().min(1).max(80).optional();

export const createLancamentoSchema = z
  .object({
    type: z.enum(['expense', 'income']),
    amount: z.string().trim().min(1).max(32).optional(),
    amount_cents: z.number().int().optional(),
    description: z.string().trim().min(1).max(200),
    category: optionalName,
    category_id: z.uuid().optional(),
    account: optionalName,
    account_id: z.uuid().optional(),
    occurred_on: isoDateSchema.optional(),
    author_user_id: z.uuid().optional(),
    notes: z.string().trim().max(500).optional(),
    idempotency_key: idempotencyKeySchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.amount === undefined) === (v.amount_cents === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Informe exatamente um entre amount e amount_cents.' });
    }
    if (v.category !== undefined && v.category_id !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['category'], message: 'Informe category OU category_id, não ambos.' });
    }
    if (v.account !== undefined && v.account_id !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['account'], message: 'Informe account OU account_id, não ambos.' });
    }
  });

export type CreateLancamentoBody = z.infer<typeof createLancamentoSchema>;

/**
 * Converte `amount`/`amount_cents` em centavos positivos dentro do limite.
 * Retorna `null` se inválido.
 */
export function resolveAmountCents(body: Pick<CreateLancamentoBody, 'amount' | 'amount_cents'>): number | null {
  let cents: number;
  if (body.amount_cents !== undefined) {
    cents = body.amount_cents;
  } else {
    try {
      cents = parseBRL(body.amount ?? '');
    } catch {
      return null;
    }
  }
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_AMOUNT_CENTS) return null;
  return cents;
}

/** Data de competência permitida: entre hoje−3 anos e hoje+1 ano (§3.3). */
export function isOccurredOnInRange(value: string, today = todayIso()): boolean {
  return value >= addToIsoDate(today, { years: -3 }) && value <= addToIsoDate(today, { years: 1 });
}

// ---------------------------------------------------------------------------
// GET /api/v1/lancamentos
// ---------------------------------------------------------------------------

export const listLancamentosQuerySchema = z
  .object({
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    type: z.enum(['expense', 'income', 'transfer']).optional(),
    category: z.string().trim().min(1).max(80).optional(),
    category_id: z.uuid().optional(),
    account_id: z.uuid().optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// GET /api/v1/resumo
// ---------------------------------------------------------------------------

export const resumoQuerySchema = z
  .object({
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    group_by: z.enum(['category', 'month']).default('category'),
  })
  .strict();

// ---------------------------------------------------------------------------
// GET /api/v1/pendencias e GET /api/v1/bills (mesmo contrato — §3.3)
// ---------------------------------------------------------------------------

export const pendenciasQuerySchema = z
  .object({
    status: z.enum(['pending', 'paid', 'overdue', 'canceled', 'all']).default('pending'),
    due_within_days: z.coerce.number().int().min(0).max(366).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const billsQuerySchema = pendenciasQuerySchema;

// ---------------------------------------------------------------------------
// POST /api/v1/bills
// ---------------------------------------------------------------------------

/** `occurrences` omitido = série sem fim (ver `createRecurringBill` em `dal/bills.ts`). */
const billRecurrenceSchema = z
  .object({
    frequency: z.enum(['monthly']),
    occurrences: z.number().int().min(1).max(120).optional(),
  })
  .strict();

export const createBillSchema = z
  .object({
    description: z.string().trim().min(1).max(200),
    amount: z.string().trim().min(1).max(32).optional(),
    amount_cents: z.number().int().optional(),
    due_date: isoDateSchema,
    category: optionalName,
    category_id: z.uuid().optional(),
    account_id: z.uuid().optional(),
    recurrence: billRecurrenceSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.amount === undefined) === (v.amount_cents === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Informe exatamente um entre amount e amount_cents.' });
    }
    if (v.category !== undefined && v.category_id !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['category'], message: 'Informe category OU category_id, não ambos.' });
    }
  });

export type CreateBillBody = z.infer<typeof createBillSchema>;

// ---------------------------------------------------------------------------
// PATCH /api/v1/bills/{id}
// ---------------------------------------------------------------------------

export const billIdParamSchema = z.object({ id: z.uuid() });

export const patchBillSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('paid'),
      paid_date: isoDateSchema.optional(),
      account_id: z.uuid().optional(),
    })
    .strict(),
  z.object({ status: z.literal('canceled') }).strict(),
]);

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

/** Converte `URLSearchParams` em objeto simples (última ocorrência vence). */
export function searchParamsToObject(params: URLSearchParams): Record<string, string> {
  return Object.fromEntries(params.entries());
}

/** Mensagem curta e segura a partir de um erro zod (sem ecoar valores enviados). */
export function zodErrorMessage(error: z.ZodError): string {
  const first = error.issues[0];
  if (!first) return 'Requisição inválida.';
  const path = first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return `${path}${first.message}`.slice(0, 200);
}
