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
    // Receita sempre precisa de uma origem (categoria) — mesma regra do
    // formulário web (§ app/lancamentos/novo). O assistente (Muse) deve
    // sempre resolver/perguntar a categoria antes de lançar uma receita.
    if (v.type === 'income' && v.category === undefined && v.category_id === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['category'],
        message: 'category ou category_id é obrigatório para lançamentos de receita (type=income).',
      });
    }
  });

export type CreateLancamentoBody = z.infer<typeof createLancamentoSchema>;

/**
 * Converte `amount`/`amount_cents` em centavos positivos dentro do limite.
 * Retorna `null` se inválido.
 */
export function resolveAmountCents(body: Pick<CreateLancamentoBody, 'amount' | 'amount_cents'>): number | null {
  return resolveAmountCentsValue(body.amount, body.amount_cents);
}

/** Versão genérica de `resolveAmountCents`, para endpoints fora de `/lancamentos`. */
export function resolveAmountCentsValue(amount: string | undefined, amountCents: number | undefined): number | null {
  let cents: number;
  if (amountCents !== undefined) {
    cents = amountCents;
  } else {
    try {
      cents = parseBRL(amount ?? '');
    } catch {
      return null;
    }
  }
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_AMOUNT_CENTS) return null;
  return cents;
}

/** Igual a `resolveAmountCentsValue`, mas permite valores negativos (saldo inicial de conta). */
export function resolveSignedAmountCentsValue(amount: string | undefined, amountCents: number | undefined): number | null {
  let cents: number;
  if (amountCents !== undefined) {
    cents = amountCents;
  } else if (amount !== undefined) {
    try {
      cents = parseBRL(amount);
    } catch {
      return null;
    }
  } else {
    return null;
  }
  if (!Number.isSafeInteger(cents) || Math.abs(cents) > MAX_AMOUNT_CENTS) return null;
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
    /** Origem do lançamento (ex. `pluggy` = importado do banco via Open Finance). */
    source: z.enum(['manual', 'whatsapp', 'import_csv', 'import_ofx', 'recurring', 'pluggy']).optional(),
    /** `true` ⇒ só importados do banco sem categoria (`source='pluggy' AND category_id IS NULL`). */
    needs_review: z
      .enum(['true', 'false'], { message: 'needs_review deve ser true ou false.' })
      .transform((v) => v === 'true')
      .optional(),
    /** Opaco: `next_cursor` da página anterior. */
    cursor: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

/** Posição de paginação de `GET /lancamentos` (ordem `occurred_on desc, created_at desc, id desc`). */
export interface LancamentosCursor {
  occurredOn: string;
  /** `created_at` no texto exato do Postgres (precisão de microssegundos). */
  createdAt: string;
  id: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeLancamentosCursor(c: LancamentosCursor): string {
  return Buffer.from(`${c.occurredOn}|${c.createdAt}|${c.id}`, 'utf8').toString('base64url');
}

/** `null` para cursor malformado. */
export function decodeLancamentosCursor(raw: string): LancamentosCursor | null {
  let decoded: string;
  try {
    decoded = Buffer.from(raw, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  const parts = decoded.split('|');
  if (parts.length !== 3) return null;
  const [occurredOn, createdAt, id] = parts as [string, string, string];
  if (!isValidIsoDate(occurredOn) || !UUID_RE.test(id)) return null;
  const ts = /^(\d{4}-\d{2}-\d{2}) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/.exec(createdAt);
  if (!ts || !isValidIsoDate(ts[1]!)) return null;
  return { occurredOn, createdAt, id };
}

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
    auto_pay: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.amount === undefined) === (v.amount_cents === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Informe exatamente um entre amount e amount_cents.' });
    }
    if (v.category !== undefined && v.category_id !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['category'], message: 'Informe category OU category_id, não ambos.' });
    }
    if (v.auto_pay && v.account_id === undefined) {
      ctx.addIssue({ code: 'custom', path: ['auto_pay'], message: 'auto_pay exige account_id.' });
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
  /** Edita o valor de uma conta pendente (ver `dal/bills.ts` `editBillAmount`). */
  z.object({ status: z.literal('pending'), amount_cents: z.number().int().positive() }).strict(),
]);

// ---------------------------------------------------------------------------
// Parâmetro de id genérico ({id} nas rotas dinâmicas)
// ---------------------------------------------------------------------------

