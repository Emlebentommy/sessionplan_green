/**
 * appendedItem — the feedback for an item appended from „Hinzufügen“
 * (SIDEBAR_SPEC §3.4): the new card scrolls into the visible plan (above the
 * bottom bar and a dock) and shows a ring for a moment.
 */
import { findItemElement, prefersReducedMotion } from '@/lib/itemReveal';

/** How long an appended card shows its ring. */
export const APPENDED_RING_MS = 1500;
export const APPENDED_CLASS = 'tools-appended';

/** Scrolls an appended card into the visible plan (above bar and dock) and rings it for a moment. */
export const showAppendedItem = (itemId: string): void => {
  let frames = 0;
  const attempt = () => {
    const element = findItemElement(itemId);
    if (!element) {
      frames += 1;
      if (frames < 10) window.requestAnimationFrame(attempt);
      return;
    }
    element.scrollIntoView?.({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    element.classList.remove(APPENDED_CLASS);
    void element.offsetWidth;
    element.classList.add(APPENDED_CLASS);
    window.setTimeout(() => element.classList.remove(APPENDED_CLASS), APPENDED_RING_MS);
  };
  window.requestAnimationFrame(attempt);
};
