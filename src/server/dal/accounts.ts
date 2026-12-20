import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { financialAccounts } from '@/server/db/schema';
import type { WalletContext } from './context';

/**
 * CRUD de "Contas/Cartões" (§2.2 `financial_accounts`, §3 do plano — T2.2).
 *
 * O saldo NUNCA é armazenado: é sempre `initial_balance_cents` somado ao
 * efeito líquido dos lançamentos não deletados da conta. Ver `balanceSelectSql`
 * abaixo para a convenção de sinal das transferências (sem coluna extra no
 * schema — ver nota em `dal/transactions.ts`).
 */

export type FinancialAccount = typeof financialAccounts.$inferSelect;

export interface AccountWithBalance extends FinancialAccount {
  balanceCents: number;
}

export type NewAccountInput = Pick<
  typeof financialAccounts.$inferInsert,
  'name' | 'type' | 'currency'
> &
  Partial<
    Pick<
      typeof financialAccounts.$inferInsert,
      | 'initialBalanceCents'
      | 'creditLimitCents'
      | 'closingDay'
      | 'dueDay'
      | 'isDefault'
      | 'color'
      | 'icon'
    >
  >;

export type AccountPatch = Partial<
  Pick<
    typeof financialAccounts.$inferInsert,
    | 'name'
    | 'type'
    | 'currency'
    | 'initialBalanceCents'
    | 'creditLimitCents'
    | 'closingDay'
    | 'dueDay'
    | 'isDefault'
    | 'color'
    | 'icon'
  >
>;

interface BalanceRow {
  [column: string]: unknown;
  accountId: string;
  balanceCents: number | string;
}

/**
 * Saldo calculado de cada conta da carteira (uma query, todas as contas).
 * Convenção de transferências: dentro de um par (`transfer_group_id`), a
 * perna de id lexicograficamente MENOR é a saída (débito) e a de id MAIOR é
 * a entrada (crédito) — ver `dal/transactions.ts` `createTransfer`, que gera
 * os dois ids já nessa ordem antes de inserir. Sem isso não haveria como
 * distinguir débito/crédito de `type='transfer'` sem alterar o schema (fora
 * de escopo desta tarefa).
 */
async function selectBalances(ctx: WalletContext): Promise<Map<string, number>> {
  const result = (await ctx.db.execute(sql`
    with legs as (
      select
        t.account_id,
        t.amount_cents,
        t.type,
        row_number() over (partition by t.transfer_group_id order by t.id asc) as leg_order
      from transactions t
      where t.wallet_id = ${ctx.walletId} and t.deleted_at is null
    )
    select
      fa.id as "accountId",
      fa.initial_balance_cents + coalesce(sum(
        case
          when legs.type = 'income' then legs.amount_cents
          when legs.type = 'expense' then -legs.amount_cents
          when legs.type = 'transfer' and legs.leg_order = 1 then -legs.amount_cents
          when legs.type = 'transfer' then legs.amount_cents
          else 0
        end
      ), 0) as "balanceCents"
    from financial_accounts fa
    left join legs on legs.account_id = fa.id
    where fa.wallet_id = ${ctx.walletId}
    group by fa.id, fa.initial_balance_cents
  `)) as unknown as { rows: BalanceRow[] };
  const map = new Map<string, number>();
  for (const row of result.rows) {
    map.set(row.accountId, Number(row.balanceCents));
  }
  return map;
}

/** Lista contas da carteira com saldo calculado, ordenadas por nome. */
export async function listAccounts(
  ctx: WalletContext,
  options: { includeArchived?: boolean } = {},
): Promise<AccountWithBalance[]> {
  const where = options.includeArchived
    ? eq(financialAccounts.walletId, ctx.walletId)
    : and(eq(financialAccounts.walletId, ctx.walletId), isNull(financialAccounts.archivedAt));

  const rows = await ctx.db
    .select()
    .from(financialAccounts)
    .where(where)
    .orderBy(asc(financialAccounts.name));
  if (rows.length === 0) return [];

  const balances = await selectBalances(ctx);
  return rows.map((row) => ({
    ...row,
    balanceCents: balances.get(row.id) ?? row.initialBalanceCents,
  }));
}

/** Busca uma conta da carteira (com saldo) por id; `null` se não existir/for de outra carteira. */
export async function getAccount(
  ctx: WalletContext,
  accountId: string,
): Promise<AccountWithBalance | null> {
  const [row] = await ctx.db
    .select()
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  if (!row) return null;

  const balances = await selectBalances(ctx);
  return { ...row, balanceCents: balances.get(row.id) ?? row.initialBalanceCents };
}

/**
 * Cria uma conta. Se `isDefault`, desmarca a conta padrão anterior da
 * carteira (só pode haver uma). A primeira conta de uma carteira vira
 * padrão automaticamente, mesmo sem pedir.
 */
export async function createAccount(
  ctx: WalletContext,
  input: NewAccountInput,
): Promise<FinancialAccount> {
  return ctx.db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: financialAccounts.id })
      .from(financialAccounts)
      .where(eq(financialAccounts.walletId, ctx.walletId))
      .limit(1);
    const makeDefault = input.isDefault === true || !existing;

    if (makeDefault) {
      await tx
        .update(financialAccounts)
        .set({ isDefault: false })
        .where(
          and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.isDefault, true)),
        );
    }

    const [row] = await tx
      .insert(financialAccounts)
      .values({
        walletId: ctx.walletId,
        name: input.name,
        type: input.type,
        currency: input.currency ?? 'BRL',
        initialBalanceCents: input.initialBalanceCents ?? 0,
        creditLimitCents: input.creditLimitCents ?? null,
        closingDay: input.closingDay ?? null,
        dueDay: input.dueDay ?? null,
        isDefault: makeDefault,
        color: input.color ?? null,
        icon: input.icon ?? null,
      })
      .returning();
    return row!;
  });
}

/** Atualiza campos de uma conta da carteira. Lança se a conta não existir/for de outra carteira. */
export async function updateAccount(
  ctx: WalletContext,
  accountId: string,
  patch: AccountPatch,
): Promise<FinancialAccount> {
  return ctx.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(financialAccounts)
      .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
      .limit(1);
    if (!current) throw new Error('Conta não encontrada.');

    if (patch.isDefault === true && !current.isDefault) {
      await tx
        .update(financialAccounts)
        .set({ isDefault: false })
        .where(
          and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.isDefault, true)),
        );
    }

    const [row] = await tx
      .update(financialAccounts)
      .set(patch)
      .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
      .returning();
    if (!row) throw new Error('Conta não encontrada.');
    return row;
  });
}

/** Arquivamento (soft) — mantém histórico de lançamentos intacto. */
export async function archiveAccount(ctx: WalletContext, accountId: string): Promise<void> {
  const [row] = await ctx.db
    .update(financialAccounts)
    .set({ archivedAt: new Date(), isDefault: false })
    .where(
      and(
        eq(financialAccounts.walletId, ctx.walletId),
        eq(financialAccounts.id, accountId),
        isNull(financialAccounts.archivedAt),
      ),
    )
    .returning();
  if (!row) throw new Error('Conta não encontrada ou já arquivada.');
}

/** Retorna a conta padrão ativa da carteira, se houver. */
export async function getDefaultAccount(ctx: WalletContext): Promise<FinancialAccount | null> {
  const [row] = await ctx.db
    .select()
    .from(financialAccounts)
    .where(
      and(
        eq(financialAccounts.walletId, ctx.walletId),
        eq(financialAccounts.isDefault, true),
        isNull(financialAccounts.archivedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}
