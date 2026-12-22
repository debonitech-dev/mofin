import 'server-only';
import { addMonths, differenceInCalendarMonths, format, getMonth, lastDayOfMonth, parseISO, setDate } from 'date-fns';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { todayInTz } from '@/lib/dates';
import { bills, budgets, categories, debts, goals, importRows, recurringRules, transactions } from '@/server/db/schema';
import { normalizeCategoryName } from '@/server/db/seed/categories';
import type { WalletContext } from './context';

/**
 * CRUD de dívidas (financiamento/empréstimo — "meta ao contrário": abate até
 * zerar). Saldo devedor NUNCA é armazenado: é sempre
 * `total_amount_cents − soma dos lançamentos de despesa` na categoria
 * dedicada da dívida — os pagamentos são lançamentos normais (pagar a conta
 * a pagar mensal gerada aqui, ou lançar manualmente na categoria, têm o
 * mesmo efeito). A continuação da série (gerar a próxima parcela com valor
 * recalculado ao pagar a atual) vive em `dal/bills.ts` `markBillStatus`, que
 * chama `installmentAmountFor`/`nextDebtDueDate` daqui.
 */

export type Debt = typeof debts.$inferSelect;
export type DebtAmortizationMode = Debt['amortizationMode'];

/**
 * Erro de validação de campo específico de dívida, com o código HTTP que a
 * rota deve usar — distingue de `Error` genérico (hoje mapeado para
 * `422 invalid_debt`) para `first_due_date` poder responder
 * `400 invalid_request`/`400 invalid_date`/`409 invalid_transition`.
 */
export class DebtFieldError extends Error {
  constructor(
    public readonly code: 'invalid_request' | 'invalid_date' | 'invalid_transition',
    message: string,
  ) {
    super(message);
  }
}

export interface DebtWithProgress extends Debt {
  categoryName: string;
  /** Soma dos lançamentos de despesa (menos receita) na categoria da dívida. */
  paidAmountCents: number;
  remainingCents: number;
  percentPaid: number;
  /** Parcela pendente atual (null = dívida quitada ou sem conta gerada ainda). */
  nextDueDate: string | null;
  nextAmountCents: number | null;
  /**
   * `false` quando `nextDueDate` vem só de `first_due_date` no futuro, sem
   * conta a pagar real ainda gerada (regra 3/4) — usado por
   * `listProjectedInstallments` para saber se o primeiro item do
   * cronograma já está em `bills` (pula) ou ainda precisa ser projetado.
   */
  nextInstallmentMaterialized: boolean;
  /** Projeção simulando o plano mês a mês a partir da parcela pendente. */
  projectedPayoffDate: string | null;
  remainingInstallments: number | null;
}

export interface NewDebtInput {
  name: string;
  totalAmountCents: number;
  /** Exatamente um dos dois — o outro é calculado (mesma dualidade de `goals`). */
  targetDate?: string | null;
  monthlyAmountCents?: number | null;
  /** Meses (1-12) com parcela reforçada. */
  boostMonths?: number[] | null;
  boostAmountCents?: number | null;
  dueDay: number;
  accountId?: string | null;
  /** Opcional: dívida com início no futuro (ver `DebtFieldError` para as regras de validação). */
  firstDueDate?: string | null;
}

export interface DebtPatch {
  name?: string;
  /** Mudar um recalcula o outro a partir do saldo devedor atual; informar os dois é erro. */
  targetDate?: string | null;
  monthlyAmountCents?: number | null;
  boostMonths?: number[] | null;
  boostAmountCents?: number | null;
  dueDay?: number;
  accountId?: string | null;
  /** Só pode ser alterado enquanto nenhum pagamento foi lançado (ver `DebtFieldError`). */
  firstDueDate?: string | null;
}

function validateName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 60) throw new Error('Nome inválido.');
  return trimmed;
}

function validateBoost(input: {
  boostMonths?: number[] | null;
  boostAmountCents?: number | null;
}): { boostMonths: number[] | null; boostAmountCents: number | null } {
  const boostMonths = (input.boostMonths ?? []).filter((m, i, arr) => arr.indexOf(m) === i);
  for (const m of boostMonths) {
    if (!Number.isInteger(m) || m < 1 || m > 12) throw new Error('Mês reforçado inválido.');
  }
  if (boostMonths.length > 0) {
    if (!Number.isSafeInteger(input.boostAmountCents) || (input.boostAmountCents ?? 0) <= 0) {
      throw new Error('Informe o valor do mês reforçado.');
    }
    return { boostMonths, boostAmountCents: input.boostAmountCents! };
  }
  return { boostMonths: null, boostAmountCents: null };
}

