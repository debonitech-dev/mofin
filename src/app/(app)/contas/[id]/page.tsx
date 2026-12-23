import { Landmark } from 'lucide-react';
import { notFound } from 'next/navigation';
import Link from 'next/link';

import { CardInvoiceSection } from '@/components/cards/card-invoice-section';
import { ArchiveButton } from '@/components/forms/archive-button';
import { EditAccountDialog } from '@/components/forms/edit-account-dialog';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { MoneyValue } from '@/components/money-value';
import { formatBRL } from '@/lib/money';
import { archiveAccountAction } from '@/server/actions/accounts';
import { todayIso } from '@/server/api/schemas';
import { getAccount, listAccounts } from '@/server/dal/accounts';
import {
  getCurrentCardInvoice,
  isCardCycleActive,
  listCardInvoices,
  type CardInvoiceView,
} from '@/server/dal/cardInvoices';
import { INVALID_SOURCE_ACCOUNT_TYPES } from '@/server/dal/cardInvoiceCore';
import { requireWalletContext } from '@/server/dal/context';
import { listTransactions } from '@/server/dal/transactions';

const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  checking: 'Conta corrente',
  savings: 'Poupança',
  cash: 'Dinheiro',
  credit_card: 'Cartão de crédito',
  investment: 'Investimento',
  voucher: 'Vale-alimentação/refeição',
  voucher_fuel: 'Vale-combustível',
  other: 'Outra',
};

const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

export const instant = false;

export default async function ContaPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireWalletContext();
  const account = await getAccount(ctx, id);
  if (!account) notFound();

  const { rows: transactions } = await listTransactions(ctx, { accountId: id, limit: 50 });

  // Fatura de cartão (só cartão não arquivado). `getCurrentCardInvoice` cria a
  // fatura aberta do ciclo corrente se ainda não existir (mesmo da API v1).
  const showInvoices = account.type === 'credit_card' && !account.archivedAt;
  const today = todayIso();
  let currentInvoice: CardInvoiceView | null = null;
  let invoiceHistory: CardInvoiceView[] = [];
  let sourceAccounts: Array<{ id: string; name: string }> = [];
  if (showInvoices && isCardCycleActive(account)) {
    const [current, history, accounts] = await Promise.all([
      getCurrentCardInvoice(ctx, id, today),
      listCardInvoices(ctx, { accountId: id, limit: 12 }),
      listAccounts(ctx),
    ]);
    currentInvoice = current.current;
    invoiceHistory = history;
    sourceAccounts = accounts
      .filter((a) => !(INVALID_SOURCE_ACCOUNT_TYPES as readonly string[]).includes(a.type))
      .map((a) => ({ id: a.id, name: a.name }));
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Landmark className="size-4" aria-hidden="true" />
        <Link href="/contas" className="hover:underline">
          Contas e cartões
        </Link>
      </div>

      <Card>
        <CardContent className="space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-semibold">{account.name}</h1>
                {account.isDefault ? <Badge variant="secondary">Padrão</Badge> : null}
                {account.archivedAt ? <Badge variant="outline">Arquivada</Badge> : null}
              </div>
              <p className="text-sm text-muted-foreground">
                {ACCOUNT_TYPE_LABELS[account.type] ?? account.type}
              </p>
            </div>
            <MoneyValue
              className={`font-mono text-xl font-semibold ${
                account.balanceCents < 0 ? 'text-destructive' : 'text-foreground'
              }`}
            >
              {formatBRL(account.balanceCents)}
            </MoneyValue>
          </div>

          {account.type === 'credit_card' ? (
            <div className="grid grid-cols-2 gap-2 border-t border-border pt-3 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">Limite</p>
                <p className="font-medium">
                  {account.creditLimitCents != null ? formatBRL(account.creditLimitCents) : '—'}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Fecha / vence</p>
                <p className="font-medium">
                  {account.closingDay ? `dia ${account.closingDay}` : '—'} /{' '}
                  {account.dueDay ? `dia ${account.dueDay}` : '—'}
                </p>
              </div>
            </div>
          ) : null}

          {account.archivedAt ? null : (
            <div className="flex flex-wrap gap-2">
              <EditAccountDialog account={account} />
              <ArchiveButton
                id={account.id}
                label={`a conta “${account.name}”`}
                action={archiveAccountAction}
                redirectTo="/contas"
              />
            </div>
          )}
        </CardContent>
      </Card>

      {showInvoices ? (
        <CardInvoiceSection
          account={account}
          current={currentInvoice}
          history={invoiceHistory}
          sourceAccounts={sourceAccounts}
          today={today}
        />
      ) : null}

      <div className="space-y-2">
        <h2 className="text-sm font-semibold">Últimos lançamentos</h2>
        {transactions.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum lançamento nesta conta ainda.</p>
        ) : (
          <ul className="space-y-2">
            {transactions.map((t) => (
              <li key={t.id}>
                <Link
                  href={`/lancamentos/${t.id}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 text-sm shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:ring-1 hover:ring-foreground/20"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="truncate font-medium">{t.description}</p>
                    <p className="text-xs text-muted-foreground">
                      {dateFormatter.format(new Date(`${t.occurredOn}T00:00:00`))}
                      {t.occurredAtTime ? ` ${t.occurredAtTime}` : ''} ·{' '}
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
      </div>
    </div>
  );
}
