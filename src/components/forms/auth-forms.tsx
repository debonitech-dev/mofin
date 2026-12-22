"use client";

import { useActionState, useEffect } from "react";

import { Button } from "@/components/ui/button";
import {
  requestOtp,
  resendOtp,
  verifyOtp,
  type OtpFormState,
  type VerifyOtpState,
} from "@/server/actions/auth";

const inputClass =
  "h-10 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

function FormMessage({ state }: { state: OtpFormState | VerifyOtpState }) {
  if (state?.error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {state.error}
      </p>
    );
  }
  if (state && "notice" in state && state.notice) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {state.notice}
      </p>
    );
  }
  return null;
}

/** /login: pede o código de 6 dígitos por e-mail. */
export function EmailOtpForm() {
  const [state, action, pending] = useActionState(requestOtp, undefined);
  return (
    <form action={action} className="space-y-3">
      <label htmlFor="email" className="block text-sm font-medium">
        E-mail
      </label>
      <input
        id="email"
        name="email"
        type="email"
        required
        autoComplete="email"
        inputMode="email"
        maxLength={254}
        className={inputClass}
        placeholder="voce@exemplo.com"
      />
      <FormMessage state={state} />
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Enviando…" : "Receber código por e-mail"}
      </Button>
    </form>
  );
}

/** /login/verificar: digita o código; navegação real até o callback do Auth.js. */
export function VerifyOtpForm() {
  const [state, action, pending] = useActionState(verifyOtp, undefined);

  useEffect(() => {
    if (state?.redirectTo) window.location.assign(state.redirectTo);
  }, [state]);

  return (
    <form action={action} className="space-y-3">
      <label htmlFor="code" className="block text-sm font-medium">
        Código de 6 dígitos
      </label>
      <input
        id="code"
        name="code"
        required
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        minLength={6}
        autoFocus
        className={`${inputClass} text-center font-mono text-lg tracking-[0.4em]`}
        placeholder="000000"
        data-testid="otp-code-input"
      />
      <FormMessage state={state} />
      <Button type="submit" size="lg" className="w-full" disabled={pending || Boolean(state?.redirectTo)}>
        {pending || state?.redirectTo ? "Verificando…" : "Entrar"}
      </Button>
    </form>
  );
}

export function ResendOtpForm() {
  const [state, action, pending] = useActionState(resendOtp, undefined);
  return (
    <form action={action} className="space-y-2 text-center">
      <Button type="submit" variant="link" disabled={pending}>
        {pending ? "Reenviando…" : "Reenviar código"}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
