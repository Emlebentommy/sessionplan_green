import { useEffect } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useWorkshop } from '@/hooks/useWorkshop';
import type { WorkshopSource } from '@/lib/workshopServer';
import { clearAllStorage, makeBlock, makeBreakout, makeGroup, makeWorkshop } from './test-helpers';
import { serveSession, stopServing, type ServedSession, type ServeSessionOptions } from './planner-session';
import { findItemById } from '@/lib/workshopUtils';
import { getAllItems } from '@/lib/workshop-days';
import { createEmptyWorkshop, type WorkshopData } from '@/types/workshop';

/*
 * Plan mutations of package PPL: default durations of categories
 * (`BlockType.defaultDuration`) and links of persons to accounts
 * (`Person.userId`), through `useWorkshop` and the fake API.
 */

type Hook = ReturnType<typeof useWorkshop>;

function Probe({ source, onReady }: { source: WorkshopSource; onReady: (hook: Hook) => void }) {
  const hook = useWorkshop(source);
  useEffect(() => onReady(hook), [hook, onReady]);
  return null;
}

let served: ServedSession;

const renderSession = async (data: WorkshopData, options?: ServeSessionOptions) => {
  served = serveSession(data, options);
  let hook!: Hook;
  render(
    <MemoryRouter>
      <Probe source={served.source} onReady={(next) => { hook = next; }} />
    </MemoryRouter>,
  );
  await waitFor(() => expect(hook.isLoading).toBe(false));
  return () => hook;
};

/** The plan as the fake API stores it (saves are debounced). */
const stored = (): WorkshopData => served.api.sessions.get(served.sessionId)!.data;

const plan = (): WorkshopData => ({
  ...createEmptyWorkshop(),
  blockTypes: [
    { id: 'talk', name: 'Vortrag', color: '#123456', defaultDuration: 30 },
    { id: 'plain', name: 'Frei', color: '#654321' },
  ],
  persons: [{ id: 'p1', name: 'Alex', color: '#1d4ed8', userId: 4 }],
});

describe('useWorkshop: default durations of categories', () => {
  beforeEach(() => clearAllStorage());
  afterEach(stopServing);

  it('removes the default with null and never stores null', async () => {
    const hook = await renderSession(plan());
    act(() => hook().updateBlockType('talk', { defaultDuration: null }));
    expect(hook().workshop.blockTypes[0]).toEqual({ id: 'talk', name: 'Vortrag', color: '#123456' });
    await waitFor(() => expect(stored().blockTypes[0]).toEqual({ id: 'talk', name: 'Vortrag', color: '#123456' }), { timeout: 4000 });
  });

  it('sets a valid default, ignores invalid ones and keeps it when other keys change', async () => {
    const hook = await renderSession(plan());
    act(() => hook().updateBlockType('plain', { defaultDuration: 45 }));
    expect(hook().workshop.blockTypes[1].defaultDuration).toBe(45);
    act(() => hook().updateBlockType('plain', { name: 'Neu' }));
    expect(hook().workshop.blockTypes[1]).toMatchObject({ name: 'Neu', defaultDuration: 45 });
    act(() => hook().updateBlockType('plain', { defaultDuration: 0 }));
    expect(hook().workshop.blockTypes[1]).not.toHaveProperty('defaultDuration');
  });

  it('adds a category with a valid default only', async () => {
    const hook = await renderSession(plan());
    act(() => { hook().addBlockType({ name: 'A', color: '#111111', defaultDuration: 20 }); });
    act(() => { hook().addBlockType({ name: 'B', color: '#222222', defaultDuration: 2.5 }); });
    const [, , a, b] = hook().workshop.blockTypes;
    expect(a).toMatchObject({ name: 'A', defaultDuration: 20 });
    expect(b).not.toHaveProperty('defaultDuration');
  });
});

