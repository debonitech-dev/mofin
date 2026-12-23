import 'server-only';
import { and, asc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import {
  bills,
  financialAccounts,
  pluggyConnections,
  pluggyCredentials,
  recurringRules,
  transactions,
} from '@/server/db/schema';
import { todayIso } from '@/server/api/schemas';
import { addDays, diffDaysAbs } from '@/server/import/dedup';
import {
  balanceToCents,
  createPluggyClient,
  itemNeedsLogin,
  PluggyApiError,
  toPluggyEntry,
  type PluggyAccount,
  type PluggyClient,
  type PluggyCredentials,
  type PluggyEntry,
} from '@/server/pluggy/client';
import {
  decryptPluggySecret,
  encryptPluggySecret,
  PLUGGY_CRED_KEY_VERSION,
} from '@/server/security/pluggyCrypto';
import { signedTransactionLegsSql } from './accounts';
import type { Database, WalletContext } from './context';
import { PluggyError } from './pluggyCore';
import { getWalletBudgetMode } from './zeroBasedCore';

/**
 * Vinculação de conta ao Open Finance via Pluggy Passport (spec
 * `.omc/specs/spec-openfinance-pluggy.md`, "Vinculação de conta").
 *
 * - Prévia (`previewLinkPluggyAccount`): NÃO grava nada. Busca saldo e
 *   transações POSTED na Pluggy com a credencial do próprio usuário, calcula
 *   o novo `initial_balance_cents`, e lista o que BLOQUEIA a confirmação:
 *   recorrências ativas / contas a pagar com débito automático apontando para
 *   a conta (decisão de produto: bloqueio, não aviso) e lançamentos já
 *   existentes na conta com data depois da data de corte (contariam em dobro
 *   com o que o sync vai trazer).
 * - Confirmação (`linkPluggyAccount`): refaz tudo (I/O da Pluggy fora de
 *   transação de banco), revalida dentro de uma transação com a conta travada
 *   e grava: conexão, `provider='pluggy'`, `is_default=false`, novo saldo
 *   inicial e `pluggy_sync_started_on = data_de_corte + 1 dia`.
 *
 * Fórmulas (spec):
 *   saldo_pluggy_no_corte = saldo_atual_pluggy − Σ(POSTED com occurred_on > corte)
 *   novo_initial_balance  = saldo_pluggy_no_corte − Σ(com sinal)(lançamentos não
 *                           apagados da conta com occurred_on <= corte)
 */

/** Limite de conexões do Pluggy Passport por usuário (conta `status='active'`). */
export const PLUGGY_MAX_CONNECTIONS_PER_USER = 5;
/** Data de corte mais antiga aceita (histórico que a Pluggy costuma devolver). */
const MAX_CUTOFF_AGE_DAYS = 365;
/** Janela (±dias) para apontar um lançamento existente como provável igual a um do banco. */
const MATCH_WINDOW_DAYS = 3;
const LINKABLE_ACCOUNT_TYPES = ['checking', 'savings'] as const;
const PLUGGY_LINKABLE_SUBTYPES = ['CHECKING_ACCOUNT', 'SAVINGS_ACCOUNT'];

// ---------------------------------------------------------------------------
// Erros de domínio
// ---------------------------------------------------------------------------

function pluggyDomainError(code: string): PluggyError {
  switch (code) {
    case 'pluggy_credentials_missing':
      return new PluggyError(409, code, 'Cadastre sua credencial Pluggy (client_id e client_secret) antes de conectar uma conta.');
    case 'pluggy_credentials_invalid':
      return new PluggyError(409, code, 'A Pluggy recusou a credencial cadastrada. Confira o client_id e o client_secret.');
    case 'pluggy_login_required':
      return new PluggyError(409, code, 'A conexão com o banco precisa ser refeita no Pluggy Connect antes de continuar.');
    case 'pluggy_unavailable':
      return new PluggyError(502, code, 'Não foi possível falar com a Pluggy agora. Tente novamente em alguns minutos.');
    case 'pluggy_connection_limit':
      return new PluggyError(409, code, `Limite de ${PLUGGY_MAX_CONNECTIONS_PER_USER} conexões do Pluggy Passport atingido. Desvincule uma conexão antes de criar outra.`);
    case 'pluggy_account_not_found':
      return new PluggyError(404, code, 'Conta não encontrada na Pluggy para esta conexão.');
    case 'pluggy_account_unsupported':
      return new PluggyError(422, code, 'Só contas corrente e poupança em reais podem ser sincronizadas nesta fase.');
    case 'pluggy_account_already_linked':
      return new PluggyError(409, code, 'Esta conta já está sincronizada com o banco.');
    case 'pluggy_account_not_linked':
      return new PluggyError(409, code, 'Esta conta não está sincronizada com o banco.');
    case 'pluggy_invalid_cutoff':
      return new PluggyError(422, code, `A data de corte precisa ser entre ${MAX_CUTOFF_AGE_DAYS} dias atrás e ontem.`);
    case 'pluggy_link_blocked':
      return new PluggyError(409, code, 'Resolva as pendências da prévia (recorrências, débitos automáticos e lançamentos depois da data de corte) antes de confirmar.');
    case 'pluggy_preview_stale':
      return new PluggyError(409, code, 'O saldo do banco mudou desde a prévia. Gere a prévia de novo e confira os valores.');
    case 'pluggy_sync_in_progress':
      return new PluggyError(409, code, 'Há uma sincronização em andamento nesta conta. Tente novamente em alguns minutos.');
    default:
      return new PluggyError(409, code, 'Operação do Open Finance recusada.');
  }
}

/** Converte erro do cliente HTTP da Pluggy em erro de domínio (sem detalhes da resposta). */
function fromApiError(error: unknown): never {
  if (error instanceof PluggyApiError) {
    if (error.kind === 'auth_failed') throw pluggyDomainError('pluggy_credentials_invalid');
    if (error.kind === 'not_found') throw pluggyDomainError('pluggy_account_not_found');
    if (error.kind === 'login_required') throw pluggyDomainError('pluggy_login_required');
    throw pluggyDomainError('pluggy_unavailable');
  }
  throw error;
}

// ---------------------------------------------------------------------------
// Credencial Pluggy Passport do usuário (cifrada; nunca devolvida)
// ---------------------------------------------------------------------------

const credContext = (userId: string, field: 'client_id' | 'client_secret') => `${userId}:${field}`;

/** Grava (ou substitui) a credencial do usuário, cifrada com `PLUGGY_CRED_KEY`. */
export async function savePluggyCredentials(
  db: Database,
  userId: string,
  credentials: PluggyCredentials,
): Promise<void> {
  const values = {
    userId,
    clientIdEnc: encryptPluggySecret(credentials.clientId, credContext(userId, 'client_id')),
    clientSecretEnc: encryptPluggySecret(credentials.clientSecret, credContext(userId, 'client_secret')),
    keyVersion: PLUGGY_CRED_KEY_VERSION,
  };
  await db
    .insert(pluggyCredentials)
    .values(values)
    .onConflictDoUpdate({
      target: pluggyCredentials.userId,
      set: { clientIdEnc: values.clientIdEnc, clientSecretEnc: values.clientSecretEnc, keyVersion: values.keyVersion },
    });
}

/** O usuário já cadastrou a credencial? (Só o fato — nunca o conteúdo.) */
export async function hasPluggyCredentials(db: Database, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ userId: pluggyCredentials.userId })
    .from(pluggyCredentials)
    .where(eq(pluggyCredentials.userId, userId))
    .limit(1);
  return Boolean(row);
}

