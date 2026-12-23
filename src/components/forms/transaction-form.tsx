'use client';

import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useState, useTransition } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { MoneyInput } from '@/components/ui/money-input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { formatBRL } from '@/lib/money';
import { createRecurringRuleAction, type RecurringFormState } from '@/server/actions/recurring';
import {
  createTransactionAction,
  createTransferAction,
  mergeTransactionAction,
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
  occurredAtTime?: string | null;
  accountId?: string;
  categoryId?: string | null;
  notes?: string | null;
};

const initialEntryState: TransactionFormState = { status: 'idle' };
const initialTransferState: TransferFormState = { status: 'idle' };
const initialRecurringState: RecurringFormState = { status: 'idle' };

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
  const [merging, startMerge] = useTransition();
  const [resolvedId, setResolvedId] = useState<string | null>(null);

  // "Repetir" embute a criação de uma regra recorrente direto no lançamento
  // (em vez de precisar ir a /recorrentes). Só faz sentido ao criar.
  const [repeat, setRepeat] = useState(false);
  const [frequency, setFrequency] = useState<'weekly' | 'monthly' | 'yearly'>('monthly');
  const [recurState, recurFormAction, recurPending] = useActionState(
    createRecurringRuleAction,
    initialRecurringState,
  );

  const duplicate =
    state.status === 'ok' && state.id !== resolvedId ? state.possibleDuplicate : undefined;

  useEffect(() => {
    // Com possível duplicado (§5.4) o lançamento já foi criado, mas a
    // navegação espera a escolha no diálogo "Mesclar" / "Manter os dois".
    if (state.status === 'ok' && !state.possibleDuplicate) {
      toast.success(isEdit ? 'Lançamento atualizado.' : 'Lançamento criado.');
      router.push('/lancamentos');
      router.refresh();
    }
  }, [state, isEdit, router]);

  useEffect(() => {
    if (recurState.status === 'ok') {
      toast.success('Lançamento recorrente criado.');
      router.push('/lancamentos');
      router.refresh();
    }
  }, [recurState, router]);

  function finish(message: string) {
    if (state.status === 'ok') setResolvedId(state.id);
    toast.success(message);
    router.push('/lancamentos');
    router.refresh();
  }

  function keepBoth() {
    finish('Lançamento criado. Os dois foram mantidos.');
  }

  function merge() {
    if (state.status !== 'ok' || !state.possibleDuplicate) return;
    const newId = state.id;
    const existingId = state.possibleDuplicate.transactionId;
    startMerge(async () => {
      const result = await mergeTransactionAction(newId, existingId);
      if (result.ok) finish('Lançamentos mesclados.');
      else toast.error(result.message ?? 'Não foi possível mesclar os lançamentos.');
    });
  }

  const visibleCategories = categories.filter((c) => c.kind === type);

  return (
    <form action={repeat ? recurFormAction : formAction} className="space-y-3">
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

      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor="occurredOn">{repeat ? 'Primeira ocorrência' : 'Data'}</Label>
          <Input
            id="occurredOn"
            name={repeat ? 'startDate' : 'occurredOn'}
            type="date"
            required
            defaultValue={defaultValues?.occurredOn ?? todayIso()}
          />
        </div>
        {repeat ? null : (
          <div className="space-y-1">
            <Label htmlFor="occurredAtTime">Hora (opcional)</Label>
            <Input
              id="occurredAtTime"
              name="occurredAtTime"
              type="time"
              defaultValue={defaultValues?.occurredAtTime ?? ''}
            />
          </div>
        )}
      </div>

      <div className="space-y-1">
        <Label htmlFor="accountId">Conta</Label>
        <select
          id="accountId"
          name="accountId"
          defaultValue={defaultValues?.accountId ?? ''}
          className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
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
        <Label htmlFor="categoryId">{type === 'income' ? 'Origem da receita' : 'Categoria'}</Label>
        <select
          id="categoryId"
          name="categoryId"
          required={type === 'income'}
          defaultValue={defaultValues?.categoryId ?? ''}
          className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
        >
          {type === 'income' ? (
            <option value="" disabled>
              Selecione a origem
            </option>
          ) : (
            <option value="">A revisar (sem categoria)</option>
          )}
          {visibleCategories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      {isEdit ? null : (
        <div className="space-y-2 rounded-xl border border-border p-2.5">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={repeat}
              onChange={(e) => setRepeat(e.target.checked)}
              className="size-4 rounded border-input accent-primary"
            />
            Repetir este lançamento (recorrente)
          </label>

          {repeat ? (
            <div className="space-y-3 pt-1">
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
                  <Input id="interval" name="interval" type="number" min={1} max={365} defaultValue={1} />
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
                  />
                </div>
              ) : null}

              <div className="space-y-1">
                <Label htmlFor="endDate">Data final (opcional)</Label>
                <Input id="endDate" name="endDate" type="date" />
              </div>
            </div>
          ) : null}
        </div>
      )}

      <div className="space-y-1">
        <Label htmlFor="notes">Notas (opcional)</Label>
        <Textarea
          id="notes"
          name="notes"
          maxLength={500}
          defaultValue={defaultValues?.notes ?? ''}
        />
      </div>

      {!repeat && state.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}
      {repeat && recurState.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {recurState.message}
        </p>
      ) : null}

      <Button
        type="submit"
        disabled={(repeat ? recurPending : pending) || Boolean(duplicate)}
        className="w-full"
      >
        {repeat
          ? recurPending
            ? 'Salvando…'
            : 'Criar lançamento recorrente'
          : pending
            ? 'Salvando…'
            : isEdit
              ? 'Salvar alterações'
              : 'Lançar'}
      </Button>

      <Dialog
        open={Boolean(duplicate)}
        onOpenChange={(open) => {
          // Fechar sem escolher (Esc/fundo/X) equivale a "Manter os dois".
          if (!open && !merging) keepBoth();
        }}
      >
        <DialogPopup aria-label="Possível lançamento duplicado">
          <DialogHeader>
            <DialogTitle>Possível lançamento duplicado</DialogTitle>
            <DialogCloseIcon disabled={merging} />
          </DialogHeader>
          {duplicate ? (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Já existe um lançamento parecido, ainda não conciliado:{' '}
                <strong className="text-foreground">{formatBRL(duplicate.amountCents)}</strong> em{' '}
                <strong className="text-foreground">{formatIsoDate(duplicate.occurredOn)}</strong> (
                {SOURCE_LABELS[duplicate.source] ?? duplicate.source}). O seu foi salvo. Se for o
                mesmo gasto, mescle para não contar duas vezes.
              </p>
              <div className="grid gap-2">
                <Button type="button" onClick={merge} disabled={merging}>
                  {merging ? 'Mesclando…' : 'Mesclar com o lançamento existente'}
                </Button>
                <Button type="button" variant="outline" onClick={keepBoth} disabled={merging}>
                  Manter os dois
                </Button>
              </div>
            </div>
          ) : null}
        </DialogPopup>
      </Dialog>
    </form>
  );
}

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Manual',
  whatsapp: 'WhatsApp',
  import_csv: 'Importação (CSV)',
  import_ofx: 'Importação (OFX)',
  recurring: 'Recorrente',
};

/** `YYYY-MM-DD` → `DD/MM/YYYY` (sem passar por `Date`, evita deslocamento de fuso). */
function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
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
          className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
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
          className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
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
        <MoneyInput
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
