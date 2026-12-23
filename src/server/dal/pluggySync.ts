import 'server-only';
import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { financialAccounts, pluggyConnections, transactions } from '@/server/db/schema';
import { todayIso } from '@/server/api/schemas';
import { addDays } from '@/server/import/dedup';
import {
  balanceToCents,
  createPluggyClient,
  itemNeedsLogin,
  PluggyApiError,
  toPluggyEntry,
  type PluggyEntry,
} from '@/server/pluggy/client';
import { logger } from '@/server/security/logger';
import { isUniqueViolation } from './apiV1';
import { recordNotificationEvent, type WalletContext } from './context';
import { loadPluggyCredentials } from './pluggyConnections';
import { createTransaction } from './transactions';

/**
 * Sync sob demanda do Open Finance (`POST /api/v1/sync` — spec
 * `.omc/specs/spec-openfinance-pluggy.md`, seção do endpoint).
 *
 * Para cada `pluggy_connections` ativa DA CARTEIRA do contexto:
 * 1. reivindica as contas do item por UPDATE condicional (filtra
 *    `wallet_id`; reivindicação expira em 10 min; janela mínima de 50 min
 *    desde o último sync). Nenhuma linha ⇒ pula (outra chamada já está
 *    sincronizando, ou sincronizou há pouco). NÃO é advisory lock: o passo
 *    seguinte é I/O externo, que nunca roda com transação de banco aberta;
 * 2. busca item/contas/transações na Pluggy (credencial do dono da conexão),
 *    com orçamento de tempo por conexão;
 * 3. importa só transações POSTED com data >= `pluggy_sync_started_on`, que
 *    ainda não existam (checagem por `(wallet_id, source='pluggy',
 *    external_id)` SEM filtrar `deleted_at` — lançamento apagado pelo usuário
 *    não ressuscita). `createTransaction` recebe contexto derivado
 *    `{ ...ctx, apiKeyId: undefined, suppressNotificationEvents: true }` e
 *    `{ internalPluggySync: true }` (nunca `apiKeyId: null` no input: o DAL
 *    faz `input.apiKeyId ?? ctx.apiKeyId`). Violação de UNIQUE (23505) ⇒
 *    segue para a próxima (defesa redundante);
 * 4. erro numa conexão marca `sync_status`/`sync_error` das contas dela e NÃO
 *    aborta as demais.
 * Ao final: marca candidatos a par de transferência entre contas pluggy da
 * carteira e registra UM evento `pluggy_sync_batch` (nunca um por lançamento).
 */

/** Orçamento de I/O na Pluggy por conexão. */
export const PLUGGY_SYNC_TIMEOUT_MS = 8_000;
/** Para de iniciar conexões novas depois disto (a rota declara `maxDuration = 60`). */
export const PLUGGY_SYNC_DEADLINE_MS = 45_000;
/** Ressincroniza esta janela antes do último sync (transação que vira POSTED com data passada). */
const RESYNC_OVERLAP_DAYS = 10;
/** Par de transferência entre contas sincronizadas: mesmo valor, tipos opostos, ±2 dias. */
const TRANSFER_PAIR_WINDOW_DAYS = 2;
const EXISTENCE_CHUNK = 500;

export type PluggySyncErrorCode =
  | 'login_required'
  | 'credentials_missing'
  | 'credentials_invalid'
  | 'account_not_found'
  | 'unavailable'
  | 'error';

export interface PluggySyncResult {
  /** Conexões sincronizadas com sucesso nesta chamada. */
  synced: number;
  /** Lançamentos criados. */
  created: number;
  errors: { connectionId: string; code: PluggySyncErrorCode }[];
}

export interface PluggySyncOptions {
  timeoutMs?: number;
  deadlineMs?: number;
  today?: string;
}

class SyncFailure extends Error {
  constructor(readonly code: PluggySyncErrorCode) {
    super(code);
  }
}

