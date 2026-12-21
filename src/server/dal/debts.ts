import 'server-only';
import { addMonths, format, getMonth, lastDayOfMonth, parseISO, setDate } from 'date-fns';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { todayInTz } from '@/lib/dates';
import { bills, categories, debts, transactions } from '@/server/db/schema';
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

export interface DebtWithProgress extends Debt {
  categoryName: string;
  /** Soma dos lançamentos de despesa (menos receita) na categoria da dívida. */
  paidAmountCents: number;
  remainingCents: number;
  percentPaid: number;
  /** Parcela pendente atual (null = dívida quitada ou sem conta gerada ainda). */
  nextDueDate: string | null;
  nextAmountCents: number | null;
  /** Projeção simulando o plano mês a mês a partir da parcela pendente. */
  projectedPayoffDate: string | null;
  remainingInstallments: number | null;
}

export interface NewDebtInput {
  name: string;
  totalAmountCents: number;
  monthlyAmountCents: number;
  /** Meses (1-12) com parcela reforçada. */
  boostMonths?: number[] | null;
  boostAmountCents?: number | null;
  dueDay: number;
  accountId?: string | null;
}

export interface DebtPatch {
  name?: string;
  monthlyAmountCents?: number;
  boostMonths?: number[] | null;
  boostAmountCents?: number | null;
  dueDay?: number;
  accountId?: string | null;
}

function validateName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 60) throw new Error('Nome inválido.');
  return trimmed;
}

