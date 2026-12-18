/**
 * useToolsState (SIDEBAR_SPEC §5, PO amendments §15): one panel at a time,
 * the remembered panel (written only by explicit actions from lg, restored
 * only from lg), the empty-session default (from md, never written, never
 * expanding a collapsed bar), the manual collapse (`plannerToolsCollapsed`),
 * H/M/S, losing edit rights, crossing lg – and the drag IDs of panel rows.
 */
import { act, renderHook } from '@testing-library/react';
import type { PointerSensorProps } from '@dnd-kit/core';
import { describe, expect, it } from 'vitest';
import { isPanelDragId, isPeopleDragId } from '@/lib/peopleDrop';
import { plannerPointerOptions, PEOPLE_TOUCH_SWIPE_PX } from '@/lib/plannerSensors';
import { getPlannerPanel, getPlannerToolsCollapsed, setPlannerPanel, setPlannerToolsCollapsed } from '@/lib/workshopLocalStorage';
import { chromeInset, contentInset, dockHeight, placementOf } from '@/modules/tools/toolsLayout';
import { useToolsState, type UseToolsStateArgs } from '@/modules/tools/useToolsState';
import { inactiveLast, searchPeople } from '@/modules/tools/people/peopleSearch';
import type { Person, Team } from '@/types/workshop';

const args = (overrides: Partial<UseToolsStateArgs> = {}): UseToolsStateArgs => ({
  available: true,
  isLg: true,
  isMd: true,
  emptySession: false,
  startPlan: false,
  ...overrides,
});

const prefs = () => JSON.parse(localStorage.getItem('sp:prefs') ?? '{}');

describe('one panel at a time', () => {
  it('opens, switches, and closes with the open tool\'s own button', () => {
    const { result } = renderHook(() => useToolsState(args()));
    expect(result.current.active).toBeNull();
    act(() => result.current.toggle('add'));
    expect(result.current.active).toBe('add');
    expect(result.current.placement).toBe('side');
    act(() => result.current.toggle('people'));
    expect(result.current.active).toBe('people');
    act(() => result.current.toggle('people'));
    expect(result.current.active).toBeNull();
  });

  it('places „Einrichten“ as a dialog and the others as a dock below lg', () => {
    expect(placementOf('setup', false)).toBe('dialog');
    expect(placementOf('people', false)).toBe('dock');
    expect(placementOf('setup', true)).toBe('side');
  });
});

describe('the remembered panel (plannerPanel)', () => {
  it('is written by explicit actions from lg and restored from lg', () => {
    const first = renderHook(() => useToolsState(args()));
    act(() => first.result.current.toggle('setup'));
    expect(getPlannerPanel()).toBe('setup');
    first.unmount();
    const second = renderHook(() => useToolsState(args()));
    expect(second.result.current.active).toBe('setup');
    act(() => second.result.current.close());
    expect(getPlannerPanel()).toBeNull();
  });

  it('is neither written nor restored below lg (docks and the dialog are never remembered)', () => {
    setPlannerPanel('people');
    const { result } = renderHook(() => useToolsState(args({ isLg: false })));
    expect(result.current.active).toBeNull();
    act(() => result.current.toggle('add'));
    expect(result.current.placement).toBe('dock');
    expect(getPlannerPanel()).toBe('people');
  });
});

describe('the empty-session default', () => {
  it('opens „Hinzufügen“ from md without writing the preference', () => {
    const { result } = renderHook(() => useToolsState(args({ emptySession: true })));
    expect(result.current.active).toBe('add');
    expect(prefs()).not.toHaveProperty('plannerPanel');
  });

  it('does nothing on phones, and on tablets the start-plan flow wins', () => {
    expect(renderHook(() => useToolsState(args({ emptySession: true, isLg: false, isMd: false }))).result.current.active).toBeNull();
    expect(renderHook(() => useToolsState(args({ emptySession: true, isLg: false, startPlan: true }))).result.current.active).toBeNull();
    expect(renderHook(() => useToolsState(args({ emptySession: true, isLg: false }))).result.current.active).toBe('add');
  });

  it('does not expand a collapsed tool bar', () => {
    setPlannerToolsCollapsed(true);
    const { result } = renderHook(() => useToolsState(args({ emptySession: true })));
    expect(result.current.collapsed).toBe(true);
    expect(result.current.active).toBeNull();
  });
});

