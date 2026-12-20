import 'server-only';
import { eq } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { getDb } from '@/server/db/client';
import * as schema from '@/server/db/schema';
import { transactions, users } from '@/server/db/schema';

/**
 * Contexto de autorização por carteira (§4.5 / §7.2).
 *
 * `walletId` vem SOMENTE daqui (sessão) ou da chave de API — nunca de
 * corpo/query/form. Todo DAL recebe um `WalletContext` e filtra por
 * `ctx.walletId`; o banco é acessado via `ctx.db`, o que permite injetar um
 * banco PGlite nos testes (`createTestWalletContext`).
 */

/** Banco Drizzle comum ao Neon (produção) e ao PGlite (testes). */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

export type WalletRole = (typeof schema.userRole.enumValues)[number];

export interface WalletContext {
  readonly db: Database;
  readonly walletId: string;
  /** Autor das escritas (usuário da sessão ou `api_keys.user_id`). */
  readonly userId: string;
  readonly role: WalletRole;
  /** Presente quando o contexto veio de uma chave de API (/api/v1). */
  readonly apiKeyId?: string;
}

// ---------------------------------------------------------------------------
// Resolução da sessão
// ---------------------------------------------------------------------------

/** Retorna o `users.id` da sessão atual ou `null` se não houver sessão. */
export type SessionUserResolver = () => Promise<string | null>;

let sessionUserResolver: SessionUserResolver | undefined;

/**
 * Ponto de integração com o Auth.js (T2.1): `server/auth/index.ts` registra
 * aqui um resolver baseado em `auth()`. Enquanto nenhum resolver estiver
 * registrado, `requireWalletContext()` é fail-closed (redireciona a /login).
 */
export function registerSessionUserResolver(resolver: SessionUserResolver): void {
  sessionUserResolver = resolver;
}

/**
 * Carrega o contexto de carteira de um usuário a partir do banco. Retorna
 * `null` se o usuário não existe ou não pertence a nenhuma carteira.
 */
export async function loadWalletContextForUser(
  db: Database,
  userId: string,
): Promise<WalletContext | null> {
  const [row] = await db
    .select({ id: users.id, walletId: users.walletId, role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!row?.walletId) return null;
  return { db, walletId: row.walletId, userId: row.id, role: row.role };
}

/**
 * Exige sessão válida + carteira. Toda página, Server Action e Route Handler
 * interno passa por aqui (nunca confiar só no proxy). Memoizado por request.
 * - sem sessão ⇒ redirect('/login')
 * - sessão sem carteira ⇒ redirect('/onboarding')
 */
export const requireWalletContext = cache(async (): Promise<WalletContext> => {
  const userId = sessionUserResolver ? await sessionUserResolver() : null;
  if (!userId) redirect('/login');

  const ctx = await loadWalletContextForUser(getDb(), userId);
  if (!ctx) redirect('/onboarding');

  return ctx;
});

/**
 * Variante injetável para testes: monta um contexto sobre um banco
 * arbitrário (ex.: PGlite) sem passar por sessão/Auth.js.
 */
export function createTestWalletContext(params: {
  db: Database;
  walletId: string;
  userId: string;
  role?: WalletRole;
  apiKeyId?: string;
}): WalletContext {
  return {
    db: params.db,
    walletId: params.walletId,
    userId: params.userId,
    role: params.role ?? 'owner',
    ...(params.apiKeyId ? { apiKeyId: params.apiKeyId } : {}),
  };
}

// ---------------------------------------------------------------------------
// Contratos de tipos usados pela Onda 2 (T2.2 / T2.4). Somente assinaturas.
// ---------------------------------------------------------------------------

export type Transaction = typeof transactions.$inferSelect;

/**
 * Entrada de `createTransaction`. `walletId` e o autor vêm sempre do
 * contexto; `accountId` é opcional (sem conta ⇒ conta padrão da carteira,
 * `accountInferred = true`).
 */
export type NewTransactionInput = Omit<
  typeof transactions.$inferInsert,
  | 'id'
  | 'walletId'
  | 'createdByUserId'
  | 'accountId'
  | 'accountInferred'
  | 'reconciledAt'
  | 'deletedAt'
  | 'createdAt'
  | 'updatedAt'
> & { accountId?: string };

/** Lançamento recém-criado a ser comparado com importados não reconciliados (§5.4). */
export interface DuplicateCandidate {
  accountId: string;
  type: Transaction['type'];
  amountCents: number;
  /** YYYY-MM-DD */
  occurredOn: string;
  description: string;
  /** Exclui o próprio lançamento da busca, quando já gravado. */
  excludeTransactionId?: string;
}

export interface PossibleDuplicate {
  transactionId: string;
  /** YYYY-MM-DD */
  occurredOn: string;
  amountCents: number;
  source: Transaction['source'];
}

/**
 * Implementação real: `dal/transactions.ts` (T2.2). Reexportada aqui porque
 * o contrato de tipos (T1.1) e os consumidores de outras ondas (T2.3, T2.4,
 * T3.6) importam `createTransaction` a partir deste módulo.
 */
export { createTransaction } from './transactions';

/** Implementação: T2.4 (motor de dedup). Retorna `null` até lá. */
export async function checkPossibleDuplicate(
  ctx: WalletContext,
  candidate: DuplicateCandidate,
): Promise<PossibleDuplicate | null> {
  void ctx;
  void candidate;
  return null;
}
