'use client';

import { Pencil } from 'lucide-react';
import { useState } from 'react';

import { AccountForm, type AccountFormValues } from '@/components/forms/account-form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export function EditAccountDialog({ account }: { account: AccountFormValues }) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>
        <Pencil aria-hidden="true" />
        Editar
      </DialogTrigger>
      <DialogPopup aria-label="Editar conta">
        <DialogHeader>
          <DialogTitle>Editar conta</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <AccountForm defaultValues={account} onSuccess={() => setOpen(false)} />
      </DialogPopup>
    </Dialog>
  );
}