describe('useWorkshop: persons linked to accounts', () => {
  beforeEach(() => clearAllStorage());
  afterEach(stopServing);

  it('adds a person for an account once and returns the existing person afterwards', async () => {
    const hook = await renderSession(plan());
    let first = '';
    act(() => { first = hook().addPerson({ name: 'Bea', color: '#047857', userId: 7 }); });
    let second = '';
    act(() => { second = hook().addPerson({ name: 'Bea again', color: '#047857', userId: 7 }); });
    expect(second).toBe(first);
    expect(hook().workshop.persons.filter((person) => person.userId === 7)).toHaveLength(1);
    let existing = '';
    act(() => { existing = hook().addPerson({ name: 'Alex 2', color: '#000000', userId: 4 }); });
    expect(existing).toBe('p1');
    expect(hook().workshop.persons).toHaveLength(2);
  });

  it('drops an invalid account id when adding', async () => {
    const hook = await renderSession(plan());
    act(() => { hook().addPerson({ name: 'Cem', color: '#000000', userId: 1.5 }); });
    expect(hook().workshop.persons.at(-1)).not.toHaveProperty('userId');
  });

  it('unlinks with userId undefined and keeps the person and its other keys', async () => {
    const hook = await renderSession(plan());
    act(() => hook().updatePerson('p1', { name: 'alex.m' }));
    expect(hook().workshop.persons[0]).toEqual({ id: 'p1', name: 'alex.m', color: '#1d4ed8', userId: 4 });
    act(() => hook().updatePerson('p1', { userId: undefined }));
    expect(hook().workshop.persons[0]).toEqual({ id: 'p1', name: 'alex.m', color: '#1d4ed8' });
    await waitFor(() => expect(stored().persons[0]).toEqual({ id: 'p1', name: 'alex.m', color: '#1d4ed8' }), { timeout: 4000 });
  });
});

/*
 * The assignment mutations shared by the "+" on cards (package PLUS) and drag
 * and drop (package DND): each call is one undo step of its own.
 */
