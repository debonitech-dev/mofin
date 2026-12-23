import 'server-only';
import { and, eq } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { getDb } from '@/server/db/client';
import { scheduleNotificationFlush } from '@/server/notifications/schedule';
import * as schema from '@/server/db/schema';
import { transactions, users, walletMembers } from '@/server/db/schema';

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
  /**
   * Coletor de eventos de notificação push (ver `recordNotificationEvent`).
   * O DAL só REGISTRA fatos aqui (sem I/O); quem envia é o ponto de entrada
   * (Server Action/página via `requireWalletContext`, API v1 via
   * `authenticateApiRequest`, cron), via `after()` do Next — ou seja, depois
   * que a resposta terminou e toda transação de banco já commitou. A mesma
   * instância do array é propagada para todo contexto derivado
   * (`{ ...ctx, db: tx }`). `undefined` (ex.: `createTestWalletContext`) ⇒
   * registrar vira no-op.
   */
  readonly events?: NotificationEvent[];
  /**
   * Suprime o registro de eventos de notificação nas chamadas aninhadas que
   * usam este contexto. NÃO REMOVER numa refatoração: evita notificação
   * duplicada e notificação de algo que ainda pode sofrer rollback em
   * operações compostas —
   * - `markBillStatus` passa `{ ...ctx, db: tx, suppressNotificationEvents: true }`
   *   para o `createTransaction` interno: uma baixa manual gera só 1 evento
   *   (`bill_paid`, registrado depois do commit), não 2;
   * - `autoPayDueBills` (cron/fallback) passa a flag para `markBillStatus`:
   *   baixas automáticas não notificam individualmente — a contagem sobe pelo
   *   valor de retorno e vira um único evento `recurring_batch` por carteira.
   */
  readonly suppressNotificationEvents?: boolean;
}

// ---------------------------------------------------------------------------
// Eventos de notificação push (registrados pelo DAL, enviados no ponto de entrada)
// ---------------------------------------------------------------------------

/**
 * Fato de negócio a notificar aos membros da carteira. Carrega um retrato dos
 * dados exibidos na notificação (valor, descrição) tirado no momento da
 * escrita, para o envio não precisar reler linhas (ex.: lançamento já
 * excluído, ou editado de novo nesse meio-tempo).
 */
export type NotificationEvent =
  | {
      kind: 'transaction';
      action: 'created' | 'updated' | 'deleted';
      walletId: string;
      /** Autor da ação (o `ctx.userId` do contexto que escreveu). */
      actorId: string;
      transactionId: string;
      type: 'income' | 'expense';
      amountCents: number;
      description: string;
    }
  | {
      kind: 'bill_paid';
      walletId: string;
      actorId: string;
      billId: string;
      /** Lançamento gerado pela baixa (`bills.paid_transaction_id`) — usado no dedupe do envio. */
      paidTransactionId: string;
      amountCents: number;
      description: string;
    }
  | {
      /**
       * Fatura de cartão fechada (manual ou automática — ver
       * `dal/cardInvoices.ts`). Um evento por fatura; registrado só depois do
       * commit do fechamento.
       */
      kind: 'card_invoice_closed';
      walletId: string;
      /** `null` = fechamento automático (cron/fallback do layout). */
      actorId: string | null;
      invoiceId: string;
      accountName: string;
      totalCents: number;
      /** YYYY-MM-DD */
      dueDate: string;
      /** `paid` = fechou sem nada a pagar (estornos ≥ compras). */
      status: 'closed' | 'paid';
    }
  | {
      /** Resumo de um lote automático (cron/fallback do layout) — sem autor humano. */
      kind: 'recurring_batch';
      walletId: string;
      /** Lançamentos recorrentes materializados no lote. */
      createdCount: number;
      /** Contas com `auto_pay` pagas automaticamente no lote. */
      autoPaidCount: number;
    }
  | {
      /**
       * Resumo de UMA chamada de `POST /api/v1/sync` (Open Finance) — sem
       * autor humano. Os lançamentos importados não notificam um a um (o sync
       * usa `suppressNotificationEvents`).
       */
      kind: 'pluggy_sync_batch';
      walletId: string;
      /** Lançamentos importados do banco ("a revisar"). */
      createdCount: number;
      /** Conexões que passaram a falhar nesta chamada (ex.: login expirado). */
      errorCount: number;
    };

/**
 * Registra um evento no coletor do contexto. No-op quando não há coletor ou
 * quando o contexto pede supressão (ver `suppressNotificationEvents`).
 * Chamar SOMENTE depois que a escrita correspondente estiver confirmada —
 * fora de qualquer `ctx.db.transaction` que ainda possa sofrer rollback.
 */
export function recordNotificationEvent(ctx: WalletContext, event: NotificationEvent): void {
  if (!ctx.events || ctx.suppressNotificationEvents) return;
  ctx.events.push(event);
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

/** Cookie httpOnly (por dispositivo) com a carteira ativa na UI. Nunca gravado em `users`. */
export const ACTIVE_WALLET_COOKIE = 'active_wallet_id';

/** Retorna o valor bruto do cookie de carteira ativa (não validado) ou `null`. */
export type ActiveWalletResolver = () => Promise<string | null>;

let activeWalletResolver: ActiveWalletResolver | undefined;

/**
 * Registrado por `server/auth/index.ts` (lê `ACTIVE_WALLET_COOKIE`). Sem
 * resolver (ex.: testes), `requireWalletContext()` usa sempre a carteira home.
 */
export function registerActiveWalletResolver(resolver: ActiveWalletResolver | undefined): void {
  activeWalletResolver = resolver;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Carrega o contexto de carteira de um usuário a partir do banco. Retorna
 * `null` se o usuário não existe ou não pertence a nenhuma carteira.
 *
 * `requestedWalletId` (cookie de carteira ativa, não confiável) só é usado se
 * o usuário for membro dela — home (`users.wallet_id`) ou vínculo extra
 * (`wallet_members`, com o papel de lá). Ausente, malformado ou sem vínculo ⇒
 * cai silenciosamente na home: nunca erro, nunca loop de onboarding.
 */
export async function loadWalletContextForUser(
  db: Database,
  userId: string,
  requestedWalletId?: string | null,
): Promise<WalletContext | null> {
  const [row] = await db
    .select({ id: users.id, walletId: users.walletId, role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return null;

  if (requestedWalletId && requestedWalletId !== row.walletId && UUID_RE.test(requestedWalletId)) {
    const [extra] = await db
      .select({ role: walletMembers.role })
      .from(walletMembers)
      .where(and(eq(walletMembers.userId, row.id), eq(walletMembers.walletId, requestedWalletId)))
      .limit(1);
    if (extra) return { db, walletId: requestedWalletId, userId: row.id, role: extra.role };
  }

  if (!row.walletId) return null;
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

  const requestedWalletId = activeWalletResolver ? await activeWalletResolver() : null;
  const loaded = await loadWalletContextForUser(getDb(), userId, requestedWalletId);
  if (!loaded) redirect('/onboarding');

  // Coletor de notificações da requisição: o envio roda via `after()`, depois
  // que a resposta terminou (e toda transação já commitou). Como esta função
  // é memoizada por requisição, há um único coletor/flush por request.
  const ctx: WalletContext = { ...loaded, events: [] };
  scheduleNotificationFlush(ctx);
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

/**
 * Implementação real: `server/import/dedup.ts` (T2.4), chamada por
 * `dal/transactions.ts` (T2.5). Os tipos `DuplicateCandidate`/`PossibleDuplicate`
 * acima são o contrato compartilhado; esta função não é reexportada daqui.
 */
