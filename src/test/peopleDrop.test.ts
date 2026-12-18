/**
 * Package DND (pure parts): what dropping a person or team from
 * „Mitwirkende“ does (resolver), the targets behind droppable data, the
 * hover states, moving a person into a team, the person-form/drop field
 * visibility check, the touch activation of person/team rows, and the words
 * (toasts, chips, announcements; names never read by i18next).
 */
import { describe, expect, it } from 'vitest';
import type { Active, Announcements, Over } from '@dnd-kit/core';
import {
  isPeopleDragData,
  isPeopleDragId,
  peopleDropStateOf,
  peopleDropTargetOf,
  peopleTargetId,
  personDragId,
  resolvePeopleDrop,
  teamDragId,
  teamTargetId,
  withPersonTeam,
  type PeopleDropContext,
} from '@/lib/peopleDrop';
import { personTeamViolation } from '@/lib/plan-fields';
import { plannerPointerOptions, PEOPLE_TOUCH_SWIPE_PX } from '@/lib/plannerSensors';
import { peopleAnnouncements, peopleDropChipText, peopleDropMessage, safePeopleT, type PeopleNames } from '@/modules/planner/peopleDropText';
import type { PlanField, Person, Team } from '@/types/workshop';
import { makeBlock, makeBreakout, makeGroup } from './test-helpers';

const teams: Team[] = [
  { id: 'tech', name: 'Technik', color: '#0891B2' },
  { id: 'mod', name: 'Moderation', color: '#7C3AED' },
  { id: 'empty', name: 'Leer', color: '#111111' },
];
const persons: Person[] = [
  { id: 'a', name: 'Anna Berg', color: '#111111', teamId: 'tech' },
  { id: 'b', name: 'Ben Kurz', color: '#222222', teamId: 'tech' },
  { id: 'c', name: 'Carla Diaz', color: '#333333' },
  { id: 'd', name: 'Dora Ernst', color: '#444444', teamId: 'gone' },
];
const nested = makeBlock({ id: 'n1', title: 'Antrag B1', personIds: ['a'] });
const group = makeGroup([nested], { id: 'g1', title: 'Block B', personIds: [] });
const breakout = makeBreakout([makeBlock({ id: 'r1', laneIndex: 0 })], {
  id: 'br', title: 'Foren', lanes: 3, personIds: ['a'], lanePersons: { 0: ['a'] }, laneNames: { 1: 'Saal Nord' },
});
const sameInAll = makeBreakout([], { id: 'same', lanes: 2, sameInAllBreakouts: true });
const items = [
  makeBlock({ id: 'b1', title: 'Begrüßung', personIds: ['c'] }),
  makeBlock({ id: 'b2', title: '  ', personIds: ['a', 'b'] }),
  group,
  breakout,
  sameInAll,
];
const context: PeopleDropContext = { items, persons, teams };
const person = (personId: string) => ({ type: 'person', personId }) as const;
const team = (teamId: string) => ({ type: 'team', teamId }) as const;

