/**
 * useReadOnlyNotice — State of the explanatory notice of a read-only view
 * ("Öffentliche Ansicht.", "Nur ansehen.", "Snapshot.", the Ablauf-Link …).
 *
 * The notice explains once and then gets out of the way:
 * - it starts expanded, unless it was collapsed on this device before
 *   (per link, `readOnlyNoticeStore`);
 * - the X collapses it and moves the focus to the "Nur lesen" badge, whose
 *   (i) popover keeps the same text and action;
 * - it collapses by itself after 8 s that it was visible (at least half of it
 *   in view, below `chromeRef`), not hovered and not focused, in a visible tab;
 *   hovering or focusing it pauses that time;
 * - it collapses on the first interaction elsewhere: a pointerdown outside it,
 *   wheel, touchmove, or a key press (not Tab, Escape or a modifier, not while
 *   the focus is in it or in a text field). Scroll events do not count, so
 *   programmatic scrolling (Live follow, the day-switch jump) does not either.
 * Any collapse is remembered for this link. When the notice already sits under
 * the sticky chrome (e.g. Live follow scrolled the page), it goes at once and
 * the page scrolls up by its height, so the content being read does not jump.
 *
 * Tests: `userEvent` dispatches pointerdown and collapses the notice;
 * `fireEvent.click` does not.
 * Used by: WorkshopPlanner (and the Ablauf-Link view)
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type TransitionEvent } from 'react';
import { isNoticeSeen, markNoticeSeen } from '@/lib/readOnlyNoticeStore';

export const READ_ONLY_NOTICE_AUTO_COLLAPSE_MS = 8000;
/** Interaction listeners start late, so the gesture that opened the page does not count. */
export const READ_ONLY_NOTICE_LISTEN_DELAY_MS = 300;
/** How long the badge's (i) draws attention after the notice collapsed by itself. */
export const READ_ONLY_NOTICE_PULSE_MS = 1600;
/** Fallback for a collapse transition that never reports its end. */
const COLLAPSE_TRANSITION_FALLBACK_MS = 400;

export type ReadOnlyNoticeCollapseReason = 'dismiss' | 'timer' | 'interaction';

export interface UseReadOnlyNoticeOptions {
  /**
   * Identifies the notice per link (`noticeKeyOf`, `tokenNoticeKey`). null while
   * there is no notice to show: loading, an error, an alert banner instead, an editable plan.
   */
  storageKey: string | null;
  /**
   * The sticky chrome above the notice: the notice counts as visible only
   * below it. A chrome after the notice in the page does not count.
   */
  chromeRef?: RefObject<HTMLElement | null>;
  /** Receives the focus after the X; default: the first `[data-readonly-info]` badge. */
  getFocusTarget?: () => HTMLElement | null;
}

export interface ReadOnlyNoticeState {
  /** The notice is shown. */
  expanded: boolean;
  /** The notice is in the DOM: expanded, or while its collapse animates. */
  rendered: boolean;
  /** Attach to the notice's outer element. */
  ref: (node: HTMLDivElement | null) => void;
  /** Collapses the notice (and remembers that for this link). */
  collapse: (reason: ReadOnlyNoticeCollapseReason) => void;
  /** The X: collapses and moves the focus to the badge. */
  dismiss: () => void;
  /** True for a moment after a collapse by time or interaction: the badge can draw attention. */
  justCollapsed: boolean;
  /** Attach to the outer element: unmounts the notice when its collapse transition ends. */
  onTransitionEnd: (event: TransitionEvent<HTMLElement>) => void;
}

