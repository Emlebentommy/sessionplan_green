/**
 * Package DND (components and handlers): persons and teams dragged from
 * „Mitwirkende“. The drag handlers send person/team drops to their own
 * branch (never to the block paths), keep the overlay without a drop
 * animation and the sidebar list from scrolling while the pointer is over the
 * plan; the rows are draggable only with `dragEnabled`, by their name, without
 * tab stops; cards, rooms and teams show what a drop would do while hovered
 * (dnd-kit's `isOver` is forced through a thin `useDroppable` wrapper — jsdom
 * has no layout to drag in).
 */
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { DndContext, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core';
import type { TFunction } from 'i18next';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DragDropProvider } from '@/hooks/useDragDropContext';
import { PANEL_AUTOSCROLL, pageScrollStep, useDragHandlers } from '@/hooks/useDragHandlers';
import { PEOPLE_DRAG_OVERLAY_CLASS } from '@/lib/collisionDetection';
import type { PeopleDragData } from '@/lib/peopleDrop';
import { PeoplePanelHarness } from './panel-harness';
import { panelEnv } from './planner-tools';
import { BlockCard } from '@/modules/timeline/BlockCard';
import { GroupCard } from '@/modules/timeline/GroupCard';
import { BreakoutCard } from '@/modules/timeline/BreakoutCard';
import { DragOverlayContent } from '@/modules/timeline/DragOverlayContent';
import { PlanTeamsContext } from '@/modules/planner/planTeams';
import { PlannerReadOnlyContext } from '@/modules/planner/plannerReadOnly';
import type { ActiveData } from '@/types/dnd';
import type { BlockType, Person, Team, WorkshopItem } from '@/types/workshop';
import { makeBlock, makeBreakout, makeGroup } from './test-helpers';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key,
  }),
}));

// dnd-kit's isOver needs a real drag; these tests say which droppables the pointer is over.
const dnd = vi.hoisted(() => ({ over: new Set<string>() }));
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>();
  return {
    ...actual,
    useDroppable: (args: Parameters<typeof actual.useDroppable>[0]) => {
      const result = actual.useDroppable(args);
      return { ...result, isOver: !args.disabled && dnd.over.has(String(args.id)) };
    },
  };
});

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
});

const originalMatchMedia = window.matchMedia;
afterEach(() => {
  dnd.over.clear();
  window.matchMedia = originalMatchMedia;
});

const t = ((key: string) => key) as unknown as TFunction;
const teams: Team[] = [
  { id: 'tech', name: 'Technik', color: '#0891B2' },
  { id: 'mod', name: 'Moderation', color: '#C2410C' },
  { id: 'empty', name: 'Leer', color: '#6B7280' },
];
const persons: Person[] = [
  { id: 'a', name: 'Anna Berg', color: '#111111', teamId: 'tech' },
  { id: 'b', name: 'Ben Kurz', color: '#222222', teamId: 'tech' },
  { id: 'd', name: 'Dora Ernst', color: '#333333', teamId: 'mod' },
  { id: 'c', name: 'Carla Diaz', color: '#444444' },
];
const blockTypes: BlockType[] = [{ id: 'talk', name: 'Vortrag', color: '#123456' }];
const PERSON_C: PeopleDragData = { type: 'person', personId: 'c' };
const PERSON_A: PeopleDragData = { type: 'person', personId: 'a' };
const TEAM_TECH: PeopleDragData = { type: 'team', teamId: 'tech' };

// ── The drag handlers ────────────────────────────────────────────────────────

const setupHandlers = (items: WorkshopItem[], extra: Partial<Parameters<typeof useDragHandlers>[0]> = {}) => {
  const spies = { addItem: vi.fn(), updateItem: vi.fn(), moveItem: vi.fn(), reorderItems: vi.fn(), onPeopleDrop: vi.fn() };
  const { result } = renderHook(() => useDragHandlers({ workshopItems: items, ...spies, t, persons, teams, ...extra }));
  return { result, ...spies };
};
const active = (id: string, data: ActiveData | undefined) => ({ id, data: { current: data } });
const start = (result: ReturnType<typeof setupHandlers>['result'], id: string, data: ActiveData | undefined, altKey = false) =>
  act(() => result.current.handleDragStart({ active: active(id, data), activatorEvent: new MouseEvent('pointerdown', { altKey }) } as unknown as DragStartEvent));
