import 'server-only';
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { bills, cardInvoices, financialAccounts } from '@/server/db/schema';
import { CardInvoiceError } from './cardInvoiceCore';
import type { WalletContext } from './context';
import { PluggyError } from './pluggyCore';
import {
  getWalletBudgetMode,
  isInBudgetAccountType,
  ZeroBasedError,
} from './zeroBasedCore';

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
 * Lançamentos não excluídos da carteira com o efeito COM SINAL no saldo da
 * conta (`signed_cents`): receita +, despesa −, transferência − na perna de
 * saída e + na de entrada. Colunas: `id, account_id, category_id, type,
 * amount_cents, occurred_on, transfer_group_id, signed_cents`.
 *
 * Fonte ÚNICA da convenção de direção das transferências (usada pelo saldo
 * abaixo e pelo orçamento base zero em `dal/zeroBased.ts` — não duplicar):
 * dentro de um par (`transfer_group_id`), a perna de id lexicograficamente
 * MENOR é a saída (débito) e a de id MAIOR é a entrada (crédito) — ver
 * `dal/transactions.ts` `createTransfer`, que gera os dois ids já nessa ordem
 * antes de inserir. Sem isso não haveria como distinguir débito/crédito de
 * `type='transfer'` sem alterar o schema.
 *
 * Usar como subconsulta/CTE e filtrar data/conta FORA dela: o
 * `row_number()` precisa enxergar as duas pernas do par.
 */
export function signedTransactionLegsSql(walletId: string): SQL {
  return sql`
    select
      t.id,
      t.account_id,
      t.category_id,
      t.type,
      t.amount_cents,
      t.occurred_on,
      t.transfer_group_id,
      case
        when t.type = 'income' then t.amount_cents
        when t.type = 'expense' then -t.amount_cents
        when row_number() over (partition by t.transfer_group_id order by t.id asc) = 1
          then -t.amount_cents
        else t.amount_cents
      end as signed_cents
    from transactions t
    where t.wallet_id = ${walletId} and t.deleted_at is null
  `;
}

/** Saldo calculado de cada conta da carteira (uma query, todas as contas). */
async function selectBalances(ctx: WalletContext): Promise<Map<string, number>> {
  const result = (await ctx.db.execute(sql`
    with legs as (${signedTransactionLegsSql(ctx.walletId)})
    select
      fa.id as "accountId",
      fa.initial_balance_cents + coalesce(sum(legs.signed_cents), 0) as "balanceCents"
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

/**
 * Atualiza campos de uma conta da carteira. Lança se a conta não existir/for
 * de outra carteira.
 *
 * Cartão com ciclo de fatura ativo (`card_invoices_started_on`): mudar
 * `closingDay`/`dueDay`/`type` só vale para a PRÓXIMA fatura criada (a aberta
 * mantém o `closing_date` já gravado — ver `nextInvoiceCycle`). Recusado com
 * 409 se houver fatura fechada aguardando pagamento, e não é possível apagar
 * o dia de fechamento/vencimento enquanto o ciclo estiver ativo.
 */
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

    // Orçamento base zero: trocar o tipo entre "dentro" e "fora" do
    // orçamento mudaria o RTA retroativamente (todo o histórico da conta
    // entraria/sairia da conta) — bloqueado enquanto o modo estiver ativo.
    if (
      patch.type !== undefined &&
      isInBudgetAccountType(patch.type) !== isInBudgetAccountType(current.type)
    ) {
      const txCtx: WalletContext = { ...ctx, db: tx };
      if ((await getWalletBudgetMode(txCtx)).mode === 'zero_based') {
        throw new ZeroBasedError(
          409,
          'account_type_changes_budget',
          'Com o orçamento base zero ativo, não é possível mudar o tipo da conta entre "dentro do orçamento" (corrente, poupança, dinheiro, cartão, outros) e "fora" (investimento, vale): isso alteraria o valor a distribuir retroativamente. Crie uma conta nova do tipo desejado e transfira o saldo.',
        );
      }
    }

    const cycleChanged =
      (patch.closingDay !== undefined && patch.closingDay !== current.closingDay) ||
      (patch.dueDay !== undefined && patch.dueDay !== current.dueDay) ||
      (patch.type !== undefined && patch.type !== current.type);
    if (current.cardInvoicesStartedOn && cycleChanged) {
      if (patch.closingDay === null || patch.dueDay === null) {
        throw new CardInvoiceError(
          409,
          'card_cycle_active',
          'O cartão tem o ciclo de fatura ativo: o dia de fechamento e o de vencimento não podem ser removidos.',
        );
      }
      const [pending] = await tx
        .select({ id: cardInvoices.id })
        .from(cardInvoices)
        .innerJoin(
          bills,
          and(eq(bills.cardInvoiceId, cardInvoices.id), eq(bills.walletId, cardInvoices.walletId)),
        )
        .where(
          and(
            eq(cardInvoices.walletId, ctx.walletId),
            eq(cardInvoices.accountId, accountId),
            eq(cardInvoices.status, 'closed'),
            eq(bills.status, 'pending'),
          ),
        )
        .limit(1);
      if (pending) {
        throw new CardInvoiceError(
          409,
          'closed_invoice_pending',
          'Há uma fatura fechada aguardando pagamento. Pague (ou reabra) a fatura antes de mudar o ciclo do cartão.',
        );
      }
    }

    if (patch.isDefault === true && !current.isDefault) {
      // Conta sincronizada (Open Finance) nunca é a padrão: lançamento sem
      // conta informada cairia nela, furando a trava de `createTransaction`.
      if (current.provider === 'pluggy') {
        throw new PluggyError(
          409,
          'account_synced',
          'Esta conta é sincronizada com o banco via Open Finance e não pode ser a conta padrão. Escolha outra conta como padrão.',
        );
      }
      await tx
        .update(financialAccounts)
        .set({ isDefault: false })
        .where(
          and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.isDefault, true)),
        );
    }

    // Deixou de ser cartão: desliga o ciclo de fatura (zera o corte), senão a
    // fatura aberta seguiria fechando sozinha no cron. Opção mais simples que
    // recusar a troca; fatura fechada pendente já bloqueia acima (409).
    const leavesCreditCard =
      patch.type !== undefined && patch.type !== 'credit_card' && current.type === 'credit_card';
    const [row] = await tx
      .update(financialAccounts)
      .set(leavesCreditCard ? { ...patch, cardInvoicesStartedOn: null } : patch)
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
