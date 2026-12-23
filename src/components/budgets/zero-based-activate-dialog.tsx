'use client';

import { PiggyBank } from 'lucide-react';
import Link from 'next/link';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatBRL } from '@/lib/money';
import {
  activateZeroBasedAction,
  previewActivateZeroBasedAction,
  type ZeroBasedActivationPreviewView,
} from '@/server/actions/zeroBased';

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; preview: ZeroBasedActivationPreviewView };

/**
 * Ativação do orçamento base zero com PRÉVIA: ao abrir o diálogo (e ao trocar
 * o mês de início) busca a prévia sob demanda — nunca no render da página,
 * pois ela calcula a reconciliação de cada cartão. Cartões pendentes de
 * reconciliação bloqueiam a ativação e linkam para a fatura do cartão. Só o
 * owner pode ativar (para os demais o botão fica desabilitado com texto
 * auxiliar). O toast final usa os números devolvidos pela confirmação.
 */
export function ZeroBasedActivateDialog({
  isOwner,
  currentMonth,
}: {
  isOwner: boolean;
  /** Mês corrente `YYYY-MM` (resolvido no servidor). */
  currentMonth: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [startMonth, setStartMonth] = useState(currentMonth);
  const [preview, setPreview] = useState<PreviewState>({ status: 'idle' });
  const [, startPreview] = useTransition();
  const [confirming, startConfirm] = useTransition();

  function loadPreview(month: string) {
    setPreview({ status: 'loading' });
    startPreview(async () => {
      const result = await previewActivateZeroBasedAction({ startMonth: month });
      if (result.ok) setPreview({ status: 'ready', preview: result.preview });
      else setPreview({ status: 'error', message: result.message });
    });
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) loadPreview(startMonth);
  }

  function onMonthChange(month: string) {
    setStartMonth(month);
    if (month) loadPreview(month);
  }

  function onConfirm() {
    startConfirm(async () => {
      const result = await activateZeroBasedAction({ startMonth });
      if (result.ok) {
        toast.success(
          result.alreadyActive
            ? 'O orçamento base zero já estava ativo.'
            : `Orçamento base zero ativado. Pronto para atribuir: ${formatBRL(result.readyToAssignCents)}.`,
        );
        setOpen(false);
        router.refresh();
      } else {
        toast.error(result.message);
      }
    });
  }

  const blocked = preview.status === 'ready' && preview.preview.pendingCards.length > 0;

  return (
    <div className="space-y-1">
      <Dialog open={open} onOpenChange={onOpenChange}>
        <Button type="button" onClick={() => onOpenChange(true)} disabled={!isOwner}>
          <PiggyBank aria-hidden="true" />
          Ativar orçamento base zero
        </Button>
        <DialogPopup aria-label="Ativar orçamento base zero">
          <DialogHeader>
            <DialogTitle>Ativar orçamento base zero</DialogTitle>
            <DialogCloseIcon />
          </DialogHeader>

          <div className="space-y-3 text-sm">
            <div className="space-y-1">
              <Label htmlFor="zbb-start-month">Começar em</Label>
              <Input
                id="zbb-start-month"
                type="month"
                value={startMonth}
                max={currentMonth}
                onChange={(e) => onMonthChange(e.target.value)}
              />
            </div>

            {preview.status === 'loading' || preview.status === 'idle' ? (
              <p className="text-muted-foreground" aria-busy="true">
                Calculando a prévia…
              </p>
            ) : preview.status === 'error' ? (
              <p className="text-destructive" role="alert">
                {preview.message}
              </p>
            ) : preview.preview.alreadyActive ? (
              <p className="text-muted-foreground">O orçamento base zero já está ativo nesta carteira.</p>
            ) : (
              <>
                <p>
                  Você começa com{' '}
                  <MoneyValue className="font-mono font-semibold">
                    {formatBRL(preview.preview.readyToAssignCents)}
                  </MoneyValue>{' '}
                  pronto para atribuir (saldo das contas no início:{' '}
                  <MoneyValue className="font-mono">{formatBRL(preview.preview.openingCents)}</MoneyValue>).
                </p>
                {preview.preview.unbudgetedSpentCents > 0 ? (
                  <p className="text-muted-foreground">
                    Gastos já lançados desde o início (
                    <MoneyValue className="font-mono">
                      {formatBRL(preview.preview.unbudgetedSpentCents)}
                    </MoneyValue>
                    ) aparecem como excesso até você atribuir dinheiro às categorias.
                  </p>
                ) : null}
                {preview.preview.reusedAllocationCount > 0 ? (
                  <p className="text-muted-foreground">
                    {preview.preview.reusedAllocationCount} atribuição(ões) de uma ativação anterior voltam a
                    contar.
                  </p>
                ) : null}
                {blocked ? (
                  <div className="space-y-2 rounded-xl border border-border bg-muted/50 p-3 text-xs">
                    <p className="font-medium">
                      Antes de ativar, ative o ciclo de fatura destes cartões (isso reconcilia o saldo):
                    </p>
                    <ul className="space-y-1">
                      {preview.preview.pendingCards.map((card) => (
                        <li key={card.accountId}>
                          <Link href={`/contas/${card.accountId}`} className="underline underline-offset-2">
                            {card.accountName}
                          </Link>{' '}
                          — saldo vai de {formatBRL(card.previousBalanceCents)} para{' '}
                          {formatBRL(card.newBalanceCents)}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <Button type="button" className="w-full" onClick={onConfirm} disabled={confirming || blocked}>
                  Confirmar ativação
                </Button>
              </>
            )}
          </div>
        </DialogPopup>
      </Dialog>
      {!isOwner ? (
        <p className="text-xs text-muted-foreground">Só o dono da carteira pode ativar ou desativar.</p>
      ) : null}
    </div>
  );
}
