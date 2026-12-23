"use client";

import { Check, Copy, KeyRound, TriangleAlert } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  createApiKeyAction,
  createManagedApiKeyAction,
  revokeApiKeyAction,
  revokeManagedApiKeyAction,
  updateApiKeyScopesAction,
  updateManagedApiKeyScopesAction,
  type CreateApiKeyState,
} from "@/server/actions/apiKeys";

export type ApiKeyRow = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  /** Nome do dono quando a chave é de outro membro (só o owner vê). */
  ownerName: string | null;
  isOwn: boolean;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
};

const SCOPE_OPTIONS = [
  { value: "transactions:write", label: "Lançar, editar e excluir lançamentos", defaultChecked: true },
  { value: "transactions:read", label: "Consultar lançamentos", defaultChecked: true },
  { value: "reports:read", label: "Consultar resumos e orçamentos", defaultChecked: true },
  { value: "bills:read", label: "Consultar contas a pagar", defaultChecked: false },
  { value: "bills:write", label: "Criar e marcar contas a pagar como pagas", defaultChecked: false },
  { value: "invoices:read", label: "Consultar faturas de cartão", defaultChecked: false },
  { value: "invoices:write", label: "Ativar ciclo, fechar, reabrir e pagar faturas de cartão", defaultChecked: false },
  { value: "accounts:read", label: "Consultar contas e cartões", defaultChecked: false },
  { value: "accounts:write", label: "Criar e editar contas e cartões", defaultChecked: false },
  { value: "categories:read", label: "Consultar categorias", defaultChecked: false },
  { value: "categories:write", label: "Criar e editar categorias", defaultChecked: false },
  { value: "budgets:read", label: "Consultar orçamentos", defaultChecked: false },
  { value: "budgets:write", label: "Criar e editar orçamentos", defaultChecked: false },
  { value: "recurring:read", label: "Consultar lançamentos recorrentes", defaultChecked: false },
  { value: "recurring:write", label: "Criar e editar lançamentos recorrentes", defaultChecked: false },
  { value: "goals:read", label: "Consultar metas", defaultChecked: false },
  { value: "goals:write", label: "Criar e editar metas", defaultChecked: false },
  { value: "debts:read", label: "Consultar dívidas", defaultChecked: false },
  { value: "debts:write", label: "Criar e editar dívidas", defaultChecked: false },
  { value: "contacts:read", label: "Consultar telefones do WhatsApp", defaultChecked: false },
  { value: "contacts:write", label: "Cadastrar telefones do WhatsApp (só dono)", defaultChecked: false },
  { value: "notifications:write", label: "Ativar/desativar notificações do membro", defaultChecked: false },
  { value: "sync:write", label: "Sincronizar contas conectadas via Open Finance", defaultChecked: false },
] as const;

const dateFormatter = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Sao_Paulo",
});

function formatDate(iso: string | null): string {
  return iso ? dateFormatter.format(new Date(iso)) : "nunca";
}

const initialState: CreateApiKeyState = { status: "idle" };

