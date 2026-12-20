'use client';

import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  createTransactionAction,
  createTransferAction,
  updateTransactionAction,
  type TransactionFormState,
  type TransferFormState,
} from '@/server/actions/transactions';

export type AccountOption = { id: string; name: string };
export type CategoryOption = { id: string; name: string; kind: 'expense' | 'income' };

export type TransactionFormValues = {
  id?: string;
  type?: 'expense' | 'income';
  amount?: string;
  description?: string;
  occurredOn?: string;
  accountId?: string;
  categoryId?: string | null;
  notes?: string | null;
};

const initialEntryState: TransactionFormState = { status: 'idle' };
const initialTransferState: TransferFormState = { status: 'idle' };

function todayIso(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

/** Formulário de lançamento (§3.1 `/lancamentos/novo`, `/lancamentos/[id]`). */
export function TransactionForm({
  accounts,
  categories,
  defaultValues,
}: {
  accounts: AccountOption[];
  categories: CategoryOption[];
  defaultValues?: TransactionFormValues;
}) {
  const isEdit = Boolean(defaultValues?.id);
  const [tab, setTab] = useState<'entry' | 'transfer'>('entry');

  if (isEdit) {
    return <EntryForm accounts={accounts} categories={categories} defaultValues={defaultValues} />;
  }

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v as 'entry' | 'transfer')}>
      <TabsList className="w-full">
        <TabsTrigger value="entry" className="flex-1">
          Despesa/Receita
        </TabsTrigger>
        <TabsTrigger value="transfer" className="flex-1">
          Transferência
        </TabsTrigger>
      </TabsList>
      <TabsContent value="entry" className="pt-4">
        <EntryForm accounts={accounts} categories={categories} />
      </TabsContent>
      <TabsContent value="transfer" className="pt-4">
        <TransferForm accounts={accounts} />
      </TabsContent>
    </Tabs>
  );
}

function EntryForm({
  accounts,
  categories,
  defaultValues,
}: {
  accounts: AccountOption[];
  categories: CategoryOption[];
  defaultValues?: TransactionFormValues;
}) {
  const router = useRouter();
  const isEdit = Boolean(defaultValues?.id);
  const action = isEdit ? updateTransactionAction : createTransactionAction;
  const [state, formAction, pending] = useActionState(action, initialEntryState);
  const [type, setType] = useState<'expense' | 'income'>(defaultValues?.type ?? 'expense');

  useEffect(() => {
    if (state.status === 'ok') {
      toast.success(isEdit ? 'Lançamento atualizado.' : 'Lançamento criado.');
      router.push('/lancamentos');
      router.refresh();
    }
  }, [state, isEdit, router]);

  const visibleCategories = categories.filter((c) => c.kind === type);

  return (
    <form action={formAction} className="space-y-3">
      {isEdit ? <input type="hidden" name="id" value={defaultValues!.id} /> : null}

      <div className="grid grid-cols-2 gap-2">
        <label
          className={`flex cursor-pointer items-center justify-center rounded-lg border py-2 text-sm font-medium ${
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
          className={`flex cursor-pointer items-center justify-center rounded-lg border py-2 text-sm font-medium ${
            type === 'income' ? 'border-primary bg-primary/10 text-primary' : 'border-border'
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
        <Input
          id="amount"
          name="amount"
          inputMode="decimal"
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
          placeholder="Ex.: Mercado do mês"
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="occurredOn">Data</Label>
        <Input
          id="occurredOn"
          name="occurredOn"
          type="date"
          required
          defaultValue={defaultValues?.occurredOn ?? todayIso()}
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="accountId">Conta</Label>
        <select
          id="accountId"
          name="accountId"
          defaultValue={defaultValues?.accountId ?? ''}
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="">Conta padrão da carteira</option>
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
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="">A revisar (sem categoria)</option>
          {visibleCategories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="notes">Notas (opcional)</Label>
        <Textarea
          id="notes"
          name="notes"
          maxLength={500}
          defaultValue={defaultValues?.notes ?? ''}
        />
      </div>

      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? 'Salvando…' : isEdit ? 'Salvar alterações' : 'Lançar'}
      </Button>
    </form>
  );
}

function TransferForm({ accounts }: { accounts: AccountOption[] }) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(createTransferAction, initialTransferState);

  useEffect(() => {
    if (state.status === 'ok') {
      toast.success('Transferência registrada.');
      router.push('/lancamentos');
      router.refresh();
    }
  }, [state, router]);

  return (
    <form action={formAction} className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="fromAccountId">De</Label>
        <select
          id="fromAccountId"
          name="fromAccountId"
          required
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="">Selecione a conta de origem</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="toAccountId">Para</Label>
        <select
          id="toAccountId"
          name="toAccountId"
          required
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="">Selecione a conta de destino</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="transfer-amount">Valor</Label>
        <Input
          id="transfer-amount"
          name="amount"
          inputMode="decimal"
          required
          placeholder="R$ 0,00"
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="transfer-occurredOn">Data</Label>
        <Input
          id="transfer-occurredOn"
          name="occurredOn"
          type="date"
          required
          defaultValue={todayIso()}
        />
      </div>

      <div className="space-y-1">
        <Label htmlFor="transfer-description">Descrição (opcional)</Label>
        <Input
          id="transfer-description"
          name="description"
          maxLength={200}
          placeholder="Ex.: Pagamento da fatura"
        />
      </div>

      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? 'Salvando…' : 'Transferir'}
      </Button>
    </form>
  );
}
