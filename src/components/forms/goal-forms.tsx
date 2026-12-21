"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { archiveGoalAction, createGoalAction, updateGoalAction, type GoalFormState } from "@/server/actions/goals";

const inputClass =
  "h-10 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

const KIND_OPTIONS = [
  { value: "saving", label: "Poupança / juntar dinheiro" },
  { value: "travel", label: "Viagem" },
  { value: "debt", label: "Quitar dívida" },
  { value: "other", label: "Outra" },
] as const;

function FormMessage({ state }: { state: GoalFormState }) {
  if (state.status === "error") {
    return (
      <p role="alert" className="text-sm text-destructive">
        {state.message}
      </p>
    );
  }
  return null;
}

export function NewGoalForm({ accountOptions }: { accountOptions: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState<GoalFormState, FormData>(createGoalAction, { status: "idle" });

  return (
    <form action={action} className="space-y-3 rounded-2xl border border-border bg-card p-4">
      <h2 className="font-semibold">Nova meta</h2>
      <div>
        <label htmlFor="goal-name" className="block text-sm font-medium">
          Nome
        </label>
        <input id="goal-name" name="name" required maxLength={60} placeholder="Ex.: Viagem para a praia" className={inputClass} />
      </div>
      <div>
        <label htmlFor="goal-kind" className="block text-sm font-medium">
          Tipo
        </label>
        <select id="goal-kind" name="kind" defaultValue="saving" className={inputClass}>
          {KIND_OPTIONS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="goal-target" className="block text-sm font-medium">
          Valor-alvo
        </label>
        <input id="goal-target" name="target" required placeholder="R$ 0,00" className={inputClass} />
      </div>
      <div>
        <label htmlFor="goal-account" className="block text-sm font-medium">
          Conta que mede o progresso
        </label>
        <select id="goal-account" name="accountId" required defaultValue="" className={inputClass}>
          <option value="" disabled>
            Selecione uma conta
          </option>
          {accountOptions.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <p className="mt-1 text-xs text-muted-foreground">
          O progresso da meta acompanha o saldo dessa conta — dedique uma conta só para ela, se puder.
        </p>
      </div>
      <div>
        <label htmlFor="goal-target-date" className="block text-sm font-medium">
          Prazo (opcional)
        </label>
        <input id="goal-target-date" name="targetDate" type="date" className={inputClass} />
      </div>
      <FormMessage state={state} />
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Criando…" : "Criar meta"}
      </Button>
    </form>
  );
}

export function EditGoalForm({
  goal,
  onDone,
}: {
  goal: { id: string; name: string; kind: string; targetAmountCents: number; targetDate: string | null };
  onDone: () => void;
}) {
  const [state, action, pending] = useActionState<GoalFormState, FormData>(updateGoalAction, { status: "idle" });
  if (state.status === "ok") onDone();

  return (
    <form action={action} className="space-y-3 border-t border-border pt-3">
      <input type="hidden" name="id" value={goal.id} />
      <div>
        <label htmlFor={`edit-name-${goal.id}`} className="block text-xs font-medium text-muted-foreground">
          Nome
        </label>
        <input id={`edit-name-${goal.id}`} name="name" required maxLength={60} defaultValue={goal.name} className={inputClass} />
      </div>
      <div>
        <label htmlFor={`edit-kind-${goal.id}`} className="block text-xs font-medium text-muted-foreground">
          Tipo
        </label>
        <select id={`edit-kind-${goal.id}`} name="kind" defaultValue={goal.kind} className={inputClass}>
          {KIND_OPTIONS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`edit-target-${goal.id}`} className="block text-xs font-medium text-muted-foreground">
          Valor-alvo
        </label>
        <input
          id={`edit-target-${goal.id}`}
          name="target"
          required
          defaultValue={(goal.targetAmountCents / 100).toFixed(2)}
          className={inputClass}
        />
      </div>
      <div>
        <label htmlFor={`edit-date-${goal.id}`} className="block text-xs font-medium text-muted-foreground">
          Prazo (opcional)
        </label>
        <input
          id={`edit-date-${goal.id}`}
          name="targetDate"
          type="date"
          defaultValue={goal.targetDate ?? ""}
          className={inputClass}
        />
      </div>
      <FormMessage state={state} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Salvando…" : "Salvar"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onDone} disabled={pending}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

const KIND_LABEL: Record<string, string> = Object.fromEntries(KIND_OPTIONS.map((k) => [k.value, k.label]));

export function GoalItem({
  goal,
}: {
  goal: {
    id: string;
    name: string;
    kind: string;
    targetAmountCents: number;
    targetDate: string | null;
    accountName: string;
    currentAmountCents: number;
    progressPct: number;
  };
}) {
  const [editing, setEditing] = useState(false);

  return (
    <li className="space-y-3 rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{goal.name}</p>
          <p className="text-xs text-muted-foreground">
            {KIND_LABEL[goal.kind] ?? goal.kind} · conta: {goal.accountName}
            {goal.targetDate ? ` · prazo ${goal.targetDate.slice(0, 10)}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setEditing((v) => !v)}>
            {editing ? "Fechar" : "Editar"}
          </Button>
          <form action={archiveGoalAction}>
            <input type="hidden" name="id" value={goal.id} />
            <Button type="submit" variant="destructive" size="sm">
              Arquivar
            </Button>
          </form>
        </div>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${goal.progressPct}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">
        {(goal.currentAmountCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} de{" "}
        {(goal.targetAmountCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} ({goal.progressPct}%)
      </p>
      {editing ? (
        <EditGoalForm
          goal={{ id: goal.id, name: goal.name, kind: goal.kind, targetAmountCents: goal.targetAmountCents, targetDate: goal.targetDate }}
          onDone={() => setEditing(false)}
        />
      ) : null}
    </li>
  );
}
