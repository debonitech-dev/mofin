'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { domainErrorMessage, GENERIC_ACTION_ERROR_MESSAGE } from '@/lib/domain-error-messages';
import { parseBRL } from '@/lib/money';
import { isOccurredOnInRange, isoDateSchema, todayIso } from '@/server/api/schemas';
import {
  activateCardCycle,
  CardInvoiceError,
  closeCardInvoice,
  findInvoiceAccount,
  getCardInvoiceView,
  listRecurringOverlapWarnings,
  payCardInvoice,
  reopenCardInvoice,
  type ActivateCardCycleResult,
} from '@/server/dal/cardInvoices';
import { requireWalletContext, type WalletContext } from '@/server/dal/context';
import { PluggyError } from '@/server/dal/pluggyCore';
import { ZeroBasedError } from '@/server/dal/zeroBasedCore';
import { createRateLimiter } from '@/server/security/ratelimit';
import { logger } from '@/server/security/logger';

/**
 * Server Actions da fatura de cartão (tela `/contas/[id]`):
 * `requireWalletContext()` → zod → conferência fatura × cartão → DAL
 * (`dal/cardInvoices.ts`). Nenhuma action aceita `walletId` do cliente.
 *
 * Erros de domínio (`CardInvoiceError`/`ZeroBasedError`) viram mensagem
 * amigável pela tabela de `lib/domain-error-messages.ts` — nunca o
 * `error.message` cru do DAL (escrito para a API v1). Ativação de ciclo NÃO
 * é restrita a owner (espelha DAL/API).
 */

const writeLimiter = createRateLimiter({
  name: 'action-invoices',
  limit: 60,
  window: '1 h',
  mode: 'fail-open',
});

export interface InvoiceWarningView {
  recurringRuleId: string;
  description: string;
  message: string;
}

export type InvoiceActionResult<T> =
  | ({ ok: true; warnings: InvoiceWarningView[] } & T)
  | { ok: false; code: string; message: string };

type Failure = { ok: false; code: string; message: string };

function fail(code: string, message = domainErrorMessage(code)): Failure {
  return { ok: false, code, message };
}

function handleError(error: unknown, ctx: WalletContext, event: string): Failure {
  // `PluggyError`: pagar fatura a partir de conta sincronizada (409 account_synced).
  if (
    error instanceof CardInvoiceError ||
    error instanceof ZeroBasedError ||
    error instanceof PluggyError
  ) {
    return fail(error.code);
  }
  logger.error({ event, walletId: ctx.walletId, userId: ctx.userId });
  return fail('unexpected', GENERIC_ACTION_ERROR_MESSAGE);
}

/** Avisos de regra recorrente que simula a fatura, com texto para a UI (sem rotas da API). */
async function overlapWarnings(
  ctx: WalletContext,
  accountName: string,
): Promise<InvoiceWarningView[]> {
  const warnings = await listRecurringOverlapWarnings(ctx, accountName);
  return warnings.map((w) => ({
    recurringRuleId: w.recurringRuleId,
    description: w.description,
    message: `A regra recorrente "${w.description}" parece simular a fatura e contaria o gasto duas vezes. Desative essa regra agora que o ciclo de fatura está ativo.`,
  }));
}

function revalidateInvoicePaths(accountId: string): void {
  revalidatePath(`/contas/${accountId}`);
  revalidatePath('/contas');
  revalidatePath('/contas-a-pagar');
  revalidatePath('/dashboard');
  // Badge de fatura pendente no menu (layout).
  revalidatePath('/', 'layout');
}

const uuid = z.uuid();

/** Contexto + rate limit + cartão válido (não arquivado, `credit_card`). */
async function prepare(
  accountId: unknown,
): Promise<
  | { ok: true; ctx: WalletContext; account: { id: string; name: string } }
  | { ok: false; failure: Failure }
