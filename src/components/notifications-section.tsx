"use client";

import { BellRing, Smartphone, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  listPushSubscriptionsAction,
  removePushDeviceAction,
  setPushPreferenceAction,
  subscribePushAction,
  unsubscribePushAction,
  type PushSettings,
} from "@/server/actions/push-subscriptions";

/**
 * Seção "Notificações" de /configuracoes. Dois conceitos separados:
 * - "Ativar neste aparelho": permissão do navegador + inscrição push deste
 *   aparelho (uma por navegador);
 * - "Receber notificações": a preferência do servidor (`users.push_enabled`),
 *   que desliga tudo mesmo com aparelhos inscritos.
 * Mais a lista de aparelhos inscritos, cada um removível.
 */

/** Chave pública VAPID — única fonte de verdade para o navegador. */
const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

type Support =
  | { state: "checking" }
  | { state: "unsupported" }
  | { state: "not_configured" }
  | { state: "no_service_worker" }
  | { state: "ready"; registration: ServiceWorkerRegistration };

const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "America/Sao_Paulo" });

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Service worker só é registrado em produção (ver `SerwistProvider` em `app/layout.tsx`). */
async function waitForRegistration(timeoutMs: number): Promise<ServiceWorkerRegistration | null> {
  const existing = await navigator.serviceWorker.getRegistration();
  if (existing) return existing;
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

export function NotificationsSection() {
  const [support, setSupport] = useState<Support>({ state: "checking" });
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [currentEndpoint, setCurrentEndpoint] = useState<string | null>(null);
  const [settings, setSettings] = useState<PushSettings | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const refresh = useCallback(async (registration: ServiceWorkerRegistration | null) => {
    const subscription = registration ? await registration.pushManager.getSubscription() : null;
    const endpoint = subscription?.endpoint ?? null;
    const next = await listPushSubscriptionsAction(endpoint);
    setCurrentEndpoint(endpoint);
    setSettings(next);
    if ("Notification" in window) setPermission(Notification.permission);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let nextSupport: Support;
      let registration: ServiceWorkerRegistration | null = null;
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        nextSupport = { state: "unsupported" };
      } else if (!VAPID_PUBLIC_KEY) {
        nextSupport = { state: "not_configured" };
      } else {
        registration = await waitForRegistration(4000);
        nextSupport = registration ? { state: "ready", registration } : { state: "no_service_worker" };
      }
      try {
        await refresh(registration);
      } catch {
        if (!cancelled) setMessage("Não foi possível carregar as notificações.");
      }
      if (!cancelled) setSupport(nextSupport);
    })();
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  const registration = support.state === "ready" ? support.registration : null;
  const thisDeviceSubscribed = Boolean(settings?.devices.some((d) => d.isCurrent));

  function run(task: () => Promise<string | null>) {
    setMessage(null);
    startTransition(async () => {
      try {
        const error = await task();
        if (error) setMessage(error);
        await refresh(registration);
      } catch {
        setMessage("Algo deu errado. Tente novamente.");
      }
    });
  }

  function enableOnThisDevice() {
    if (!registration) return;
    run(async () => {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== "granted") {
        return result === "denied"
          ? "Notificações bloqueadas neste navegador. Libere nas configurações do site/navegador e tente de novo."
          : "Permissão de notificação não concedida.";
      }
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        }));
      const saved = await subscribePushAction(subscription.toJSON());
      return saved.ok ? null : saved.message;
    });
  }

  function disableOnThisDevice() {
    if (!registration) return;
    run(async () => {
      const subscription = await registration.pushManager.getSubscription();
      if (!subscription) return null;
      const { endpoint } = subscription;
      await subscription.unsubscribe().catch(() => false);
      const removed = await unsubscribePushAction(endpoint);
      return removed.ok ? null : removed.message;
    });
  }

  function removeDevice(id: string, isCurrent: boolean) {
    run(async () => {
      if (isCurrent && registration) {
        const subscription = await registration.pushManager.getSubscription();
        await subscription?.unsubscribe().catch(() => false);
      }
      const removed = await removePushDeviceAction(id);
      return removed.ok ? null : removed.message;
    });
  }

  function togglePreference(enabled: boolean) {
    setSettings((prev) => (prev ? { ...prev, pushEnabled: enabled } : prev));
    run(async () => {
      const saved = await setPushPreferenceAction(enabled);
      return saved.ok ? null : saved.message;
    });
  }

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div>
        <h2 className="font-semibold">Notificações</h2>
        <p className="text-sm text-muted-foreground">
          Avisos de despesas, receitas e contas pagas na carteira, para todos os membros.
        </p>
      </div>

      <div className="flex items-center justify-between gap-3">
        <label htmlFor="push-enabled" className="min-w-0">
          <span className="block text-sm font-medium">Receber notificações</span>
          <span className="block text-xs text-muted-foreground">
            Desligado, nenhum aparelho seu recebe avisos.
          </span>
        </label>
        <Switch
          id="push-enabled"
          checked={settings?.pushEnabled ?? true}
          disabled={!settings || pending}
          onCheckedChange={(checked) => togglePreference(checked)}
        />
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        <p className="text-sm font-medium">Este aparelho</p>
        {support.state === "checking" ? (
          <p className="text-sm text-muted-foreground">Verificando suporte a notificações…</p>
        ) : support.state === "unsupported" ? (
          <p className="text-sm text-muted-foreground">
            Este navegador não suporta notificações push. No iPhone, instale o app na tela de início (Compartilhar →
            Adicionar à Tela de Início) e abra por lá.
          </p>
        ) : support.state === "not_configured" ? (
          <p className="text-sm text-muted-foreground">Notificações push ainda não estão configuradas no servidor.</p>
        ) : support.state === "no_service_worker" ? (
          <p className="text-sm text-muted-foreground">
            Notificações indisponíveis aqui: o app ainda não terminou de instalar o serviço em segundo plano. Recarregue
            a página e tente de novo.
          </p>
        ) : permission === "denied" ? (
          <p className="text-sm text-muted-foreground">
            Notificações bloqueadas neste navegador. Para ativar, libere as notificações nas configurações do site
            (ícone ao lado do endereço) ou do sistema e recarregue a página.
          </p>
        ) : thisDeviceSubscribed ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">Ativadas neste aparelho.</p>
            <Button type="button" variant="outline" size="sm" disabled={pending} onClick={disableOnThisDevice}>
              Desativar neste aparelho
            </Button>
          </div>
        ) : (
          <Button type="button" disabled={pending} onClick={enableOnThisDevice}>
            <BellRing aria-hidden="true" /> Ativar neste aparelho
          </Button>
        )}
      </div>

      <div className="space-y-2 border-t border-border pt-3">
        <p className="text-sm font-medium">Aparelhos inscritos</p>
        {settings === null ? (
          <p className="text-sm text-muted-foreground">Carregando…</p>
        ) : settings.devices.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum aparelho inscrito.</p>
        ) : (
          <ul className="divide-y divide-border">
            {settings.devices.map((device) => (
              <li key={device.id} className="flex items-center justify-between gap-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Smartphone aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 truncate text-sm font-medium">
                      {device.deviceLabel ?? "Aparelho"}
                      {device.isCurrent ? <Badge variant="secondary">este aparelho</Badge> : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      Desde {dateFormat.format(device.createdAt)}
                      {device.lastSuccessAt ? ` · último aviso ${dateFormat.format(device.lastSuccessAt)}` : ""}
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remover ${device.deviceLabel ?? "aparelho"}`}
                  disabled={pending}
                  onClick={() => removeDevice(device.id, device.isCurrent)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {currentEndpoint && !thisDeviceSubscribed && support.state === "ready" && permission === "granted" ? (
        <p className="text-xs text-muted-foreground">
          Este navegador tem uma inscrição que não está vinculada à sua conta — toque em &quot;Ativar neste
          aparelho&quot; para vinculá-la.
        </p>
      ) : null}

      {message ? (
        <p role="status" className="text-sm text-destructive">
          {message}
        </p>
      ) : null}
    </section>
  );
}
