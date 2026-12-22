import { KeyRound, MessageCircle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { CreateLinkedWalletForm, InviteMemberForm } from "@/components/forms/member-forms";
import { NotificationsSection } from "@/components/notifications-section";
import { SignOutButton } from "@/components/sign-out-button";
import { Button } from "@/components/ui/button";
import { getEnv } from "@/env";
import { removeMemberAction, revokeInvitationAction } from "@/server/actions/members";
import { requireWalletContext } from "@/server/dal/context";
import { isCurrentUserBootstrapOwner, listCreatedWallets, listMembers, listPendingInvitations } from "@/server/dal/members";

export const metadata: Metadata = { title: "Configurações" };

const dateFormat = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeZone: "America/Sao_Paulo" });

/** Membros e convites da carteira (§4.4). Ações administrativas só para o owner. */
async function MembersSection() {
  const ctx = await requireWalletContext();
  const isOwner = ctx.role === "owner";
  const [members, invitations, createdWallets, isBootstrapOwner] = await Promise.all([
    listMembers(ctx),
    isOwner ? listPendingInvitations(ctx) : Promise.resolve([]),
    isOwner ? listCreatedWallets(ctx) : Promise.resolve([]),
    isOwner ? isCurrentUserBootstrapOwner(ctx, getEnv().BOOTSTRAP_OWNER_EMAIL) : Promise.resolve(false),
  ]);

  return (
    <div className="space-y-6">
      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 className="font-semibold">Membros</h2>
        <ul className="divide-y divide-border">
          {members.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{m.name ?? m.email}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {m.email} · {m.role === "owner" ? "Dono" : "Membro"}
                </p>
              </div>
              {isOwner && m.id !== ctx.userId ? (
                <form action={removeMemberAction}>
                  <input type="hidden" name="userId" value={m.id} />
                  <Button type="submit" variant="destructive" size="sm">
                    Remover
                  </Button>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      {isOwner ? (
        <section className="space-y-4 rounded-xl border border-border bg-card p-4">
          <h2 className="font-semibold">Convites</h2>
          <InviteMemberForm />
          {invitations.length > 0 ? (
            <ul className="divide-y divide-border">
              {invitations.map((inv) => (
                <li key={inv.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm">{inv.email}</p>
                    <p className="text-xs text-muted-foreground">Válido até {dateFormat.format(inv.expiresAt)}</p>
                  </div>
                  <form action={revokeInvitationAction}>
                    <input type="hidden" name="invitationId" value={inv.id} />
                    <Button type="submit" variant="ghost" size="sm">
                      Revogar
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Nenhum convite pendente.</p>
          )}
        </section>
      ) : null}

      {isOwner ? (
        <section className="space-y-4 rounded-xl border border-border bg-card p-4">
          <div>
            <h2 className="font-semibold">Criar carteira para outra família</h2>
            <p className="text-sm text-muted-foreground">
              Crie uma carteira separada e independente — útil para seus pais ou outra família controlarem as
              finanças deles sem ver ou misturar com a sua. Você não entra nela: quem aceitar o convite vira o dono.
            </p>
          </div>
          {isBootstrapOwner ? <CreateLinkedWalletForm /> : null}
          {createdWallets.length > 0 ? (
            <ul className="divide-y divide-border">
              {createdWallets.map((w) => (
                <li key={w.id} className="py-2">
                  <p className="truncate text-sm font-medium">{w.name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {w.pendingInvitationEmail
                      ? `Convite pendente: ${w.pendingInvitationEmail}`
                      : `${w.memberCount} ${w.memberCount === 1 ? "membro" : "membros"}`}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/** Atalho para /configuracoes/whatsapp — só o owner gerencia telefones. */
async function WhatsappPhonesLink() {
  const ctx = await requireWalletContext();
  if (ctx.role !== "owner") return null;
  return (
    <Button
      variant="outline"
      render={
        <Link href="/configuracoes/whatsapp">
          <MessageCircle aria-hidden="true" /> Telefones do WhatsApp
        </Link>
      }
    />
  );
}

export const instant = false;

export default function ConfiguracoesPage() {
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold">Configurações</h1>

      <Suspense fallback={<div className="h-40 rounded-xl border border-border bg-card" />}>
        <MembersSection />
      </Suspense>

      <NotificationsSection />

      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          render={
            <Link href="/configuracoes/api">
              <KeyRound aria-hidden="true" /> Chaves de API
            </Link>
          }
        />
        <Suspense fallback={null}>
          <WhatsappPhonesLink />
        </Suspense>
        <SignOutButton />
      </div>
    </div>
  );
}