const overTarget = (id: string, data: Record<string, unknown> | undefined) => ({ id, data: { current: data } });

describe('drag handlers: persons and teams', () => {
  const items = [makeBlock({ id: 'b1', title: 'Begrüßung', personIds: ['a'] }), makeBlock({ id: 'b2', title: 'Pause' })];

  it('resolves a person drop on a card and hands it over; the block paths never run', () => {
    const h = setupHandlers(items);
    start(h.result, 'person:c', PERSON_C);
    expect(h.result.current.activeParentId).toBeNull();
    act(() => h.result.current.handleDragEnd({
      active: active('person:c', PERSON_C),
      over: overTarget('people:b1', { type: 'people-target', itemId: 'b1' }),
    } as unknown as DragEndEvent));
    expect(h.onPeopleDrop).toHaveBeenCalledWith({ kind: 'assign', itemId: 'b1', personId: 'c', personIds: ['c'], total: 1 });
    for (const spy of [h.addItem, h.updateItem, h.moveItem, h.reorderItems]) expect(spy).not.toHaveBeenCalled();
    expect(h.result.current.activeId).toBeNull();
  });

  it('hands over team drops, room drops and „already“', () => {
    const h = setupHandlers([...items, makeBreakout([], { id: 'br', lanes: 2 })]);
    const end = (data: PeopleDragData, over: ReturnType<typeof overTarget> | null) =>
      act(() => h.result.current.handleDragEnd({ active: active('x', data), over } as unknown as DragEndEvent));
    end(TEAM_TECH, overTarget('people:b1', { type: 'people-target', itemId: 'b1' }));
    end(PERSON_A, overTarget('people:b1', { type: 'people-target', itemId: 'b1' }));
    end(PERSON_C, overTarget('br-lane-1', { type: 'breakout-lane', parentId: 'br', laneIndex: 1 }));
    expect(h.onPeopleDrop.mock.calls.map(([drop]) => drop)).toEqual([
      { kind: 'assign', itemId: 'b1', teamId: 'tech', personIds: ['b'], total: 2 },
      { kind: 'already', itemId: 'b1', personId: 'a' },
      { kind: 'assign', itemId: 'br', laneIndex: 1, personId: 'c', personIds: ['c'], total: 1 },
    ]);
  });

  it('does nothing without a target, over a block-drag droppable, or for a team over a team', () => {
    const h = setupHandlers(items);
    const end = (data: PeopleDragData, over: ReturnType<typeof overTarget> | null) =>
      act(() => h.result.current.handleDragEnd({ active: active('x', data), over } as unknown as DragEndEvent));
    end(PERSON_C, null);
    end(PERSON_C, overTarget('b2', { sortable: {}, parentId: null }));
    end(PERSON_C, overTarget('drop-zone-bottom', undefined));
    end(PERSON_C, overTarget('container-g1', { containerId: 'g1' }));
    end(TEAM_TECH, overTarget('team-drop:mod', { type: 'team-target', teamId: 'mod' }));
    expect(h.onPeopleDrop).not.toHaveBeenCalled();
    for (const spy of [h.addItem, h.updateItem, h.moveItem, h.reorderItems]) expect(spy).not.toHaveBeenCalled();
  });

  it('asks the person form\'s field-visibility check for team drops', () => {
    const personTeamWarning = vi.fn((_person: Person, teamId: string | null) => (teamId === 'mod' ? 'Nur die Eigentümer*in' : null));
    const h = setupHandlers(items, { personTeamWarning });
    start(h.result, 'person:a', PERSON_A);
    act(() => h.result.current.handleDragOver({
      active: active('person:a', PERSON_A),
      over: overTarget('team-drop:mod', { type: 'team-target', teamId: 'mod' }),
    } as unknown as DragOverEvent));
    expect(h.result.current.peopleDropPreview).toEqual({ kind: 'blocked', personId: 'a', teamId: 'mod', message: 'Nur die Eigentümer*in' });
    act(() => h.result.current.handleDragEnd({
      active: active('person:a', PERSON_A),
      over: overTarget('team-drop:mod', { type: 'team-target', teamId: 'mod' }),
    } as unknown as DragEndEvent));
    expect(h.onPeopleDrop).toHaveBeenLastCalledWith({ kind: 'blocked', personId: 'a', teamId: 'mod', message: 'Nur die Eigentümer*in' });
    expect(personTeamWarning).toHaveBeenCalledWith(persons[0], 'mod');
  });

  it('previews while hovering, without an insertion line, and forgets it at the end', () => {
    const h = setupHandlers(items);
    start(h.result, 'person:c', PERSON_C);
    act(() => h.result.current.handleDragOver({
      active: active('person:c', PERSON_C),
      over: overTarget('people:b2', { type: 'people-target', itemId: 'b2' }),
    } as unknown as DragOverEvent));
    expect(h.result.current.dropIndicator).toBeNull();
    expect(h.result.current.peopleDropPreview).toMatchObject({ kind: 'assign', itemId: 'b2' });
    act(() => h.result.current.handleDragOver({ active: active('person:c', PERSON_C), over: null } as unknown as DragOverEvent));
    expect(h.result.current.peopleDropPreview).toBeNull();
    act(() => h.result.current.handleDragOver({
      active: active('person:c', PERSON_C),
      // Over a timeline item: a block drag would show its line here.
      over: overTarget('b2', { sortable: {}, parentId: null }),
    } as unknown as DragOverEvent));
    expect(h.result.current.dropIndicator).toBeNull();
    act(() => h.result.current.handleDragCancel({} as never));
    expect(h.result.current.peopleDropPreview).toBeNull();
    expect(h.result.current.activeId).toBeNull();
  });

  it('never copies (Alt) a person; the overlay has no drop animation and lets the pointer through', () => {
    const h = setupHandlers(items);
    start(h.result, 'person:c', PERSON_C, true);
    expect(h.result.current.isDuplicating).toBe(false);
    expect(h.result.current.overlay).toEqual({ dropAnimation: null, className: PEOPLE_DRAG_OVERLAY_CLASS });
    act(() => h.result.current.handleDragEnd({ active: active('person:c', PERSON_C), over: null } as unknown as DragEndEvent));
    // Kept after the drop: the overlay reads it while it goes away.
    expect(h.result.current.overlay.dropAnimation).toBeNull();
    // A block drag afterwards: dnd-kit's default animation again, Alt copies as before.
    start(h.result, 'b1', undefined, true);
    expect(h.result.current.overlay).toEqual({ dropAnimation: undefined, className: undefined });
    expect(h.result.current.isDuplicating).toBe(true);
  });

  it('keeps block-type and timeline drops exactly as before', () => {
    const h = setupHandlers(items);
    start(h.result, 'blocktype-talk', { type: 'blocktype', blockType: blockTypes[0] });
    act(() => h.result.current.handleDragEnd({
      active: active('blocktype-talk', { type: 'blocktype', blockType: blockTypes[0] }),
      over: overTarget('drop-zone-bottom', undefined),
    } as unknown as DragEndEvent));
    // addItem(item, parentId, position, id): the drop chooses the new item's ID itself.
    expect(h.addItem).toHaveBeenCalledWith(expect.objectContaining({ type: 'block', blockTypeId: 'talk' }), undefined, 'end', expect.any(String));
    start(h.result, 'b1', undefined);
    act(() => h.result.current.handleDragEnd({ active: active('b1', undefined), over: overTarget('b2', undefined) } as unknown as DragEndEvent));
    expect(h.reorderItems).toHaveBeenCalledWith([items[1], items[0]]);
    expect(h.onPeopleDrop).not.toHaveBeenCalled();
  });

  it('lets a person drag scroll the panel body only while the pointer is over it', () => {
    const h = setupHandlers(items);
    const sidebar = document.createElement('div');
    sidebar.setAttribute('data-tools-scroll', '');
    sidebar.getBoundingClientRect = () => ({ left: 0, right: 288, top: 0, bottom: 900, width: 288, height: 900, x: 0, y: 0, toJSON: () => ({}) });
    const page = document.createElement('div');
    const canScroll = () => h.result.current.autoScroll.canScroll!;
    // Block drags: unchanged (dnd-kit decides).
    expect(canScroll()(sidebar)).toBe(true);
    start(h.result, 'person:c', PERSON_C);
    // No pointer position yet: not the sidebar.
    expect(canScroll()(sidebar)).toBe(false);
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 600, clientY: 880 })); });
    expect(canScroll()(sidebar)).toBe(false);
    expect(canScroll()(page)).toBe(true);
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 120, clientY: 880 })); });
    expect(canScroll()(sidebar)).toBe(true);
    // The page is scrolled by the drag itself (also over gaps and bars), never twice.
    expect(canScroll()(document.scrollingElement ?? document.documentElement)).toBe(false);
    act(() => h.result.current.handleDragEnd({ active: active('person:c', PERSON_C), over: null } as unknown as DragEndEvent));
    expect(canScroll()(sidebar)).toBe(true);
    expect(canScroll()(document.documentElement)).toBe(true);
  });

  it('guards every drag from a panel the same way: a category from „Hinzufügen“ scrolls the page, not the panel (SIDEBAR_SPEC §6.2)', () => {
    const h = setupHandlers(items);
    const panel = document.createElement('div');
    panel.setAttribute('data-tools-scroll', '');
    panel.getBoundingClientRect = () => ({ left: 84, right: 380, top: 80, bottom: 900, width: 296, height: 820, x: 84, y: 80, toJSON: () => ({}) });
    const canScroll = () => h.result.current.autoScroll.canScroll!;
    start(h.result, 'blocktype-talk', { type: 'blocktype', blockType: blockTypes[0] });
    expect(h.result.current.autoScroll).toMatchObject(PANEL_AUTOSCROLL);
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 700, clientY: 890 })); });
    expect(canScroll()(panel)).toBe(false);
    expect(canScroll()(document.documentElement)).toBe(false);
    act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 200, clientY: 890 })); });
    expect(canScroll()(panel)).toBe(true);
    act(() => h.result.current.handleDragEnd({ active: active('blocktype-talk', { type: 'blocktype', blockType: blockTypes[0] }), over: null } as unknown as DragEndEvent));
    // A card of the plan: dnd-kit's defaults again.
    start(h.result, 'b1', undefined);
    expect(canScroll()(panel)).toBe(true);
    expect(h.result.current.autoScroll.threshold).toBeUndefined();
  });

  it('uses a narrow, slow autoscroll band while a row of a panel is dragged (teams near the edge stay reachable)', () => {
    const h = setupHandlers(items);
    // Block drags: dnd-kit's defaults (no threshold or acceleration given).
    expect(h.result.current.autoScroll.threshold).toBeUndefined();
    expect(h.result.current.autoScroll.acceleration).toBeUndefined();
    start(h.result, 'person:c', PERSON_C);
    expect(h.result.current.autoScroll).toMatchObject(PANEL_AUTOSCROLL);
    // About 40 px of a 717 px list instead of 143 px.
    expect(PANEL_AUTOSCROLL.threshold.y * 717).toBeLessThan(45);
    act(() => h.result.current.handleDragEnd({ active: active('person:c', PERSON_C), over: null } as unknown as DragEndEvent));
    expect(h.result.current.autoScroll.threshold).toBeUndefined();
  });

  it('marks Escape during any drag as handled: it cancels the drag, never closes the session', () => {
    const h = setupHandlers(items);
    const escape = () => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', cancelable: true, bubbles: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(escape()).toBe(false);
    start(h.result, 'person:c', PERSON_C);
    expect(escape()).toBe(true);
    act(() => h.result.current.handleDragCancel({} as never));
    expect(escape()).toBe(false);
    start(h.result, 'b1', undefined);
    expect(escape()).toBe(true);
  });

  it('scrolls the page near the top and bottom of the window, faster closer to the edge', () => {
    expect(pageScrollStep(450, 900)).toBe(0);
    expect(pageScrollStep(900 - 140, 900)).toBe(0);
    expect(pageScrollStep(900 - 70, 900)).toBe(11);
    expect(pageScrollStep(900, 900)).toBe(20);
    expect(pageScrollStep(0, 900)).toBe(-20);
    expect(pageScrollStep(100, 900)).toBe(-7);
    // Small windows: the zone is at most 18% of the height.
    expect(pageScrollStep(300, 500)).toBe(0);
    expect(pageScrollStep(420, 500)).toBeGreaterThan(0);
  });

  it('scrolls the page while a person is dragged near the bottom edge, not over the panel', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
    try {
      const h = setupHandlers(items);
      start(h.result, 'person:c', PERSON_C);
      act(() => { window.dispatchEvent(new MouseEvent('pointermove', { clientX: 600, clientY: window.innerHeight - 2 })); });
      act(() => { vi.advanceTimersByTime(50); });
      expect(scrollBy).toHaveBeenCalled();
      expect(scrollBy.mock.calls.every(([, y]) => (y as number) > 0)).toBe(true);
      act(() => h.result.current.handleDragEnd({ active: active('person:c', PERSON_C), over: null } as unknown as DragEndEvent));
      scrollBy.mockClear();
      act(() => { vi.advanceTimersByTime(50); });
      expect(scrollBy).not.toHaveBeenCalled();
    } finally {
      scrollBy.mockRestore();
      vi.useRealTimers();
    }
  });
});

