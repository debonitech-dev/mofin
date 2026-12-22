'use server';

import { headers } from 'next/headers';
import { z } from 'zod';
import { requireWalletContext } from '@/server/dal/context';
import {
  deletePushSubscriptionByEndpoint,
  deletePushSubscriptionById,
  getPushEnabled,
  listPushDevices,
  setPushEnabled,
  upsertPushSubscription,
  type PushDevice,
} from '@/server/dal/pushSubscriptions';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions das notificações push (seção "Notificações" de
 * /configuracoes). `requireWalletContext()` → zod → DAL; o usuário vem
 * sempre da sessão, nunca do cliente.
 */

const writeLimiter = createRateLimiter({ name: 'action-push', limit: 30, window: '1 h', mode: 'fail-open' });

const endpointSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Endpoint inválido.');

const subscriptionSchema = z.object({
  endpoint: endpointSchema,
  keys: z.object({
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(512),
  }),
});

export type PushActionResult = { ok: true } | { ok: false; message: string };

/** Rótulo amigável do aparelho a partir do user-agent (sem guardar o UA inteiro). */
function deviceLabelFrom(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const os = /android/i.test(userAgent)
    ? 'Android'
    : /iphone|ipad|ipod/i.test(userAgent)
      ? 'iOS'
      : /windows/i.test(userAgent)
        ? 'Windows'
        : /mac os x|macintosh/i.test(userAgent)
          ? 'macOS'
          : /linux/i.test(userAgent)
            ? 'Linux'
            : null;
  const browser = /edg\//i.test(userAgent)
    ? 'Edge'
    : /samsungbrowser/i.test(userAgent)
      ? 'Samsung Internet'
      : /firefox|fxios/i.test(userAgent)
        ? 'Firefox'
        : /chrome|crios/i.test(userAgent)
          ? 'Chrome'
          : /safari/i.test(userAgent)
            ? 'Safari'
            : null;
  if (browser && os) return `${browser} no ${os}`;
  return browser ?? os;
}

/** "Ativar neste aparelho": grava (ou reatribui) a inscrição deste navegador. */
export async function subscribePushAction(subscription: unknown): Promise<PushActionResult> {
  const ctx = await requireWalletContext();
  const parsed = subscriptionSchema.safeParse(subscription);
  if (!parsed.success) return { ok: false, message: 'Inscrição de notificação inválida.' };
  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  await upsertPushSubscription(ctx, {
    endpoint: parsed.data.endpoint,
    p256dh: parsed.data.keys.p256dh,
    auth: parsed.data.keys.auth,
    deviceLabel: deviceLabelFrom((await headers()).get('user-agent')),
  });
  return { ok: true };
}

/** Remove a inscrição deste navegador (pelo endpoint) do usuário atual. */
export async function unsubscribePushAction(endpoint: string): Promise<PushActionResult> {
  const ctx = await requireWalletContext();
  const parsed = endpointSchema.safeParse(endpoint);
  if (!parsed.success) return { ok: false, message: 'Endpoint inválido.' };
  await deletePushSubscriptionByEndpoint(ctx.db, ctx.userId, parsed.data);
  return { ok: true };
}

/** Remove um aparelho da lista (botão "Remover"). */
export async function removePushDeviceAction(subscriptionId: string): Promise<PushActionResult> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(subscriptionId);
  if (!id.success) return { ok: false, message: 'Aparelho não encontrado.' };
  const ok = await deletePushSubscriptionById(ctx, id.data);
  return ok ? { ok } : { ok, message: 'Aparelho não encontrado.' };
}

export interface PushSettings {
  pushEnabled: boolean;
  devices: PushDevice[];
}

/**
 * Estado da seção: preferência + aparelhos inscritos. O cliente manda o
 * endpoint deste navegador (se houver) só para marcar "este aparelho".
 */
export async function listPushSubscriptionsAction(currentEndpoint: string | null): Promise<PushSettings> {
  const ctx = await requireWalletContext();
  const endpoint = currentEndpoint === null ? null : endpointSchema.safeParse(currentEndpoint).data ?? null;
  const [pushEnabled, devices] = await Promise.all([getPushEnabled(ctx), listPushDevices(ctx, endpoint)]);
  return { pushEnabled, devices };
}

/** Interruptor único "Receber notificações" (`users.push_enabled`). */
export async function setPushPreferenceAction(enabled: boolean): Promise<PushActionResult> {
  const ctx = await requireWalletContext();
  const parsed = z.boolean().safeParse(enabled);
  if (!parsed.success) return { ok: false, message: 'Valor inválido.' };
  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };
  await setPushEnabled(ctx, parsed.data);
  return { ok: true };
}
