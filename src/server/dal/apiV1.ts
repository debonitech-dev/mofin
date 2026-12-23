import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNull, lte, not, or, sql } from 'drizzle-orm';
import type { LancamentosCursor } from '@/server/api/schemas';
import { similarity } from '@/lib/text';
import { normalizeCategoryName } from '@/server/db/seed/categories';
import { budgets, categories, financialAccounts, transactions } from '@/server/db/schema';
import type { NewTransactionInput, PossibleDuplicate, WalletContext } from './context';
import { isMemberOfWallet } from './walletMembership';
// Implementação de T2.2 (contrato fixado em T1.1) — não editar daqui.
import { createTransaction, type Transaction } from './transactions';
// Implementação de T3.6 (dono único de `dal/bills.ts`) — não duplicar aqui.
import { getBillTotals } from './bills';
import { listProjectedInstallments } from './debts';

/**
 * Consultas e comandos específicos da API v1 (§3.3) — leitura agregada,
 * casamento de categoria/conta por nome e contas a pagar. Toda função
 * filtra por `ctx.walletId` (isolamento §7.2); IDs de outra carteira
 * resultam em "não encontrado".
 */

type EntryKind = 'expense' | 'income';

// ---------------------------------------------------------------------------
// Categorias: casamento por name_normalized + sugestões
// ---------------------------------------------------------------------------

export interface CategoryRef {
  id: string;
  name: string;
}

export type CategoryResolution =
  | { status: 'matched'; category: CategoryRef }
  | { status: 'needs_review'; suggestions: CategoryRef[] };

const SUGGESTION_LIMIT = 3;
const SUGGESTION_MIN_SCORE = 0.1;

/**
 * Casa `name` com uma categoria ativa do mesmo `kind` por `name_normalized`
 * (minúsculas, sem acento, espaços colapsados). Sem match exato ⇒
 * `needs_review` + até 3 sugestões por similaridade de trigramas.
 */
export async function resolveCategoryByName(
  ctx: WalletContext,
  name: string,
  kind: EntryKind,
): Promise<CategoryResolution> {
  const normalized = normalizeCategoryName(name);
  const rows = await ctx.db
    .select({ id: categories.id, name: categories.name, nameNormalized: categories.nameNormalized })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.kind, kind), isNull(categories.archivedAt)));

  const exact = rows.find((r) => r.nameNormalized === normalized);
  if (exact) return { status: 'matched', category: { id: exact.id, name: exact.name } };

  const suggestions = rows
    .map((r) => {
      const contains = r.nameNormalized.includes(normalized) || normalized.includes(r.nameNormalized);
      return { id: r.id, name: r.name, score: similarity(normalized, r.nameNormalized) + (contains ? 0.5 : 0) };
    })
    .filter((r) => r.score >= SUGGESTION_MIN_SCORE)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, SUGGESTION_LIMIT)
    .map(({ id, name: n }) => ({ id, name: n }));

  return { status: 'needs_review', suggestions };
}