/** Mensagem genérica gravada em `sync_error` — nunca o detalhe da exceção (pode conter dados). */
const SYNC_ERROR_MESSAGES: Record<PluggySyncErrorCode, string> = {
  login_required: 'A conexão com o banco precisa ser refeita no Pluggy Connect.',
  credentials_missing: 'Credencial Pluggy do dono da conexão não cadastrada.',
  credentials_invalid: 'A Pluggy recusou a credencial cadastrada.',
  account_not_found: 'A conta não foi encontrada na Pluggy.',
  unavailable: 'Pluggy indisponível ou lenta demais; nova tentativa no próximo sync.',
  error: 'Erro inesperado ao importar o extrato; nova tentativa no próximo sync.',
};

function toFailureCode(error: unknown): PluggySyncErrorCode {
  if (error instanceof SyncFailure) return error.code;
  if (error instanceof PluggyApiError) {
    if (error.kind === 'login_required') return 'login_required';
    if (error.kind === 'auth_failed') return 'credentials_invalid';
    if (error.kind === 'not_found') return 'account_not_found';
    return 'unavailable';
  }
  return 'error';
}

type ClaimedAccount = {
  id: string;
  pluggyAccountId: string | null;
  pluggySyncStartedOn: string | null;
  lastSyncedAt: Date | null;
  syncStatus: (typeof financialAccounts.$inferSelect)['syncStatus'];
};

/** UPDATE condicional de reivindicação (passo 1). */
async function claimAccounts(ctx: WalletContext, itemId: string): Promise<ClaimedAccount[]> {
  return ctx.db
    .update(financialAccounts)
    .set({ syncClaimedAt: sql`now()` })
    .where(
      and(
        eq(financialAccounts.walletId, ctx.walletId),
        eq(financialAccounts.pluggyItemId, itemId),
        eq(financialAccounts.provider, 'pluggy'),
        isNull(financialAccounts.archivedAt),
        or(
          isNull(financialAccounts.syncClaimedAt),
          lt(financialAccounts.syncClaimedAt, sql`now() - interval '10 minutes'`),
        ),
        or(
          isNull(financialAccounts.lastSyncedAt),
          lt(financialAccounts.lastSyncedAt, sql`now() - interval '50 minutes'`),
        ),
      ),
    )
    .returning({
      id: financialAccounts.id,
      pluggyAccountId: financialAccounts.pluggyAccountId,
      pluggySyncStartedOn: financialAccounts.pluggySyncStartedOn,
      // RETURNING devolve a linha nova, mas estas colunas não mudam no SET.
      lastSyncedAt: financialAccounts.lastSyncedAt,
      syncStatus: financialAccounts.syncStatus,
    });
}

function syncFromDate(account: ClaimedAccount, startedOn: string): string {
  if (!account.lastSyncedAt) return startedOn;
  const overlap = addDays(account.lastSyncedAt.toISOString().slice(0, 10), -RESYNC_OVERLAP_DAYS);
  return overlap > startedOn ? overlap : startedOn;
}

interface FetchedAccount {
  account: ClaimedAccount;
  balanceCents: number | null;
  entries: PluggyEntry[];
}

/** Passo 2: todo o I/O da conexão, sem transação de banco aberta. */
async function fetchConnection(
  ctx: WalletContext,
  connection: { userId: string; itemId: string },
  claimed: ClaimedAccount[],
  timeoutMs: number,
  today: string,
): Promise<FetchedAccount[]> {
  const credentials = await loadPluggyCredentials(ctx.db, connection.userId).catch(() => {
    throw new SyncFailure('credentials_invalid');
  });
  if (!credentials) throw new SyncFailure('credentials_missing');
  const client = createPluggyClient(credentials, { signal: AbortSignal.timeout(timeoutMs) });

  const item = await client.getItem(connection.itemId);
  if (itemNeedsLogin(item)) throw new SyncFailure('login_required');
  const bankAccounts = await client.listAccounts(connection.itemId);

  const fetched: FetchedAccount[] = [];
  for (const account of claimed) {
    const bank = bankAccounts.find((a) => a.id === account.pluggyAccountId);
    const startedOn = account.pluggySyncStartedOn;
    if (!bank || !startedOn) throw new SyncFailure('account_not_found');
    const from = syncFromDate(account, startedOn);
    const raw = from <= today ? await client.listTransactions(bank.id, from, today) : [];
    const entries = raw
      .map(toPluggyEntry)
      .filter((e): e is PluggyEntry => e !== null && e.posted && e.occurredOn >= startedOn)
      .sort((a, b) => a.occurredOn.localeCompare(b.occurredOn) || a.externalId.localeCompare(b.externalId));
    fetched.push({ account, balanceCents: balanceToCents(bank.balance), entries });
  }
  return fetched;
}