export const idParamSchema = z.object({ id: z.uuid() });

// ---------------------------------------------------------------------------
// PATCH/DELETE /api/v1/lancamentos/{id}
// ---------------------------------------------------------------------------

export const patchLancamentoSchema = z
  .object({
    amount: z.string().trim().min(1).max(32).optional(),
    amount_cents: z.number().int().optional(),
    description: z.string().trim().min(1).max(200).optional(),
    category_id: z.uuid().nullable().optional(),
    account_id: z.uuid().optional(),
    occurred_on: isoDateSchema.optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .refine((v) => !(v.amount !== undefined && v.amount_cents !== undefined), {
    message: 'Informe no máximo um entre amount e amount_cents.',
    path: ['amount'],
  });

// ---------------------------------------------------------------------------
// GET/POST /api/v1/contas, PATCH/DELETE /api/v1/contas/{id}
// ---------------------------------------------------------------------------

export const ACCOUNT_TYPES = [
  'checking',
  'savings',
  'cash',
  'credit_card',
  'investment',
  'voucher',
  'voucher_fuel',
  'other',
] as const;

export const createAccountSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    type: z.enum(ACCOUNT_TYPES),
    currency: z.string().trim().length(3).optional(),
    initial_balance: z.string().trim().min(1).max(32).optional(),
    initial_balance_cents: z.number().int().optional(),
    credit_limit: z.string().trim().min(1).max(32).optional(),
    credit_limit_cents: z.number().int().optional(),
    closing_day: z.number().int().min(1).max(31).optional(),
    due_day: z.number().int().min(1).max(31).optional(),
    is_default: z.boolean().optional(),
    color: z.string().trim().max(32).optional(),
    icon: z.string().trim().max(32).optional(),
  })
  .strict()
  .refine((v) => !(v.initial_balance !== undefined && v.initial_balance_cents !== undefined), {
    message: 'Informe no máximo um entre initial_balance e initial_balance_cents.',
    path: ['initial_balance'],
  })
  .refine((v) => !(v.credit_limit !== undefined && v.credit_limit_cents !== undefined), {
    message: 'Informe no máximo um entre credit_limit e credit_limit_cents.',
    path: ['credit_limit'],
  });

export const patchAccountSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    type: z.enum(ACCOUNT_TYPES).optional(),
    currency: z.string().trim().length(3).optional(),
    credit_limit: z.string().trim().min(1).max(32).nullable().optional(),
    credit_limit_cents: z.number().int().nullable().optional(),
    closing_day: z.number().int().min(1).max(31).nullable().optional(),
    due_day: z.number().int().min(1).max(31).nullable().optional(),
    is_default: z.boolean().optional(),
    color: z.string().trim().max(32).nullable().optional(),
    icon: z.string().trim().max(32).nullable().optional(),
  })
  .strict()
  .refine((v) => !(v.credit_limit !== undefined && v.credit_limit_cents !== undefined), {
    message: 'Informe no máximo um entre credit_limit e credit_limit_cents.',
    path: ['credit_limit'],
  });

// ---------------------------------------------------------------------------
// GET/POST /api/v1/categorias, PATCH/DELETE /api/v1/categorias/{id}
// ---------------------------------------------------------------------------

export const createCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(['expense', 'income']),
    parent_id: z.uuid().optional(),
    color: z.string().trim().max(32).optional(),
    icon: z.string().trim().max(32).optional(),
  })
  .strict();

export const patchCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    parent_id: z.uuid().nullable().optional(),
    color: z.string().trim().max(32).nullable().optional(),
    icon: z.string().trim().max(32).nullable().optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// GET/POST /api/v1/orcamentos, PATCH/DELETE /api/v1/orcamentos/{id}
// ---------------------------------------------------------------------------

export const createBudgetSchema = z
  .object({
    category_id: z.uuid(),
    limit: z.string().trim().min(1).max(32).optional(),
    limit_cents: z.number().int().optional(),
    month: isoDateSchema.optional(),
    warn_threshold_pct: z.number().int().min(1).max(100).optional(),
  })
  .strict()
  .refine((v) => (v.limit === undefined) !== (v.limit_cents === undefined), {
    message: 'Informe exatamente um entre limit e limit_cents.',
    path: ['limit'],
  });

