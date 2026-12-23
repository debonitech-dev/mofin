'use client';

import { ArrowLeftRight, Power, Sparkles } from 'lucide-react';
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
import { Label } from '@/components/ui/label';
import { MoneyInput } from '@/components/ui/money-input';
import { formatBRL } from '@/lib/money';
import {
  allocateAction,
  autoFillAction,
  deactivateZeroBasedAction,
  moveBetweenCategoriesAction,
  reverseAllocationGroupAction,
} from '@/server/actions/zeroBased';

const SELECT_CLASS =
  'h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

type Router = ReturnType<typeof useRouter>;

/** Toast de sucesso com ação "Desfazer" (estorno do grupo da operação). */
function successWithUndo(message: string, groupId: string | null, router: Router) {
  if (!groupId) {
    toast.success(message);
    return;
  }
  toast.success(message, {
    action: {
      label: 'Desfazer',
      onClick: () => {
        void reverseAllocationGroupAction({ groupId }).then((result) => {
          if (result.ok) {
            toast.success(result.changed ? 'Operação desfeita.' : 'A operação já tinha sido desfeita.');
            router.refresh();
          } else {
            toast.error(result.message);
          }
        });
      },
    },
  });
}

/** Valor em centavos → texto do `MoneyInput` ("1.234,56"). */
function centsToInput(cents: number): string {
  return formatBRL(Math.max(0, cents)).replace('R$', '').trim();
}

/**
 * Campo "Atribuir" de uma categoria: define o valor atribuído no mês
 * (`allocate` com `operation: 'set'`, idempotente por natureza).
 */
export function ZeroBasedAssignField({
  categoryId,
  categoryName,
  assignedCents,
}: {
  categoryId: string;
  categoryName: string;
  assignedCents: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [amount, setAmount] = useState(centsToInput(assignedCents));

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const result = await allocateAction({ categoryId, operation: 'set', amount });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      if (result.changed) {
        successWithUndo(
          `${categoryName}: disponível ${formatBRL(result.availableCents)}. Pronto para atribuir: ${formatBRL(result.readyToAssignCents)}.`,
          result.groupId,
          router,
        );
      }
      router.refresh();
    });
  }

  const inputId = `assign-${categoryId}`;
  return (
    <form onSubmit={onSubmit} className="flex items-end gap-2">
      <div className="min-w-0 flex-1 space-y-1">
        <Label htmlFor={inputId} className="text-xs text-muted-foreground">
          Atribuído
        </Label>
        <MoneyInput
          id={inputId}
          name="amount"
          defaultValue={centsToInput(assignedCents)}
          onValueChange={setAmount}
          aria-label={`Valor atribuído a ${categoryName}`}
        />
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        Atribuir
      </Button>
    </form>
  );
}

export interface ZeroBasedCategoryOption {
  id: string;
  name: string;
  availableCents: number;
}

/**
 * "Mover saldo" entre categorias no mês corrente. Gera um `externalId` por
 * abertura do diálogo: duplo clique / reenvio não duplica a movimentação.
 */
