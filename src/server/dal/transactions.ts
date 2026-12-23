import 'server-only';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { categories, financialAccounts, transactions, users } from '@/server/db/schema';
import { checkPossibleDuplicate } from '@/server/import/dedup';
import { getDefaultAccount } from './accounts';
import { accountSyncedError, type PluggySyncOptions } from './pluggyCore';
import {
  assertTransferNotManagedByInvoice,
  ensureInvoiceForDate,
  invoicePaidError,
  isCycleActive,
  loadCardCycleAccount,
  lockInvoice,
  lockInvoices,
  recalcClosedInvoice,
  type CardInvoice,
} from './cardInvoiceCore';
import {
  recordNotificationEvent,
  type NewTransactionInput,
  type PossibleDuplicate,
  type Transaction,
  type WalletContext,
} from './context';

/**
 * CRUD de "Lançamentos" (§2.2 `transactions`, §3 do plano — T2.2). Implementa
 * a assinatura `createTransaction` definida em T1.1 (`dal/context.ts`, que
 * reexporta a partir daqui).
 *
 * Verificação inversa de duplicidade (§5.4, T2.5): `createTransaction` chama
 * `checkPossibleDuplicate` e devolve `possibleDuplicateOf` sem bloquear a
 * criação; `mergeDuplicateTransaction` é a ação explícita "Mesclar" da UI.
 * Decisão de escopo: a busca casa contra QUALQUER origem não reconciliada
 * (manual × manual inclusive), não só `import_*` como no texto original do
 * §5.4 — é o comportamento do motor (correção B2) e é o mais seguro: o aviso
 * nunca bloqueia nada, então um falso positivo custa só um clique.
 *
 * Convenção de transferências (sem alterar o schema, fora de escopo desta
 * tarefa): uma transferência é sempre DUAS linhas `type='transfer'` com o
 * mesmo `transfer_group_id`, uma por conta envolvida. Para saber qual das
 * duas é a saída (débito) e qual é a entrada (crédito) sem uma coluna extra,
 * `createTransfer` gera os dois `id` antecipadamente e sempre insere a
 * perna de id lexicograficamente MENOR como saída e a de id MAIOR como
 * entrada; `dal/accounts.ts` usa a mesma convenção (via
 * `row_number() over (partition by transfer_group_id order by id asc)`)
 * para calcular o saldo. Mantida apenas dentro de `transactions.ts` +
 * `accounts.ts` — nenhum outro arquivo precisa conhecê-la.
 */

export type { NewTransactionInput, Transaction } from './context';

export interface TransactionView {
  id: string;
  accountId: string;
  accountName: string;
  categoryId: string | null;
  categoryName: string | null;
  createdByUserId: string;
  authorName: string;
  type: Transaction['type'];
  amountCents: number;
  occurredOn: string;
  /** `HH:MM` opcional. */
  occurredAtTime: string | null;
  description: string;
  notes: string | null;
  source: Transaction['source'];
  accountInferred: boolean;
  transferGroupId: string | null;
  createdAt: Date;
}

export interface TransactionListFilter {
  /** `YYYY-MM-DD` (inclusive). */
  from?: string;
  /** `YYYY-MM-DD` (inclusive). */
  to?: string;
  accountId?: string;
  categoryId?: string;
  authorUserId?: string;
  source?: Transaction['source'];
  type?: Transaction['type'];
  limit?: number;
  offset?: number;
}

const DEFAULT_LIST_LIMIT = 50;

const viewColumns = {
  id: transactions.id,
  accountId: transactions.accountId,
  accountName: financialAccounts.name,
  categoryId: categories.id,
  categoryName: categories.name,
  createdByUserId: transactions.createdByUserId,
  authorName: users.name,
  authorEmail: users.email,
  type: transactions.type,
  amountCents: transactions.amountCents,
  occurredOn: transactions.occurredOn,
  occurredAtTime: transactions.occurredAtTime,
  description: transactions.description,
  notes: transactions.notes,
  source: transactions.source,
  accountInferred: transactions.accountInferred,
  transferGroupId: transactions.transferGroupId,
  createdAt: transactions.createdAt,
};

interface TransactionViewRow {
  id: string;
  accountId: string;
  accountName: string;
  categoryId: string | null;
  categoryName: string | null;
  createdByUserId: string;
  authorName: string | null;
  authorEmail: string | null;
  type: Transaction['type'];
  amountCents: number;
  occurredOn: string;
  occurredAtTime: string | null;
  description: string;
  notes: string | null;
  source: Transaction['source'];
  accountInferred: boolean;
  transferGroupId: string | null;
  createdAt: Date;
}

