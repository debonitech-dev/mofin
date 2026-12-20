import type { Metadata } from "next";

import { EmailOtpForm } from "@/components/forms/auth-forms";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { signInWithGoogle } from "@/server/actions/auth";

export const metadata: Metadata = { title: "Entrar" };

/** Login fechado (§4): Google ou código de 6 dígitos por e-mail, sem senha. */
export default function LoginPage() {
  return (
    <div className="space-y-6 rounded-2xl border border-border bg-card p-6 shadow-sm">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Entrar</h1>
        <p className="text-sm text-muted-foreground">
          Acesso só para membros convidados da carteira.
        </p>
      </div>

      <form action={signInWithGoogle}>
        <Button type="submit" variant="outline" size="lg" className="w-full">
          Entrar com Google
        </Button>
      </form>

      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <Separator className="flex-1" />
        ou
        <Separator className="flex-1" />
      </div>

      <EmailOtpForm />
    </div>
  );
}
