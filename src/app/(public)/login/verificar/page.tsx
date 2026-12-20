import type { Metadata } from "next";
import Link from "next/link";

import { ResendOtpForm, VerifyOtpForm } from "@/components/forms/auth-forms";

export const metadata: Metadata = { title: "Verificar código" };

/**
 * Digitação do código OTP (§4.3.2). O e-mail fica no cookie httpOnly
 * `otp_email` (nunca na URL) e é lido pelas Server Actions.
 * Mensagem idêntica para e-mail autorizado e não autorizado (anti-enumeração).
 */
export default function VerificarPage() {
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