/**
 * Credencial decifrada, SÓ para a chamada à Pluggy (nunca logar/devolver).
 * `null` se o usuário não cadastrou.
 */
export async function loadPluggyCredentials(db: Database, userId: string): Promise<PluggyCredentials | null> {
  const [row] = await db
    .select({ clientIdEnc: pluggyCredentials.clientIdEnc, clientSecretEnc: pluggyCredentials.clientSecretEnc })
    .from(pluggyCredentials)
    .where(eq(pluggyCredentials.userId, userId))
    .limit(1);
  if (!row) return null;
  return {
    clientId: decryptPluggySecret(row.clientIdEnc, credContext(userId, 'client_id')),
    clientSecret: decryptPluggySecret(row.clientSecretEnc, credContext(userId, 'client_secret')),
  };
}

async function clientForUser(db: Database, userId: string): Promise<PluggyClient> {
  const credentials = await loadPluggyCredentials(db, userId);
  if (!credentials) throw pluggyDomainError('pluggy_credentials_missing');
  return createPluggyClient(credentials, { signal: AbortSignal.timeout(15_000) });
}

/** Token do widget Pluggy Connect com a credencial do usuário (`itemId` ⇒ reconectar um item). */
export async function createPluggyConnectToken(ctx: WalletContext, itemId?: string): Promise<string> {
  const client = await clientForUser(ctx.db, ctx.userId);
  return client.createConnectToken(itemId).catch(fromApiError);
}

