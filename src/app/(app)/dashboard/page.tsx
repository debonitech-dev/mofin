import Link from 'next/link';

import { BudgetAlertBanner } from '@/components/budget-alert-banner';
import { BudgetProgressList } from '@/components/dashboard/budget-progress-list';
import { CategoryDonutChart } from '@/components/dashboard/category-donut-chart';
import { IncomeExpenseBarChart } from '@/components/dashboard/income-expense-bar-chart';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatBRL } from '@/lib/money';
import { getBillTotals } from '@/server/dal/bills';
import { requireWalletContext } from '@/server/dal/context';
import {
  getBudgetProgress,
  getCategoryBreakdown,
  getMonthlyIncomeExpense,
  getWalletBalanceSummary,
} from '@/server/dal/reports';
import { listTransactions } from '@/server/dal/transactions';
import { monthEndIso, todayIso } from '@/server/api/schemas';

const RECENT_LIMIT = 8;

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Manual',
  whatsapp: 'WhatsApp',
  import_csv: 'Importação (CSV)',
  import_ofx: 'Importação (OFX)',
  recurring: 'Recorrente',
};

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function shiftMonth(month: string, delta: number): string {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, mm - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(month: string): string {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, mm - 1, 1));
  return new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

export const instant = false;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const monthParam = typeof sp.mes === 'string' ? sp.mes : undefined;
  const month = monthParam && /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : currentMonth();

  const ctx = await requireWalletContext();

  const [balance, categoryBreakdown, monthlyIncomeExpense, budgetProgress, recent, billTotals] =
    await Promise.all([
      getWalletBalanceSummary(ctx),
      getCategoryBreakdown(ctx, month),
      getMonthlyIncomeExpense(ctx, { reference: month }),
      getBudgetProgress(ctx, month),
      listTransactions(ctx, { limit: RECENT_LIMIT }),
      getBillTotals(ctx, { from: `${month}-01`, to: monthEndIso(`${month}-01`), today: todayIso() }),
    ]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">Dashboard</h1>
      </div>

      <BudgetAlertBanner />

      <div
        data-testid="dashboard-month-selector"
        className="flex items-center justify-between gap-2 text-sm"
      >
        <Link
          href={`/dashboard?mes=${shiftMonth(month, -1)}`}
          className="rounded-lg border border-border px-2 py-1 hover:bg-muted"
        >
          ← Mês anterior
        </Link>
        <span className="font-medium capitalize">{formatMonthLabel(month)}</span>
        <Link
          href={`/dashboard?mes=${shiftMonth(month, 1)}`}
          className="rounded-lg border border-border px-2 py-1 hover:bg-muted"
        >
          Próximo mês →
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Card data-testid="dashboard-total-balance-card" size="sm" className="col-span-2 sm:col-span-1">
          <CardHeader>
            <CardTitle>Saldo total</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-mono text-xl font-semibold">{formatBRL(balance.totalCents)}</p>
          </CardContent>
        </Card>
        {balance.accounts.map((account) => (
          <Card key={account.id} data-testid="dashboard-account-balance-card" size="sm">
            <CardHeader>
              <CardTitle className="truncate">{account.name}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="truncate font-mono text-base font-semibold">
                {formatBRL(account.balanceCents)}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Link href={`/contas-a-pagar?mes=${month}`} className="block">
        <Card
          data-testid="dashboard-bills-card"
          className="transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:ring-1 hover:ring-foreground/20"
        >
          <CardHeader>
            <CardTitle>Contas a pagar no mês</CardTitle>
          </CardHeader>
          <CardContent className="flex items-center justify-between gap-2">
            <p className="font-mono text-xl font-semibold">{formatBRL(billTotals.pendingCents)}</p>
            <p className="text-sm text-muted-foreground">
              {billTotals.pendingCount} pendente{billTotals.pendingCount === 1 ? '' : 's'}
              {billTotals.overdueCount > 0
                ? ` · ${billTotals.overdueCount} vencida${billTotals.overdueCount === 1 ? '' : 's'}`
                : ''}
            </p>
          </CardContent>
        </Card>
      </Link>

      <Card>
        <CardHeader>
          <CardTitle>Despesas por categoria</CardTitle>
        </CardHeader>
        <CardContent>
          <CategoryDonutChart data={categoryBreakdown} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Receitas x despesas (12 meses)</CardTitle>
        </CardHeader>
        <CardContent>
          <IncomeExpenseBarChart data={monthlyIncomeExpense} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Orçamentos</CardTitle>
        </CardHeader>
        <CardContent>
          <BudgetProgressList budgets={budgetProgress} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Últimos lançamentos</CardTitle>
        </CardHeader>
        <CardContent>
          {recent.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum lançamento ainda.</p>
          ) : (
            <ul data-testid="dashboard-recent-transactions" className="space-y-2">
              {recent.rows.map((t) => (
                <li key={t.id}>
                  <Link
                    href={`/lancamentos/${t.id}`}
                    className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 text-sm shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:ring-1 hover:ring-foreground/20"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="truncate font-medium">{t.description}</p>
                      <p className="text-xs text-muted-foreground">
                        {t.occurredOn.split('-').reverse().join('/')} · {t.accountName} ·{' '}
                        {t.categoryName ?? 'A revisar'} · {t.authorName} ·{' '}
                        {SOURCE_LABELS[t.source] ?? t.source}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 font-mono font-semibold ${
                        t.type === 'expense'
                          ? 'text-destructive'
                          : t.type === 'income'
                            ? 'text-primary'
                            : 'text-foreground'
                      }`}
                    >
                      {t.type === 'expense' ? '-' : t.type === 'income' ? '+' : '↔'}{' '}
                      {formatBRL(t.amountCents)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