export const patchBudgetSchema = z
  .object({
    limit: z.string().trim().min(1).max(32).optional(),
    limit_cents: z.number().int().optional(),
    warn_threshold_pct: z.number().int().min(1).max(100).optional(),
  })
  .strict()
  .refine((v) => !(v.limit !== undefined && v.limit_cents !== undefined), {
    message: 'Informe no máximo um entre limit e limit_cents.',
    path: ['limit'],
  });

// ---------------------------------------------------------------------------
// GET/POST /api/v1/recorrentes, PATCH /api/v1/recorrentes/{id}
// ---------------------------------------------------------------------------

export const RECURRING_FREQUENCIES = ['weekly', 'monthly', 'yearly'] as const;

export const createRecurringRuleSchema = z
  .object({
    account_id: z.uuid(),
    category_id: z.uuid().optional(),
    type: z.enum(['expense', 'income']),
    amount: z.string().trim().min(1).max(32).optional(),
    amount_cents: z.number().int().optional(),
    description: z.string().trim().min(1).max(200),
    frequency: z.enum(RECURRING_FREQUENCIES),
    // Cap em 365: sem isso, um `interval` gigante some com a amplitude de
    // avanço por iteração, mas não limita quantas ocorrências o cron
    // materializa de uma vez (ver MAX_RECURRING_OCCURRENCES_PER_RUN).
    interval: z.number().int().min(1).max(365).optional(),
    day_of_month: z.number().int().min(1).max(31).optional(),
    // Mesma faixa de `isOccurredOnInRange` usada para a data de competência
    // de um lançamento: uma `start_date` muito antiga (ex.: ano 0100) faz o
    // cron tentar materializar dezenas de milhares de ocorrências de uma vez.
    start_date: isoDateSchema.refine((v) => isOccurredOnInRange(v), {
      message: 'start_date deve estar entre 3 anos atrás e 1 ano à frente de hoje.',
    }),
    end_date: isoDateSchema.optional(),
  })
  .strict()
  .refine((v) => (v.amount === undefined) !== (v.amount_cents === undefined), {
    message: 'Informe exatamente um entre amount e amount_cents.',
    path: ['amount'],
  });

export const patchRecurringRuleSchema = z
  .object({
    account_id: z.uuid().optional(),
    category_id: z.uuid().nullable().optional(),
    type: z.enum(['expense', 'income']).optional(),
    amount: z.string().trim().min(1).max(32).optional(),
    amount_cents: z.number().int().optional(),
    description: z.string().trim().min(1).max(200).optional(),
    frequency: z.enum(RECURRING_FREQUENCIES).optional(),
    interval: z.number().int().min(1).max(365).optional(),
    day_of_month: z.number().int().min(1).max(31).nullable().optional(),
    end_date: isoDateSchema.nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((v) => !(v.amount !== undefined && v.amount_cents !== undefined), {
    message: 'Informe no máximo um entre amount e amount_cents.',
    path: ['amount'],
  });

// ---------------------------------------------------------------------------
// GET/POST /api/v1/metas, PATCH/DELETE /api/v1/metas/{id}
// ---------------------------------------------------------------------------

/** "debt" existe no enum do banco (dados antigos) mas não é mais criável — esse caso de uso vive em `/dividas`. */
export const GOAL_KINDS = ['saving', 'travel', 'other'] as const;

export const createGoalSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    kind: z.enum(GOAL_KINDS).optional().default('saving'),
    target: z.string().trim().min(1).max(32).optional(),
    target_cents: z.number().int().optional(),
    /** Modo "por prazo": calculamos o aporte mensal. Mutuamente exclusivo com monthly_amount(_cents). */
    target_date: isoDateSchema.optional(),
    /** Modo "por valor": aporte mensal fixo; calculamos a data projetada. */
    monthly_amount: z.string().trim().min(1).max(32).optional(),
    monthly_amount_cents: z.number().int().optional(),
  })
  .strict()
  .refine((v) => (v.target === undefined) !== (v.target_cents === undefined), {
    message: 'Informe exatamente um entre target e target_cents.',
    path: ['target'],
  })
  .refine((v) => !(v.monthly_amount !== undefined && v.monthly_amount_cents !== undefined), {
    message: 'Informe no máximo um entre monthly_amount e monthly_amount_cents.',
    path: ['monthly_amount'],
  })
  .refine((v) => !(v.target_date !== undefined && (v.monthly_amount !== undefined || v.monthly_amount_cents !== undefined)), {
    message: 'Informe target_date OU monthly_amount(_cents), não os dois.',
    path: ['target_date'],
  });