export interface PluggyItemAccountView {
  pluggyAccountId: string;
  name: string;
  number: string | null;
  subtype: string;
  /** Só corrente/poupança em BRL podem ser vinculadas nesta fase. */
  linkable: boolean;
}

function isLinkablePluggyAccount(a: PluggyAccount): boolean {
  return (
    a.type === 'BANK' &&
    PLUGGY_LINKABLE_SUBTYPES.includes(a.subtype) &&
    a.currencyCode === 'BRL' &&
    balanceToCents(a.balance) !== null
  );
}

/** Contas bancárias de um item (para o usuário escolher qual vincular). */
export async function listPluggyItemAccounts(ctx: WalletContext, itemId: string): Promise<PluggyItemAccountView[]> {
  const client = await clientForUser(ctx.db, ctx.userId);
  const accounts = await client.listAccounts(itemId).catch(fromApiError);
  return accounts.map((a) => ({
    pluggyAccountId: a.id,
    name: a.name,
    number: a.number,
    subtype: a.subtype,
    linkable: isLinkablePluggyAccount(a),
  }));
}

// ---------------------------------------------------------------------------
// Prévia e confirmação
// ---------------------------------------------------------------------------

export interface PluggyLinkInput {
  /** `item_id` devolvido pelo widget Pluggy Connect. */
  itemId: string;
  pluggyAccountId: string;
  /** Conta do app que vira espelho do banco. */
  accountId: string;
  /** YYYY-MM-DD; padrão = ontem. Lançamentos até esta data ficam como estão. */
  cutoffDate?: string;
}

export interface PluggyLinkBlockers {
  recurringRules: { id: string; description: string; amountCents: number }[];
  autoPayBills: { id: string; description: string; amountCents: number; dueDate: string }[];
}

export interface PostCutoffTransactionView {
  id: string;
  type: 'income' | 'expense' | 'transfer';
  amountCents: number;
  occurredOn: string;
  description: string;
  source: string;
  /** Há transação do banco de mesmo valor e direção a ±3 dias (provavelmente a mesma). */
  matchesBankTransaction: boolean;
}

export interface PluggyLinkPreview {
  accountId: string;
  accountName: string;
  institutionName: string | null;
  pluggyAccount: { id: string; name: string; number: string | null; subtype: string };
  cutoffDate: string;
  /** `pluggy_sync_started_on` que será gravado (= corte + 1 dia). */
  syncStartsOn: string;
  bankBalanceCents: number;
  /** Σ com sinal das transações POSTED do banco com data > corte. */
  bankPostedAfterCutoffCents: number;
  bankBalanceAtCutoffCents: number;
  currentInitialBalanceCents: number;
  /** Σ com sinal dos lançamentos não apagados da conta com data <= corte. */
  ledgerUntilCutoffCents: number;
  newInitialBalanceCents: number;
  blockers: PluggyLinkBlockers;
  /**
   * Lançamentos da conta depois do corte: precisam ser apagados/mesclados
   * antes de confirmar. Fora os já importados desta mesma conta da Pluggy
   * (revinculação — ver `isAlreadyImportedFromBank`), que ficam como estão.
   */
  postCutoffTransactions: PostCutoffTransactionView[];
  warnings: {
    /** Orçamento base zero ativo: mudar o saldo inicial altera o valor "a distribuir". */
    zeroBasedActive: boolean;
    /** A conta era a padrão: a carteira fica sem conta padrão até o usuário escolher outra. */
    wasDefaultAccount: boolean;
  };
  canConfirm: boolean;
}