const IGNORED_KEYS = new Set(['Tab', 'Escape', 'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'CapsLock', 'Fn', 'NumLock', 'Dead', 'Unidentified']);

const isTextField = (target: EventTarget | null): boolean =>
  target instanceof Element && !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');

const prefersReducedMotion = (): boolean => {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

const defaultFocusTarget = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-readonly-info]');

/**
 * How much of the top of the viewport the sticky chrome covers for the
 * notice: its bottom edge, but nothing when it comes after the notice in the
 * page (e.g. a strip below it), which then never hides it while it is read.
 */
const chromeCover = (chrome: HTMLElement | null | undefined, notice: HTMLElement | null): number => {
  if (!chrome) return 0;
  if (notice && chrome.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_PRECEDING) return 0;
  return Math.max(0, chrome.getBoundingClientRect().bottom);
};

export function useReadOnlyNotice({ storageKey, chromeRef, getFocusTarget }: UseReadOnlyNoticeOptions): ReadOnlyNoticeState {
  // Collapsed during this visit (also when storage is unavailable).
  const [collapsedKey, setCollapsedKey] = useState<string | null>(null);
  // Read once per key: collapsing later is tracked in state, not by reading storage again.
  const seenBefore = useMemo(() => storageKey !== null && isNoticeSeen(storageKey), [storageKey]);
  const expanded = storageKey !== null && !seenBefore && collapsedKey !== storageKey;
  const [closing, setClosing] = useState(false);
  const [justCollapsed, setJustCollapsed] = useState(false);
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const compensateRef = useRef(0);
  const rendered = expanded || closing;

  const ref = useCallback((element: HTMLDivElement | null) => {
    nodeRef.current = element;
    setNode(element);
  }, []);

  const collapse = useCallback((reason: ReadOnlyNoticeCollapseReason) => {
    if (!expanded || storageKey === null) return;
    const wrapper = nodeRef.current;
    let animate = !!wrapper && !prefersReducedMotion();
    if (wrapper) {
      const rect = wrapper.getBoundingClientRect();
      const chromeBottom = chromeCover(chromeRef?.current, wrapper);
      if (rect.height > 0 && rect.bottom <= chromeBottom) {
        // Out of view already: no animation, and the content below must not jump up.
        animate = false;
        compensateRef.current = rect.height;
      }
    }
    if (reason === 'dismiss') {
      // Before the notice goes, so the focus never falls to the page.
      (getFocusTarget ?? defaultFocusTarget)()?.focus();
    }
    markNoticeSeen(storageKey);
    setCollapsedKey(storageKey);
    setClosing(animate);
    setJustCollapsed(reason !== 'dismiss');
  }, [expanded, storageKey, chromeRef, getFocusTarget]);

  const collapseRef = useRef(collapse);
  collapseRef.current = collapse;

  const dismiss = useCallback(() => collapseRef.current('dismiss'), []);

  const onTransitionEnd = useCallback((event: TransitionEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) setClosing(false);
  }, []);

  // A transition that never ends (hidden tab, no layout) must not keep the notice around.
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => setClosing(false), COLLAPSE_TRANSITION_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [closing]);

  useLayoutEffect(() => {
    if (rendered || compensateRef.current <= 0) return;
    const height = compensateRef.current;
    compensateRef.current = 0;
    window.scrollBy(0, -height);
  }, [rendered]);

  useEffect(() => {
    if (!justCollapsed) return;
    const timer = setTimeout(() => setJustCollapsed(false), READ_ONLY_NOTICE_PULSE_MS);
    return () => clearTimeout(timer);
  }, [justCollapsed]);

  // The 8 seconds: they only count while the notice can be read.
  useEffect(() => {
    if (!expanded || !node) return;
    let remaining = READ_ONLY_NOTICE_AUTO_COLLAPSE_MS;
    let startedAt: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hovered = false;
    let focused = node.contains(document.activeElement);
    let inView = true;

    const update = () => {
      const counting = document.visibilityState === 'visible' && inView && !hovered && !focused;
      if (counting && startedAt === null) {
        startedAt = Date.now();
        timer = setTimeout(() => collapseRef.current('timer'), remaining);
      } else if (!counting && startedAt !== null) {
        remaining = Math.max(0, remaining - (Date.now() - startedAt));
        startedAt = null;
        clearTimeout(timer);
      }
    };
    const onEnter = () => { hovered = true; update(); };
    const onLeave = () => { hovered = false; update(); };
    const onFocusIn = () => { focused = true; update(); };
    const onFocusOut = (event: FocusEvent) => {
      focused = event.relatedTarget instanceof Node && node.contains(event.relatedTarget);
      update();
    };

    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      const chromeBottom = Math.round(chromeCover(chromeRef?.current, node));
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[entries.length - 1];
          if (!entry) return;
          inView = entry.isIntersecting && entry.intersectionRatio >= 0.5;
          update();
        },
        { threshold: [0, 0.5, 1], rootMargin: `${chromeBottom > 0 ? `-${chromeBottom}` : 0}px 0px 0px 0px` },
      );
      observer.observe(node);
    }

    document.addEventListener('visibilitychange', update);
    node.addEventListener('pointerenter', onEnter);
    node.addEventListener('pointerleave', onLeave);
    node.addEventListener('focusin', onFocusIn);
    node.addEventListener('focusout', onFocusOut);
    update();
    return () => {
      clearTimeout(timer);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', update);
      node.removeEventListener('pointerenter', onEnter);
      node.removeEventListener('pointerleave', onLeave);
      node.removeEventListener('focusin', onFocusIn);
      node.removeEventListener('focusout', onFocusOut);
    };
  }, [expanded, node, chromeRef]);

  // The first interaction elsewhere on the page.
  useEffect(() => {
    if (!expanded) return;
    const inNotice = (target: EventTarget | null) => target instanceof Node && !!nodeRef.current?.contains(target);
    const onPointerDown = (event: PointerEvent) => {
      if (!inNotice(event.target)) collapseRef.current('interaction');
    };
    const onScrollGesture = () => collapseRef.current('interaction');
    const onKeyDown = (event: KeyboardEvent) => {
      if (IGNORED_KEYS.has(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (inNotice(document.activeElement) || isTextField(event.target)) return;
      collapseRef.current('interaction');
    };
    const options: AddEventListenerOptions = { capture: true, passive: true };
    let listening = false;
    const start = setTimeout(() => {
      listening = true;
      window.addEventListener('pointerdown', onPointerDown, options);
      window.addEventListener('wheel', onScrollGesture, options);
      window.addEventListener('touchmove', onScrollGesture, options);
      window.addEventListener('keydown', onKeyDown, options);
    }, READ_ONLY_NOTICE_LISTEN_DELAY_MS);
    return () => {
      clearTimeout(start);
      if (!listening) return;
      window.removeEventListener('pointerdown', onPointerDown, options);
      window.removeEventListener('wheel', onScrollGesture, options);
      window.removeEventListener('touchmove', onScrollGesture, options);
      window.removeEventListener('keydown', onKeyDown, options);
    };
  }, [expanded]);

  return { expanded, rendered, ref, collapse, dismiss, justCollapsed, onTransitionEnd };
}