describe('collapsing the tool bar by hand (§15.2)', () => {
  it('collapses (closing the panel) and expands; the state is remembered and never set by itself', () => {
    const { result, unmount } = renderHook(() => useToolsState(args()));
    act(() => result.current.toggle('people'));
    act(() => result.current.collapse());
    expect(result.current.collapsed).toBe(true);
    expect(result.current.active).toBeNull();
    expect(getPlannerToolsCollapsed()).toBe(true);
    unmount();
    const again = renderHook(() => useToolsState(args()));
    expect(again.result.current.collapsed).toBe(true);
    expect(again.result.current.visible).toBe(true);
    act(() => again.result.current.expand());
    expect(again.result.current.collapsed).toBe(false);
    expect(getPlannerToolsCollapsed()).toBe(false);
  });

  it('H / M / S while collapsed expand the bar and open their panel', () => {
    setPlannerToolsCollapsed(true);
    const { result } = renderHook(() => useToolsState(args()));
    act(() => result.current.shortcut('people'));
    expect(result.current.collapsed).toBe(false);
    expect(result.current.active).toBe('people');
  });
});

describe('edit rights and screen size', () => {
  it('closes everything when edit rights go; gaining them shows the bar without opening anything', () => {
    const { result, rerender } = renderHook((props: UseToolsStateArgs) => useToolsState(props), { initialProps: args() });
    act(() => result.current.toggle('add'));
    rerender(args({ available: false }));
    expect(result.current.visible).toBe(false);
    expect(result.current.active).toBeNull();
    rerender(args());
    expect(result.current.visible).toBe(true);
    expect(result.current.active).toBeNull();
  });

  it('a viewer who gains edit rights while the plan is open gets the bar without a panel (remembered or empty-session default)', () => {
    setPlannerPanel('people');
    const viewer = args({ available: false, loaded: true });
    const remembered = renderHook((props: UseToolsStateArgs) => useToolsState(props), { initialProps: viewer });
    expect(remembered.result.current.active).toBeNull();
    remembered.rerender(args({ loaded: true }));
    expect(remembered.result.current.visible).toBe(true);
    expect(remembered.result.current.active).toBeNull();
    remembered.unmount();

    const empty = renderHook((props: UseToolsStateArgs) => useToolsState(props), { initialProps: { ...viewer, emptySession: true } });
    empty.rerender(args({ loaded: true, emptySession: true }));
    expect(empty.result.current.active).toBeNull();
    empty.unmount();

    // While the plan still loads nothing is decided: an editable plan then gets its defaults.
    const loading = renderHook((props: UseToolsStateArgs) => useToolsState(props), { initialProps: args({ available: false, loaded: false }) });
    loading.rerender(args({ loaded: true }));
    expect(loading.result.current.active).toBe('people');
    setPlannerPanel(null);
  });

  it('crossing lg: a desktop „Einrichten“ closes, other tools keep their panel in the new placement', () => {
    const { result, rerender } = renderHook((props: UseToolsStateArgs) => useToolsState(props), { initialProps: args() });
    act(() => result.current.toggle('people'));
    rerender(args({ isLg: false }));
    expect(result.current.active).toBe('people');
    expect(result.current.placement).toBe('dock');
    rerender(args());
    act(() => result.current.toggle('setup'));
    rerender(args({ isLg: false }));
    expect(result.current.active).toBeNull();
    // The setup dialog below lg becomes the desktop panel.
    act(() => result.current.toggle('setup'));
    expect(result.current.placement).toBe('dialog');
    rerender(args());
    expect(result.current.placement).toBe('side');
  });
});