// ── Cards, rooms, sidebar teams ──────────────────────────────────────────────

const noop = () => {};
const cardHandlers = { onUpdate: noop, onDelete: noop, onDuplicate: noop, onSaveToLibrary: noop, onEditDetails: noop };

const withDrag = (node: ReactNode, { drag = null, readOnly = false }: { drag?: PeopleDragData | null; readOnly?: boolean } = {}) => (
  <PlannerReadOnlyContext.Provider value={readOnly}>
    <PlanTeamsContext.Provider value={teams}>
      <DndContext>
        <DragDropProvider value={{ activeId: drag ? 'x' : null, activeData: drag ?? undefined, activeParentId: null, dropIndicator: null }}>
          {node}
        </DragDropProvider>
      </DndContext>
    </PlanTeamsContext.Provider>
  </PlannerReadOnlyContext.Provider>
);

const blockCard = (item: WorkshopItem, isNested = false) => (
  <BlockCard {...cardHandlers} item={item} blockType={blockTypes[0]} blockTypes={blockTypes} persons={persons} timeDisplay="09:00" isNested={isNested} />
);
const chip = () => document.querySelector('[data-people-drop-chip]');

describe('cards as targets', () => {
  it('a block shows „adds“ with the name, or „already assigned“; nested blocks the same', () => {
    dnd.over.add('people:b1');
    const { unmount } = render(withDrag(blockCard(makeBlock({ id: 'b1', personIds: ['a'] })), { drag: PERSON_C }));
    expect(document.querySelector('.block-card')).toHaveAttribute('data-people-drop', 'add');
    expect(chip()).toHaveTextContent('people.drop.chipAdd Carla Diaz');
    expect(chip()).toHaveAttribute('aria-hidden', 'true');
    unmount();
    render(withDrag(blockCard(makeBlock({ id: 'b1', personIds: ['a'] }), true), { drag: PERSON_A }));
    expect(document.querySelector('.block-card')).toHaveAttribute('data-people-drop', 'already');
    expect(chip()).toHaveTextContent('people.drop.chipAlready');
  });

  it('a team shows how many members it adds', () => {
    dnd.over.add('people:b1');
    render(withDrag(blockCard(makeBlock({ id: 'b1', personIds: ['a'] })), { drag: TEAM_TECH }));
    expect(document.querySelector('.block-card')).toHaveAttribute('data-people-drop', 'add');
    expect(chip()).toHaveTextContent('people.drop.chipAddTeam Technik 1');
  });

  it('shows nothing without a person drag, when not hovered, or read-only', () => {
    dnd.over.add('people:b1');
    const { unmount } = render(withDrag(blockCard(makeBlock({ id: 'b1' }))));
    expect(document.querySelector('[data-people-drop]')).toBeNull();
    unmount();
    const second = render(withDrag(blockCard(makeBlock({ id: 'b2' })), { drag: PERSON_C }));
    expect(document.querySelector('[data-people-drop]')).toBeNull();
    expect(chip()).toBeNull();
    second.unmount();
    render(withDrag(blockCard(makeBlock({ id: 'b1' })), { drag: PERSON_C, readOnly: true }));
    expect(document.querySelector('[data-people-drop]')).toBeNull();
  });

  it('a group takes them on its title card only', () => {
    dnd.over.add('people:g1');
    const group = makeGroup([makeBlock({ id: 'n1' })], { id: 'g1', title: 'Block B' });
    render(withDrag(
      <GroupCard {...cardHandlers} item={group} blockTypes={blockTypes} persons={persons} timeDisplay="09:00" />,
      { drag: PERSON_C },
    ));
    const title = document.querySelector('.group-title-area')!;
    expect(title).toHaveAttribute('data-people-drop', 'add');
    expect(within(title as HTMLElement).getByText('people.drop.chipAdd Carla Diaz')).toBeInTheDocument();
    expect(document.querySelector('.group-children-area [data-people-drop]')).toBeNull();
  });

  it('a breakout on its header (inset, the card clips) and in its rooms', () => {
    dnd.over.add('people:br');
    dnd.over.add('br-lane-1');
    const breakout = makeBreakout([makeBlock({ id: 'r0', laneIndex: 0 })], { id: 'br', lanes: 2, personIds: ['a'], lanePersons: { 1: ['a'] } });
    render(withDrag(
      <BreakoutCard {...cardHandlers} item={breakout} blockTypes={blockTypes} persons={persons} timeDisplay="09:00" />,
      { drag: PERSON_A },
    ));
    const insets = Array.from(document.querySelectorAll('[data-people-drop-inset]')).map((element) => element.getAttribute('data-people-drop-inset'));
    // The header: Anna is the breakout's already; room 2: she is in it already too.
    expect(insets).toEqual(['already', 'already']);
    expect(document.querySelectorAll('[data-people-drop-chip]')).toHaveLength(2);
  });

  it('a room adds someone who is not in it yet', () => {
    dnd.over.add('br-lane-0');
    const breakout = makeBreakout([], { id: 'br', lanes: 2, personIds: ['a'] });
    render(withDrag(
      <BreakoutCard {...cardHandlers} item={breakout} blockTypes={blockTypes} persons={persons} timeDisplay="09:00" />,
      { drag: PERSON_C },
    ));
    const room = document.querySelector('[data-people-drop-inset]')!;
    expect(room).toHaveAttribute('data-people-drop-inset', 'add');
    expect(room).not.toHaveClass('bg-block-breakout/10');
    expect(within(room as HTMLElement).getByText('people.drop.chipAdd Carla Diaz')).toBeInTheDocument();
  });
});