type AccountRow = typeof financialAccounts.$inferSelect;

function resolveCutoff(cutoffDate: string | undefined, today: string): string {
  const yesterday = addDays(today, -1);
  const cutoff = cutoffDate ?? yesterday;
  if (cutoff > yesterday || cutoff < addDays(today, -MAX_CUTOFF_AGE_DAYS)) {
    throw pluggyDomainError('pluggy_invalid_cutoff');
  }
  return cutoff;
}

function assertLinkableAccount(account: AccountRow | undefined): asserts account is AccountRow {
  if (!account || account.archivedAt) throw new PluggyError(404, 'account_not_found', 'Conta não encontrada.');
  if (account.provider === 'pluggy') throw pluggyDomainError('pluggy_account_already_linked');
  if (!(LINKABLE_ACCOUNT_TYPES as readonly string[]).includes(account.type)) {
    throw pluggyDomainError('pluggy_account_unsupported');
  }
}

async function loadAccount(ctx: WalletContext, accountId: string, forUpdate = false) {
  const query = ctx.db
    .select()
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  const [row] = forUpdate ? await query.for('update') : await query;
  return row;
}

/**
 * Conexões ativas do usuário (todas as carteiras). A conexão do mesmo item
 * nesta carteira não conta: vincular outra conta do mesmo login não cria
 * conexão nova.
 */
async function assertConnectionLimit(ctx: WalletContext, itemId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ count: sql<number>`count(*)::int` })
    .from(pluggyConnections)
    .where(
      and(
        eq(pluggyConnections.userId, ctx.userId),
        eq(pluggyConnections.status, 'active'),
        sql`not (${pluggyConnections.walletId} = ${ctx.walletId} and ${pluggyConnections.itemId} = ${itemId})`,
      ),
    );
  if ((row?.count ?? 0) >= PLUGGY_MAX_CONNECTIONS_PER_USER) throw pluggyDomainError('pluggy_connection_limit');
}

async function assertBankAccountNotLinked(ctx: WalletContext, pluggyAccountId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ id: financialAccounts.id })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.pluggyAccountId, pluggyAccountId)))
    .limit(1);
  if (row) throw pluggyDomainError('pluggy_account_already_linked');
}

interface BankSnapshot {
  institutionName: string | null;
  account: PluggyAccount;
  balanceCents: number;
  /** POSTED com data > corte (até hoje). */
  postedAfterCutoff: PluggyEntry[];
}

/** Toda a parte de I/O externo da vinculação (sempre FORA de transação de banco). */
async function fetchBankSnapshot(
  ctx: WalletContext,
  input: PluggyLinkInput,
  cutoff: string,
  today: string,
): Promise<BankSnapshot> {
  const client = await clientForUser(ctx.db, ctx.userId);
  try {
    const item = await client.getItem(input.itemId);
    if (itemNeedsLogin(item)) throw new PluggyApiError('login_required');
    const accounts = await client.listAccounts(input.itemId);
    const account = accounts.find((a) => a.id === input.pluggyAccountId);
    if (!account) throw new PluggyApiError('not_found');
    if (!isLinkablePluggyAccount(account)) throw pluggyDomainError('pluggy_account_unsupported');
    const raw = await client.listTransactions(account.id, addDays(cutoff, 1), today);
    const postedAfterCutoff = raw
      .map(toPluggyEntry)
      .filter((e): e is PluggyEntry => e !== null && e.posted && e.occurredOn > cutoff);
    return {
      institutionName: item.connectorName,
      account,
      balanceCents: balanceToCents(account.balance) ?? 0,
      postedAfterCutoff,
    };
  } catch (error) {
    if (error instanceof PluggyError) throw error;
    return fromApiError(error);
  }
}

const signedEntry = (e: { type: string; amountCents: number }) => (e.type === 'income' ? e.amountCents : -e.amountCents);

interface LedgerSnapshot {
  ledgerUntilCutoffCents: number;
  blockers: PluggyLinkBlockers;
  postCutoff: { id: string; type: 'income' | 'expense' | 'transfer'; amountCents: number; occurredOn: string; description: string; source: string }[];
}

