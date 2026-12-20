import 'server-only';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, type SQL } from 'drizzle-orm';
import { categories, financialAccounts, importBatches, importRows, transactions } from '@/server/db/schema';
import { buildCategoryHistory, suggestCategory, type CategorizationData } from '@/server/import/categorize';
import { parseCsv } from '@/server/import/csv';
import {
  addDays,
  DEDUP_WINDOW_DAYS,
  describeUniqueViolation,
  eligibleCandidatesForRow,
  resolveCrossSourceMatches,
  stageImportRows,
  toPossibleDuplicate,
  type ParsedImportRow,
  type StagedImportRow,
} from '@/server/import/dedup';
import { parseOfx } from '@/server/import/ofx';
import type { Database, PossibleDuplicate, Transaction, WalletContext } from './context';
import { listUnreconciledTransactions } from './dedupCandidates';

/**
 * Importação CSV/OFX (§5.3): criar batch (prévia) → revisar linhas →
 * confirmar (transação única, `FOR UPDATE`) → desfazer (soft-delete).
 * Todo acesso é filtrado por `ctx.walletId`.
 */

export type ImportBatch = typeof importBatches.$inferSelect;
export type ImportRow = typeof importRows.$inferSelect;
export type ImportFormat = ImportBatch['format'];
export type ImportRowDecision = ImportRow['decision'];

export type ImportErrorCode =
  | 'account_not_found'
  | 'parse_error'
  | 'empty_file'
  | 'batch_not_found'
  | 'row_not_found'
  | 'invalid_status'
  | 'invalid_decision'
  | 'category_not_found'
  | 'transaction_not_found'
  | 'file_already_imported'
  | 'undo_expired'
  | 'conflict';

export class ImportError extends Error {
  constructor(
    readonly code: ImportErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ImportError';
  }
}

/** Prazo para "Desfazer importação" (§5.3.4). */
export const UNDO_WINDOW_DAYS = 7;
const INSERT_CHUNK = 500;

/** Estado anterior gravado no batch — só ids/valores, sem descrições (§5.3.3). */
export interface ImportUndoPayload {
  version: 1;
  insertedTransactionIds: string[];
  matched: Array<{
    id: string;
    reconciledAt: string | null;
    fitid: string | null;
    importFingerprint: string | null;
    accountId: string;
    accountInferred: boolean;
    importBatchId: string | null;
  }>;
}

export interface ImportPreviewRow extends ImportRow {
  /** Candidatos ainda disponíveis (para `match`/`possible_match`) — base da revisão humana (camada 3). */
  candidates: PossibleDuplicate[];
}

export interface ImportPreview {
  batch: ImportBatch;
  rows: ImportPreviewRow[];
  counts: Record<ImportRowDecision, number>;
  /** Mesmo arquivo já confirmado nesta conta (aviso "arquivo já importado"). */
  alreadyImported: boolean;
}

export type CommitImportResult =
  | {
      status: 'committed';
      batch: ImportBatch;
      insertedTransactionIds: string[];
      matchedTransactionIds: string[];
      /** Linhas `duplicate` + inserts que bateram em UNIQUE no commit. */
      duplicates: number;
    }
  | {
      status: 'needs_review';
      /** Linhas `possible_match` (pendentes ou rebaixadas na revalidação). Nada foi gravado. */
      rowIds: string[];
    };

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

function sourceForFormat(format: ImportFormat): Transaction['source'] {
  return format === 'csv' ? 'import_csv' : 'import_ofx';
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function emptyCounts(): Record<ImportRowDecision, number> {
  return { new: 0, duplicate: 0, match: 0, possible_match: 0, skip: 0 };
}

async function loadCategorizationData(db: Database, walletId: string): Promise<CategorizationData> {
  const active = await db
    .select({ id: categories.id, kind: categories.kind, nameNormalized: categories.nameNormalized })
    .from(categories)
    .where(and(eq(categories.walletId, walletId), isNull(categories.archivedAt)));
  const recent = await db
    .select({ type: transactions.type, description: transactions.description, categoryId: transactions.categoryId })
    .from(transactions)
    .where(
      and(
        eq(transactions.walletId, walletId),
        isNull(transactions.deletedAt),
        isNotNull(transactions.categoryId),
        ne(transactions.type, 'transfer'),
      ),
    )
    .orderBy(desc(transactions.occurredOn), desc(transactions.createdAt))
    .limit(2000);
  return { categories: active, history: buildCategoryHistory(recent) };
}

async function lockBatch(tx: Tx, ctx: WalletContext, batchId: string): Promise<ImportBatch> {
  const [batch] = await tx
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.walletId, ctx.walletId), eq(importBatches.id, batchId)))
    .for('update');
  if (!batch) throw new ImportError('batch_not_found', 'Importação não encontrada.');
  return batch;
}