function toView(r: TransactionViewRow): TransactionView {
  return {
    id: r.id,
    accountId: r.accountId,
    accountName: r.accountName,
    categoryId: r.categoryId,
    categoryName: r.categoryName,
    createdByUserId: r.createdByUserId,
    authorName: r.authorName ?? r.authorEmail ?? 'Autor removido',
    type: r.type,
    amountCents: r.amountCents,
    occurredOn: r.occurredOn,
    occurredAtTime: r.occurredAtTime,
    description: r.description,
    notes: r.notes,
    source: r.source,
    accountInferred: r.accountInferred,
    transferGroupId: r.transferGroupId,
    createdAt: r.createdAt,
  };
}

function viewQuery(ctx: WalletContext) {
  return ctx.db
    .select(viewColumns)
    .from(transactions)
    .innerJoin(
      financialAccounts,
      and(
        eq(financialAccounts.id, transactions.accountId),
        eq(financialAccounts.walletId, transactions.walletId),
      ),
    )
    .leftJoin(
      categories,
      and(
        eq(categories.id, transactions.categoryId),
        eq(categories.walletId, transactions.walletId),
      ),
    )
    .leftJoin(users, eq(users.id, transactions.createdByUserId));
}

function listFilterConditions(ctx: WalletContext, filter: TransactionListFilter) {
  return and(
    eq(transactions.walletId, ctx.walletId),
    isNull(transactions.deletedAt),
    filter.from ? gte(transactions.occurredOn, filter.from) : undefined,
    filter.to ? lte(transactions.occurredOn, filter.to) : undefined,
    filter.accountId ? eq(transactions.accountId, filter.accountId) : undefined,
    filter.categoryId ? eq(transactions.categoryId, filter.categoryId) : undefined,
    filter.authorUserId ? eq(transactions.createdByUserId, filter.authorUserId) : undefined,
    filter.source ? eq(transactions.source, filter.source) : undefined,
    filter.type ? eq(transactions.type, filter.type) : undefined,
  );
}

/** Lista lançamentos com filtros (mês/conta/categoria/autor/origem) e paginação simples. */
export async function listTransactions(
  ctx: WalletContext,
  filter: TransactionListFilter = {},
): Promise<{ rows: TransactionView[]; total: number }> {
  const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIST_LIMIT, 1), 200);
  const offset = Math.max(filter.offset ?? 0, 0);
  const where = listFilterConditions(ctx, filter);

  const [rows, countRows] = await Promise.all([
    viewQuery(ctx)
      .where(where)
      .orderBy(desc(transactions.occurredOn), desc(transactions.createdAt))
      .limit(limit)
      .offset(offset),
    ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(transactions)
      .where(where),
  ]);

  return { rows: rows.map(toView), total: countRows[0]?.count ?? 0 };
}

/** Busca um lançamento da carteira por id (não deletado); `null` se não existir. */
export async function getTransaction(
  ctx: WalletContext,
  transactionId: string,
): Promise<TransactionView | null> {
  const [row] = await viewQuery(ctx)
    .where(
      and(
        eq(transactions.id, transactionId),
        eq(transactions.walletId, ctx.walletId),
        isNull(transactions.deletedAt),
      ),
    )
    .limit(1);
  return row ? toView(row) : null;
}

type AccountProvider = (typeof financialAccounts.$inferSelect)['provider'];

/** Garante que a conta é da carteira e devolve o `provider` dela (trava de conta sincronizada). */
async function assertAccountBelongsToWallet(
  ctx: WalletContext,
  accountId: string,
): Promise<AccountProvider> {
  const [row] = await ctx.db
    .select({ id: financialAccounts.id, provider: financialAccounts.provider })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  if (!row) throw new Error('Conta não encontrada.');
  return row.provider;
}

/**
 * Categoria precisa ser da carteira E do mesmo tipo do lançamento: receita
 * com categoria de despesa (ou o contrário) é recusada aqui, no DAL — não só
 * na UI/API. O orçamento base zero depende disso (`Σincome` = receitas sem
 * categoria ou com categoria de receita; ver `dal/zeroBased.ts`).
 */
async function assertCategoryBelongsToWallet(
  ctx: WalletContext,
  categoryId: string,
  type: 'expense' | 'income',
  checkKind = true,
): Promise<void> {
  const [row] = await ctx.db
    .select({ id: categories.id, kind: categories.kind })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)))
    .limit(1);
  if (!row) throw new Error('Categoria não encontrada.');
  if (checkKind && row.kind !== type) {
    throw new Error(
      type === 'income'
        ? 'Receita não pode usar uma categoria de despesa.'
        : 'Despesa não pode usar uma categoria de receita.',
    );
  }
}

