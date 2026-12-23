import { Wallet } from 'lucide-react';

import { DeleteBudgetButton } from '@/components/forms/delete-budget-button';
import { EditBudgetDialog } from '@/components/forms/edit-budget-dialog';
import { NewBudgetDialog } from '@/components/forms/new-budget-dialog';
import { ZeroBasedTab } from '@/components/budgets/zero-based-tab';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatBRL } from '@/lib/money';
import { todayIso } from '@/server/api/schemas';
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
import { getZeroBasedState } from '@/server/dal/zeroBased';
import { getWalletBudgetMode } from '@/server/dal/zeroBasedCore';

export const instant = false;

export default async function OrcamentosPage() {
  const ctx = await requireWalletContext();
  const month = currentBudgetMonth();
  const today = todayIso();

  const [budgetRows, categories, statuses, budgetMode] = await Promise.all([
    listBudgets(ctx),
    listCategoriesFlat(ctx, { kind: 'expense' }),
    getBudgetStatus(ctx, { month }),
    getWalletBudgetMode(ctx),
  ]);
  // `getZeroBasedState` lança `zero_based_disabled` no modo clássico: só chama no modo ativo.
  const zeroBasedState = budgetMode.mode === 'zero_based' ? await getZeroBasedState(ctx, { today }) : null;

  const categoryOptions = categories.map((c) => ({ id: c.id, name: c.name }));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Orçamentos</h1>
        {/* Sem orçamento clássico o botão fica só no estado vazio da aba "Clássico". */}
        {budgetRows.length > 0 ? <NewBudgetDialog categoryOptions={categoryOptions} /> : null}
      </div>

      <Tabs defaultValue={budgetMode.mode === 'zero_based' ? 'base-zero' : 'classico'}>
        <TabsList>
          <TabsTrigger value="classico">Clássico</TabsTrigger>
          <TabsTrigger value="base-zero">Base zero</TabsTrigger>
        </TabsList>

        <TabsContent value="classico" className="space-y-6 pt-3">
          {budgetRows.length === 0 ? (
            <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-border px-6 py-12 text-center">
              <span className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
                <Wallet className="size-5" aria-hidden="true" />
              </span>
              <p className="mx-auto max-w-sm text-sm text-muted-foreground">
                Nenhum orçamento cadastrado ainda. Defina um limite por categoria para acompanhar o gasto do mês.
              </p>
              <NewBudgetDialog categoryOptions={categoryOptions} />
            </div>
          ) : (
            <>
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
                          {formatBRL(row.limitCents)} · aviso a partir de {row.warnThresholdPct}%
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
            </>
          )}
        </TabsContent>

        <TabsContent value="base-zero" className="pt-3">
          <ZeroBasedTab state={zeroBasedState} isOwner={ctx.role === 'owner'} currentMonth={today.slice(0, 7)} />
        </TabsContent>
      </Tabs>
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
        {formatBRL(status.spentCents)} de {formatBRL(status.limitCents)} ({status.ratioPct}%)
      </p>
    </li>
  );
}
