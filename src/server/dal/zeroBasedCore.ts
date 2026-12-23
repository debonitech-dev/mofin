import 'server-only';
import { eq, sql } from 'drizzle-orm';
import { wallets } from '@/server/db/schema';
import type { WalletContext } from './context';

/**
 * Primitivas do orçamento base zero (.omc/specs/spec-orcamento-base-zero.md)
 * sem dependência de outros módulos do DAL — usadas por `dal/zeroBased.ts`,
 * `dal/accounts.ts` e `dal/categories.ts` sem criar ciclo de import.
 */

/**
 * Erro de regra do orçamento base zero, com status HTTP e `code` estáveis
 * (API v1 responde `{error:{code,message}, ...details}`; Server Actions
 * exibem a `message`).
 */
export class ZeroBasedError extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 422,
    readonly code: string,
    message: string,
    /** Campos extras na resposta da API (snake_case), ex. `{ available_cents }`. */
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ZeroBasedError';
  }
}

/** Tipos de conta "dentro do orçamento". Os demais (investimento, vales) ficam de fora por inteiro. */
export const IN_BUDGET_ACCOUNT_TYPES = ['checking', 'savings', 'cash', 'credit_card', 'other'] as const;

export function isInBudgetAccountType(type: string): boolean {
  return (IN_BUDGET_ACCOUNT_TYPES as readonly string[]).includes(type);
}

export interface WalletBudgetMode {
  mode: 'classic' | 'zero_based';
  startMonth: string | null;
}

export async function getWalletBudgetMode(ctx: WalletContext): Promise<WalletBudgetMode> {
  const [row] = await ctx.db
    .select({ mode: wallets.budgetMode, startMonth: wallets.zbbStartMonth })
    .from(wallets)
    .where(eq(wallets.id, ctx.walletId))
    .limit(1);
  return { mode: row?.mode ?? 'classic', startMonth: row?.startMonth ?? null };
}

/**
 * Trava transacional por carteira de TODA escrita do orçamento base zero
 * (`pg_advisory_xact_lock(hashtext('zbb:'||wallet_id))`). Precisa rodar dentro
 * de `ctx.db.transaction` — liberada no commit/rollback. É a PRIMEIRA trava na
 * ordem global (ver `dal/cardInvoiceCore.ts`): advisory → fatura →
 * lançamentos → bills.
 */
export async function lockZeroBasedWallet(txCtx: WalletContext): Promise<void> {
  await txCtx.db.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`zbb:${txCtx.walletId}`}))`,
  );
}