export function ApiKeysManager({ keys, isOwner }: { keys: ApiKeyRow[]; isOwner: boolean }) {
  const [state, formAction, creating] = useActionState(createApiKeyAction, initialState);
  // Esconde o painel da chave recém-criada quando o usuário confirma que copiou.
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const newKey = state.status === "created" && state.plaintext !== dismissedKey ? state : null;

  const active = keys.filter((k) => !k.revokedAt);
  const revoked = keys.filter((k) => k.revokedAt);

  return (
    <div className="space-y-6">
      {newKey ? (
        <NewKeyPanel plaintext={newKey.plaintext} name={newKey.name} onDone={() => setDismissedKey(newKey.plaintext)} />
      ) : null}

      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 className="text-sm font-semibold">Gerar nova chave</h2>
        <form action={formAction} className="space-y-3">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Nome</span>
            <input
              name="name"
              required
              maxLength={60}
              placeholder="Ex.: Meu assistente de WhatsApp"
              className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          </label>
          <fieldset className="space-y-2 text-sm">
            <legend className="mb-1 font-medium">Permissões</legend>
            {SCOPE_OPTIONS.map((s) => (
              <label key={s.value} className="flex items-center gap-2">
                <input type="checkbox" name="scopes" value={s.value} defaultChecked={s.defaultChecked} className="size-4" />
                <span>{s.label}</span>
                <code className="text-xs text-muted-foreground">{s.value}</code>
              </label>
            ))}
          </fieldset>
          {state.status === "error" ? (
            <p role="alert" className="text-sm text-destructive">
              {state.message}
            </p>
          ) : null}
          <Button type="submit" disabled={creating}>
            <KeyRound aria-hidden="true" />
            {creating ? "Gerando…" : "Gerar chave"}
          </Button>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">{isOwner ? "Chaves da carteira" : "Minhas chaves"}</h2>
        {active.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma chave ativa.</p>
        ) : (
          <ul className="space-y-2">
            {active.map((k) => (
              <KeyItem key={k.id} item={k} />
            ))}
          </ul>
        )}
        {revoked.length > 0 ? (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Revogadas ({revoked.length})</summary>
            <ul className="mt-2 space-y-2">
              {revoked.map((k) => (
                <KeyItem key={k.id} item={k} />
              ))}
            </ul>
          </details>
        ) : null}
      </section>
    </div>
  );
}

function NewKeyPanel({ plaintext, name, onDone }: { plaintext: string; name: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(plaintext);
      setCopied(true);
    } catch {
      toast.error("Não foi possível copiar. Selecione o texto e copie manualmente.");
    }
  }

  return (
    <section
      role="alert"
      className="space-y-3 rounded-xl border border-amber-500/50 bg-amber-500/10 p-4"
      data-testid="new-api-key"
    >
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden="true" />
        <div className="space-y-1 text-sm">
          <p className="font-semibold">Copie agora — esta chave não será mostrada de novo.</p>
          <p className="text-muted-foreground">
            Chave “{name}”. Cole-a apenas no cofre seguro do seu assistente. Não envie por chat, e-mail ou print.
          </p>
        </div>
      </div>
      <code className="block break-all rounded-xl border border-border bg-background p-3 font-mono text-xs select-all">
        {plaintext}
      </code>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={copy}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? "Copiada" : "Copiar"}
        </Button>
        <Button type="button" onClick={onDone}>
          Já copiei, fechar
        </Button>
      </div>
    </section>
  );
}

function KeyItem({ item }: { item: ApiKeyRow }) {
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);

  function revoke() {
    const who = item.isOwn ? "" : ` de ${item.ownerName}`;
    if (!window.confirm(`Revogar a chave “${item.name}”${who}? O assistente que a usa para de funcionar na hora.`)) {
      return;
    }
    startTransition(async () => {
      const result = await revokeApiKeyAction(item.id);
      if (result.ok) toast.success("Chave revogada.");
      else toast.error(result.message ?? "Não foi possível revogar.");
    });
  }

  return (
    <li className="space-y-3 rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium">
            {item.name}
            {item.ownerName ? <span className="font-normal text-muted-foreground"> · {item.ownerName}</span> : null}
          </p>
          <p className="font-mono text-xs text-muted-foreground">{item.prefix}…</p>
          <p className="text-xs text-muted-foreground">
            Último uso: {formatDate(item.lastUsedAt)} · Criada em {formatDate(item.createdAt)}
            {item.revokedAt ? ` · Revogada em ${formatDate(item.revokedAt)}` : ""}
          </p>
          <p className="text-xs text-muted-foreground">{item.scopes.join(", ")}</p>
        </div>
        {item.revokedAt ? null : (
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing((v) => !v)}>
              {editing ? "Fechar" : "Editar permissões"}
            </Button>
            <Button type="button" variant="destructive" size="sm" onClick={revoke} disabled={pending}>
              {pending ? "Revogando…" : "Revogar"}
            </Button>
          </div>
        )}
      </div>
      {editing ? <EditScopesForm item={item} onDone={() => setEditing(false)} /> : null}
    </li>
  );
}