function monthsUntil(targetDate: string, anchor: string): number {
  const months = differenceInCalendarMonths(parseISO(targetDate), parseISO(anchor));
  return Math.max(1, months);
}

/** Parcela fixa necessária para zerar `remainingCents` entre `anchor` (hoje ou `first_due_date`) e `targetDate` (modo "por prazo"). */
function monthlyContributionFor(remainingCents: number, targetDate: string, anchor: string): number {
  return Math.max(1, Math.ceil(remainingCents / monthsUntil(targetDate, anchor)));
}

/**
 * Resolve o plano (prazo OU valor mensal, nunca os dois) a partir do saldo
 * ainda em aberto. Usada tanto na criação (`remainingCents = totalAmountCents`)
 * quanto na edição (`remainingCents = total − pago`). `anchor` é hoje, exceto
 * quando a dívida tem `first_due_date` no futuro (regra 7: a parcela mensal
 * do modo "por prazo" é calculada entre `first_due_date` e `target_date`).
 */
function resolvePlan(
  plan: { targetDate?: string | null; monthlyAmountCents?: number | null },
  remainingCents: number,
  anchor: string,
): { targetDate: string | null; monthlyAmountCents: number } {
  const hasTargetDate = plan.targetDate !== undefined && plan.targetDate !== null;
  const hasMonthly = plan.monthlyAmountCents !== undefined && plan.monthlyAmountCents !== null;
  if (hasTargetDate && hasMonthly) {
    throw new Error('Escolha prazo OU parcela mensal fixa, não os dois.');
  }
  if (hasMonthly) {
    if (!Number.isSafeInteger(plan.monthlyAmountCents) || plan.monthlyAmountCents! <= 0) {
      throw new Error('A parcela mensal precisa ser maior que zero.');
    }
    return { targetDate: null, monthlyAmountCents: plan.monthlyAmountCents! };
  }
  if (hasTargetDate) {
    if (anchor >= plan.targetDate!) {
      throw new DebtFieldError('invalid_request', 'target_date precisa ser depois de first_due_date.');
    }
    return {
      targetDate: plan.targetDate!,
      monthlyAmountCents: monthlyContributionFor(remainingCents, plan.targetDate!, anchor),
    };
  }
  throw new Error('Escolha um prazo ou uma parcela mensal fixa.');
}

/**
 * Valida `first_due_date` (regra 2): dia precisa bater com `dueDay` (aceita
 * clamp de fim de mês) e a data não pode estar no passado. `null`/`undefined`
 * é válido (comportamento padrão). Lança `DebtFieldError` com o código certo
 * para a rota mapear em `400 invalid_request`/`400 invalid_date`.
 */
function validateFirstDueDate(firstDueDate: string | null | undefined, dueDay: number): string | null {
  if (firstDueDate === undefined || firstDueDate === null) return null;
  const todayIsoValue = format(todayInTz(), 'yyyy-MM-dd');
  if (firstDueDate < todayIsoValue) {
    throw new DebtFieldError('invalid_date', 'first_due_date não pode estar no passado.');
  }
  const expected = dueDateInMonth(parseISO(firstDueDate), dueDay);
  if (expected !== firstDueDate) {
    throw new DebtFieldError(
      'invalid_request',
      `first_due_date (dia ${Number(firstDueDate.slice(8, 10))}) não bate com due_day (${dueDay}).`,
    );
  }
  return firstDueDate;
}

// ---------------------------------------------------------------------------
// Datas e valor da parcela (puras — sem acesso a banco; usadas também por
// `dal/bills.ts` ao gerar a próxima parcela ao pagar a atual).
// ---------------------------------------------------------------------------

function dueDateInMonth(monthAnchor: Date, dueDay: number): string {
  const last = lastDayOfMonth(monthAnchor).getDate();
  return format(setDate(monthAnchor, Math.min(dueDay, last)), 'yyyy-MM-dd');
}

