'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { toast } from 'sonner';
import { Archive } from 'lucide-react';

import { Button } from '@/components/ui/button';

/** Botão genérico de arquivamento (soft) — usado por contas e categorias. */
export function ArchiveButton({
  id,
  label,
  action,
  redirectTo,
}: {
  id: string;
  label: string;
  action: (id: string) => Promise<{ ok: boolean; message?: string }>;
  redirectTo?: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function onArchive() {
    if (
      !window.confirm(
        `Arquivar ${label}? Ela deixa de aparecer nas listas, mas o histórico é mantido.`,
      )
    )
      return;
    startTransition(async () => {
      const result = await action(id);
      if (result.ok) {
        toast.success('Arquivado.');
        if (redirectTo) router.push(redirectTo);
        router.refresh();
      } else {
        toast.error(result.message ?? 'Não foi possível arquivar.');
      }
    });
  }

  return (
    <Button type="button" variant="outline" size="sm" onClick={onArchive} disabled={pending}>
      <Archive aria-hidden="true" />
      {pending ? 'Arquivando…' : 'Arquivar'}
    </Button>
  );
}
