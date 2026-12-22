import 'server-only';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { categories, financialAccounts, transactions, users } from '@/server/db/schema';
import { checkPossibleDuplicate } from '@/server/import/dedup';
import { getDefaultAccount } from './accounts';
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

async function assertAccountBelongsToWallet(ctx: WalletContext, accountId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ id: financialAccounts.id })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  if (!row) throw new Error('Conta não encontrada.');
}

async function assertCategoryBelongsToWallet(
  ctx: WalletContext,
  categoryId: string,
): Promise<void> {
  const [row] = await ctx.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)))
    .limit(1);
  if (!row) throw new Error('Categoria não encontrada.');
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
 */
export async function createTransaction(
  ctx: WalletContext,
  input: NewTransactionInput,
): Promise<CreatedTransaction> {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error('O valor do lançamento precisa ser maior que zero.');
  }
  if (input.type === 'transfer') {
    throw new Error('Use createTransfer para lançamentos de transferência.');
  }

  let accountId = input.accountId;
  let accountInferred = false;
  if (!accountId) {
    const defaultAccount = await getDefaultAccount(ctx);
    if (!defaultAccount) throw new Error('Nenhuma conta padrão configurada na carteira.');
    accountId = defaultAccount.id;
    accountInferred = true;
  } else {
    await assertAccountBelongsToWallet(ctx, accountId);
  }

  if (input.categoryId) {
    await assertCategoryBelongsToWallet(ctx, input.categoryId);
  }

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

  const [row] = await ctx.db
    .insert(transactions)
    .values({
      walletId: ctx.walletId,
      accountId,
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
    })
    .returning();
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
 */
export async function mergeDuplicateTransaction(
  ctx: WalletContext,
  newId: string,
  existingId: string,
): Promise<Transaction> {
  if (newId === existingId) throw new Error('Não é possível mesclar um lançamento com ele mesmo.');
  return ctx.db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.walletId, ctx.walletId),
          isNull(transactions.deletedAt),
          inArray(transactions.id, [newId, existingId]),
        ),
      )
      .for('update');
    const created = rows.find((r) => r.id === newId);
    const existing = rows.find((r) => r.id === existingId);
    if (!created || !existing) throw new Error('Lançamento não encontrado.');
    if (created.type === 'transfer' || existing.type === 'transfer') {
      throw new Error('Transferências não podem ser mescladas.');
    }
    if (created.type !== existing.type || created.amountCents !== existing.amountCents) {
      throw new Error('Só é possível mesclar lançamentos do mesmo tipo e valor.');
    }

    const values: Partial<typeof transactions.$inferInsert> = {};
    if (!existing.categoryId && created.categoryId) values.categoryId = created.categoryId;
    if (!existing.notes && created.notes) values.notes = created.notes;
    if (existing.accountInferred && !created.accountInferred) {
      values.accountId = created.accountId;
      values.accountInferred = false;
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

/** Edita um lançamento manual/de importação. Transferências usam `updateTransfer`. */
export async function updateTransaction(
  ctx: WalletContext,
  transactionId: string,
  patch: TransactionPatch,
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
  if (patch.accountId) await assertAccountBelongsToWallet(ctx, patch.accountId);
  if (patch.categoryId) await assertCategoryBelongsToWallet(ctx, patch.categoryId);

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

  const [row] = await ctx.db
    .update(transactions)
    .set(values)
    .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, transactionId)))
    .returning();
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

/** Soft delete. Se o lançamento for uma perna de transferência, apaga as duas. */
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

  const where = current.transferGroupId
    ? and(
        eq(transactions.walletId, ctx.walletId),
        eq(transactions.transferGroupId, current.transferGroupId),
      )
    : and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, transactionId));

  await ctx.db.update(transactions).set({ deletedAt: new Date() }).where(where);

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
 */
export async function createTransfer(
  ctx: WalletContext,
  input: NewTransferInput,
): Promise<Transfer> {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new Error('O valor da transferência precisa ser maior que zero.');
  }
  if (input.fromAccountId === input.toAccountId) {
    throw new Error('A conta de origem e destino precisam ser diferentes.');
  }

  const [fromAccount, toAccount] = await Promise.all([
    ctx.db
      .select({ id: financialAccounts.id, name: financialAccounts.name })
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
      .select({ id: financialAccounts.id, name: financialAccounts.name })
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
        source: 'manual',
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
        source: 'manual',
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

/** Edita as duas pernas de uma transferência de uma vez (mantém os valores simétricos). */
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
