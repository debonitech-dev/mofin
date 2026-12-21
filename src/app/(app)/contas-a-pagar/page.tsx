import { CalendarClock } from 'lucide-react';
import Link from 'next/link';

import { BillActions } from '@/components/forms/bill-actions';
import { NewBillDialog } from '@/components/forms/new-bill-dialog';
import { PagePlaceholder } from '@/components/page-placeholder';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { formatBRL } from '@/lib/money';
import { monthEndIso, todayIso } from '@/server/api/schemas';
import { listAccounts } from '@/server/dal/accounts';
import { listBills, type BillView } from '@/server/dal/bills';
import { listCategoriesFlat } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';

const STATUS_LABELS: Record<BillView['status'], string> = {
  pending: 'Pendente',
  paid: 'Paga',
  canceled: 'Cancelada',
};

/** `YYYY-MM-DD` → `DD/MM/YYYY` (sem passar por `Date`, evita deslocamento de fuso). */
function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function currentMonth(): string {
  return todayIso().slice(0, 7);
}

function shiftMonth(month: string, delta: number): string {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, mm - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(month: string): string {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, mm - 1, 1));
  return new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
}

export const instant = false;

export default async function ContasAPagarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const monthParam = typeof sp.mes === 'string' ? sp.mes : undefined;
  const month = monthParam && /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : currentMonth();
  const monthStart = `${month}-01`;
  const monthEnd = monthEndIso(monthStart);

  const ctx = await requireWalletContext();
  const today = todayIso();

  const [monthBills, overdue, accounts, expenseCategories] = await Promise.all([
    listBills(ctx, { status: 'pending', today, dueFrom: monthStart, dueUntil: monthEnd, limit: 200 }),
    // Vencidas aparecem sempre, independente do mês em navegação, para não sumir da vista.
    listBills(ctx, { status: 'overdue', today, limit: 200 }),
    listAccounts(ctx),
    listCategoriesFlat(ctx, { kind: 'expense' }),
  ]);

  const accountOptions = accounts.map((a) => ({ id: a.id, name: a.name }));
  const categoryOptions = expenseCategories.map((c) => ({ id: c.id, name: c.name }));
  const overdueIds = new Set(overdue.map((b) => b.id));
  const sorted = [...monthBills]
    .filter((b) => !overdueIds.has(b.id))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const sortedOverdue = [...overdue].sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Contas a pagar</h1>
        <NewBillDialog accounts={accountOptions} categories={categoryOptions} />
      </div>

      <div data-testid="bills-month-selector" className="flex items-center justify-between gap-2 text-sm">
        <Link
          href={`/contas-a-pagar?mes=${shiftMonth(month, -1)}`}
          className="rounded-lg border border-border px-2 py-1 hover:bg-muted"
        >
          ← Mês anterior
        </Link>
        <span className="font-medium capitalize">{formatMonthLabel(month)}</span>
        <Link
          href={`/contas-a-pagar?mes=${shiftMonth(month, 1)}`}
          className="rounded-lg border border-border px-2 py-1 hover:bg-muted"
        >
          Próximo mês →
        </Link>
      </div>

      {sortedOverdue.length > 0 ? (
        <div className="space-y-2">
          <h2 className="text-sm font-semibold text-destructive">Vencidas ({sortedOverdue.length})</h2>
          <BillList bills={sortedOverdue} />
        </div>
      ) : null}

      {sorted.length === 0 && sortedOverdue.length === 0 ? (
        <PagePlaceholder
          icon={CalendarClock}
          title="Nenhuma conta pendente neste mês"
          description="Cadastre contas (ex.: fatura, aluguel) para acompanhar vencimentos."
        />
      ) : sorted.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma outra conta pendente neste mês.</p>
      ) : (
        <BillList bills={sorted} />
      )}

      <ResolvedBillsSection monthStart={monthStart} monthEnd={monthEnd} today={today} />
    </div>
  );
}

function BillList({ bills }: { bills: BillView[] }) {
  return (
    <ul className="space-y-3">
      {bills.map((bill) => (
        <li key={bill.id}>
          <Card className={bill.isOverdue ? 'border-destructive/50 bg-destructive/5' : undefined}>
            <CardContent className="flex items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <p className="truncate font-medium">{bill.description}</p>
                  {bill.isOverdue ? (
                    <Badge variant="destructive" className="shrink-0">
                      Vencida
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  Vence em {formatIsoDate(bill.dueDate)}
                  {bill.category ? ` · ${bill.category.name}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <p className={`font-mono text-sm font-semibold ${bill.isOverdue ? 'text-destructive' : 'text-foreground'}`}>
                  {formatBRL(bill.amountCents)}
                </p>
                <BillActions billId={bill.id} />
              </div>
            </CardContent>
          </Card>
        </li>
      ))}
    </ul>
  );
}

async function ResolvedBillsSection({
  monthStart,
  monthEnd,
  today,
}: {
  monthStart: string;
  monthEnd: string;
  today: string;
}) {
  const ctx = await requireWalletContext();
  const [paid, canceled] = await Promise.all([
    listBills(ctx, { status: 'paid', today, dueFrom: monthStart, dueUntil: monthEnd, limit: 100 }),
    listBills(ctx, { status: 'canceled', today, dueFrom: monthStart, dueUntil: monthEnd, limit: 100 }),
  ]);
  const resolved = [...paid, ...canceled].sort((a, b) => b.dueDate.localeCompare(a.dueDate));
  if (resolved.length === 0) return null;

  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">Pagas e canceladas no mês ({resolved.length})</summary>
      <ul className="mt-2 space-y-2">
        {resolved.map((bill) => (
          <li
            key={bill.id}
            className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-border p-3"
          >
            <span className="min-w-0 truncate text-muted-foreground">{bill.description}</span>
            <div className="flex shrink-0 items-center gap-2">
              <Badge variant="secondary">{STATUS_LABELS[bill.status]}</Badge>
              <span className="font-mono text-xs text-muted-foreground">{formatBRL(bill.amountCents)}</span>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
