/**
 * useElementWidth — The rendered width of an element and the root font size
 * (1rem in px), kept current with a ResizeObserver while `enabled`.
 *
 * Role: lets a component pick a layout from its own measured width where CSS
 *       alone cannot (breakout rooms in „Breite Ansicht“: how many rooms
 *       stand side by side). The root font size is read with it, because
 *       rem-based thresholds follow the design's font scale; a font-scale
 *       change resizes the element too, so the observer catches both.
 *
 * Returns `{ px: 0 }` while disabled, before the first measurement and where
 * nothing can be measured (jsdom): callers fall back to their default layout.
 * Measured in a layout effect, so the first paint already uses the result.
 * Changing the layout from the width must not change the element's own width
 * (no feedback loop): only its children may resize.
 */
import { useLayoutEffect, useState, type RefObject } from 'react';

export interface ElementWidth {
  /** Border-box width in px (0 = not measured). */
  px: number;
  /** 1rem in px (16 unless the root font size differs). */
  remPx: number;
}

const DEFAULT_REM_PX = 16;
const UNMEASURED: ElementWidth = { px: 0, remPx: DEFAULT_REM_PX };

const rootRemPx = (): number => {
  const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(size) && size > 0 ? size : DEFAULT_REM_PX;
};

export function useElementWidth(ref: RefObject<HTMLElement | null>, enabled = true): ElementWidth {
  const [measured, setMeasured] = useState<ElementWidth>(UNMEASURED);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const read = () => {
      const px = Math.round(el.getBoundingClientRect().width);
      const remPx = rootRemPx();
      setMeasured((prev) => (prev.px === px && prev.remPx === remPx ? prev : { px, remPx }));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, enabled]);

  return enabled ? measured : UNMEASURED;
}
