/**
 * Shared dialog and button primitives:
 * - Dialogs opened from state (no `<DialogTrigger>`) give the keyboard focus
 *   back to the element that opened them instead of dropping it on <body>
 *   (Escape, "×", a button that closes, AlertDialog actions).
 * - `hideClose` hides the "×".
 * - Button icons without their own size get 16 px, also lucide icons whose
 *   class names contain "h-" (`lucide-trash-2`).
 */
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Trash2 } from 'lucide-react';
import { Button, buttonVariants } from '@/components/primitives/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/primitives/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/primitives/drawer-impl';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/primitives/alert-dialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

afterEach(cleanup);

function StateDialog({ hideClose = false, onCloseAutoFocus }: { hideClose?: boolean; onCloseAutoFocus?: (event: Event) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Öffnen</button>
      <button type="button">Anderswo</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent hideClose={hideClose} onCloseAutoFocus={onCloseAutoFocus}>
          <DialogTitle>Titel</DialogTitle>
          <DialogDescription>Beschreibung</DialogDescription>
          <button type="button" onClick={() => setOpen(false)}>Fertig</button>
        </DialogContent>
      </Dialog>
    </>
  );
}

const openWithKeyboard = async (name: string) => {
  const opener = screen.getByRole('button', { name });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByRole('dialog');
  return opener;
};

describe('Dialog focus return', () => {
  it('returns the focus to the opener after Escape', async () => {
    render(<StateDialog />);
    const opener = await openWithKeyboard('Öffnen');
    await waitFor(() => expect(opener).not.toHaveFocus());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(opener).toHaveFocus();
  });

  it('returns the focus to the opener after a closing button inside the dialog', async () => {
    render(<StateDialog />);
    const opener = await openWithKeyboard('Öffnen');
    fireEvent.click(screen.getByRole('button', { name: 'Fertig' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(opener).toHaveFocus();
  });

  it('leaves the focus to a caller that prevents the default on close', async () => {
    render(
      <StateDialog
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          screen.getByRole('button', { name: 'Anderswo' }).focus();
        }}
      />,
    );
    await openWithKeyboard('Öffnen');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Anderswo' })).toHaveFocus();
  });

  it('does not fail when the opener is gone', async () => {
    function Vanishing() {
      const [open, setOpen] = useState(false);
      return (
        <>
          {!open && <button type="button" onClick={() => setOpen(true)}>Öffnen</button>}
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent>
              <DialogTitle>Titel</DialogTitle>
              <DialogDescription>Beschreibung</DialogDescription>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Vanishing />);
    await openWithKeyboard('Öffnen');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows the "×" unless hideClose is set', async () => {
    const { unmount } = render(<StateDialog />);
    await openWithKeyboard('Öffnen');
    expect(screen.getAllByRole('button').some((button) => button.textContent === 'dialog.close')).toBe(true);
    unmount();

    render(<StateDialog hideClose />);
    await openWithKeyboard('Öffnen');
    expect(screen.getAllByRole('button').some((button) => button.textContent === 'dialog.close')).toBe(false);
  });
});

describe('AlertDialog focus return', () => {
  function Confirm() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>Löschen …</button>
        <AlertDialog open={open} onOpenChange={setOpen}>
          <AlertDialogContent>
            <AlertDialogTitle>Wirklich?</AlertDialogTitle>
            <AlertDialogDescription>Beschreibung</AlertDialogDescription>
            <AlertDialogCancel>Abbrechen</AlertDialogCancel>
            <AlertDialogAction>Löschen</AlertDialogAction>
          </AlertDialogContent>
        </AlertDialog>
      </>
    );
  }

  it('returns the focus to the opener after cancelling or confirming', async () => {
    render(<Confirm />);
    let opener = screen.getByRole('button', { name: 'Löschen …' });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(await screen.findByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(opener).toHaveFocus();

    opener = screen.getByRole('button', { name: 'Löschen …' });
    fireEvent.click(opener);
    fireEvent.click(await screen.findByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(opener).toHaveFocus();
  });
});

describe('Drawer focus return (mobile variant of the dialogs)', () => {
  it('returns the focus to the opener after Escape', async () => {
    function StateDrawer() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Mit KI bearbeiten …</button>
          <Drawer open={open} onOpenChange={setOpen}>
            <DrawerContent>
              <DrawerTitle>Titel</DrawerTitle>
              <DrawerDescription>Beschreibung</DrawerDescription>
            </DrawerContent>
          </Drawer>
        </>
      );
    }
    render(<StateDrawer />);
    const opener = await openWithKeyboard('Mit KI bearbeiten …');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe('Button icon size', () => {
  /** The selector of the arbitrary variant as Tailwind compiles it ("_" is a space). */
  const iconSelector = (() => {
    const token = buttonVariants().split(' ').find((cls) => cls.startsWith('[&_svg:not('));
    if (!token) throw new Error('icon size class missing');
    return token.slice('[&_'.length, -']:size-4'.length).replace(/_/g, ' ');
  })();

  const svgWith = (className: string) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', className);
    return svg;
  };

  it('sizes lucide icons whose names contain "h-" or "size-", but not icons with their own size', () => {
    for (const className of ['lucide lucide-trash-2', 'lucide lucide-refresh-cw', 'lucide lucide-chevron-down', 'lucide lucide-a-size-x', '']) {
      expect(svgWith(className).matches(iconSelector), className).toBe(true);
    }
    for (const className of ['h-4 w-4', 'lucide lucide-trash-2 h-5 w-5', 'size-3', 'lucide size-6', 'lucide sm:h-4']) {
      expect(svgWith(className).matches(iconSelector), className).toBe(false);
    }
  });

  it('applies to a real Trash2 icon in a button', () => {
    render(
      <Button>
        <Trash2 aria-hidden="true" />
        Entfernen
      </Button>,
    );
    const svg = screen.getByRole('button', { name: 'Entfernen' }).querySelector('svg')!;
    expect(svg.getAttribute('class')).toContain('lucide-trash-2');
    expect(svg.matches(iconSelector)).toBe(true);
  });
});
