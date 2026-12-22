'use client';

import { CheckCircle2, Pencil, X } from 'lucide-react';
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
import { cancelBillAction, editBillAction, markBillPaidAction } from '@/server/actions/bills';

/** Ações de uma conta a pagar pendente: editar valor, marcar como paga ou cancelar. */
export function BillActions({
  billId,
  amountCents,
  isDebtInstallment,
}: {
  billId: string;
  amountCents: number;
  /** Parcela de dívida (`bill.debtId` definido): editar o valor recalcula o prazo da dívida inteira. */
  isDebtInstallment: boolean;
}) {
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);
  const [amount, setAmount] = useState((amountCents / 100).toFixed(2).replace('.', ','));
  const [pending, startTransition] = useTransition();

  function onEditSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const result = await editBillAction(billId, amount);
      if (result.ok) {
        toast.success(
          isDebtInstallment ? 'Valor atualizado — prazo da dívida recalculado.' : 'Valor atualizado.',
        );
        setEditOpen(false);
        router.refresh();
      } else {
        toast.error(result.message ?? 'Não foi possível editar o valor.');
      }
    });
  }

  function onMarkPaid() {
    if (!window.confirm('Marcar esta conta como paga? Isso cria um lançamento de despesa.')) return;
    startTransition(async () => {
      const result = await markBillPaidAction(billId);
      if (result.ok) {
        toast.success('Conta marcada como paga.');
        router.refresh();
      } else {
        toast.error(result.message ?? 'Não foi possível marcar como paga.');
      }
    });
  }

  function onCancel() {
    if (!window.confirm('Cancelar esta conta a pagar?')) return;
    startTransition(async () => {
      const result = await cancelBillAction(billId);
      if (result.ok) {
        toast.success('Conta cancelada.');
        router.refresh();
      } else {
        toast.error(result.message ?? 'Não foi possível cancelar.');
      }
    });
  }

  return (
    <div className="ml-auto flex shrink-0 gap-1.5">
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <Button
          type="button"
          size="icon-sm"
          variant="outline"
          aria-label="Editar valor"
          onClick={() => setEditOpen(true)}
        >
          <Pencil aria-hidden="true" />
        </Button>
        <DialogPopup aria-label="Editar valor da conta">
          <DialogHeader>
            <DialogTitle>Editar valor</DialogTitle>
            <DialogCloseIcon />
          </DialogHeader>
          <form onSubmit={onEditSubmit} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="edit-bill-amount">Valor</Label>
              <Input
                id="edit-bill-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
                autoFocus
              />
            </div>
            {isDebtInstallment ? (
              <p className="text-xs text-muted-foreground">
                Esta parcela é de uma dívida: alterar o valor recalcula o prazo (data prevista de
                quitação) a partir do saldo devedor atual.
              </p>
            ) : null}
            <Button type="submit" disabled={pending} className="w-full">
              Salvar
            </Button>
          </form>
        </DialogPopup>
      </Dialog>
      <Button type="button" size="sm" onClick={onMarkPaid} disabled={pending}>
        <CheckCircle2 aria-hidden="true" />
        Dar baixa
      </Button>
      <Button type="button" size="icon-sm" variant="outline" onClick={onCancel} disabled={pending} aria-label="Cancelar conta">
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