describe('ids and drag data', () => {
  it('builds ids that block-drag code never mistakes for lanes, containers or items', () => {
    expect(personDragId('a')).toBe('person:a');
    expect(teamDragId('tech')).toBe('team:tech');
    expect(peopleTargetId('b1')).toBe('people:b1');
    expect(teamTargetId('tech')).toBe('team-drop:tech');
    expect(teamTargetId(null)).toBe('team-drop:');
    for (const id of [personDragId('a'), teamDragId('t'), peopleTargetId('b'), teamTargetId(null)]) {
      expect(id).not.toContain('-lane-');
      expect(id.startsWith('container-')).toBe(false);
    }
    expect(isPeopleDragId('person:a')).toBe(true);
    expect(isPeopleDragId('team:t')).toBe(true);
    expect(isPeopleDragId('1700000000-abc')).toBe(false);
    expect(isPeopleDragId(42)).toBe(false);
  });

  it('tells person/team drag data from every other drag', () => {
    expect(isPeopleDragData({ type: 'person', personId: 'a' })).toBe(true);
    expect(isPeopleDragData({ type: 'team', teamId: 't' })).toBe(true);
    expect(isPeopleDragData({ type: 'person' })).toBe(false);
    expect(isPeopleDragData({ type: 'team', teamId: 3 })).toBe(false);
    expect(isPeopleDragData({ type: 'blocktype' })).toBe(false);
    expect(isPeopleDragData({ parentId: null, laneIndex: 0, sortable: {} })).toBe(false);
    expect(isPeopleDragData(undefined)).toBe(false);
    expect(isPeopleDragData(null)).toBe(false);
  });

  it('reads the target from each droppable shape', () => {
    expect(peopleDropTargetOf({ data: { current: { type: 'people-target', itemId: 'b1' } } })).toEqual({ kind: 'item', itemId: 'b1' });
    expect(peopleDropTargetOf({ data: { current: { type: 'breakout-lane', parentId: 'br', laneIndex: 2 } } }))
      .toEqual({ kind: 'room', breakoutId: 'br', laneIndex: 2 });
    expect(peopleDropTargetOf({ data: { current: { type: 'team-target', teamId: 'tech' } } })).toEqual({ kind: 'team', teamId: 'tech' });
    expect(peopleDropTargetOf({ data: { current: { type: 'team-target', teamId: null } } })).toEqual({ kind: 'team', teamId: null });
    // Block-drag droppables and malformed data are no targets.
    expect(peopleDropTargetOf({ data: { current: { containerId: 'g1' } } })).toBeNull();
    expect(peopleDropTargetOf({ data: { current: { sortable: {}, parentId: null } } })).toBeNull();
    expect(peopleDropTargetOf({ data: { current: { type: 'team-target' } } })).toBeNull();
    expect(peopleDropTargetOf({ data: { current: { type: 'people-target', itemId: 7 } } })).toBeNull();
    expect(peopleDropTargetOf({ data: {} })).toBeNull();
    expect(peopleDropTargetOf(null)).toBeNull();
  });
});

describe('resolvePeopleDrop: cards', () => {
  it('assigns a person to a block, nested block, group title card and breakout header', () => {
    expect(resolvePeopleDrop(person('a'), { kind: 'item', itemId: 'b1' }, context))
      .toEqual({ kind: 'assign', itemId: 'b1', personId: 'a', personIds: ['a'], total: 1 });
    expect(resolvePeopleDrop(person('c'), { kind: 'item', itemId: 'n1' }, context))
      .toMatchObject({ kind: 'assign', itemId: 'n1', personIds: ['c'] });
    expect(resolvePeopleDrop(person('c'), { kind: 'item', itemId: 'g1' }, context))
      .toMatchObject({ kind: 'assign', itemId: 'g1', personIds: ['c'] });
    expect(resolvePeopleDrop(person('b'), { kind: 'item', itemId: 'br' }, context))
      .toMatchObject({ kind: 'assign', itemId: 'br', personIds: ['b'] });
  });

  it('does nothing for someone already assigned', () => {
    expect(resolvePeopleDrop(person('c'), { kind: 'item', itemId: 'b1' }, context))
      .toEqual({ kind: 'already', itemId: 'b1', personId: 'c' });
    expect(resolvePeopleDrop(person('a'), { kind: 'item', itemId: 'n1' }, context)).toMatchObject({ kind: 'already' });
  });

  it('assigns a team\'s current members: all, the missing ones, or nothing', () => {
    expect(resolvePeopleDrop(team('tech'), { kind: 'item', itemId: 'b1' }, context))
      .toEqual({ kind: 'assign', itemId: 'b1', teamId: 'tech', personIds: ['a', 'b'], total: 2 });
    expect(resolvePeopleDrop(team('tech'), { kind: 'item', itemId: 'n1' }, context))
      .toEqual({ kind: 'assign', itemId: 'n1', teamId: 'tech', personIds: ['b'], total: 2 });
    expect(resolvePeopleDrop(team('tech'), { kind: 'item', itemId: 'b2' }, context))
      .toEqual({ kind: 'already', itemId: 'b2', teamId: 'tech' });
    expect(resolvePeopleDrop(team('empty'), { kind: 'item', itemId: 'b1' }, context)).toEqual({ kind: 'team-empty', teamId: 'empty' });
  });

  it('ignores unknown persons, teams and items', () => {
    expect(resolvePeopleDrop(person('zz'), { kind: 'item', itemId: 'b1' }, context)).toBeNull();
    expect(resolvePeopleDrop(team('gone'), { kind: 'item', itemId: 'b1' }, context)).toBeNull();
    expect(resolvePeopleDrop(person('a'), { kind: 'item', itemId: 'nope' }, context)).toBeNull();
    expect(resolvePeopleDrop(person('a'), null, context)).toBeNull();
  });
});