/** Categoria ativa da carteira com o `kind` esperado, ou `null`. */
export async function findCategoryById(ctx: WalletContext, id: string, kind: EntryKind): Promise<CategoryRef | null> {
  const [row] = await ctx.db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(
      and(
        eq(categories.id, id),
        eq(categories.walletId, ctx.walletId),
        eq(categories.kind, kind),
        isNull(categories.archivedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

// ---------------------------------------------------------------------------
// Contas e autor
// ---------------------------------------------------------------------------

export interface AccountRef {
  id: string;
  name: string;
}

/** Conta ativa por id ou por nome (case-insensitive), ou `null`. */
export async function findAccount(
  ctx: WalletContext,
  by: { id: string } | { name: string },
): Promise<AccountRef | null> {
  const match =
    'id' in by
      ? eq(financialAccounts.id, by.id)
      : eq(sql`lower(${financialAccounts.name})`, by.name.trim().toLowerCase());
  const [row] = await ctx.db
    .select({ id: financialAccounts.id, name: financialAccounts.name })
    .from(financialAccounts)
    .where(and(match, eq(financialAccounts.walletId, ctx.walletId), isNull(financialAccounts.archivedAt)))
    .limit(1);
  return row ?? null;
}

/** Nomes das contas ativas (para mensagens de erro úteis ao assistente). */
export async function listAccountNames(ctx: WalletContext): Promise<string[]> {
  const rows = await ctx.db
    .select({ name: financialAccounts.name })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), isNull(financialAccounts.archivedAt)))
    .orderBy(asc(financialAccounts.name));
  return rows.map((r) => r.name);
}

/** O usuário pertence à carteira do contexto? */
export function isWalletMember(ctx: WalletContext, userId: string): Promise<boolean> {
  return isMemberOfWallet(ctx.db, userId, ctx.walletId);
}

// ---------------------------------------------------------------------------
// Lançamentos
// ---------------------------------------------------------------------------

export interface ApiTransactionView {
  id: string;
  type: Transaction['type'];
  amountCents: number;
  description: string;
  notes: string | null;
  occurredOn: string;
  source: Transaction['source'];
  accountInferred: boolean;
  category: CategoryRef | null;
  account: AccountRef;
  authorUserId: string;
  createdAt: Date;
  /** Fatura de cartão do lançamento (ver `dal/cardInvoices.ts`), se houver. */
  cardInvoiceId: string | null;
}

const transactionViewColumns = {
  id: transactions.id,
  type: transactions.type,
  amountCents: transactions.amountCents,
  description: transactions.description,
  notes: transactions.notes,
  occurredOn: transactions.occurredOn,
  source: transactions.source,
  accountInferred: transactions.accountInferred,
  categoryId: categories.id,
  categoryName: categories.name,
  accountId: financialAccounts.id,
  accountName: financialAccounts.name,
  authorUserId: transactions.createdByUserId,
  createdAt: transactions.createdAt,
  cardInvoiceId: transactions.cardInvoiceId,
};

type TransactionViewRow = {
  id: string;
  type: Transaction['type'];
  amountCents: number;
  description: string;
  notes: string | null;
  occurredOn: string;
  source: Transaction['source'];
  accountInferred: boolean;
  categoryId: string | null;
  categoryName: string | null;
  accountId: string;
  accountName: string;
  authorUserId: string;
  createdAt: Date;
  cardInvoiceId: string | null;
};

function toView(r: TransactionViewRow): ApiTransactionView {
  return {
    id: r.id,
    type: r.type,
    amountCents: r.amountCents,
    description: r.description,
    notes: r.notes,
    occurredOn: r.occurredOn,
    source: r.source,
    accountInferred: r.accountInferred,
    category: r.categoryId && r.categoryName ? { id: r.categoryId, name: r.categoryName } : null,
    account: { id: r.accountId, name: r.accountName },
    authorUserId: r.authorUserId,
    createdAt: r.createdAt,
    cardInvoiceId: r.cardInvoiceId,
  };
}

function transactionViewQuery(ctx: WalletContext) {
  return ctx.db
    .select(transactionViewColumns)
    .from(transactions)
    .innerJoin(
      financialAccounts,
      and(eq(financialAccounts.id, transactions.accountId), eq(financialAccounts.walletId, transactions.walletId)),
    )
    .leftJoin(categories, and(eq(categories.id, transactions.categoryId), eq(categories.walletId, transactions.walletId)));
}

export async function getTransactionView(ctx: WalletContext, id: string): Promise<ApiTransactionView | null> {
  const [row] = await transactionViewQuery(ctx)
    .where(and(eq(transactions.id, id), eq(transactions.walletId, ctx.walletId), isNull(transactions.deletedAt)))
    .limit(1);
  return row ? toView(row) : null;
}

/**
 * Lançamento já criado via API com a mesma Idempotency-Key (UNIQUE parcial
 * `(wallet_id, source, external_id) WHERE ... deleted_at IS NULL`).
 */
export async function findApiTransactionByExternalId(
  ctx: WalletContext,
  externalId: string,
): Promise<ApiTransactionView | null> {
  const [row] = await transactionViewQuery(ctx)
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.source, 'whatsapp'),
        eq(transactions.externalId, externalId),
        isNull(transactions.deletedAt),
      ),
    )
    .limit(1);
  return row ? toView(row) : null;
}

/** Violação de UNIQUE do Postgres (23505), direta ou embrulhada pelo Drizzle. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    if ((current as { code?: unknown }).code === '23505') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export type CreateApiTransactionInput = Omit<NewTransactionInput, 'source' | 'apiKeyId' | 'externalId'> & {
  externalId: string;
  /** Autor do lançamento (default: dono da chave). Já validado como membro. */
  authorUserId?: string;
};

/**
 * Cria um lançamento de origem `whatsapp` de forma idempotente pela
 * Idempotency-Key. `created=false` ⇒ repetição: devolve o existente.
 * `possibleDuplicateOf` (§5.4) só é calculado na criação; numa repetição
 * vem `null` (o aviso já foi entregue na primeira resposta).
 */
