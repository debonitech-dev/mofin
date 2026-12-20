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
}: {
  category: CategoryFormValues;
  parentOptions: CategoryParentOption[];
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={<Button size="icon-sm" variant="outline" aria-label="Editar categoria" />}
      >
        <Pencil aria-hidden="true" />
      </DialogTrigger>
      <DialogPopup aria-label="Editar categoria">
        <DialogHeader>
          <DialogTitle>Editar categoria</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <CategoryForm
          defaultValues={category}
          parentOptions={parentOptions}
          onSuccess={() => setOpen(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}
