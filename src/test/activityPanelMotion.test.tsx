/**
 * „N neue Einträge“ in the activity log: new entries arriving while the
 * reader is scrolled down show a pill; clicking it scrolls to the top –
 * smoothly, but instantly when the person prefers reduced motion (an explicit
 * `behavior: 'smooth'` would override the global CSS rule).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActivityEntry } from '@/lib/api/types';
import { ActivityPanel } from '@/modules/history/ActivityPanel';
import type { SessionHistory } from '@/modules/history/useSessionHistory';
import { createHistoryI18n, historyT } from './historyI18n';

const t = historyT(createHistoryI18n('de'));

const entry = (id: number): ActivityEntry => ({
  id,
  kind: 'edit',
  actor: { key: 'u:2', user: { id: 2, name: 'Erik Editor', avatarUrl: null }, via: 'web', app: null },
  startedAt: '2026-12-16T10:00:00Z',
  endedAt: '2026-12-16T10:00:00Z',
  changes: [{ type: 'item.title', itemId: `i${id}`, from: 'A', to: `B${id}` }],
  changeCount: 1,
});

const historyWith = (entries: ActivityEntry[]) => ({
  activity: {
    status: 'ready', entries, hasMore: false, loadingMore: false, moreFailed: false, actors: [], actor: null, since: null,
  },
  loadMoreActivity: vi.fn(async () => {}),
  setActor: vi.fn(),
  retryActivity: vi.fn(),
}) as unknown as SessionHistory;

const panel = (entries: ActivityEntry[]) => (
  <div role="tabpanel" data-testid="scroller">
    <ActivityPanel
      history={historyWith(entries)}
      t={t}
      locale="de-DE"
      now={Date.parse('2026-12-16T12:00:00Z')}
      currentUserId={1}
      hasItem={() => false}
      hasDay={() => false}
      hasVersion={() => false}
      onShowTarget={() => {}}
    />
  </div>
);

const mockReducedMotion = (reduce: boolean) => {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }) as MediaQueryList);
};

/** Scrolled down, then two new entries arrive; returns the scroller's scrollTo spy after a click on the pill. */
const clickNewEntries = () => {
  const { rerender } = render(panel([entry(3), entry(2), entry(1)]));
  const scroller = screen.getByTestId('scroller');
  scroller.scrollTop = 400;
  const scrollTo = vi.fn();
  scroller.scrollTo = scrollTo as unknown as typeof scroller.scrollTo;
  rerender(panel([entry(5), entry(4), entry(3), entry(2), entry(1)]));
  fireEvent.click(screen.getByRole('button', { name: /2 neue Einträge/ }));
  return scrollTo;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('„N neue Einträge“', () => {
  it('scrolls smoothly to the newest entries', () => {
    mockReducedMotion(false);
    expect(clickNewEntries()).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
  });

  it('jumps without animation when reduced motion is preferred', () => {
    mockReducedMotion(true);
    expect(clickNewEntries()).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });
});
