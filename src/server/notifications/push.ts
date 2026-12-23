import 'server-only';
import webpush from 'web-push';
import { getEnv } from '@/env';
import type { Database, NotificationEvent } from '@/server/dal/context';
import {
  deletePushSubscriptionsByIds,
  getNotificationDatabase,
  getUserDisplayNames,
  listWalletPushTargets,
  markPushSubscriptionsSucceeded,
  type PushTarget,
} from '@/server/dal/pushSubscriptions';
import { logger } from '@/server/security/logger';

/**
 * Envio das notificações Web Push registradas no coletor `ctx.events`.
 *
 * Só é chamado via `after()` (ver `./schedule.ts`) — depois da resposta e
 * fora de qualquer transação de banco. Best-effort: nenhuma exceção sai
 * daqui; logs sem PII nem valores (só contadores).
 */

export interface PushPayload {
  title: string;
  body: string;
  /** Rota do app aberta ao tocar na notificação. */
  url: string;
}

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** Envia um payload a uma inscrição. Erros do push service carregam `statusCode`. */
export type PushTransport = (target: PushTarget, payload: string, vapid: VapidConfig) => Promise<void>;

const SEND_TIMEOUT_MS = 10_000;
/** Notificação sem entrega em 24h perde o sentido ("lançamento criado" de ontem). */
const PUSH_TTL_SECONDS = 60 * 60 * 24;

const webPushTransport: PushTransport = async (target, payload, vapid) => {
  await webpush.sendNotification(
    { endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth } },
    payload,
    {
      vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      TTL: PUSH_TTL_SECONDS,
      timeout: SEND_TIMEOUT_MS,
    },
  );
};

let testRuntime: { transport: PushTransport; vapid: VapidConfig | null } | null = null;

/** Somente testes: injeta transporte e VAPID. `null` desfaz. */
export function setPushRuntimeForTests(runtime: { transport: PushTransport; vapid: VapidConfig | null } | null): void {
  testRuntime = runtime;
}

let warnedMissingVapid = false;

function resolveVapid(): VapidConfig | null {
  if (testRuntime) return testRuntime.vapid;
  try {
    const env = getEnv();
    if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT) {
      return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT };
    }
  } catch {
    // Ambiente inválido: o envio fica inerte (o resto do app já falharia antes).
  }
  return null;
}

// ---------------------------------------------------------------------------
// Texto e destino
// ---------------------------------------------------------------------------

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function formatCents(amountCents: number): string {
  return brl.format(amountCents / 100);
}

const GENERIC_AUTHOR = 'um membro';