/**
 * Implementação real de `createTransaction` (contrato de T1.1). Resolve a
 * conta padrão quando `accountId` não é informado (`account_inferred=true`).
 * Idempotência por `external_id` é garantida pelo UNIQUE parcial do banco —
 * esta função NÃO engole o conflito (deixa o erro propagar); quem chama com
 * uma `Idempotency-Key` (API v1, T2.3) decide o que fazer com a violação.
 *
 * §5.4: antes de inserir, procura um possível duplicado (mesmo tipo/valor,
 * ±3 dias, não reconciliado). Não bloqueia — se achar, o lançamento é criado
 * do mesmo jeito e o retorno ganha `possibleDuplicateOf`. O retorno continua
 * sendo um `Transaction` (campo extra opcional), então quem só usa a linha
 * criada não precisa mudar.
 *
 * Trava de conta sincronizada (Open Finance): conta resolvida — explícita OU
 * inferida (padrão) — com `provider='pluggy'` ⇒ 409 `account_synced`, exceto
 * com `options.internalPluggySync` (só o sync passa).
 */
export async function createTransaction(
  ctx: WalletContext,
  input: NewTransactionInput,
  options: { skipCategoryKindCheck?: boolean } & PluggySyncOptions = {},
): Promise<CreatedTransaction> {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error('O valor do lançamento precisa ser maior que zero.');
  }
  if (input.type === 'transfer') {
    throw new Error('Use createTransfer para lançamentos de transferência.');
  }

  let accountId = input.accountId;
  let accountInferred = false;
  let provider: AccountProvider;
  if (!accountId) {
    const defaultAccount = await getDefaultAccount(ctx);
    if (!defaultAccount) throw new Error('Nenhuma conta padrão configurada na carteira.');
    accountId = defaultAccount.id;
    accountInferred = true;
    provider = defaultAccount.provider;
  } else {
    provider = await assertAccountBelongsToWallet(ctx, accountId);
  }
  if (provider === 'pluggy' && options.internalPluggySync !== true) throw accountSyncedError();

  if (input.categoryId) {
    // Checagem de tipo só para entrada direta (API v1 / Server Action). Os
    // caminhos internos — materialização de recorrente e baixa (manual ou
    // auto-pay) de conta a pagar — reaproveitam a categoria já gravada na
    // regra/bill, que pode ser legado inconsistente de antes desta validação;
    // recusar ali quebraria o cron/débito automático sem ação possível do usuário.
    // Flag explícita (não derivada de `externalId`, que vem do cliente na API).
    const internalPath = input.source === 'recurring' || options.skipCategoryKindCheck === true;
    await assertCategoryBelongsToWallet(ctx, input.categoryId, input.type, !internalPath);
  }
  const resolvedAccountId: string = accountId;

  // Roda antes do insert: dispensa `excludeTransactionId` e não precisa de
  // conexão paralela (pode estar dentro de `ctx.db.transaction`, ex.: bills).
  const possibleDuplicateOf = await checkPossibleDuplicate(ctx, {
    accountId,
    accountInferred,
    type: input.type,
    amountCents: input.amountCents,
    occurredOn: input.occurredOn,
    description: input.description,
  });

  const insertRow = async (db: WalletContext['db'], cardInvoiceId: string | null) => {
    const [inserted] = await db
      .insert(transactions)
      .values({
        walletId: ctx.walletId,
        accountId: resolvedAccountId,
        categoryId: input.categoryId ?? null,
        createdByUserId: ctx.userId,
        type: input.type,
        amountCents: input.amountCents,
        occurredOn: input.occurredOn,
        occurredAtTime: input.occurredAtTime ?? null,
        description: input.description,
        notes: input.notes ?? null,
        source: input.source,
        apiKeyId: input.apiKeyId ?? ctx.apiKeyId ?? null,
        externalId: input.externalId ?? null,
        accountInferred,
        recurringRuleId: input.recurringRuleId ?? null,
        recurringOccurrence: input.recurringOccurrence ?? null,
        cardInvoiceId,
      })
      .returning();
    return inserted;
  };

  // Cartão com ciclo de fatura ativo: grava a fatura na criação, dentro de
  // uma transação que trava a fatura alvo (FOR SHARE) até o insert — ver
  // `ensureInvoiceForDate`. Demais contas: insert simples, como antes.
  const row = isCycleActive(await loadCardCycleAccount(ctx, resolvedAccountId))
    ? await ctx.db.transaction(async (tx) => {
        const invoice = await ensureInvoiceForDate(
          { ...ctx, db: tx },
          resolvedAccountId,
          input.occurredOn,
        );
        return insertRow(tx, invoice?.id ?? null);
      })
    : await insertRow(ctx.db, null);
  if (!row) throw new Error('Falha ao criar lançamento.');

  // Notificação push (só registro, sem I/O — ver `recordNotificationEvent`).
  // Ocorrências de recorrência nunca notificam individualmente: entram no
  // resumo agrupado do lote (`recurring_batch`). Dentro de `markBillStatus`
  // o contexto chega com `suppressNotificationEvents` (a baixa vira 1 evento
  // `bill_paid`, registrado depois do commit dela).
  if (row.source !== 'recurring' && row.type !== 'transfer') {
    recordNotificationEvent(ctx, {
      kind: 'transaction',
      action: 'created',
      walletId: ctx.walletId,
      actorId: row.createdByUserId,
      transactionId: row.id,
      type: row.type,
      amountCents: row.amountCents,
      description: row.description,
    });
  }
  return possibleDuplicateOf ? { ...row, possibleDuplicateOf } : row;
}

