import { Suspense, type ReactNode } from "react";
import { Toaster } from "sonner";

import { AppHeader } from "@/components/app-header";
import { BudgetNavBadge } from "@/components/budget-nav-badge";
import { CardInvoiceNavBadge } from "@/components/card-invoice-nav-badge";
import { BottomNav } from "@/components/nav";
import { NotificationPrompt } from "@/components/notification-prompt";
// Fallback do cron de recorrentes (T3.2, §3.4) — materializa ocorrências vencidas no máx. 1x/hora/carteira.
import { RecurringMaterializer } from "@/components/recurring-materializer";
// Importar o módulo de auth registra o resolver de sessão usado por
// requireWalletContext() (sem ele o DAL fica fail-closed).
import "@/server/auth";
import { requireWalletContext } from "@/server/dal/context";
import { getWalletSummary } from "@/server/dal/members";
import { listUserWallets } from "@/server/dal/walletMembership";

/**
 * Shell das rotas autenticadas (dashboard, lançamentos, contas, etc.).
 *
 * Exige sessão + carteira via DAL (§4.5): sem sessão ⇒ /login; sem carteira
 * ⇒ /onboarding. Com `cacheComponents`, o acesso à sessão fica dentro de
 * <Suspense>; as páginas filhas só são renderizadas depois do gate.
 */
async function AuthenticatedShell({ children }: { children: ReactNode }) {
  const ctx = await requireWalletContext();
  const [wallet, userWallets] = await Promise.all([getWalletSummary(ctx), listUserWallets(ctx.db, ctx.userId)]);

  return (
    <>
      <AppHeader
        walletName={wallet.name}
        walletId={wallet.id}
        wallets={userWallets.map(({ id, name }) => ({ id, name }))}
        invoiceBadge={<CardInvoiceNavBadge />}
      />
      <Suspense fallback={null}>
        <RecurringMaterializer />
      </Suspense>
      <main className="mx-auto w-full max-w-5xl flex-1 animate-in px-4 pt-4 pb-24 fade-in slide-in-from-bottom-1 duration-300 md:pb-10">
        {children}
      </main>
      <Suspense fallback={<div className="safe-bottom fixed inset-x-0 bottom-0 z-40 h-16 border-t border-border bg-card md:hidden" />}>
        <BottomNav budgetBadge={<BudgetNavBadge />} invoiceBadge={<CardInvoiceNavBadge />} />
      </Suspense>
      <NotificationPrompt />
      {/* Toasts (sonner) de todo o app autenticado — sem isto nenhum toast aparece. */}
      <Toaster position="top-center" theme="system" richColors closeButton />
    </>
  );
}

function ShellFallback() {
  return (
    <>
      <div className="h-14 border-b border-border" />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 pt-4" aria-busy="true" />
    </>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col">
      <Suspense fallback={<ShellFallback />}>
        <AuthenticatedShell>{children}</AuthenticatedShell>
      </Suspense>
    </div>
  );
}
