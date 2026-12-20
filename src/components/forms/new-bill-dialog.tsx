'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';

import { BillForm, type BillAccountOption, type BillCategoryOption } from '@/components/forms/bill-form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export function NewBillDialog({
  accounts,
  categories,
}: {
  accounts: BillAccountOption[];
  categories: BillCategoryOption[];
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>
        <Plus aria-hidden="true" />
        Nova conta a pagar
      </DialogTrigger>
      <DialogPopup aria-label="Nova conta a pagar">
        <DialogHeader>
          <DialogTitle>Nova conta a pagar</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <BillForm accounts={accounts} categories={categories} onSuccess={() => setOpen(false)} />
      </DialogPopup>
    </Dialog>
  );
}
