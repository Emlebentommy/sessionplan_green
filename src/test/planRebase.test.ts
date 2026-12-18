/**
 * planRebase: the persons-only server change (strategy a) and the text-only
 * local edits (strategy b) that let the planner adopt a newer server state
 * without a conflict banner – and every case that must keep the banner.
 */
import { describe, expect, it } from 'vitest';
import {
  applyPersonsDelta,
  canApplyPersonsDelta,
  isEmptyPersonsDelta,
  jsonEqual,
  mergeLocalTextEdits,
  referencedPersonIds,
  serverPersonsDelta,
  type PersonsDelta,
} from '@/lib/planRebase';
import type { Person, PlanField, WorkshopData, WorkshopItem } from '@/types/workshop';
import { makeBlock, makeBreakout, makeGroup, makeWorkshop } from './test-helpers';

const clone = <T,>(value: T): T => structuredClone(value);

const olga: Person = { id: 'p-olga', name: 'Olga', color: '#111111', userId: 1 };
const manual: Person = { id: 'p-manual', name: 'Ines', color: '#222222' };
const bea: Person = { id: 'p-bea', name: 'Bea', color: '#333333', userId: 2 };
const carl: Person = { id: 'p-carl', name: 'Carl', color: '#444444', userId: 3 };

const regie: PlanField = { id: 'text-field', name: 'Regie', type: 'longtext', width: 'half' };
const links: PlanField = { id: 'links', name: 'Links', type: 'link' };

const plan = (items: WorkshopItem[], overrides: Partial<WorkshopData> = {}): WorkshopData =>
  makeWorkshop({ persons: [olga, manual, bea], fields: [regie, links], items, ...overrides });

describe('jsonEqual', () => {
  it('compares JSON data: key order free, undefined keys absent, arrays in order', () => {
    expect(jsonEqual({ a: 1, b: [1, { c: 'x' }] }, { b: [1, { c: 'x' }], a: 1 })).toBe(true);
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual({ a: 1 }, { a: '1' })).toBe(false);
    expect(jsonEqual({}, [])).toBe(false);
    expect(jsonEqual(null, {})).toBe(false);
  });
});

describe('serverPersonsDelta (a)', () => {
  const base = plan([makeBlock({ id: 'b1', personIds: ['p-olga'] })]);

  it('is empty for a version bump with identical data', () => {
    const delta = serverPersonsDelta(base, clone(base));
    expect(delta).toEqual({ added: [], removedIds: [] });
    expect(delta && isEmptyPersonsDelta(delta)).toBe(true);
  });

  it('finds linked persons appended at the end', () => {
    const incoming = { ...clone(base), persons: [...base.persons, carl] };
    expect(serverPersonsDelta(base, incoming)).toEqual({ added: [carl], removedIds: [] });
  });

  it('finds removed linked persons, also together with additions', () => {
    const incoming = { ...clone(base), persons: [olga, manual, carl] };
    expect(serverPersonsDelta(base, incoming)).toEqual({ added: [carl], removedIds: ['p-bea'] });
  });

  it('treats a missing persons list as none', () => {
    const { persons: _persons, ...withoutPersons } = clone(base);
    const noPersons = withoutPersons as WorkshopData;
    expect(serverPersonsDelta(noPersons, { ...clone(noPersons), persons: [carl] })).toEqual({ added: [carl], removedIds: [] });
  });

  it('is null when anything outside the persons changed', () => {
    const titled = clone(base);
    titled.items[0].title = 'Anders';
    expect(serverPersonsDelta(base, { ...titled, persons: [...base.persons, carl] })).toBeNull();
    const modified = clone(base);
    modified.workshop.lastModified = '2030-01-01T00:00:00.000Z';
    expect(serverPersonsDelta(base, modified)).toBeNull();
  });

  it('is null for every other persons change', () => {
    // A person without an account removed.
    expect(serverPersonsDelta(base, { ...clone(base), persons: [olga, bea] })).toBeNull();
    // A person renamed.
    expect(serverPersonsDelta(base, { ...clone(base), persons: [olga, { ...manual, name: 'Ines B.' }, bea] })).toBeNull();
    // Reordered.
    expect(serverPersonsDelta(base, { ...clone(base), persons: [manual, olga, bea] })).toBeNull();
    // Added in the middle.
    expect(serverPersonsDelta(base, { ...clone(base), persons: [olga, carl, manual, bea] })).toBeNull();
    // Added without an account, with an invalid account or with a taken id.
    expect(serverPersonsDelta(base, { ...clone(base), persons: [...base.persons, { id: 'p-x', name: 'X', color: '#000' }] })).toBeNull();
    expect(serverPersonsDelta(base, { ...clone(base), persons: [...base.persons, { ...carl, userId: 0 }] })).toBeNull();
    expect(serverPersonsDelta(base, { ...clone(base), persons: [olga, manual, { ...carl, id: 'p-bea' }] })).toBeNull();
    // A second person for an account that is linked already.
    expect(serverPersonsDelta(base, { ...clone(base), persons: [...base.persons, { ...carl, userId: 2 }] })).toBeNull();
    // The same new person twice.
    expect(serverPersonsDelta(base, { ...clone(base), persons: [...base.persons, carl, carl] })).toBeNull();
    // A linked person changed and kept.
    expect(serverPersonsDelta(base, { ...clone(base), persons: [olga, manual, { ...bea, color: '#999999' }] })).toBeNull();
  });
});

