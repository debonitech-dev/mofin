import 'server-only';
import { and, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { addToIsoDate, diffDays, isoDateSchema, monthEndIso, monthStartIso } from '@/server/api/schemas';
import { categories, transactions, wallets } from '@/server/db/schema';
import { signedTransactionLegsSql } from './accounts';
import { type ApiTransactionView, listTransactionViewsInPeriod } from './apiV1';
import type { WalletContext } from './context';
import {
  type BudgetProgress,
  EARMARKED_ACCOUNT_TYPES,
  getBudgetProgress,
  getWalletBalanceSummary,
} from './reports';

/**
 * Dados do relatório executivo em PDF (.omc/specs/spec-relatorio-pdf.md).
 * Leitura pura, sempre escopada a `ctx.walletId` (carteira ativa).
 *
 * Fonte dos números:
 * - Saldo final: âncora no saldo ATUAL de `getWalletBalanceSummary` (mesma
 *   regra do dashboard: contas ativas, sem vale-alimentação/combustível) menos
 *   o efeito líquido dos lançamentos posteriores ao fim do período. Saldo
 *   inicial = saldo final − movimentação do período nessas mesmas contas.
 * - Receita/despesa/categorias: a MESMA lista de lançamentos que vai na
 *   tabela detalhada — o resumo sempre bate com a soma da tabela, para
 *   qualquer intervalo (os agregadores mensais de `reports.ts` só cobrem mês
 *   cheio, sem filtro de conta/categoria, e misturam pendências).
 * - Orçamento: `getBudgetProgress` quando o período é exatamente um mês.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReportError';
  }
}

/** Limite de período por relatório (spec: até 12 meses por chamada). */
export const REPORT_MAX_MONTHS = 12;

export interface PeriodReportFilters {
  /** YYYY-MM-DD (inclusivo). */
  from: string;
  /** YYYY-MM-DD (inclusivo). */
  to: string;
  accountId?: string;
  categoryId?: string;
}

export interface PeriodTotals {
  incomeCents: number;
  expenseCents: number;
  netCents: number;
}

export interface PeriodReportData {
  walletName: string;
  from: string;
  to: string;
  accountName: string | null;
  categoryName: string | null;
  summary: PeriodTotals & {
    /** Saldo líquido ÷ receita; `null` sem receita no período. */
    savingsRate: number | null;
  };
  balance: {
    openingCents: number;
    inflowCents: number;
    outflowCents: number;
    closingCents: number;
  };
  /** Despesas por categoria, maior → menor; `pct` em fração (0–1). */
  categories: Array<{ categoryId: string | null; name: string; amountCents: number; pct: number }>;
  previous: PeriodTotals & {
    from: string;
    to: string;
    /** Variação do saldo líquido vs. período anterior (fração); `null` se o anterior foi 0. */
    changePct: number | null;
  };
  /** Orçamentos do mês (só quando o período é exatamente um mês, sem filtros). */
  budget: BudgetProgress[];
  /** Receitas e despesas do período, em ordem cronológica (sem transferências). */
  transactions: ApiTransactionView[];
}

/** Valida datas/ordem/limite de 12 meses; lança `ReportError` com mensagem amigável. */
export function validateReportPeriod(from: string, to: string): void {
  if (!isoDateSchema.safeParse(from).success || !isoDateSchema.safeParse(to).success) throw new ReportError('Datas inválidas.');
  if (from > to) throw new ReportError('A data inicial deve ser anterior à final.');
  if (to > addToIsoDate(from, { months: REPORT_MAX_MONTHS, days: -1 })) {
    throw new ReportError(`O período máximo é de ${REPORT_MAX_MONTHS} meses.`);
  }
}

/** Período anterior de mesmo tamanho: N meses cheios antes, ou N dias antes. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const prevTo = addToIsoDate(from, { days: -1 });
  const wholeMonths = from === monthStartIso(from) && to === monthEndIso(to);
  if (wholeMonths) {
    const months =
      (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
    return { from: addToIsoDate(from, { months: -months }), to: prevTo };
  }
  return { from: addToIsoDate(prevTo, { days: -diffDays(from, to) }), to: prevTo };
}

function totalsOf(rows: Array<{ type: string; amountCents: number }>): PeriodTotals {
  let incomeCents = 0;
  let expenseCents = 0;
  for (const r of rows) {
    if (r.type === 'income') incomeCents += r.amountCents;
    else if (r.type === 'expense') expenseCents += r.amountCents;
  }
  return { incomeCents, expenseCents, netCents: incomeCents - expenseCents };
}

interface BalanceMovementRow {
  [column: string]: unknown;
  inflowCents: number | string;
  outflowCents: number | string;
  afterCents: number | string;
}

export async function getPeriodReportData(
  ctx: WalletContext,
  filters: PeriodReportFilters,
): Promise<PeriodReportData> {
  const { from, to, accountId, categoryId } = filters;
  validateReportPeriod(from, to);
  if (accountId && !UUID_RE.test(accountId)) throw new ReportError('Conta não encontrada nesta carteira.');
  if (categoryId && !UUID_RE.test(categoryId)) throw new ReportError('Categoria não encontrada nesta carteira.');

  const [walletRow, balanceSummary, categoryRow] = await Promise.all([
    ctx.db.select({ name: wallets.name }).from(wallets).where(eq(wallets.id, ctx.walletId)).limit(1),
    getWalletBalanceSummary(ctx),
    categoryId
      ? ctx.db
          .select({ name: categories.name })
          .from(categories)
          .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)))
          .limit(1)
      : Promise.resolve([]),
  ]);
  const walletName = walletRow[0]?.name ?? 'Carteira';

  // IDs de filtro vêm da query string: só valem se forem da carteira ativa.
  const account = accountId ? balanceSummary.accounts.find((a) => a.id === accountId) : undefined;
  if (accountId && !account) throw new ReportError('Conta não encontrada nesta carteira.');
  if (categoryId && !categoryRow[0]) throw new ReportError('Categoria não encontrada nesta carteira.');

  const prev = previousPeriod(from, to);
  const singleMonth = from === monthStartIso(from) && to === monthEndIso(from);
  const balanceAccounts = account
    ? sql`fa.id = ${account.id}`
    : sql`fa.archived_at is null and fa.type::text not in (${sql.join(
        [...EARMARKED_ACCOUNT_TYPES].map((t) => sql`${t}`),
        sql`, `,
      )})`;

  const [rows, prevRows, movementResult, budget] = await Promise.all([
    listTransactionViewsInPeriod(ctx, { from, to, types: ['income', 'expense'], accountId, categoryId }),
    ctx.db
      .select({ type: transactions.type, amountCents: sql<string>`sum(${transactions.amountCents})` })
      .from(transactions)
      .where(
        and(
          eq(transactions.walletId, ctx.walletId),
          isNull(transactions.deletedAt),
          gte(transactions.occurredOn, prev.from),
          lte(transactions.occurredOn, prev.to),
          inArray(transactions.type, ['income', 'expense']),
          accountId ? eq(transactions.accountId, accountId) : undefined,
          categoryId ? eq(transactions.categoryId, categoryId) : undefined,
        ),
      )
      .groupBy(transactions.type),
    ctx.db.execute(sql`
      with legs as (${signedTransactionLegsSql(ctx.walletId)})
      select
        coalesce(sum(legs.signed_cents) filter (
          where legs.occurred_on >= ${from} and legs.occurred_on <= ${to} and legs.signed_cents > 0
        ), 0) as "inflowCents",
        coalesce(sum(legs.signed_cents) filter (
          where legs.occurred_on >= ${from} and legs.occurred_on <= ${to} and legs.signed_cents < 0
        ), 0) as "outflowCents",
        coalesce(sum(legs.signed_cents) filter (where legs.occurred_on > ${to}), 0) as "afterCents"
      from legs
      join financial_accounts fa on fa.id = legs.account_id and fa.wallet_id = ${ctx.walletId}
      where ${balanceAccounts}
    `) as unknown as Promise<{ rows: BalanceMovementRow[] }>,
    singleMonth && !accountId && !categoryId ? getBudgetProgress(ctx, from.slice(0, 7)) : Promise.resolve([]),
  ]);

  const summaryTotals = totalsOf(rows);
  const prevTotals = totalsOf(prevRows.map((r) => ({ type: r.type, amountCents: Number(r.amountCents) })));

  const movement = movementResult.rows[0];
  const inflowCents = Number(movement?.inflowCents ?? 0);
  const outflowCents = Math.abs(Number(movement?.outflowCents ?? 0));
  const currentCents = account ? account.balanceCents : balanceSummary.totalCents;
  const closingCents = currentCents - Number(movement?.afterCents ?? 0);
  const openingCents = closingCents - inflowCents + outflowCents;

  const byCategory = new Map<string, { categoryId: string | null; name: string; amountCents: number }>();
  for (const r of rows) {
    if (r.type !== 'expense') continue;
    const key = r.category?.id ?? '__none__';
    const slice = byCategory.get(key) ?? {
      categoryId: r.category?.id ?? null,
      name: r.category?.name ?? 'Sem categoria',
      amountCents: 0,
    };
    slice.amountCents += r.amountCents;
    byCategory.set(key, slice);
  }
  const categorySlices = [...byCategory.values()]
    .sort((a, b) => b.amountCents - a.amountCents)
    .map((s) => ({ ...s, pct: summaryTotals.expenseCents > 0 ? s.amountCents / summaryTotals.expenseCents : 0 }));

  return {
    walletName,
    from,
    to,
    accountName: account?.name ?? null,
    categoryName: categoryRow[0]?.name ?? null,
    summary: {
      ...summaryTotals,
      savingsRate: summaryTotals.incomeCents > 0 ? summaryTotals.netCents / summaryTotals.incomeCents : null,
    },
    balance: { openingCents, inflowCents, outflowCents, closingCents },
    categories: categorySlices,
    previous: {
      ...prev,
      ...prevTotals,
      changePct:
        prevTotals.netCents !== 0
          ? (summaryTotals.netCents - prevTotals.netCents) / Math.abs(prevTotals.netCents)
          : null,
    },
    budget,
    transactions: rows,
  };
}