describe('resolvePeopleDrop: rooms', () => {
  it('puts a person into a room and the breakout\'s own persons, or says it is there already', () => {
    expect(resolvePeopleDrop(person('c'), { kind: 'room', breakoutId: 'br', laneIndex: 1 }, context))
      .toEqual({ kind: 'assign', itemId: 'br', laneIndex: 1, personId: 'c', personIds: ['c'], total: 1 });
    // In the breakout but not in this room: added to the room.
    expect(resolvePeopleDrop(person('a'), { kind: 'room', breakoutId: 'br', laneIndex: 1 }, context))
      .toMatchObject({ kind: 'assign', laneIndex: 1, personIds: ['a'] });
    expect(resolvePeopleDrop(person('a'), { kind: 'room', breakoutId: 'br', laneIndex: 0 }, context))
      .toEqual({ kind: 'already', itemId: 'br', laneIndex: 0, personId: 'a' });
    expect(resolvePeopleDrop(team('tech'), { kind: 'room', breakoutId: 'br', laneIndex: 0 }, context))
      .toEqual({ kind: 'assign', itemId: 'br', laneIndex: 0, teamId: 'tech', personIds: ['b'], total: 2 });
  });

  it('has no rooms in „Alle Räume gleich“, beyond the rooms, or on other items', () => {
    expect(resolvePeopleDrop(person('a'), { kind: 'room', breakoutId: 'same', laneIndex: 0 }, context)).toBeNull();
    expect(resolvePeopleDrop(person('a'), { kind: 'room', breakoutId: 'br', laneIndex: 3 }, context)).toBeNull();
    expect(resolvePeopleDrop(person('a'), { kind: 'room', breakoutId: 'br', laneIndex: -1 }, context)).toBeNull();
    expect(resolvePeopleDrop(person('a'), { kind: 'room', breakoutId: 'br', laneIndex: 0.5 }, context)).toBeNull();
    expect(resolvePeopleDrop(person('a'), { kind: 'room', breakoutId: 'b1', laneIndex: 0 }, context)).toBeNull();
  });
});

describe('resolvePeopleDrop: teams', () => {
  it('moves a person into another team or out of its team', () => {
    expect(resolvePeopleDrop(person('c'), { kind: 'team', teamId: 'tech' }, context)).toEqual({ kind: 'move', personId: 'c', teamId: 'tech' });
    expect(resolvePeopleDrop(person('a'), { kind: 'team', teamId: 'mod' }, context)).toEqual({ kind: 'move', personId: 'a', teamId: 'mod' });
    expect(resolvePeopleDrop(person('a'), { kind: 'team', teamId: null }, context)).toEqual({ kind: 'move', personId: 'a', teamId: null });
  });

  it('does nothing for the own team (an unknown team counts as none)', () => {
    expect(resolvePeopleDrop(person('a'), { kind: 'team', teamId: 'tech' }, context)).toEqual({ kind: 'same-team', personId: 'a', teamId: 'tech' });
    expect(resolvePeopleDrop(person('c'), { kind: 'team', teamId: null }, context)).toEqual({ kind: 'same-team', personId: 'c', teamId: null });
    expect(resolvePeopleDrop(person('d'), { kind: 'team', teamId: null }, context)).toMatchObject({ kind: 'same-team' });
    expect(resolvePeopleDrop(person('d'), { kind: 'team', teamId: 'mod' }, context)).toMatchObject({ kind: 'move' });
  });

  it('refuses with the person form\'s reason, asked only when the team changes', () => {
    const asked: Array<[string, string | null]> = [];
    const teamWarning = (candidate: Person, teamId: string | null) => {
      asked.push([candidate.id, teamId]);
      return teamId === 'mod' ? 'Nur die Eigentümer*in' : null;
    };
    expect(resolvePeopleDrop(person('a'), { kind: 'team', teamId: 'mod' }, { ...context, teamWarning }))
      .toEqual({ kind: 'blocked', personId: 'a', teamId: 'mod', message: 'Nur die Eigentümer*in' });
    expect(resolvePeopleDrop(person('a'), { kind: 'team', teamId: null }, { ...context, teamWarning })).toMatchObject({ kind: 'move' });
    expect(resolvePeopleDrop(person('a'), { kind: 'team', teamId: 'tech' }, { ...context, teamWarning })).toMatchObject({ kind: 'same-team' });
    expect(asked).toEqual([['a', 'mod'], ['a', null]]);
  });

  it('takes no team onto a team, and no unknown team', () => {
    expect(resolvePeopleDrop(team('tech'), { kind: 'team', teamId: 'mod' }, context)).toBeNull();
    expect(resolvePeopleDrop(person('a'), { kind: 'team', teamId: 'gone' }, context)).toBeNull();
  });
});

