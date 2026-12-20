'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatBRL } from '@/lib/money';

export interface IncomeExpenseDatum {
  /** `YYYY-MM`. */
  month: string;
  incomeCents: number;
  expenseCents: number;
}

function formatMonthTick(month: string): string {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, mm - 1, 1));
  return new Intl.DateTimeFormat('pt-BR', { month: 'short', timeZone: 'UTC' })
    .format(date)
    .replace('.', '');
}

/** Barras receitas x despesas dos últimos 12 meses (client-side, dados já calculados no servidor). */
export function IncomeExpenseBarChart({ data }: { data: IncomeExpenseDatum[] }) {
  const chartData = data.map((d) => ({
    ...d,
    monthLabel: formatMonthTick(d.month),
    incomeValue: d.incomeCents / 100,
    expenseValue: d.expenseCents / 100,
  }));

  return (
    <div data-testid="dashboard-income-expense-bars" className="h-64 w-full overflow-x-auto">
      <div className="h-full min-w-[480px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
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
              formatter={(value) => formatBRL(Math.round(Number(value) * 100))}
              labelFormatter={(label) => String(label)}
            />
            <Bar dataKey="incomeValue" name="Receitas" fill="#10b981" radius={[4, 4, 0, 0]} />
            <Bar dataKey="expenseValue" name="Despesas" fill="#ef4444" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
