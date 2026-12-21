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

const KIND_LABEL: Record<string, string> = Object.fromEntries(KIND_OPTIONS.map((k) => [k.value, k.label]));

const currencyFormatter = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function formatCents(cents: number): string {
  return currencyFormatter.format(cents / 100);
}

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

export function NewGoalForm() {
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
        <label htmlFor="goal-target-date" className="block text-sm font-medium">
          Prazo (opcional)
        </label>
        <input id="goal-target-date" name="targetDate" type="date" className={inputClass} />
        <p className="mt-1 text-xs text-muted-foreground">
          Com prazo, criamos uma conta a pagar mensal em “Contas a pagar” lembrando o valor do aporte — pagá-la já
          lança o valor na categoria da meta.
        </p>
      </div>
      <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">
        Criamos uma categoria dedicada para esta meta. O progresso acompanha os lançamentos (receita e despesa) que
        você fizer nela em <strong>Lançamentos</strong> — nada é alocado automaticamente ao criar a meta.
      </p>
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
        <p className="mt-1 text-xs text-muted-foreground">
          Mudar o valor-alvo ou o prazo recalcula o aporte mensal da conta a pagar.
        </p>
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

export function GoalItem({
  goal,
}: {
  goal: {
    id: string;
    name: string;
    kind: string;
    targetAmountCents: number;
    targetDate: string | null;
    categoryName: string;
    currentAmountCents: number;
    progressPct: number;
    monthlyContributionCents: number | null;
  };
}) {
  const [editing, setEditing] = useState(false);

  return (
    <li className="space-y-3 rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{goal.name}</p>
          <p className="text-xs text-muted-foreground">
            {KIND_LABEL[goal.kind] ?? goal.kind} · categoria: {goal.categoryName}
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
        {formatCents(goal.currentAmountCents)} de {formatCents(goal.targetAmountCents)} ({goal.progressPct}%)
      </p>
      {goal.monthlyContributionCents !== null ? (
        <p className="text-xs text-muted-foreground">
          Aporte mensal em “Contas a pagar”: {formatCents(goal.monthlyContributionCents)}
        </p>
      ) : null}
      {editing ? (
        <EditGoalForm
          goal={{ id: goal.id, name: goal.name, kind: goal.kind, targetAmountCents: goal.targetAmountCents, targetDate: goal.targetDate }}
          onDone={() => setEditing(false)}
        />
      ) : null}
    </li>
  );
}
