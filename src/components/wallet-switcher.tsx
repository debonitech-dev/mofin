"use client";

import { useTransition } from "react";

import { switchWalletAction } from "@/server/actions/members";

export interface WalletOption {
  id: string;
  name: string;
}

/**
 * Seletor da carteira ativa no cabeçalho. Com uma carteira só mostra apenas
 * o nome (comportamento anterior). A troca vale só para este dispositivo
 * (cookie) e termina em redirect feito pela Server Action.
 */
export function WalletSwitcher({ wallets, activeWalletId, activeWalletName }: {
  wallets: WalletOption[];
  activeWalletId: string;
  activeWalletName: string;
}) {
  const [pending, startTransition] = useTransition();

  if (wallets.length < 2) {
    return <span className="truncate text-sm text-muted-foreground">{activeWalletName}</span>;
  }

  return (
    <select
      aria-label="Carteira ativa"
      value={activeWalletId}
      disabled={pending}
      onChange={(e) => {
        const walletId = e.target.value;
        startTransition(() => switchWalletAction(walletId));
      }}
      className="h-8 max-w-44 min-w-0 truncate rounded-xl border border-input bg-background px-2 text-sm text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 dark:bg-input/30"
    >
      {wallets.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
        </option>
      ))}
    </select>
  );
}