/**
 * Lançamento depois do corte que JÁ é a mesma transação do banco: importado
 * pelo sync (`source='pluggy'`) de uma vinculação anterior desta MESMA conta
 * da Pluggy — `external_id` presente nas POSTED do banco depois do corte, com
 * mesmo tipo e valor. Não bloqueia a revinculação: ele já entra na conta do
 * saldo por conta própria (o sync não o reimporta, ver `existingExternalIds`
 * em `dal/pluggySync.ts`), então a fórmula continua fechando. Exigir apagá-lo
 * perderia o lançamento para sempre — o sync ignora `deleted_at` de propósito
 * e nunca o recriaria.
 */
function isAlreadyImportedFromBank(
  t: { type: string; amountCents: number; source: string; externalId: string | null },
  bankById: Map<string, PluggyEntry>,
): boolean {
  if (t.source !== 'pluggy' || !t.externalId) return false;
  const bankEntry = bankById.get(t.externalId);
  return bankEntry !== undefined && bankEntry.type === t.type && bankEntry.amountCents === t.amountCents;
}

/**
 * Parte do banco de dados do app (roda em `ctx.db` ou dentro da transação de
 * confirmação). `bankPostedAfterCutoff`: POSTED do banco depois do corte, para
 * não contar como pendência o que já foi importado dessa conta da Pluggy.
 */
async function readLedgerSnapshot(
  ctx: WalletContext,
  accountId: string,
  cutoff: string,
  bankPostedAfterCutoff: PluggyEntry[],
): Promise<LedgerSnapshot> {
  const sumResult = (await ctx.db.execute(sql`
    with legs as (${signedTransactionLegsSql(ctx.walletId)})
    select coalesce(sum(legs.signed_cents), 0)::bigint as "total"
    from legs
    where legs.account_id = ${accountId} and legs.occurred_on <= ${cutoff}
  `)) as unknown as { rows: { total: number | string }[] };

  const [rules, autoPay, postCutoff] = await Promise.all([
    ctx.db
      .select({ id: recurringRules.id, description: recurringRules.description, amountCents: recurringRules.amountCents })
      .from(recurringRules)
      .where(
        and(
          eq(recurringRules.walletId, ctx.walletId),
          eq(recurringRules.accountId, accountId),
          eq(recurringRules.active, true),
        ),
      )
      .orderBy(asc(recurringRules.description)),
    ctx.db
      .select({ id: bills.id, description: bills.description, amountCents: bills.amountCents, dueDate: bills.dueDate })
      .from(bills)
      .where(
        and(
          eq(bills.walletId, ctx.walletId),
          eq(bills.accountId, accountId),
          eq(bills.autoPay, true),
          eq(bills.status, 'pending'),
        ),
      )
      .orderBy(asc(bills.dueDate)),
    ctx.db
      .select({
        id: transactions.id,
        type: transactions.type,
        amountCents: transactions.amountCents,
        occurredOn: transactions.occurredOn,
        description: transactions.description,
        source: transactions.source,
        externalId: transactions.externalId,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.walletId, ctx.walletId),
          eq(transactions.accountId, accountId),
          isNull(transactions.deletedAt),
          gt(transactions.occurredOn, cutoff),
        ),
      )
      .orderBy(asc(transactions.occurredOn), asc(transactions.id)),
  ]);

  const bankById = new Map(bankPostedAfterCutoff.map((e) => [e.externalId, e]));
  return {
    ledgerUntilCutoffCents: Number(sumResult.rows[0]?.total ?? 0),
    blockers: { recurringRules: rules, autoPayBills: autoPay },
    postCutoff: postCutoff
      .filter((t) => !isAlreadyImportedFromBank(t, bankById))
      .map((t) => ({
        id: t.id,
        type: t.type,
        amountCents: t.amountCents,
        occurredOn: t.occurredOn,
        description: t.description,
        source: t.source,
      })),
  };
}

function hasBlockers(ledger: LedgerSnapshot): boolean {
  return (
    ledger.blockers.recurringRules.length > 0 ||
    ledger.blockers.autoPayBills.length > 0 ||
    ledger.postCutoff.length > 0
  );
}