/** Retorno de `createTransaction`: a linha criada + possível duplicado (§5.4), se houver. */
export type CreatedTransaction = Transaction & { possibleDuplicateOf?: PossibleDuplicate };

/**
 * Ação explícita "Mesclar" (§5.4): o lançamento recém-criado (`newId`) é o
 * mesmo que um já existente (`existingId`). Mantém o existente, completando
 * só o que lhe falta (categoria, notas, conta real no lugar de uma inferida)
 * com os dados do novo; depois faz soft delete do novo.
 * Exige mesmo tipo e valor (a mesma regra da busca) para não virar um
 * "apagar qualquer coisa" disfarçado.
 *
 * Open Finance: se só um dos dois tem `source='pluggy'`, ele é o mantido
 * (papéis invertidos internamente), recebendo categoria/notas do manual.
 */
export async function mergeDuplicateTransaction(
  ctx: WalletContext,
  newId: string,
  existingId: string,
): Promise<Transaction> {
  if (newId === existingId) throw new Error('Não é possível mesclar um lançamento com ele mesmo.');
  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const selectPair = () =>
      tx
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.walletId, ctx.walletId),
            isNull(transactions.deletedAt),
            inArray(transactions.id, [newId, existingId]),
          ),
        );

    // Ordem de travas (ver `dal/cardInvoiceCore.ts`): faturas → lançamentos.
    // Lê sem trava para descobrir as faturas, trava as faturas, depois
    // trava os lançamentos e revalida o vínculo.
    const preview = await selectPair();
    const invoiceIds = preview.flatMap((r) => (r.cardInvoiceId ? [r.cardInvoiceId] : []));
    const lockedInvoices = await lockInvoices(txCtx, invoiceIds);
    if (lockedInvoices.some((i) => i.status === 'paid')) throw invoicePaidError();

    const rows = await selectPair().for('update');
    let created = rows.find((r) => r.id === newId);
    let existing = rows.find((r) => r.id === existingId);
    if (!created || !existing) throw new Error('Lançamento não encontrado.');
    // Open Finance: o lado importado do banco (`source='pluggy'`) é sempre o
    // sobrevivente — apagá-lo deixaria a conta espelho sem o lançamento real
    // (o sync não o recria: a checagem de existência ignora `deleted_at`).
    // Categoria/notas do lado manual são copiadas para ele abaixo.
    if (created.source === 'pluggy' && existing.source !== 'pluggy') {
      [created, existing] = [existing, created];
    }
    if (created.type === 'transfer' || existing.type === 'transfer') {
      throw new Error('Transferências não podem ser mescladas.');
    }
    if (created.type !== existing.type || created.amountCents !== existing.amountCents) {
      throw new Error('Só é possível mesclar lançamentos do mesmo tipo e valor.');
    }
    const lockedIds = new Set(lockedInvoices.map((i) => i.id));
    if ([created, existing].some((r) => r.cardInvoiceId && !lockedIds.has(r.cardInvoiceId))) {
      throw new Error('O lançamento mudou durante a mesclagem. Tente novamente.');
    }

    const values: Partial<typeof transactions.$inferInsert> = {};
    if (!existing.categoryId && created.categoryId) values.categoryId = created.categoryId;
    if (!existing.notes && created.notes) values.notes = created.notes;
    // Lançamento importado nunca muda de conta (espelho do banco).
    if (existing.source !== 'pluggy' && existing.accountInferred && !created.accountInferred) {
      // Nem um lançamento manual pode ser movido para dentro de conta sincronizada.
      if (
        created.accountId !== existing.accountId &&
        (await assertAccountBelongsToWallet(txCtx, created.accountId)) === 'pluggy'
      ) {
        throw accountSyncedError();
      }
      values.accountId = created.accountId;
      values.accountInferred = false;
      // Conta mudou: o vínculo de fatura do lançamento mantido acompanha a
      // conta nova (fatura aberta do cartão, ou nenhuma).
      if (created.accountId !== existing.accountId) {
        const invoice = await ensureInvoiceForDate(txCtx, created.accountId, existing.occurredOn);
        values.cardInvoiceId = invoice?.id ?? null;
      }
    }

    let kept = existing;
    if (Object.keys(values).length > 0) {
      const [updated] = await tx
        .update(transactions)
        .set(values)
        .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, existing.id)))
        .returning();
      if (!updated) throw new Error('Lançamento não encontrado.');
      kept = updated;
    }
    await tx
      .update(transactions)
      .set({ deletedAt: new Date() })
      .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, created.id)));

    // Fatura fechada que perdeu um lançamento: recalcula a conta a pagar.
    for (const invoice of lockedInvoices) await recalcClosedInvoice(txCtx, invoice);
    return kept;
  });
}