describe('hover states', () => {
  it('maps drops to what a target shows', () => {
    expect(peopleDropStateOf({ kind: 'assign', itemId: 'x', personIds: ['a'], total: 1 })).toBe('add');
    expect(peopleDropStateOf({ kind: 'move', personId: 'a', teamId: null })).toBe('add');
    expect(peopleDropStateOf({ kind: 'already', itemId: 'x' })).toBe('already');
    expect(peopleDropStateOf({ kind: 'blocked', personId: 'a', teamId: 't', message: '' })).toBe('blocked');
    expect(peopleDropStateOf({ kind: 'same-team', personId: 'a', teamId: null })).toBe('same');
    expect(peopleDropStateOf({ kind: 'team-empty', teamId: 't' })).toBeNull();
    expect(peopleDropStateOf(null)).toBeNull();
  });
});

describe('withPersonTeam', () => {
  const data = { persons, teams };
  it('moves a person and stores no empty teamId', () => {
    expect(withPersonTeam(data, 'c', 'mod')!.persons.find((p) => p.id === 'c')).toEqual({ ...persons[2], teamId: 'mod' });
    const out = withPersonTeam(data, 'a', null)!.persons.find((p) => p.id === 'a')!;
    expect(out).not.toHaveProperty('teamId');
    // Others untouched (same objects).
    expect(withPersonTeam(data, 'a', null)!.persons[1]).toBe(persons[1]);
  });

  it('is null when nothing changes', () => {
    expect(withPersonTeam(data, 'a', 'tech')).toBeNull();
    expect(withPersonTeam(data, 'c', null)).toBeNull();
    expect(withPersonTeam(data, 'd', null)).toBeNull();
    expect(withPersonTeam(data, 'zz', 'tech')).toBeNull();
    expect(withPersonTeam(data, 'a', 'gone')).toBeNull();
  });
});

describe('personTeamViolation (the person form and the drop share it)', () => {
  const OWNER = 1;
  const fields: PlanField[] = [{ id: 'f', name: 'Regie', type: 'longtext', visibleTo: { teamIds: ['tech'] } }];
  const linked: Person[] = [
    { id: 'o', name: 'Olga', color: '#111111', userId: OWNER },
    { id: 'x', name: 'Alex', color: '#222222', userId: 2 },
    { id: 'y', name: 'Yuri', color: '#333333', userId: 3, teamId: 'tech' },
    { id: 'p', name: 'Paula', color: '#444444' },
  ];

  it('refuses moving a linked person into a team that reads a restricted field', () => {
    expect(personTeamViolation({ fields, persons: linked }, 'x', 'tech', OWNER)).toBe('widened');
    // Out of it, an unlinked person, or the owner: nobody new reads it.
    expect(personTeamViolation({ fields, persons: linked }, 'y', null, OWNER)).toBeNull();
    expect(personTeamViolation({ fields, persons: linked }, 'p', 'tech', OWNER)).toBeNull();
    expect(personTeamViolation({ fields, persons: linked }, 'o', 'tech', OWNER)).toBeNull();
    expect(personTeamViolation({ fields: [], persons: linked }, 'x', 'tech', OWNER)).toBeNull();
  });

  it('counts fields hidden from this person too', () => {
    const hidden = [{ teamIds: ['mod'] }];
    expect(personTeamViolation({ fields: [], persons: linked }, 'x', 'mod', OWNER, hidden)).toBe('widened');
    expect(personTeamViolation({ fields: [], persons: linked }, 'x', 'tech', OWNER, hidden)).toBeNull();
  });
});

