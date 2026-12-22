'use client';

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { MoneyValue } from '@/components/money-value';
import { formatBRL } from '@/lib/money';

export interface CategoryDonutDatum {
  categoryId: string | null;
  categoryName: string;
  color: string | null;
  amountCents: number;
  /** Contas a pagar pendentes + parcelas projetadas de dívidas, ainda não lançadas. */
  pendingAmountCents: number;
}

interface DonutSegment {
  key: string;
  name: string;
  value: number;
  color: string;
  pending: boolean;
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
  const hasAny = data.some((d) => d.amountCents > 0 || d.pendingAmountCents > 0);

  if (!hasAny) {
    return (
      <div
        data-testid="dashboard-category-donut"
        className="flex h-56 items-center justify-center text-sm text-muted-foreground"
      >
        Sem despesas neste mês.
      </div>
    );
  }

  const segments: DonutSegment[] = data.flatMap((entry, index) => {
    const key = entry.categoryId ?? `uncategorized-${index}`;
    const color = entry.color ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length]!;
    const out: DonutSegment[] = [];
    if (entry.amountCents > 0)
      out.push({ key: `${key}-r`, name: entry.categoryName, value: entry.amountCents, color, pending: false });
    if (entry.pendingAmountCents > 0)
      out.push({
        key: `${key}-p`,
        name: entry.categoryName,
        value: entry.pendingAmountCents,
        color,
        pending: true,
      });
    return out;
  });

  const totalRealized = data.reduce((sum, d) => sum + d.amountCents, 0);
  const totalPending = data.reduce((sum, d) => sum + d.pendingAmountCents, 0);
  const total = totalRealized + totalPending;

  return (
    <div data-testid="dashboard-category-donut" className="space-y-3">
      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={segments}
              dataKey="value"
              nameKey="name"
              innerRadius="55%"
              outerRadius="90%"
              paddingAngle={2}
            >
              {segments.map((segment) => (
                <Cell
                  key={segment.key}
                  fill={segment.color}
                  fillOpacity={segment.pending ? 0.35 : 1}
                  stroke={segment.pending ? segment.color : undefined}
                  strokeOpacity={segment.pending ? 0.6 : undefined}
                  strokeDasharray={segment.pending ? '3 2' : undefined}
                />
              ))}
            </Pie>
            <Tooltip
              cursor={false}
              contentStyle={{
                background: 'var(--popover)',
                border: '1px solid var(--border)',
                borderRadius: 12,
                color: 'var(--popover-foreground)',
                boxShadow: '0 8px 24px -8px rgb(0 0 0 / 0.5)',
              }}
              itemStyle={{ color: 'var(--popover-foreground)' }}
              formatter={(value, name, item) => [
                <MoneyValue key="value">{formatBRL(Number(value))}</MoneyValue>,
                `${name}${(item?.payload as DonutSegment | undefined)?.pending ? ' (previsto)' : ''}`,
              ]}
            />
          </PieChart>
        </ResponsiveContainer>
      </div>
      {totalPending > 0 ? (
        <p className="text-xs text-muted-foreground">
          Inclui <MoneyValue>{formatBRL(totalPending)}</MoneyValue> em contas pendentes e parcelas previstas
          (tracejado no gráfico).
        </p>
      ) : null}
      <ul className="space-y-1 text-xs">
        {data
          .filter((entry) => entry.amountCents > 0 || entry.pendingAmountCents > 0)
          .map((entry, index) => {
            const entryTotal = entry.amountCents + entry.pendingAmountCents;
            const color = entry.color ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length]!;
            return (
              <li
                key={entry.categoryId ?? `uncategorized-${index}`}
                className="flex items-center justify-between gap-2"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                  <span className="truncate">{entry.categoryName}</span>
                  {entry.pendingAmountCents > 0 ? (
                    <span className="shrink-0 rounded-full border border-dashed border-muted-foreground/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                      previsto
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 font-mono text-muted-foreground">
                  <MoneyValue>{formatBRL(entryTotal)}</MoneyValue>
                  {total > 0 ? ` · ${Math.round((entryTotal / total) * 100)}%` : ''}
                </span>
              </li>
            );
          })}
      </ul>
    </div>
  );
}
