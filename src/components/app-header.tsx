import Image from "next/image";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { HideValuesToggle } from "@/components/hide-values-toggle";
import { ThemeToggle } from "@/components/theme-toggle";
import { TopTabs } from "@/components/nav";
import logo from "../../public/brand/mofin-logo.png";

/**
 * Cabeçalho fixo do app autenticado: marca + nome da carteira (mock até
 * T2.1 ligar a sessão real), abas de navegação em telas md+ e alternância
 * de tema. A navegação mobile vive em `BottomNav` (`nav.tsx`).
 */
export function AppHeader({ walletName, invoiceBadge }: { walletName: string; invoiceBadge?: ReactNode }) {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-4">
        <Link href="/dashboard" className="flex shrink-0 items-center gap-2 font-heading font-extrabold tracking-tight">
          <Image src={logo} alt="" className="size-7 rounded-lg" priority />
          <span className="hidden sm:inline">Mofin</span>
        </Link>

        <span className="truncate text-sm text-muted-foreground">{walletName}</span>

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
