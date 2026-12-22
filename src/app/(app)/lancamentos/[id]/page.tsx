import { ArrowLeftRight } from 'lucide-react';
import { notFound } from 'next/navigation';

import { DeleteTransactionButton } from '@/components/forms/delete-transaction-button';
import { TransactionForm } from '@/components/forms/transaction-form';
import { Card, CardContent } from '@/components/ui/card';
import { MoneyValue } from '@/components/money-value';
import { formatBRL } from '@/lib/money';
import { listAccounts } from '@/server/dal/accounts';
import { listCategoriesFlat } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';
import { getTransaction, getTransfer } from '@/server/dal/transactions';

export const instant = false;

export default async function LancamentoPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireWalletContext();
  const transaction = await getTransaction(ctx, id);
  if (!transaction) notFound();

  if (transaction.type === 'transfer') {
    const transfer = transaction.transferGroupId
      ? await getTransfer(ctx, transaction.transferGroupId)
      : null;
    if (!transfer) notFound();
    return <TransferDetail transferGroupId={transaction.transferGroupId!} transfer={transfer} />;
  }

  const [accounts, expenseCategories, incomeCategories] = await Promise.all([
    listAccounts(ctx),
    listCategoriesFlat(ctx, { kind: 'expense' }),
    listCategoriesFlat(ctx, { kind: 'income' }),
  ]);
  const categories = [
    ...expenseCategories.map((c) => ({ id: c.id, name: c.name, kind: 'expense' as const })),
    ...incomeCategories.map((c) => ({ id: c.id, name: c.name, kind: 'income' as const })),
  ];

  return (
    <div className="mx-auto max-w-md space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Editar lançamento</h1>
        <DeleteTransactionButton id={transaction.id} redirectTo="/lancamentos" />
      </div>
      <p className="text-xs text-muted-foreground">
        Autor: {transaction.authorName} · Origem:{' '}
        {SOURCE_LABELS[transaction.source] ?? transaction.source}
      </p>
      <TransactionForm
        accounts={accounts}
        categories={categories}
        defaultValues={{
          id: transaction.id,
          type: transaction.type,
          amount: (transaction.amountCents / 100).toFixed(2).replace('.', ','),
          description: transaction.description,
          occurredOn: transaction.occurredOn,
          occurredAtTime: transaction.occurredAtTime,
          accountId: transaction.accountId,
          categoryId: transaction.categoryId,
          notes: transaction.notes,
        }}
      />
    </div>
  );
}

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Manual',
  whatsapp: 'WhatsApp',
  import_csv: 'Importação (CSV)',
  import_ofx: 'Importação (OFX)',
  recurring: 'Recorrente',
};

const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'long',
  timeZone: 'America/Sao_Paulo',
});

function TransferDetail({
  transferGroupId,
  transfer,
}: {
  transferGroupId: string;
  transfer: Awaited<ReturnType<typeof getTransfer>>;
}) {
  if (!transfer) return null;
  return (
    <div className="mx-auto max-w-md space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="flex items-center gap-2 text-lg font-semibold">
          <ArrowLeftRight className="size-4" aria-hidden="true" />
          Transferência
        </h1>
        <DeleteTransactionButton id={transferGroupId} isTransfer redirectTo="/lancamentos" />
      </div>

      <Card>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">De</span>
            <span className="font-medium">{transfer.from.accountName}</span>
          </div>
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">Para</span>
            <span className="font-medium">{transfer.to.accountName}</span>
          </div>
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">Valor</span>
            <MoneyValue className="font-mono font-semibold">{formatBRL(transfer.amountCents)}</MoneyValue>
          </div>
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">Data</span>
            <span>{dateFormatter.format(new Date(`${transfer.occurredOn}T00:00:00`))}</span>
          </div>
          {transfer.description ? (
            <p className="text-sm text-muted-foreground">{transfer.description}</p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
