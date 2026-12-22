'use client';

import { CheckCircle2, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { cancelBillAction, markBillPaidAction } from '@/server/actions/bills';

/** Ações de uma conta a pagar pendente: marcar como paga ou cancelar. */
export function BillActions({ billId }: { billId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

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
    <div className="flex shrink-0 gap-1.5">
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