describe('touch activation of person/team rows', () => {
  const options = { activationConstraint: { distance: 8 } };
  const pointer = (pointerType: string) => ({ pointerType }) as unknown as Event;

  it('asks a sideways swipe for a touch on a person or team row', () => {
    for (const active of ['person:a', 'team:t']) {
      expect(plannerPointerOptions({ active, event: pointer('touch'), options })).toEqual({
        activationConstraint: { distance: { x: PEOPLE_TOUCH_SWIPE_PX }, tolerance: { y: PEOPLE_TOUCH_SWIPE_PX } },
      });
    }
  });

  it('keeps the configured activation for block drags and for mouse and pen', () => {
    expect(plannerPointerOptions({ active: 'block-1', event: pointer('touch'), options })).toBe(options);
    expect(plannerPointerOptions({ active: 'person:a', event: pointer('mouse'), options })).toBe(options);
    expect(plannerPointerOptions({ active: 'person:a', event: pointer('pen'), options })).toBe(options);
  });
});

describe('words of a drop', () => {
  // Like the app's t: "key {values…}" with the values interpolated.
  const t = (key: string, options?: Record<string, unknown>) =>
    [key, ...Object.entries(options ?? {}).map(([name, value]) => `${name}=${String(value)}`)].join(' ');
  const tSafe = safePeopleT(t);
  const names: PeopleNames = { items, persons, teams };

  it('names the person, team, card and room', () => {
    expect(peopleDropMessage({ kind: 'assign', itemId: 'b1', personId: 'a', personIds: ['a'], total: 1 }, names, tSafe))
      .toBe('people.drop.assigned person=Anna Berg item=Begrüßung');
    expect(peopleDropMessage({ kind: 'assign', itemId: 'b1', teamId: 'tech', personIds: ['a', 'b'], total: 2 }, names, tSafe))
      .toBe('people.drop.assignedTeam team=Technik item=Begrüßung');
    expect(peopleDropMessage({ kind: 'assign', itemId: 'b1', teamId: 'tech', personIds: ['b'], total: 2 }, names, tSafe))
      .toBe('people.drop.assignedTeamPartial team=Technik item=Begrüßung count=1');
    expect(peopleDropMessage({ kind: 'assign', itemId: 'br', laneIndex: 1, personId: 'c', personIds: ['c'], total: 1 }, names, tSafe))
      .toBe('people.drop.assignedRoom person=Carla Diaz room=Saal Nord');
    expect(peopleDropMessage({ kind: 'assign', itemId: 'br', laneIndex: 2, teamId: 'tech', personIds: ['a', 'b'], total: 2 }, names, tSafe))
      .toBe('people.drop.assignedTeamRoom team=Technik room=block.room 3');
    expect(peopleDropMessage({ kind: 'assign', itemId: 'br', laneIndex: 0, teamId: 'tech', personIds: ['b'], total: 2 }, names, tSafe))
      .toBe('people.drop.assignedTeamRoomPartial team=Technik room=block.room 1 count=1');
    // An untitled card.
    expect(peopleDropMessage({ kind: 'already', itemId: 'b2', personId: 'a' }, names, tSafe))
      .toBe('people.drop.already person=Anna Berg item=people.drop.untitled');
    expect(peopleDropMessage({ kind: 'already', itemId: 'b2', teamId: 'tech' }, names, tSafe))
      .toBe('people.drop.alreadyTeam team=Technik item=people.drop.untitled');
    expect(peopleDropMessage({ kind: 'already', itemId: 'br', laneIndex: 0, personId: 'a' }, names, tSafe))
      .toBe('people.drop.alreadyRoom person=Anna Berg room=block.room 1');
    expect(peopleDropMessage({ kind: 'team-empty', teamId: 'empty' }, names, tSafe)).toBe('people.drop.teamEmpty team=Leer');
    expect(peopleDropMessage({ kind: 'move', personId: 'c', teamId: 'mod' }, names, tSafe)).toBe('people.drop.movedToTeam person=Carla Diaz team=Moderation');
    expect(peopleDropMessage({ kind: 'move', personId: 'a', teamId: null }, names, tSafe)).toBe('people.drop.removedFromTeam person=Anna Berg');
    expect(peopleDropMessage({ kind: 'blocked', personId: 'a', teamId: 'mod', message: 'Grund' }, names, tSafe)).toBe('Grund');
    expect(peopleDropMessage({ kind: 'same-team', personId: 'a', teamId: 'tech' }, names, tSafe)).toBeNull();
  });

  it('never lets i18next read a name (placeholders and nesting stay text)', async () => {
    const i18next = (await import('i18next')).default.createInstance();
    await i18next.init({ lng: 'de', resources: { de: { translation: { people: { drop: { assigned: '„{{person}}“ zu „{{item}}“ hinzugefügt' } } } } }, interpolation: { escapeValue: false } });
    const tricky: PeopleNames = {
      items: [makeBlock({ id: 'x', title: '$t(people.drop.assigned)' })],
      persons: [{ id: 'q', name: 'Q {{item}} Q', color: '#000000' }],
      teams: [],
    };
    const real = safePeopleT((key, options) => i18next.t(key, options) as string);
    expect(peopleDropMessage({ kind: 'assign', itemId: 'x', personId: 'q', personIds: ['q'], total: 1 }, tricky, real))
      .toBe('„Q {{item}} Q“ zu „$t(people.drop.assigned)“ hinzugefügt');
  });

  it('writes the chip of a hovered card', () => {
    expect(peopleDropChipText({ kind: 'assign', itemId: 'b1', personId: 'a', personIds: ['a'], total: 1 }, names, tSafe)).toBe('people.drop.chipAdd name=Anna Berg');
    expect(peopleDropChipText({ kind: 'assign', itemId: 'b1', teamId: 'tech', personIds: ['b'], total: 2 }, names, tSafe)).toBe('people.drop.chipAddTeam team=Technik count=1');
    expect(peopleDropChipText({ kind: 'already', itemId: 'b1' }, names, tSafe)).toBe('people.drop.chipAlready');
    expect(peopleDropChipText({ kind: 'team-empty', teamId: 'empty' }, names, tSafe)).toBeNull();
    expect(peopleDropChipText(null, names, tSafe)).toBeNull();
  });

  it('announces person/team drags by name in German, every other drag as before', () => {
    const fallback: Announcements = {
      onDragStart: () => 'fallback start',
      onDragOver: () => 'fallback over',
      onDragEnd: () => 'fallback end',
      onDragCancel: () => 'fallback cancel',
    };
    const announce = peopleAnnouncements(() => names, tSafe, fallback);
    const active = (data: unknown) => ({ id: 'x', data: { current: data } }) as unknown as Active;
    const over = (data: unknown) => ({ id: 'o', data: { current: data } }) as unknown as Over;
    expect(announce.onDragStart({ active: active(person('a')) })).toBe('people.drop.announce.start name=Anna Berg');
    expect(announce.onDragStart({ active: active(team('tech')) })).toBe('people.drop.announce.startTeam name=Technik');
    expect(announce.onDragOver({ active: active(person('a')), over: over({ type: 'people-target', itemId: 'b1' }) }))
      .toBe('people.drop.announce.over target=Begrüßung');
    expect(announce.onDragOver({ active: active(person('a')), over: over({ type: 'breakout-lane', parentId: 'br', laneIndex: 1 }) }))
      .toBe('people.drop.announce.over target=Saal Nord');
    expect(announce.onDragOver({ active: active(person('a')), over: over({ type: 'team-target', teamId: 'mod' }) }))
      .toBe('people.drop.announce.overTeam target=Moderation');
    expect(announce.onDragOver({ active: active(person('a')), over: over({ type: 'team-target', teamId: null }) }))
      .toBe('people.drop.announce.overNoTeam');
    expect(announce.onDragOver({ active: active(person('a')), over: null })).toBe('people.drop.announce.none');
    expect(announce.onDragEnd({ active: active(person('a')), over: over({ type: 'people-target', itemId: 'b1' }) })).toBe('people.drop.announce.dropped');
    expect(announce.onDragEnd({ active: active(person('a')), over: null })).toBe('people.drop.announce.droppedNowhere');
    expect(announce.onDragCancel({ active: active(team('tech')), over: null })).toBe('people.drop.announce.cancel');
    // Block types, library entries and timeline items: dnd-kit's own.
    const block = active({ type: 'blocktype' });
    expect(announce.onDragStart({ active: block })).toBe('fallback start');
    expect(announce.onDragOver({ active: block, over: null })).toBe('fallback over');
    expect(announce.onDragEnd({ active: active(undefined), over: null })).toBe('fallback end');
    expect(announce.onDragCancel({ active: block, over: null })).toBe('fallback cancel');
  });
});
