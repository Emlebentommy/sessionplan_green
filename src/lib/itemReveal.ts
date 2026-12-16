/**
 * itemReveal — „Im Plan zeigen“ from the activity log: brings an item into
 * view, expands the collapsed groups and breakouts around it, flashes an
 * outline and (not on touch) puts the focus into its title.
 *
 * A tiny pub/sub store like hoverHighlight: the containers on the path
 * subscribe through {@link useRevealExpand} and expand when asked. The DOM
 * part waits a few frames for the card (a day switch or an expanding group
 * renders it first).
 */
import { useEffect } from 'react';
import { isTouchDevice } from '@/lib/domUtils';
import type { WorkshopItem } from '@/types/workshop';

/** How long the outline shows (the class is removed afterwards; CSS animates it). */
export const REVEAL_FLASH_MS = 2_400;
export const REVEAL_FLASH_CLASS = 'item-reveal-flash';
/** Frames to wait for the card to render. */
const REVEAL_MAX_FRAMES = 10;

type Listener = (containerIds: ReadonlySet<string>) => void;
const listeners = new Set<Listener>();

/** Asks these containers (groups, breakouts) to expand. */
export const requestExpand = (containerIds: Iterable<string>): void => {
  const ids = new Set(containerIds);
  if (ids.size === 0) return;
  listeners.forEach((listener) => listener(ids));
};

/** Expands the container `itemId` (with `setExpanded`) when a reveal needs it open. */
export function useRevealExpand(itemId: string, setExpanded: (expanded: boolean) => void): void {
  useEffect(() => {
    const listener: Listener = (ids) => {
      if (ids.has(itemId)) setExpanded(true);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [itemId, setExpanded]);
}

/** Ids of the containers around `itemId` (outermost first); null when it is not in `items`. */
export const findAncestorIds = (items: readonly WorkshopItem[], itemId: string): string[] | null => {
  for (const item of items) {
    if (item.id === itemId) return [];
    if (item.children?.length) {
      const inner = findAncestorIds(item.children, itemId);
      if (inner) return [item.id, ...inner];
    }
  }
  return null;
};

const escapeId = (id: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&'));

/** The card of an item in the planner (or its Live Mode anchor). */
export const findItemElement = (itemId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-item-id="${escapeId(itemId)}"], [data-live-anchor="${escapeId(itemId)}"]`);

export const prefersReducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const flashTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** Scrolls to the item, flashes it and focuses its title (without selecting it); not on touch. */
const showElement = (element: HTMLElement, itemId: string) => {
  element.scrollIntoView?.({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  element.classList.remove(REVEAL_FLASH_CLASS);
  // Restart the animation when the same item is shown twice in a row.
  void element.offsetWidth;
  element.classList.add(REVEAL_FLASH_CLASS);
  const previous = flashTimers.get(element);
  if (previous) clearTimeout(previous);
  flashTimers.set(element, setTimeout(() => element.classList.remove(REVEAL_FLASH_CLASS), REVEAL_FLASH_MS));
  if (isTouchDevice()) return;
  const title = document.querySelector<HTMLElement>(`[data-block-title-input][data-block-id="${escapeId(itemId)}"]`);
  if (title) {
    title.focus({ preventScroll: true });
    return;
  }
  if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '-1');
  element.focus({ preventScroll: true });
};

/**
 * Shows an item: expands `ancestorIds`, then waits up to a few frames for
 * its card. When it never appears, the nearest rendered container is shown
 * instead. Resolves with the element that was shown, or null.
 */
export const revealItemInDom = (itemId: string, ancestorIds: readonly string[] = []): Promise<HTMLElement | null> => {
  requestExpand(ancestorIds);
  return new Promise((resolve) => {
    let frames = 0;
    const attempt = () => {
      const element = findItemElement(itemId);
      if (element) {
        showElement(element, itemId);
        resolve(element);
        return;
      }
      frames += 1;
      if (frames < REVEAL_MAX_FRAMES) {
        requestAnimationFrame(attempt);
        return;
      }
      const fallbackId = [...ancestorIds].reverse().find((id) => findItemElement(id));
      const fallback = fallbackId ? findItemElement(fallbackId) : null;
      if (fallback && fallbackId) showElement(fallback, fallbackId);
      resolve(fallback);
    };
    requestAnimationFrame(attempt);
  });
};
