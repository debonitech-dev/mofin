'use client';

import { useActionState, useEffect } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MoneyInput } from '@/components/ui/money-input';
import { Label } from '@/components/ui/label';
import {
  createBudgetAction,
  updateBudgetAction,
  type BudgetFormState,
} from '@/server/actions/budgets';

export type BudgetFormValues = {
  id?: string;
  categoryId?: string;
  /** Centavos formatados em BRL (ex.: "100,00") para preencher o campo. */
  limit?: string;
  /** `YYYY-MM` para o `<input type="month">`. Vazio = orçamento padrão. */
  month?: string;
  warnThresholdPct?: number;
};

export type BudgetCategoryOption = { id: string; name: string };

const initialState: BudgetFormState = { status: 'idle' };

export function BudgetForm({
  defaultValues,
  categoryOptions,
  onSuccess,
}: {
  defaultValues?: BudgetFormValues;
  /** Categorias de despesa elegíveis para orçamento. */
  categoryOptions: BudgetCategoryOption[];
  onSuccess?: () => void;
}) {
  const isEdit = Boolean(defaultValues?.id);
  const action = isEdit ? updateBudgetAction : createBudgetAction;
  const [state, formAction, pending] = useActionState(action, initialState);

  useEffect(() => {
    if (state.status === 'ok') {
      toast.success(isEdit ? 'Orçamento atualizado.' : 'Orçamento criado.');
      onSuccess?.();
    }
  }, [state, isEdit, onSuccess]);

  return (
    <form action={formAction} className="space-y-3">
      {isEdit ? <input type="hidden" name="id" value={defaultValues!.id} /> : null}

      {isEdit ? null : (
        <div className="space-y-1">
          <Label htmlFor="categoryId">Categoria</Label>
          <select
            id="categoryId"
            name="categoryId"
            required
            defaultValue={defaultValues?.categoryId ?? ''}
            className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          >
            <option value="" disabled>
              Selecione…
            </option>
            {categoryOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="space-y-1">
        <Label htmlFor="limit">Limite mensal (R$)</Label>
        <MoneyInput
          id="limit"
          name="limit"
          required
          defaultValue={defaultValues?.limit}
          placeholder="Ex.: 500,00"
        />
      </div>

      {isEdit ? null : (
        <div className="space-y-1">
          <Label htmlFor="month">Mês específico (opcional)</Label>
          <Input id="month" name="month" type="month" defaultValue={defaultValues?.month} />
          <p className="text-xs text-muted-foreground">
            Deixe em branco para um orçamento padrão (vale todo mês, salvo override).
          </p>
        </div>
      )}

      <div className="space-y-1">
        <Label htmlFor="warnThresholdPct">Avisar a partir de (%)</Label>
        <Input
          id="warnThresholdPct"
          name="warnThresholdPct"
          type="number"
          min={1}
          max={100}
          defaultValue={defaultValues?.warnThresholdPct ?? 80}
        />
      </div>

      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? 'Salvando…' : isEdit ? 'Salvar alterações' : 'Criar orçamento'}
      </Button>
    </form>
  );
}