/** Monta título/corpo/destino de um evento (exportada para teste). */
export function buildPushPayload(event: NotificationEvent, authorNames: Map<string, string>): PushPayload | null {
  switch (event.kind) {
    case 'transaction': {
      const author = authorNames.get(event.actorId) ?? GENERIC_AUTHOR;
      const value = formatCents(event.amountCents);
      const noun = event.type === 'income' ? 'Receita' : 'Despesa';
      if (event.action === 'deleted') {
        return {
          title: 'Lançamento excluído',
          body: `Lançamento de ${value} em ${event.description} excluído por ${author}`,
          url: '/lancamentos',
        };
      }
      const verb = event.action === 'created' ? 'lançada' : 'editada';
      return {
        title: event.action === 'created' ? `Nova ${noun.toLowerCase()}` : `${noun} editada`,
        body: `${noun} de ${value} em ${event.description} ${verb} por ${author}`,
        url: '/lancamentos',
      };
    }
    case 'bill_paid': {
      const author = authorNames.get(event.actorId) ?? GENERIC_AUTHOR;
      return {
        title: 'Conta paga',
        body: `Conta de ${formatCents(event.amountCents)} em ${event.description} paga por ${author}`,
        url: '/contas-a-pagar',
      };
    }
    case 'card_invoice_closed': {
      const [, month, day] = event.dueDate.split('-');
      if (event.status === 'paid') {
        return {
          title: 'Fatura fechada',
          body: `Fatura do ${event.accountName} fechou sem valor a pagar`,
          url: '/contas-a-pagar',
        };
      }
      return {
        title: 'Fatura fechada',
        body: `Fatura do ${event.accountName} fechou em ${formatCents(event.totalCents)}, vence em ${day}/${month}`,
        url: '/contas-a-pagar',
      };
    }
    case 'recurring_batch': {
      const lines: string[] = [];
      if (event.createdCount > 0) {
        lines.push(
          event.createdCount === 1
            ? '1 lançamento recorrente lançado'
            : `${event.createdCount} lançamentos recorrentes lançados`,
        );
      }
      if (event.autoPaidCount > 0) {
        lines.push(
          event.autoPaidCount === 1
            ? '1 conta paga automaticamente'
            : `${event.autoPaidCount} contas pagas automaticamente`,
        );
      }
      if (lines.length === 0) return null;
      const url =
        event.createdCount > 0 && event.autoPaidCount > 0
          ? '/dashboard'
          : event.createdCount > 0
            ? '/lancamentos'
            : '/contas-a-pagar';
      return { title: 'Movimentações automáticas', body: lines.join('\n'), url };
    }
    case 'pluggy_sync_batch': {
      // Só contadores: nada do extrato (descrição/valor) vai para o push.
      const lines: string[] = [];
      if (event.createdCount > 0) {
        lines.push(
          event.createdCount === 1
            ? '1 lançamento importado do banco para revisar'
            : `${event.createdCount} lançamentos importados do banco para revisar`,
        );
      }
      if (event.errorCount > 0) {
        lines.push(
          event.errorCount === 1
            ? '1 conexão com o banco precisa de atenção'
            : `${event.errorCount} conexões com o banco precisam de atenção`,
        );
      }
      if (lines.length === 0) return null;
      return {
        title: 'Extrato do banco',
        body: lines.join('\n'),
        url: event.createdCount > 0 ? '/lancamentos' : '/contas',
      };
    }
  }
}

/**
 * Dedupe defensivo antes do envio:
 * - um "lançamento criado" que é o próprio lançamento de uma baixa
 *   (`bill_paid.paidTransactionId`) é descartado — fica só a baixa (a
 *   supressão em `markBillStatus` já evita isso; aqui é a segunda trava);
 * - vários `recurring_batch` da mesma carteira viram um só (somando);
 * - idem `pluggy_sync_batch` (uma chamada de /sync registra no máximo um,
 *   mas o agrupamento é a segunda trava contra push por lançamento);
 * - `card_invoice_closed` repetido para a mesma fatura vira um só.
 */
