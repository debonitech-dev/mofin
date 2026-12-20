'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';

import {
  RecurringRuleForm,
  type RecurringAccountOption,
  type RecurringCategoryOption,
} from '@/components/forms/recurring-rule-form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export function NewRecurringRuleDialog({
  accounts,
  categories,
}: {
  accounts: RecurringAccountOption[];
  categories: RecurringCategoryOption[];
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>
        <Plus aria-hidden="true" />
        Nova regra
      </DialogTrigger>
      <DialogPopup aria-label="Nova regra recorrente">
        <DialogHeader>
          <DialogTitle>Nova regra recorrente</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <RecurringRuleForm accounts={accounts} categories={categories} onSuccess={() => setOpen(false)} />
      </DialogPopup>
    </Dialog>
  );
}
