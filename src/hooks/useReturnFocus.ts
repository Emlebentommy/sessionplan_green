import { useRef } from 'react';

/**
 * Remembers the element that had the focus when a Radix dialog opened and
 * gives it the focus back on close. Radix only returns the focus to a
 * `<DialogTrigger>`; most dialogs here are opened from state (a button with
 * onClick, a menu item), so the focus would otherwise land on <body>. If the
 * element is gone or disabled, Radix's default (the trigger, if any) applies.
 * The caller's own handlers run first; one that calls `preventDefault()` on
 * close takes over.
 *
 * Use it in a component that mounts with the dialog content (inside the portal).
 */
export function useReturnFocus(
  onOpenAutoFocus?: (event: Event) => void,
  onCloseAutoFocus?: (event: Event) => void,
) {
  const openerRef = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      const active = document.activeElement;
      openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      const opener = openerRef.current;
      openerRef.current = null;
      if (event.defaultPrevented || !opener || !opener.isConnected || opener.matches(':disabled')) return;
      event.preventDefault();
      opener.focus();
    },
  };
}