export interface TransactionPatch {
  accountId?: string;
  categoryId?: string | null;
  amountCents?: number;
  occurredOn?: string;
  /** `HH:MM` opcional; `null` limpa o horário. */
  occurredAtTime?: string | null;
  description?: string;
  notes?: string | null;
}

/**
 * Edita um lançamento manual/de importação. Transferências usam `updateTransfer`.
 *
 * Lançamento de cartão com ciclo de fatura (ver `dal/cardInvoiceCore.ts`):
 * roda numa transação que trava a fatura atual (FOR UPDATE) antes de mexer
 * no lançamento. Fatura `paid` ⇒ valor/data/conta não podem mudar (409
 * `invoice_paid`). Fatura `closed` ⇒ a conta a pagar dela é recalculada na
 * mesma transação. Data/conta que saem do período da fatura atual ⇒ o
 * lançamento vai para a fatura aberta correspondente (ou para nenhuma).
 *
 * Trava de conta sincronizada (Open Finance), sem `options.internalPluggySync`:
 * - lançamento importado (`source='pluggy'`) ou que está numa conta
 *   `provider='pluggy'` só aceita mudança de categoria/descrição/observações
 *   (conta, valor, data e horário são espelho do banco) ⇒ senão 409
 *   `account_synced`. Campo enviado com o mesmo valor atual não conta como
 *   mudança (o formulário da UI reenvia todos os campos);
 * - QUALQUER lançamento cujo patch mude `accountId` para uma conta
 *   `provider='pluggy'` ⇒ 409 `account_synced`.
 */