describe('layout numbers (§5.1–§5.3)', () => {
  it('pushes the plan by the bar (84) and an open panel (296 / 272 + 16); collapsed only by the handle', () => {
    expect(contentInset({ toolBar: true, panelOpen: false, width: 1440 })).toBe(84);
    expect(contentInset({ toolBar: true, panelOpen: true, width: 1440 })).toBe(396);
    expect(contentInset({ toolBar: true, panelOpen: true, width: 1024 })).toBe(372);
    expect(contentInset({ toolBar: true, collapsed: true, panelOpen: false, width: 1440 })).toBe(40);
    expect(contentInset({ toolBar: false, panelOpen: false, width: 1440 })).toBe(16);
    expect(chromeInset({ toolBar: true })).toBe(68);
    expect(chromeInset({ toolBar: true, collapsed: true })).toBe(0);
  });

  it('sizes the dock: 531 px at 820 × 1180, 380 px at 390 × 844, at most 170 px in phone landscape', () => {
    expect(dockHeight(1180, 'normal')).toBe(531);
    expect(dockHeight(844, 'normal')).toBe(380);
    expect(dockHeight(390, 'normal')).toBe(170);
    expect(390 - 60 - dockHeight(390, 'normal')).toBeGreaterThanOrEqual(160);
    expect(dockHeight(844, 'large')).toBe(844 - 60 - 96);
  });
});

describe('drag IDs of panel rows (§6.2)', () => {
  it('knows every row of a panel and nothing else', () => {
    for (const id of ['blocktype-talk', 'library-t1', 'special-new-block', 'special-new-group', 'special-new-breakout', 'person:a', 'team:t']) {
      expect(isPanelDragId(id)).toBe(true);
    }
    for (const id of ['b1', 'drop-zone-bottom', 'lane-x', 42, null]) expect(isPanelDragId(id)).toBe(false);
    expect(isPeopleDragId('blocktype-talk')).toBe(false);
  });

  it('asks a sideways swipe on touch for every panel row; cards and mouse keep their constraint', () => {
    const options = { activationConstraint: { distance: 8 } };
    const touch = (active: string) => plannerPointerOptions({ active, event: { pointerType: 'touch' } as PointerEvent, options } as unknown as PointerSensorProps);
    for (const id of ['blocktype-talk', 'library-t1', 'special-new-group', 'person:a']) {
      expect(touch(id).activationConstraint).toEqual({ distance: { x: PEOPLE_TOUCH_SWIPE_PX }, tolerance: { y: PEOPLE_TOUCH_SWIPE_PX } });
    }
    expect(touch('b1')).toBe(options);
    const mouse = plannerPointerOptions({ active: 'blocktype-talk', event: { pointerType: 'mouse' } as PointerEvent, options } as unknown as PointerSensorProps);
    expect(mouse).toBe(options);
  });
});

describe('the search of „Mitwirkende“ (§3.5)', () => {
  const teams: Team[] = [{ id: 'kom', name: 'Kommunikation', color: '#000000' }, { id: 'tech', name: 'Technik', color: '#000000' }];
  const persons: Person[] = [
    { id: 'a', name: 'Ána Kömür', color: '#000000' },
    { id: 'b', name: 'Ben', color: '#000000', teamId: 'kom' },
    { id: 'c', name: 'Cem', color: '#000000', teamId: 'tech', userId: 7 },
    { id: 'd', name: 'Dana', color: '#000000', teamId: 'tech' },
  ];

  it('ignores case and accents, matches names, account names and teams; a team match shows the whole team', () => {
    expect(searchPeople(persons, teams, '  ')).toBeNull();
    const kom = searchPeople(persons, teams, 'KOM')!;
    expect([...kom.persons].sort()).toEqual(['a', 'b']);
    expect([...kom.teams]).toEqual(['kom']);
    const account = searchPeople(persons, teams, 'cemil', (person) => (person.userId === 7 ? 'Cemil Konto' : null))!;
    expect([...account.persons]).toEqual(['c']);
    expect([...account.teams]).toEqual(['tech']);
    const team = searchPeople(persons, teams, 'techn')!;
    expect([...team.persons].sort()).toEqual(['c', 'd']);
  });

  it('puts inactive persons last, keeping the order otherwise', () => {
    expect(inactiveLast(persons, (person) => person.id === 'a').map((person) => person.id)).toEqual(['b', 'c', 'd', 'a']);
  });
});
