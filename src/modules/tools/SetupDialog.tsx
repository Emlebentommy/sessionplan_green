/**
 * SetupDialog — „Session einrichten“ below lg (SIDEBAR_SPEC §5.3): a
 * full-screen dialog with the setup panel (its title row carries the back
 * link of a detail view and „Fertig“), content at most 560 px wide.
 * Escape goes back from a detail view to the list, else it closes the
 * dialog (§7.6 rule 5); closing returns the focus to the „Einrichten“ tool
 * button. It sizes against the visual viewport while the on-screen
 * keyboard is up (`--planner-vvh`), so the footer stays above it.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Dialog, DialogPortal, DialogTitle } from '@/components/primitives/dialog';

interface SetupDialogProps {
  open: boolean;
  /** Closing (Escape on the list, „Fertig“, ✕). */
  onClose: () => void;
  /** A detail view is open: Escape goes back to the list instead of closing. */
  hasView: boolean;
  onBackToList: () => void;
  children: ReactNode;
}

export const SetupDialog = ({ open, onClose, hasView, onBackToList, children }: SetupDialogProps) => {
  const { t } = useTranslation('common');
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogPortal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40 print:hidden" />
        <DialogPrimitive.Content
          data-setup-dialog=""
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (!hasView) return;
            // Rule 5: a detail view goes back to its list; the dialog stays.
            event.preventDefault();
            onBackToList();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            document.querySelector<HTMLElement>('[data-planner-tool="setup"]')?.focus();
          }}
          className="tools-setup-dialog fixed inset-x-0 top-0 z-50 flex h-[var(--planner-vvh,100dvh)] flex-col bg-card print:hidden"
        >
          <DialogTitle className="sr-only">{t('tools.setup.name')}</DialogTitle>
          <div className="mx-auto flex min-h-0 w-full max-w-[560px] flex-1 flex-col pb-[env(safe-area-inset-bottom)]">
            {children}
          </div>
        </DialogPrimitive.Content>
      </DialogPortal>
    </Dialog>
  );
};
