import 'server-only';
import { and, asc, eq, gte, isNull, lte, ne, or, type SQL } from 'drizzle-orm';
import { transactions } from '@/server/db/schema';
import type { Database, Transaction } from './context';

/**
 * Consulta de candidatos da camada 2 de dedup (§5.2 / §5.4).
 *
 * Fica num módulo próprio do DAL (e não em `server/import/dedup.ts`) porque
 * só `server/dal/**` pode falar com o banco, e porque tanto `dedup.ts`
 * (`checkPossibleDuplicate`) quanto `dal/imports.ts` (prévia/commit) usam a
 * mesma busca — evita import circular entre os dois.
 *
 * CORRIGIDO (review B2): sem filtro de `source` — casa contra QUALQUER
 * lançamento não reconciliado e não apagado da carteira (inclusive
 * `import_csv`/`import_ofx` de um import anterior).
 */

export type UnreconciledTransaction = Pick<
  Transaction,
  | 'id'
  | 'accountId'
  | 'accountInferred'
  | 'type'
  | 'amountCents'
  | 'occurredOn'
  | 'description'
  | 'source'
  | 'fitid'
  | 'importFingerprint'
>;

export interface UnreconciledQuery {
  walletId: string;
  /** YYYY-MM-DD, inclusivo. */
  from: string;
  /** YYYY-MM-DD, inclusivo. */
  to: string;
  /**
   * Conta de referência: casa com `account_id = accountId OR account_inferred`.
   * `null` ⇒ qualquer conta da carteira.
   */
  accountId: string | null;
  type?: Transaction['type'];
  amountCents?: number;
  excludeTransactionId?: string;
}

export async function listUnreconciledTransactions(
  db: Database,
  query: UnreconciledQuery,
): Promise<UnreconciledTransaction[]> {
  const conditions: SQL[] = [
    eq(transactions.walletId, query.walletId),
    isNull(transactions.deletedAt),
    isNull(transactions.reconciledAt),
    gte(transactions.occurredOn, query.from),
    lte(transactions.occurredOn, query.to),
  ];
  if (query.accountId !== null) {
    const accountCondition = or(eq(transactions.accountId, query.accountId), eq(transactions.accountInferred, true));
    if (accountCondition) conditions.push(accountCondition);
  }
  if (query.type) conditions.push(eq(transactions.type, query.type));
  if (query.amountCents !== undefined) conditions.push(eq(transactions.amountCents, query.amountCents));
  if (query.excludeTransactionId) conditions.push(ne(transactions.id, query.excludeTransactionId));

  return db
    .select({
      id: transactions.id,
      accountId: transactions.accountId,
      accountInferred: transactions.accountInferred,
      type: transactions.type,
      amountCents: transactions.amountCents,
      occurredOn: transactions.occurredOn,
      description: transactions.description,
      source: transactions.source,
      fitid: transactions.fitid,
      importFingerprint: transactions.importFingerprint,
    })
    .from(transactions)
    .where(and(...conditions))
    .orderBy(asc(transactions.occurredOn), asc(transactions.createdAt));
}
