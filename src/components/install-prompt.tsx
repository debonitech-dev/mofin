"use client";

import { Download, Share, SquarePlus, X } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

const DISMISS_KEY = "mofin-install-dismissed-at";
const DISMISS_DAYS = 14;

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function isStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function wasDismissedRecently() {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    const days = (Date.now() - Number(raw)) / (1000 * 60 * 60 * 24);
    return days < DISMISS_DAYS;
  } catch {
    return false;
  }
}

function dismiss(onDismiss: () => void) {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    // armazenamento indisponível (modo privado); banner volta na próxima visita
  }
  onDismiss();
}

/**
 * Sugere instalar o app quando ele ainda não está instalado: Android/Chrome
 * tem prompt nativo via `beforeinstallprompt`; iOS Safari não dispara esse
 * evento (nunca disparou, em nenhuma versão), então mostramos instruções
 * manuais (Compartilhar → Adicionar à Tela de Início). Não aparece se o app
 * já roda em modo standalone (já instalado) ou se o usuário dispensou há
 * menos de 14 dias.
 */
/** Roda só no cliente (lazy init do useState, nunca em efeito): decide iOS
 *  sem esperar um ciclo de render extra, já que iOS não tem evento algum
 *  para escutar (diferente do Android, que dispara `beforeinstallprompt`). */
function initialPlatform(): "ios" | null {
  if (typeof window === "undefined") return null;
  if (isStandalone() || wasDismissedRecently()) return null;
  return /iphone|ipad|ipod/i.test(navigator.userAgent) ? "ios" : null;
}

export function InstallPrompt() {
  const [platform, setPlatform] = useState<"android" | "ios" | null>(initialPlatform);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (isStandalone() || wasDismissedRecently()) return;

    function onBeforeInstallPrompt(event: Event) {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
      setPlatform("android");
    }

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
  }, []);

  if (!platform) return null;

  async function handleInstall() {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === "accepted" || outcome === "dismissed") {
      setDeferredPrompt(null);
      setPlatform(null);
    }
  }

  const hide = () => dismiss(() => setPlatform(null));

  return (
    <div className="fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-4 md:safe-bottom">
      <div className="flex w-full max-w-md items-center gap-3 rounded-2xl bg-card p-3 text-sm text-card-foreground shadow-elevated ring-1 ring-foreground/10">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
          {platform === "ios" ? (
            <Share className="size-4" aria-hidden="true" />
          ) : (
            <Download className="size-4" aria-hidden="true" />
          )}
        </span>

        <div className="min-w-0 flex-1">
          <p className="font-medium">Instalar o Mofin</p>
          {platform === "ios" ? (
            <p className="text-xs text-muted-foreground">
              Toque em <Share className="inline size-3" aria-hidden="true" /> Compartilhar e depois em{" "}
              <SquarePlus className="inline size-3" aria-hidden="true" /> Adicionar à Tela de Início.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">Acesso rápido, direto da tela inicial.</p>
          )}
        </div>

        {platform === "android" && (
          <Button type="button" size="sm" onClick={handleInstall}>
            Instalar
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Dispensar sugestão de instalação"
          onClick={hide}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
