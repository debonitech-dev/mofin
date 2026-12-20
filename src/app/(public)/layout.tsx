import { Landmark } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { ThemeToggle } from "@/components/theme-toggle";

/**
 * Shell das rotas públicas de autenticação (login, verificar, erro).
 * Cartão centralizado, sem bottom nav — ainda não há sessão/carteira.
 */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col">
      <header className="flex items-center justify-between px-4 py-4">
        <Link href="/login" className="flex items-center gap-2 font-heading font-extrabold tracking-tight">
          <span className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Landmark className="size-4" aria-hidden="true" />
          </span>
          Finanças
        </Link>
        <ThemeToggle />
      </header>
      <main className="flex flex-1 items-center justify-center px-4 pb-16">
        <div className="w-full max-w-sm">{children}</div>
      </main>
    </div>
  );
}
