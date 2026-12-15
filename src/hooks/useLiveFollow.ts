/**
 * useLiveFollow — Keeps the running step in view while Live Mode runs.
 *
 * Role: With "follow" on, a new current step scrolls its card to the middle
 *       of the screen, and the live day's tab is selected. Scrolling by hand
 *       (wheel, touch) pauses this for a moment; picking another day turns
 *       it off. "Back to the current position" turns it on again and scrolls
 *       right away. On by default for people who follow (view, public link),
 *       off for those who edit, so following never fights with editing.
 * Used by: WorkshopPlanner
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { LIVE_FOLLOW_PAUSE_MS } from '@/lib/timing';

interface UseLiveFollowArgs {
  active: boolean;
  defaultFollow: boolean;
  /** Item id of the running step (or the one the run waits for). */
  currentItemId: string | null;
  liveDayId: string;
  activeDayId: string;
  selectDay: (dayId: string) => void;
}

const cardOf = (itemId: string): HTMLElement | null => {
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(itemId) : itemId.replace(/["\\]/g, '\\$&');
  return document.querySelector<HTMLElement>(`[data-item-id="${escaped}"], [data-live-anchor="${escaped}"]`);
};

const prefersReducedMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useLiveFollow({ active, defaultFollow, currentItemId, liveDayId, activeDayId, selectDay }: UseLiveFollowArgs) {
  const [follow, setFollow] = useState(defaultFollow);
  const pausedUntil = useRef(0);
  const ownDaySwitch = useRef<string | null>(null);

  const reveal = useCallback(() => {
    if (!currentItemId) return;
    if (liveDayId !== activeDayId) {
      ownDaySwitch.current = liveDayId;
      selectDay(liveDayId);
    }
    // After the day (and its cards) rendered.
    window.setTimeout(() => {
      cardOf(currentItemId)?.scrollIntoView?.({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }, 50);
  }, [currentItemId, liveDayId, activeDayId, selectDay]);

  // Scrolling by hand pauses following.
  useEffect(() => {
    if (!active || !follow) return;
    const pause = () => {
      pausedUntil.current = Date.now() + LIVE_FOLLOW_PAUSE_MS;
    };
    window.addEventListener('wheel', pause, { passive: true });
    window.addEventListener('touchmove', pause, { passive: true });
    return () => {
      window.removeEventListener('wheel', pause);
      window.removeEventListener('touchmove', pause);
    };
  }, [active, follow]);

  // Another day picked by hand: stop following.
  useEffect(() => {
    if (ownDaySwitch.current === activeDayId) {
      ownDaySwitch.current = null;
      return;
    }
    if (active && activeDayId !== liveDayId) setFollow(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDayId]);

  const revealRef = useRef(reveal);
  revealRef.current = reveal;
  useEffect(() => {
    if (!active || !follow || !currentItemId) return;
    if (Date.now() < pausedUntil.current) return;
    revealRef.current();
  }, [active, follow, currentItemId]);

  const backToCurrent = useCallback(() => {
    pausedUntil.current = 0;
    setFollow(true);
    reveal();
  }, [reveal]);

  return { follow, setFollow, backToCurrent };
}