function requirePreview(batch: ImportBatch): void {
  if (batch.status !== 'preview') {
    throw new ImportError(
      'invalid_status',
      batch.status === 'committed' ? 'Esta importação já foi confirmada.' : 'Esta importação não está mais em prévia.',
    );
  }
}

async function isFileAlreadyCommitted(db: Database, batch: ImportBatch): Promise<boolean> {
  const [hit] = await db
    .select({ id: importBatches.id })
    .from(importBatches)
    .where(
      and(
        eq(importBatches.walletId, batch.walletId),
        eq(importBatches.accountId, batch.accountId),
        eq(importBatches.fileSha256, batch.fileSha256),
        eq(importBatches.status, 'committed'),
        ne(importBatches.id, batch.id),
      ),
    )
    .limit(1);
  return Boolean(hit);
}

// ---------------------------------------------------------------------------
// Criação da prévia
// ---------------------------------------------------------------------------

export interface CreateImportBatchInput {
  accountId: string;
  format: ImportFormat;
  /** Conteúdo bruto do arquivo (o parser detecta encoding). */
  content: Buffer | string;
}

/**
 * Parseia o arquivo, roda as camadas 1–2 e grava `import_batches(status='preview')`
 * + `import_rows`. Nada é lançado em `transactions` aqui.
 */
