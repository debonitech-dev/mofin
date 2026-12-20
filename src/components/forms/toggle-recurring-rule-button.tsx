'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Pause, Play } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  deactivateRecurringRuleAction,
  reactivateRecurringRuleAction,
} from '@/server/actions/recurring';

/** Ativa/desativa (soft) uma regra recorrente — nunca exclusão. */
export function ToggleRecurringRuleButton({ id, active }: { id: string; active: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function onToggle() {
    if (active && !window.confirm('Desativar esta regra? Ela para de gerar novos lançamentos.')) return;
    startTransition(async () => {
      const action = active ? deactivateRecurringRuleAction : reactivateRecurringRuleAction;
      const result = await action(id);
      if (result.ok) {
        toast.success(active ? 'Regra desativada.' : 'Regra reativada.');
        router.refresh();
      } else {
        toast.error(result.message ?? 'Não foi possível atualizar a regra.');
      }
    });
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={onToggle} disabled={pending}>
      {active ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
      {pending ? 'Salvando…' : active ? 'Desativar' : 'Reativar'}
    </Button>
  );
}
