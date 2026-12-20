'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';

import { BudgetForm, type BudgetCategoryOption } from '@/components/forms/budget-form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export function NewBudgetDialog({ categoryOptions }: { categoryOptions: BudgetCategoryOption[] }) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>
        <Plus aria-hidden="true" />
        Novo orçamento
      </DialogTrigger>
      <DialogPopup aria-label="Novo orçamento">
        <DialogHeader>
          <DialogTitle>Novo orçamento</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <BudgetForm categoryOptions={categoryOptions} onSuccess={() => setOpen(false)} />
      </DialogPopup>
    </Dialog>
  );
}