type PanelOptions = { dragEnabled?: boolean; persons?: Person[]; teams?: Team[]; teamChangeWarning?: (person: Person, teamId: string | null) => string | null };
const renderPanel = ({ dragEnabled = false, persons: shown = persons, teams: shownTeams = teams, teamChangeWarning }: PanelOptions = {}, drag: PeopleDragData | null = null) => render(withDrag(
  <PeoplePanelHarness
    env={panelEnv({ dragEnabled, finePointer: window.matchMedia('(pointer: fine)').matches })}
    persons={shown}
    teams={shownTeams}
    onAddPerson={() => 'p'}
    onUpdatePerson={noop}
    onDeletePerson={noop}
    onAddTeam={() => 't'}
    onUpdateTeam={noop}
    onDeleteTeam={noop}
    personTeamWarning={teamChangeWarning}
    mergeEnv={null}
  />,
  { drag },
));

describe('„Mitwirkende“ rows', () => {
  it('drags persons and teams by their name (the row button), pointer only: no keyboard drag, no roledescription', () => {
    renderPanel({ dragEnabled: true });
    const handles = Array.from(document.querySelectorAll('[data-person-drag]'));
    expect(handles.map((handle) => handle.getAttribute('data-person-drag')).sort()).toEqual(['a', 'b', 'c', 'd']);
    for (const handle of handles) {
      // A real button of the list (one tab stop per list, roving focus), opening „Person bearbeiten“.
      expect(handle.tagName).toBe('BUTTON');
      expect(handle).toHaveAttribute('data-tool-row');
      expect(handle).not.toHaveAttribute('aria-roledescription');
      expect(handle).not.toHaveAttribute('aria-describedby');
      expect(handle).toHaveClass('touch-pan-y', 'cursor-grab');
      // The row's „…“ is next to the handle, not in it.
      expect(handle.querySelector('button')).toBeNull();
      expect(handle.parentElement!.querySelector('[data-row-menu-trigger]')).not.toBeNull();
    }
    // Keyboard: Space on the name opens its view (a button), never starts a drag.
    fireEvent.keyDown(handles[0], { key: ' ', code: 'Space' });
    expect(document.querySelector('[data-people-overlay]')).toBeNull();
    // The name still truncates.
    expect(within(handles.find((handle) => handle.getAttribute('data-person-drag') === 'c') as HTMLElement).getByText('Carla Diaz')).toHaveClass('truncate');
    // Teams with members only (an empty team's row only opens its view).
    expect(Array.from(document.querySelectorAll('[data-team-drag].cursor-grab')).map((handle) => handle.getAttribute('data-team-drag'))).toEqual(['tech', 'mod']);
  });

  it('is not draggable without dragEnabled (below lg, or outside the planner)', () => {
    renderPanel();
    // Same rows (they open their views), without dragging.
    expect(document.querySelector('[data-person-drag]')).not.toHaveClass('cursor-grab');
    expect(document.querySelector('[data-team-drag]')).not.toHaveClass('cursor-grab');
    expect(screen.getByText('Carla Diaz')).toBeInTheDocument();
  });

  it('shows the hint on fine pointers only', () => {
    window.matchMedia = ((query: string) => ({ ...originalMatchMedia(query), matches: query === '(pointer: fine)' })) as typeof window.matchMedia;
    const { unmount } = renderPanel({ dragEnabled: true });
    expect(document.querySelector('[data-people-drag-hint]')).toHaveTextContent('tools.people.dragHint');
    unmount();
    renderPanel({ dragEnabled: true, teams: [] });
    expect(document.querySelector('[data-people-drag-hint]')).toHaveTextContent('tools.people.dragHintNoTeams');
  });
});

