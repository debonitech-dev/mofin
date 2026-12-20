import 'server-only';
import { createHash } from 'node:crypto';
import { normalizeDescription, similarity } from '@/lib/text';
import type { DuplicateCandidate, PossibleDuplicate, Transaction, WalletContext } from '@/server/dal/context';
import { listUnreconciledTransactions, type UnreconciledTransaction } from '@/server/dal/dedupCandidates';

/**
 * Motor de deduplicação (§5).
 *
 * - Camada 1 (idempotência exata): garantida pelos UNIQUE parciais do banco
 *   (`fitid`, `import_fingerprint`, `external_id`, recorrência — todos com
 *   `deleted_at IS NULL`). Aqui só calculamos o fingerprint e traduzimos a
 *   violação de UNIQUE para uma mensagem amigável (`describeUniqueViolation`).
 * - Camada 2 (entre origens): `resolveCrossSourceMatches` (import) e
 *   `checkPossibleDuplicate` (direção inversa, §5.4). Casa contra QUALQUER
 *   lançamento não reconciliado, de qualquer origem (correção B2).
 * - Camada 3 (revisão humana): fora daqui — a prévia expõe os candidatos.
 *
 * Datas são sempre strings `YYYY-MM-DD` (coluna `date` sem fuso).
 */

/** Janela de compensação/cartão em dias (±). */
export const DEDUP_WINDOW_DAYS = 3;
/** |Δdata| até este valor ⇒ casamento automático com 1 candidato. */
const CONFIDENT_MAX_DELTA_DAYS = 1;
/** Similaridade de descrição a partir da qual 1 candidato casa sozinho. */
const CONFIDENT_MIN_SIMILARITY = 0.5;

const DAY_MS = 86_400_000;

type EntryType = Transaction['type'];

// ---------------------------------------------------------------------------
// Datas
// ---------------------------------------------------------------------------

function isoDateToUtcMs(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y ?? NaN, (m ?? NaN) - 1, d ?? NaN);
}

export function addDays(isoDate: string, days: number): string {
  return new Date(isoDateToUtcMs(isoDate) + days * DAY_MS).toISOString().slice(0, 10);
}

export function diffDaysAbs(a: string, b: string): number {
  return Math.round(Math.abs(isoDateToUtcMs(a) - isoDateToUtcMs(b)) / DAY_MS);
}