export function ZeroBasedMoveDialog({ categories }: { categories: ZeroBasedCategoryOption[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [amount, setAmount] = useState('');
  const [externalId, setExternalId] = useState('');

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) return;
    const firstWithBalance = categories.find((c) => c.availableCents > 0) ?? categories[0];
    setFromId(firstWithBalance?.id ?? '');
    setToId(categories.find((c) => c.id !== firstWithBalance?.id)?.id ?? '');
    setAmount('');
    setExternalId(crypto.randomUUID());
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const result = await moveBetweenCategoriesAction({
        fromCategoryId: fromId,
        toCategoryId: toId,
        amount,
        externalId,
      });
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      const fromName = categories.find((c) => c.id === fromId)?.name ?? 'origem';
      const toName = categories.find((c) => c.id === toId)?.name ?? 'destino';
      successWithUndo(
        `${formatBRL(result.amountCents)} movidos de ${fromName} para ${toName}.`,
        result.groupId,
        router,
      );
      setOpen(false);
      router.refresh();
    });
  }

  const from = categories.find((c) => c.id === fromId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onOpenChange(true)}
        disabled={categories.length < 2}
      >
        <ArrowLeftRight aria-hidden="true" />
        Mover saldo
      </Button>
      <DialogPopup aria-label="Mover saldo entre categorias">
        <DialogHeader>
          <DialogTitle>Mover saldo</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-3 text-sm">
          <div className="space-y-1">
            <Label htmlFor="zbb-move-from">De</Label>
            <select
              id="zbb-move-from"
              value={fromId}
              onChange={(e) => setFromId(e.target.value)}
              required
              className={SELECT_CLASS}
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({formatBRL(c.availableCents)})
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="zbb-move-to">Para</Label>
            <select
              id="zbb-move-to"
              value={toId}
              onChange={(e) => setToId(e.target.value)}
              required
              className={SELECT_CLASS}
            >
              {categories
                .filter((c) => c.id !== fromId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({formatBRL(c.availableCents)})
                  </option>
                ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="zbb-move-amount">Valor</Label>
            <MoneyInput id="zbb-move-amount" name="amount" defaultValue="" onValueChange={setAmount} required />
            {from ? (
              <p className="text-xs text-muted-foreground">
                Disponível em {from.name}: {formatBRL(from.availableCents)}
              </p>
            ) : null}
          </div>
          <Button type="submit" className="w-full" disabled={pending || !fromId || !toId || fromId === toId}>
            Mover
          </Button>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

/** "Distribuir pelas metas": completa as metas do mês com o pronto para atribuir. */
export function ZeroBasedAutoFillButton({ readyToAssignCents }: { readyToAssignCents: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function onConfirm() {
    startTransition(async () => {
      const result = await autoFillAction();
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      if (result.filledCount === 0) {
        toast.info(
          result.unfunded.length > 0
            ? 'Não há dinheiro pronto para atribuir para completar as metas.'
            : 'Todas as metas deste mês já estão atribuídas.',
        );
      } else {
        successWithUndo(
          `${formatBRL(result.filledCents)} distribuídos em ${result.filledCount} categoria(s).`,
          result.groupId,
          router,
        );
      }
      if (result.filledCount > 0 && result.unfunded.length > 0) {
        toast.warning(
          `Faltou dinheiro para completar: ${result.unfunded
            .map((u) => `${u.categoryName} (${formatBRL(u.missingCents)})`)
            .join(', ')}.`,
        );
      }
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Sparkles aria-hidden="true" />
        Distribuir pelas metas
      </Button>
      <DialogPopup aria-label="Distribuir pelas metas">
        <DialogHeader>
          <DialogTitle>Distribuir pelas metas</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <p>
            Completa, em ordem alfabética, o que falta atribuir para cada categoria com meta (orçamento) neste mês,
            usando até <span className="font-mono font-semibold">{formatBRL(readyToAssignCents)}</span> pronto para
            atribuir. Repetir não duplica.
          </p>
          <Button type="button" className="w-full" onClick={onConfirm} disabled={pending}>
            Distribuir
          </Button>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/** "Desativar" (só owner): volta ao modo clássico; as atribuições ficam no histórico. */
export function ZeroBasedDeactivateDialog({ isOwner }: { isOwner: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();

  function onConfirm() {
    startTransition(async () => {
      const result = await deactivateZeroBasedAction();
      if (!result.ok) {
        toast.error(result.message);
        return;
      }
      toast.success(
        result.deactivated ? 'Orçamento base zero desativado.' : 'O orçamento base zero já estava desativado.',
      );
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <div className="space-y-1">
      <Dialog open={open} onOpenChange={setOpen}>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)} disabled={!isOwner}>
          <Power aria-hidden="true" />
          Desativar
        </Button>
        <DialogPopup aria-label="Desativar orçamento base zero">
          <DialogHeader>
            <DialogTitle>Desativar orçamento base zero</DialogTitle>
            <DialogCloseIcon />
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p>
              A carteira volta ao orçamento clássico. As atribuições ficam guardadas no histórico e voltam a contar se
              você reativar com o mesmo mês de início.
            </p>
            <Button type="button" variant="destructive" className="w-full" onClick={onConfirm} disabled={pending}>
              Desativar
            </Button>
          </div>
        </DialogPopup>
      </Dialog>
      {!isOwner ? (
        <p className="text-xs text-muted-foreground">Só o dono da carteira pode ativar ou desativar.</p>
      ) : null}
    </div>
  );
}
