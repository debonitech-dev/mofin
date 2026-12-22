"use client";

import { LogOut } from "lucide-react";
import type { ComponentProps } from "react";

import { Button } from "@/components/ui/button";
import { signOutAction } from "@/server/actions/auth";

/**
 * Inscrição push deste navegador (se houver), cancelada no próprio
 * navegador. Devolve o endpoint para o servidor apagar a linha — nunca
 * bloqueia o logout (qualquer falha vira `null`).
 */
async function unsubscribeThisBrowser(): Promise<string | null> {
  try {
    if (!("serviceWorker" in navigator)) return null;
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) return null;
    const { endpoint } = subscription;
    await subscription.unsubscribe().catch(() => false);
    return endpoint;
  } catch {
    return null;
  }
}

/**
 * Botão "Sair": antes do logout, remove a inscrição push deste aparelho
 * (no navegador e no servidor, via `pushEndpoint` em `signOutAction`), para
 * um aparelho deslogado não continuar recebendo notificações da carteira.
 */
export function SignOutButton({
  variant = "outline",
  size,
  showIcon = true,
  className,
}: {
  variant?: ComponentProps<typeof Button>["variant"];
  size?: ComponentProps<typeof Button>["size"];
  showIcon?: boolean;
  className?: string;
}) {
  async function action(formData: FormData) {
    const endpoint = await unsubscribeThisBrowser();
    if (endpoint) formData.set("pushEndpoint", endpoint);
    await signOutAction(formData);
  }

  return (
    <form action={action} className={className}>
      <Button type="submit" variant={variant} size={size}>
        {showIcon ? <LogOut aria-hidden="true" /> : null} Sair
      </Button>
    </form>
  );
}
