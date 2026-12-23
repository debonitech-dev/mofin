import Image from "next/image";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { HideValuesToggle } from "@/components/hide-values-toggle";
import { ThemeToggle } from "@/components/theme-toggle";
import { TopTabs } from "@/components/nav";
import { WalletSwitcher, type WalletOption } from "@/components/wallet-switcher";
import logo from "../../public/brand/mofin-logo.png";

/**
 * Cabeçalho fixo do app autenticado: marca + seletor de carteira, abas de
 * navegação em telas md+ e alternância de tema. A navegação mobile vive em
 * `BottomNav` (`nav.tsx`).
 */
export function AppHeader({
  walletName,
  walletId,
  wallets,
  invoiceBadge,
}: {
  walletName: string;
  walletId: string;
  /** Carteiras acessíveis pelo usuário (home + extras) para o seletor. */
  wallets: WalletOption[];
  invoiceBadge?: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-4">
        <Link href="/dashboard" className="flex shrink-0 items-center gap-2 font-heading font-extrabold tracking-tight">
          <Image src={logo} alt="" className="size-7 rounded-lg" priority />
          <span className="hidden sm:inline">Mofin</span>
        </Link>

        <WalletSwitcher wallets={wallets} activeWalletId={walletId} activeWalletName={walletName} />

        <div className="ml-auto flex items-center gap-2">
          <Suspense fallback={<div className="hidden h-8 w-64 md:block" />}>
            <TopTabs invoiceBadge={invoiceBadge} />
          </Suspense>
          <HideValuesToggle />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
