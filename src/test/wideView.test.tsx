/**
 * „Breite Ansicht“ in the real planner (fake API): an editor switches it in
 * „Einstellungen“ → „Diese Session“; it is stored in the session data
 * (`layout.wide`), undoable, and shown to everyone who views the session
 * (viewers and snapshots get the layout without the switch). The layout hooks
 * on the timeline content (`data-wide-view`, `data-sidebar-rail`,
 * `data-time-strip`) follow the screen size; on large screens breakouts put
 * more rooms side by side.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { setSidebarCollapsed } from '@/lib/workshopLocalStorage';
import type { WorkshopSource } from '@/lib/workshopServer';
import type { PlanField, WorkshopData, WorkshopItem } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeBreakout, makeWorkshop } from './test-helpers';
import { serveSession, stopServing, type ServeSessionOptions, type ServedSession } from './planner-session';

const renderPlanner = (served: ServedSession | null, source: WorkshopSource) => {
  const tree = (
    <MemoryRouter initialEntries={['/s']}>
      <Toaster />
      <Routes>
        <Route path="/s" element={<WorkshopPlanner source={source} />} />
      </Routes>
    </MemoryRouter>
  );
  render(served ? <AuthProvider initialState={served.api.authState()}>{tree}</AuthProvider> : tree);
};

const open = (data: WorkshopData, options?: ServeSessionOptions) => {
  const served = serveSession(data, options);
  renderPlanner(served, served.source);
  return served;
};

const stored = (served: ServedSession) => served.api.sessions.get(served.sessionId)!.data;
const timelineContent = () => screen.getByTestId('timeline-content');
const sidebar = () => document.querySelector('aside');
const openSettings = () =>
  fireEvent.click(within(sidebar()!).getAllByRole('button', { name: /settings\.sectionTitle/ })[0]);
const wideSwitch = () => screen.getByRole('switch', { name: 'settings.wideView' });

// ── Screen size and measuring (jsdom has neither) ─────────────────────────────

const defaultMatchMedia = window.matchMedia;
/** Pretends a screen this wide: media queries with min-width/max-width answer accordingly. */
const setScreenWidth = (width: number) => {
  window.matchMedia = ((query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query);
    const max = /max-width:\s*(\d+(?:\.\d+)?)px/.exec(query);
    const matches = (!min || width >= Number(min[1])) && (!max || width <= Number(max[1])) && !/hover|pointer|prefers/.test(query);
    return {
      matches,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    };
  }) as typeof window.matchMedia;
};

let roomsGridWidth = 0;
const defaultRect = HTMLElement.prototype.getBoundingClientRect;
const defaultResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  clearAllStorage();
  window.history.replaceState(null, '', '/');
  roomsGridWidth = 0;
  // The rooms grid of a breakout is as wide as the test says; everything else measures 0 (jsdom).
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const rect = defaultRect.call(this);
    if (!this.classList.contains('breakout-rooms')) return rect;
    return { x: 0, y: 0, top: 0, left: 0, bottom: rect.bottom, right: roomsGridWidth, width: roomsGridWidth, height: rect.height, toJSON: () => ({}) } as DOMRect;
  };
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  stopServing();
  window.matchMedia = defaultMatchMedia;
  HTMLElement.prototype.getBoundingClientRect = defaultRect;
  globalThis.ResizeObserver = defaultResizeObserver;
});

// ── Switching ─────────────────────────────────────────────────────────────────

