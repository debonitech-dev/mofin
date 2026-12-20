'use client';

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { formatBRL } from '@/lib/money';

export interface CategoryDonutDatum {
  categoryId: string | null;
  categoryName: string;
  color: string | null;
  amountCents: number;
}

const FALLBACK_COLORS = [
  '#6366f1',
  '#f59e0b',
  '#10b981',
  '#ef4444',
  '#8b5cf6',
  '#06b6d4',
  '#ec4899',
  '#84cc16',
];

/** Donut de despesas por categoria do mês selecionado (client-side, dados já calculados no servidor). */
export function CategoryDonutChart({ data }: { data: CategoryDonutDatum[] }) {
  if (data.length === 0) {
    return (
      <div
        data-testid="dashboard-category-donut"
        className="flex h-56 items-center justify-center text-sm text-muted-foreground"
      >
        Sem despesas neste mês.
      </div>
    );
  }

  const total = data.reduce((sum, d) => sum + d.amountCents, 0);

  return (
    <div data-testid="dashboard-category-donut" className="space-y-3">
      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={data}
              dataKey="amountCents"
              nameKey="categoryName"
              innerRadius="55%"
              outerRadius="90%"
              paddingAngle={2}
            >
              {data.map((entry, index) => (
                <Cell
                  key={entry.categoryId ?? `uncategorized-${index}`}
                  fill={entry.color ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length]}
                />
              ))}
            </Pie>
            <Tooltip formatter={(value) => formatBRL(Number(value))} />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <ul className="space-y-1 text-xs">
        {data.map((entry, index) => (
          <li
            key={entry.categoryId ?? `uncategorized-${index}`}
            className="flex items-center justify-between gap-2"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{
                  backgroundColor: entry.color ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length],
                }}
              />
              <span className="truncate">{entry.categoryName}</span>
            </span>
            <span className="shrink-0 font-mono text-muted-foreground">
              {formatBRL(entry.amountCents)}
              {total > 0 ? ` · ${Math.round((entry.amountCents / total) * 100)}%` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
