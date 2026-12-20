'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';

import { AccountForm } from '@/components/forms/account-form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export function NewAccountDialog() {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>
        <Plus aria-hidden="true" />
        Nova conta
      </DialogTrigger>
      <DialogPopup aria-label="Nova conta">
        <DialogHeader>
          <DialogTitle>Nova conta ou cartão</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <AccountForm onSuccess={() => setOpen(false)} />
      </DialogPopup>
    </Dialog>
  );
}