export const patchGoalSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    kind: z.enum(GOAL_KINDS).optional(),
    target: z.string().trim().min(1).max(32).optional(),
    target_cents: z.number().int().optional(),
    target_date: isoDateSchema.nullable().optional(),
    monthly_amount: z.string().trim().min(1).max(32).optional(),
    monthly_amount_cents: z.number().int().optional(),
  })
  .strict()
  .refine((v) => !(v.target !== undefined && v.target_cents !== undefined), {
    message: 'Informe no máximo um entre target e target_cents.',
    path: ['target'],
  })
  .refine((v) => !(v.monthly_amount !== undefined && v.monthly_amount_cents !== undefined), {
    message: 'Informe no máximo um entre monthly_amount e monthly_amount_cents.',
    path: ['monthly_amount'],
  })
  .refine((v) => !(v.target_date !== undefined && (v.monthly_amount !== undefined || v.monthly_amount_cents !== undefined)), {
    message: 'Informe target_date OU monthly_amount(_cents), não os dois.',
    path: ['target_date'],
  });

// ---------------------------------------------------------------------------
// GET/POST /api/v1/dividas, PATCH/DELETE /api/v1/dividas/{id}
// ---------------------------------------------------------------------------

const dueDaySchema = z.number().int().min(1).max(31);
const boostMonthSchema = z.number().int().min(1).max(12);

export const createDebtSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    target: z.string().trim().min(1).max(32).optional(),
    target_cents: z.number().int().optional(),
    due_day: dueDaySchema,
    /** Modo "por prazo": calculamos a parcela mensal. Mutuamente exclusivo com monthly_amount(_cents). */
    target_date: isoDateSchema.optional(),
    /** Modo "por parcela fixa": calculamos a previsão de quitação. */
    monthly_amount: z.string().trim().min(1).max(32).optional(),
    monthly_amount_cents: z.number().int().optional(),
    /** Meses (1-12) com parcela reforçada, ex.: 13º salário. */
    boost_months: z.array(boostMonthSchema).max(12).optional(),
    boost_amount: z.string().trim().min(1).max(32).optional(),
    boost_amount_cents: z.number().int().optional(),
    account_id: z.uuid().optional(),
    /** Opcional: dívida com início no futuro — dia precisa bater com due_day. */
    first_due_date: isoDateSchema.optional(),
  })
  .strict()
  .refine((v) => (v.target === undefined) !== (v.target_cents === undefined), {
    message: 'Informe exatamente um entre target e target_cents.',
    path: ['target'],
  })
  .refine((v) => !(v.monthly_amount !== undefined && v.monthly_amount_cents !== undefined), {
    message: 'Informe no máximo um entre monthly_amount e monthly_amount_cents.',
    path: ['monthly_amount'],
  })
  .refine((v) => (v.target_date !== undefined) !== (v.monthly_amount !== undefined || v.monthly_amount_cents !== undefined), {
    message: 'Informe exatamente um entre target_date e monthly_amount(_cents).',
    path: ['target_date'],
  })
  .refine((v) => !(v.boost_amount !== undefined && v.boost_amount_cents !== undefined), {
    message: 'Informe no máximo um entre boost_amount e boost_amount_cents.',
    path: ['boost_amount'],
  });

export const patchDebtSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    due_day: dueDaySchema.optional(),
    target_date: isoDateSchema.nullable().optional(),
    monthly_amount: z.string().trim().min(1).max(32).optional(),
    monthly_amount_cents: z.number().int().optional(),
    /** `[]` remove o reforço. */
    boost_months: z.array(boostMonthSchema).max(12).optional(),
    boost_amount: z.string().trim().min(1).max(32).optional(),
    boost_amount_cents: z.number().int().optional(),
    account_id: z.uuid().nullable().optional(),
    first_due_date: isoDateSchema.nullable().optional(),
  })
  .strict()
  .refine((v) => !(v.monthly_amount !== undefined && v.monthly_amount_cents !== undefined), {
    message: 'Informe no máximo um entre monthly_amount e monthly_amount_cents.',
    path: ['monthly_amount'],
  })
  .refine((v) => !(v.target_date !== undefined && (v.monthly_amount !== undefined || v.monthly_amount_cents !== undefined)), {
    message: 'Informe target_date OU monthly_amount(_cents), não os dois.',
    path: ['target_date'],
  })
  .refine((v) => !(v.boost_amount !== undefined && v.boost_amount_cents !== undefined), {
    message: 'Informe no máximo um entre boost_amount e boost_amount_cents.',
    path: ['boost_amount'],
  });

