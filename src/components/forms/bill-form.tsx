'use client';

import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MoneyInput } from '@/components/ui/money-input';
import { Label } from '@/components/ui/label';
import { createBillAction, type BillFormState } from '@/server/actions/bills';

export type BillAccountOption = { id: string; name: string };
export type BillCategoryOption = { id: string; name: string };

function todayIso(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

const initialState: BillFormState = { status: 'idle' };

/** Formulário de nova "Conta a pagar" (§3.1 `/contas-a-pagar`). */
export function BillForm({
  accounts,
  categories,
  onSuccess,
}: {
  accounts: BillAccountOption[];
  categories: BillCategoryOption[];
  onSuccess?: () => void;
}) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(createBillAction, initialState);
  const [accountId, setAccountId] = useState('');
  const [autoPay, setAutoPay] = useState(false);

  useEffect(() => {
    if (state.status === 'ok') {
      toast.success('Conta a pagar criada.');
      onSuccess?.();
      router.refresh();
    }
  }, [state, onSuccess, router]);

  return (
    <form action={formAction} className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="description">Descrição</Label>
        <Input id="description" name="description" required maxLength={200} placeholder="Ex.: Fatura do cartão" />
      </div>

      <div className="space-y-1">
        <Label htmlFor="amount">Valor</Label>
        <MoneyInput id="amount" name="amount" required placeholder="R$ 0,00" />
      </div>

      <div className="space-y-1">
        <Label htmlFor="dueDate">Vencimento</Label>
        <Input id="dueDate" name="dueDate" type="date" required defaultValue={todayIso()} />
      </div>

      <div className="space-y-1">
        <Label htmlFor="categoryId">Categoria</Label>
        <select
          id="categoryId"
          name="categoryId"
          defaultValue=""
          className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="">A revisar (sem categoria)</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="accountId">Conta {autoPay ? '' : '(opcional)'}</Label>
        <select
          id="accountId"
          name="accountId"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          required={autoPay}
          className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="">A definir ao pagar</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          name="autoPay"
          checked={autoPay}
          onChange={(e) => setAutoPay(e.target.checked)}
          disabled={!accountId}
          className="size-4"
        />
        Pix automático (baixa automática no vencimento)
      </label>
      {!accountId ? (
        <p className="text-xs text-muted-foreground">Escolha uma conta para habilitar a baixa automática.</p>
      ) : null}

      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? 'Salvando…' : 'Criar conta a pagar'}
      </Button>
    </form>
  );
}