export async function updateTransaction(
  ctx: WalletContext,
  transactionId: string,
  patch: TransactionPatch,
  options: PluggySyncOptions = {},
): Promise<Transaction> {
  const [current] = await ctx.db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.id, transactionId),
        isNull(transactions.deletedAt),
      ),
    )
    .limit(1);
  if (!current) throw new Error('Lançamento não encontrado.');
  if (current.type === 'transfer')
    throw new Error('Use updateTransfer para editar uma transferência.');

  if (
    patch.amountCents !== undefined &&
    (!Number.isSafeInteger(patch.amountCents) || patch.amountCents <= 0)
  ) {
    throw new Error('O valor do lançamento precisa ser maior que zero.');
  }
  const newAccountId =
    patch.accountId !== undefined && patch.accountId !== current.accountId ? patch.accountId : null;
  const accountChanges = newAccountId !== null;
  const targetProvider = newAccountId ? await assertAccountBelongsToWallet(ctx, newAccountId) : null;
  if (options.internalPluggySync !== true) {
    if (targetProvider === 'pluggy') throw accountSyncedError();
    const mirrorFieldChanges =
      accountChanges ||
      (patch.amountCents !== undefined && patch.amountCents !== current.amountCents) ||
      (patch.occurredOn !== undefined && patch.occurredOn !== current.occurredOn) ||
      (patch.occurredAtTime !== undefined &&
        (patch.occurredAtTime ?? null) !== (current.occurredAtTime ?? null));
    if (
      mirrorFieldChanges &&
      (current.source === 'pluggy' ||
        (await assertAccountBelongsToWallet(ctx, current.accountId)) === 'pluggy')
    ) {
      throw accountSyncedError();
    }
  }
  if (patch.categoryId) await assertCategoryBelongsToWallet(ctx, patch.categoryId, current.type);

  const values: Partial<typeof transactions.$inferInsert> = {};
  if (patch.accountId !== undefined) {
    values.accountId = patch.accountId;
    values.accountInferred = false;
  }
  if (patch.categoryId !== undefined) values.categoryId = patch.categoryId;
  if (patch.amountCents !== undefined) values.amountCents = patch.amountCents;
  if (patch.occurredOn !== undefined) values.occurredOn = patch.occurredOn;
  if (patch.occurredAtTime !== undefined) values.occurredAtTime = patch.occurredAtTime;
  if (patch.description !== undefined) values.description = patch.description;
  if (patch.notes !== undefined) values.notes = patch.notes;

  const targetAccountId = patch.accountId ?? current.accountId;
  const usesInvoiceFlow =
    current.cardInvoiceId !== null ||
    isCycleActive(await loadCardCycleAccount(ctx, targetAccountId));

  const row = usesInvoiceFlow
    ? await ctx.db.transaction(async (tx) => {
        const txCtx: WalletContext = { ...ctx, db: tx };
        let oldInvoice: CardInvoice | undefined;
        if (current.cardInvoiceId) {
          oldInvoice = await lockInvoice(txCtx, current.cardInvoiceId);
        }
        // Revalida depois da trava (o vínculo pode ter mudado no meio-tempo).
        const [fresh] = await tx
          .select()
          .from(transactions)
          .where(
            and(
              eq(transactions.walletId, ctx.walletId),
              eq(transactions.id, transactionId),
              isNull(transactions.deletedAt),
            ),
          )
          .limit(1)
          .for('update');
        if (!fresh) throw new Error('Lançamento não encontrado.');
        if (fresh.cardInvoiceId !== current.cardInvoiceId) {
          throw new Error('O lançamento mudou durante a edição. Tente novamente.');
        }

        const targetDate = patch.occurredOn ?? fresh.occurredOn;
        const placementChanged =
          targetAccountId !== fresh.accountId || targetDate !== fresh.occurredOn;
        const amountChanged =
          patch.amountCents !== undefined && patch.amountCents !== fresh.amountCents;
        if (oldInvoice?.status === 'paid' && (placementChanged || amountChanged))
          throw invoicePaidError();

        if (placementChanged) {
          const staysInOld =
            oldInvoice &&
            oldInvoice.accountId === targetAccountId &&
            oldInvoice.periodStart <= targetDate &&
            targetDate < oldInvoice.closingDate;
          if (!staysInOld) {
            const invoice = await ensureInvoiceForDate(txCtx, targetAccountId, targetDate);
            values.cardInvoiceId = invoice?.id ?? null;
          }
        }

        const [updated] = await tx
          .update(transactions)
          .set(values)
          .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, transactionId)))
          .returning();
        if (!updated) throw new Error('Lançamento não encontrado.');
        if (oldInvoice && (placementChanged || amountChanged))
          await recalcClosedInvoice(txCtx, oldInvoice);
        return updated;
      })
    : (
        await ctx.db
          .update(transactions)
          .set(values)
          .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, transactionId)))
          .returning()
      )[0];
  if (!row) throw new Error('Lançamento não encontrado.');

  if (row.type !== 'transfer') {
    recordNotificationEvent(ctx, {
      kind: 'transaction',
      action: 'updated',
      walletId: ctx.walletId,
      actorId: ctx.userId,
      transactionId: row.id,
      type: row.type,
      amountCents: row.amountCents,
      description: row.description,
    });
  }
  return row;
}

/**
 * Soft delete. Se o lançamento for uma perna de transferência, apaga as duas.
 * Transferência que paga uma fatura ⇒ 409 `managed_by_invoice`. Lançamento
 * de fatura `paid` ⇒ 409 `invoice_paid`; de fatura `closed` ⇒ recalcula a
 * conta a pagar na mesma transação.
 */
