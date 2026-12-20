'use client';

import { Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { deleteBudgetAction } from '@/server/actions/budgets';

/** Remove (exclusão real, sem soft delete) um orçamento. */
export function DeleteBudgetButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function onDelete() {
    if (!window.confirm(`Remover ${label}?`)) return;
    startTransition(async () => {
      const result = await deleteBudgetAction(id);
      if (result.ok) {
        toast.success('Orçamento removido.');
        router.refresh();
      } else {
        toast.error(result.message ?? 'Não foi possível remover.');
      }
    });
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="icon-sm"
      aria-label="Remover orçamento"
      onClick={onDelete}
      disabled={pending}
    >
      <Trash2 aria-hidden="true" />
    </Button>
  );
}
