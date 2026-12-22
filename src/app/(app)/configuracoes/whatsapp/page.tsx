import { MessageCircle } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { PhoneContactForm } from "@/components/forms/phone-contact-form";
import { Button } from "@/components/ui/button";
import { deletePhoneContactAction } from "@/server/actions/phoneContacts";
import { requireWalletContext } from "@/server/dal/context";
import { getWalletSummary, listCreatedWallets } from "@/server/dal/members";
import { listMembersForPhoneContacts, listPhoneContacts } from "@/server/dal/phoneContacts";

export const metadata: Metadata = { title: "Telefones do WhatsApp" };

export const instant = false;

export default function ConfiguracoesWhatsappPage() {
  return (
    <div className="space-y-6">
      <header className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <MessageCircle className="size-5" aria-hidden="true" />
        </span>
        <div className="space-y-1">
          <h1 className="text-lg font-semibold">Telefones do WhatsApp</h1>
          <p className="text-sm text-muted-foreground">
            Diga ao assistente quem é cada número. Assim, um lançamento enviado pelo WhatsApp fica no nome de quem
            mandou a mensagem, e não no de quem criou a chave de API.
          </p>
        </div>
      </header>
      <Suspense fallback={<div className="h-40 rounded-xl border border-border bg-card" />}>
        <PhoneContactsSections />
      </Suspense>
    </div>
  );
}

/** Própria carteira + carteiras vinculadas criadas pelo owner (§4.4.5). Só o owner acessa. */
async function PhoneContactsSections() {
  await connection();
  const ctx = await requireWalletContext();
  if (ctx.role !== "owner") redirect("/configuracoes");

  const [ownWallet, createdWallets] = await Promise.all([getWalletSummary(ctx), listCreatedWallets(ctx)]);
  const targets = [ownWallet, ...createdWallets.map((w) => ({ id: w.id, name: w.name }))];

  const sections = await Promise.all(
    targets.map(async (w) => ({
      walletId: w.id,
      walletName: w.name,
      contacts: await listPhoneContacts(ctx, w.id),
      members: await listMembersForPhoneContacts(ctx, w.id),
    })),
  );

  return (
    <div className="space-y-6">
      {sections.map((s) => (
        <section key={s.walletId} className="space-y-3 rounded-xl border border-border bg-card p-4">
          <h2 className="font-semibold">{s.walletName}</h2>
          {s.contacts.length > 0 ? (
            <ul className="divide-y divide-border">
              {s.contacts.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{c.phoneNumber}</p>
                    <p className="truncate text-xs text-muted-foreground">{c.userName ?? "Membro sem nome"}</p>
                  </div>
                  <form action={deletePhoneContactAction}>
                    <input type="hidden" name="walletId" value={s.walletId} />
                    <input type="hidden" name="contactId" value={c.id} />
                    <Button type="submit" variant="ghost" size="sm">
                      Remover
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Nenhum telefone cadastrado.</p>
          )}
          {s.members.length > 0 ? (
            <PhoneContactForm
              walletId={s.walletId}
              members={s.members.map((m) => ({ id: m.id, label: m.name ?? m.email }))}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              Ninguém entrou nesta carteira ainda. Cadastre o telefone depois que o convite for aceito.
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