export async function softDeleteTransaction(
  ctx: WalletContext,
  transactionId: string,
): Promise<void> {
  const [current] = await ctx.db
    .select({
      id: transactions.id,
      transferGroupId: transactions.transferGroupId,
      type: transactions.type,
      amountCents: transactions.amountCents,
      description: transactions.description,
      cardInvoiceId: transactions.cardInvoiceId,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.id, transactionId),
        isNull(transactions.deletedAt),
      ),
    )
    .limit(1);
  if (!current) throw new Error('Lançamento não encontrado.');
  if (current.transferGroupId)
    await assertTransferNotManagedByInvoice(ctx, current.transferGroupId);

  const where = current.transferGroupId
    ? and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.transferGroupId, current.transferGroupId),
      )
    : and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, transactionId));

  const invoiceId = current.cardInvoiceId;
  if (invoiceId) {
    await ctx.db.transaction(async (tx) => {
      const txCtx: WalletContext = { ...ctx, db: tx };
      const invoice = await lockInvoice(txCtx, invoiceId);
      if (invoice?.status === 'paid') throw invoicePaidError();
      const deleted = await tx
        .update(transactions)
        .set({ deletedAt: new Date() })
        .where(
          and(where, isNull(transactions.deletedAt), eq(transactions.cardInvoiceId, invoiceId)),
        )
        .returning({ id: transactions.id });
      if (deleted.length === 0) throw new Error('Lançamento não encontrado.');
      if (invoice) await recalcClosedInvoice(txCtx, invoice);
    });
  } else {
    await ctx.db.update(transactions).set({ deletedAt: new Date() }).where(where);
  }

  // Transferências ficam fora do escopo das notificações (criar/editar/excluir).
  if (!current.transferGroupId && current.type !== 'transfer') {
    recordNotificationEvent(ctx, {
      kind: 'transaction',
      action: 'deleted',
      walletId: ctx.walletId,
      actorId: ctx.userId,
      transactionId: current.id,
      type: current.type,
      amountCents: current.amountCents,
      description: current.description,
    });
  }
}

// ---------------------------------------------------------------------------
// Transferências entre contas
// ---------------------------------------------------------------------------

export interface NewTransferInput {
  fromAccountId: string;
  toAccountId: string;
  amountCents: number;
  /** `YYYY-MM-DD`. */
  occurredOn: string;
  description?: string;
  notes?: string;
  /** Origem gravada nas duas pernas (padrão `manual`). */
  source?: Transaction['source'];
  /** Chave de idempotência — gravada SÓ na perna de saída (UNIQUE por origem). */
  externalId?: string;
  apiKeyId?: string | null;
}

export interface TransferLeg {
  transactionId: string;
  accountId: string;
  accountName: string;
}

export interface Transfer {
  transferGroupId: string;
  amountCents: number;
  occurredOn: string;
  description: string;
  notes: string | null;
  from: TransferLeg;
  to: TransferLeg;
}

/**
 * Cria uma transferência: duas linhas `type='transfer'` ligadas por
 * `transfer_group_id` (§2.3). Ver nota no topo do arquivo sobre a
 * convenção de id usada para saber qual perna é saída/entrada.
 *
 * Conta `provider='pluggy'` (Open Finance) como origem ou destino ⇒ 409
 * `account_synced`, exceto com `options.internalPluggySync` — inclui o
 * pagamento de fatura de cartão (`dal/bills.ts`), não suportado a partir de
 * conta sincronizada nesta fase.
 */
