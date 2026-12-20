import { Suspense, type ReactNode } from "react";

import { AppHeader } from "@/components/app-header";
import { BottomNav } from "@/components/nav";

/**
 * Shell das rotas autenticadas (dashboard, lançamentos, contas, etc.).
 *
 * MOCK TEMPORÁRIO: a sessão/carteira real (`requireWalletContext`) é da
 * T2.1. Até lá, usa um contexto fixo só para a navegação funcionar — não
 * há autenticação de verdade aqui.
 */
const MOCK_WALLET = { name: "Carteira da família" };

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col">
      <AppHeader walletName={MOCK_WALLET.name} />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 pt-4 pb-24 md:pb-10">
        {children}
      </main>
      <Suspense fallback={<div className="safe-bottom fixed inset-x-0 bottom-0 z-40 h-16 border-t border-border bg-card md:hidden" />}>
        <BottomNav />
      </Suspense>
    </div>
  );
}