describe('teams as targets', () => {
  it('are targets during a person drag only', () => {
    const { unmount } = renderPanel({ dragEnabled: true });
    expect(document.querySelector('[data-team-drop]')).toBeNull();
    unmount();
    renderPanel({ dragEnabled: true }, PERSON_C);
    expect(Array.from(document.querySelectorAll('[data-team-drop]')).map((group) => group.getAttribute('data-team-drop')))
      .toEqual(['tech', 'mod', 'empty', 'none']);
    // Still labelled groups.
    expect(screen.getAllByRole('group').length).toBeGreaterThanOrEqual(4);
  });

  it('show whether a hovering person moves there, is in it already, or may not', () => {
    dnd.over.add('team-drop:tech');
    dnd.over.add('team-drop:mod');
    dnd.over.add('team-drop:');
    const teamChangeWarning = (_person: Person, teamId: string | null) => (teamId === 'mod' ? 'Nur die Eigentümer*in kann …' : null);
    renderPanel({ dragEnabled: true, teamChangeWarning }, PERSON_A);
    const group = (id: string) => document.querySelector(`[data-team-drop="${id}"]`)!;
    expect(group('tech')).toHaveAttribute('data-drop-state', 'same');
    expect(group('mod')).toHaveAttribute('data-drop-state', 'blocked');
    expect(group('none')).toHaveAttribute('data-drop-state', 'add');
    expect(group('empty')).not.toHaveAttribute('data-drop-state');
    const warning = within(group('mod') as HTMLElement).getByRole('status');
    expect(warning).toHaveTextContent('Nur die Eigentümer*in kann …');
    expect(warning).toHaveAttribute('data-team-drop-warning');
    // Below the team's header.
    expect(group('mod').firstElementChild).toHaveAttribute('data-team-id', 'mod');
    expect(document.querySelectorAll('[data-team-drop-warning]')).toHaveLength(1);
  });

  it('offer „Ohne Team“ as a row while nobody is without a team', () => {
    const allInTeams = persons.filter((person) => person.teamId);
    const { unmount } = renderPanel({ dragEnabled: true, persons: allInTeams }, PERSON_A);
    expect(screen.getByText('people.drop.noTeamTarget')).toBeInTheDocument();
    expect(document.querySelector('[data-team-drop="none"]')).not.toBeNull();
    unmount();
    // Not for a team drag, nor without a drag.
    const second = renderPanel({ dragEnabled: true, persons: allInTeams }, TEAM_TECH);
    expect(screen.queryByText('people.drop.noTeamTarget')).toBeNull();
    second.unmount();
    renderPanel({ dragEnabled: true, persons: allInTeams });
    expect(screen.queryByText('people.drop.noTeamTarget')).toBeNull();
  });
});

