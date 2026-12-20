'use client';

import { Pencil } from 'lucide-react';
import { useState } from 'react';

import {
  BudgetForm,
  type BudgetCategoryOption,
  type BudgetFormValues,
} from '@/components/forms/budget-form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export function EditBudgetDialog({
  budget,
  categoryOptions,
}: {
  budget: BudgetFormValues;
  categoryOptions: BudgetCategoryOption[];
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="icon-sm" variant="outline" aria-label="Editar orçamento" />}>
        <Pencil aria-hidden="true" />
      </DialogTrigger>
      <DialogPopup aria-label="Editar orçamento">
        <DialogHeader>
          <DialogTitle>Editar orçamento</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <BudgetForm
          defaultValues={budget}
          categoryOptions={categoryOptions}
          onSuccess={() => setOpen(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}