function computeNewInitialBalance(bank: BankSnapshot, ledger: LedgerSnapshot) {
  const bankPostedAfterCutoffCents = bank.postedAfterCutoff.reduce((sum, e) => sum + signedEntry(e), 0);
  const bankBalanceAtCutoffCents = bank.balanceCents - bankPostedAfterCutoffCents;
  return {
    bankPostedAfterCutoffCents,
    bankBalanceAtCutoffCents,
    newInitialBalanceCents: bankBalanceAtCutoffCents - ledger.ledgerUntilCutoffCents,
  };
}

/** Validações comuns de prévia/confirmação, antes do I/O. */
async function prepare(ctx: WalletContext, input: PluggyLinkInput, today: string) {
  const cutoff = resolveCutoff(input.cutoffDate, today);
  const account = await loadAccount(ctx, input.accountId);
  assertLinkableAccount(account);
  await assertConnectionLimit(ctx, input.itemId);
  await assertBankAccountNotLinked(ctx, input.pluggyAccountId);
  return { cutoff, account };
}

/** Prévia da vinculação — nada é gravado (nem no app, nem na Pluggy). */
export async function previewLinkPluggyAccount(
  ctx: WalletContext,
  input: PluggyLinkInput,
  today: string = todayIso(),
): Promise<PluggyLinkPreview> {
  const { cutoff, account } = await prepare(ctx, input, today);
  const bank = await fetchBankSnapshot(ctx, input, cutoff, today);
  const ledger = await readLedgerSnapshot(ctx, account.id, cutoff, bank.postedAfterCutoff);
  const totals = computeNewInitialBalance(bank, ledger);
  const zeroBasedActive = (await getWalletBudgetMode(ctx)).mode === 'zero_based';

  return {
    accountId: account.id,
    accountName: account.name,
    institutionName: bank.institutionName,
    pluggyAccount: {
      id: bank.account.id,
      name: bank.account.name,
      number: bank.account.number,
      subtype: bank.account.subtype,
    },
    cutoffDate: cutoff,
    syncStartsOn: addDays(cutoff, 1),
    bankBalanceCents: bank.balanceCents,
    ...totals,
    currentInitialBalanceCents: account.initialBalanceCents,
    ledgerUntilCutoffCents: ledger.ledgerUntilCutoffCents,
    blockers: ledger.blockers,
    postCutoffTransactions: ledger.postCutoff.map((t) => ({
      ...t,
      matchesBankTransaction:
        t.type !== 'transfer' &&
        bank.postedAfterCutoff.some(
          (e) =>
            e.type === t.type &&
            e.amountCents === t.amountCents &&
            diffDaysAbs(e.occurredOn, t.occurredOn) <= MATCH_WINDOW_DAYS,
        ),
    })),
    warnings: {
      zeroBasedActive: zeroBasedActive && totals.newInitialBalanceCents !== account.initialBalanceCents,
      wasDefaultAccount: account.isDefault,
    },
    canConfirm: !hasBlockers(ledger),
  };
}

export interface PluggyLinkResult {
  accountId: string;
  connectionId: string;
  newInitialBalanceCents: number;
  syncStartsOn: string;
}

/**
 * Confirma a vinculação. `expectedNewInitialBalanceCents` (o valor mostrado
 * na prévia) ⇒ 409 `pluggy_preview_stale` se o recálculo der diferente, para
 * nunca gravar um saldo que o usuário não viu.
 */
