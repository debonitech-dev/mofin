'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { MoneyValue } from '@/components/money-value';
import { formatBRL } from '@/lib/money';

export interface IncomeExpenseDatum {
  /** `YYYY-MM`. */
  month: string;
  incomeCents: number;
  expenseCents: number;
  /** Contas a pagar pendentes + parcelas projetadas de dívidas, no mês. */
  pendingExpenseCents: number;
}

function formatMonthTick(month: string): string {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, mm - 1, 1));
  return new Intl.DateTimeFormat('pt-BR', { month: 'short', timeZone: 'UTC' })
    .format(date)
    .replace('.', '');
}

function toChartData(data: IncomeExpenseDatum[]) {
  return data.map((d) => ({
    ...d,
    monthLabel: formatMonthTick(d.month),
    incomeValue: d.incomeCents / 100,
    expenseValue: d.expenseCents / 100,
    pendingExpenseValue: d.pendingExpenseCents / 100,
  }));
}

function Chart({ data, minWidthClassName }: { data: IncomeExpenseDatum[]; minWidthClassName: string }) {
  return (
    <div className="h-64 w-full overflow-x-auto">
      <div className={`h-full ${minWidthClassName}`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={toChartData(data)} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="monthLabel" tick={{ fontSize: 11 }} axisLine={false} tickLine={false} />
            <YAxis
              tick={{ fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              width={48}
              tickFormatter={(value: number) => `R$${Math.round(value / 1000)}k`}
            />
            <Tooltip
              cursor={{ fill: 'var(--foreground)', fillOpacity: 0.06 }}
              contentStyle={{
                background: 'var(--popover)',
                border: '1px solid var(--border)',
                borderRadius: 12,
                color: 'var(--popover-foreground)',
                boxShadow: '0 8px 24px -8px rgb(0 0 0 / 0.5)',
              }}
              itemStyle={{ color: 'var(--popover-foreground)' }}
              labelStyle={{ color: 'var(--muted-foreground)' }}
              formatter={(value, name) => [
                <MoneyValue key="value">{formatBRL(Math.round(Number(value) * 100))}</MoneyValue>,
                name,
              ]}
              labelFormatter={(label) => String(label)}
            />
            <Bar dataKey="incomeValue" name="Receitas" fill="var(--income)" radius={[4, 4, 0, 0]} />
            <Bar
              dataKey="expenseValue"
              name="Despesas"
              stackId="expenses"
              fill="var(--destructive)"
              radius={[4, 4, 0, 0]}
            />
            <Bar
              dataKey="pendingExpenseValue"
              name="Despesas previstas"
              stackId="expenses"
              fill="var(--destructive)"
              fillOpacity={0.35}
              stroke="var(--destructive)"
              strokeOpacity={0.6}
              strokeDasharray="3 2"
              radius={[4, 4, 0, 0]}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/**
 * Barras receitas x despesas (client-side, dados já calculados no servidor).
 * No mobile mostra só os últimos 6 meses (12 meses não cabem com rótulos
 * legíveis numa tela estreita); no desktop mantém os 12 meses completos.
 * As duas versões usam o mesmo `data` (os últimos 12 meses) — a escolha é só
 * de CSS (`sm:hidden`/`hidden sm:block`), sem depender de media query em JS,
 * que divergiria entre o HTML do servidor e a hidratação no cliente.
 */
export function IncomeExpenseBarChart({ data }: { data: IncomeExpenseDatum[] }) {
  const mobileData = data.slice(-6);

  return (
    <div data-testid="dashboard-income-expense-bars">
      <div className="sm:hidden">
        <Chart data={mobileData} minWidthClassName="min-w-[280px]" />
      </div>
      <div className="hidden sm:block">
        <Chart data={data} minWidthClassName="min-w-[480px]" />
      </div>
    </div>
  );
}