/** Primeiro vencimento: o próximo `dueDay` a partir de hoje (hoje mesmo se ainda não passou). */
export function firstDebtDueDate(dueDay: number): string {
  const today = todayInTz();
  const thisMonth = dueDateInMonth(today, dueDay);
  const todayIso = format(today, 'yyyy-MM-dd');
  return thisMonth >= todayIso ? thisMonth : dueDateInMonth(addMonths(today, 1), dueDay);
}

/** Próximo vencimento mensal a partir de um vencimento anterior. */
export function nextDebtDueDate(previousDueDate: string, dueDay: number): string {
  return dueDateInMonth(addMonths(parseISO(previousDueDate), 1), dueDay);
}

/** Valor do plano para o mês do vencimento informado (reforçado ou normal) — ainda sem o clamp ao saldo. */
export function planAmountFor(
  debt: Pick<Debt, 'monthlyAmountCents' | 'boostMonths' | 'boostAmountCents'>,
  dueDate: string,
): number {
  const month = getMonth(parseISO(dueDate)) + 1;
  if (debt.boostMonths?.includes(month) && debt.boostAmountCents) return debt.boostAmountCents;
  return debt.monthlyAmountCents;
}

/**
 * Valor da parcela de `dueDate`, dado o saldo devedor ANTES dela — nunca
 * maior que o saldo (é esse clamp que faz o prazo encurtar sozinho quando o
 * usuário paga a mais, modo `reduce_term`).
 */
export function installmentAmountFor(
  debt: Pick<Debt, 'monthlyAmountCents' | 'boostMonths' | 'boostAmountCents'>,
  dueDate: string,
  remainingBeforeCents: number,
): number {
  return Math.max(1, Math.min(remainingBeforeCents, planAmountFor(debt, dueDate)));
}

/** Simula o plano mês a mês a partir de `fromDueDate` até o saldo zerar (cada parcela: vencimento + valor). */
export function simulateInstallments(
  debt: Pick<Debt, 'monthlyAmountCents' | 'boostMonths' | 'boostAmountCents' | 'dueDay'>,
  remainingCents: number,
  fromDueDate: string,
  cap = 1200,
): { dueDate: string; amountCents: number }[] {
  const out: { dueDate: string; amountCents: number }[] = [];
  let remaining = remainingCents;
  let dueDate = fromDueDate;
  // Teto de segurança (100 anos de parcelas mensais) — nunca deveria ser atingido.
  while (remaining > 0 && out.length < cap) {
    const amountCents = installmentAmountFor(debt, dueDate, remaining);
    out.push({ dueDate, amountCents });
    remaining -= amountCents;
    if (remaining <= 0) break;
    dueDate = nextDebtDueDate(dueDate, debt.dueDay);
  }
  return out;
}

/** Simula o plano mês a mês a partir de `fromDueDate` até o saldo zerar. */
function projectPayoff(
  debt: Pick<Debt, 'monthlyAmountCents' | 'boostMonths' | 'boostAmountCents' | 'dueDay'>,
  remainingCents: number,
  fromDueDate: string,
): { payoffDate: string; installmentsRemaining: number } {
  const schedule = simulateInstallments(debt, remainingCents, fromDueDate);
  const last = schedule[schedule.length - 1];
  return { payoffDate: last?.dueDate ?? fromDueDate, installmentsRemaining: schedule.length };
}

// ---------------------------------------------------------------------------
// Categoria dedicada (mesmo padrão de `dal/goals.ts`)
// ---------------------------------------------------------------------------

async function ensureDebtsParentCategory(ctx: WalletContext): Promise<string> {
  const normalized = normalizeCategoryName('Dívidas');
  const [existing] = await ctx.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.kind, 'expense'), eq(categories.nameNormalized, normalized)))
    .limit(1);
  if (existing) return existing.id;

  const [row] = await ctx.db
    .insert(categories)
    .values({ walletId: ctx.walletId, name: 'Dívidas', nameNormalized: normalized, kind: 'expense', isSystem: true })
    .returning({ id: categories.id });
  return row!.id;
}

/** Categoria com `normalized` está arquivada e sem dívida/meta ativa usando-a? Então pode ser reaproveitada. */
async function findReusableArchivedCategory(ctx: WalletContext, normalized: string): Promise<string | null> {
  const [existing] = await ctx.db
    .select({ id: categories.id, archivedAt: categories.archivedAt })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.kind, 'expense'), eq(categories.nameNormalized, normalized)))
    .limit(1);
  if (!existing?.archivedAt) return null;

  const [usedByDebt] = await ctx.db
    .select({ id: debts.id })
    .from(debts)
    .where(and(eq(debts.walletId, ctx.walletId), eq(debts.categoryId, existing.id), isNull(debts.archivedAt)))
    .limit(1);
  if (usedByDebt) return null;
  const [usedByGoal] = await ctx.db
    .select({ id: goals.id })
    .from(goals)
    .where(and(eq(goals.walletId, ctx.walletId), eq(goals.categoryId, existing.id), isNull(goals.archivedAt)))
    .limit(1);
  if (usedByGoal) return null;

  return existing.id;
}