export function dedupeNotificationEvents(events: readonly NotificationEvent[]): NotificationEvent[] {
  const paidTransactionIds = new Set(
    events.flatMap((e) => (e.kind === 'bill_paid' ? [`${e.walletId}:${e.paidTransactionId}`] : [])),
  );
  const batches = new Map<string, Extract<NotificationEvent, { kind: 'recurring_batch' }>>();
  const syncBatches = new Map<string, Extract<NotificationEvent, { kind: 'pluggy_sync_batch' }>>();
  const closedInvoices = new Set<string>();
  const result: NotificationEvent[] = [];
  for (const event of events) {
    if (
      event.kind === 'transaction' &&
      event.action === 'created' &&
      paidTransactionIds.has(`${event.walletId}:${event.transactionId}`)
    ) {
      continue;
    }
    if (event.kind === 'card_invoice_closed') {
      // Um único aviso por fatura, mesmo se registrado duas vezes.
      const key = `${event.walletId}:${event.invoiceId}`;
      if (closedInvoices.has(key)) continue;
      closedInvoices.add(key);
      result.push(event);
      continue;
    }
    if (event.kind === 'recurring_batch') {
      const existing = batches.get(event.walletId);
      if (existing) {
        existing.createdCount += event.createdCount;
        existing.autoPaidCount += event.autoPaidCount;
        continue;
      }
      const copy = { ...event };
      batches.set(event.walletId, copy);
      result.push(copy);
      continue;
    }
    if (event.kind === 'pluggy_sync_batch') {
      const existing = syncBatches.get(event.walletId);
      if (existing) {
        existing.createdCount += event.createdCount;
        existing.errorCount += event.errorCount;
        continue;
      }
      const copy = { ...event };
      syncBatches.set(event.walletId, copy);
      result.push(copy);
      continue;
    }
    result.push(event);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Envio
// ---------------------------------------------------------------------------

function statusCodeOf(error: unknown): number | undefined {
  const code = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === 'number' ? code : undefined;
}

/** Envia um payload a um conjunto de inscrições; poda as mortas (404/410) e devolve seus ids. */
async function sendToTargets(
  db: Database,
  targets: readonly PushTarget[],
  payload: PushPayload,
  vapid: VapidConfig,
  transport: PushTransport,
  walletId: string,
): Promise<Set<string>> {
  if (targets.length === 0) return new Set();
  const body = JSON.stringify(payload);
  const results = await Promise.allSettled(targets.map((t) => transport(t, body, vapid)));

  const succeeded: string[] = [];
  const pruned: string[] = [];
  let failed = 0;
  results.forEach((r, i) => {
    const target = targets[i]!;
    if (r.status === 'fulfilled') {
      succeeded.push(target.subscriptionId);
      return;
    }
    const status = statusCodeOf(r.reason);
    // 404/410: inscrição expirada ou revogada pelo navegador — não volta mais.
    // 413/429/5xx/timeout: falha transitória ou do payload — mantém a inscrição.
    if (status === 404 || status === 410) pruned.push(target.subscriptionId);
    else failed++;
  });

  await markPushSubscriptionsSucceeded(db, succeeded);
  await deletePushSubscriptionsByIds(db, pruned);
  if (succeeded.length > 0) logger.info({ event: 'push_sent', walletId, count: succeeded.length });
  if (pruned.length > 0) logger.info({ event: 'push_pruned', walletId, count: pruned.length });
  if (failed > 0) logger.warn({ event: 'push_failed', walletId, count: failed });
  return new Set(pruned);
}

/**
 * Consome o coletor e envia as notificações a todos os membros da carteira
 * de cada evento com `push_enabled = true` (inclusive o autor, nos aparelhos
 * dele). Esvazia o array para um eventual flush repetido não reenviar.
 */
export async function flushNotificationEvents(sink: { db?: Database; events?: NotificationEvent[] }): Promise<void> {
  try {
    const pending = sink.events ? sink.events.splice(0, sink.events.length) : [];
    if (pending.length === 0) return;

    const vapid = resolveVapid();
    if (!vapid) {
      if (!warnedMissingVapid) {
        warnedMissingVapid = true;
        logger.warn({ event: 'push_vapid_missing' });
      }
      return;
    }
    const transport = testRuntime?.transport ?? webPushTransport;
    const db = sink.db ?? getNotificationDatabase();

    const events = dedupeNotificationEvents(pending);
    const actorIds = [
      ...new Set(
        events.flatMap((e) =>
          e.kind === 'recurring_batch' || e.kind === 'pluggy_sync_batch' || !e.actorId ? [] : [e.actorId],
        ),
      ),
    ];
    const authorNames = await getUserDisplayNames(db, actorIds);

    const targetsByWallet = new Map<string, PushTarget[]>();
    for (const event of events) {
      const payload = buildPushPayload(event, authorNames);
      if (!payload) continue;
      try {
        let targets = targetsByWallet.get(event.walletId);
        if (!targets) {
          targets = await listWalletPushTargets(db, event.walletId);
          targetsByWallet.set(event.walletId, targets);
        }
        const pruned = await sendToTargets(db, targets, payload, vapid, transport, event.walletId);
        if (pruned.size > 0) {
          targetsByWallet.set(
            event.walletId,
            targets.filter((t) => !pruned.has(t.subscriptionId)),
          );
        }
      } catch {
        // Isola a falha por evento: um erro numa carteira não impede as demais.
        logger.error({ event: 'push_flush_error', walletId: event.walletId });
      }
    }
  } catch {
    logger.error({ event: 'push_flush_error' });
  }
}