describe('referencedPersonIds', () => {
  it('collects assignments of every day at every depth, rooms and field audiences', () => {
    const data = plan(
      [makeGroup([makeBlock({ personIds: ['a'] })]), makeBreakout([], { lanePersons: { 0: ['b'], 1: ['c'] } })],
      {
        fields: [{ ...regie, visibleTo: { personIds: ['d'], teamIds: [] } }],
        days: [
          { id: 'day-1' },
          { id: 'day-2', items: [makeGroup([makeGroup([makeBlock({ personIds: ['e'] })])])] },
        ] as WorkshopData['days'],
      },
    );
    expect([...referencedPersonIds(data)].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('applyPersonsDelta / canApplyPersonsDelta', () => {
  const delta: PersonsDelta = { added: [carl], removedIds: ['p-bea'] };

  it('appends the added persons and drops the removed unreferenced ones', () => {
    const local = plan([makeBlock({ id: 'b1', notes: 'lokal' })]);
    expect(canApplyPersonsDelta(local, delta)).toBe(true);
    const next = applyPersonsDelta(local, delta);
    expect(next.persons.map((person) => person.id)).toEqual(['p-olga', 'p-manual', 'p-carl']);
    expect(next.items).toBe(local.items);
  });

  it('returns the same object for an empty delta and when nothing applies', () => {
    const local = plan([]);
    expect(applyPersonsDelta(local, { added: [], removedIds: [] })).toBe(local);
    const linkedAlready = { ...local, persons: [...local.persons, { ...carl, id: 'p-local-carl' }] };
    expect(applyPersonsDelta(linkedAlready, { added: [carl], removedIds: ['gone'] })).toBe(linkedAlready);
  });

  it('skips an added person whose account is linked locally already', () => {
    const local = { ...plan([]), persons: [olga, { id: 'p-mine', name: 'Carl M.', color: '#555555', userId: 3 }] };
    expect(canApplyPersonsDelta(local, { added: [carl], removedIds: [] })).toBe(true);
    expect(applyPersonsDelta(local, { added: [carl], removedIds: [] }).persons.map((p) => p.id)).toEqual(['p-olga', 'p-mine']);
  });

  it('cannot apply when a removed person is assigned, in a room, names a field audience or is in a team locally', () => {
    const removeBea: PersonsDelta = { added: [], removedIds: ['p-bea'] };
    expect(canApplyPersonsDelta(plan([makeGroup([makeBlock({ personIds: ['p-bea'] })])]), removeBea)).toBe(false);
    expect(canApplyPersonsDelta(plan([makeBreakout([], { lanePersons: { 1: ['p-bea'] } })]), removeBea)).toBe(false);
    expect(canApplyPersonsDelta(plan([], { fields: [{ ...regie, visibleTo: { personIds: ['p-bea'], teamIds: [] } }] }), removeBea)).toBe(false);
    expect(canApplyPersonsDelta({ ...plan([]), persons: [olga, { ...bea, teamId: 't1' }] }, removeBea)).toBe(false);
    // Gone locally already: nothing to remove.
    expect(canApplyPersonsDelta({ ...plan([]), persons: [olga] }, removeBea)).toBe(true);
  });

  it('cannot apply when an added id is taken by another local person', () => {
    const local = { ...plan([]), persons: [olga, { id: 'p-carl', name: 'Anders', color: '#000000' }] };
    expect(canApplyPersonsDelta(local, { added: [carl], removedIds: [] })).toBe(false);
  });

  it('maps a history state the same way, keeping persons that state still references', () => {
    const older = plan([makeBlock({ id: 'b1', personIds: ['p-bea'] })]);
    const mapped = applyPersonsDelta(older, delta);
    expect(mapped.persons.map((person) => person.id)).toEqual(['p-olga', 'p-manual', 'p-bea', 'p-carl']);
  });
});

describe('mergeLocalTextEdits (b)', () => {
  const nested = makeBlock({ id: 'n1', title: 'Im Raum', notes: '' });
  const baseOf = () => plan(
    [
      makeBlock({ id: 'b1', title: 'Start', notes: 'alt' }),
      makeGroup([makeBlock({ id: 'g1', title: 'In Gruppe' })], { id: 'g' }),
      makeBreakout([{ ...nested, laneIndex: 1 }], { id: 'r' }),
    ],
    {
      days: [
        { id: 'day-1' },
        { id: 'day-2', items: [makeBlock({ id: 'd2', title: 'Tag 2', fieldValues: { 'text-field': 'Licht' } })] },
      ] as WorkshopData['days'],
    },
  );

  const edit = (data: WorkshopData, id: string, change: (item: WorkshopItem) => void): WorkshopData => {
    const next = clone(data);
    const visit = (items: WorkshopItem[]) => items.forEach((item) => {
      if (item.id === id) change(item);
      if (item.children) visit(item.children);
    });
    visit(next.items);
    next.days?.forEach((day) => visit(day.items ?? []));
    next.workshop.lastModified = new Date(Date.parse(next.workshop.lastModified) + 1000).toISOString();
    return next;
  };

  it('lays text edits over a structural server change (all days, nested items)', () => {
    const base = baseOf();
    let local = edit(base, 'b1', (item) => { item.notes = 'neu'; });
    local = edit(local, 'n1', (item) => { item.title = 'Raum neu'; });
    local = edit(local, 'd2', (item) => { item.fieldValues = { 'text-field': 'Licht aus' }; });
    let remote = edit(base, 'g1', (item) => { item.duration = 45; });
    remote = { ...remote, persons: [...remote.persons, carl] };

    const result = mergeLocalTextEdits(base, local, remote, '2031-02-03T04:05:06.000Z');
    expect(result.kind).toBe('merged');
    if (result.kind !== 'merged') return;
    expect(result.applied.map((e) => `${e.itemId}:${e.key}`).sort()).toEqual(['b1:notes', 'd2:field:text-field', 'n1:title']);
    expect(result.data.items[0].notes).toBe('neu');
    expect(result.data.items[1].children?.[0].duration).toBe(45);
    expect(result.data.items[2].children?.[0].title).toBe('Raum neu');
    expect(result.data.days?.[1].items?.[0].fieldValues).toEqual({ 'text-field': 'Licht aus' });
    expect(result.data.persons.at(-1)).toEqual(carl);
    expect(result.data.workshop.lastModified).toBe('2031-02-03T04:05:06.000Z');
    // Deterministic.
    expect(mergeLocalTextEdits(base, local, remote, '2031-02-03T04:05:06.000Z')).toEqual(result);
  });

  it('drops an emptied own text field value and takes over an emptied note', () => {
    const base = baseOf();
    let local = edit(base, 'd2', (item) => { item.fieldValues = {}; });
    local = edit(local, 'b1', (item) => { item.notes = ''; });
    const remote = edit(base, 'b1', (item) => { item.duration = 5; });
    const result = mergeLocalTextEdits(base, local, remote);
    expect(result.kind).toBe('merged');
    if (result.kind !== 'merged') return;
    expect(result.data.days?.[1].items?.[0].fieldValues).toBeUndefined();
    expect(result.data.items[0]).toMatchObject({ notes: '', duration: 5 });
  });

  it('ignores lastModified and adopts the server state when nothing differs', () => {
    const base = baseOf();
    const local = edit(base, 'b1', () => {});
    const remote = edit(base, 'g1', (item) => { item.title = 'Fremd'; });
    const result = mergeLocalTextEdits(base, local, remote);
    expect(result).toEqual({ kind: 'merged', data: remote, applied: [] });
  });

  it('skips an edit the server has already', () => {
    const base = baseOf();
    const local = edit(base, 'b1', (item) => { item.notes = 'gleich'; });
    const remote = edit(base, 'b1', (item) => { item.notes = 'gleich'; item.duration = 20; });
    const result = mergeLocalTextEdits(base, local, remote);
    expect(result).toMatchObject({ kind: 'merged', applied: [] });
    if (result.kind === 'merged') expect(result.data).toBe(remote);
  });

  it('clashes when the server changed the same text', () => {
    const base = baseOf();
    const local = edit(base, 'b1', (item) => { item.notes = 'mein Text'; });
    const remote = edit(base, 'b1', (item) => { item.notes = 'dein Text'; });
    expect(mergeLocalTextEdits(base, local, remote)).toEqual({
      kind: 'clash',
      edits: [{ itemId: 'b1', key: 'notes', value: 'mein Text' }],
    });
  });

  it('clashes when the item is gone on the server', () => {
    const base = baseOf();
    const local = edit(base, 'g1', (item) => { item.title = 'Neu'; });
    const remote = clone(base);
    remote.items[1].children = [];
    expect(mergeLocalTextEdits(base, local, remote).kind).toBe('clash');
  });

  it('clashes when the text field was removed or is no text field any more on the server', () => {
    const base = baseOf();
    const local = edit(base, 'd2', (item) => { item.fieldValues = { 'text-field': 'Licht an' }; });
    expect(mergeLocalTextEdits(base, local, { ...clone(base), fields: [links] }).kind).toBe('clash');
    expect(mergeLocalTextEdits(base, local, { ...clone(base), fields: [{ ...regie, type: 'link' }, links] }).kind).toBe('clash');
  });

  it('is notTextOnly for every local change that is not a text', () => {
    const base = baseOf();
    const remote = clone(base);
    const cases: WorkshopData[] = [
      edit(base, 'b1', (item) => { item.duration = 99; }),
      edit(base, 'b1', (item) => { item.personIds = ['p-olga']; }),
      { ...clone(base), fields: [{ ...regie, width: 'full' }, links] },
      { ...clone(base), workshop: { ...base.workshop, title: 'Neuer Sessiontitel' } },
      edit(base, 'b1', (item) => { item.fieldValues = { links: [{ url: 'https://example.org' }] }; }),
      { ...clone(base), items: base.items.slice(1) },
      { ...clone(base), persons: [olga] },
    ];
    for (const local of cases) expect(mergeLocalTextEdits(base, local, remote)).toEqual({ kind: 'notTextOnly' });
  });
});