export async function createApiTransaction(
  ctx: WalletContext,
  input: CreateApiTransactionInput,
): Promise<{
  created: boolean;
  transaction: ApiTransactionView;
  possibleDuplicateOf: PossibleDuplicate | null;
}> {
  const existing = await findApiTransactionByExternalId(ctx, input.externalId);
  if (existing) return { created: false, transaction: existing, possibleDuplicateOf: null };

  const { authorUserId, externalId, ...rest } = input;
  const authorCtx: WalletContext = authorUserId ? { ...ctx, userId: authorUserId } : ctx;
  try {
    const created = await createTransaction(authorCtx, {
      ...rest,
      source: 'whatsapp',
      externalId,
      apiKeyId: ctx.apiKeyId ?? null,
    });
    const view = await getTransactionView(ctx, created.id);
    if (!view) throw new Error('Lançamento criado não encontrado.');
    return { created: true, transaction: view, possibleDuplicateOf: created.possibleDuplicateOf ?? null };
  } catch (error) {
    // Corrida entre duas requisições com a mesma chave: a 2ª bate no UNIQUE.
    if (isUniqueViolation(error)) {
      const raced = await findApiTransactionByExternalId(ctx, externalId);
      if (raced) return { created: false, transaction: raced, possibleDuplicateOf: null };
    }
    throw error;
  }
}

export interface ListApiTransactionsFilter {
  from?: string;
  to?: string;
  limit: number;
  type?: Transaction['type'];
  categoryIds?: string[];
  accountId?: string;
  source?: Transaction['source'];
  /** `true` ⇒ `source='pluggy' AND category_id IS NULL`; `false` ⇒ o complemento. */
  needsReview?: boolean;
  /** Continua depois desta posição (exclusivo). */
  cursor?: LancamentosCursor;
}

/**
 * Lista paginada por cursor. Ordem `occurred_on desc, created_at desc, id
 * desc` — o `id` é o desempate real (duas linhas com mesma data e mesmo
 * `created_at` nunca repetem nem somem entre páginas). `nextCursor` = posição
 * do último item quando há mais linhas; `null` na última página.
 */
