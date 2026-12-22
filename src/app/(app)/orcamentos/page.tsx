import { Wallet } from 'lucide-react';

import { DeleteBudgetButton } from '@/components/forms/delete-budget-button';
import { EditBudgetDialog } from '@/components/forms/edit-budget-dialog';
import { NewBudgetDialog } from '@/components/forms/new-budget-dialog';
import { PagePlaceholder } from '@/components/page-placeholder';
import { Badge } from '@/components/ui/badge';
import { MoneyValue } from '@/components/money-value';
import { formatBRL } from '@/lib/money';
import {
  budgetHealthLabel,
  currentBudgetMonth,
  getBudgetStatus,
  listBudgets,
  type BudgetHealth,
  type BudgetStatus,
} from '@/server/dal/budgets';
import { listCategoriesFlat } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';

export const instant = false;

export default async function OrcamentosPage() {
  const ctx = await requireWalletContext();
  const month = currentBudgetMonth();

  const [budgetRows, categories, statuses] = await Promise.all([
    listBudgets(ctx),
    listCategoriesFlat(ctx, { kind: 'expense' }),
    getBudgetStatus(ctx, { month }),
  ]);

  const categoryOptions = categories.map((c) => ({ id: c.id, name: c.name }));

  if (budgetRows.length === 0) {
    return (
      <PagePlaceholder
        icon={Wallet}
        title="Orçamentos"
        description="Nenhum orçamento cadastrado ainda. Defina um limite por categoria para acompanhar o gasto do mês."
      >
        <NewBudgetDialog categoryOptions={categoryOptions} />
      </PagePlaceholder>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Orçamentos</h1>
        <NewBudgetDialog categoryOptions={categoryOptions} />
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-muted-foreground">Status deste mês</h2>
        {statuses.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum orçamento vale para este mês.</p>
        ) : (
          <ul className="space-y-2">
            {statuses.map((status) => (
              <BudgetStatusCard key={status.budgetId} status={status} />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-muted-foreground">Orçamentos cadastrados</h2>
        <ul className="space-y-2">
          {budgetRows.map((row) => (
            <li
              key={row.id}
              className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card p-3 text-sm"
            >
              <div className="min-w-0">
                <p className="truncate font-medium">{row.categoryName}</p>
                <p className="text-xs text-muted-foreground">
                  {row.month ? `Override de ${row.month.slice(0, 7)}` : 'Padrão (todo mês)'} ·{' '}
                  <MoneyValue>{formatBRL(row.limitCents)}</MoneyValue> · aviso a partir de{' '}
                  {row.warnThresholdPct}%
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <EditBudgetDialog
                  budget={{
                    id: row.id,
                    limit: formatBRL(row.limitCents).replace('R$ ', ''),
                    warnThresholdPct: row.warnThresholdPct,
                  }}
                  categoryOptions={categoryOptions}
                />
                <DeleteBudgetButton id={row.id} label={`o orçamento de "${row.categoryName}"`} />
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

const HEALTH_BADGE_VARIANT: Record<BudgetHealth, 'outline' | 'secondary' | 'destructive'> = {
  ok: 'outline',
  warning: 'secondary',
  exceeded: 'destructive',
};

const HEALTH_BAR_COLOR: Record<BudgetHealth, string> = {
  ok: 'bg-primary',
  warning: 'bg-amber-500',
  exceeded: 'bg-destructive',
};

function BudgetStatusCard({ status }: { status: BudgetStatus }) {
  const widthPct = Math.min(status.ratioPct, 100);

  return (
    <li className="space-y-2 rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">{status.categoryName}</span>
        <Badge variant={HEALTH_BADGE_VARIANT[status.health]}>{budgetHealthLabel(status.health)}</Badge>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={`h-full rounded-full ${HEALTH_BAR_COLOR[status.health]}`}
          style={{ width: `${widthPct}%` }}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        <MoneyValue>{formatBRL(status.spentCents)}</MoneyValue> de{' '}
        <MoneyValue>{formatBRL(status.limitCents)}</MoneyValue> ({status.ratioPct}%)
      </p>
    </li>
  );
}
