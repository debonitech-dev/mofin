import { CalendarClock } from 'lucide-react';

import { BillActions } from '@/components/forms/bill-actions';
import { NewBillDialog } from '@/components/forms/new-bill-dialog';
import { formatMonthLabel, MonthSelector } from '@/components/month-selector';
import { PagePlaceholder } from '@/components/page-placeholder';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { formatBRL } from '@/lib/money';
import { monthEndIso, todayIso } from '@/server/api/schemas';
import { listAccounts } from '@/server/dal/accounts';
import { listBills, type BillView } from '@/server/dal/bills';
import { listCategoriesFlat } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';
import { listProjectedInstallments } from '@/server/dal/debts';

/** Linha exibida na lista: uma conta real (`bills`) ou uma parcela futura de
 * dívida ainda não materializada (projetada no servidor a partir do saldo). */
interface Row {
  key: string;
  billId: string | null;
  description: string;
  dueDate: string;
  amountCents: number;
  categoryName: string | null;
  isOverdue: boolean;
  projected: boolean;
}

function billToRow(bill: BillView): Row {
  return {
    key: bill.id,
    billId: bill.id,
    description: bill.description,
    dueDate: bill.dueDate,
    amountCents: bill.amountCents,
    categoryName: bill.category?.name ?? null,
    isOverdue: bill.isOverdue,
    projected: false,
  };
}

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

  const [monthBills, overdue, accounts, expenseCategories, projected] = await Promise.all([
    listBills(ctx, { status: 'pending', today, dueFrom: monthStart, dueUntil: monthEnd, limit: 200 }),
    // Vencidas aparecem sempre, independente do mês em navegação, para não sumir da vista.
    listBills(ctx, { status: 'overdue', today, limit: 200 }),
    listAccounts(ctx),
    listCategoriesFlat(ctx, { kind: 'expense' }),
    // Parcelas futuras de dívidas ainda não materializadas como `bills` —
    // a próxima parcela (acionável) já vem em `monthBills` normalmente.
    listProjectedInstallments(ctx, { dueUntil: monthEnd }),
  ]);

  const accountOptions = accounts.map((a) => ({ id: a.id, name: a.name }));
  const categoryOptions = expenseCategories.map((c) => ({ id: c.id, name: c.name }));
  const overdueIds = new Set(overdue.map((b) => b.id));
  const projectedRows: Row[] = projected
    .filter((p) => p.dueDate >= monthStart && p.dueDate <= monthEnd)
    .map((p) => ({
      key: `projected-${p.debtId}-${p.dueDate}`,
      billId: null,
      description: `Parcela: ${p.name}`,
      dueDate: p.dueDate,
      amountCents: p.amountCents,
      categoryName: p.categoryName,
      isOverdue: false,
      projected: true,
    }));
  const sorted = [
    ...monthBills.filter((b) => !overdueIds.has(b.id)).map(billToRow),
    ...projectedRows,
  ].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const sortedOverdue = [...overdue].sort((a, b) => a.dueDate.localeCompare(b.dueDate)).map(billToRow);
  const totalCents = sorted.reduce((sum, b) => sum + b.amountCents, 0) + sortedOverdue.reduce((sum, b) => sum + b.amountCents, 0);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Contas a pagar</h1>
        <NewBillDialog accounts={accountOptions} categories={categoryOptions} />
      </div>

      <MonthSelector
        testId="bills-month-selector"
        month={month}
        label={formatMonthLabel(month)}
        basePath="/contas-a-pagar"
      />

      {sorted.length > 0 || sortedOverdue.length > 0 ? (
        <Card>
          <CardContent className="flex items-center justify-between py-3">
            <p className="text-sm text-muted-foreground">Total pendente no mês</p>
            <p className="font-mono text-base font-semibold">{formatBRL(totalCents)}</p>
          </CardContent>
        </Card>
      ) : null}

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

function BillList({ bills }: { bills: Row[] }) {
  return (
    <ul className="space-y-3">
      {bills.map((bill) => (
        <li key={bill.key}>
          <Card
            className={
              bill.isOverdue
                ? 'border-destructive/50 bg-destructive/5'
                : bill.projected
                  ? 'border-dashed opacity-80'
                  : undefined
            }
          >
            <CardContent className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium break-words">{bill.description}</p>
                  {bill.isOverdue ? (
                    <Badge variant="destructive" className="shrink-0">
                      Vencida
                    </Badge>
                  ) : null}
                  {bill.projected ? (
                    <Badge variant="secondary" className="shrink-0">
                      Projetada
                    </Badge>
                  ) : null}
                </div>
                <p className="text-xs text-muted-foreground">
                  Vence em {formatIsoDate(bill.dueDate)}
                  {bill.categoryName ? ` · ${bill.categoryName}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <p className={`font-mono text-sm font-semibold ${bill.isOverdue ? 'text-destructive' : 'text-foreground'}`}>
                  {formatBRL(bill.amountCents)}
                </p>
                {bill.billId ? <BillActions billId={bill.billId} /> : null}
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
            className="flex items-start justify-between gap-2 rounded-xl border border-dashed border-border p-3"
          >
            <span className="min-w-0 break-words text-muted-foreground">{bill.description}</span>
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
