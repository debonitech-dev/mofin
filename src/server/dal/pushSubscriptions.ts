import 'server-only';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { pushSubscriptions, users } from '@/server/db/schema';
import type { Database, WalletContext } from './context';
import { isMemberOfWalletCondition } from './walletMembership';

/**
 * Acesso a banco das notificações Web Push: inscrições por aparelho
 * (`push_subscriptions`) e o interruptor único `users.push_enabled`.
 *
 * Usado pelas Server Actions de Configurações (sempre com o `userId` da
 * sessão — nunca vindo do cliente) e pelo envio (`server/notifications/push.ts`),
 * que roda depois da resposta, fora de qualquer transação.
 */

/** Banco usado pelo envio quando o ponto de entrada não tem `ctx.db` (cron global). */
export function getNotificationDatabase(): Database {
  return getDb();
}

export interface PushSubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
  deviceLabel: string | null;
}

/**
 * Cria ou reatribui a inscrição deste navegador ao usuário da sessão.
 * `endpoint` é UNIQUE: o mesmo navegador assinando por outro usuário
 * (aparelho compartilhado / troca de conta) passa a pertencer ao novo
 * usuário — o anterior para de receber ali.
 */
export async function upsertPushSubscription(ctx: WalletContext, input: PushSubscriptionInput): Promise<void> {
  await ctx.db
    .insert(pushSubscriptions)
    .values({ userId: ctx.userId, ...input })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId: ctx.userId, p256dh: input.p256dh, auth: input.auth, deviceLabel: input.deviceLabel },
    });
}

/** Remove a inscrição de um endpoint, só se pertencer ao usuário informado. */
export async function deletePushSubscriptionByEndpoint(db: Database, userId: string, endpoint: string): Promise<boolean> {
  const rows = await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
    .returning({ id: pushSubscriptions.id });
  return rows.length > 0;
}

/** Remove um aparelho da lista do usuário da sessão (botão "Remover" em Configurações). */
export async function deletePushSubscriptionById(ctx: WalletContext, id: string): Promise<boolean> {
  const rows = await ctx.db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, ctx.userId), eq(pushSubscriptions.id, id)))
    .returning({ id: pushSubscriptions.id });
  return rows.length > 0;
}

/**
 * Logout: remove a inscrição deste aparelho para o usuário que está saindo.
 * Sem `WalletContext` porque o logout também existe fora da área com carteira
 * (`/onboarding`).
 */
export async function removePushSubscriptionOnSignOut(userId: string, endpoint: string): Promise<void> {
  await deletePushSubscriptionByEndpoint(getDb(), userId, endpoint);
}

export interface PushDevice {
  id: string;
  deviceLabel: string | null;
  createdAt: Date;
  lastSuccessAt: Date | null;
  /** Este navegador (comparando o endpoint enviado pelo cliente). */
  isCurrent: boolean;
}

/**
 * Aparelhos inscritos do usuário da sessão. O endpoint (URL-capacidade do
 * push service) não sai do servidor: o cliente manda o seu e recebe só
 * `isCurrent`.
 */
export async function listPushDevices(ctx: WalletContext, currentEndpoint: string | null): Promise<PushDevice[]> {
  const rows = await ctx.db
    .select({
      id: pushSubscriptions.id,
      endpoint: pushSubscriptions.endpoint,
      deviceLabel: pushSubscriptions.deviceLabel,
      createdAt: pushSubscriptions.createdAt,
      lastSuccessAt: pushSubscriptions.lastSuccessAt,
    })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, ctx.userId))
    .orderBy(desc(pushSubscriptions.createdAt));
  return rows.map(({ endpoint, ...r }) => ({ ...r, isCurrent: currentEndpoint !== null && endpoint === currentEndpoint }));
}

export async function getPushEnabled(ctx: WalletContext): Promise<boolean> {
  const [row] = await ctx.db
    .select({ pushEnabled: users.pushEnabled })
    .from(users)
    .where(eq(users.id, ctx.userId))
    .limit(1);
  return row?.pushEnabled ?? true;
}

export async function setPushEnabled(ctx: WalletContext, enabled: boolean): Promise<void> {
  await ctx.db.update(users).set({ pushEnabled: enabled }).where(eq(users.id, ctx.userId));
}

/**
 * Variante para a API v1 (`author_user_id`): ajusta a preferência de um
 * membro específico da carteira, não necessariamente o dono da chave.
 * O chamador deve ter confirmado via `isWalletMember` que `userId` pertence
 * a `ctx.walletId` antes de chamar esta função.
 */
export async function setPushEnabledForUser(ctx: WalletContext, userId: string, enabled: boolean): Promise<void> {
  await ctx.db
    .update(users)
    .set({ pushEnabled: enabled })
    .where(and(eq(users.id, userId), isMemberOfWalletCondition(ctx.walletId)));
}

// ---------------------------------------------------------------------------
// Envio (server/notifications/push.ts)
// ---------------------------------------------------------------------------

export interface PushTarget {
  subscriptionId: string;
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Inscrições de todos os membros ATUAIS da carteira (home ou vínculo extra) com
 * o interruptor ligado. Resolvido na hora do envio: membro removido ou que
 * desligou as notificações para de receber sem precisar de limpeza.
 */
export async function listWalletPushTargets(db: Database, walletId: string): Promise<PushTarget[]> {
  return db
    .select({
      subscriptionId: pushSubscriptions.id,
      userId: pushSubscriptions.userId,
      endpoint: pushSubscriptions.endpoint,
      p256dh: pushSubscriptions.p256dh,
      auth: pushSubscriptions.auth,
    })
    .from(pushSubscriptions)
    .innerJoin(users, eq(users.id, pushSubscriptions.userId))
    .where(and(isMemberOfWalletCondition(walletId), eq(users.pushEnabled, true)));
}

/** Nome de exibição dos autores (`users.name`); ausente ⇒ quem chama usa um genérico. */
export async function getUserDisplayNames(db: Database, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, userIds));
  const names = new Map<string, string>();
  for (const r of rows) {
    const name = r.name?.trim();
    if (name) names.set(r.id, name);
  }
  return names;
}

/** Remove inscrições mortas (push service respondeu 404/410). */
export async function deletePushSubscriptionsByIds(db: Database, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, ids));
}

export async function markPushSubscriptionsSucceeded(db: Database, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.update(pushSubscriptions).set({ lastSuccessAt: new Date() }).where(inArray(pushSubscriptions.id, ids));
}
