import { ListChecks } from 'lucide-react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { formatMonthLabel, MonthSelector } from '@/components/month-selector';
import { ReportDialog } from '@/components/forms/report-dialog';
import { PagePlaceholder } from '@/components/page-placeholder';
import { RecurringRulesSection } from '@/components/recurring-rules-section';
import { formatBRL } from '@/lib/money';
import { listAccounts } from '@/server/dal/accounts';
import { listCategoriesFlat } from '@/server/dal/categories';
import { requireWalletContext } from '@/server/dal/context';
import { listMembers } from '@/server/dal/members';
import { listTransactions, type TransactionListFilter } from '@/server/dal/transactions';

const PAGE_SIZE = 20;

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Manual',
  whatsapp: 'WhatsApp',
  import_csv: 'Importação (CSV)',
  import_ofx: 'Importação (OFX)',
  recurring: 'Recorrente',
};

function currentMonthRange(monthParam?: string): { from: string; to: string; month: string } {
  const month =
    monthParam && /^\d{4}-\d{2}$/.test(monthParam)
      ? monthParam
      : new Date().toISOString().slice(0, 7);
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const from = `${month}-01`;
  const lastDay = new Date(Date.UTC(year, mm, 0)).getUTCDate();
  const to = `${month}-${String(lastDay).padStart(2, '0')}`;
  return { from, to, month };
}

export const instant = false;

export default async function LancamentosPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const get = (key: string) => (typeof sp[key] === 'string' ? (sp[key] as string) : undefined);

  const ctx = await requireWalletContext();
  const { from, to, month } = currentMonthRange(get('mes'));
  const page = Math.max(1, Number(get('pagina') ?? '1') || 1);

  const filter: TransactionListFilter = {
    from,
    to,
    accountId: get('conta') || undefined,
    categoryId: get('categoria') || undefined,
    authorUserId: get('autor') || undefined,
    source: (get('origem') as TransactionListFilter['source']) || undefined,
    type: (get('tipo') as TransactionListFilter['type']) || undefined,
    limit: PAGE_SIZE,
    offset: (page - 1) * PAGE_SIZE,
  };

  const [{ rows, total }, accounts, expenseCategories, incomeCategories, members] =
    await Promise.all([
      listTransactions(ctx, filter),
      listAccounts(ctx, { includeArchived: true }),
      listCategoriesFlat(ctx, { kind: 'expense', includeArchived: true }),
      listCategoriesFlat(ctx, { kind: 'income', includeArchived: true }),
      listMembers(ctx),
    ]);
  const categories = [...expenseCategories, ...incomeCategories];
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const reportDialog = (
    <ReportDialog
      accounts={accounts.filter((a) => !a.archivedAt).map((a) => ({ id: a.id, name: a.name }))}
      categories={categories.filter((c) => !c.archivedAt).map((c) => ({ id: c.id, name: c.name }))}
      defaultFrom={from}
      defaultTo={to}
    />
  );

  const hasAnyFilter = Boolean(
    get('conta') || get('categoria') || get('autor') || get('origem') || get('tipo'),
  );

  if (total === 0 && !hasAnyFilter) {
    return (
      <div className="space-y-6">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-lg font-semibold">Lançamentos</h1>
          <div className="flex items-center gap-2">
            {reportDialog}
            <Button size="sm" render={<Link href="/lancamentos/novo">Novo</Link>} />
          </div>
        </div>

        <MonthSelector
          testId="lancamentos-month-selector"
          month={month}
          label={formatMonthLabel(month)}
          basePath="/lancamentos"
          buildHref={(m) => `/lancamentos?${buildQuery(sp, { mes: m, pagina: '1' })}`}
        />

        <PagePlaceholder
          icon={ListChecks}
          title="Lançamentos"
          description="Nenhum lançamento neste mês ainda."
        >
          <Button size="sm" render={<Link href="/lancamentos/novo">Novo lançamento</Link>} />
        </PagePlaceholder>
        <RecurringRulesSection month={month} />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">Lançamentos</h1>
        <div className="flex items-center gap-2">
          {reportDialog}
          <Button size="sm" render={<Link href="/lancamentos/novo">Novo</Link>} />
        </div>
      </div>

      <MonthSelector
        testId="lancamentos-month-selector"
        month={month}
        label={formatMonthLabel(month)}
        basePath="/lancamentos"
        buildHref={(m) => `/lancamentos?${buildQuery(sp, { mes: m, pagina: '1' })}`}
      />

      <form method="get" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <input type="hidden" name="mes" value={month} />
        <select
          name="conta"
          defaultValue={get('conta') ?? ''}
          className="h-8 rounded-xl border border-input bg-transparent px-2 text-xs outline-none dark:bg-input/30"
        >
          <option value="">Todas as contas</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <select
          name="categoria"
          defaultValue={get('categoria') ?? ''}
          className="h-8 rounded-xl border border-input bg-transparent px-2 text-xs outline-none dark:bg-input/30"
        >
          <option value="">Todas as categorias</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          name="autor"
          defaultValue={get('autor') ?? ''}
          className="h-8 rounded-xl border border-input bg-transparent px-2 text-xs outline-none dark:bg-input/30"
        >
          <option value="">Todos os autores</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name ?? m.email}
            </option>
          ))}
        </select>
        <select
          name="origem"
          defaultValue={get('origem') ?? ''}
          className="h-8 rounded-xl border border-input bg-transparent px-2 text-xs outline-none dark:bg-input/30"
        >
          <option value="">Todas as origens</option>
          {Object.entries(SOURCE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <Button type="submit" size="sm" variant="outline" className="col-span-2 sm:col-span-4">
          Filtrar
        </Button>
      </form>

      {rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Nenhum lançamento encontrado com esses filtros.
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((t) => (
            <li key={t.id}>
              <Link
                href={`/lancamentos/${t.id}`}
                className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 text-sm shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:ring-1 hover:ring-foreground/20"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate font-medium">{t.description}</p>
                  <p className="text-xs text-muted-foreground">
                    {t.occurredOn.split('-').reverse().join('/')}
                    {t.occurredAtTime ? ` ${t.occurredAtTime}` : ''} · {t.accountName} ·{' '}
                    {t.categoryName ?? 'A revisar'} · {t.authorName}
                  </p>
                </div>
                <span
                  className={`shrink-0 font-mono font-semibold ${
                    t.type === 'expense'
                      ? 'text-destructive'
                      : t.type === 'income'
                        ? 'text-income'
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

      {totalPages > 1 ? (
        <div className="flex items-center justify-between text-sm">
          <Link
            aria-disabled={page <= 1}
            href={`/lancamentos?${buildQuery(sp, { pagina: String(Math.max(1, page - 1)) })}`}
            className={`rounded-xl border border-border px-2 py-1 ${page <= 1 ? 'pointer-events-none opacity-40' : 'hover:bg-muted'}`}
          >
            Anterior
          </Link>
          <span className="text-muted-foreground">
            Página {page} de {totalPages}
          </span>
          <Link
            aria-disabled={page >= totalPages}
            href={`/lancamentos?${buildQuery(sp, { pagina: String(Math.min(totalPages, page + 1)) })}`}
            className={`rounded-xl border border-border px-2 py-1 ${
              page >= totalPages ? 'pointer-events-none opacity-40' : 'hover:bg-muted'
            }`}
          >
            Próxima
          </Link>
        </div>
      ) : null}

      <RecurringRulesSection month={month} />
    </div>
  );
}

function buildQuery(
  sp: Record<string, string | string[] | undefined>,
  overrides: Record<string, string>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    if (typeof value === 'string' && value !== '') params.set(key, value);
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params.toString();
}
