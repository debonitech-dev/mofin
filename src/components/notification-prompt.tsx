"use client";

import { BellRing, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { urlBase64ToUint8Array, waitForServiceWorkerRegistration } from "@/lib/push-client";
import { subscribePushAction } from "@/server/actions/push-subscriptions";

/**
 * Sugere ativar notificações push toda vez que o app autenticado é aberto,
 * para quem ainda não ativou neste aparelho — sem persistir dispensa: fechar
 * o banner só esconde até a próxima abertura. Some de vez quando a pessoa
 * ativa (aqui ou em /configuracoes). Mesmo gate de suporte de
 * `NotificationsSection`, mas sem a lista de aparelhos — só o convite.
 */

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

export function NotificationPrompt() {
  const [visible, setVisible] = useState(false);
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (
        !("serviceWorker" in navigator) ||
        !("PushManager" in window) ||
        !("Notification" in window) ||
        !VAPID_PUBLIC_KEY ||
        Notification.permission !== "default"
      ) {
        return;
      }
      const reg = await waitForServiceWorkerRegistration(4000);
      if (!reg || cancelled) return;
      const subscription = await reg.pushManager.getSubscription();
      if (subscription || cancelled) return;
      setRegistration(reg);
      setVisible(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!visible || !registration) return null;

  async function enable() {
    if (!registration) return;
    setBusy(true);
    try {
      const result = await Notification.requestPermission();
      if (result !== "granted") {
        setVisible(false);
        return;
      }
      const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        }));
      await subscribePushAction(subscription.toJSON());
      setVisible(false);
    } catch {
      setVisible(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-x-0 bottom-40 z-50 flex justify-center px-4 md:bottom-24 md:safe-bottom">
      <div className="flex w-full max-w-md items-center gap-3 rounded-2xl bg-card p-3 text-sm text-card-foreground shadow-elevated ring-1 ring-foreground/10">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
          <BellRing className="size-4" aria-hidden="true" />
        </span>

        <div className="min-w-0 flex-1">
          <p className="font-medium">Ativar notificações</p>
          <p className="text-xs text-muted-foreground">Avisos de despesas, receitas e contas pagas na carteira.</p>
        </div>

        <Button type="button" size="sm" disabled={busy} onClick={enable}>
          Ativar
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Dispensar sugestão de notificações"
          disabled={busy}
          onClick={() => setVisible(false)}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