function validatePlan(input: {
  totalAmountCents: number;
  monthlyAmountCents: number;
  dueDay: number;
  boostMonths?: number[] | null;
  boostAmountCents?: number | null;
}): { boostMonths: number[] | null; boostAmountCents: number | null } {
  if (!Number.isSafeInteger(input.totalAmountCents) || input.totalAmountCents <= 0) {
    throw new Error('O valor total da dívida precisa ser maior que zero.');
  }
  if (!Number.isSafeInteger(input.monthlyAmountCents) || input.monthlyAmountCents <= 0) {
    throw new Error('A parcela mensal precisa ser maior que zero.');
  }
  if (!Number.isInteger(input.dueDay) || input.dueDay < 1 || input.dueDay > 31) {
    throw new Error('O dia de vencimento precisa estar entre 1 e 31.');
  }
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

/** Simula o plano mês a mês a partir de `fromDueDate` até o saldo zerar. */
function projectPayoff(
  debt: Pick<Debt, 'monthlyAmountCents' | 'boostMonths' | 'boostAmountCents' | 'dueDay'>,
  remainingCents: number,
  fromDueDate: string,
): { payoffDate: string; installmentsRemaining: number } {
  let remaining = remainingCents;
  let dueDate = fromDueDate;
  let count = 0;
  // Teto de segurança (100 anos de parcelas mensais) — nunca deveria ser atingido.
  while (remaining > 0 && count < 1200) {
    remaining -= installmentAmountFor(debt, dueDate, remaining);
    count += 1;
    if (remaining <= 0) break;
    dueDate = nextDebtDueDate(dueDate, debt.dueDay);
  }
  return { payoffDate: dueDate, installmentsRemaining: count };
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

async function createDebtCategory(ctx: WalletContext, debtName: string): Promise<string> {
  const parentId = await ensureDebtsParentCategory(ctx);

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

function withProgress(
  debt: Debt,
  categoryName: string,
  paidAmountCents: number,
  pendingBill: { dueDate: string; amountCents: number } | undefined,
): DebtWithProgress {
  const remainingCents = Math.max(0, debt.totalAmountCents - paidAmountCents);
  const ratio = debt.totalAmountCents > 0 ? (paidAmountCents / debt.totalAmountCents) * 100 : 0;
  const projection =
    remainingCents > 0 && pendingBill ? projectPayoff(debt, remainingCents, pendingBill.dueDate) : null;

  return {
    ...debt,
    categoryName,
    paidAmountCents,
    remainingCents,
    percentPaid: Math.max(0, Math.min(100, Math.round(ratio))),
    nextDueDate: pendingBill?.dueDate ?? null,
    nextAmountCents: pendingBill?.amountCents ?? null,
    projectedPayoffDate: projection?.payoffDate ?? null,
    remainingInstallments: projection?.installmentsRemaining ?? null,
  };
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

  return rows.map((r) => withProgress(r.debt, r.categoryName, paid.get(r.debt.categoryId) ?? 0, pending.get(r.debt.id)));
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
  return withProgress(row.debt, row.categoryName, paid.get(row.debt.categoryId) ?? 0, pending.get(row.debt.id));
}

// ---------------------------------------------------------------------------
// Criação, edição e arquivamento
// ---------------------------------------------------------------------------

export async function createDebt(ctx: WalletContext, input: NewDebtInput): Promise<Debt> {
  const name = validateName(input.name);
  const { boostMonths, boostAmountCents } = validatePlan(input);

  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const categoryId = await createDebtCategory(txCtx, name);

    const [row] = await tx
      .insert(debts)
      .values({
        walletId: ctx.walletId,
        name,
        totalAmountCents: input.totalAmountCents,
        monthlyAmountCents: input.monthlyAmountCents,
        boostMonths,
        boostAmountCents,
        dueDay: input.dueDay,
        categoryId,
        accountId: input.accountId ?? null,
      })
      .returning();
    if (!row) throw new Error('Falha ao criar a dívida.');

    const dueDate = firstDebtDueDate(row.dueDay);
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

    return row;
  });
}

export async function updateDebt(ctx: WalletContext, debtId: string, patch: DebtPatch): Promise<Debt> {
  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const [current] = await tx
      .select()
      .from(debts)
      .where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, debtId), isNull(debts.archivedAt)))
      .for('update')
      .limit(1);
    if (!current) throw new Error('Dívida não encontrada.');

    const merged = {
      totalAmountCents: current.totalAmountCents,
      monthlyAmountCents: patch.monthlyAmountCents ?? current.monthlyAmountCents,
      dueDay: patch.dueDay ?? current.dueDay,
      boostMonths: patch.boostMonths !== undefined ? patch.boostMonths : current.boostMonths,
      boostAmountCents: patch.boostAmountCents !== undefined ? patch.boostAmountCents : current.boostAmountCents,
    };
    const { boostMonths, boostAmountCents } = validatePlan(merged);

    const values: Partial<typeof debts.$inferInsert> = {
      monthlyAmountCents: merged.monthlyAmountCents,
      dueDay: merged.dueDay,
      boostMonths,
      boostAmountCents,
    };
    if (patch.name !== undefined) values.name = validateName(patch.name);
    if (patch.accountId !== undefined) values.accountId = patch.accountId;

    const updated: Debt = { ...current, ...values };

    const [row] = await tx.update(debts).set(values).where(and(eq(debts.walletId, ctx.walletId), eq(debts.id, debtId))).returning();
    if (!row) throw new Error('Dívida não encontrada.');

    // Recalcula a parcela pendente (se houver) com o plano novo — o valor pago
    // nunca muda, só o que falta vencer.
    const [pendingBill] = await tx
      .select({ id: bills.id, dueDate: bills.dueDate })
      .from(bills)
      .where(and(eq(bills.walletId, ctx.walletId), eq(bills.debtId, debtId), eq(bills.status, 'pending')))
      .limit(1);
    if (pendingBill) {
      const paid = await sumPaidByCategory(txCtx, [row.categoryId]);
      const remaining = Math.max(0, row.totalAmountCents - (paid.get(row.categoryId) ?? 0));
      // Reposiciona só o DIA do vencimento pendente dentro do mesmo mês
      // (nunca pula um mês) quando o dia do vencimento mudou.
      const adjustedDueDate =
        patch.dueDay !== undefined ? dueDateInMonth(parseISO(pendingBill.dueDate), row.dueDay) : pendingBill.dueDate;
      const amountCents = installmentAmountFor(row, adjustedDueDate, remaining);
      await tx.update(bills).set({ amountCents, dueDate: adjustedDueDate }).where(eq(bills.id, pendingBill.id));
    }

    return updated;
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