> {
  const ctx = await requireWalletContext();
  const id = uuid.safeParse(accountId);
  if (!id.success) return { ok: false, failure: fail('account_not_found') };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) {
    return {
      ok: false,
      failure: fail('rate_limited', 'Muitas tentativas. Tente novamente mais tarde.'),
    };
  }

  const account = await findInvoiceAccount(ctx, { id: id.data });
  if (!account) return { ok: false, failure: fail('account_not_found') };
  if (account.type !== 'credit_card') return { ok: false, failure: fail('not_a_credit_card') };
  return { ok: true, ctx, account };
}

/** A fatura existe e pertence ao cartão da página (mesma checagem de `faturas/fechar`). */
async function invoiceBelongsTo(
  ctx: WalletContext,
  invoiceId: unknown,
  accountId: string,
): Promise<string | null> {
  const id = uuid.safeParse(invoiceId);
  if (!id.success) return null;
  const view = await getCardInvoiceView(ctx, id.data);
  return view && view.accountId === accountId ? view.id : null;
}

// ---------------------------------------------------------------------------
// Ativação (prévia → confirmação)
// ---------------------------------------------------------------------------

export interface CardCycleActivationView {
  accountName: string;
  alreadyActive: boolean;
  activated: boolean;
  periodStart: string;
  closingDate: string;
  dueDate: string;
  linkedTransactionCount: number;
  openTotalCents: number;
  previousBalanceCents: number;
  newBalanceCents: number;
}

function toActivationView(result: ActivateCardCycleResult): CardCycleActivationView {
  return {
    accountName: result.accountName,
    alreadyActive: result.alreadyActive,
    activated: result.activated,
    periodStart: result.periodStart,
    closingDate: result.closingDate,
    dueDate: result.dueDate,
    linkedTransactionCount: result.linkedTransactionCount,
    openTotalCents: result.openTotalCents,
    previousBalanceCents: result.previousBalanceCents,
    newBalanceCents: result.newBalanceCents,
  };
}

/** Prévia da ativação do ciclo de fatura (nada é gravado). */
export async function previewActivateCardCycleAction(
  accountId: string,
): Promise<InvoiceActionResult<{ activation: CardCycleActivationView }>> {
  const prepared = await prepare(accountId);
  if (!prepared.ok) return prepared.failure;
  const { ctx, account } = prepared;
  try {
    const result = await activateCardCycle(ctx, account.id, { confirm: false, today: todayIso() });
    return {
      ok: true,
      activation: toActivationView(result),
      warnings: await overlapWarnings(ctx, account.name),
    };
  } catch (error) {
    return handleError(error, ctx, 'action_invoice_preview_failed');
  }
}

/** Ativa o ciclo de fatura (devolve os números REAIS gravados, não os da prévia). */
export async function activateCardCycleAction(
  accountId: string,
): Promise<InvoiceActionResult<{ activation: CardCycleActivationView }>> {
  const prepared = await prepare(accountId);
  if (!prepared.ok) return prepared.failure;
  const { ctx, account } = prepared;
  let result: ActivateCardCycleResult;
  try {
    result = await activateCardCycle(ctx, account.id, { confirm: true, today: todayIso() });
  } catch (error) {
    return handleError(error, ctx, 'action_invoice_activate_failed');
  }
  revalidateInvoicePaths(account.id);
  return {
    ok: true,
    activation: toActivationView(result),
    warnings: await overlapWarnings(ctx, account.name),
  };
}

// ---------------------------------------------------------------------------
// Fechar / pagar / reabrir
// ---------------------------------------------------------------------------

export interface CloseCardInvoiceInput {
  accountId: string;
  invoiceId: string;
  /** Antecipa o fechamento (hoje < data de fechamento). */
  force?: boolean;
  /** Total visto no app do banco (texto BRL): só compara, nunca ajusta. */
  expectedTotal?: string;
}

