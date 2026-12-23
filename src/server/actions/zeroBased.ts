'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { domainErrorMessage, GENERIC_ACTION_ERROR_MESSAGE } from '@/lib/domain-error-messages';
import { parseBRL } from '@/lib/money';
import { MAX_AMOUNT_CENTS, todayIso } from '@/server/api/schemas';
import { requireWalletContext, type WalletContext } from '@/server/dal/context';
import {
  activateZeroBased,
  allocate,
  autoFillFromTargets,
  deactivateZeroBased,
  monthOf,
  moveBetweenCategories,
  previewZeroBasedActivation,
  reverseAllocationGroup,
  type AllocateOperation,
} from '@/server/dal/zeroBased';
import { ZeroBasedError } from '@/server/dal/zeroBasedCore';
import { createRateLimiter } from '@/server/security/ratelimit';
import { logger } from '@/server/security/logger';

/**
 * Server Actions do orçamento base zero (aba "Base zero" em `/orcamentos`):
 * `requireWalletContext()` → zod → DAL (`dal/zeroBased.ts`). Nenhuma action
 * aceita `walletId` do cliente; categorias são validadas na carteira pelo DAL.
 *
 * Erros `ZeroBasedError` viram mensagem amigável pela tabela de
 * `lib/domain-error-messages.ts` — nunca o `error.message` cru do DAL
 * (escrito para a API v1). Ativar/desativar (e a prévia) são só do owner —
 * a checagem é do DAL (`owner_required`).
 */

const writeLimiter = createRateLimiter({
  name: 'action-zero-based',
  limit: 300,
  window: '1 h',
  mode: 'fail-open',
});

type Failure = { ok: false; code: string; message: string };

export type ZeroBasedActionResult<T> = ({ ok: true } & T) | Failure;

function fail(code: string, message = domainErrorMessage(code)): Failure {
  return { ok: false, code, message };
}

function handleError(error: unknown, ctx: WalletContext, event: string): Failure {
  if (error instanceof ZeroBasedError) return fail(error.code);
  logger.error({ event, walletId: ctx.walletId, userId: ctx.userId });
  return fail('unexpected', GENERIC_ACTION_ERROR_MESSAGE);
}

function revalidateZeroBasedPaths(): void {
  revalidatePath('/orcamentos');
  revalidatePath('/dashboard');
}

async function prepare(): Promise<{ ok: true; ctx: WalletContext } | { ok: false; failure: Failure }> {
  const ctx = await requireWalletContext();
  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) {
    return { ok: false, failure: fail('rate_limited', 'Muitas tentativas. Tente novamente mais tarde.') };
  }
  return { ok: true, ctx };
}

const uuid = z.uuid();
/** `YYYY-MM` ou `YYYY-MM-DD` (normalizado para o 1º dia do mês). */
const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/);

/** Mês informado (normalizado) ou o corrente; `null` se inválido. */
function resolveMonth(month: unknown, today: string): string | null {
  if (month === undefined || month === null || month === '') return monthOf(today);
  const parsed = monthSchema.safeParse(month);
  return parsed.success ? monthOf(parsed.data.length === 7 ? `${parsed.data}-01` : parsed.data) : null;
}

/** Valor em texto BRL → centavos (0 só se `allowZero`); `null` se inválido. */
function parseAmount(amount: unknown, allowZero: boolean): number | null {
  if (typeof amount !== 'string') return null;
  let cents: number;
  try {
    cents = parseBRL(amount);
  } catch {
    return null;
  }
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > MAX_AMOUNT_CENTS) return null;
  if (!allowZero && cents === 0) return null;
  return cents;
}

function invalidAmount(): Failure {
  return fail('invalid_amount');
}

// ---------------------------------------------------------------------------
// Ativação (prévia → confirmação) e desativação
// ---------------------------------------------------------------------------

export interface PendingCardView {
  accountId: string;
  accountName: string;
  previousBalanceCents: number;
  newBalanceCents: number;
}

export interface ZeroBasedActivationPreviewView {
  alreadyActive: boolean;
  startMonth: string;
  openingCents: number;
  readyToAssignCents: number;
  unbudgetedSpentCents: number;
  reusedAllocationCount: number;
  pendingCards: PendingCardView[];
}

