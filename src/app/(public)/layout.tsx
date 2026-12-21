import Image from "next/image";
import type { ReactNode } from "react";

import { ThemeToggle } from "@/components/theme-toggle";
import logo from "../../../public/brand/mofin-logo.png";

/**
 * Shell das rotas públicas de autenticação (login, verificar, erro).
 * Logo + cartão centralizados na tela toda (min-h-dvh: min-h-full não tem
 * base definida aqui e encolhe pro tamanho do conteúdo), sem bottom nav —
 * ainda não há sessão/carteira.
 */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex justify-end px-4 py-4">
        <ThemeToggle />
      </header>
      <main className="flex flex-1 flex-col items-center justify-center gap-8 px-4 pb-16">
        <Image
          src={logo}
          alt="Mofin"
          priority
          className="h-24 w-24 rounded-3xl shadow-elevated"
        />
        <div className="w-full max-w-sm">{children}</div>
      </main>
    </div>
  );
}