describe('useWorkshop: assigning persons to items', () => {
  beforeEach(() => clearAllStorage());
  afterEach(stopServing);

  const assignPlan = (): WorkshopData => makeWorkshop({
    teams: [{ id: 'tech', name: 'Technik', color: '#0891B2' }, { id: 'empty', name: 'Leer', color: '#000000' }],
    persons: [
      { id: 'a', name: 'Anna', color: '#111111', teamId: 'tech' },
      { id: 'b', name: 'Ben', color: '#222222', teamId: 'tech' },
      { id: 'c', name: 'Cem', color: '#333333' },
      { id: 'o', name: 'Olga', color: '#444444', userId: 1 },
    ],
    items: [
      makeBlock({ id: 'b1', title: 'Begrüßung', personIds: ['c'] }),
      makeGroup([makeBlock({ id: 'g1b1', title: 'Im Block' })], { id: 'g1', title: 'Gruppe' }),
      makeBreakout([makeBlock({ id: 'r1', laneIndex: 0 }), makeBlock({ id: 'r2', laneIndex: 1 })], {
        id: 'br', lanes: 2, personIds: ['a', 'c'], lanePersons: { 0: ['a', 'c'], 1: ['c'] },
      }),
      makeBreakout([makeBlock({ id: 'same1' })], { id: 'same', lanes: 2, sameInAllBreakouts: true }),
    ],
    days: [
      { id: 'd1', title: 'Tag 1' },
      { id: 'd2', title: 'Tag 2', items: [makeBlock({ id: 'day2', title: 'Tag-2-Block' })] },
    ],
  } as Partial<WorkshopData>);
  const itemOf = (data: WorkshopData, id: string) => findItemById(getAllItems(data), id)!;

  it('appends only missing, known persons in their order as one step of its own', async () => {
    const hook = await renderSession(assignPlan());
    act(() => hook().updateItem('b1', { title: 'Neu' }));
    let key: string | null = null;
    act(() => { key = hook().assignPersons('b1', ['b', 'c', 'ghost', 'a']); });
    expect(key).toMatch(/^assign:b1:/);
    expect(itemOf(hook().workshop, 'b1').personIds).toEqual(['c', 'b', 'a']);
    expect(hook().latestUndoKey).toBe(key);
    // Nothing to add: no step, no change.
    let none: string | null = 'x';
    act(() => { none = hook().assignPersons('b1', ['a', 'b']); });
    expect(none).toBeNull();
    // Undo takes back the assignment only, not the title edit just before it.
    act(() => { hook().undo(); });
    expect(itemOf(hook().workshop, 'b1')).toMatchObject({ title: 'Neu', personIds: ['c'] });
    await waitFor(() => expect(itemOf(stored(), 'b1')).toMatchObject({ title: 'Neu', personIds: ['c'] }), { timeout: 4000 });
  });

  it('works for nested items, rooms and items of another day; null for unknown items and rooms', async () => {
    const hook = await renderSession(assignPlan());
    act(() => { hook().assignPersons('g1b1', ['a']); });
    act(() => { hook().assignPersons('day2', ['b']); });
    act(() => { hook().assignPersons('r2', ['c']); });
    expect(itemOf(hook().workshop, 'g1b1').personIds).toEqual(['a']);
    expect(itemOf(hook().workshop, 'day2').personIds).toEqual(['b']);
    expect(itemOf(hook().workshop, 'r2').personIds).toEqual(['c']);
    let results: Array<string | null> = [];
    act(() => {
      results = [
        hook().assignPersons('nope', ['a']),
        hook().assignPersons('b1', ['a'], 0), // not a breakout
        hook().assignPersons('br', ['a'], 2), // no such room
        hook().assignPersons('br', ['a'], -1),
        hook().assignPersons('same', ['a'], 0), // the same in all rooms: no rooms of their own
      ];
    });
    expect(results).toEqual([null, null, null, null, null]);
    await waitFor(() => expect(itemOf(stored(), 'day2').personIds).toEqual(['b']), { timeout: 4000 });
  });

  it('assigns to a room: the breakout and that room in one step', async () => {
    const hook = await renderSession(assignPlan());
    act(() => { hook().assignPersons('br', ['b'], 1); });
    expect(itemOf(hook().workshop, 'br')).toMatchObject({ personIds: ['a', 'c', 'b'], lanePersons: { 0: ['a', 'c'], 1: ['c', 'b'] } });
    act(() => { hook().undo(); });
    expect(itemOf(hook().workshop, 'br')).toMatchObject({ personIds: ['a', 'c'], lanePersons: { 0: ['a', 'c'], 1: ['c'] } });
  });

  it('takes persons off an item (and all rooms of a breakout) or off one room', async () => {
    const hook = await renderSession(assignPlan());
    act(() => { hook().unassignPersons('br', ['c'], 0); });
    expect(itemOf(hook().workshop, 'br')).toMatchObject({ personIds: ['a', 'c'], lanePersons: { 0: ['a'], 1: ['c'] } });
    act(() => { hook().unassignPersons('br', ['c']); });
    expect(itemOf(hook().workshop, 'br')).toMatchObject({ personIds: ['a'], lanePersons: { 0: ['a'], 1: [] } });
    let none: string | null = 'x';
    act(() => { none = hook().unassignPersons('b1', ['a']); });
    expect(none).toBeNull();
    act(() => { hook().undo(); });
    expect(itemOf(hook().workshop, 'br')).toMatchObject({ personIds: ['a', 'c'], lanePersons: { 0: ['a'], 1: ['c'] } });
  });

  it('assigns a whole team (its current members), null for unknown or empty teams', async () => {
    const hook = await renderSession(assignPlan());
    let key: string | null = null;
    act(() => { key = hook().assignTeam('b1', 'tech'); });
    expect(key).toMatch(/^assign-team:b1:/);
    expect(itemOf(hook().workshop, 'b1').personIds).toEqual(['c', 'a', 'b']);
    let results: Array<string | null> = [];
    act(() => { results = [hook().assignTeam('b1', 'tech'), hook().assignTeam('b1', 'empty'), hook().assignTeam('b1', 'gone')]; });
    expect(results).toEqual([null, null, null]);
    act(() => { expect(hook().undoStep(key!)).toBe(true); });
    expect(itemOf(hook().workshop, 'b1').personIds).toEqual(['c']);
  });

  it('creates and assigns a person as ONE undo step, with a normalized name and no team', async () => {
    const hook = await renderSession(assignPlan());
    let result: ReturnType<Hook['createPersonOnItem']> = null;
    act(() => { result = hook().createPersonOnItem('g1b1', { name: '  Karl   Otto ', color: '#0e7490', teamId: 'tech' } as never); });
    expect(result).toEqual({ personId: expect.any(String), stepKey: expect.stringMatching(/^assign-new:g1b1:/) });
    const created = hook().workshop.persons.at(-1)!;
    expect(created).toEqual({ id: result!.personId, name: 'Karl Otto', color: '#0e7490' });
    expect(itemOf(hook().workshop, 'g1b1').personIds).toEqual([created.id]);
    expect(hook().latestUndoKey).toBe(result!.stepKey);
    await waitFor(() => expect(stored().persons.some((person) => person.name === 'Karl Otto')).toBe(true), { timeout: 4000 });
    act(() => { hook().undo(); });
    expect(hook().workshop.persons.some((person) => person.name === 'Karl Otto')).toBe(false);
    expect(itemOf(hook().workshop, 'g1b1').personIds ?? []).toEqual([]);
    await waitFor(() => expect(stored().persons.some((person) => person.name === 'Karl Otto')).toBe(false), { timeout: 4000 });
  });

  it('links an account once: a person for it is reused (assigned only), and nothing happens when it is assigned already', async () => {
    const hook = await renderSession(assignPlan());
    let first: ReturnType<Hook['createPersonOnItem']> = null;
    act(() => { first = hook().createPersonOnItem('b1', { name: 'Olga Owner', color: '#000000', userId: 1 }); });
    expect(first).toEqual({ personId: 'o', stepKey: expect.stringMatching(/^assign:b1:/) });
    expect(hook().workshop.persons.filter((person) => person.userId === 1)).toHaveLength(1);
    expect(itemOf(hook().workshop, 'b1').personIds).toEqual(['c', 'o']);
    let again: ReturnType<Hook['createPersonOnItem']> = null;
    act(() => { again = hook().createPersonOnItem('b1', { name: 'Olga Owner', color: '#000000', userId: 1 }); });
    expect(again).toEqual({ personId: 'o', stepKey: null });
    // A new account: a linked person, in a room as well.
    let bea: ReturnType<Hook['createPersonOnItem']> = null;
    act(() => { bea = hook().createPersonOnItem('br', { name: 'Bea', color: '#047857', userId: 7 }, 1); });
    const person = hook().workshop.persons.find((entry) => entry.userId === 7)!;
    expect(person).toEqual({ id: bea!.personId, name: 'Bea', color: '#047857', userId: 7 });
    expect(itemOf(hook().workshop, 'br')).toMatchObject({ personIds: ['a', 'c', person.id], lanePersons: { 1: ['c', person.id] } });
  });

  it('refuses empty names and unknown items', async () => {
    const hook = await renderSession(assignPlan());
    let results: unknown[] = [];
    act(() => {
      results = [
        hook().createPersonOnItem('b1', { name: '   ', color: '#000000' }),
        hook().createPersonOnItem('nope', { name: 'Karl', color: '#000000' }),
        hook().createPersonOnItem('b1', { name: 'Karl', color: '#000000' }, 0),
      ];
    });
    expect(results).toEqual([null, null, null]);
    expect(hook().workshop.persons).toHaveLength(4);
  });

  it('changes nothing without edit permission', async () => {
    const hook = await renderSession(assignPlan(), { as: 'view' });
    let results: unknown[] = [];
    act(() => {
      results = [
        hook().assignPersons('b1', ['a']),
        hook().unassignPersons('b1', ['c']),
        hook().assignTeam('b1', 'tech'),
        hook().createPersonOnItem('b1', { name: 'Karl', color: '#000000' }),
      ];
    });
    expect(results).toEqual([null, null, null, null]);
    expect(itemOf(hook().workshop, 'b1').personIds).toEqual(['c']);
    expect(hook().workshop.persons).toHaveLength(4);
  });
});

