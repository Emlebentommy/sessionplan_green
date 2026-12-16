/**
 * Sheet — a modal side panel on the right edge (Radix Dialog): focus trap,
 * Escape closes, a light overlay, full height, at most 28rem wide. Like
 * DialogContent it gives the focus back to whatever opened it (useReturnFocus)
 * and has the localised "×" (last in the tab order). Hidden in print.
 *
 * Phones use the bottom drawer instead (see HistorySheet).
 */
import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useReturnFocus } from '@/hooks/useReturnFocus';
import { cn } from '@/lib/utils';
import { DialogCloseButton } from './dialog';

const Sheet = DialogPrimitive.Root;
const SheetTitle = DialogPrimitive.Title;
const SheetDescription = DialogPrimitive.Description;

const SheetContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>((props, ref) => (
  <DialogPrimitive.Portal>
    <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20 print:hidden data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 motion-reduce:animate-none" />
    <SheetContentInner ref={ref} {...props} />
  </DialogPrimitive.Portal>
));
SheetContent.displayName = 'SheetContent';

/** Mounted only while the sheet is open (inside the portal's presence). */
const SheetContentInner = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ className, children, onOpenAutoFocus, onCloseAutoFocus, ...props }, ref) => {
  const focus = useReturnFocus(onOpenAutoFocus, onCloseAutoFocus);
  return (
    <DialogPrimitive.Content
      ref={ref}
      onOpenAutoFocus={focus.onOpenAutoFocus}
      onCloseAutoFocus={focus.onCloseAutoFocus}
      className={cn(
        'fixed inset-y-0 right-0 z-50 flex h-dvh w-full max-w-[28rem] flex-col border-l bg-background shadow-lg pb-[env(safe-area-inset-bottom)] print:hidden',
        'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right data-[state=open]:duration-300 data-[state=closed]:duration-200 motion-reduce:animate-none',
        className,
      )}
      {...props}
    >
      {children}
      <DialogCloseButton />
    </DialogPrimitive.Content>
  );
});
SheetContentInner.displayName = 'SheetContentInner';

export { Sheet, SheetContent, SheetTitle, SheetDescription };
