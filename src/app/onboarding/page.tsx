import { Landmark, MailCheck, Hourglass } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { AcceptInvitationForm, CreateWalletForm } from "@/components/forms/member-forms";
import { Button } from "@/components/ui/button";
import { getEnv } from "@/env";
import { auth } from "@/server/auth";
import { signOutAction } from "@/server/actions/auth";
import { getOnboardingState } from "@/server/dal/members";

export const metadata: Metadata = { title: "Configurar carteira" };

/**
 * Onboarding (§4.4): usuário logado sem carteira.
 * - Convite pendente para o e-mail da sessão ⇒ aceitar e entrar na carteira existente.
 * - BOOTSTRAP_OWNER_EMAIL sem nenhuma carteira no sistema ⇒ criar a 1ª carteira.
 * - Caso contrário ⇒ aguardando convite.
 */
function Card({ icon, title, description, children }: {
  icon: ReactNode;
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-5 rounded-2xl border border-border bg-card p-6 shadow-sm">
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
          {icon}
        </span>
        <div className="space-y-1">
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
      </div>
      {children}
      <form action={signOutAction} className="text-center">
        <Button type="submit" variant="link" size="sm">
          Sair
        </Button>
      </form>
    </div>
  );
}

async function OnboardingContent() {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) redirect("/login");

  const state = await getOnboardingState(userId, getEnv().BOOTSTRAP_OWNER_EMAIL);

  switch (state.kind) {
    case "has-wallet":
      redirect("/dashboard");
    case "invitation":
      return (
        <Card
          icon={<MailCheck className="size-5" aria-hidden="true" />}
          title="Você foi convidado"
          description={`Entre na carteira "${state.walletName}" para lançar e ver as finanças compartilhadas.`}
        >
          <AcceptInvitationForm />
        </Card>
      );
    case "can-create-wallet":
      return (
        <Card
          icon={<Landmark className="size-5" aria-hidden="true" />}
          title="Configurar carteira"
          description="Crie a carteira da família. Depois você pode convidar outras pessoas em Configurações."
        >
          <CreateWalletForm />
        </Card>
      );
    case "waiting":
      return (
        <Card
          icon={<Hourglass className="size-5" aria-hidden="true" />}
          title="Aguardando convite"
          description="Sua conta ainda não participa de nenhuma carteira. Peça um convite ao administrador."
        />
      );
  }
}

export const instant = false;

export default function OnboardingPage() {
  return (
    <div className="flex min-h-full items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <Suspense fallback={<div className="h-72 rounded-2xl border border-border bg-card" />}>
          <OnboardingContent />
        </Suspense>
      </div>
    </div>
  );
}
