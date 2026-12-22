"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { createPhoneContactAction } from "@/server/actions/phoneContacts";

const inputClass =
  "h-10 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

export function PhoneContactForm({
  walletId,
  members,
}: {
  walletId: string;
  members: { id: string; label: string }[];
}) {
  const [state, action, pending] = useActionState(createPhoneContactAction, undefined);
  const phoneId = `phone-${walletId}`;
  const memberId = `member-${walletId}`;

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="walletId" value={walletId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={phoneId} className="block text-sm font-medium">
            Telefone do WhatsApp
          </label>
          <input
            id={phoneId}
            name="phoneNumber"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            required
            maxLength={64}
            placeholder="+55 11 99999-8888"
            className={inputClass}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={memberId} className="block text-sm font-medium">
            Pessoa
          </label>
          <select id={memberId} name="userId" required defaultValue="" className={inputClass}>
            <option value="" disabled>
              Escolha um membro
            </option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {state?.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
      {state?.notice ? (
        <p role="status" className="text-sm text-muted-foreground">
          {state.notice}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Salvando…" : "Cadastrar telefone"}
      </Button>
    </form>
  );
}
