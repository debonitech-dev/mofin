'use client';

import { useActionState, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MoneyInput } from '@/components/ui/money-input';
import { Label } from '@/components/ui/label';
import {
  createRecurringRuleAction,
  updateRecurringRuleAction,
  type RecurringFormState,
} from '@/server/actions/recurring';

export type RecurringAccountOption = { id: string; name: string };
export type RecurringCategoryOption = { id: string; name: string; kind: 'expense' | 'income' };

export type RecurringRuleFormValues = {
  id?: string;
  accountId?: string;
  categoryId?: string | null;
  type?: 'expense' | 'income';
  amount?: string;
  description?: string;
  frequency?: 'weekly' | 'monthly' | 'yearly';
  interval?: number;
  dayOfMonth?: number | null;
  startDate?: string;
  endDate?: string | null;
};

const initialState: RecurringFormState = { status: 'idle' };

function todayIso(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

/** Formulário de regra recorrente (§3.1 `/recorrentes`). */
export function RecurringRuleForm({
  accounts,
  categories,
  defaultValues,
  onSuccess,
}: {
  accounts: RecurringAccountOption[];
  categories: RecurringCategoryOption[];
  defaultValues?: RecurringRuleFormValues;
  onSuccess?: () => void;
}) {
  const isEdit = Boolean(defaultValues?.id);
  const action = isEdit ? updateRecurringRuleAction : createRecurringRuleAction;
  const [state, formAction, pending] = useActionState(action, initialState);
  const [type, setType] = useState<'expense' | 'income'>(defaultValues?.type ?? 'expense');
  const [frequency, setFrequency] = useState<'weekly' | 'monthly' | 'yearly'>(
    defaultValues?.frequency ?? 'monthly',
  );

  useEffect(() => {
    if (state.status === 'ok') {
      toast.success(isEdit ? 'Regra recorrente atualizada.' : 'Regra recorrente criada.');
      onSuccess?.();
    }
  }, [state, isEdit, onSuccess]);

  const visibleCategories = categories.filter((c) => c.kind === type);

  return (
    <form action={formAction} className="space-y-3">
      {isEdit ? <input type="hidden" name="id" value={defaultValues!.id} /> : null}

      <div className="grid grid-cols-2 gap-2">
        <label
          className={`flex cursor-pointer items-center justify-center rounded-xl border py-2 text-sm font-medium ${
            type === 'expense'
              ? 'border-destructive bg-destructive/10 text-destructive'
              : 'border-border'
          }`}
        >
          <input
            type="radio"
            name="type"
            value="expense"
            checked={type === 'expense'}
            onChange={() => setType('expense')}
            className="sr-only"
          />
          Despesa
        </label>
        <label
          className={`flex cursor-pointer items-center justify-center rounded-xl border py-2 text-sm font-medium ${
            type === 'income' ? 'border-income bg-income/10 text-income' : 'border-border'
          }`}
        >
          <input
            type="radio"
            name="type"
            value="income"
            checked={type === 'income'}
            onChange={() => setType('income')}
            className="sr-only"
          />
          Receita
        </label>
      </div>

      <div className="space-y-1">
        <Label htmlFor="amount">Valor</Label>
        <MoneyInput
          id="amount"
          name="amount"
          required
          placeholder="R$ 0,00"
          defaultValue={defaultValues?.amount}
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="description">Descrição</Label>
        <Input
          id="description"
          name="description"
          required
          maxLength={200}
          defaultValue={defaultValues?.description}
          placeholder="Ex.: Assinatura streaming"
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="accountId">Conta</Label>
        <select
          id="accountId"
          name="accountId"
          required
          defaultValue={defaultValues?.accountId ?? ''}
          className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="" disabled>
            Selecione a conta
          </option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="categoryId">Categoria</Label>
        <select
          id="categoryId"
          name="categoryId"
          defaultValue={defaultValues?.categoryId ?? ''}
          className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="">A revisar (sem categoria)</option>
          {visibleCategories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor="frequency">Frequência</Label>
          <select
            id="frequency"
            name="frequency"
            required
            value={frequency}
            onChange={(e) => setFrequency(e.target.value as typeof frequency)}
            className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          >
            <option value="weekly">Semanal</option>
            <option value="monthly">Mensal</option>
            <option value="yearly">Anual</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="interval">A cada</Label>
          <Input
            id="interval"
            name="interval"
            type="number"
            min={1}
            max={365}
            defaultValue={defaultValues?.interval ?? 1}
          />
        </div>
      </div>

      {frequency === 'monthly' ? (
        <div className="space-y-1">
          <Label htmlFor="dayOfMonth">Dia do mês (opcional)</Label>
          <Input
            id="dayOfMonth"
            name="dayOfMonth"
            type="number"
            min={1}
            max={31}
            placeholder="Ex.: 5"
            defaultValue={defaultValues?.dayOfMonth ?? undefined}
          />
        </div>
      ) : null}

      {isEdit ? null : (
        <div className="space-y-1">
          <Label htmlFor="startDate">Primeira ocorrência</Label>
          <Input
            id="startDate"
            name="startDate"
            type="date"
            required
            defaultValue={defaultValues?.startDate ?? todayIso()}
          />
        </div>
      )}

      <div className="space-y-1">
        <Label htmlFor="endDate">Data final (opcional)</Label>
        <Input id="endDate" name="endDate" type="date" defaultValue={defaultValues?.endDate ?? ''} />
      </div>

      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? 'Salvando…' : isEdit ? 'Salvar alterações' : 'Criar regra'}
      </Button>
    </form>
  );
}
