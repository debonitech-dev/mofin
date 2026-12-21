import { ShieldAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Não foi possível entrar" };

/**
 * Página de erro do Auth.js (`pages.error`). Mensagens genéricas: nunca
 * revelam se um e-mail existe/está autorizado.
 */
const MESSAGES = {
  Verification: {
    title: "Código inválido ou expirado",
    description: "Confira o código ou peça um novo. Cada código vale uma única vez, por 10 minutos.",
    href: "/login/verificar",
    cta: "Tentar novamente",
  },
  AccessDenied: {
    title: "Acesso não autorizado",
    description: "Peça um convite ao administrador da carteira.",
    href: "/login",
    cta: "Voltar ao login",
  },
  Default: {
    title: "Não foi possível entrar",
    description: "Tente novamente em instantes.",
    href: "/login",
    cta: "Voltar ao login",
  },
} as const;

async function ErrorContent({ searchParams }: { searchParams: PageProps<"/login/erro">["searchParams"] }) {
  const { error } = await searchParams;
  const key = error === "Verification" || error === "AccessDenied" ? error : "Default";
  const message = MESSAGES[key];

  return (
    <div className="flex flex-col items-center gap-4 rounded-2xl border border-border bg-card px-6 py-10 text-center shadow-sm">
      <span className="flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <ShieldAlert className="size-5" aria-hidden="true" />
      </span>
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">{message.title}</h1>
        <p className="text-sm text-muted-foreground">{message.description}</p>
      </div>
      <Button size="lg" render={<Link href={message.href}>{message.cta}</Link>} />
    </div>
  );
}

export const instant = false;

export default function LoginErroPage(props: PageProps<"/login/erro">) {
  return (
    <Suspense fallback={<div className="h-56 rounded-2xl border border-border bg-card" />}>
      <ErrorContent searchParams={props.searchParams} />
    </Suspense>
  );
}