/** POST /api/v1/dividas/{id}/pagamentos. */
export const registerDebtPaymentSchema = z
  .object({
    amount: z.string().trim().min(1).max(32).optional(),
    amount_cents: z.number().int().optional(),
    paid_on: isoDateSchema.refine((v) => isOccurredOnInRange(v), 'paid_on fora do intervalo permitido.').optional(),
    account_id: z.uuid().optional(),
  })
  .strict()
  .refine((v) => (v.amount === undefined) !== (v.amount_cents === undefined), {
    message: 'Informe exatamente um entre amount e amount_cents.',
    path: ['amount'],
  });

// ---------------------------------------------------------------------------
// GET/POST /api/v1/contatos, PATCH/DELETE /api/v1/contatos/{id}
// (telefone do WhatsApp → membro; o formato E.164 é validado no DAL)
// ---------------------------------------------------------------------------

const phoneNumberField = z.string().trim().min(1).max(64);

export const createContatoSchema = z
  .object({
    phone_number: phoneNumberField,
    user_id: z.uuid(),
  })
  .strict();

export const patchContatoSchema = z
  .object({
    phone_number: phoneNumberField.optional(),
    user_id: z.uuid().optional(),
  })
  .strict()
  .refine((v) => v.phone_number !== undefined || v.user_id !== undefined, {
    message: 'Informe phone_number e/ou user_id.',
  });

// ---------------------------------------------------------------------------
// PATCH /api/v1/notificacoes
// (interruptor "receber notificações"; author_user_id resolve o membro
// quando a chave é compartilhada entre várias pessoas da carteira)
// ---------------------------------------------------------------------------

export const patchNotificacoesSchema = z
  .object({
    push_enabled: z.boolean(),
    author_user_id: z.uuid().optional(),
  })
  .strict();

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

/** Converte `URLSearchParams` em objeto simples (última ocorrência vence). */
// ---------------------------------------------------------------------------
// /api/v1/faturas* (ciclo de fatura de cartão — .omc/specs/spec-fatura-cartao.md)
// ---------------------------------------------------------------------------

function oneAccountRef(
  v: { account?: string; account_id?: string },
  ctx: z.RefinementCtx,
  names: { name: string; id: string } = { name: 'account', id: 'account_id' },
) {
  if (v.account !== undefined && v.account_id !== undefined) {
    ctx.addIssue({ code: 'custom', path: [names.name], message: `Informe ${names.name} OU ${names.id}, não ambos.` });
  }
}

export const faturasQuerySchema = z
  .object({
    account: optionalName,
    account_id: z.uuid().optional(),
    status: z.enum(['open', 'closed', 'paid', 'all']).default('all'),
    limit: z.coerce.number().int().min(1).max(100).default(12),
  })
  .strict()
  .superRefine((v, ctx) => oneAccountRef(v, ctx));

export const faturaAtualQuerySchema = z
  .object({ account: optionalName, account_id: z.uuid().optional() })
  .strict()
  .superRefine((v, ctx) => oneAccountRef(v, ctx));

export const fecharFaturaSchema = z
  .object({
    account: optionalName,
    account_id: z.uuid().optional(),
    invoice_id: z.uuid().optional(),
    force: z.boolean().optional(),
    /** Total que o usuário vê no app do banco (string decimal) — só compara, nunca ajusta. */
    expected_total: z.string().trim().min(1).max(32).optional(),
    expected_total_cents: z.number().int().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    oneAccountRef(v, ctx);
    if (v.expected_total !== undefined && v.expected_total_cents !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['expected_total'], message: 'Informe no máximo um entre expected_total e expected_total_cents.' });
    }
  });