/** Prévia da ativação (nada é gravado). */
export async function previewActivateZeroBasedAction(
  input: { startMonth?: string } = {},
): Promise<ZeroBasedActionResult<{ preview: ZeroBasedActivationPreviewView }>> {
  const prepared = await prepare();
  if (!prepared.ok) return prepared.failure;
  const { ctx } = prepared;
  const today = todayIso();
  const startMonth = input.startMonth ? resolveMonth(input.startMonth, today) : undefined;
  if (startMonth === null) return fail('month_out_of_range');
  try {
    const preview = await previewZeroBasedActivation(ctx, { ...(startMonth ? { startMonth } : {}), today });
    return {
      ok: true,
      preview: {
        alreadyActive: preview.alreadyActive,
        startMonth: preview.startMonth,
        openingCents: preview.openingCents,
        readyToAssignCents: preview.readyToAssignCents,
        unbudgetedSpentCents: preview.unbudgetedSpentCents,
        reusedAllocationCount: preview.reusedAllocationCount,
        pendingCards: preview.pendingCards.map((p) => ({
          accountId: p.accountId,
          accountName: p.accountName,
          previousBalanceCents: p.previousBalanceCents,
          newBalanceCents: p.newBalanceCents,
        })),
      },
    };
  } catch (error) {
    return handleError(error, ctx, 'action_zero_based_preview_failed');
  }
}

/** Ativa o base zero (devolve os números REAIS gravados, não os da prévia). */
export async function activateZeroBasedAction(input: { startMonth?: string } = {}): Promise<
  ZeroBasedActionResult<{
    activated: boolean;
    alreadyActive: boolean;
    readyToAssignCents: number;
    unbudgetedSpentCents: number;
  }>
> {
  const prepared = await prepare();
  if (!prepared.ok) return prepared.failure;
  const { ctx } = prepared;
  const today = todayIso();
  const startMonth = input.startMonth ? resolveMonth(input.startMonth, today) : undefined;
  if (startMonth === null) return fail('month_out_of_range');
  try {
    const result = await activateZeroBased(ctx, { ...(startMonth ? { startMonth } : {}), today });
    revalidateZeroBasedPaths();
    return {
      ok: true,
      activated: result.activated,
      alreadyActive: result.alreadyActive,
      readyToAssignCents: result.state.readyToAssignCents,
      unbudgetedSpentCents: result.unbudgetedSpentCents,
    };
  } catch (error) {
    return handleError(error, ctx, 'action_zero_based_activate_failed');
  }
}

/** Volta ao modo clássico (alocações ficam no histórico). */
export async function deactivateZeroBasedAction(): Promise<ZeroBasedActionResult<{ deactivated: boolean }>> {
  const prepared = await prepare();
  if (!prepared.ok) return prepared.failure;
  const { ctx } = prepared;
  try {
    const result = await deactivateZeroBased(ctx);
    revalidateZeroBasedPaths();
    return { ok: true, deactivated: result.deactivated };
  } catch (error) {
    return handleError(error, ctx, 'action_zero_based_deactivate_failed');
  }
}

// ---------------------------------------------------------------------------
// Escritas no ledger
// ---------------------------------------------------------------------------

export interface AllocateInput {
  categoryId: string;
  operation: AllocateOperation;
  /** Texto BRL ("1.234,56"). `set` aceita zero. */
  amount: string;
  /** `YYYY-MM`; omitido ⇒ mês corrente. */
  month?: string;
  /** Chave de idempotência (UUID) para assign/unassign. */
  externalId?: string;
}

const operationSchema = z.enum(['assign', 'unassign', 'set']);

export async function allocateAction(input: AllocateInput): Promise<
  ZeroBasedActionResult<{
    changed: boolean;
    groupId: string | null;
    deltaCents: number;
    availableCents: number;
    readyToAssignCents: number;
  }>