export async function linkPluggyAccount(
  ctx: WalletContext,
  input: PluggyLinkInput & { expectedNewInitialBalanceCents?: number },
  today: string = todayIso(),
): Promise<PluggyLinkResult> {
  const { cutoff } = await prepare(ctx, input, today);
  // I/O externo antes (e fora) da transação.
  const bank = await fetchBankSnapshot(ctx, input, cutoff, today);
  const syncStartsOn = addDays(cutoff, 1);

  return ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    // Serializa vinculações do mesmo usuário (limite de conexões sem corrida).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pluggy_link:${ctx.userId}`}))`);
    const account = await loadAccount(txCtx, input.accountId, true);
    assertLinkableAccount(account);
    await assertConnectionLimit(txCtx, input.itemId);
    await assertBankAccountNotLinked(txCtx, input.pluggyAccountId);

    const ledger = await readLedgerSnapshot(txCtx, account.id, cutoff, bank.postedAfterCutoff);
    if (hasBlockers(ledger)) throw pluggyDomainError('pluggy_link_blocked');
    const { newInitialBalanceCents } = computeNewInitialBalance(bank, ledger);
    if (
      input.expectedNewInitialBalanceCents !== undefined &&
      input.expectedNewInitialBalanceCents !== newInitialBalanceCents
    ) {
      throw pluggyDomainError('pluggy_preview_stale');
    }

    const [existing] = await tx
      .select({ id: pluggyConnections.id })
      .from(pluggyConnections)
      .where(and(eq(pluggyConnections.walletId, ctx.walletId), eq(pluggyConnections.itemId, input.itemId)))
      .limit(1)
      .for('update');
    let connectionId: string;
    if (existing) {
      await tx
        .update(pluggyConnections)
        .set({ status: 'active', userId: ctx.userId, institutionName: bank.institutionName })
        .where(and(eq(pluggyConnections.walletId, ctx.walletId), eq(pluggyConnections.id, existing.id)));
      connectionId = existing.id;
    } else {
      const [created] = await tx
        .insert(pluggyConnections)
        .values({
          walletId: ctx.walletId,
          userId: ctx.userId,
          itemId: input.itemId,
          institutionName: bank.institutionName,
        })
        .returning({ id: pluggyConnections.id });
      if (!created) throw new Error('Falha ao criar a conexão.');
      connectionId = created.id;
    }

    await tx
      .update(financialAccounts)
      .set({
        provider: 'pluggy',
        isDefault: false,
        initialBalanceCents: newInitialBalanceCents,
        pluggyItemId: input.itemId,
        pluggyAccountId: input.pluggyAccountId,
        pluggySyncStartedOn: syncStartsOn,
        bankBalanceCents: bank.balanceCents,
        bankBalanceAt: new Date(),
        // Primeiro sync roda já na próxima chamada de /sync (sem a janela de 50 min).
        lastSyncedAt: null,
        syncClaimedAt: null,
        syncStatus: null,
        syncError: null,
      })
      .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, account.id)));

    return { accountId: account.id, connectionId, newInitialBalanceCents, syncStartsOn };
  });
}

/**
 * Desvincula: a conta volta a ser manual (lançamentos importados ficam como
 * estão). Sem nenhuma outra conta da carteira usando o item, a conexão vira
 * `disconnected` (libera a vaga no limite de 5). O item NÃO é apagado na
 * Pluggy (o usuário gerencia isso no painel da Pluggy).
 */
export async function unlinkPluggyAccount(ctx: WalletContext, accountId: string): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const txCtx: WalletContext = { ...ctx, db: tx };
    const account = await loadAccount(txCtx, accountId, true);
    if (!account) throw new PluggyError(404, 'account_not_found', 'Conta não encontrada.');
    if (account.provider !== 'pluggy') throw pluggyDomainError('pluggy_account_not_linked');
    // Reivindicação de sync viva (< 10 min): o sync ainda vai gravar nesta conta.
    if (account.syncClaimedAt && Date.now() - account.syncClaimedAt.getTime() < 10 * 60_000) {
      throw pluggyDomainError('pluggy_sync_in_progress');
    }

    await tx
      .update(financialAccounts)
      .set({
        provider: 'manual',
        pluggyItemId: null,
        pluggyAccountId: null,
        pluggySyncStartedOn: null,
        bankBalanceCents: null,
        bankBalanceAt: null,
        lastSyncedAt: null,
        syncClaimedAt: null,
        syncStatus: null,
        syncError: null,
      })
      .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)));

    const itemId = account.pluggyItemId;
    if (!itemId) return;
    const [stillUsed] = await tx
      .select({ id: financialAccounts.id })
      .from(financialAccounts)
      .where(
        and(
          eq(financialAccounts.walletId, ctx.walletId),
          eq(financialAccounts.pluggyItemId, itemId),
          eq(financialAccounts.provider, 'pluggy'),
          ne(financialAccounts.id, accountId),
        ),
      )
      .limit(1);
    if (!stillUsed) {
      await tx
        .update(pluggyConnections)
        .set({ status: 'disconnected' })
        .where(and(eq(pluggyConnections.walletId, ctx.walletId), eq(pluggyConnections.itemId, itemId)));
    }
  });
}