export async function closeCardInvoiceAction(input: CloseCardInvoiceInput): Promise<
  InvoiceActionResult<{
    changed: boolean;
    status: 'open' | 'closed' | 'paid';
    totalCents: number;
    differenceCents: number | null;
  }>
> {
  const prepared = await prepare(input.accountId);
  if (!prepared.ok) return prepared.failure;
  const { ctx, account } = prepared;

  let expectedTotalCents: number | undefined;
  if (input.expectedTotal && input.expectedTotal.trim() !== '') {
    try {
      expectedTotalCents = parseBRL(input.expectedTotal);
    } catch {
      return fail('invalid_amount', 'Total informado inválido.');
    }
  }

  try {
    const invoiceId = await invoiceBelongsTo(ctx, input.invoiceId, account.id);
    if (!invoiceId) return fail('not_found');
    const result = await closeCardInvoice(ctx, {
      invoiceId,
      today: todayIso(),
      force: input.force === true,
      ...(expectedTotalCents !== undefined ? { expectedTotalCents } : {}),
    });
    revalidateInvoicePaths(account.id);
    return {
      ok: true,
      changed: result.changed,
      status: result.invoice.status,
      totalCents: result.invoice.closedTotalCents ?? result.invoice.totalCents,
      differenceCents: result.differenceCents,
      warnings: await overlapWarnings(ctx, account.name),
    };
  } catch (error) {
    return handleError(error, ctx, 'action_invoice_close_failed');
  }
}

export interface PayCardInvoiceInput {
  accountId: string;
  invoiceId: string;
  sourceAccountId: string;
  /** YYYY-MM-DD; omitida ⇒ hoje. */
  paidDate?: string;
}

export async function payCardInvoiceAction(
  input: PayCardInvoiceInput,
): Promise<InvoiceActionResult<{ changed: boolean; totalCents: number }>> {
  const prepared = await prepare(input.accountId);
  if (!prepared.ok) return prepared.failure;
  const { ctx, account } = prepared;

  const source = uuid.safeParse(input.sourceAccountId);
  if (!source.success) return fail('invalid_source_account');
  const today = todayIso();
  let paidDate = today;
  if (input.paidDate) {
    const parsed = isoDateSchema.safeParse(input.paidDate);
    if (!parsed.success || !isOccurredOnInRange(parsed.data, today)) {
      return fail('invalid_date', 'Data de pagamento inválida.');
    }
    paidDate = parsed.data;
  }

  try {
    const invoiceId = await invoiceBelongsTo(ctx, input.invoiceId, account.id);
    if (!invoiceId) return fail('not_found');
    const result = await payCardInvoice(ctx, {
      accountId: account.id,
      invoiceId,
      sourceAccountId: source.data,
      paidDate,
      today,
    });
    if (result.outcome === 'account_not_found') return fail('invalid_source_account');
    revalidateInvoicePaths(account.id);
    return {
      ok: true,
      changed: result.outcome === 'paid',
      totalCents: result.invoice.closedTotalCents ?? result.invoice.totalCents,
      warnings: [],
    };
  } catch (error) {
    return handleError(error, ctx, 'action_invoice_pay_failed');
  }
}

export async function reopenCardInvoiceAction(input: {
  accountId: string;
  invoiceId: string;
}): Promise<InvoiceActionResult<{ changed: boolean }>> {
  const prepared = await prepare(input.accountId);
  if (!prepared.ok) return prepared.failure;
  const { ctx, account } = prepared;
  try {
    const invoiceId = await invoiceBelongsTo(ctx, input.invoiceId, account.id);
    if (!invoiceId) return fail('not_found');
    const result = await reopenCardInvoice(ctx, { accountId: account.id, invoiceId });
    revalidateInvoicePaths(account.id);
    return { ok: true, changed: result.changed, warnings: [] };
  } catch (error) {
    return handleError(error, ctx, 'action_invoice_reopen_failed');
  }
}