async function createDebtCategory(ctx: WalletContext, debtName: string): Promise<string> {
  const parentId = await ensureDebtsParentCategory(ctx);

  // Dívida/meta anterior com o mesmo nome foi excluída (force=true) ou
  // arquivada: reaproveita a categoria em vez de nascer numerada "(2)", "(3)".
  const normalizedName = normalizeCategoryName(debtName);
  const reusable = await findReusableArchivedCategory(ctx, normalizedName);
  if (reusable) {
    // O nome exibido vira o da dívida atual — a categoria antiga pode ter
    // ficado com um nome digitado errado (ex.: espaço duplo) na época.
    await ctx.db
      .update(categories)
      .set({ archivedAt: null, parentId, name: debtName, nameNormalized: normalizedName })
      .where(eq(categories.id, reusable));
    return reusable;
  }

  let name = debtName;
  let normalized = normalizeCategoryName(name);
  for (let suffix = 2; ; suffix += 1) {
    const [duplicate] = await ctx.db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.walletId, ctx.walletId), eq(categories.kind, 'expense'), eq(categories.nameNormalized, normalized)))
      .limit(1);
    if (!duplicate) break;
    name = `${debtName} (${suffix})`;
    normalized = normalizeCategoryName(name);
  }

  const [row] = await ctx.db
    .insert(categories)
    .values({ walletId: ctx.walletId, name, nameNormalized: normalized, kind: 'expense', parentId, isSystem: true })
    .returning({ id: categories.id });
  return row!.id;
}

// ---------------------------------------------------------------------------
// Progresso e consulta
// ---------------------------------------------------------------------------

async function sumPaidByCategory(ctx: WalletContext, categoryIds: string[]): Promise<Map<string, number>> {
  const sums = new Map<string, number>();
  if (categoryIds.length === 0) return sums;

  const rows = await ctx.db
    .select({ categoryId: transactions.categoryId, type: transactions.type, amountCents: transactions.amountCents })
    .from(transactions)
    .where(
      and(eq(transactions.walletId, ctx.walletId), isNull(transactions.deletedAt), inArray(transactions.categoryId, categoryIds)),
    );
  for (const r of rows) {
    if (!r.categoryId) continue;
    const delta = r.type === 'income' ? -r.amountCents : r.type === 'expense' ? r.amountCents : 0;
    sums.set(r.categoryId, (sums.get(r.categoryId) ?? 0) + delta);
  }
  return sums;
}

async function pendingDebtBills(ctx: WalletContext, debtIds: string[]): Promise<Map<string, { dueDate: string; amountCents: number }>> {
  const out = new Map<string, { dueDate: string; amountCents: number }>();
  if (debtIds.length === 0) return out;

  const rows = await ctx.db
    .select({ debtId: bills.debtId, dueDate: bills.dueDate, amountCents: bills.amountCents })
    .from(bills)
    .where(and(eq(bills.walletId, ctx.walletId), eq(bills.status, 'pending'), inArray(bills.debtId, debtIds)));
  for (const r of rows) {
    if (r.debtId) out.set(r.debtId, { dueDate: r.dueDate, amountCents: r.amountCents });
  }
  return out;
}

/** Parcela pendente desta dívida, se houver (usada pela rota de pagamentos). */
export async function getPendingDebtBill(ctx: WalletContext, debtId: string): Promise<{ id: string; dueDate: string; amountCents: number } | null> {
  const [row] = await ctx.db
    .select({ id: bills.id, dueDate: bills.dueDate, amountCents: bills.amountCents })
    .from(bills)
    .where(and(eq(bills.walletId, ctx.walletId), eq(bills.debtId, debtId), eq(bills.status, 'pending')))
    .limit(1);
  return row ?? null;
}

/**
 * Recalcula o saldo e marca a dívida como quitada se zerou — para o caminho
 * de pagamento sem conta pendente (ex.: pagamento extra após a dívida já
 * sem parcela gerada). Não mexe em `bills`.
 */
