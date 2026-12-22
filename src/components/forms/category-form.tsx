'use client';

import { useActionState, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CATEGORY_COLORS } from '@/lib/category-colors';
import { cn } from '@/lib/utils';
import {
  createCategoryAction,
  updateCategoryAction,
  type CategoryFormState,
} from '@/server/actions/categories';

export type CategoryFormValues = {
  id?: string;
  name?: string;
  kind?: 'expense' | 'income';
  parentId?: string | null;
  color?: string | null;
};

export type CategoryParentOption = { id: string; name: string };

const initialState: CategoryFormState = { status: 'idle' };

export function CategoryForm({
  defaultValues,
  parentOptions,
  onSuccess,
  locked,
}: {
  defaultValues?: CategoryFormValues;
  /** Categorias de 1º nível do mesmo `kind` elegíveis como pai. */
  parentOptions: CategoryParentOption[];
  onSuccess?: () => void;
  /** Categoria de sistema: nome/tipo/pai fixos, só a cor pode mudar. */
  locked?: boolean;
}) {
  const isEdit = Boolean(defaultValues?.id);
  const action = isEdit ? updateCategoryAction : createCategoryAction;
  const [state, formAction, pending] = useActionState(action, initialState);
  const [color, setColor] = useState(defaultValues?.color ?? CATEGORY_COLORS[0].value);

  useEffect(() => {
    if (state.status === 'ok') {
      toast.success(isEdit ? 'Categoria atualizada.' : 'Categoria criada.');
      onSuccess?.();
    }
  }, [state, isEdit, onSuccess]);

  return (
    <form action={formAction} className="space-y-3">
      {isEdit ? <input type="hidden" name="id" value={defaultValues!.id} /> : null}

      {locked ? (
        <>
          <input type="hidden" name="name" value={defaultValues?.name} />
          <div className="space-y-1">
            <Label>Nome</Label>
            <p className="text-sm text-muted-foreground">
              {defaultValues?.name} <span className="text-xs">(categoria de sistema, nome fixo)</span>
            </p>
          </div>
        </>
      ) : (
        <div className="space-y-1">
          <Label htmlFor="name">Nome</Label>
          <Input
            id="name"
            name="name"
            required
            maxLength={60}
            defaultValue={defaultValues?.name}
            placeholder="Ex.: Mercado"
          />
        </div>
      )}

      {isEdit ? null : (
        <div className="space-y-1">
          <Label htmlFor="kind">Tipo</Label>
          <select
            id="kind"
            name="kind"
            required
            defaultValue={defaultValues?.kind ?? 'expense'}
            className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          >
            <option value="expense">Despesa</option>
            <option value="income">Receita</option>
          </select>
        </div>
      )}

      {locked ? (
        <input type="hidden" name="parentId" value={defaultValues?.parentId ?? ''} />
      ) : (
        <div className="space-y-1">
          <Label htmlFor="parentId">Categoria pai (opcional)</Label>
          <select
            id="parentId"
            name="parentId"
            defaultValue={defaultValues?.parentId ?? ''}
            className="h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          >
            <option value="">Nenhuma (categoria de primeiro nível)</option>
            {parentOptions
              .filter((p) => p.id !== defaultValues?.id)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </div>
      )}

      <div className="space-y-1">
        <Label>Cor</Label>
        <input type="hidden" name="color" value={color} />
        <div className="flex flex-wrap gap-2">
          {CATEGORY_COLORS.map((swatch) => (
            <button
              key={swatch.value}
              type="button"
              aria-label={swatch.label}
              aria-pressed={color === swatch.value}
              onClick={() => setColor(swatch.value)}
              className={cn(
                'size-7 rounded-full ring-offset-2 ring-offset-background transition-transform',
                color === swatch.value ? 'scale-110 ring-2 ring-foreground' : 'hover:scale-105'
              )}
              style={{ backgroundColor: swatch.value }}
            />
          ))}
        </div>
      </div>

      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? 'Salvando…' : isEdit ? 'Salvar alterações' : 'Criar categoria'}
      </Button>
    </form>
  );
}
