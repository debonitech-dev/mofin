'use client';

import { Banknote, Lock, LockOpen } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MoneyInput } from '@/components/ui/money-input';
import { formatBRL } from '@/lib/money';
import {
  closeCardInvoiceAction,
  payCardInvoiceAction,
  reopenCardInvoiceAction,
} from '@/server/actions/invoices';

const dateFormatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });

function formatIsoDate(iso: string): string {
  return dateFormatter.format(new Date(`${iso}T00:00:00Z`));
}

const SELECT_CLASS =
  'h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

export interface CardInvoiceActionTarget {
  id: string;
  status: 'open' | 'closed' | 'paid';
  /** Total atual (aberta) ou fechado (fechada). */
  totalCents: number;
  /** Data de fechamento (exclusiva). */
  closingDate: string;
  dueDate: string;
  /** Bill da fatura ainda pendente (fechada sem pagamento). */
  billPending: boolean;
  /** Conta de origem sugerida na bill (nunca o cartão). */
  suggestedSourceAccountId: string | null;
}

/**
 * Ações de uma fatura (fechar / pagar / reabrir), cada uma com diálogo de
 * confirmação. Botões ficam desabilitados durante o envio (`useTransition`).
 */
export function CardInvoiceActions({
  accountId,
  invoice,
  sourceAccounts,
  today,
}: {
  accountId: string;
  invoice: CardInvoiceActionTarget;
  sourceAccounts: Array<{ id: string; name: string }>;
  /** Hoje (YYYY-MM-DD, America/Sao_Paulo), resolvido no servidor. */
  today: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [closeOpen, setCloseOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [expectedTotal, setExpectedTotal] = useState('');
  const defaultSource =
    sourceAccounts.find((a) => a.id === invoice.suggestedSourceAccountId)?.id ??
    sourceAccounts[0]?.id ??
    '';
  const [sourceAccountId, setSourceAccountId] = useState(defaultSource);
  const [paidDate, setPaidDate] = useState(today);

  // Fechar antes do dia de fechamento ⇒ antecipação (`force`).
  const closesEarly = today < invoice.closingDate;
  const lastDay = formatIsoDate(today);

  function onClose(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const result = await closeCardInvoiceAction({
        accountId,
        invoiceId: invoice.id,
        force: closesEarly,
        expectedTotal,
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      if (!result.changed) toast.info('A fatura já estava fechada.');
      else if (result.status === 'paid')
        toast.success('Fatura fechada sem valor a pagar — o crédito foi para a próxima fatura.');
      else toast.success(`Fatura fechada: ${formatBRL(result.totalCents)}.`);
      if (result.differenceCents !== null && result.differenceCents !== 0) {
        toast.warning(
          `Diferença para o total do banco: ${formatBRL(result.differenceCents)}. Confira os lançamentos.`,
        );
      }
      for (const warning of result.warnings) toast.warning(warning.message);
      setCloseOpen(false);
      setExpectedTotal('');
      router.refresh();
    });
  }

  function onPay(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const result = await payCardInvoiceAction({
        accountId,
        invoiceId: invoice.id,
        sourceAccountId,
        paidDate,
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(result.changed ? 'Fatura paga.' : 'A fatura já estava paga.');
      setPayOpen(false);
      router.refresh();
    });
  }

  function onReopen() {
    startTransition(async () => {
      const result = await reopenCardInvoiceAction({ accountId, invoiceId: invoice.id });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success('Fatura reaberta.');
      setReopenOpen(false);
      router.refresh();
    });
  }

  if (invoice.status === 'paid') return null;

  return (
    <div className="flex flex-wrap gap-2">
      {invoice.status === 'open' ? (
        <Dialog open={closeOpen} onOpenChange={setCloseOpen}>
          <Button type="button" size="sm" variant="outline" onClick={() => setCloseOpen(true)} disabled={pending}>
            <Lock aria-hidden="true" />
            Fechar fatura
          </Button>
          <DialogPopup aria-label="Fechar fatura">
            <DialogHeader>
              <DialogTitle>Fechar fatura</DialogTitle>
              <DialogCloseIcon />
            </DialogHeader>
            <form onSubmit={onClose} className="space-y-3 text-sm">
              <p>
                Total atual: <span className="font-mono font-semibold">{formatBRL(invoice.totalCents)}</span>. Ao
                fechar, a fatura vira uma conta a pagar com vencimento em {formatIsoDate(invoice.dueDate)}.
              </p>
              {closesEarly ? (
                <p className="rounded-xl border border-border bg-muted/50 p-3 text-xs">
                  Esta fatura só fecha em {formatIsoDate(invoice.closingDate)}. Fechar agora antecipa o fechamento:
                  a fatura termina em {lastDay} e lançamentos a partir de amanhã vão para a próxima fatura.
                </p>
              ) : null}
              <div className="space-y-1">
                <Label htmlFor={`expected-total-${invoice.id}`}>Total no app do banco (opcional)</Label>
                <MoneyInput
                  id={`expected-total-${invoice.id}`}
                  name="expectedTotal"
                  defaultValue=""
                  onValueChange={setExpectedTotal}
                />
                <p className="text-xs text-muted-foreground">Só compara com o total calculado; nada é ajustado.</p>
              </div>
              <Button type="submit" className="w-full" disabled={pending}>
                {closesEarly ? 'Antecipar e fechar' : 'Fechar fatura'}
              </Button>
            </form>
          </DialogPopup>
        </Dialog>
      ) : null}

      {invoice.status === 'closed' && invoice.billPending ? (
        <>
          <Dialog open={payOpen} onOpenChange={setPayOpen}>
            <Button type="button" size="sm" onClick={() => setPayOpen(true)} disabled={pending}>
              <Banknote aria-hidden="true" />
              Pagar fatura
            </Button>
            <DialogPopup aria-label="Pagar fatura">
              <DialogHeader>
                <DialogTitle>Pagar fatura</DialogTitle>
                <DialogCloseIcon />
              </DialogHeader>
              <form onSubmit={onPay} className="space-y-3 text-sm">
                <p>
                  Pagamento integral de{' '}
                  <span className="font-mono font-semibold">{formatBRL(invoice.totalCents)}</span>. O pagamento
                  vira uma transferência da conta de origem para o cartão (as compras já contaram como despesa).
                </p>
                {sourceAccounts.length === 0 ? (
                  <p className="text-destructive">
                    Cadastre uma conta corrente, poupança ou dinheiro para pagar a fatura.
                  </p>
                ) : (
                  <>
                    <div className="space-y-1">
                      <Label htmlFor={`source-account-${invoice.id}`}>Pagar com</Label>
                      <select
                        id={`source-account-${invoice.id}`}
                        value={sourceAccountId}
                        onChange={(e) => setSourceAccountId(e.target.value)}
                        required
                        className={SELECT_CLASS}
                      >
                        {sourceAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`paid-date-${invoice.id}`}>Data do pagamento</Label>
                      <Input
                        id={`paid-date-${invoice.id}`}
                        type="date"
                        value={paidDate}
                        onChange={(e) => setPaidDate(e.target.value)}
                        required
                      />
                    </div>
                    <Button type="submit" className="w-full" disabled={pending || !sourceAccountId}>
                      Confirmar pagamento
                    </Button>
                  </>
                )}
              </form>
            </DialogPopup>
          </Dialog>

          <Dialog open={reopenOpen} onOpenChange={setReopenOpen}>
            <Button type="button" size="sm" variant="outline" onClick={() => setReopenOpen(true)} disabled={pending}>
              <LockOpen aria-hidden="true" />
              Reabrir
            </Button>
            <DialogPopup aria-label="Reabrir fatura">
              <DialogHeader>
                <DialogTitle>Reabrir fatura</DialogTitle>
                <DialogCloseIcon />
              </DialogHeader>
              <div className="space-y-3 text-sm">
                <p>A conta a pagar da fatura é removida e a fatura volta a ficar aberta para correções.</p>
                <p className="rounded-xl border border-border bg-muted/50 p-3 text-xs">
                  Atenção: faturas cujo fechamento já passou voltam a fechar automaticamente na próxima
                  verificação. Corrija os lançamentos antes de reabrir.
                </p>
                <Button type="button" variant="destructive" className="w-full" onClick={onReopen} disabled={pending}>
                  Reabrir fatura
                </Button>
              </div>
            </DialogPopup>
          </Dialog>
        </>
      ) : null}
    </div>
  );
}