export const pagarFaturaSchema = z
  .object({
    account: optionalName,
    account_id: z.uuid().optional(),
    invoice_id: z.uuid().optional(),
    /** Conta de origem do pagamento (nome ou id). Omitida ⇒ a sugerida na conta a pagar da fatura. */
    source_account: optionalName,
    source_account_id: z.uuid().optional(),
    /** Opcional: se vier, precisa ser o total da fatura (v1 só aceita pagamento integral). */
    amount: z.string().trim().min(1).max(32).optional(),
    amount_cents: z.number().int().optional(),
    paid_date: isoDateSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    oneAccountRef(v, ctx);
    oneAccountRef(
      { account: v.source_account, account_id: v.source_account_id },
      ctx,
      { name: 'source_account', id: 'source_account_id' },
    );
    if (v.amount !== undefined && v.amount_cents !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Informe no máximo um entre amount e amount_cents.' });
    }
  });

export const reabrirFaturaSchema = z
  .object({ account: optionalName, account_id: z.uuid().optional(), invoice_id: z.uuid().optional() })
  .strict()
  .superRefine((v, ctx) => oneAccountRef(v, ctx));

export const ativarFaturaSchema = z
  .object({
    account: optionalName,
    account_id: z.uuid().optional(),
    /** Sem `confirm: true` a resposta é só uma prévia (nada é gravado). */
    confirm: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => oneAccountRef(v, ctx));

// ---------------------------------------------------------------------------
// /api/v1/orcamentos/base-zero* (orçamento base zero — .omc/specs/spec-orcamento-base-zero.md)
// ---------------------------------------------------------------------------

/** Mês `YYYY-MM`. */
export const yearMonthSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mês inválido (use YYYY-MM).');

/** `YYYY-MM` → `YYYY-MM-01`. */
export function yearMonthToIso(value: string): string {
  return `${value}-01`;
}

function oneCategoryRef(
  v: Record<string, unknown>,
  ctx: z.RefinementCtx,
  name: string,
  id: string,
  required = true,
) {
  const hasName = v[name] !== undefined;
  const hasId = v[id] !== undefined;
  if (hasName && hasId) {
    ctx.addIssue({ code: 'custom', path: [name], message: `Informe ${name} OU ${id}, não ambos.` });
  } else if (required && !hasName && !hasId) {
    ctx.addIssue({ code: 'custom', path: [name], message: `Informe ${name} (nome) ou ${id}.` });
  }
}

function oneAmount(v: { amount?: string; amount_cents?: number }, ctx: z.RefinementCtx) {
  if ((v.amount === undefined) === (v.amount_cents === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Informe exatamente um entre amount e amount_cents.' });
  }
}

export const baseZeroQuerySchema = z.object({ month: yearMonthSchema.optional() }).strict();

export const ativarBaseZeroSchema = z
  .object({
    /** Mês de início (padrão: mês atual). Pode ser até 36 meses atrás. */
    start_month: yearMonthSchema.optional(),
  })
  .strict();

export const alocacaoSchema = z
  .object({
    operation: z.enum(['assign', 'unassign', 'set']),
    category: optionalName,
    category_id: z.uuid().optional(),
    amount: z.string().trim().min(1).max(32).optional(),
    amount_cents: z.number().int().optional(),
    month: yearMonthSchema.optional(),
    note: z.string().trim().max(200).optional(),
    idempotency_key: idempotencyKeySchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    oneCategoryRef(v, ctx, 'category', 'category_id');
    oneAmount(v, ctx);
  });

export const movimentacaoSchema = z
  .object({
    from_category: optionalName,
    from_category_id: z.uuid().optional(),
    to_category: optionalName,
    to_category_id: z.uuid().optional(),
    amount: z.string().trim().min(1).max(32).optional(),
    amount_cents: z.number().int().optional(),
    month: yearMonthSchema.optional(),
    allow_negative: z.boolean().optional(),
    note: z.string().trim().max(200).optional(),
    idempotency_key: idempotencyKeySchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    oneCategoryRef(v, ctx, 'from_category', 'from_category_id');
    oneCategoryRef(v, ctx, 'to_category', 'to_category_id');
    oneAmount(v, ctx);
  });

export const movimentacoesQuerySchema = z
  .object({
    month: yearMonthSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const desfazerMovimentacaoQuerySchema = z
  .object({ allow_negative: z.enum(['true', 'false']).optional() })
  .strict();

export const distribuirMetasSchema = z.object({ month: yearMonthSchema.optional() }).strict();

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
