import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type {
  DialogBackdrop as DialogBackdropPrimitive,
  DialogClose as DialogClosePrimitive,
  DialogPopup as DialogPopupPrimitive,
  DialogPortal as DialogPortalPrimitive,
  DialogTitle as DialogTitlePrimitive,
} from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "cn";

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogClose = DialogPrimitive.Close;

function DialogPortal({ children, ...props }: DialogPortalPrimitive.Props) {
  return (
    <DialogPrimitive.Portal data-slot="dialog-portal" {...props}>
      {children}
    </DialogPrimitive.Portal>
  );
}

function DialogBackdrop({ className, ...props }: DialogBackdropPrimitive.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-backdrop"
      className={cn(
        "fixed inset-0 z-50 bg-black/50 opacity-0 transition-opacity duration-200 data-[open]:opacity-100 data-[ending-style]:opacity-0 dark:bg-black/70",
        className
      )}
      {...props}
    />
  );
}

/**
 * Popup "folha" (bottom sheet) — abre colado na base da tela em mobile,
 * como um modal centralizado em telas largas.
 */
function DialogPopup({ className, children, ...props }: DialogPopupPrimitive.Props) {
  return (
    <DialogPortal>
      <DialogBackdrop />
      <DialogPrimitive.Popup
        data-slot="dialog-popup"
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 w-full translate-y-full rounded-t-2xl border border-border bg-card p-4 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] shadow-2xl transition-transform duration-200 ease-out data-[open]:translate-y-0 data-[ending-style]:translate-y-full",
          "sm:inset-x-auto sm:top-1/2 sm:left-1/2 sm:bottom-auto sm:w-full sm:max-w-sm sm:-translate-x-1/2 sm:-translate-y-1/3 sm:rounded-2xl sm:data-[open]:-translate-x-1/2 sm:data-[open]:-translate-y-1/2 sm:data-[ending-style]:-translate-x-1/2 sm:data-[ending-style]:-translate-y-1/3",
          className
        )}
        {...props}
      >
        <div className="mx-auto mb-3 h-1.5 w-10 shrink-0 rounded-full bg-border sm:hidden" aria-hidden="true" />
        {children}
      </DialogPrimitive.Popup>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("mb-2 flex items-center justify-between gap-2", className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: DialogTitlePrimitive.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-base font-semibold", className)}
      {...props}
    />
  );
}

function DialogCloseIcon({ className, ...props }: DialogClosePrimitive.Props) {
  return (
    <DialogPrimitive.Close
      data-slot="dialog-close"
      aria-label="Fechar"
      className={cn(
        "inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        className
      )}
      {...props}
    >
      <XIcon className="size-4" aria-hidden="true" />
    </DialogPrimitive.Close>
  );
}

export {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogPortal,
  DialogBackdrop,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogCloseIcon,
};
