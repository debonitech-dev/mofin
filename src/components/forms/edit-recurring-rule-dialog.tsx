'use client';

import { Pencil } from 'lucide-react';
import { useState } from 'react';

import {
  RecurringRuleForm,
  type RecurringAccountOption,
  type RecurringCategoryOption,
  type RecurringRuleFormValues,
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

export function EditRecurringRuleDialog({
  rule,
  accounts,
  categories,
}: {
  rule: RecurringRuleFormValues;
  accounts: RecurringAccountOption[];
  categories: RecurringCategoryOption[];
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="icon-sm" variant="outline" aria-label="Editar regra recorrente" />}>
        <Pencil aria-hidden="true" />
      </DialogTrigger>
      <DialogPopup aria-label="Editar regra recorrente">
        <DialogHeader>
          <DialogTitle>Editar regra recorrente</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <RecurringRuleForm
          accounts={accounts}
          categories={categories}
          defaultValues={rule}
          onSuccess={() => setOpen(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}
