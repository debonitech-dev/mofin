'use client';

import { useActionState, useEffect } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
};

export type CategoryParentOption = { id: string; name: string };

const initialState: CategoryFormState = { status: 'idle' };

export function CategoryForm({
  defaultValues,
  parentOptions,
  onSuccess,
}: {
  defaultValues?: CategoryFormValues;
  /** Categorias de 1º nível do mesmo `kind` elegíveis como pai. */
  parentOptions: CategoryParentOption[];
  onSuccess?: () => void;
}) {
  const isEdit = Boolean(defaultValues?.id);
  const action = isEdit ? updateCategoryAction : createCategoryAction;
  const [state, formAction, pending] = useActionState(action, initialState);

  useEffect(() => {
    if (state.status === 'ok') {
      toast.success(isEdit ? 'Categoria atualizada.' : 'Categoria criada.');
      onSuccess?.();
    }
  }, [state, isEdit, onSuccess]);

  return (
    <form action={formAction} className="space-y-3">
      {isEdit ? <input type="hidden" name="id" value={defaultValues!.id} /> : null}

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

      {isEdit ? null : (
        <div className="space-y-1">
          <Label htmlFor="kind">Tipo</Label>
          <select
            id="kind"
            name="kind"
            required
            defaultValue={defaultValues?.kind ?? 'expense'}
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
          >
            <option value="expense">Despesa</option>
            <option value="income">Receita</option>
          </select>
        </div>
      )}

      <div className="space-y-1">
        <Label htmlFor="parentId">Categoria pai (opcional)</Label>
        <select
          id="parentId"
          name="parentId"
          defaultValue={defaultValues?.parentId ?? ''}
          className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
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
