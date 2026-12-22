"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { MoneyInput } from "@/components/ui/money-input";
import { archiveDebtAction, createDebtAction, updateDebtAction, type DebtFormState } from "@/server/actions/debts";

const inputClass =
  "h-10 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

const MONTH_OPTIONS = [
  { value: 1, label: "Jan" },
  { value: 2, label: "Fev" },
  { value: 3, label: "Mar" },
  { value: 4, label: "Abr" },
  { value: 5, label: "Mai" },
  { value: 6, label: "Jun" },
  { value: 7, label: "Jul" },
  { value: 8, label: "Ago" },
  { value: 9, label: "Set" },
  { value: 10, label: "Out" },
  { value: 11, label: "Nov" },
  { value: 12, label: "Dez" },
] as const;

const currencyFormatter = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function formatCents(cents: number): string {
  return currencyFormatter.format(cents / 100);
}

function formatDate(iso: string): string {
  return iso.slice(0, 10).split("-").reverse().join("/");
}

function FormMessage({ state }: { state: DebtFormState }) {
  if (state.status === "error") {
    return (
      <p role="alert" className="text-sm text-destructive">
        {state.message}
      </p>
    );
  }
  return null;
}

const PLAN_MODE_OPTIONS = [
  { value: "date", label: "Por prazo (calculamos a parcela)" },
  { value: "amount", label: "Por parcela fixa (calculamos a previsão de quitação)" },
] as const;

function PlanFields({
  idPrefix,
  defaultMode,
  defaultTargetDate,
  defaultMonthlyAmount,
}: {
  idPrefix: string;
  defaultMode: "date" | "amount";
  defaultTargetDate?: string;
  defaultMonthlyAmount?: string;
}) {
  const [mode, setMode] = useState<"date" | "amount">(defaultMode);

  return (
    <div className="space-y-2">
      <label htmlFor={`${idPrefix}-plan-mode`} className="block text-sm font-medium">
        Plano de pagamento
      </label>
      <select
        id={`${idPrefix}-plan-mode`}
        name="planMode"
        value={mode}
        onChange={(e) => setMode(e.target.value as "date" | "amount")}
        className={inputClass}
      >
        {PLAN_MODE_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>

      {mode === "date" ? (
        <div>
          <label htmlFor={`${idPrefix}-target-date`} className="block text-xs text-muted-foreground">
            Prazo para quitar
          </label>
          <input
            id={`${idPrefix}-target-date`}
            name="targetDate"
            type="date"
            required
            defaultValue={defaultTargetDate}
            className={inputClass}
          />
          <p className="mt-1 text-xs text-muted-foreground">Calculamos a parcela mensal para zerar o saldo até essa data.</p>
        </div>
      ) : (
        <div>
          <label htmlFor={`${idPrefix}-monthly-amount`} className="block text-xs text-muted-foreground">
            Parcela mensal
          </label>
          <MoneyInput
            id={`${idPrefix}-monthly-amount`}
            name="monthlyAmount"
            required
            placeholder="R$ 0,00"
            defaultValue={defaultMonthlyAmount}
            className={inputClass}
          />
          <p className="mt-1 text-xs text-muted-foreground">Calculamos a previsão de quitação a partir desse valor.</p>
        </div>
      )}
    </div>
  );
}

function BoostFields({
  idPrefix,
  defaultBoostMonths,
  defaultBoostAmount,
}: {
  idPrefix: string;
  defaultBoostMonths: number[];
  defaultBoostAmount?: string;
}) {
  const [months, setMonths] = useState<number[]>(defaultBoostMonths);

  function toggle(m: number) {
    setMonths((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m].sort((a, b) => a - b)));
  }

  return (
    <div className="space-y-2">
      <label className="block text-sm font-medium">Meses com parcela reforçada (opcional)</label>
      <p className="text-xs text-muted-foreground">Ex.: 13º salário — escolha os meses e o valor daquela parcela.</p>
      <div className="flex flex-wrap gap-1.5">
        {MONTH_OPTIONS.map((m) => (
          <button
            key={m.value}
            type="button"
            onClick={() => toggle(m.value)}
            className={`h-8 rounded-md border px-2 text-xs ${
              months.includes(m.value) ? "border-primary bg-primary/10 text-primary" : "border-input text-muted-foreground"
            }`}
          >
            {m.label}
            {months.includes(m.value) ? <input type="hidden" name="boostMonths" value={m.value} /> : null}
          </button>
        ))}
      </div>
      {months.length > 0 ? (
        <div>
          <label htmlFor={`${idPrefix}-boost-amount`} className="block text-xs text-muted-foreground">
            Valor da parcela reforçada
          </label>
          <MoneyInput
            id={`${idPrefix}-boost-amount`}
            name="boostAmount"
            required
            placeholder="R$ 0,00"
            defaultValue={defaultBoostAmount}
            className={inputClass}
          />
        </div>
      ) : null}
    </div>
  );
}