export async function recomputeDebtStatus(ctx: WalletContext, debtId: string): Promise<void> {
  const [debt] = await ctx.db.select().from(debts).where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, debtId))).limit(1);
  if (!debt) return;
  const paid = await sumPaidByCategory(ctx, [debt.categoryId]);
  const remaining = Math.max(0, debt.totalAmountCents - (paid.get(debt.categoryId) ?? 0));
  if (remaining <= 0 && debt.status !== 'paid_off') {
    await ctx.db.update(debts).set({ status: 'paid_off' }).where(eq(debts.id, debtId));
  }
}

function withProgress(
  debt: Debt,
  categoryName: string,
  paidAmountCents: number,
  pendingBill: { dueDate: string; amountCents: number } | undefined,
): DebtWithProgress {
  const remainingCents = Math.max(0, debt.totalAmountCents - paidAmountCents);
  const ratio = debt.totalAmountCents > 0 ? (paidAmountCents / debt.totalAmountCents) * 100 : 0;
  // Sem bill ainda (dívida com início futuro, regra 3), mas nenhum pagamento
  // lançado: `next_installment`/projeção usam `first_due_date` (regra 5) —
  // a parcela segue existindo "no papel", só não é uma conta a pagar real.
  const nextDue = pendingBill ?? (paidAmountCents === 0 && debt.firstDueDate ? { dueDate: debt.firstDueDate, amountCents: installmentAmountFor(debt, debt.firstDueDate, remainingCents) } : undefined);
  const projection = remainingCents > 0 && nextDue ? projectPayoff(debt, remainingCents, nextDue.dueDate) : null;

  return {
    ...debt,
    categoryName,
    paidAmountCents,
    remainingCents,
    percentPaid: Math.max(0, Math.min(100, Math.round(ratio))),
    nextDueDate: nextDue?.dueDate ?? null,
    nextAmountCents: nextDue?.amountCents ?? null,
    nextInstallmentMaterialized: pendingBill !== undefined,
    projectedPayoffDate: projection?.payoffDate ?? null,
    remainingInstallments: projection?.installmentsRemaining ?? null,
  };
}

/**
 * Materializa a primeira parcela de uma dívida com início futuro (regra 3)
 * quando `first_due_date` chega: cria a `bills` pendente agora, do mesmo
 * jeito que `createDebt` faria se a data já tivesse chegado na criação.
 * Idempotente na prática: só roda quando `pendingDebtBills` não encontrou
 * nenhuma bill pendente para a dívida.
 */
async function materializeIfDue(
  ctx: WalletContext,
  debt: Debt,
  paidAmountCents: number,
): Promise<{ dueDate: string; amountCents: number } | undefined> {
  if (debt.status !== 'active' || !debt.firstDueDate) return undefined;
  const remainingCents = Math.max(0, debt.totalAmountCents - paidAmountCents);
  if (remainingCents <= 0) return undefined;
  const todayIsoValue = format(todayInTz(), 'yyyy-MM-dd');
  if (debt.firstDueDate > todayIsoValue) return undefined;

  const amountCents = installmentAmountFor(debt, debt.firstDueDate, remainingCents);
  await ctx.db.insert(bills).values({
    walletId: ctx.walletId,
    createdByUserId: ctx.userId,
    description: `Parcela: ${debt.name}`,
    amountCents,
    dueDate: debt.firstDueDate,
    categoryId: debt.categoryId,
    accountId: debt.accountId,
    debtId: debt.id,
  });
  return { dueDate: debt.firstDueDate, amountCents };
}

export async function listDebts(ctx: WalletContext, options: { includeArchived?: boolean } = {}): Promise<DebtWithProgress[]> {
  const where = options.includeArchived
    ? eq(debts.walletId, ctx.walletId)
    : and(eq(debts.walletId, ctx.walletId), isNull(debts.archivedAt));

  const rows = await ctx.db
    .select({ debt: debts, categoryName: categories.name })
    .from(debts)
    .innerJoin(categories, eq(categories.id, debts.categoryId))
    .where(where)
    .orderBy(asc(debts.name));
  if (rows.length === 0) return [];

  const [paid, pending] = await Promise.all([
    sumPaidByCategory(ctx, rows.map((r) => r.debt.categoryId)),
    pendingDebtBills(ctx, rows.map((r) => r.debt.id)),
  ]);

  await Promise.all(
    rows.map(async (r) => {
      if (pending.has(r.debt.id)) return;
      const materialized = await materializeIfDue(ctx, r.debt, paid.get(r.debt.categoryId) ?? 0);
      if (materialized) pending.set(r.debt.id, materialized);
    }),
  );

  return rows.map((r) => withProgress(r.debt, r.categoryName, paid.get(r.debt.categoryId) ?? 0, pending.get(r.debt.id)));
}

