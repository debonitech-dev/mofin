"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import {
  acceptInvitationAction,
  createAdditionalWalletAction,
  createLinkedWalletAction,
  createWalletAction,
  inviteMemberAction,
  type MemberFormState,
} from "@/server/actions/members";

const inputClass =
  "h-10 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

function FormMessage({ state }: { state: MemberFormState }) {
  if (state?.error) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {state.error}
      </p>
    );
  }
  if (state?.notice) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {state.notice}
      </p>
    );
  }
  return null;
}

export function CreateWalletForm() {
  const [state, action, pending] = useActionState(createWalletAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <label htmlFor="wallet-name" className="block text-sm font-medium">
        Nome da carteira
      </label>
      <input
        id="wallet-name"
        name="name"
        required
        maxLength={60}
        defaultValue="Carteira da família"
        className={inputClass}
      />
      <FormMessage state={state} />
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Criando…" : "Criar carteira"}
      </Button>
    </form>
  );
}

export function AcceptInvitationForm() {
  const [state, action, pending] = useActionState(acceptInvitationAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <FormMessage state={state} />
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Entrando…" : "Aceitar convite"}
      </Button>
    </form>
  );
}

export function CreateLinkedWalletForm() {
  const [state, action, pending] = useActionState(createLinkedWalletAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <div>
        <label htmlFor="linked-wallet-name" className="block text-sm font-medium">
          Nome da carteira
        </label>
        <input
          id="linked-wallet-name"
          name="name"
          required
          maxLength={60}
          defaultValue="Carteira dos pais"
          className={inputClass}
        />
      </div>
      <div>
        <label htmlFor="linked-wallet-email" className="block text-sm font-medium">
          E-mail de quem vai ser o dono dela
        </label>
        <input
          id="linked-wallet-email"
          name="email"
          type="email"
          required
          maxLength={254}
          autoComplete="off"
          className={inputClass}
          placeholder="pessoa@exemplo.com"
        />
      </div>
      <FormMessage state={state} />
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Criando…" : "Criar carteira separada"}
      </Button>
    </form>
  );
}

export function CreateAdditionalWalletForm() {
  const [state, action, pending] = useActionState(createAdditionalWalletAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <label htmlFor="additional-wallet-name" className="block text-sm font-medium">
        Nome da carteira
      </label>
      <input
        id="additional-wallet-name"
        name="name"
        required
        maxLength={60}
        defaultValue="Condomínio"
        className={inputClass}
      />
      <FormMessage state={state} />
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Criando…" : "Criar carteira extra"}
      </Button>
    </form>
  );
}

export function InviteMemberForm() {
  const [state, action, pending] = useActionState(inviteMemberAction, undefined);
  return (
    <form action={action} className="space-y-3">
      <label htmlFor="invite-email" className="block text-sm font-medium">
        E-mail de quem vai participar
      </label>
      <div className="flex gap-2">
        <input
          id="invite-email"
          name="email"
          type="email"
          required
          maxLength={254}
          autoComplete="off"
          className={inputClass}
          placeholder="pessoa@exemplo.com"
        />
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? "Convidando…" : "Convidar"}
        </Button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
