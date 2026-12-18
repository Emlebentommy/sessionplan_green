/**
 * useRovingFocus — one tab stop for a group of controls (roving tabindex).
 *
 * The tool bar and every list of a tool panel are one stop in the Tab order:
 * the arrow keys move between the items (↑/↓ in vertical lists and the
 * vertical bar, ←/→ in a horizontal bar), Home/End jump to the ends. In a
 * list, → moves from a row to its „…“ button (`secondarySelector`) and ←
 * back; Shift+F10 or the context-menu key on a row opens that menu.
 *
 * The tabindex is set on the DOM elements (items must not render their own
 * `tabIndex`): the item that last had the focus keeps 0, all others -1. A
 * hidden or disabled item is skipped.
 */
import { useCallback, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from 'react';

export interface RovingFocusOptions {
  orientation: 'vertical' | 'horizontal';
  /** The items that share the one tab stop. */
  itemSelector: string;
  /** A second control of an item's row, reached with → (vertical lists only), e.g. its „…“ button. */
  secondarySelector?: string;
  /** The row around an item and its secondary control (default: the item's parent element). */
  rowSelector?: string;
}

const isUsable = (element: HTMLElement): boolean =>
  !element.closest('[hidden]') && !(element as HTMLButtonElement).disabled && element.getAttribute('aria-disabled') !== 'true';

export const useRovingFocus = <T extends HTMLElement>({ orientation, itemSelector, secondarySelector, rowSelector }: RovingFocusOptions) => {
  const ref = useRef<T | null>(null);
  const currentRef = useRef<HTMLElement | null>(null);

  const items = useCallback((): HTMLElement[] => {
    const root = ref.current;
    if (!root) return [];
    return Array.from(root.querySelectorAll<HTMLElement>(itemSelector)).filter(isUsable);
  }, [itemSelector]);

  const rowOf = useCallback((element: HTMLElement): HTMLElement | null =>
    (rowSelector ? element.closest<HTMLElement>(rowSelector) : element.parentElement), [rowSelector]);

  const secondaryOf = useCallback((item: HTMLElement): HTMLElement | null => {
    if (!secondarySelector) return null;
    const row = rowOf(item);
    const secondary = row?.querySelector<HTMLElement>(secondarySelector) ?? null;
    return secondary && isUsable(secondary) ? secondary : null;
  }, [secondarySelector, rowOf]);

  const itemOfSecondary = useCallback((secondary: HTMLElement): HTMLElement | null => {
    const row = rowOf(secondary);
    const item = row?.querySelector<HTMLElement>(itemSelector) ?? null;
    return item && isUsable(item) ? item : null;
  }, [itemSelector, rowOf]);

  const sync = useCallback(() => {
    const root = ref.current;
    if (!root) return;
    const list = items();
    let current = currentRef.current;
    if (!current || !list.includes(current)) current = list.find((element) => element.tabIndex === 0) ?? list[0] ?? null;
    for (const element of list) element.tabIndex = element === current ? 0 : -1;
    if (secondarySelector) {
      root.querySelectorAll<HTMLElement>(secondarySelector).forEach((element) => {
        element.tabIndex = -1;
      });
    }
    currentRef.current = current;
  }, [items, secondarySelector]);

  // After every render: rows come and go with the plan.
  useLayoutEffect(() => {
    sync();
  });

  const focusItem = useCallback((item: HTMLElement | null | undefined) => {
    if (!item) return;
    currentRef.current = item;
    sync();
    item.focus();
  }, [sync]);

  const onFocus = useCallback((event: FocusEvent<T>) => {
    const target = event.target as HTMLElement;
    if (target.matches(itemSelector)) {
      currentRef.current = target;
      sync();
    } else if (secondarySelector && target.matches(secondarySelector)) {
      const item = itemOfSecondary(target);
      if (item) {
        currentRef.current = item;
        sync();
      }
    }
  }, [itemSelector, secondarySelector, itemOfSecondary, sync]);

  const onKeyDown = useCallback((event: KeyboardEvent<T>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement;
    const onSecondary = !!secondarySelector && target.matches(secondarySelector);
    const item = target.matches(itemSelector) ? target : onSecondary ? itemOfSecondary(target) : null;
    if (!item) return;
    const list = items();
    const index = list.indexOf(item);
    if (index === -1) return;

    const next = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
    const previous = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
    const move = (to: HTMLElement | undefined) => {
      event.preventDefault();
      focusItem(to);
    };
    if (event.shiftKey) {
      if (event.key === 'F10' && !onSecondary) {
        const secondary = secondaryOf(item);
        if (!secondary) return;
        event.preventDefault();
        secondary.focus();
        secondary.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      }
      return;
    }
    switch (event.key) {
      case next:
        move(list[Math.min(list.length - 1, index + 1)]);
        return;
      case previous:
        move(list[Math.max(0, index - 1)]);
        return;
      case 'Home':
        move(list[0]);
        return;
      case 'End':
        move(list[list.length - 1]);
        return;
      default:
        break;
    }
    if (orientation !== 'vertical') return;
    if (event.key === 'ArrowRight' && !onSecondary) {
      const secondary = secondaryOf(item);
      if (!secondary) return;
      event.preventDefault();
      secondary.focus();
      return;
    }
    if (event.key === 'ArrowLeft' && onSecondary) {
      event.preventDefault();
      item.focus();
      return;
    }
    if (event.key === 'ContextMenu' && !onSecondary) {
      const secondary = secondaryOf(item);
      if (!secondary) return;
      event.preventDefault();
      secondary.focus();
      secondary.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    }
  }, [orientation, itemSelector, secondarySelector, itemOfSecondary, secondaryOf, items, focusItem]);

  /** Makes `element` the list's tab stop (e.g. a row that a menu just moved or a new row). */
  const setCurrent = useCallback((element: HTMLElement | null) => {
    currentRef.current = element;
    sync();
  }, [sync]);

  return { ref, onKeyDown, onFocus, setCurrent, focusItem };
};