export async function createImportBatch(ctx: WalletContext, input: CreateImportBatchInput): Promise<ImportPreview> {
  const [account] = await ctx.db
    .select({ id: financialAccounts.id })
    .from(financialAccounts)
    .where(
      and(
        eq(financialAccounts.walletId, ctx.walletId),
        eq(financialAccounts.id, input.accountId),
        isNull(financialAccounts.archivedAt),
      ),
    )
    .limit(1);
  if (!account) throw new ImportError('account_not_found', 'Conta não encontrada.');

  let parsed: ParsedImportRow[];
  try {
    parsed = input.format === 'csv' ? parseCsv(input.content) : parseOfx(input.content);
  } catch (error) {
    throw new ImportError('parse_error', error instanceof Error ? error.message : 'Arquivo inválido.');
  }
  if (parsed.length === 0) throw new ImportError('empty_file', 'O arquivo não tem lançamentos.');

  const fileSha256 = createHash('sha256').update(input.content).digest('hex');
  const staged = stageImportRows(input.accountId, parsed);

  // Camada 1: chaves já existentes (não apagadas) nesta conta.
  const fitids = staged.flatMap((r) => (r.fitid ? [r.fitid] : []));
  const fingerprints = staged.flatMap((r) => (r.fitid ? [] : [r.fingerprint]));
  const keyConditions: SQL[] = [];
  if (fitids.length) keyConditions.push(inArray(transactions.fitid, fitids));
  if (fingerprints.length) keyConditions.push(inArray(transactions.importFingerprint, fingerprints));
  const existingKeys = keyConditions.length
    ? await ctx.db
        .select({ fitid: transactions.fitid, importFingerprint: transactions.importFingerprint })
        .from(transactions)
        .where(
          and(
            eq(transactions.walletId, ctx.walletId),
            eq(transactions.accountId, input.accountId),
            isNull(transactions.deletedAt),
            or(...keyConditions),
          ),
        )
    : [];
  const existingFitids = new Set(existingKeys.flatMap((k) => (k.fitid ? [k.fitid] : [])));
  const existingFingerprints = new Set(existingKeys.flatMap((k) => (k.importFingerprint ? [k.importFingerprint] : [])));
  const isDuplicate = (r: StagedImportRow) =>
    r.fitid ? existingFitids.has(r.fitid) : existingFingerprints.has(r.fingerprint);

  // Camada 2: uma única busca cobrindo o período do arquivo ±3 dias.
  const pending = staged.filter((r) => !isDuplicate(r));
  const dates = pending.map((r) => r.occurredOn).sort();
  const candidates =
    dates.length > 0
      ? await listUnreconciledTransactions(ctx.db, {
          walletId: ctx.walletId,
          from: addDays(dates[0]!, -DEDUP_WINDOW_DAYS),
          to: addDays(dates[dates.length - 1]!, DEDUP_WINDOW_DAYS),
          accountId: input.accountId,
        })
      : [];
  const crossSource = resolveCrossSourceMatches(pending, candidates, input.accountId, input.format);

  const categorization = await loadCategorizationData(ctx.db, ctx.walletId);

  const rowValues = staged.map((r) => {
    const result = crossSource.get(r.rowIndex);
    const decision: ImportRowDecision = result ? result.decision : 'duplicate';
    return {
      walletId: ctx.walletId,
      rowIndex: r.rowIndex,
      occurredOn: r.occurredOn,
      amountCents: r.amountCents,
      type: r.type,
      description: r.description,
      fitid: r.fitid,
      fingerprint: r.fingerprint,
      decision,
      matchedTransactionId: result?.matchedTransactionId ?? null,
      suggestedCategoryId: decision === 'duplicate' ? null : suggestCategory(r, categorization),
    };
  });
  const counts = emptyCounts();
  for (const r of rowValues) counts[r.decision] += 1;

  const batchId = await ctx.db.transaction(async (tx) => {
    const [batch] = await tx
      .insert(importBatches)
      .values({
        walletId: ctx.walletId,
        accountId: input.accountId,
        uploadedByUserId: ctx.userId,
        format: input.format,
        fileSha256,
        status: 'preview',
        rowsTotal: staged.length,
        rowsNew: counts.new,
        rowsDuplicate: counts.duplicate,
        rowsMatched: counts.match,
      })
      .returning({ id: importBatches.id });
    if (!batch) throw new Error('falha ao criar import_batches');
    for (const part of chunk(rowValues, INSERT_CHUNK)) {
      await tx.insert(importRows).values(part.map((r) => ({ ...r, batchId: batch.id })));
    }
    return batch.id;
  });

  return getImportPreview(ctx, batchId);
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

export async function getImportPreview(ctx: WalletContext, batchId: string): Promise<ImportPreview> {
  const [batch] = await ctx.db
    .select()
    .from(importBatches)
    .where(and(eq(importBatches.walletId, ctx.walletId), eq(importBatches.id, batchId)))
    .limit(1);
  if (!batch) throw new ImportError('batch_not_found', 'Importação não encontrada.');

  const rows = await ctx.db
    .select()
    .from(importRows)
    .where(and(eq(importRows.walletId, ctx.walletId), eq(importRows.batchId, batch.id)))
    .orderBy(asc(importRows.rowIndex));

  // Candidatos ao vivo para a revisão (podem ter mudado desde a prévia).
  const reviewRows = rows.filter((r) => r.decision === 'match' || r.decision === 'possible_match');
  const dates = reviewRows.map((r) => r.occurredOn).sort();
  const candidates =
    dates.length > 0
      ? await listUnreconciledTransactions(ctx.db, {
          walletId: ctx.walletId,
          from: addDays(dates[0]!, -DEDUP_WINDOW_DAYS),
          to: addDays(dates[dates.length - 1]!, DEDUP_WINDOW_DAYS),
          accountId: batch.accountId,
        })
      : [];

  const counts = emptyCounts();
  const previewRows = rows.map((row) => {
    counts[row.decision] += 1;
    const isReview = row.decision === 'match' || row.decision === 'possible_match';
    return {
      ...row,
      candidates: isReview
        ? eligibleCandidatesForRow(row, candidates, batch.accountId, batch.format).map((s) =>
            toPossibleDuplicate(s.candidate),
          )
        : [],
    };
  });

  return { batch, rows: previewRows, counts, alreadyImported: await isFileAlreadyCommitted(ctx.db, batch) };
}

export async function listImportBatches(ctx: WalletContext, options: { limit?: number } = {}): Promise<ImportBatch[]> {
  return ctx.db
    .select()
    .from(importBatches)
    .where(eq(importBatches.walletId, ctx.walletId))
    .orderBy(desc(importBatches.createdAt))
    .limit(Math.min(Math.max(options.limit ?? 20, 1), 100));
}

// ---------------------------------------------------------------------------
// Revisão (camada 3)
// ---------------------------------------------------------------------------

export interface SetImportRowDecisionInput {
  batchId: string;
  rowId: string;
  /** Decisões que o usuário pode escolher; `duplicate`/`possible_match` são do sistema. */
  decision: 'new' | 'match' | 'skip';
  /** Para `match`: lançamento escolhido (padrão: o sugerido na linha). */
  matchedTransactionId?: string;
  /** `undefined` mantém; `null` ⇒ "A revisar". */
  categoryId?: string | null;
}

export async function setImportRowDecision(ctx: WalletContext, input: SetImportRowDecisionInput): Promise<ImportRow> {
  return ctx.db.transaction(async (tx) => {
    const batch = await lockBatch(tx, ctx, input.batchId);
    requirePreview(batch);

    const [row] = await tx
      .select()
      .from(importRows)
      .where(
        and(eq(importRows.walletId, ctx.walletId), eq(importRows.batchId, batch.id), eq(importRows.id, input.rowId)),
      )
      .limit(1);
    if (!row) throw new ImportError('row_not_found', 'Linha não encontrada.');
    if (!(['new', 'match', 'skip'] as const).includes(input.decision)) {
      throw new ImportError('invalid_decision', 'Decisão inválida.');
    }
    if (row.decision === 'duplicate' && input.decision !== 'skip') {
      throw new ImportError('invalid_decision', 'Linha já existente só pode ser ignorada.');
    }

    let matchedTransactionId: string | null = null;
    if (input.decision === 'match') {
      matchedTransactionId = input.matchedTransactionId ?? row.matchedTransactionId;
      if (!matchedTransactionId) throw new ImportError('invalid_decision', 'Escolha o lançamento a casar.');
      const [target] = await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.walletId, ctx.walletId),
            eq(transactions.id, matchedTransactionId),
            isNull(transactions.deletedAt),
            isNull(transactions.reconciledAt),
            eq(transactions.type, row.type),
            eq(transactions.amountCents, row.amountCents),
          ),
        )
        .limit(1);
      if (!target) throw new ImportError('transaction_not_found', 'Lançamento para casar não encontrado.');
    }

    if (input.categoryId) {
      const [category] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(
          and(
            eq(categories.walletId, ctx.walletId),
            eq(categories.id, input.categoryId),
            eq(categories.kind, row.type === 'income' ? 'income' : 'expense'),
            isNull(categories.archivedAt),
          ),
        )
        .limit(1);
      if (!category) throw new ImportError('category_not_found', 'Categoria não encontrada.');
    }

    const [updated] = await tx
      .update(importRows)
      .set({
        decision: input.decision,
        matchedTransactionId: input.decision === 'match' ? matchedTransactionId : row.matchedTransactionId,
        ...(input.categoryId !== undefined ? { suggestedCategoryId: input.categoryId } : {}),
      })
      .where(and(eq(importRows.walletId, ctx.walletId), eq(importRows.id, row.id)))
      .returning();
    if (!updated) throw new ImportError('row_not_found', 'Linha não encontrada.');
    return updated;
  });
}