> {
  const prepared = await prepare();
  if (!prepared.ok) return prepared.failure;
  const { ctx } = prepared;
  const today = todayIso();

  const categoryId = uuid.safeParse(input.categoryId);
  if (!categoryId.success) return fail('category_not_found');
  const operation = operationSchema.safeParse(input.operation);
  if (!operation.success) return fail('invalid_request');
  const amountCents = parseAmount(input.amount, operation.data === 'set');
  if (amountCents === null) return invalidAmount();
  const month = resolveMonth(input.month, today);
  if (!month) return fail('month_out_of_range');
  let externalId: string | undefined;
  if (input.externalId !== undefined) {
    const parsed = uuid.safeParse(input.externalId);
    if (!parsed.success) return fail('invalid_request');
    externalId = parsed.data;
  }

  try {
    const result = await allocate(ctx, {
      categoryId: categoryId.data,
      month,
      operation: operation.data,
      amountCents,
      ...(externalId ? { externalId } : {}),
      today,
    });
    revalidateZeroBasedPaths();
    return {
      ok: true,
      changed: result.changed,
      groupId: result.groupId,
      deltaCents: result.deltaCents,
      availableCents: result.category.availableCents,
      readyToAssignCents: result.readyToAssignCents,
    };
  } catch (error) {
    return handleError(error, ctx, 'action_zero_based_allocate_failed');
  }
}

export interface MoveBetweenCategoriesInput {
  fromCategoryId: string;
  toCategoryId: string;
  /** Texto BRL (> 0). */
  amount: string;
  month?: string;
  /** Chave de idempotência (UUID), gerada por abertura do diálogo. */
  externalId: string;
}

export async function moveBetweenCategoriesAction(input: MoveBetweenCategoriesInput): Promise<
  ZeroBasedActionResult<{ changed: boolean; groupId: string; amountCents: number; readyToAssignCents: number }>
> {
  const prepared = await prepare();
  if (!prepared.ok) return prepared.failure;
  const { ctx } = prepared;
  const today = todayIso();

  const from = uuid.safeParse(input.fromCategoryId);
  const to = uuid.safeParse(input.toCategoryId);
  if (!from.success || !to.success) return fail('category_not_found');
  const amountCents = parseAmount(input.amount, false);
  if (amountCents === null) return invalidAmount();
  const month = resolveMonth(input.month, today);
  if (!month) return fail('month_out_of_range');
  const externalId = uuid.safeParse(input.externalId);
  if (!externalId.success) return fail('invalid_request');

  try {
    const result = await moveBetweenCategories(ctx, {
      fromCategoryId: from.data,
      toCategoryId: to.data,
      month,
      amountCents,
      externalId: externalId.data,
      today,
    });
    revalidateZeroBasedPaths();
    return {
      ok: true,
      changed: result.changed,
      groupId: result.groupId,
      amountCents: result.amountCents,
      readyToAssignCents: result.readyToAssignCents,
    };
  } catch (error) {
    return handleError(error, ctx, 'action_zero_based_move_failed');
  }
}

/** Distribui o RTA pelas metas do mês (repetir não duplica). */
export async function autoFillAction(input: { month?: string } = {}): Promise<
  ZeroBasedActionResult<{
    groupId: string | null;
    filledCount: number;
    filledCents: number;
    unfunded: Array<{ categoryName: string; missingCents: number }>;
    readyToAssignCents: number;
  }>
> {
  const prepared = await prepare();
  if (!prepared.ok) return prepared.failure;
  const { ctx } = prepared;
  const today = todayIso();
  const month = resolveMonth(input.month, today);
  if (!month) return fail('month_out_of_range');
  try {
    const result = await autoFillFromTargets(ctx, { month, today });
    revalidateZeroBasedPaths();
    return {
      ok: true,
      groupId: result.groupId,
      filledCount: result.filled.length,
      filledCents: result.filled.reduce((sum, f) => sum + f.amountCents, 0),
      unfunded: result.unfunded.map((u) => ({ categoryName: u.categoryName, missingCents: u.missingCents })),
      readyToAssignCents: result.readyToAssignCents,
    };
  } catch (error) {
    return handleError(error, ctx, 'action_zero_based_autofill_failed');
  }
}

/** Desfaz uma operação (mover/distribuir/atribuir) inserindo o estorno. */
export async function reverseAllocationGroupAction(input: {
  groupId: string;
}): Promise<ZeroBasedActionResult<{ changed: boolean }>> {
  const prepared = await prepare();
  if (!prepared.ok) return prepared.failure;
  const { ctx } = prepared;
  const groupId = uuid.safeParse(input.groupId);
  if (!groupId.success) return fail('not_found');
  try {
    const result = await reverseAllocationGroup(ctx, { groupId: groupId.data, today: todayIso() });
    revalidateZeroBasedPaths();
    return { ok: true, changed: result.changed };
  } catch (error) {
    return handleError(error, ctx, 'action_zero_based_reverse_failed');
  }
}
