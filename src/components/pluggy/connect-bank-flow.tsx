"use client";

import { useActionState, useState, useTransition } from "react";
import { Landmark, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  createPluggyConnectTokenAction,
  linkPluggyAccountAction,
  listPluggyItemAccountsAction,
  previewLinkPluggyAccountAction,
  savePluggyCredentialsAction,
  type PluggyCredentialsFormState,
} from "@/server/actions/pluggy";
import type { PluggyItemAccountView, PluggyLinkPreview } from "@/server/dal/pluggyConnections";

const inputClass =
  "h-10 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

const currencyFormatter = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const formatCents = (cents: number) => currencyFormatter.format(cents / 100);

type LocalAccount = { id: string; name: string };

type Step =
  | { kind: "idle" }
  | { kind: "connecting" }
  | { kind: "loading_item" }
  | { kind: "picking"; itemId: string; bankAccounts: PluggyItemAccountView[]; error?: string }
  | { kind: "previewing"; itemId: string; pluggyAccountId: string; preview: PluggyLinkPreview }
  | { kind: "confirming"; itemId: string; pluggyAccountId: string; preview: PluggyLinkPreview }
  | { kind: "done" }
  | { kind: "error"; message: string };

function CredentialsForm({ onSaved }: { onSaved: () => void }) {
  const [state, formAction, pending] = useActionState<PluggyCredentialsFormState, FormData>(
    async (prev, formData) => {
      const result = await savePluggyCredentialsAction(prev, formData);
      if (result.status === "ok") onSaved();
      return result;
    },
    { status: "idle" },
  );

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <p className="text-sm text-muted-foreground">
          Cadastre a credencial do Meu Pluggy (client_id e client_secret gerados em{" "}
          <span className="font-medium">meu.pluggy.ai</span> → Acesso à API, depois de você conectar seu banco lá)
          antes de trazer a conta pro Mofin.
        </p>
        <form action={formAction} className="space-y-3">
          <div className="space-y-1.5">
            <label htmlFor="clientId" className="block text-sm font-medium">
              Client ID
            </label>
            <input id="clientId" name="clientId" required className={inputClass} autoComplete="off" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="clientSecret" className="block text-sm font-medium">
              Client Secret
            </label>
            <input id="clientSecret" name="clientSecret" type="password" required className={inputClass} autoComplete="off" />
          </div>
          {state.status === "error" ? (
            <p role="alert" className="text-sm text-destructive">
              {state.message}
            </p>
          ) : null}
          <Button type="submit" disabled={pending} className="w-full">
            {pending ? <Loader2 className="size-4 animate-spin" /> : null}
            Salvar credencial
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function ConnectBankFlow({ hasCredentials, accounts }: { hasCredentials: boolean; accounts: LocalAccount[] }) {
  const [credentialsReady, setCredentialsReady] = useState(hasCredentials);
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [pending, startTransition] = useTransition();
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [selectedPluggyAccountId, setSelectedPluggyAccountId] = useState("");
  const [showItemIdForm, setShowItemIdForm] = useState(false);
  const [itemIdInput, setItemIdInput] = useState("");

  async function loadItemAccounts(itemId: string) {
    setStep({ kind: "loading_item" });
    const accountsResult = await listPluggyItemAccountsAction(itemId);
    if (!accountsResult.ok) {
      setStep({ kind: "error", message: accountsResult.message });
      return;
    }
    setStep({ kind: "picking", itemId, bankAccounts: accountsResult.accounts });
  }

  async function openWidget() {
    setStep({ kind: "connecting" });
    const tokenResult = await createPluggyConnectTokenAction();
    if (!tokenResult.ok) {
      setStep({ kind: "error", message: tokenResult.message });
      return;
    }

    const { PluggyConnect } = await import("pluggy-connect-sdk");
    const widget = new PluggyConnect({
      connectToken: tokenResult.accessToken,
      includeSandbox: true,
      onSuccess: async ({ item }) => {
        const accountsResult = await listPluggyItemAccountsAction(item.id);
        if (!accountsResult.ok) {
          setStep({ kind: "error", message: accountsResult.message });
          return;
        }
        setStep({ kind: "picking", itemId: item.id, bankAccounts: accountsResult.accounts });
      },
      onError: ({ message }) => {
        setStep({ kind: "error", message });
      },
      onClose: () => {
        setStep((current) => (current.kind === "connecting" ? { kind: "idle" } : current));
      },
    });
    void widget.init();
  }

  function pickBankAccount(itemId: string, pluggyAccountId: string) {
    if (!selectedAccountId) return;
    startTransition(async () => {
      const result = await previewLinkPluggyAccountAction({
        itemId,
        pluggyAccountId,
        accountId: selectedAccountId,
      });
      if (!result.ok) {
        setStep((current) => (current.kind === "picking" ? { ...current, error: result.message } : current));
        return;
      }
      setStep({ kind: "previewing", itemId, pluggyAccountId, preview: result.preview });
    });
  }

  function confirmLink(itemId: string, pluggyAccountId: string, preview: PluggyLinkPreview) {
    setStep({ kind: "confirming", itemId, pluggyAccountId, preview });
    startTransition(async () => {
      const result = await linkPluggyAccountAction({
        itemId,
        pluggyAccountId,
        accountId: preview.accountId,
        cutoffDate: preview.cutoffDate,
        expectedNewInitialBalanceCents: preview.newInitialBalanceCents,
      });
      if (!result.ok) {
        setStep({ kind: "error", message: result.message });
        return;
      }
      setStep({ kind: "done" });
    });
  }

  if (!credentialsReady) {
    return <CredentialsForm onSaved={() => setCredentialsReady(true)} />;
  }

  if (step.kind === "done") {
    return (
      <Card>
        <CardContent className="space-y-3 pt-6 text-center">
          <p className="text-sm font-medium">Conta vinculada!</p>
          <p className="text-sm text-muted-foreground">
            O sync vai importar os lançamentos a partir de agora nas próximas rodadas.
          </p>
          <Button variant="outline" onClick={() => setStep({ kind: "idle" })}>
            Conectar outro banco
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (step.kind === "picking") {
    const linkable = step.bankAccounts.filter((a) => a.linkable);
    return (
      <Card>
        <CardContent className="space-y-4 pt-6">
          <p className="text-sm font-medium">Escolha a conta do banco e a conta do Mofin para vincular</p>
          {linkable.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nenhuma conta corrente/poupança em BRL encontrada nesse login.
            </p>
          ) : (
            <div className="space-y-3">
              <select
                className={inputClass}
                value={selectedPluggyAccountId}
                onChange={(e) => setSelectedPluggyAccountId(e.target.value)}
              >
                <option value="" disabled>
                  Conta do banco
                </option>
                {linkable.map((a) => (
                  <option key={a.pluggyAccountId} value={a.pluggyAccountId}>
                    {a.name}
                    {a.number ? ` (${a.number})` : ""}
                  </option>
                ))}
              </select>
              <select className={inputClass} value={selectedAccountId} onChange={(e) => setSelectedAccountId(e.target.value)}>
                <option value="" disabled>
                  Conta do Mofin
                </option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              {step.error ? (
                <p role="alert" className="text-sm text-destructive">
                  {step.error}
                </p>
              ) : null}
              <Button
                className="w-full"
                disabled={!selectedPluggyAccountId || !selectedAccountId || pending}
                onClick={() => pickBankAccount(step.itemId, selectedPluggyAccountId)}
              >
                {pending ? <Loader2 className="size-4 animate-spin" /> : null}
                Ver prévia
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  if (step.kind === "previewing" || step.kind === "confirming") {
    const { preview } = step;
    return (
      <Card>
        <CardContent className="space-y-3 pt-6">
          <p className="text-sm font-medium">
            Vincular {preview.pluggyAccount.name} → {preview.accountName}
          </p>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Saldo atual no banco</dt>
              <dd>{formatCents(preview.bankBalanceCents)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Novo saldo inicial da conta</dt>
              <dd className="font-medium">{formatCents(preview.newInitialBalanceCents)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Sync começa em</dt>
              <dd>{preview.syncStartsOn}</dd>
            </div>
          </dl>
          {!preview.canConfirm ? (
            <p role="alert" className="text-sm text-destructive">
              Há {preview.postCutoffTransactions.length} lançamento(s) depois do corte que precisam ser revisados antes
              de confirmar.
            </p>
          ) : null}
          <div className="flex gap-2 pt-2">
            <Button variant="outline" onClick={() => setStep({ kind: "idle" })} disabled={pending}>
              Cancelar
            </Button>
            <Button
              className="flex-1"
              disabled={!preview.canConfirm || pending}
              onClick={() => confirmLink(step.itemId, step.pluggyAccountId, preview)}
            >
              {pending ? <Loader2 className="size-4 animate-spin" /> : null}
              Confirmar vinculação
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const busy = step.kind === "connecting" || step.kind === "loading_item";

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        {step.kind === "error" ? (
          <p role="alert" className="text-sm text-destructive">
            {step.message}
          </p>
        ) : null}

        {!showItemIdForm ? (
          <>
            <Button onClick={openWidget} disabled={busy} className="w-full">
              {step.kind === "connecting" ? <Loader2 className="size-4 animate-spin" /> : <Landmark className="size-4" />}
              Conectar banco (sandbox / teste)
            </Button>
            <button
              type="button"
              className="w-full text-center text-sm text-muted-foreground underline underline-offset-2"
              onClick={() => setShowItemIdForm(true)}
            >
              Já tenho um itemId do Meu Pluggy
            </button>
          </>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Cole o <span className="font-medium">itemId</span> gerado em meu.pluggy.ai → Acesso à API, depois de
              liberar a conexão com a credencial que você acabou de cadastrar.
            </p>
            <input
              value={itemIdInput}
              onChange={(e) => setItemIdInput(e.target.value)}
              placeholder="itemId"
              className={inputClass}
              autoComplete="off"
            />
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setShowItemIdForm(false)} disabled={busy}>
                Voltar
              </Button>
              <Button
                className="flex-1"
                disabled={busy || !itemIdInput.trim()}
                onClick={() => loadItemAccounts(itemIdInput.trim())}
              >
                {step.kind === "loading_item" ? <Loader2 className="size-4 animate-spin" /> : null}
                Buscar contas
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