/** Descarta uma prévia (apaga o staging). */
export async function discardImportBatch(ctx: WalletContext, batchId: string): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const batch = await lockBatch(tx, ctx, batchId);
    requirePreview(batch);
    await tx.delete(importRows).where(and(eq(importRows.walletId, ctx.walletId), eq(importRows.batchId, batch.id)));
    await tx
      .update(importBatches)
      .set({ status: 'discarded' })
      .where(and(eq(importBatches.walletId, ctx.walletId), eq(importBatches.id, batch.id)));
  });
}

// ---------------------------------------------------------------------------
// Commit (§5.3.3) com revalidação FOR UPDATE (§5.2, correção B2)
// ---------------------------------------------------------------------------

/**
 * Confirma a importação numa única transação:
 * 1. `SELECT … FOR UPDATE` no batch (anti duplo clique: a 2ª chamada espera
 *    e encontra `status='committed'`);
 * 2. relê cada lançamento a casar com `reconciled_at IS NULL … FOR UPDATE`;
 *    se algum já foi reconciliado (outro batch/API concorrente) ou é alvo de
 *    duas linhas, essas linhas caem para `possible_match` e NADA é lançado
 *    (`needs_review`) — nunca sobrescreve um casamento já feito;
 * 3. insere `new` com `ON CONFLICT DO NOTHING` (camada 1 no banco) e aplica
 *    os `match`; grava `undo_payload`, `status='committed'` e apaga o staging.
 */
