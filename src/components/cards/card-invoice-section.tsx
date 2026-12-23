import { Receipt } from 'lucide-react';

import { CardInvoiceActions, type CardInvoiceActionTarget } from '@/components/cards/card-invoice-actions';
import { CardInvoiceActivateDialog } from '@/components/cards/card-invoice-activate-dialog';
import { EditAccountDialog } from '@/components/forms/edit-account-dialog';
import type { AccountFormValues } from '@/components/forms/account-form';
import { MoneyValue } from '@/components/money-value';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { formatBRL } from '@/lib/money';
import type { CardInvoiceView } from '@/server/dal/cardInvoices';

const dateFormatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });
const monthFormatter = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

function formatIsoDate(iso: string): string {
  return dateFormatter.format(new Date(`${iso}T00:00:00Z`));
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round(
    (Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000,
  );
}

/** Dia anterior (o fechamento é exclusivo: último dia de compras da fatura). */
function previousDay(iso: string): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

type DisplayStatus = 'open' | 'closed' | 'paid' | 'overdue';

/** "Vencida" é derivado: fechada com vencimento no passado. */
function displayStatus(invoice: CardInvoiceView, today: string): DisplayStatus {
  if (invoice.status === 'closed' && invoice.dueDate < today) return 'overdue';
  return invoice.status;
}

const STATUS_LABEL: Record<DisplayStatus, string> = {
  open: 'Aberta',
  closed: 'Fechada',
  paid: 'Paga',
  overdue: 'Vencida',
};

const STATUS_VARIANT: Record<DisplayStatus, 'secondary' | 'outline' | 'default' | 'destructive'> = {
  open: 'secondary',
  closed: 'default',
  paid: 'outline',
  overdue: 'destructive',
};

function invoiceTotal(invoice: CardInvoiceView): number {
  return invoice.status === 'open' ? invoice.totalCents : (invoice.closedTotalCents ?? invoice.totalCents);
}

function toActionTarget(invoice: CardInvoiceView): CardInvoiceActionTarget {
  return {
    id: invoice.id,
    status: invoice.status,
    totalCents: invoiceTotal(invoice),
    closingDate: invoice.closingDate,
    dueDate: invoice.dueDate,
    billPending: invoice.bill?.status === 'pending',
    suggestedSourceAccountId: invoice.bill?.accountId ?? null,
  };
}

export interface CardInvoiceSectionProps {
  account: AccountFormValues & {
    id: string;
    closingDay: number | null;
    dueDay: number | null;
    cardInvoicesStartedOn: string | null;
  };
  /** Fatura aberta corrente (só com ciclo ativo). */
  current: CardInvoiceView | null;
  /** Faturas mais recentes do cartão (inclui a atual, que é filtrada aqui). */
  history: CardInvoiceView[];
  /** Contas que podem pagar fatura (sem cartão/vale/arquivadas). */
  sourceAccounts: Array<{ id: string; name: string }>;
  /** Hoje (YYYY-MM-DD, America/Sao_Paulo). */
  today: string;
}

/**
 * Seção de fatura de cartão em `/contas/[id]` (Server Component; dados já
 * carregados pela página). Três estados: sem fechamento/vencimento
 * configurado (CTA de edição), configurado sem ciclo ativo (ativação com
 * prévia) e ciclo ativo (fatura atual + histórico + ações).
 */
export function CardInvoiceSection({ account, current, history, sourceAccounts, today }: CardInvoiceSectionProps) {
  if (!account.closingDay || !account.dueDay) {
    return (
      <Card>
        <CardContent className="space-y-3">
          <SectionTitle />
          <p className="text-sm text-muted-foreground">
            Para acompanhar a fatura deste cartão, configure o dia de fechamento e o de vencimento.
          </p>
          <EditAccountDialog account={account} />
        </CardContent>
      </Card>
    );
  }

  if (!account.cardInvoicesStartedOn) {
    return (
      <Card>
        <CardContent className="space-y-3">
          <SectionTitle />
          <p className="text-sm text-muted-foreground">
            Ative o ciclo de fatura para que as compras do cartão formem faturas (fecha dia {account.closingDay},
            vence dia {account.dueDay}). Você verá uma prévia do ajuste de saldo antes de confirmar.
          </p>
          <CardInvoiceActivateDialog accountId={account.id} />
        </CardContent>
      </Card>
    );
  }

  const previous = history.filter((invoice) => invoice.id !== current?.id);

  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="space-y-3">
          <SectionTitle />
          {current ? (
            <>
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5 text-sm">
                  <p className="font-medium capitalize">
                    {monthFormatter.format(new Date(`${current.referenceMonth}T00:00:00Z`))}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Compras até {formatIsoDate(previousDay(current.closingDate))} · vence{' '}
                    {formatIsoDate(current.dueDate)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {closingCountdown(today, current.closingDate)} · {current.transactionCount} lançamento(s)
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-muted-foreground">Total parcial</p>
                  <MoneyValue className="font-mono text-lg font-semibold">{formatBRL(current.totalCents)}</MoneyValue>
                </div>
              </div>
              <CardInvoiceActions
                accountId={account.id}
                invoice={toActionTarget(current)}
                sourceAccounts={sourceAccounts}
                today={today}
              />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Nenhuma fatura aberta no momento.</p>
          )}
        </CardContent>
      </Card>

      <div className="space-y-2">
        <h2 className="text-sm font-semibold">Faturas anteriores</h2>
        {previous.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma fatura anterior ainda.</p>
        ) : (
          <ul className="space-y-2">
            {previous.map((invoice) => {
              const status = displayStatus(invoice, today);
              return (
                <li key={invoice.id} className="space-y-2 rounded-xl border border-border bg-card p-3 text-sm shadow-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <p className="font-medium capitalize">
                          {monthFormatter.format(new Date(`${invoice.referenceMonth}T00:00:00Z`))}
                        </p>
                        <Badge variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Vence {formatIsoDate(invoice.dueDate)} · {invoice.transactionCount} lançamento(s)
                      </p>
                    </div>
                    <MoneyValue className="shrink-0 font-mono font-semibold">{formatBRL(invoiceTotal(invoice))}</MoneyValue>
                  </div>
                  <CardInvoiceActions
                    accountId={account.id}
                    invoice={toActionTarget(invoice)}
                    sourceAccounts={sourceAccounts}
                    today={today}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function closingCountdown(today: string, closingDate: string): string {
  const days = daysBetween(today, closingDate);
  if (days <= 0) return 'Fecha hoje';
  if (days === 1) return 'Fecha amanhã';
  return `Fecha em ${days} dias`;
}

function SectionTitle() {
  return (
    <h2 className="flex items-center gap-2 text-sm font-semibold">
      <Receipt className="size-4" aria-hidden="true" />
      Fatura do cartão
    </h2>
  );
}
