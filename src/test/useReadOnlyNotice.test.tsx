/**
 * useReadOnlyNotice — the read-only notice collapses after 8 s of readable
 * time (paused while hovered, focused, hidden or out of view), on the first
 * interaction elsewhere, or with its X; any collapse is remembered per link.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  READ_ONLY_NOTICE_AUTO_COLLAPSE_MS,
  READ_ONLY_NOTICE_LISTEN_DELAY_MS,
  READ_ONLY_NOTICE_PULSE_MS,
  useReadOnlyNotice,
} from '@/hooks/useReadOnlyNotice';
import { isNoticeSeen, markNoticeSeen } from '@/lib/readOnlyNoticeStore';

const KEY = 'p:abc';

const Harness = ({ storageKey = KEY }: { storageKey?: string | null }) => {
  const chromeRef = useRef<HTMLDivElement | null>(null);
  const notice = useReadOnlyNotice({ storageKey, chromeRef });
  return (
    <div>
      <div ref={chromeRef} data-testid="chrome">
        <button type="button" data-readonly-info>badge</button>
      </div>
      <button type="button">outside</button>
      <input aria-label="field" />
      {notice.rendered && (
        <div ref={notice.ref} data-testid="notice" onTransitionEnd={notice.onTransitionEnd}>
          <button type="button" onClick={notice.dismiss}>close</button>
        </div>
      )}
      <output data-testid="state">
        {notice.expanded ? 'expanded' : 'collapsed'}
        {notice.justCollapsed ? ' pulse' : ''}
      </output>
    </div>
  );
};

/** Like the Ablauf view in Live Mode before the fix: a sticky strip that comes after the notice. */
const HarnessChromeBelow = () => {
  const chromeRef = useRef<HTMLDivElement | null>(null);
  const notice = useReadOnlyNotice({ storageKey: KEY, chromeRef });
  return (
    <div>
      <button type="button" data-readonly-info>badge</button>
      {notice.rendered && <div ref={notice.ref} data-testid="notice" />}
      <div ref={chromeRef} data-testid="chrome">strip</div>
      <output data-testid="state">{notice.expanded ? 'expanded' : 'collapsed'}</output>
    </div>
  );
};

const state = () => screen.getByTestId('state').textContent;
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const listen = () => advance(READ_ONLY_NOTICE_LISTEN_DELAY_MS);

let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('useReadOnlyNotice timer', () => {
  it('collapses after 8 s and remembers that for the link', () => {
    render(<Harness />);
    expect(state()).toBe('expanded');

    advance(READ_ONLY_NOTICE_AUTO_COLLAPSE_MS - 1);
    expect(state()).toBe('expanded');
    expect(isNoticeSeen(KEY)).toBe(false);

    advance(1);
    expect(state()).toBe('collapsed pulse');
    expect(isNoticeSeen(KEY)).toBe(true);

    // The collapse animates, then the notice leaves the DOM (no transitionend in jsdom).
    expect(screen.getByTestId('notice')).toBeInTheDocument();
    advance(400);
    expect(screen.queryByTestId('notice')).toBeNull();

    advance(READ_ONLY_NOTICE_PULSE_MS);
    expect(state()).toBe('collapsed');
  });

  it('leaves the DOM when its collapse transition ends', () => {
    render(<Harness />);
    advance(READ_ONLY_NOTICE_AUTO_COLLAPSE_MS);
    fireEvent.transitionEnd(screen.getByTestId('notice'));
    expect(screen.queryByTestId('notice')).toBeNull();
  });

  it('pauses while hovered and resumes after the pointer left', () => {
    render(<Harness />);
    advance(5000);
    fireEvent.pointerEnter(screen.getByTestId('notice'));
    advance(20_000);
    expect(state()).toBe('expanded');

    fireEvent.pointerLeave(screen.getByTestId('notice'));
    advance(2999);
    expect(state()).toBe('expanded');
    advance(1);
    expect(state()).toBe('collapsed pulse');
  });

  it('pauses while the focus is inside', () => {
    render(<Harness />);
    act(() => screen.getByRole('button', { name: 'close' }).focus());
    advance(20_000);
    expect(state()).toBe('expanded');

    act(() => screen.getByRole('button', { name: 'close' }).blur());
    advance(READ_ONLY_NOTICE_AUTO_COLLAPSE_MS);
    expect(state()).toBe('collapsed pulse');
  });

  it('does not count while the tab is hidden', () => {
    visibility = 'hidden';
    render(<Harness />);
    advance(30_000);
    expect(state()).toBe('expanded');

    visibility = 'visible';
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    advance(READ_ONLY_NOTICE_AUTO_COLLAPSE_MS - 1);
    expect(state()).toBe('expanded');
    advance(1);
    expect(state()).toBe('collapsed pulse');
  });

  it('only counts while at least half of it is in view below the chrome', () => {
    let callback: IntersectionObserverCallback = () => {};
    const options: IntersectionObserverInit[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: IntersectionObserverCallback, init: IntersectionObserverInit) {
        callback = cb;
        options.push(init);
      }
      observe() {}
      disconnect() {}
    });
    vi.stubGlobal('scrollBy', vi.fn());
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 120, height: 120 } as DOMRect);
    render(<Harness />);
    expect(options[0].rootMargin).toBe('-120px 0px 0px 0px');
    const report = (ratio: number) => act(() => {
      callback([{ isIntersecting: ratio > 0, intersectionRatio: ratio } as IntersectionObserverEntry], {} as IntersectionObserver);
    });

    report(0.4);
    advance(30_000);
    expect(state()).toBe('expanded');

    report(1);
    advance(READ_ONLY_NOTICE_AUTO_COLLAPSE_MS);
    expect(state()).toContain('collapsed');
  });

  it('does not count a sticky strip that comes after the notice as covering it', () => {
    let callback: IntersectionObserverCallback = () => {};
    const options: IntersectionObserverInit[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: IntersectionObserverCallback, init: IntersectionObserverInit) {
        callback = cb;
        options.push(init);
      }
      observe() {}
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 291, height: 195 } as DOMRect);
    render(<HarnessChromeBelow />);
    expect(options[0].rootMargin).toBe('0px 0px 0px 0px');
    act(() => {
      callback([{ isIntersecting: true, intersectionRatio: 1 } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    advance(READ_ONLY_NOTICE_AUTO_COLLAPSE_MS);
    expect(state()).toBe('collapsed');
  });

  it('works without IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<Harness />);
    advance(READ_ONLY_NOTICE_AUTO_COLLAPSE_MS);
    expect(state()).toContain('collapsed');
  });
});