export async function commitImportBatch(ctx: WalletContext, batchId: string): Promise<CommitImportResult> {
  try {
    return await ctx.db.transaction((tx) => commitInTransaction(tx, ctx, batchId));
  } catch (error) {
    if (error instanceof ImportError) throw error;
    const violation = describeUniqueViolation(error);
    if (violation?.constraint === 'import_batches_committed_file_uq') {
      throw new ImportError('file_already_imported', violation.message);
    }
    if (violation) {
      throw new ImportError('conflict', `${violation.message} Gere a prévia novamente.`);
    }
    throw error;
  }
}

async function commitInTransaction(tx: Tx, ctx: WalletContext, batchId: string): Promise<CommitImportResult> {
  const batch = await lockBatch(tx, ctx, batchId);
  requirePreview(batch);
  if (await isFileAlreadyCommitted(tx, batch)) {
    throw new ImportError('file_already_imported', 'Este arquivo já foi importado nesta conta.');
  }

  const rows = await tx
    .select()
    .from(importRows)
    .where(and(eq(importRows.walletId, ctx.walletId), eq(importRows.batchId, batch.id)))
    .orderBy(asc(importRows.rowIndex));

  // Revalidação dos casamentos.
  const matchRows = rows.filter((r) => r.decision === 'match');
  const targetIds = [...new Set(matchRows.flatMap((r) => (r.matchedTransactionId ? [r.matchedTransactionId] : [])))];
  const lockedTargets = targetIds.length
    ? await tx
        .select({
          id: transactions.id,
          reconciledAt: transactions.reconciledAt,
          fitid: transactions.fitid,
          importFingerprint: transactions.importFingerprint,
          accountId: transactions.accountId,
          accountInferred: transactions.accountInferred,
          importBatchId: transactions.importBatchId,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.walletId, ctx.walletId),
            inArray(transactions.id, targetIds),
            isNull(transactions.reconciledAt),
            isNull(transactions.deletedAt),
          ),
        )
        .for('update')
    : [];
  const targets = new Map(lockedTargets.map((t) => [t.id, t]));

  const claimed = new Set<string>();
  const downgraded: string[] = [];
  const confirmedMatches: Array<{ row: ImportRow; target: (typeof lockedTargets)[number] }> = [];
  for (const row of matchRows) {
    const target = row.matchedTransactionId ? targets.get(row.matchedTransactionId) : undefined;
    if (!target || claimed.has(target.id)) {
      downgraded.push(row.id);
      continue;
    }
    claimed.add(target.id);
    confirmedMatches.push({ row, target });
  }

  if (downgraded.length > 0) {
    await tx
      .update(importRows)
      .set({ decision: 'possible_match' })
      .where(and(eq(importRows.walletId, ctx.walletId), inArray(importRows.id, downgraded)));
  }
  const unresolved = rows.filter((r) => r.decision === 'possible_match').map((r) => r.id);
  if (downgraded.length > 0 || unresolved.length > 0) {
    return { status: 'needs_review', rowIds: [...unresolved, ...downgraded] };
  }

  // Inserts `new` — conflito em UNIQUE parcial ⇒ já existe (conta como duplicado).
  const newRows = rows.filter((r) => r.decision === 'new');
  const insertedTransactionIds: string[] = [];
  for (const part of chunk(newRows, INSERT_CHUNK)) {
    const inserted = await tx
      .insert(transactions)
      .values(
        part.map((r) => ({
          walletId: ctx.walletId,
          accountId: batch.accountId,
          categoryId: r.suggestedCategoryId,
          createdByUserId: ctx.userId,
          type: r.type,
          amountCents: r.amountCents,
          occurredOn: r.occurredOn,
          description: r.description,
          source: sourceForFormat(batch.format),
          fitid: r.fitid,
          importFingerprint: r.fitid ? null : r.fingerprint,
          importBatchId: batch.id,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: transactions.id });
    insertedTransactionIds.push(...inserted.map((t) => t.id));
  }

  // Casamentos: reconcilia o existente (mantém categoria/autor); a chave do
  // formato novo é ADICIONADA, nunca substitui uma já gravada.
  const now = new Date();
  const undoMatched: ImportUndoPayload['matched'] = [];
  for (const { row, target } of confirmedMatches) {
    undoMatched.push({
      id: target.id,
      reconciledAt: target.reconciledAt ? target.reconciledAt.toISOString() : null,
      fitid: target.fitid,
      importFingerprint: target.importFingerprint,
      accountId: target.accountId,
      accountInferred: target.accountInferred,
      importBatchId: target.importBatchId,
    });
    await tx
      .update(transactions)
      .set({
        reconciledAt: now,
        fitid: target.fitid ?? row.fitid,
        importFingerprint: target.importFingerprint ?? (row.fitid ? null : row.fingerprint),
        importBatchId: batch.id,
        ...(target.accountInferred ? { accountId: batch.accountId, accountInferred: false } : {}),
      })
      .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, target.id)));
  }

  const undoPayload: ImportUndoPayload = {
    version: 1,
    insertedTransactionIds,
    matched: undoMatched,
  };
  const duplicates = rows.filter((r) => r.decision === 'duplicate').length + (newRows.length - insertedTransactionIds.length);
  const [committed] = await tx
    .update(importBatches)
    .set({
      status: 'committed',
      committedAt: now,
      rowsNew: insertedTransactionIds.length,
      rowsDuplicate: duplicates,
      rowsMatched: confirmedMatches.length,
      undoPayload,
    })
    .where(and(eq(importBatches.walletId, ctx.walletId), eq(importBatches.id, batch.id)))
    .returning();
  if (!committed) throw new ImportError('batch_not_found', 'Importação não encontrada.');

  await tx.delete(importRows).where(and(eq(importRows.walletId, ctx.walletId), eq(importRows.batchId, batch.id)));

  return {
    status: 'committed',
    batch: committed,
    insertedTransactionIds,
    matchedTransactionIds: confirmedMatches.map((m) => m.target.id),
    duplicates,
  };
}