/** `external_id` já importados (inclusive apagados — não ressuscitam). */
async function existingExternalIds(ctx: WalletContext, externalIds: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < externalIds.length; i += EXISTENCE_CHUNK) {
    const chunk = externalIds.slice(i, i + EXISTENCE_CHUNK);
    const rows = await ctx.db
      .select({ externalId: transactions.externalId })
      .from(transactions)
      .where(
        and(
          eq(transactions.walletId, ctx.walletId),
          eq(transactions.source, 'pluggy'),
          inArray(transactions.externalId, chunk),
        ),
      );
    for (const r of rows) if (r.externalId) found.add(r.externalId);
  }
  return found;
}

/** Passo 3: grava os lançamentos novos de uma conta. Devolve os ids criados. */
async function importEntries(ctx: WalletContext, fetched: FetchedAccount): Promise<string[]> {
  const existing = await existingExternalIds(
    ctx,
    fetched.entries.map((e) => e.externalId),
  );
  // Contexto derivado: sem chave de API (api_key_id NULL) e sem push por lançamento.
  const syncCtx: WalletContext = { ...ctx, apiKeyId: undefined, suppressNotificationEvents: true };
  const createdIds: string[] = [];
  for (const entry of fetched.entries) {
    if (existing.has(entry.externalId)) continue;
    try {
      const row = await createTransaction(
        syncCtx,
        {
          type: entry.type,
          amountCents: entry.amountCents,
          occurredOn: entry.occurredOn,
          description: entry.description,
          source: 'pluggy',
          externalId: entry.externalId,
          accountId: fetched.account.id,
        },
        { internalPluggySync: true },
      );
      createdIds.push(row.id);
      // Lançamento manual parecido (±3 dias, mesmo valor/tipo): só marca, o Muse pergunta.
      if (row.possibleDuplicateOf) {
        await ctx.db
          .update(transactions)
          .set({ possibleDuplicateOfId: row.possibleDuplicateOf.transactionId })
          .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, row.id)));
      }
    } catch (error) {
      if (isUniqueViolation(error)) continue;
      throw error;
    }
  }
  return createdIds;
}

/**
 * Marca `transfer_pair_candidate_id` (nos dois lados) entre um lançamento
 * recém-importado e outro de OUTRA conta pluggy da carteira: mesmo valor,
 * tipos opostos, ±2 dias, ainda sem par. Só marcação — nunca vira
 * transferência automaticamente.
 */
async function markTransferPairs(ctx: WalletContext, createdIds: string[]): Promise<void> {
  for (const id of createdIds) {
    const [self] = await ctx.db
      .select({
        id: transactions.id,
        accountId: transactions.accountId,
        type: transactions.type,
        amountCents: transactions.amountCents,
        occurredOn: transactions.occurredOn,
        pair: transactions.transferPairCandidateId,
      })
      .from(transactions)
      .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, id)))
      .limit(1);
    if (!self || self.pair || self.type === 'transfer') continue;

    const [match] = await ctx.db
      .select({ id: transactions.id })
      .from(transactions)
      .innerJoin(
        financialAccounts,
        and(eq(financialAccounts.id, transactions.accountId), eq(financialAccounts.walletId, transactions.walletId)),
      )
      .where(
        and(
          eq(transactions.walletId, ctx.walletId),
          eq(transactions.source, 'pluggy'),
          isNull(transactions.deletedAt),
          isNull(transactions.transferPairCandidateId),
          eq(financialAccounts.provider, 'pluggy'),
          ne(transactions.accountId, self.accountId),
          ne(transactions.id, self.id),
          eq(transactions.amountCents, self.amountCents),
          eq(transactions.type, self.type === 'income' ? 'expense' : 'income'),
          sql`abs(${transactions.occurredOn} - ${self.occurredOn}::date) <= ${TRANSFER_PAIR_WINDOW_DAYS}`,
        ),
      )
      .orderBy(sql`abs(${transactions.occurredOn} - ${self.occurredOn}::date)`, asc(transactions.id))
      .limit(1);
    if (!match) continue;

    await ctx.db
      .update(transactions)
      .set({ transferPairCandidateId: match.id })
      .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, self.id), isNull(transactions.transferPairCandidateId)));
    await ctx.db
      .update(transactions)
      .set({ transferPairCandidateId: self.id })
      .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, match.id), isNull(transactions.transferPairCandidateId)));
  }
}