describe('useReadOnlyNotice interaction', () => {
  it.each([
    ['a pointerdown outside', () => fireEvent.pointerDown(screen.getByRole('button', { name: 'outside' }))],
    ['wheel', () => fireEvent.wheel(window)],
    ['touchmove', () => fireEvent.touchMove(document.body)],
    ['PageDown', () => fireEvent.keyDown(document.body, { key: 'PageDown' })],
    ['a key press elsewhere', () => fireEvent.keyDown(document.body, { key: 'ArrowRight' })],
  ])('collapses on %s', (_name, interact) => {
    render(<Harness />);
    listen();
    act(() => { interact(); });
    expect(state()).toBe('collapsed pulse');
    expect(isNoticeSeen(KEY)).toBe(true);
  });

  it.each([
    ['a pointerdown inside', () => fireEvent.pointerDown(screen.getByRole('button', { name: 'close' }))],
    ['a scroll event', () => fireEvent.scroll(window)],
    ['Tab', () => fireEvent.keyDown(document.body, { key: 'Tab' })],
    ['a modifier', () => fireEvent.keyDown(document.body, { key: 'Alt', altKey: true })],
    ['a shortcut with Ctrl', () => fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true })],
    ['typing in a text field', () => fireEvent.keyDown(screen.getByLabelText('field'), { key: 'a' })],
  ])('stays on %s', (_name, interact) => {
    render(<Harness />);
    listen();
    act(() => { interact(); });
    expect(state()).toBe('expanded');
  });

  it('stays on a key press while the focus is inside', () => {
    render(<Harness />);
    listen();
    const close = screen.getByRole('button', { name: 'close' });
    act(() => close.focus());
    fireEvent.keyDown(close, { key: 'Enter' });
    expect(state()).toBe('expanded');
  });

  it('ignores the gesture that opened the page', () => {
    render(<Harness />);
    advance(READ_ONLY_NOTICE_LISTEN_DELAY_MS - 1);
    fireEvent.pointerDown(screen.getByRole('button', { name: 'outside' }));
    expect(state()).toBe('expanded');
  });
});

describe('useReadOnlyNotice dismiss and memory', () => {
  it('the X collapses it, remembers it and moves the focus to the badge', () => {
    render(<Harness />);
    const close = screen.getByRole('button', { name: 'close' });
    act(() => close.focus());
    fireEvent.click(close);

    expect(state()).toBe('collapsed');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'badge' }));
    expect(isNoticeSeen(KEY)).toBe(true);
  });

  it('starts collapsed for a link collapsed before, expanded for another', () => {
    markNoticeSeen(KEY);
    const { unmount } = render(<Harness />);
    expect(state()).toBe('collapsed');
    expect(screen.queryByTestId('notice')).toBeNull();
    unmount();

    render(<Harness storageKey="p:other" />);
    expect(state()).toBe('expanded');
  });

  it('shows nothing and listens to nothing without a key', () => {
    const add = vi.spyOn(window, 'addEventListener');
    render(<Harness storageKey={null} />);
    advance(30_000);
    expect(state()).toBe('collapsed');
    expect(screen.queryByTestId('notice')).toBeNull();
    expect(add.mock.calls.filter(([type]) => ['pointerdown', 'wheel', 'touchmove', 'keydown'].includes(type))).toHaveLength(0);
  });

  it('collapses for this visit when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    render(<Harness />);
    listen();
    fireEvent.wheel(window);
    expect(state()).toBe('collapsed pulse');
  });

  it('goes at once and keeps the content in place when it is already under the chrome', () => {
    const scrollBy = vi.fn();
    vi.stubGlobal('scrollBy', scrollBy);
    render(<Harness />);
    vi.spyOn(screen.getByTestId('chrome'), 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 140, height: 140 } as DOMRect);
    vi.spyOn(screen.getByTestId('notice'), 'getBoundingClientRect').mockReturnValue({ top: -10, bottom: 130, height: 140 } as DOMRect);

    advance(READ_ONLY_NOTICE_AUTO_COLLAPSE_MS);
    expect(screen.queryByTestId('notice')).toBeNull();
    expect(scrollBy).toHaveBeenCalledWith(0, -140);
  });
});
