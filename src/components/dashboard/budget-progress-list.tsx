import { MoneyValue } from '@/components/money-value';
import { formatBRL } from '@/lib/money';
import type { BudgetProgress } from '@/server/dal/reports';

const STATUS_LABEL: Record<BudgetProgress['status'], string> = {
  ok: 'Em dia',
  warning: 'Atenção',
  exceeded: 'Estourado',
};

const STATUS_BAR_CLASS: Record<BudgetProgress['status'], string> = {
  ok: 'bg-primary',
  warning: 'bg-amber-500',
  exceeded: 'bg-destructive',
};

const STATUS_TEXT_CLASS: Record<BudgetProgress['status'], string> = {
  ok: 'text-muted-foreground',
  warning: 'text-amber-600 dark:text-amber-400',
  exceeded: 'text-destructive',
};

/** Lista de progresso de orçamentos por categoria (sem gráfico — Server Component). */
export function BudgetProgressList({ budgets }: { budgets: BudgetProgress[] }) {
  if (budgets.length === 0) {
    return (
      <p data-testid="dashboard-budget-progress" className="text-sm text-muted-foreground">
        Nenhum orçamento configurado.
      </p>
    );
  }

  return (
    <ul data-testid="dashboard-budget-progress" className="space-y-3">
      {budgets.map((b) => {
        const pctLabel = Math.round(b.pct * 100);
        return (
          <li key={b.categoryId} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate font-medium">{b.categoryName}</span>
              <span className={`shrink-0 text-xs ${STATUS_TEXT_CLASS[b.status]}`}>
                {STATUS_LABEL[b.status]}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={`h-full rounded-full ${STATUS_BAR_CLASS[b.status]}`}
                style={{ width: `${Math.min(100, pctLabel)}%` }}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              <MoneyValue>{formatBRL(b.spentCents)}</MoneyValue> de{' '}
              <MoneyValue>{formatBRL(b.limitCents)}</MoneyValue> ({pctLabel}%)
            </p>
          </li>
        );
      })}
    </ul>
  );
}
