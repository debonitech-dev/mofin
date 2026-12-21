import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { ResendOtpForm, VerifyOtpForm } from "@/components/forms/auth-forms";

export const metadata: Metadata = { title: "Verificar código" };

// Permite que a rota bloqueie a navegação (não é prerenderizável: precisa
// do nonce do CSP por requisição — ver nota abaixo).
export const instant = false;

/**
 * Digitação do código OTP (§4.3.2). O e-mail fica no cookie httpOnly
 * `otp_email` (nunca na URL) e é lido pelas Server Actions.
 * Mensagem idêntica para e-mail autorizado e não autorizado (anti-enumeração).
 */
export default async function VerificarPage() {
  // Ver nota em `login/page.tsx`: precisa ser dinâmica para o nonce do CSP
  // (gerado por requisição em proxy.ts) bater com o HTML servido.
  await connection();

  return (
    <div className="space-y-6 rounded-2xl border border-border bg-card p-6 shadow-sm">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Verificar código</h1>
        <p className="text-sm text-muted-foreground">
          Se o e-mail estiver autorizado, enviamos um código de 6 dígitos. Ele expira em 10 minutos.
        </p>
      </div>

      <VerifyOtpForm />
      <ResendOtpForm />

      <p className="text-center text-sm">
        <Link href="/login" className="text-muted-foreground underline-offset-4 hover:underline">
          Usar outro e-mail
        </Link>
      </p>
    </div>
  );
}