function EditScopesForm({ item, onDone }: { item: ApiKeyRow; onDone: () => void }) {
  const [pending, startTransition] = useTransition();
  const [selected, setSelected] = useState<Set<string>>(new Set(item.scopes));

  function toggle(value: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  }

  function save() {
    startTransition(async () => {
      const result = await updateApiKeyScopesAction(item.id, Array.from(selected));
      if (result.ok) {
        toast.success("Permissões atualizadas.");
        onDone();
      } else {
        toast.error(result.message ?? "Não foi possível atualizar.");
      }
    });
  }

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <fieldset className="space-y-2">
        <legend className="mb-1 text-xs font-medium text-muted-foreground">Permissões desta chave</legend>
        {SCOPE_OPTIONS.map((s) => (
          <label key={s.value} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={selected.has(s.value)}
              onChange={() => toggle(s.value)}
              className="size-4"
            />
            <span>{s.label}</span>
            <code className="text-xs text-muted-foreground">{s.value}</code>
          </label>
        ))}
      </fieldset>
      <div className="flex gap-2">
        <Button type="button" size="sm" onClick={save} disabled={pending || selected.size === 0}>
          {pending ? "Salvando…" : "Salvar permissões"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onDone} disabled={pending}>
          Cancelar
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Chaves de carteiras vinculadas (gerenciadas sem precisar entrar nelas)
// ---------------------------------------------------------------------------

export type ManagedWalletRow = {
  walletId: string;
  walletName: string;
  keys: ApiKeyRow[];
};

const managedInitialState: CreateApiKeyState = { status: "idle" };

export function ManagedWalletApiKeys({ wallets }: { wallets: ManagedWalletRow[] }) {
  if (wallets.length === 0) return null;

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold">Chaves das carteiras vinculadas</h2>
        <p className="text-xs text-muted-foreground">
          Como você criou essas carteiras, pode gerar e gerenciar as chaves de API delas por aqui — sem precisar
          que a outra pessoa saiba fazer isso.
        </p>
      </div>
      {wallets.map((w) => (
        <ManagedWalletSection key={w.walletId} wallet={w} />
      ))}
    </section>
  );
}

function ManagedWalletSection({ wallet }: { wallet: ManagedWalletRow }) {
  const [state, formAction, creating] = useActionState<CreateApiKeyState, FormData>(
    createManagedApiKeyAction,
    managedInitialState,
  );
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const newKey = state.status === "created" && state.plaintext !== dismissedKey ? state : null;

  const active = wallet.keys.filter((k) => !k.revokedAt);
  const revoked = wallet.keys.filter((k) => k.revokedAt);

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4">
      <h3 className="font-semibold">{wallet.walletName}</h3>

      {newKey ? (
        <NewKeyPanel plaintext={newKey.plaintext} name={newKey.name} onDone={() => setDismissedKey(newKey.plaintext)} />
      ) : null}

      {active.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma chave ativa.</p>
      ) : (
        <ul className="space-y-2">
          {active.map((k) => (
            <ManagedKeyItem key={k.id} walletId={wallet.walletId} item={k} />
          ))}
        </ul>
      )}
      {revoked.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Revogadas ({revoked.length})</summary>
          <ul className="mt-2 space-y-2">
            {revoked.map((k) => (
              <ManagedKeyItem key={k.id} walletId={wallet.walletId} item={k} />
            ))}
          </ul>
        </details>
      ) : null}

      <details className="text-sm">
        <summary className="cursor-pointer font-medium">Gerar nova chave para esta carteira</summary>
        <form action={formAction} className="mt-3 space-y-3">
          <input type="hidden" name="walletId" value={wallet.walletId} />
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Nome</span>
            <input
              name="name"
              required
              maxLength={60}
              placeholder="Ex.: Assistente de WhatsApp"
              className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          </label>
          <fieldset className="space-y-2 text-sm">
            <legend className="mb-1 font-medium">Permissões</legend>
            {SCOPE_OPTIONS.map((s) => (
              <label key={s.value} className="flex items-center gap-2">
                <input type="checkbox" name="scopes" value={s.value} defaultChecked={s.defaultChecked} className="size-4" />
                <span>{s.label}</span>
                <code className="text-xs text-muted-foreground">{s.value}</code>
              </label>
            ))}
          </fieldset>
          {state.status === "error" ? (
            <p role="alert" className="text-sm text-destructive">
              {state.message}
            </p>
          ) : null}
          <Button type="submit" disabled={creating}>
            <KeyRound aria-hidden="true" />
            {creating ? "Gerando…" : "Gerar chave"}
          </Button>
        </form>
      </details>
    </div>
  );
}