export function NewDebtForm() {
  const [state, action, pending] = useActionState<DebtFormState, FormData>(createDebtAction, { status: "idle" });

  return (
    <form action={action} className="space-y-3 rounded-xl border border-border bg-card p-4">
      <h2 className="font-semibold">Nova dívida</h2>
      <div>
        <label htmlFor="debt-name" className="block text-sm font-medium">
          Nome
        </label>
        <input id="debt-name" name="name" required maxLength={60} placeholder="Ex.: Financiamento do carro" className={inputClass} />
      </div>
      <div>
        <label htmlFor="debt-total" className="block text-sm font-medium">
          Valor total da dívida
        </label>
        <MoneyInput id="debt-total" name="totalAmount" required placeholder="R$ 0,00" className={inputClass} />
      </div>
      <PlanFields idPrefix="debt-new" defaultMode="date" />
      <div>
        <label htmlFor="debt-due-day" className="block text-sm font-medium">
          Dia do vencimento
        </label>
        <input id="debt-due-day" name="dueDay" type="number" min={1} max={31} required defaultValue={10} className={inputClass} />
      </div>
      <BoostFields idPrefix="debt-new" defaultBoostMonths={[]} />
      <p className="rounded-xl bg-muted p-3 text-xs text-muted-foreground">
        Criamos uma categoria dedicada e já geramos a primeira conta a pagar mensal. Pagar a mais abate o saldo e
        encurta o prazo sozinho — a última parcela nunca passa do que ainda falta.
      </p>
      <FormMessage state={state} />
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Criando…" : "Criar dívida"}
      </Button>
    </form>
  );
}

export function EditDebtForm({
  debt,
  onDone,
}: {
  debt: {
    id: string;
    monthlyAmountCents: number;
    targetDate: string | null;
    name: string;
    dueDay: number;
    boostMonths: number[] | null;
    boostAmountCents: number | null;
  };
  onDone: () => void;
}) {
  const [state, action, pending] = useActionState<DebtFormState, FormData>(updateDebtAction, { status: "idle" });
  if (state.status === "ok") onDone();

  const defaultMode: "date" | "amount" = debt.targetDate ? "date" : "amount";

  return (
    <form action={action} className="space-y-3 border-t border-border pt-3">
      <input type="hidden" name="id" value={debt.id} />
      <div>
        <label htmlFor={`edit-debt-name-${debt.id}`} className="block text-xs font-medium text-muted-foreground">
          Nome
        </label>
        <input
          id={`edit-debt-name-${debt.id}`}
          name="name"
          required
          maxLength={60}
          defaultValue={debt.name}
          className={inputClass}
        />
      </div>
      <PlanFields
        idPrefix={`edit-debt-${debt.id}`}
        defaultMode={defaultMode}
        defaultTargetDate={debt.targetDate ?? undefined}
        defaultMonthlyAmount={(debt.monthlyAmountCents / 100).toFixed(2)}
      />
      <p className="text-xs text-muted-foreground">
        Mudar o prazo ou a parcela recalcula automaticamente o outro lado do plano, a partir do saldo devedor atual.
      </p>
      <div>
        <label htmlFor={`edit-debt-due-${debt.id}`} className="block text-xs font-medium text-muted-foreground">
          Dia do vencimento
        </label>
        <input
          id={`edit-debt-due-${debt.id}`}
          name="dueDay"
          type="number"
          min={1}
          max={31}
          required
          defaultValue={debt.dueDay}
          className={inputClass}
        />
      </div>
      <BoostFields
        idPrefix={`edit-debt-${debt.id}`}
        defaultBoostMonths={debt.boostMonths ?? []}
        defaultBoostAmount={debt.boostAmountCents ? (debt.boostAmountCents / 100).toFixed(2) : undefined}
      />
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

export function DebtItem({
  debt,
}: {
  debt: {
    id: string;
    name: string;
    status: string;
    totalAmountCents: number;
    paidAmountCents: number;
    remainingCents: number;
    percentPaid: number;
    monthlyAmountCents: number;
    targetDate: string | null;
    dueDay: number;
    boostMonths: number[] | null;
    boostAmountCents: number | null;
    nextDueDate: string | null;
    nextAmountCents: number | null;
    projectedPayoffDate: string | null;
  };
}) {
  const [editing, setEditing] = useState(false);
  const paidOff = debt.status === "paid_off";

  return (
    <li>
      <Card size="sm">
        <CardContent className="space-y-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-medium">{debt.name}</p>
              <p className="text-xs text-muted-foreground">
                {paidOff ? "Quitada" : `Vencimento todo dia ${debt.dueDay}`}
                {debt.targetDate
                  ? ` · prazo ${formatDate(debt.targetDate)}`
                  : debt.projectedPayoffDate
                    ? ` · previsão de quitar em ${formatDate(debt.projectedPayoffDate)}`
                    : ""}
              </p>
            </div>
            {!paidOff ? (
              <div className="flex shrink-0 gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setEditing((v) => !v)}>
                  {editing ? "Fechar" : "Editar"}
                </Button>
                <form action={archiveDebtAction}>
                  <input type="hidden" name="id" value={debt.id} />
                  <Button type="submit" variant="destructive" size="sm">
                    Arquivar
                  </Button>
                </form>
              </div>
            ) : null}
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary" style={{ width: `${debt.percentPaid}%` }} />
          </div>
          <p className="text-xs text-muted-foreground">
            Pago {formatCents(debt.paidAmountCents)} de {formatCents(debt.totalAmountCents)} ({debt.percentPaid}%) — falta{" "}
            {formatCents(debt.remainingCents)}
          </p>
          {debt.nextDueDate && debt.nextAmountCents !== null ? (
            <p className="text-xs text-muted-foreground">
              Próxima parcela: {formatCents(debt.nextAmountCents)} em {formatDate(debt.nextDueDate)} (Contas a pagar)
            </p>
          ) : null}
          {editing ? (
            <EditDebtForm
              debt={{
                id: debt.id,
                name: debt.name,
                monthlyAmountCents: debt.monthlyAmountCents,
                targetDate: debt.targetDate,
                dueDay: debt.dueDay,
                boostMonths: debt.boostMonths,
                boostAmountCents: debt.boostAmountCents,
              }}
              onDone={() => setEditing(false)}
            />
          ) : null}
        </CardContent>
      </Card>
    </li>
  );
}
