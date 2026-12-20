'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';

import { CategoryForm, type CategoryParentOption } from '@/components/forms/category-form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

export function NewCategoryDialog({ parentOptions }: { parentOptions: CategoryParentOption[] }) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" />}>
        <Plus aria-hidden="true" />
        Nova categoria
      </DialogTrigger>
      <DialogPopup aria-label="Nova categoria">
        <DialogHeader>
          <DialogTitle>Nova categoria</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <CategoryForm parentOptions={parentOptions} onSuccess={() => setOpen(false)} />
      </DialogPopup>
    </Dialog>
  );
}
