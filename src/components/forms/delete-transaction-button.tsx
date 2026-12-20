'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { deleteTransactionAction, deleteTransferAction } from '@/server/actions/transactions';

/** Botão de exclusão (soft delete) de um lançamento ou transferência, com confirmação. */
export function DeleteTransactionButton({
  id,
  isTransfer = false,
  redirectTo,
  size = 'sm',
}: {
  id: string;
  isTransfer?: boolean;
  redirectTo?: string;
  size?: 'sm' | 'icon' | 'icon-sm';
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function onDelete() {
    const label = isTransfer ? 'esta transferência' : 'este lançamento';
    if (
      !window.confirm(
        `Excluir ${label}? Esta ação pode ser revertida apenas restaurando um backup.`,
      )
    )
      return;

    startTransition(async () => {
      const result = isTransfer
        ? await deleteTransferAction(id)
        : await deleteTransactionAction(id);
      if (result.ok) {
        toast.success('Excluído.');
        if (redirectTo) router.push(redirectTo);
        router.refresh();
      } else {
        toast.error(result.message ?? 'Não foi possível excluir.');
      }
    });
  }

  return (
    <Button type="button" variant="destructive" size={size} onClick={onDelete} disabled={pending}>
      <Trash2 aria-hidden="true" />
      {size === 'sm' ? (pending ? 'Excluindo…' : 'Excluir') : null}
    </Button>
  );
}
