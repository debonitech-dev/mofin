import { CalendarClock } from 'lucide-react';

import { BillActions } from '@/components/forms/bill-actions';
import { NewBillDialog } from '@/components/forms/new-bill-dialog';
import { PagePlaceholder } from '@/components/page-placeholder';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { formatBRL } from '@/lib/money';
import { listAccounts } from '@/server/dal/accounts';
import { listBills, type BillView } from '@/server/dal/bills';
import { listCategoriesFlat } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';
import { todayIso } from '@/server/api/schemas';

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

export const instant = false;

export default async function ContasAPagarPage() {
  const ctx = await requireWalletContext();
  const today = todayIso();

  const [pending, accounts, expenseCategories] = await Promise.all([
    listBills(ctx, { status: 'pending', today, limit: 200 }),
    listAccounts(ctx),
    listCategoriesFlat(ctx, { kind: 'expense' }),
  ]);

  const accountOptions = accounts.map((a) => ({ id: a.id, name: a.name }));
  const categoryOptions = expenseCategories.map((c) => ({ id: c.id, name: c.name }));

  if (pending.length === 0) {
    return (
      <PagePlaceholder
        icon={CalendarClock}
        title="Contas a pagar"
        description="Nenhuma conta pendente. Cadastre contas (ex.: fatura, aluguel) para acompanhar vencimentos."
      >
        <NewBillDialog accounts={accountOptions} categories={categoryOptions} />
      </PagePlaceholder>
    );
  }

  const sorted = [...pending].sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Contas a pagar</h1>
        <NewBillDialog accounts={accountOptions} categories={categoryOptions} />
      </div>

      <ul className="space-y-3">
        {sorted.map((bill) => (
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

      <ResolvedBillsSection today={today} />
    </div>
  );
}

async function ResolvedBillsSection({ today }: { today: string }) {
  const ctx = await requireWalletContext();
  const [paid, canceled] = await Promise.all([
    listBills(ctx, { status: 'paid', today, limit: 50 }),
    listBills(ctx, { status: 'canceled', today, limit: 50 }),
  ]);
  const resolved = [...paid, ...canceled].sort((a, b) => b.dueDate.localeCompare(a.dueDate));
  if (resolved.length === 0) return null;

  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">Pagas e canceladas ({resolved.length})</summary>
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