export interface ProjectedInstallment {
  debtId: string;
  name: string;
  categoryId: string;
  categoryName: string;
  accountId: string | null;
  dueDate: string;
  amountCents: number;
}

/**
 * Parcelas futuras da dívida AINDA NÃO materializadas em `bills` (a parcela
 * pendente atual já aparece lá normalmente) — projetadas no servidor a
 * partir do saldo restante, plano e meses reforçados, nunca criadas como
 * conta a pagar de verdade. Usado só por `/api/v1/pendencias`, que marca
 * cada item com `projected: true`. Sem `dueUntil`, limita a 24 parcelas
 * (2 anos) para não gerar uma lista enorme de dívidas de prazo muito longo.
 */
export async function listProjectedInstallments(ctx: WalletContext, options: { dueUntil?: string } = {}): Promise<ProjectedInstallment[]> {
  const activeDebts = await listDebts(ctx);
  const out: ProjectedInstallment[] = [];

  for (const debt of activeDebts) {
    if (debt.status !== 'active' || debt.nextDueDate === null || debt.remainingCents <= 0) continue;

    const schedule = simulateInstallments(debt, debt.remainingCents, debt.nextDueDate, 25);
    // schedule[0] normalmente já é a parcela pendente, materializada em
    // `bills` — só as seguintes são "projetadas". Exceção: dívida com
    // `first_due_date` no futuro ainda não materializada (regra 3/4) — aí
    // schedule[0] também é só projeção, nenhuma bill real existe ainda.
    const unmaterialized = debt.nextInstallmentMaterialized ? schedule.slice(1) : schedule;
    for (const installment of unmaterialized) {
      if (options.dueUntil !== undefined && installment.dueDate > options.dueUntil) break;
      out.push({
        debtId: debt.id,
        name: debt.name,
        categoryId: debt.categoryId,
        categoryName: debt.categoryName,
        accountId: debt.accountId,
        dueDate: installment.dueDate,
        amountCents: installment.amountCents,
      });
    }
  }
  return out;
}

export async function getDebt(ctx: WalletContext, debtId: string): Promise<DebtWithProgress | null> {
  const [row] = await ctx.db
    .select({ debt: debts, categoryName: categories.name })
    .from(debts)
    .innerJoin(categories, eq(categories.id, debts.categoryId))
    .where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, debtId)))
    .limit(1);
  if (!row) return null;

  const [paid, pending] = await Promise.all([
    sumPaidByCategory(ctx, [row.debt.categoryId]),
    pendingDebtBills(ctx, [row.debt.id]),
  ]);
  let pendingBill = pending.get(row.debt.id);
  if (!pendingBill) {
    pendingBill = await materializeIfDue(ctx, row.debt, paid.get(row.debt.categoryId) ?? 0);
  }
  return withProgress(row.debt, row.categoryName, paid.get(row.debt.categoryId) ?? 0, pendingBill);
}

// ---------------------------------------------------------------------------
// Criação, edição e arquivamento
// ---------------------------------------------------------------------------