describe('„Breite Ansicht“ switch', () => {
  it('an editor switches it on in „Diese Session“; the session data stores layout.wide; off removes the key', async () => {
    const served = open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }));
    await screen.findByDisplayValue('Begrüßung');
    expect(timelineContent()).not.toHaveAttribute('data-wide-view');

    openSettings();
    const group = screen.getByRole('group', { name: 'settings.groupSession' });
    const toggle = within(group).getByRole('switch', { name: 'settings.wideView' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);
    expect(timelineContent()).toHaveAttribute('data-wide-view');
    expect(wideSwitch()).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(stored(served).layout).toEqual({ wide: true }), { timeout: 4000 });

    fireEvent.click(wideSwitch());
    expect(timelineContent()).not.toHaveAttribute('data-wide-view');
    await waitFor(() => expect(stored(served)).not.toHaveProperty('layout'), { timeout: 4000 });
    expect(stored(served).items[0].title).toBe('Begrüßung');
  });

  it('is its own undo step: Rückgängig switches it back, Wiederholen on again', async () => {
    const served = open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }));
    await screen.findByDisplayValue('Begrüßung');
    openSettings();
    fireEvent.click(wideSwitch());
    expect(timelineContent()).toHaveAttribute('data-wide-view');

    fireEvent.click(screen.getByRole('button', { name: 'planner.undo' }));
    expect(timelineContent()).not.toHaveAttribute('data-wide-view');
    expect(wideSwitch()).toHaveAttribute('aria-checked', 'false');
    await waitFor(() => expect(stored(served)).not.toHaveProperty('layout'), { timeout: 4000 });

    fireEvent.click(screen.getByRole('button', { name: 'planner.redo' }));
    expect(timelineContent()).toHaveAttribute('data-wide-view');
    await waitFor(() => expect(stored(served).layout).toEqual({ wide: true }), { timeout: 4000 });
  });

  it('an editor with an edit share can switch it too', async () => {
    const served = open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }), { as: 'edit' });
    await screen.findByDisplayValue('Begrüßung');
    openSettings();
    fireEvent.click(wideSwitch());
    await waitFor(() => expect(stored(served).layout).toEqual({ wide: true }), { timeout: 4000 });
  });

  it('a viewer sees the session in „Breite Ansicht“ but cannot switch it', async () => {
    const served = open(makeWorkshop({ layout: { wide: true }, items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }), { as: 'view' });
    expect(await screen.findByText('Begrüßung')).toBeInTheDocument();
    expect(timelineContent()).toHaveAttribute('data-wide-view');
    expect(sidebar()).toBeNull();
    expect(screen.queryByRole('switch', { name: 'settings.wideView' })).toBeNull();
    expect(stored(served).layout).toEqual({ wide: true });
  });

  it('a snapshot link shows the layout, without a switch', async () => {
    renderPlanner(null, { kind: 'snapshot', data: makeWorkshop({ layout: { wide: true }, items: [makeBlock({ title: 'Begrüßung' })] }) });
    expect(await screen.findByText('Begrüßung')).toBeInTheDocument();
    expect(timelineContent()).toHaveAttribute('data-wide-view');
    expect(screen.queryByRole('switch', { name: 'settings.wideView' })).toBeNull();
  });

  it('a hand-edited layout that is not { wide: true } counts as off', async () => {
    renderPlanner(null, { kind: 'snapshot', data: makeWorkshop({ layout: { wide: 'ja' } as never, items: [makeBlock({ title: 'Begrüßung' })] }) });
    expect(await screen.findByText('Begrüßung')).toBeInTheDocument();
    expect(timelineContent()).not.toHaveAttribute('data-wide-view');
  });
});

// ── Layout hooks for the CSS ─────────────────────────────────────────────────

describe('layout hooks on the timeline content', () => {
  it('reserves room for the collapsed sidebar rail only for editors on large screens', async () => {
    setScreenWidth(1600);
    setSidebarCollapsed(true);
    open(makeWorkshop({ layout: { wide: true }, items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }));
    await screen.findByDisplayValue('Begrüßung');
    expect(timelineContent()).toHaveAttribute('data-wide-view');
    expect(timelineContent()).toHaveAttribute('data-sidebar-rail');
  });

  it('no rail reserve with the sidebar open, below lg, or for viewers', async () => {
    setScreenWidth(1600);
    open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }));
    await screen.findByDisplayValue('Begrüßung');
    expect(timelineContent()).not.toHaveAttribute('data-sidebar-rail');
    stopServing();

    setScreenWidth(900);
    setSidebarCollapsed(true);
    open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }));
    await screen.findByDisplayValue('Begrüßung');
    expect(timelineContent()).not.toHaveAttribute('data-sidebar-rail');
    stopServing();

    setScreenWidth(1600);
    open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }), { as: 'view' });
    await screen.findByText('Begrüßung');
    expect(timelineContent()).not.toHaveAttribute('data-sidebar-rail');
  });

  it('reserves room for the time strip whenever it is shown (lg+), also in normal view', async () => {
    setScreenWidth(1600);
    open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }));
    await screen.findByDisplayValue('Begrüßung');
    expect(timelineContent()).not.toHaveAttribute('data-time-strip');
    openSettings();
    fireEvent.click(screen.getByRole('switch', { name: 'settings.timeVisualizationStrip' }));
    await waitFor(() => expect(timelineContent()).toHaveAttribute('data-time-strip'));
    expect(timelineContent()).not.toHaveAttribute('data-wide-view');
  });

  it('no strip reserve below lg (the strip is not shown there)', async () => {
    setScreenWidth(900);
    open(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Begrüßung' })] }));
    await screen.findByDisplayValue('Begrüßung');
    openSettings();
    fireEvent.click(screen.getByRole('switch', { name: 'settings.timeVisualizationStrip' }));
    await act(async () => {});
    expect(timelineContent()).not.toHaveAttribute('data-time-strip');
  });
});

// ── Breakout rooms ───────────────────────────────────────────────────────────

const SPEAKER: PlanField = { id: 'f-speaker', name: 'Redner*in', type: 'longtext', width: 'half' };
const MOTION: PlanField = { id: 'f-motion', name: 'Antragsnummer', type: 'longtext', width: 'half' };

