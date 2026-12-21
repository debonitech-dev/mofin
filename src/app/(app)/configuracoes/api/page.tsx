import { KeyRound } from "lucide-react";
import { connection } from "next/server";
import { Suspense } from "react";

import { ApiKeysManager, type ApiKeyRow } from "@/components/forms/api-keys-manager";
import { listApiKeys } from "@/server/dal/apiKeys";
import { requireWalletContext } from "@/server/dal/context";

export const instant = false;

export default function ConfiguracoesApiPage() {
  return (
    <div className="space-y-6">
      <header className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <KeyRound className="size-5" aria-hidden="true" />
        </span>
        <div className="space-y-1">
          <h1 className="text-lg font-semibold">Chaves de API</h1>
          <p className="text-sm text-muted-foreground">
            Cada pessoa gera a própria chave para o seu assistente de WhatsApp. Os lançamentos feitos com ela
            ficam no seu nome.
          </p>
        </div>
      </header>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Carregando chaves…</p>}>
        <ApiKeysSection />
      </Suspense>
    </div>
  );
}

async function ApiKeysSection() {
  await connection();
  const ctx = await requireWalletContext();
  const keys = await listApiKeys(ctx);

  const rows: ApiKeyRow[] = keys.map((k) => ({
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    scopes: k.scopes,
    ownerName: k.isOwn ? null : (k.userName ?? "Outro membro"),
    isOwn: k.isOwn,
    lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
    createdAt: k.createdAt.toISOString(),
    revokedAt: k.revokedAt?.toISOString() ?? null,
    expiresAt: k.expiresAt?.toISOString() ?? null,
  }));

  return <ApiKeysManager keys={rows} isOwner={ctx.role === "owner"} />;
}
