'use client';

import { useActionState, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MoneyInput } from '@/components/ui/money-input';
import { Label } from '@/components/ui/label';
import { formatBRL } from '@/lib/money';
import {
  createAccountAction,
  updateAccountAction,
  type AccountFormState,
} from '@/server/actions/accounts';

const ACCOUNT_TYPES = [
  { value: 'checking', label: 'Conta corrente' },
  { value: 'savings', label: 'Poupança' },
  { value: 'cash', label: 'Dinheiro' },
  { value: 'credit_card', label: 'Cartão de crédito' },
  { value: 'investment', label: 'Investimento' },
  { value: 'voucher', label: 'Vale-alimentação/refeição' },
  { value: 'voucher_fuel', label: 'Vale-combustível' },
  { value: 'other', label: 'Outra' },
] as const;

export type AccountFormValues = {
  id?: string;
  name?: string;
  type?: (typeof ACCOUNT_TYPES)[number]['value'];
  isDefault?: boolean;
  color?: string | null;
  creditLimitCents?: number | null;
  closingDay?: number | null;
  dueDay?: number | null;
};

const initialState: AccountFormState = { status: 'idle' };

export function AccountForm({
  defaultValues,
  onSuccess,
}: {
  defaultValues?: AccountFormValues;
  onSuccess?: () => void;
}) {
  const isEdit = Boolean(defaultValues?.id);
  const action = isEdit ? updateAccountAction : createAccountAction;
  const [state, formAction, pending] = useActionState(action, initialState);
  const [type, setType] = useState<(typeof ACCOUNT_TYPES)[number]['value']>(
    defaultValues?.type ?? 'checking',
  );
  const isCreditCard = type === 'credit_card';

  useEffect(() => {
    if (state.status === 'ok') {
      toast.success(isEdit ? 'Conta atualizada.' : 'Conta criada.');
      onSuccess?.();
    }
  }, [state, isEdit, onSuccess]);

  return (
    <form action={formAction} className="space-y-3">
      {isEdit ? <input type="hidden" name="id" value={defaultValues!.id} /> : null}

      <div className="space-y-1">
        <Label htmlFor="name">Nome</Label>
        <Input
          id="name"
          name="name"
          required
          maxLength={80}
          defaultValue={defaultValues?.name}
          placeholder="Ex.: Nubank"
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="type">Tipo</Label>
        <select
          id="type"
          name="type"
          required
          value={type}
          onChange={(e) => setType(e.target.value as (typeof ACCOUNT_TYPES)[number]['value'])}
          className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          {ACCOUNT_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </div>

      {isCreditCard ? (
        <>
          <div className="space-y-1">
            <Label htmlFor="creditLimit">Limite do cartão (opcional)</Label>
            <MoneyInput
              id="creditLimit"
              name="creditLimit"
              placeholder="R$ 0,00"
              defaultValue={
                defaultValues?.creditLimitCents != null
                  ? formatBRL(defaultValues.creditLimitCents).replace('R$', '').trim()
                  : undefined
              }
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="closingDay">Dia de fechamento</Label>
              <Input
                id="closingDay"
                name="closingDay"
                type="number"
                min={1}
                max={31}
                placeholder="Ex.: 20"
                defaultValue={defaultValues?.closingDay ?? undefined}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="dueDay">Dia de vencimento</Label>
              <Input
                id="dueDay"
                name="dueDay"
                type="number"
                min={1}
                max={31}
                placeholder="Ex.: 28"
                defaultValue={defaultValues?.dueDay ?? undefined}
              />
            </div>
          </div>
        </>
      ) : null}

      {isEdit ? null : (
        <div className="space-y-1">
          <Label htmlFor="initialBalance">Saldo inicial</Label>
          <MoneyInput
            id="initialBalance"
            name="initialBalance"
            placeholder="R$ 0,00"
          />
        </div>
      )}

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="isDefault"
          defaultChecked={defaultValues?.isDefault}
          className="size-4"
        />
        Conta padrão (usada quando o WhatsApp não informa a conta)
      </label>

      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? 'Salvando…' : isEdit ? 'Salvar alterações' : 'Criar conta'}
      </Button>
    </form>
  );
}
