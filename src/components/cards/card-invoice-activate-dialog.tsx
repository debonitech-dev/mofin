'use client';

import { CreditCard } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';

import { MoneyValue } from '@/components/money-value';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from '@/components/ui/dialog';
import { formatBRL } from '@/lib/money';
import {
  activateCardCycleAction,
  previewActivateCardCycleAction,
  type CardCycleActivationView,
  type InvoiceWarningView,
} from '@/server/actions/invoices';

const dateFormatter = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });

function formatIsoDate(iso: string): string {
  return dateFormatter.format(new Date(`${iso}T00:00:00Z`));
}

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; activation: CardCycleActivationView; warnings: InvoiceWarningView[] };

/**
 * Ativação do ciclo de fatura com PRÉVIA: ao abrir o diálogo busca a prévia
 * (sob demanda — nunca no render da página, pois a prévia trava o cartão
 * com FOR UPDATE), mostra o ajuste de saldo e os avisos de recorrência, e só
 * grava ao confirmar. O toast final usa os números devolvidos pela
 * confirmação, não os da prévia.
 */
export function CardInvoiceActivateDialog({ accountId }: { accountId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<PreviewState>({ status: 'idle' });
  const [, startPreview] = useTransition();
  const [confirming, startConfirm] = useTransition();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) return;
    setPreview({ status: 'loading' });
    startPreview(async () => {
      const result = await previewActivateCardCycleAction(accountId);
      if (result.ok) {
        setPreview({ status: 'ready', activation: result.activation, warnings: result.warnings });
      } else {
        setPreview({ status: 'error', message: result.message });
      }
    });
  }

  function onConfirm() {
    startConfirm(async () => {
      const result = await activateCardCycleAction(accountId);
      if (result.ok) {
        toast.success(
          result.activation.alreadyActive
            ? 'O ciclo de fatura já estava ativo.'
            : `Ciclo de fatura ativado. Saldo do cartão: ${formatBRL(result.activation.newBalanceCents)}.`,
        );
        for (const warning of result.warnings) toast.warning(warning.message);
        setOpen(false);
        router.refresh();
      } else {
        toast.error(result.message);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <Button type="button" size="sm" onClick={() => onOpenChange(true)}>
        <CreditCard aria-hidden="true" />
        Ativar ciclo de fatura
      </Button>
      <DialogPopup aria-label="Ativar ciclo de fatura">
        <DialogHeader>
          <DialogTitle>Ativar ciclo de fatura</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>

        {preview.status === 'loading' || preview.status === 'idle' ? (
          <p className="text-sm text-muted-foreground" aria-busy="true">
            Calculando a prévia…
          </p>
        ) : preview.status === 'error' ? (
          <p className="text-sm text-destructive" role="alert">
            {preview.message}
          </p>
        ) : preview.activation.alreadyActive ? (
          <p className="text-sm text-muted-foreground">O ciclo de fatura deste cartão já está ativo.</p>
        ) : (
          <div className="space-y-3 text-sm">
            <p>
              O saldo do cartão vai de{' '}
              <MoneyValue className="font-mono font-semibold">
                {formatBRL(preview.activation.previousBalanceCents)}
              </MoneyValue>{' '}
              para{' '}
              <MoneyValue className="font-mono font-semibold">
                {formatBRL(preview.activation.newBalanceCents)}
              </MoneyValue>
              .
            </p>
            <p className="text-muted-foreground">
              A primeira fatura vai de {formatIsoDate(preview.activation.periodStart)}, fecha em{' '}
              {formatIsoDate(preview.activation.closingDate)} e vence em{' '}
              {formatIsoDate(preview.activation.dueDate)}.{' '}
              {preview.activation.linkedTransactionCount > 0
                ? `${preview.activation.linkedTransactionCount} lançamento(s) deste ciclo entram nela. `
                : ''}
              Compras de ciclos anteriores são consideradas já pagas.
            </p>
            {preview.warnings.length > 0 ? (
              <ul className="space-y-1 rounded-xl border border-border bg-muted/50 p-3 text-xs">
                {preview.warnings.map((w) => (
                  <li key={w.recurringRuleId}>{w.message}</li>
                ))}
              </ul>
            ) : null}
            <Button type="button" className="w-full" onClick={onConfirm} disabled={confirming}>
              Confirmar ativação
            </Button>
          </div>
        )}
      </DialogPopup>
    </Dialog>
  );
}
