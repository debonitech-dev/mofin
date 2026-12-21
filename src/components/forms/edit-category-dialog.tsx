'use client';

import { Pencil } from 'lucide-react';
import { useState } from 'react';

import {
  CategoryForm,
  type CategoryFormValues,
  type CategoryParentOption,
} from '@/components/forms/category-form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export function EditCategoryDialog({
  category,
  parentOptions,
  locked,
}: {
  category: CategoryFormValues;
  parentOptions: CategoryParentOption[];
  /** Categoria de sistema: só a cor pode ser alterada. */
  locked?: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={locked ? 'Editar cor da categoria' : 'Editar categoria'}
          />
        }
      >
        <Pencil aria-hidden="true" />
      </DialogTrigger>
      <DialogPopup aria-label={locked ? 'Editar cor da categoria' : 'Editar categoria'}>
        <DialogHeader>
          <DialogTitle>{locked ? 'Cor da categoria' : 'Editar categoria'}</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <CategoryForm
          defaultValues={category}
          parentOptions={parentOptions}
          onSuccess={() => setOpen(false)}
          locked={locked}
        />
      </DialogPopup>
    </Dialog>
  );
}
