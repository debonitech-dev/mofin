import { TransactionForm } from '@/components/forms/transaction-form';
import { listAccounts } from '@/server/dal/accounts';
import { listCategoriesFlat } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';

export const instant = false;

export default async function NovoLancamentoPage() {
  const ctx = await requireWalletContext();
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
      <h1 className="text-lg font-semibold">Novo lançamento</h1>
      <TransactionForm accounts={accounts} categories={categories} />
    </div>
  );
}