function ManagedKeyItem({ walletId, item }: { walletId: string; item: ApiKeyRow }) {
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);

  function revoke() {
    if (!window.confirm(`Revogar a chave “${item.name}”? O assistente que a usa para de funcionar na hora.`)) return;
    startTransition(async () => {
      const result = await revokeManagedApiKeyAction(walletId, item.id);
      if (result.ok) toast.success("Chave revogada.");
      else toast.error(result.message ?? "Não foi possível revogar.");
    });
  }

  return (
    <li className="space-y-3 rounded-xl border border-border bg-background p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium">{item.name}</p>
          <p className="font-mono text-xs text-muted-foreground">{item.prefix}…</p>
          <p className="text-xs text-muted-foreground">
            Último uso: {formatDate(item.lastUsedAt)} · Criada em {formatDate(item.createdAt)}
            {item.revokedAt ? ` · Revogada em ${formatDate(item.revokedAt)}` : ""}
          </p>
          <p className="text-xs text-muted-foreground">{item.scopes.join(", ")}</p>
        </div>
        {item.revokedAt ? null : (
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing((v) => !v)}>
              {editing ? "Fechar" : "Editar permissões"}
            </Button>
            <Button type="button" variant="destructive" size="sm" onClick={revoke} disabled={pending}>
              {pending ? "Revogando…" : "Revogar"}
            </Button>
          </div>
        )}
      </div>
      {editing ? (
        <ManagedEditScopesForm walletId={walletId} item={item} onDone={() => setEditing(false)} />
      ) : null}
    </li>
  );
}

function ManagedEditScopesForm({
  walletId,
  item,
  onDone,
}: {
  walletId: string;
  item: ApiKeyRow;
  onDone: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [selected, setSelected] = useState<Set<string>>(new Set(item.scopes));

  function toggle(value: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  }

  function save() {
    startTransition(async () => {
      const result = await updateManagedApiKeyScopesAction(walletId, item.id, Array.from(selected));
      if (result.ok) {
        toast.success("Permissões atualizadas.");
        onDone();
      } else {
        toast.error(result.message ?? "Não foi possível atualizar.");
      }
    });
  }

  return (
    <div className="space-y-3 border-t border-border pt-3">
      <fieldset className="space-y-2">
        <legend className="mb-1 text-xs font-medium text-muted-foreground">Permissões desta chave</legend>
        {SCOPE_OPTIONS.map((s) => (
          <label key={s.value} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={selected.has(s.value)}
              onChange={() => toggle(s.value)}
              className="size-4"
            />
            <span>{s.label}</span>
            <code className="text-xs text-muted-foreground">{s.value}</code>
          </label>
        ))}
      </fieldset>
      <div className="flex gap-2">
        <Button type="button" size="sm" onClick={save} disabled={pending || selected.size === 0}>
          {pending ? "Salvando…" : "Salvar permissões"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onDone} disabled={pending}>
          Cancelar
        </Button>
      </div>
    </div>
  );
}