// ---------------------------------------------------------------------------
// Undo (§5.3.4)
// ---------------------------------------------------------------------------

function parseUndoPayload(value: unknown): ImportUndoPayload {
  const payload = value as Partial<ImportUndoPayload> | null;
  if (!payload || payload.version !== 1 || !Array.isArray(payload.insertedTransactionIds) || !Array.isArray(payload.matched)) {
    throw new ImportError('invalid_status', 'Esta importação não pode ser desfeita.');
  }
  return payload as ImportUndoPayload;
}

/**
 * Desfaz uma importação confirmada (até 7 dias): soft-delete dos lançamentos
 * inseridos e restauração exata dos casados a partir do `undo_payload`. Como
 * os UNIQUE de dedup ignoram `deleted_at IS NOT NULL`, reimportar o mesmo
 * arquivo depois volta a inserir as linhas.
 */
export async function undoImportBatch(ctx: WalletContext, batchId: string): Promise<ImportBatch> {
  return ctx.db.transaction(async (tx) => {
    const batch = await lockBatch(tx, ctx, batchId);
    if (batch.status !== 'committed' || !batch.committedAt) {
      throw new ImportError('invalid_status', 'Só é possível desfazer uma importação confirmada.');
    }
    if (Date.now() - batch.committedAt.getTime() > UNDO_WINDOW_DAYS * 86_400_000) {
      throw new ImportError('undo_expired', `O prazo de ${UNDO_WINDOW_DAYS} dias para desfazer expirou.`);
    }
    const payload = parseUndoPayload(batch.undoPayload);
    const now = new Date();

    if (payload.insertedTransactionIds.length > 0) {
      for (const ids of chunk(payload.insertedTransactionIds, INSERT_CHUNK)) {
        await tx
          .update(transactions)
          .set({ deletedAt: now })
          .where(
            and(eq(transactions.walletId, ctx.walletId), inArray(transactions.id, ids), isNull(transactions.deletedAt)),
          );
      }
    }
    for (const prev of payload.matched) {
      await tx
        .update(transactions)
        .set({
          reconciledAt: prev.reconciledAt ? new Date(prev.reconciledAt) : null,
          fitid: prev.fitid,
          importFingerprint: prev.importFingerprint,
          accountId: prev.accountId,
          accountInferred: prev.accountInferred,
          importBatchId: prev.importBatchId,
        })
        .where(and(eq(transactions.walletId, ctx.walletId), eq(transactions.id, prev.id)));
    }

    const [undone] = await tx
      .update(importBatches)
      .set({ status: 'undone' })
      .where(and(eq(importBatches.walletId, ctx.walletId), eq(importBatches.id, batch.id)))
      .returning();
    if (!undone) throw new ImportError('batch_not_found', 'Importação não encontrada.');
    return undone;
  });
}