const breakoutPlan = (lanes: number, layout?: WorkshopData['layout']) => {
  const children: WorkshopItem[] = Array.from({ length: lanes }, (_, lane) =>
    makeBlock({ id: `r${lane}`, title: `Raum-Block ${lane}`, laneIndex: lane, fieldValues: { [SPEAKER.id]: `Person ${lane}`, [MOTION.id]: `A${lane}` } }),
  );
  return makeWorkshop({
    ...(layout && { layout }),
    fields: [SPEAKER, MOTION, { id: 'f-empty', name: 'Ort', type: 'longtext' }],
    items: [makeBreakout(children, { id: 'bo', title: 'Foren', lanes })],
  });
};
const rooms = () => document.querySelector<HTMLElement>('.breakout-rooms')!;
const lane = (index: number) => rooms().querySelectorAll<HTMLElement>('.group\\/lane')[index];

describe('breakout rooms in „Breite Ansicht“', () => {
  it('puts as many rooms side by side as fit, in balanced rows (5 rooms at 1332 px: 3 + 2)', async () => {
    setScreenWidth(1600);
    roomsGridWidth = 1332;
    open(breakoutPlan(5, { wide: true }));
    await screen.findByDisplayValue('Raum-Block 4');
    await waitFor(() => expect(rooms()).toHaveAttribute('data-room-cols', '3'));
    expect(rooms().style.gridTemplateColumns).toBe('repeat(3, minmax(0, 1fr))');
    expect(rooms().style.gridTemplateRows).toBe('repeat(2, auto)');
    // Paper keeps the usual two columns.
    expect(rooms().style.getPropertyValue('--room-cols-print')).toBe('2');
    // The empty cell of the last row takes the add action.
    expect(rooms().querySelector('[data-add-room-cell]')).not.toBeNull();
    expect(rooms().querySelector('[data-add-room-edge]')).toBeNull();
    // 422 px per room (≥ 26rem): fields side by side and empty text fields in place, at their width.
    expect(lane(0)).toHaveAttribute('data-wide-room');
    const firstRoomCard = lane(0).querySelector<HTMLElement>('[data-item-id="r0"]')!;
    expect(firstRoomCard.querySelector('.field-cells-row')).not.toHaveClass('field-cells-row--stacked');
    const ghost = firstRoomCard.querySelector('[data-field-id="f-empty"]')!;
    expect(ghost).toHaveAttribute('data-field-state', 'ghost');
    expect(ghost).not.toHaveClass('card-text-field--compact');
    expect(ghost.querySelector('textarea')).toHaveAttribute('aria-label', 'Ort');
  });

  it('narrow rooms keep one column of fields (4 rooms at 1332 px: 4 side by side, 313 px each)', async () => {
    setScreenWidth(1600);
    roomsGridWidth = 1332;
    open(breakoutPlan(4, { wide: true }));
    await screen.findByDisplayValue('Raum-Block 3');
    await waitFor(() => expect(rooms()).toHaveAttribute('data-room-cols', '4'));
    expect(rooms().style.gridTemplateRows).toBe('');
    expect(lane(0)).not.toHaveAttribute('data-wide-room');
    expect(lane(0).querySelector('.field-cells-row')).toHaveClass('field-cells-row--stacked');
    // Empty text fields as short placeholders that share a line.
    const ghost = lane(0).querySelector('[data-field-id="f-empty"]')!;
    expect(ghost).toHaveAttribute('data-field-state', 'ghost');
    expect(ghost).toHaveClass('card-text-field--compact');
    expect(ghost.querySelector('textarea')).toHaveAttribute('aria-label', 'Ort');
  });

  it('keeps the usual layout without the setting, below lg, or before anything is measured', async () => {
    setScreenWidth(1600);
    roomsGridWidth = 1332;
    open(breakoutPlan(5));
    await screen.findByDisplayValue('Raum-Block 4');
    expect(rooms()).not.toHaveAttribute('data-room-cols');
    expect(rooms().style.gridTemplateColumns).toBe('');
    expect(rooms().style.gridTemplateRows).toBe('repeat(3, auto)');
    expect(lane(0)).not.toHaveAttribute('data-wide-room');
    expect(lane(0).querySelector('.field-cells-row')).toHaveClass('field-cells-row--stacked');
    stopServing();

    setScreenWidth(900);
    open(breakoutPlan(5, { wide: true }));
    await screen.findByDisplayValue('Raum-Block 4');
    expect(rooms()).not.toHaveAttribute('data-room-cols');
    expect(lane(0).querySelector('.field-cells-row')).toHaveClass('field-cells-row--stacked');
    stopServing();

    setScreenWidth(1600);
    roomsGridWidth = 0;
    open(breakoutPlan(5, { wide: true }));
    await screen.findByDisplayValue('Raum-Block 4');
    expect(rooms()).not.toHaveAttribute('data-room-cols');
  });
});