export async function createTransfer(
  ctx: WalletContext,
  input: NewTransferInput,
  options: PluggySyncOptions = {},
): Promise<Transfer> {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error('O valor da transferência precisa ser maior que zero.');
  }
  if (input.fromAccountId === input.toAccountId) {
    throw new Error('A conta de origem e destino precisam ser diferentes.');
  }

  const [fromAccount, toAccount] = await Promise.all([
    ctx.db
      .select({
        id: financialAccounts.id,
        name: financialAccounts.name,
        provider: financialAccounts.provider,
      })
      .from(financialAccounts)
      .where(
        and(
          eq(financialAccounts.walletId, ctx.walletId),
          eq(financialAccounts.id, input.fromAccountId),
        ),
      )
      .limit(1)
      .then((r) => r[0]),
    ctx.db
      .select({
        id: financialAccounts.id,
        name: financialAccounts.name,
        provider: financialAccounts.provider,
      })
      .from(financialAccounts)
      .where(
        and(
          eq(financialAccounts.walletId, ctx.walletId),
          eq(financialAccounts.id, input.toAccountId),
        ),
      )
      .limit(1)
      .then((r) => r[0]),
  ]);
  if (!fromAccount) throw new Error('Conta de origem não encontrada.');
  if (!toAccount) throw new Error('Conta de destino não encontrada.');
  if (
    options.internalPluggySync !== true &&
    (fromAccount.provider === 'pluggy' || toAccount.provider === 'pluggy')
  ) {
    throw accountSyncedError();
  }

  const transferGroupId = randomUUID();
  let outId = randomUUID();
  let inId = randomUUID();
  if (outId > inId) [outId, inId] = [inId, outId];

  const description =
    input.description?.trim() || `Transferência: ${fromAccount.name} → ${toAccount.name}`;
  const notes = input.notes?.trim() || null;

  const [outRow, inRow] = await ctx.db.transaction(async (tx) => {
    const [out] = await tx
      .insert(transactions)
      .values({
        id: outId,
        walletId: ctx.walletId,
        accountId: fromAccount.id,
        categoryId: null,
        createdByUserId: ctx.userId,
        type: 'transfer',
        amountCents: input.amountCents,
        occurredOn: input.occurredOn,
        description,
        notes,
        source: input.source ?? 'manual',
        apiKeyId: input.apiKeyId ?? null,
        externalId: input.externalId ?? null,
        transferGroupId,
      })
      .returning();
    const [inn] = await tx
      .insert(transactions)
      .values({
        id: inId,
        walletId: ctx.walletId,
        accountId: toAccount.id,
        categoryId: null,
        createdByUserId: ctx.userId,
        type: 'transfer',
        amountCents: input.amountCents,
        occurredOn: input.occurredOn,
        description,
        notes,
        source: input.source ?? 'manual',
        apiKeyId: input.apiKeyId ?? null,
        transferGroupId,
      })
      .returning();
    return [out!, inn!];
  });

  return {
    transferGroupId,
    amountCents: input.amountCents,
    occurredOn: input.occurredOn,
    description,
    notes,
    from: { transactionId: outRow.id, accountId: fromAccount.id, accountName: fromAccount.name },
    to: { transactionId: inRow.id, accountId: toAccount.id, accountName: toAccount.name },
  };
}

export interface TransferPatch {
  amountCents?: number;
  occurredOn?: string;
  description?: string;
  notes?: string | null;
}

/**
 * Edita as duas pernas de uma transferência de uma vez (mantém os valores
 * simétricos). Transferência que paga uma fatura não pode ter valor/data
 * alterados (409 `managed_by_invoice`).
 */
export async function updateTransfer(
  ctx: WalletContext,
  transferGroupId: string,
  patch: TransferPatch,
): Promise<void> {
  if (
    patch.amountCents !== undefined &&
    (!Number.isSafeInteger(patch.amountCents) || patch.amountCents <= 0)
  ) {
    throw new Error('O valor da transferência precisa ser maior que zero.');
  }
  const legs = await ctx.db
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.transferGroupId, transferGroupId),
        isNull(transactions.deletedAt),
      ),
    );
  if (legs.length === 0) throw new Error('Transferência não encontrada.');
  if (patch.amountCents !== undefined || patch.occurredOn !== undefined) {
    await assertTransferNotManagedByInvoice(ctx, transferGroupId);
  }

  const values: Partial<typeof transactions.$inferInsert> = {};
  if (patch.amountCents !== undefined) values.amountCents = patch.amountCents;
  if (patch.occurredOn !== undefined) values.occurredOn = patch.occurredOn;
  if (patch.description !== undefined) values.description = patch.description;
  if (patch.notes !== undefined) values.notes = patch.notes;
  if (Object.keys(values).length === 0) return;

  await ctx.db
    .update(transactions)
    .set(values)
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.transferGroupId, transferGroupId),
      ),
    );
}

/** Busca as duas pernas de uma transferência (para exibição/edição). */
export async function getTransfer(
  ctx: WalletContext,
  transferGroupId: string,
): Promise<Transfer | null> {
  const rows = await ctx.db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      accountName: financialAccounts.name,
      amountCents: transactions.amountCents,
      occurredOn: transactions.occurredOn,
      description: transactions.description,
      notes: transactions.notes,
    })
    .from(transactions)
    .innerJoin(
      financialAccounts,
      and(
        eq(financialAccounts.id, transactions.accountId),
        eq(financialAccounts.walletId, transactions.walletId),
      ),
    )
    .where(
      and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.transferGroupId, transferGroupId),
        isNull(transactions.deletedAt),
      ),
    )
    .orderBy(asc(transactions.id));

  if (rows.length !== 2) return null;
  const [out, inn] = rows as [(typeof rows)[number], (typeof rows)[number]];
  return {
    transferGroupId,
    amountCents: out.amountCents,
    occurredOn: out.occurredOn,
    description: out.description,
    notes: out.notes,
    from: { transactionId: out.id, accountId: out.accountId, accountName: out.accountName },
    to: { transactionId: inn.id, accountId: inn.accountId, accountName: inn.accountName },
  };
}