/** Sincroniza todas as conexões ativas da carteira do contexto. */
export async function runPluggySync(ctx: WalletContext, options: PluggySyncOptions = {}): Promise<PluggySyncResult> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? PLUGGY_SYNC_TIMEOUT_MS;
  const deadlineMs = options.deadlineMs ?? PLUGGY_SYNC_DEADLINE_MS;
  const today = options.today ?? todayIso();

  const connections = await ctx.db
    .select({ id: pluggyConnections.id, userId: pluggyConnections.userId, itemId: pluggyConnections.itemId })
    .from(pluggyConnections)
    .where(and(eq(pluggyConnections.walletId, ctx.walletId), eq(pluggyConnections.status, 'active')))
    .orderBy(asc(pluggyConnections.createdAt), asc(pluggyConnections.id));

  const result: PluggySyncResult = { synced: 0, created: 0, errors: [] };
  const createdIds: string[] = [];
  let newErrorCount = 0;

  for (const connection of connections) {
    // Conexões não iniciadas ficam sem reivindicação: a próxima chamada pega.
    if (Date.now() - started > deadlineMs) break;
    const claimed = await claimAccounts(ctx, connection.itemId);
    if (claimed.length === 0) continue;
    const claimedIds = claimed.map((a) => a.id);

    try {
      const fetched = await fetchConnection(ctx, connection, claimed, timeoutMs, today);
      for (const account of fetched) {
        const ids = await importEntries(ctx, account);
        createdIds.push(...ids);
        result.created += ids.length;
        await ctx.db
          .update(financialAccounts)
          .set({
            lastSyncedAt: sql`now()`,
            syncClaimedAt: null,
            syncStatus: 'ok',
            syncError: null,
            ...(account.balanceCents !== null
              ? { bankBalanceCents: account.balanceCents, bankBalanceAt: sql`now()` }
              : {}),
          })
          .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, account.account.id)));
      }
      result.synced += 1;
    } catch (error) {
      const code = toFailureCode(error);
      const status = code === 'login_required' ? 'login_required' : 'error';
      // Sem dados do banco no log: só o código.
      logger.warn({ event: 'pluggy_sync_connection_failed', walletId: ctx.walletId, code });
      // Libera a reivindicação SEM atualizar last_synced_at: a próxima chamada tenta de novo.
      await ctx.db
        .update(financialAccounts)
        .set({ syncClaimedAt: null, syncStatus: status, syncError: SYNC_ERROR_MESSAGES[code] })
        .where(and(eq(financialAccounts.walletId, ctx.walletId), inArray(financialAccounts.id, claimedIds)));
      result.errors.push({ connectionId: connection.id, code });
      // Push só quando o estado muda (senão o mesmo erro notificaria a cada ~50 min).
      if (claimed.some((a) => a.syncStatus !== status)) newErrorCount += 1;
    }
  }

  if (createdIds.length > 0) {
    try {
      await markTransferPairs(ctx, createdIds);
    } catch {
      // Marcação é auxiliar: nunca derruba o sync já gravado.
      logger.error({ event: 'pluggy_sync_pairing_failed', walletId: ctx.walletId });
    }
  }

  // UM evento agrupado, no contexto original (sem supressão).
  if (result.created > 0 || newErrorCount > 0) {
    recordNotificationEvent(ctx, {
      kind: 'pluggy_sync_batch',
      walletId: ctx.walletId,
      createdCount: result.created,
      errorCount: newErrorCount,
    });
  }
  return result;
}