export async function createDebt(ctx: WalletContext, input: NewDebtInput): Promise<Debt> {
  if (!Number.isSafeInteger(input.totalAmountCents) || input.totalAmountCents <= 0) {
    throw new Error('O valor total da dívida precisa ser maior que zero.');
  }
  if (!Number.isInteger(input.dueDay) || input.dueDay < 1 || input.dueDay > 31) {
    throw new Error('O dia de vencimento precisa estar entre 1 e 31.');
  }
  const name = validateName(input.name);
  const { boostMonths, boostAmountCents } = validateBoost(input);
  const firstDueDate = validateFirstDueDate(input.firstDueDate, input.dueDay);
  const todayIsoValue = format(todayInTz(), 'yyyy-MM-dd');
  const { targetDate, monthlyAmountCents } = resolvePlan(
    input,
    input.totalAmountCents,
    firstDueDate ?? todayIsoValue,
  );

  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const categoryId = await createDebtCategory(txCtx, name);

    const [row] = await tx
      .insert(debts)
      .values({
        walletId: ctx.walletId,
        name,
        totalAmountCents: input.totalAmountCents,
        monthlyAmountCents,
        targetDate,
        boostMonths,
        boostAmountCents,
        dueDay: input.dueDay,
        categoryId,
        accountId: input.accountId ?? null,
        firstDueDate,
      })
      .returning();
    if (!row) throw new Error('Falha ao criar a dívida.');

    // Sem `first_due_date` (ou já chegado): materializa a primeira parcela
    // normalmente. Com início no futuro, nenhuma bill real nasce agora — ela
    // só é criada quando a data chegar (regra 3), via `materializeIfDue` nas
    // leituras (`listDebts`/`getDebt`).
    const dueDate = firstDueDate ?? firstDebtDueDate(row.dueDay);
    const materializeNow = firstDueDate === null || firstDueDate <= todayIsoValue;
    if (materializeNow) {
      const amountCents = installmentAmountFor(row, dueDate, row.totalAmountCents);
      await tx.insert(bills).values({
        walletId: ctx.walletId,
        createdByUserId: ctx.userId,
        description: `Parcela: ${name}`,
        amountCents,
        dueDate,
        categoryId,
        accountId: row.accountId,
        debtId: row.id,
      });
    }

    return row;
  });
}

export async function updateDebt(ctx: WalletContext, debtId: string, patch: DebtPatch): Promise<Debt> {
  if (patch.dueDay !== undefined && (!Number.isInteger(patch.dueDay) || patch.dueDay < 1 || patch.dueDay > 31)) {
    throw new Error('O dia de vencimento precisa estar entre 1 e 31.');
  }

  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const [current] = await tx
      .select()
      .from(debts)
      .where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, debtId), isNull(debts.archivedAt)))
      .for('update')
      .limit(1);
    if (!current) throw new Error('Dívida não encontrada.');

    const paidBefore = await sumPaidByCategory(txCtx, [current.categoryId]);
    const paidAmountCents = paidBefore.get(current.categoryId) ?? 0;
    const remaining = Math.max(0, current.totalAmountCents - paidAmountCents);

    // Regra 8: só pode mudar `first_due_date` enquanto nenhum pagamento foi lançado.
    if (patch.firstDueDate !== undefined && paidAmountCents > 0) {
      throw new DebtFieldError('invalid_transition', 'first_due_date não pode ser alterado após o primeiro pagamento.');
    }
    const dueDayForValidation = patch.dueDay ?? current.dueDay;
    const firstDueDate =
      patch.firstDueDate !== undefined ? validateFirstDueDate(patch.firstDueDate, dueDayForValidation) : current.firstDueDate;

    const planTouched = patch.targetDate !== undefined || patch.monthlyAmountCents !== undefined;
    const todayIsoValue = format(todayInTz(), 'yyyy-MM-dd');
    const { targetDate, monthlyAmountCents } = planTouched
      ? resolvePlan(patch, remaining, firstDueDate ?? todayIsoValue)
      : { targetDate: current.targetDate, monthlyAmountCents: current.monthlyAmountCents };

    const { boostMonths, boostAmountCents } = validateBoost({
      boostMonths: patch.boostMonths !== undefined ? patch.boostMonths : current.boostMonths,
      boostAmountCents: patch.boostAmountCents !== undefined ? patch.boostAmountCents : current.boostAmountCents,
    });

    const values: Partial<typeof debts.$inferInsert> = {
      monthlyAmountCents,
      targetDate,
      dueDay: patch.dueDay ?? current.dueDay,
      boostMonths,
      boostAmountCents,
      firstDueDate,
    };
    if (patch.name !== undefined) values.name = validateName(patch.name);
    if (patch.accountId !== undefined) values.accountId = patch.accountId;

    const [row] = await tx.update(debts).set(values).where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, debtId))).returning();
    if (!row) throw new Error('Dívida não encontrada.');

    // Recalcula a parcela pendente (se houver) com o plano novo — o valor pago
    // nunca muda, só o que falta vencer. Sem pagamento algum (verificado acima),
    // uma bill pendente aqui só pode ser a primeira parcela — por isso é seguro
    // reposicioná-la para o novo `first_due_date` também.
    const [pendingBill] = await tx
      .select({ id: bills.id, dueDate: bills.dueDate })
      .from(bills)
      .where(and(eq(bills.walletId, ctx.walletId), eq(bills.debtId, debtId), eq(bills.status, 'pending')))
      .limit(1);
    if (pendingBill) {
      const adjustedDueDate =
        patch.firstDueDate !== undefined && firstDueDate
          ? firstDueDate
          : patch.dueDay !== undefined
            ? dueDateInMonth(parseISO(pendingBill.dueDate), row.dueDay)
            : pendingBill.dueDate;
      const amountCents = installmentAmountFor(row, adjustedDueDate, remaining);
      // accountId sempre sincronizado com o da dívida — a parcela pendente
      // nunca fica com uma cópia desatualizada de quando foi gerada.
      await tx.update(bills).set({ amountCents, dueDate: adjustedDueDate, accountId: row.accountId }).where(eq(bills.id, pendingBill.id));
    }

    return row;
  });
}