/** Converte a data do parser (Date em meia-noite UTC) ou string para `YYYY-MM-DD`. */
export function toIsoDate(value: Date | string): string {
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Camada 1 — fingerprint (§5.1)
// ---------------------------------------------------------------------------

export interface FingerprintInput {
  accountId: string;
  occurredOn: string;
  type: EntryType;
  amountCents: number;
  description: string;
  /** Posição entre linhas idênticas (data+tipo+valor+descrição) dentro do arquivo. */
  occurrenceIndex: number;
}

/** `sha256(account_id | occurred_on | type | amount_cents | normalize(description) | occurrence_index)` */
export function computeImportFingerprint(input: FingerprintInput): string {
  return createHash('sha256')
    .update(
      [
        input.accountId,
        input.occurredOn,
        input.type,
        String(input.amountCents),
        normalizeDescription(input.description),
        String(input.occurrenceIndex),
      ].join('|'),
    )
    .digest('hex');
}

export interface ParsedImportRow {
  occurredOn: Date | string;
  amountCents: number;
  type: 'expense' | 'income';
  description: string;
  fitid?: string;
}

export interface StagedImportRow {
  /** 1-based, na ordem do arquivo. */
  rowIndex: number;
  occurredOn: string;
  amountCents: number;
  type: 'expense' | 'income';
  description: string;
  /** `null` se ausente, vazio ou repetido no arquivo (aí vale o fingerprint, §5.5). */
  fitid: string | null;
  fingerprint: string;
}

/**
 * Normaliza as linhas do parser para o staging: data ISO, `occurrence_index`
 * (preserva dois cafés iguais no mesmo dia), fingerprint e FITID efetivo.
 */
export function stageImportRows(accountId: string, rows: readonly ParsedImportRow[]): StagedImportRow[] {
  const fitidCount = new Map<string, number>();
  for (const row of rows) {
    const fitid = row.fitid?.trim();
    if (fitid) fitidCount.set(fitid, (fitidCount.get(fitid) ?? 0) + 1);
  }

  const occurrences = new Map<string, number>();
  return rows.map((row, i) => {
    const occurredOn = toIsoDate(row.occurredOn);
    const key = [occurredOn, row.type, row.amountCents, normalizeDescription(row.description)].join('|');
    const occurrenceIndex = occurrences.get(key) ?? 0;
    occurrences.set(key, occurrenceIndex + 1);

    const fitid = row.fitid?.trim();
    return {
      rowIndex: i + 1,
      occurredOn,
      amountCents: row.amountCents,
      type: row.type,
      description: row.description,
      fitid: fitid && fitidCount.get(fitid) === 1 ? fitid : null,
      fingerprint: computeImportFingerprint({
        accountId,
        occurredOn,
        type: row.type,
        amountCents: row.amountCents,
        description: row.description,
        occurrenceIndex,
      }),
    };
  });
}

// ---------------------------------------------------------------------------
// Camada 2 — casamento entre origens (§5.2)
// ---------------------------------------------------------------------------

export interface CandidateScore {
  candidate: UnreconciledTransaction;
  deltaDays: number;
  similarity: number;
}

interface ComparableEntry {
  occurredOn: string;
  type: EntryType;
  amountCents: number;
  description: string;
}

function scoreCandidate(entry: ComparableEntry, candidate: UnreconciledTransaction): CandidateScore {
  return {
    candidate,
    deltaDays: diffDaysAbs(entry.occurredOn, candidate.occurredOn),
    similarity: similarity(normalizeDescription(entry.description), normalizeDescription(candidate.description)),
  };
}

/** Menor |Δdata| primeiro; empate ⇒ maior similaridade; empate ⇒ id (determinístico). */
function compareScores(a: CandidateScore, b: CandidateScore): number {
  return a.deltaDays - b.deltaDays || b.similarity - a.similarity || a.candidate.id.localeCompare(b.candidate.id);
}

export function isConfidentMatch(score: Pick<CandidateScore, 'deltaDays' | 'similarity'>): boolean {
  return score.deltaDays <= CONFIDENT_MAX_DELTA_DAYS || score.similarity >= CONFIDENT_MIN_SIMILARITY;
}

function isSameAmountWithinWindow(entry: ComparableEntry, candidate: UnreconciledTransaction): boolean {
  return (
    candidate.type === entry.type &&
    candidate.amountCents === entry.amountCents &&
    diffDaysAbs(entry.occurredOn, candidate.occurredOn) <= DEDUP_WINDOW_DAYS
  );
}

/**
 * Candidatos elegíveis para uma linha importada, já ordenados (melhor primeiro).
 *
 * Um lançamento que já carrega uma chave do MESMO formato não pode casar
 * (ex.: FITID diferente na mesma conta é outro lançamento — se fosse o mesmo,
 * a camada 1 teria pego). Isso evita "engolir" o segundo café legítimo de um
 * extrato sobreposto, sem impedir o casamento CSV × OFX (correção B2).
 */
export function eligibleCandidatesForRow(
  row: ComparableEntry & { fitid: string | null },
  candidates: readonly UnreconciledTransaction[],
  importAccountId: string,
  format: 'csv' | 'ofx',
): CandidateScore[] {
  const sameFormatSource = format === 'csv' ? 'import_csv' : 'import_ofx';
  return candidates
    .filter((c) => (c.accountId === importAccountId || c.accountInferred) && isSameAmountWithinWindow(row, c))
    .filter((c) => !(row.fitid && c.fitid))
    .filter((c) => !(!row.fitid && c.importFingerprint && c.source === sameFormatSource))
    .map((c) => scoreCandidate(row, c))
    .sort(compareScores);
}

export type CrossSourceDecision = 'new' | 'match' | 'possible_match';

export interface CrossSourceResult {
  rowIndex: number;
  decision: CrossSourceDecision;
  /** `match`: o casado; `possible_match`: o melhor candidato (sugestão para a revisão). */
  matchedTransactionId: string | null;
  /** Candidatos ainda disponíveis para revisão humana (melhor primeiro). */
  candidates: CandidateScore[];
}

/**
 * Decide `new` / `match` / `possible_match` para as linhas que passaram da
 * camada 1, com atribuição gulosa: cada lançamento existente casa com no
 * máximo uma linha (menor |Δdata|, depois maior similaridade); candidatos
 * consumidos saem da disputa das demais linhas.
 */
export function resolveCrossSourceMatches(
  rows: readonly StagedImportRow[],
  candidates: readonly UnreconciledTransaction[],
  importAccountId: string,
  format: 'csv' | 'ofx',
): Map<number, CrossSourceResult> {
  const perRow = new Map<number, CandidateScore[]>();
  const pairs: Array<{ rowIndex: number; score: CandidateScore }> = [];
  for (const row of rows) {
    const scores = eligibleCandidatesForRow(row, candidates, importAccountId, format);
    perRow.set(row.rowIndex, scores);
    for (const score of scores) pairs.push({ rowIndex: row.rowIndex, score });
  }
  pairs.sort((a, b) => compareScores(a.score, b.score) || a.rowIndex - b.rowIndex);

  const consumed = new Set<string>();
  const results = new Map<number, CrossSourceResult>();

  for (const { rowIndex } of pairs) {
    if (results.has(rowIndex)) continue;
    const available = (perRow.get(rowIndex) ?? []).filter((s) => !consumed.has(s.candidate.id));
    const only = available[0];
    if (available.length === 1 && only && isConfidentMatch(only)) {
      consumed.add(only.candidate.id);
      results.set(rowIndex, {
        rowIndex,
        decision: 'match',
        matchedTransactionId: only.candidate.id,
        candidates: available,
      });
    }
  }

  for (const row of rows) {
    if (results.has(row.rowIndex)) continue;
    const available = (perRow.get(row.rowIndex) ?? []).filter((s) => !consumed.has(s.candidate.id));
    results.set(row.rowIndex, {
      rowIndex: row.rowIndex,
      decision: available.length === 0 ? 'new' : 'possible_match',
      matchedTransactionId: available[0]?.candidate.id ?? null,
      candidates: available,
    });
  }
  return results;
}

export function toPossibleDuplicate(candidate: UnreconciledTransaction): PossibleDuplicate {
  return {
    transactionId: candidate.id,
    occurredOn: candidate.occurredOn,
    amountCents: candidate.amountCents,
    source: candidate.source,
  };
}

// ---------------------------------------------------------------------------
// Direção inversa (§5.4) — contrato definido em dal/context.ts (T1.1)
// ---------------------------------------------------------------------------

/**
 * Busca um possível duplicado para um lançamento criado via UI/API: mesmo
 * tipo e valor, ±3 dias, não reconciliado e não apagado, de QUALQUER origem
 * (correção B2). Na mesma conta ou em lançamento com conta inferida; se o
 * próprio candidato tem conta inferida (`accountInferred`), qualquer conta.
 *
 * Não bloqueia nada — quem chama cria normalmente e devolve
 * `possible_duplicate_of` / mostra "Mesclar" (T2.5).
 */
export async function checkPossibleDuplicate(
  ctx: WalletContext,
  candidate: DuplicateCandidate & { accountInferred?: boolean },
): Promise<PossibleDuplicate | null> {
  const rows = await listUnreconciledTransactions(ctx.db, {
    walletId: ctx.walletId,
    from: addDays(candidate.occurredOn, -DEDUP_WINDOW_DAYS),
    to: addDays(candidate.occurredOn, DEDUP_WINDOW_DAYS),
    accountId: candidate.accountInferred ? null : candidate.accountId,
    type: candidate.type,
    amountCents: candidate.amountCents,
    excludeTransactionId: candidate.excludeTransactionId,
  });
  const best = rows.map((row) => scoreCandidate(candidate, row)).sort(compareScores)[0];
  return best ? toPossibleDuplicate(best.candidate) : null;
}

// ---------------------------------------------------------------------------
// Camada 1 — violação de UNIQUE amigável
// ---------------------------------------------------------------------------

const UNIQUE_VIOLATION = '23505';

const UNIQUE_MESSAGES: Record<string, string> = {
  transactions_source_external_id_uq: 'Este lançamento já foi registrado (mesma chave de idempotência).',
  transactions_account_fitid_uq: 'Este lançamento do extrato (FITID) já existe nesta conta.',
  transactions_account_fingerprint_uq: 'Este lançamento do arquivo já foi importado nesta conta.',
  transactions_recurring_occurrence_uq: 'Esta ocorrência da recorrência já foi lançada.',
  import_batches_committed_file_uq: 'Este arquivo já foi importado nesta conta.',
};

export interface UniqueViolation {
  constraint: string | null;
  message: string;
}

/**
 * Se `error` (ou sua `cause` — o Drizzle embrulha o erro do driver) for uma
 * violação de UNIQUE (SQLSTATE 23505), devolve a constraint e uma mensagem
 * amigável, sem dados do lançamento. Caso contrário, `null`.
 */
export function describeUniqueViolation(error: unknown): UniqueViolation | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const err = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (err.code === UNIQUE_VIOLATION) {
      const constraint = typeof err.constraint === 'string' ? err.constraint : null;
      return {
        constraint,
        message: (constraint && UNIQUE_MESSAGES[constraint]) ?? 'Registro duplicado.',
      };
    }
    current = err.cause;
  }
  return null;
}