/*
 * Moving a person into a team by dropping it there (package DND): one undo
 * step of its own; someone who is not the owner cannot make a move the
 * server would refuse (field visibility, like the person form).
 */
describe('useWorkshop: setPersonTeam', () => {
  beforeEach(() => clearAllStorage());
  afterEach(stopServing);

  const teamPlan = (fields?: WorkshopData['fields']): WorkshopData => makeWorkshop({
    teams: [{ id: 'tech', name: 'Technik', color: '#0891B2' }, { id: 'mod', name: 'Moderation', color: '#7C3AED' }],
    persons: [
      { id: 'a', name: 'Anna', color: '#111111', teamId: 'tech' },
      { id: 'c', name: 'Cem', color: '#333333' },
      // The guest's own account (GUEST_ID 2) and the owner (1).
      { id: 'g', name: 'Alex', color: '#555555', userId: 2 },
      { id: 'o', name: 'Olga', color: '#444444', userId: 1 },
    ],
    ...(fields && { fields }),
    items: [makeBlock({ id: 'b1', title: 'Begrüßung', ...(fields && { fieldValues: { 'f-tech': 'Licht aus' } }) })],
  });

  it('moves a person into a team and out of it, each one undo step (never merged)', async () => {
    const hook = await renderSession(teamPlan());
    let first: string | null = null;
    let second: string | null = null;
    act(() => { first = hook().setPersonTeam('c', 'mod'); });
    act(() => { second = hook().setPersonTeam('a', null); });
    expect(first).toMatch(/^person-team:c:/);
    expect(second).toMatch(/^person-team:a:/);
    expect(hook().workshop.persons.find((p) => p.id === 'c')).toMatchObject({ teamId: 'mod' });
    expect(hook().workshop.persons.find((p) => p.id === 'a')).not.toHaveProperty('teamId');
    await waitFor(() => expect(stored().persons.find((p) => p.id === 'c')?.teamId).toBe('mod'), { timeout: 4000 });
    // Undo of exactly the latest step; the older one stays.
    act(() => { hook().undoStep(first!); });
    expect(hook().workshop.persons.find((p) => p.id === 'a')).not.toHaveProperty('teamId');
    act(() => { hook().undoStep(second!); });
    expect(hook().workshop.persons.find((p) => p.id === 'a')).toMatchObject({ teamId: 'tech' });
    expect(hook().workshop.persons.find((p) => p.id === 'c')).toMatchObject({ teamId: 'mod' });
    act(() => { hook().undo(); });
    expect(hook().workshop.persons.find((p) => p.id === 'c')).not.toHaveProperty('teamId');
  });

  it('is null when nothing changes or the person or team is unknown', async () => {
    const hook = await renderSession(teamPlan());
    let results: unknown[] = [];
    act(() => {
      results = [
        hook().setPersonTeam('a', 'tech'),
        hook().setPersonTeam('c', null),
        hook().setPersonTeam('zz', 'tech'),
        hook().setPersonTeam('a', 'gone'),
      ];
    });
    expect(results).toEqual([null, null, null, null]);
    expect(hook().canUndo).toBe(false);
  });

  it('refuses an editor\'s move that would let another account read a restricted field; nothing is saved', async () => {
    const fields = [{ id: 'f-tech', name: 'Regie', type: 'longtext' as const, visibleTo: { teamIds: ['tech'] } }];
    const hook = await renderSession(teamPlan(fields), { as: 'edit' });
    const puts = () => served.api.requests.filter((request) => request.method === 'PUT').length;
    const before = puts();
    let refused: string | null = 'x';
    // Alex (the guest's own account) into „Technik“: the guest would read „Regie“.
    act(() => { refused = hook().setPersonTeam('g', 'tech'); });
    expect(refused).toBeNull();
    expect(hook().workshop.persons.find((p) => p.id === 'g')).not.toHaveProperty('teamId');
    // An unlinked person may move: no account gains access.
    let allowed: string | null = null;
    act(() => { allowed = hook().setPersonTeam('c', 'tech'); });
    expect(allowed).not.toBeNull();
    await waitFor(() => expect(stored().persons.find((p) => p.id === 'c')?.teamId).toBe('tech'), { timeout: 4000 });
    expect(stored().persons.find((p) => p.id === 'g')).not.toHaveProperty('teamId');
    expect(puts()).toBeGreaterThan(before);
    // No refused save: the server never saw the widening move.
    expect(hook().syncFailureReason).toBeNull();
  });

  it('lets the owner move anyone (the owner decides who reads a field)', async () => {
    const fields = [{ id: 'f-tech', name: 'Regie', type: 'longtext' as const, visibleTo: { teamIds: ['tech'] } }];
    const hook = await renderSession(teamPlan(fields));
    let key: string | null = null;
    act(() => { key = hook().setPersonTeam('g', 'tech'); });
    expect(key).not.toBeNull();
    await waitFor(() => expect(stored().persons.find((p) => p.id === 'g')?.teamId).toBe('tech'), { timeout: 4000 });
  });

  it('changes nothing without edit permission', async () => {
    const hook = await renderSession(teamPlan(), { as: 'view' });
    let result: string | null = 'x';
    act(() => { result = hook().setPersonTeam('c', 'tech'); });
    expect(result).toBeNull();
    expect(hook().workshop.persons.find((p) => p.id === 'c')).not.toHaveProperty('teamId');
  });
});