export type HardDeleteResult = { ok: true } | { ok: false; linkedCount: number };

/**
 * Exclui de verdade a categoria dedicada se não tiver nenhuma outra
 * referência (orçamento, regra recorrente, sugestão de importação) — nunca
 * fica órfã sem uso. Com referência, arquiva (nunca falha a exclusão da
 * dívida/meta por causa da categoria).
 */
async function deleteOrArchiveCategory(ctx: WalletContext, categoryId: string): Promise<void> {
  const [usedByBudget] = await ctx.db.select({ id: budgets.id }).from(budgets).where(eq(budgets.categoryId, categoryId)).limit(1);
  const [usedByRule] = await ctx.db
    .select({ id: recurringRules.id })
    .from(recurringRules)
    .where(eq(recurringRules.categoryId, categoryId))
    .limit(1);
  const [usedByImport] = await ctx.db
    .select({ id: importRows.id })
    .from(importRows)
    .where(eq(importRows.suggestedCategoryId, categoryId))
    .limit(1);

  if (!usedByBudget && !usedByRule && !usedByImport) {
    await ctx.db.delete(categories).where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)));
  } else {
    await ctx.db
      .update(categories)
      .set({ archivedAt: new Date() })
      .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId), isNull(categories.archivedAt)));
  }
}

/**
 * Exclusão definitiva (`?force=true` na API). Recusa se houver pagamento
 * (lançamento) na categoria dedicada — excluir o histórico exige apagar os
 * lançamentos antes, um a um, nunca em cascata silenciosa. Sem pagamentos,
 * não pode haver conta "paga" vinculada (ela teria criado um lançamento), só
 * pendente/cancelada — remove a dívida e suas contas do banco; a categoria
 * dedicada é arquivada (nunca fica órfã, mas não é removida — pode ter sido
 * usada por `budgets`/`recurring_rules`).
 */
export async function hardDeleteDebt(ctx: WalletContext, debtId: string): Promise<HardDeleteResult> {
  return ctx.db.transaction(async (tx): Promise<HardDeleteResult> => {
    const [row] = await tx
      .select()
      .from(debts)
      .where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, debtId)))
      .for('update')
      .limit(1);
    if (!row) throw new Error('Dívida não encontrada.');

    const linkedRows = await tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.categoryId, row.categoryId), isNull(transactions.deletedAt)));
    if (linkedRows.length > 0) return { ok: false, linkedCount: linkedRows.length };

    await tx.delete(bills).where(and(eq(bills.walletId, ctx.walletId), eq(bills.debtId, debtId)));
    await tx.delete(debts).where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, debtId)));
    await deleteOrArchiveCategory({ ...ctx, db: tx }, row.categoryId);
    return { ok: true };
  });
}

/** Arquivamento soft — categoria e histórico de pagamentos continuam intactos. */
export async function archiveDebt(ctx: WalletContext, debtId: string): Promise<void> {
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(debts)
      .set({ archivedAt: new Date() })
      .where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, debtId), isNull(debts.archivedAt)))
      .returning();
    if (!row) throw new Error('Dívida não encontrada ou já arquivada.');

    await tx
      .update(bills)
      .set({ status: 'canceled' })
      .where(and(eq(bills.walletId, ctx.walletId), eq(bills.debtId, debtId), eq(bills.status, 'pending')));
    await tx.update(categories).set({ archivedAt: new Date() }).where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, row.categoryId)));
  });
}
