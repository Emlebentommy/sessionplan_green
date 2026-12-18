/**
 * Package DND in the real planner (fake API): drops of persons and teams
 * from „Mitwirkende“ go through the planner's own drag handlers to the shared
 * assignment mutations — one undo step per drop with an undo toast, an info
 * toast when nothing changes, the person form's field-visibility refusal for
 * team moves of editors, nothing for viewers and links.
 *
 * jsdom cannot drag (no layout), so the test plays dnd-kit: it calls the
 * DndContext's own handlers with the events dnd-kit would send (the real
 * pointer drag is checked with Playwright, see the package report).
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import type { DragEndEvent, DragOverEvent, DragStartEvent } from '@dnd-kit/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { findItemById } from '@/lib/workshopUtils';
import { personDragId, teamDragId, type PeopleDragData } from '@/lib/peopleDrop';
import type { WorkshopSource } from '@/lib/workshopServer';
import type { PlanField, WorkshopData } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeBreakout, makeGroup, makeWorkshop } from './test-helpers';
import { createFakeApi, type FakeApi } from './fake-api';

// The planner's DndContext, with its handlers kept for the test to call.
const dnd = vi.hoisted(() => ({ props: null as null | Record<string, (event: unknown) => void> }));
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>();
  const DndContext = (props: Parameters<typeof actual.DndContext>[0]) => {
    dnd.props = props as unknown as Record<string, (event: unknown) => void>;
    return createElement(actual.DndContext, props);
  };
  return { ...actual, DndContext };
});

const OWNER = 1;
const EDITOR = 2;
const VIEWER = 3;

const REGIE: PlanField = { id: 'f-tech', name: 'Regie', type: 'longtext', visibleTo: { teamIds: ['tech'] } };

const plan = (fields?: PlanField[]): WorkshopData => makeWorkshop({
  teams: [
    { id: 'tech', name: 'Technik', color: '#0891B2' },
    { id: 'mod', name: 'Moderation', color: '#7C3AED' },
  ],
  persons: [
    { id: 'a', name: 'Anna Berg', color: '#111111', teamId: 'tech' },
    { id: 'b', name: 'Ben Kurz', color: '#222222', teamId: 'tech' },
    { id: 'c', name: 'Carla Diaz', color: '#333333' },
    // The editor's own account.
    { id: 'x', name: 'Alex', color: '#555555', userId: EDITOR },
  ],
  ...(fields && { fields }),
  items: [
    makeBlock({ id: 'b1', title: 'Begrüßung', personIds: ['c'], ...(fields && { fieldValues: { 'f-tech': 'Licht aus' } }) }),
    makeBlock({ id: 'b2', title: 'Pause' }),
    makeGroup([makeBlock({ id: 'n1', title: 'Antrag B1' })], { id: 'g1', title: 'Block B' }),
    makeBreakout([makeBlock({ id: 'r1', laneIndex: 0, title: 'Forum 1' })], { id: 'br', title: 'Foren', lanes: 2 }),
  ],
});

const setup = (as: number, data = plan()) => {
  const api = createFakeApi({ users: [{ id: OWNER, name: 'Olga' }, { id: EDITOR, name: 'Alex' }, { id: VIEWER, name: 'Bea' }] });
  const session = api.addSession({ ownerId: OWNER, data, shares: { [EDITOR]: 'edit', [VIEWER]: 'view' }, publicToken: 'public-token' });
  setCsrfToken(api.loginAs(as));
  api.install();
  return { api, sessionId: session.id, source: { kind: 'session', id: session.id } as WorkshopSource };
};

const renderPlanner = (api: FakeApi, source: WorkshopSource) => {
  render(
    <AuthProvider initialState={api.authState()}>
      <LibraryProvider>
        <MemoryRouter initialEntries={['/s']}>
          <Toaster />
          <Routes>
            <Route path="/s" element={<WorkshopPlanner source={source} />} />
          </Routes>
        </MemoryRouter>
      </LibraryProvider>
    </AuthProvider>,
  );
};

const stored = (api: FakeApi, id: string) => api.sessions.get(id)!.data;
const itemOf = (data: WorkshopData, id: string) => findItemById(data.items, id)!;
const card = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!;
const toastWith = (text: string) => screen.findByText(text, {}, { timeout: 3000 });

const target = {
  item: (itemId: string) => ({ id: `people:${itemId}`, data: { current: { type: 'people-target', itemId } } }),
  room: (breakoutId: string, laneIndex: number) => ({ id: `${breakoutId}-lane-${laneIndex}`, data: { current: { type: 'breakout-lane', parentId: breakoutId, laneIndex } } }),
  team: (teamId: string | null) => ({ id: `team-drop:${teamId ?? ''}`, data: { current: { type: 'team-target', teamId } } }),
};
const person = (personId: string): PeopleDragData => ({ type: 'person', personId });
const team = (teamId: string): PeopleDragData => ({ type: 'team', teamId });

/** What dnd-kit sends for a drag from „Mitwirkende“ that ends over `over` (null: nowhere). */
const dragAndDrop = (data: PeopleDragData, over: { id: string; data: { current: unknown } } | null) => {
  const active = { id: data.type === 'person' ? personDragId(data.personId) : teamDragId(data.teamId), data: { current: data } };
  act(() => dnd.props!.onDragStart({ active, activatorEvent: new MouseEvent('pointerdown') } as unknown as DragStartEvent));
  act(() => dnd.props!.onDragOver({ active, over } as unknown as DragOverEvent));
  act(() => dnd.props!.onDragEnd({ active, over } as unknown as DragEndEvent));
};

