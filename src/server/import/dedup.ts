import 'server-only';
import { normalizeDescription, similarity } from '@/lib/text';
import type { DuplicateCandidate, PossibleDuplicate, Transaction, WalletContext } from '@/server/dal/context';
import { listUnreconciledTransactions, type UnreconciledTransaction } from '@/server/dal/dedupCandidates';

/**
 * Aviso de possível duplicado (§5.4): roda em toda criação de lançamento
 * (manual, WhatsApp, o que for), casando contra QUALQUER origem não
 * reconciliada (correção B2) — nunca bloqueia, só sugere "Mesclar".
 *
 * A feature de importação de extrato (CSV/OFX) foi removida do app; o
 * motor de deduplicação cruzada que ela usava (fingerprint, FITID, staging)
 * foi removido junto. Isto aqui é o que sobra e continua em uso.
 */

/** Janela de compensação/cartão em dias (±). */
export const DEDUP_WINDOW_DAYS = 3;

const DAY_MS = 86_400_000;

type EntryType = Transaction['type'];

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

interface ComparableEntry {
  occurredOn: string;
  type: EntryType;
  amountCents: number;
  description: string;
}

interface CandidateScore {
  candidate: UnreconciledTransaction;
  deltaDays: number;
  similarity: number;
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

function toPossibleDuplicate(candidate: UnreconciledTransaction): PossibleDuplicate {
  return {
    transactionId: candidate.id,
    occurredOn: candidate.occurredOn,
    amountCents: candidate.amountCents,
    source: candidate.source,
  };
}

/**
 * Busca um possível duplicado para um lançamento criado via UI/API: mesmo
 * tipo e valor, ±3 dias, não reconciliado e não apagado, de QUALQUER origem
 * (correção B2). Na mesma conta ou em lançamento com conta inferida; se o
 * próprio candidato tem conta inferida (`accountInferred`), qualquer conta.
 *
 * Não bloqueia nada — quem chama cria normalmente e devolve
 * `possibleDuplicateOf` / mostra "Mesclar" (T2.5).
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
// Violação de UNIQUE amigável (usada também por dal/apiV1.ts e dal/recurring.ts)
// ---------------------------------------------------------------------------

const UNIQUE_VIOLATION = '23505';

const UNIQUE_MESSAGES: Record<string, string> = {
  transactions_source_external_id_uq: 'Este lançamento já foi registrado (mesma chave de idempotência).',
  transactions_recurring_occurrence_uq: 'Esta ocorrência da recorrência já foi lançada.',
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