export async function listApiTransactions(
  ctx: WalletContext,
  filter: ListApiTransactionsFilter,
): Promise<{ rows: ApiTransactionView[]; nextCursor: LancamentosCursor | null }> {
  const needsReview = and(eq(transactions.source, 'pluggy'), isNull(transactions.categoryId));
  const rows = await ctx.db
    .select({ ...transactionViewColumns, createdAtCursor: sql<string>`${transactions.createdAt}::text` })
    .from(transactions)
    .innerJoin(
      financialAccounts,
      and(eq(financialAccounts.id, transactions.accountId), eq(financialAccounts.walletId, transactions.walletId)),
    )
    .leftJoin(categories, and(eq(categories.id, transactions.categoryId), eq(categories.walletId, transactions.walletId)))
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        isNull(transactions.deletedAt),
        filter.from ? gte(transactions.occurredOn, filter.from) : undefined,
        filter.to ? lte(transactions.occurredOn, filter.to) : undefined,
        filter.type ? eq(transactions.type, filter.type) : undefined,
        filter.categoryIds ? inArray(transactions.categoryId, filter.categoryIds) : undefined,
        filter.accountId ? eq(transactions.accountId, filter.accountId) : undefined,
        filter.source ? eq(transactions.source, filter.source) : undefined,
        filter.needsReview === true ? needsReview : undefined,
        filter.needsReview === false ? not(needsReview!) : undefined,
        filter.cursor
          ? sql`(${transactions.occurredOn}, ${transactions.createdAt}, ${transactions.id}) < (${filter.cursor.occurredOn}::date, ${filter.cursor.createdAt}::timestamptz, ${filter.cursor.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(transactions.occurredOn), desc(transactions.createdAt), desc(transactions.id))
    .limit(filter.limit + 1);
  const page = rows.slice(0, filter.limit);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > filter.limit && last
      ? { occurredOn: last.occurredOn, createdAt: last.createdAtCursor, id: last.id }
      : null;
  return { rows: page.map((r) => toView(r)), nextCursor };
}

/**
 * Todos os lançamentos de um período (mesmas colunas/joins de `GET
 * /api/v1/lancamentos`), sem paginação — para o relatório em PDF, que faz a
 * quebra visual em páginas. Ordem cronológica (`occurred_on, created_at, id`).
 */
export async function listTransactionViewsInPeriod(
  ctx: WalletContext,
  filter: { from: string; to: string; types: Transaction['type'][]; accountId?: string; categoryId?: string },
): Promise<ApiTransactionView[]> {
  const rows = await transactionViewQuery(ctx)
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        isNull(transactions.deletedAt),
        gte(transactions.occurredOn, filter.from),
        lte(transactions.occurredOn, filter.to),
        inArray(transactions.type, filter.types),
        filter.accountId ? eq(transactions.accountId, filter.accountId) : undefined,
        filter.categoryId ? eq(transactions.categoryId, filter.categoryId) : undefined,
      ),
    )
    .orderBy(asc(transactions.occurredOn), asc(transactions.createdAt), asc(transactions.id));
  return rows.map((r) => toView(r));
}

/** Categoria (qualquer kind, inclusive arquivada) por nome normalizado — para filtros. */
export async function findCategoryIdsByName(ctx: WalletContext, name: string): Promise<string[]> {
  const rows = await ctx.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.nameNormalized, normalizeCategoryName(name))));
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------------------
// Orçamento (status no mês) — leitura simples para a resposta da API
// ---------------------------------------------------------------------------

export type BudgetStatus = 'ok' | 'warning' | 'exceeded';

export interface BudgetSnapshot {
  categoryId: string;
  categoryName: string;
  spentCents: number;
  limitCents: number;
  status: BudgetStatus;
}

export function budgetStatusFor(spentCents: number, limitCents: number, warnThresholdPct: number): BudgetStatus {
  if (spentCents >= limitCents) return 'exceeded';
  if (spentCents * 100 >= limitCents * warnThresholdPct) return 'warning';
  return 'ok';
}

/**
 * Orçamentos efetivos do mês (linha do mês, senão a padrão `month IS NULL`)
 * com o gasto do mês (despesas não excluídas da categoria e subcategorias
 * diretas; transferências nunca contam). `categoryId` restringe a uma só.
 */
export async function getBudgetSnapshots(
  ctx: WalletContext,
  monthStart: string,
  monthEnd: string,
  categoryId?: string,
): Promise<BudgetSnapshot[]> {
  const rows = await ctx.db
    .select({
      categoryId: budgets.categoryId,
      categoryName: categories.name,
      limitCents: budgets.limitCents,
      warnThresholdPct: budgets.warnThresholdPct,
      month: budgets.month,
    })
    .from(budgets)
    .innerJoin(categories, and(eq(categories.id, budgets.categoryId), eq(categories.walletId, budgets.walletId)))
    .where(
      and(
        eq(budgets.walletId, ctx.walletId),
        or(eq(budgets.month, monthStart), isNull(budgets.month)),
        categoryId ? eq(budgets.categoryId, categoryId) : undefined,
      ),
    );

  // Linha do mês tem precedência sobre a padrão.
  const effective = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const current = effective.get(r.categoryId);
    if (!current || (current.month === null && r.month !== null)) effective.set(r.categoryId, r);
  }
  if (effective.size === 0) return [];

  const ids = [...effective.keys()];
  const spentRows = await ctx.db
    .select({
      rootId: sql<string>`coalesce(${categories.parentId}, ${categories.id})`,
      total: sql<string>`coalesce(sum(${transactions.amountCents}), 0)`,
    })
    .from(transactions)
    .innerJoin(categories, and(eq(categories.id, transactions.categoryId), eq(categories.walletId, transactions.walletId)))
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.type, 'expense'),
        isNull(transactions.deletedAt),
        gte(transactions.occurredOn, monthStart),
        lte(transactions.occurredOn, monthEnd),
        or(inArray(categories.id, ids), inArray(categories.parentId, ids)),
      ),
    )
    .groupBy(sql`coalesce(${categories.parentId}, ${categories.id})`);

  const spentBy = new Map(spentRows.map((r) => [r.rootId, Number(r.total)]));
  return [...effective.values()].map((b) => {
    const spentCents = spentBy.get(b.categoryId) ?? 0;
    return {
      categoryId: b.categoryId,
      categoryName: b.categoryName,
      spentCents,
      limitCents: b.limitCents,
      status: budgetStatusFor(spentCents, b.limitCents, b.warnThresholdPct),
    };
  });
}

// ---------------------------------------------------------------------------
// Resumo
// ---------------------------------------------------------------------------

export interface SummaryGroupCategory {
  categoryId: string | null;
  categoryName: string | null;
  type: 'expense' | 'income';
  totalCents: number;
  count: number;
}

export interface SummaryGroupMonth {
  month: string;
  incomeCents: number;
  expenseCents: number;
}

export interface ApiSummary {
  incomeCents: number;
  expenseCents: number;
  transactionCount: number;
  byCategory?: SummaryGroupCategory[];
  byMonth?: SummaryGroupMonth[];
  pendingBillsCents: number;
  pendingBillsCount: number;
  overdueBillsCents: number;
  overdueBillsCount: number;
  /** Parcelas futuras de dívidas ainda não materializadas (ver `dal/debts.ts`). */
  projectedBillsCents: number;
  projectedBillsCount: number;
}

/**
 * Totais do período (transferências excluídas) + agrupamento + contas a
 * pagar pendentes vencendo no período (`pending_bills_cents`) e vencidas
 * até hoje (`overdue_bills_cents`).
 */
export async function getApiSummary(
  ctx: WalletContext,
  params: { from: string; to: string; groupBy: 'category' | 'month'; today: string },
): Promise<ApiSummary> {
  const base = and(
    eq(transactions.walletId, ctx.walletId),
    isNull(transactions.deletedAt),
    inArray(transactions.type, ['expense', 'income']),
    gte(transactions.occurredOn, params.from),
    lte(transactions.occurredOn, params.to),
  );

  const [totals] = await ctx.db
    .select({
      income: sql<string>`coalesce(sum(case when ${transactions.type} = 'income' then ${transactions.amountCents} end), 0)`,
      expense: sql<string>`coalesce(sum(case when ${transactions.type} = 'expense' then ${transactions.amountCents} end), 0)`,
      count: sql<number>`count(*)::int`,
    })
    .from(transactions)
    .where(base);

  const summary: ApiSummary = {
    incomeCents: Number(totals?.income ?? 0),
    expenseCents: Number(totals?.expense ?? 0),
    transactionCount: Number(totals?.count ?? 0),
    pendingBillsCents: 0,
    pendingBillsCount: 0,
    overdueBillsCents: 0,
    overdueBillsCount: 0,
    projectedBillsCents: 0,
    projectedBillsCount: 0,
  };

  if (params.groupBy === 'category') {
    const rows = await ctx.db
      .select({
        categoryId: transactions.categoryId,
        categoryName: categories.name,
        type: transactions.type,
        total: sql<string>`sum(${transactions.amountCents})`,
        count: sql<number>`count(*)::int`,
      })
      .from(transactions)
      .leftJoin(categories, and(eq(categories.id, transactions.categoryId), eq(categories.walletId, transactions.walletId)))
      .where(base)
      .groupBy(transactions.categoryId, categories.name, transactions.type)
      .orderBy(desc(sql`sum(${transactions.amountCents})`));
    summary.byCategory = rows.map((r) => ({
      categoryId: r.categoryId,
      categoryName: r.categoryName,
      type: r.type === 'income' ? 'income' : 'expense',
      totalCents: Number(r.total),
      count: Number(r.count),
    }));
  } else {
    const monthExpr = sql<string>`to_char(${transactions.occurredOn}, 'YYYY-MM')`;
    const rows = await ctx.db
      .select({
        month: monthExpr,
        income: sql<string>`coalesce(sum(case when ${transactions.type} = 'income' then ${transactions.amountCents} end), 0)`,
        expense: sql<string>`coalesce(sum(case when ${transactions.type} = 'expense' then ${transactions.amountCents} end), 0)`,
      })
      .from(transactions)
      .where(base)
      .groupBy(monthExpr)
      .orderBy(asc(monthExpr));
    summary.byMonth = rows.map((r) => ({
      month: r.month,
      incomeCents: Number(r.income),
      expenseCents: Number(r.expense),
    }));
  }

  // Contas a pagar (dono único: `dal/bills.ts`) — não duplicar a query aqui.
  const billTotals = await getBillTotals(ctx, { from: params.from, to: params.to, today: params.today });
  summary.pendingBillsCents = billTotals.pendingCents;
  summary.pendingBillsCount = billTotals.pendingCount;
  summary.overdueBillsCents = billTotals.overdueCents;
  summary.overdueBillsCount = billTotals.overdueCount;

  // Parcelas futuras de dívidas que ainda não viraram `bills` reais — uma
  // por mês, dentro de [from, to]; a parcela já acionável está em `bills`
  // (getBillTotals acima) e não entra aqui de novo.
  const projected = await listProjectedInstallments(ctx, { dueUntil: params.to });
  const projectedInRange = projected.filter((p) => p.dueDate >= params.from && p.dueDate <= params.to);
  summary.projectedBillsCents = projectedInRange.reduce((sum, p) => sum + p.amountCents, 0);
  summary.projectedBillsCount = projectedInRange.length;

  return summary;
}

// Contas a pagar: implementação única em `dal/bills.ts` (T3.6) — as rotas
// `/api/v1/pendencias` e `/api/v1/bills*` importam de lá diretamente.