/** Waits `ms` with React's updates (toasts, saves) inside act. */
const settle = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
});
beforeEach(() => clearAllStorage());
afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
  dnd.props = null;
});

describe('dropping persons and teams in the planner', () => {
  it('person → block: saved, shown, one undo step with an undo toast', async () => {
    const { api, sessionId, source } = setup(OWNER);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Begrüßung');

    dragAndDrop(person('a'), target.item('b1'));
    const toast = (await toastWith('people.drop.assigned')).closest('[data-sonner-toast]') as HTMLElement;
    await waitFor(() => expect(itemOf(stored(api, sessionId), 'b1').personIds).toEqual(['c', 'a']), { timeout: 4000 });
    expect(Array.from(card('b1').querySelectorAll('.person-avatar-list [title]')).map((element) => element.getAttribute('title')))
      .toEqual(['Carla Diaz', 'Anna Berg · Technik']);

    // The toast's „Rückgängig“ takes back exactly this drop.
    fireEvent.click(within(toast).getByRole('button', { name: 'actions.undo' }));
    await waitFor(() => expect(itemOf(stored(api, sessionId), 'b1').personIds).toEqual(['c']), { timeout: 4000 });
  }, 15_000);

  it('team → block: its current members, shown as the team pill; two drops are two undo steps', async () => {
    const { api, sessionId, source } = setup(OWNER);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Pause');

    dragAndDrop(team('tech'), target.item('b2'));
    await toastWith('people.drop.assignedTeam');
    expect(card('b2').querySelector('[data-team-pill="tech"]')).not.toBeNull();
    dragAndDrop(person('c'), target.item('b2'));
    await waitFor(() => expect(itemOf(stored(api, sessionId), 'b2').personIds).toEqual(['a', 'b', 'c']), { timeout: 4000 });

    fireEvent.click(screen.getAllByRole('button', { name: 'planner.undo' })[0]);
    await waitFor(() => expect(itemOf(stored(api, sessionId), 'b2').personIds).toEqual(['a', 'b']), { timeout: 4000 });
    fireEvent.click(screen.getAllByRole('button', { name: 'planner.undo' })[0]);
    await waitFor(() => expect(itemOf(stored(api, sessionId), 'b2')).not.toHaveProperty('personIds'), { timeout: 4000 });
  }, 15_000);

  it('rooms, group title cards and blocks in groups', async () => {
    const { api, sessionId, source } = setup(OWNER);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Begrüßung');

    dragAndDrop(person('c'), target.room('br', 1));
    await toastWith('people.drop.assignedRoom');
    dragAndDrop(person('a'), target.item('g1'));
    dragAndDrop(person('b'), target.item('n1'));
    await waitFor(() => {
      const data = stored(api, sessionId);
      expect(itemOf(data, 'br')).toMatchObject({ personIds: ['c'], lanePersons: { 1: ['c'] } });
      expect(itemOf(data, 'g1').personIds).toEqual(['a']);
      expect(itemOf(data, 'n1').personIds).toEqual(['b']);
    }, { timeout: 4000 });
  }, 15_000);

  it('already assigned: an info toast, no undo step, nothing saved', async () => {
    const { api, sessionId, source } = setup(OWNER);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Begrüßung');
    const puts = api.requests.filter((request) => request.method === 'PUT').length;

    dragAndDrop(person('c'), target.item('b1'));
    const toast = (await toastWith('people.drop.already')).closest('[data-sonner-toast]') as HTMLElement;
    expect(within(toast).queryByRole('button', { name: 'actions.undo' })).toBeNull();
    // Nowhere: nothing at all.
    dragAndDrop(person('c'), null);
    await settle(1500);
    expect(api.requests.filter((request) => request.method === 'PUT').length).toBe(puts);
    expect(itemOf(stored(api, sessionId), 'b1').personIds).toEqual(['c']);
    // Nothing to undo: the header offers no Undo.
    expect(screen.queryAllByRole('button', { name: 'planner.undo' }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
  }, 15_000);

  it('person → team and → „Ohne Team“ (owner), with undo', async () => {
    const { api, sessionId, source } = setup(OWNER, plan([REGIE]));
    renderPlanner(api, source);
    await screen.findByDisplayValue('Begrüßung');

    // The owner may let another account read „Regie“.
    dragAndDrop(person('x'), target.team('tech'));
    await toastWith('people.drop.movedToTeam');
    dragAndDrop(person('a'), target.team(null));
    await toastWith('people.drop.removedFromTeam');
    await waitFor(() => {
      const persons = stored(api, sessionId).persons;
      expect(persons.find((p) => p.id === 'x')?.teamId).toBe('tech');
      expect(persons.find((p) => p.id === 'a')).not.toHaveProperty('teamId');
    }, { timeout: 4000 });
    // Dropped on its own team: nothing, no toast.
    dragAndDrop(person('b'), target.team('tech'));
    fireEvent.click(screen.getAllByRole('button', { name: 'planner.undo' })[0]);
    await waitFor(() => expect(stored(api, sessionId).persons.find((p) => p.id === 'a')?.teamId).toBe('tech'), { timeout: 4000 });
  }, 15_000);

  it('an editor cannot move a person into a team that would widen a restricted field: refused like the form, nothing sent', async () => {
    const { api, sessionId, source } = setup(EDITOR, plan([REGIE]));
    renderPlanner(api, source);
    await screen.findByDisplayValue('Begrüßung');
    const teamPuts = () => api.requests.filter((request) => request.method === 'PUT'
      && JSON.stringify((request.body as { data?: WorkshopData }).data?.persons ?? []).includes('"userId":2,"teamId"'));

    dragAndDrop(person('x'), target.team('tech'));
    await toastWith('visibility.teamChangeBlocked');
    // Assigning (no team change) is fine for the editor.
    dragAndDrop(person('x'), target.item('b2'));
    await waitFor(() => expect(itemOf(stored(api, sessionId), 'b2').personIds).toEqual(['x']), { timeout: 4000 });
    const data = stored(api, sessionId);
    expect(data.persons.find((p) => p.id === 'x')).not.toHaveProperty('teamId');
    // The hidden field and its value are untouched.
    expect(data.fields).toEqual([REGIE]);
    expect(itemOf(data, 'b1').fieldValues).toEqual({ 'f-tech': 'Licht aus' });
    expect(teamPuts()).toHaveLength(0);
    expect(screen.queryByText('sync.rejected.title')).toBeNull();
  }, 15_000);

  it('viewers: nothing draggable, drops change nothing', async () => {
    const { api, sessionId, source } = setup(VIEWER);
    renderPlanner(api, source);
    await screen.findByText('Begrüßung');
    expect(document.querySelector('[data-person-drag], [data-team-drag]')).toBeNull();
    dragAndDrop(person('a'), target.item('b1'));
    await settle(300);
    expect(screen.queryByText('people.drop.assigned')).toBeNull();
    expect(itemOf(stored(api, sessionId), 'b1').personIds).toEqual(['c']);
  });

  it('the public link: nothing draggable, drops change nothing', async () => {
    const { api, sessionId } = setup(VIEWER);
    renderPlanner(api, { kind: 'public', token: 'public-token' } as WorkshopSource);
    await screen.findByText('Begrüßung');
    expect(document.querySelector('[data-person-drag], [data-team-drag], [data-people-drop]')).toBeNull();
    dragAndDrop(team('tech'), target.item('b1'));
    await settle(300);
    expect(screen.queryByText('people.drop.assignedTeam')).toBeNull();
    expect(itemOf(stored(api, sessionId), 'b1').personIds).toEqual(['c']);
  });
});