describe('the overlay', () => {
  const overlay = (data: PeopleDragData, preview: Parameters<typeof DragOverlayContent>[0]['peopleDropPreview'] = null) => render(withDrag(
    <DragOverlayContent activeId="x" activeData={data} items={[]} blockTypes={blockTypes} persons={persons} teams={teams} peopleDropPreview={preview} />,
  ));

  it('shows a person with a status badge and sets the page cursor', () => {
    const { unmount } = overlay(PERSON_C, { kind: 'assign', itemId: 'b1', personId: 'c', personIds: ['c'], total: 1 });
    const element = document.querySelector('[data-people-overlay="person"]')!;
    expect(element).toHaveTextContent('Carla Diaz');
    expect(element).toHaveAttribute('data-drop-status', 'add');
    expect(element).toHaveAttribute('aria-hidden', 'true');
    expect(document.documentElement).toHaveAttribute('data-people-drag', 'add');
    unmount();
    expect(document.documentElement).not.toHaveAttribute('data-people-drag');
  });

  it('shows a team as its pill; refused and „nothing to add“ have their own status', () => {
    const { unmount } = overlay(TEAM_TECH, { kind: 'already', itemId: 'b1', teamId: 'tech' });
    expect(document.querySelector('[data-people-overlay="team"] [data-team-pill="tech"]')).not.toBeNull();
    expect(document.querySelector('[data-people-overlay]')).toHaveAttribute('data-drop-status', 'already');
    unmount();
    overlay(PERSON_A, { kind: 'blocked', personId: 'a', teamId: 'mod', message: 'x' });
    expect(document.querySelector('[data-people-overlay]')).toHaveAttribute('data-drop-status', 'blocked');
    expect(document.documentElement).toHaveAttribute('data-people-drag', 'blocked');
  });

  it('has no status away from targets', () => {
    overlay(PERSON_C);
    expect(document.querySelector('[data-people-overlay]')).toHaveAttribute('data-drop-status', '');
    expect(document.documentElement).toHaveAttribute('data-people-drag', 'none');
  });
});

describe('the "+" and the cards together', () => {
  it('a click on the name opens „Person bearbeiten“ (no drag)', () => {
    renderPanel({ dragEnabled: true });
    fireEvent.click(document.querySelector('[data-person-drag="c"]')!);
    expect(document.querySelector('[data-panel-view="person-edit"]')).not.toBeNull();
    expect(document.querySelector('[data-people-overlay]')).toBeNull();
  });
});
