import { BookOpen, KeyRound } from "lucide-react";
import { connection } from "next/server";
import Link from "next/link";
import { Suspense } from "react";

import { ApiKeysManager, ManagedWalletApiKeys, type ApiKeyRow, type ManagedWalletRow } from "@/components/forms/api-keys-manager";
import { listApiKeys, listManagedApiKeys } from "@/server/dal/apiKeys";
import { requireWalletContext } from "@/server/dal/context";
import { listCreatedWallets } from "@/server/dal/members";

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
      <Link
        href="/api"
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center gap-2 rounded-xl border border-border bg-card p-3 text-sm font-medium text-primary hover:bg-accent/50"
      >
        <BookOpen className="size-4" aria-hidden="true" />
        Ver documentação da API (link público, sem login)
      </Link>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Carregando chaves…</p>}>
        <ApiKeysSection />
      </Suspense>
      <Suspense fallback={null}>
        <ManagedWalletsSection />
      </Suspense>
    </div>
  );
}

function toRows(keys: Awaited<ReturnType<typeof listApiKeys>>): ApiKeyRow[] {
  return keys.map((k) => ({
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
}

async function ApiKeysSection() {
  await connection();
  const ctx = await requireWalletContext();
  const keys = await listApiKeys(ctx);

  return <ApiKeysManager keys={toRows(keys)} isOwner={ctx.role === "owner"} />;
}

/** Chaves das carteiras vinculadas que o usuário atual criou (§4.4.5). */
async function ManagedWalletsSection() {
  await connection();
  const ctx = await requireWalletContext();
  if (ctx.role !== "owner") return null;

  const createdWallets = await listCreatedWallets(ctx);
  if (createdWallets.length === 0) return null;

  const wallets: ManagedWalletRow[] = await Promise.all(
    createdWallets.map(async (w) => ({
      walletId: w.id,
      walletName: w.name,
      keys: toRows(await listManagedApiKeys(ctx, w.id)),
    })),
  );

  return <ManagedWalletApiKeys wallets={wallets} />;
}
