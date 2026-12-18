/**
 * personAccounts — the TypeScript mirror of api/_lib/member_persons.php.
 * The fixtures are shared with the PHP side (tests/api/fixtures/person-link/,
 * tests/api/fixtures/member-persons/, run there by tests/api/people-unit.php);
 * results are compared canonically (object keys sorted, arrays in order).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import {
  accountCandidates,
  addMemberPersons,
  isInactivePerson,
  linkPersonToAccount,
  linkPreview,
  memberPerson,
  memberPersonStatus,
  personAssignmentCount,
  PersonLinkError,
  pruneMemberPersons,
  readersChanged,
  referencedPersonIdsWide,
  remapHiddenAudiences,
  restrictedFieldReaders,
  templateWithoutAccounts,
  withoutForeignMemberPersons,
  withoutUnassignedAccountPersons,
} from '@/lib/personAccounts';
import { avatarColor } from '@/lib/userAvatar';
import type { SessionMember } from '@/lib/api/types';
import type { Person, WorkshopData, WorkshopItem } from '@/types/workshop';

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
  }
  return value;
};

const load = (dir: string) => readdirSync(dir)
  .filter((file) => file.endsWith('.json'))
  .sort()
  .map((file) => JSON.parse(readFileSync(`${dir}/${file}`, 'utf8')));

const LINK_FIXTURES = load('tests/api/fixtures/person-link');
const PRUNE_FIXTURES = load('tests/api/fixtures/member-persons');

describe('linkPersonToAccount: shared fixtures (person-link)', () => {
  it('has the fixtures', () => {
    expect(LINK_FIXTURES.length).toBeGreaterThanOrEqual(16);
  });

  it.each(LINK_FIXTURES.map((fx) => [fx.name, fx]))('%s', (_name, fx) => {
    const input = structuredClone(fx.input);
    const args = {
      personId: fx.args.personId,
      userId: fx.args.userId,
      accountName: fx.args.accountName,
      useAccountName: fx.args.useAccountName,
    };
    if (fx.error) {
      let code: string | null = null;
      try {
        linkPersonToAccount(input, args);
      } catch (error) {
        code = error instanceof PersonLinkError ? error.code : 'other';
      }
      expect(code).toBe(fx.error);
      expect(input).toEqual(fx.input);
      return;
    }
    const { data, result } = linkPersonToAccount(input, args);
    expect(canonical(data)).toEqual(canonical(fx.expected.data));
    expect(canonical(result)).toEqual(canonical(fx.expected.result));
    // The input is never changed.
    expect(input).toEqual(fx.input);
    // Exactly the condition under which the server refuses an editor.
    expect(readersChanged(fx.input, data, fx.args.ownerId)).toBe(fx.expected.visibilityChanged);
    // A second call changes nothing.
    const again = linkPersonToAccount(data, args);
    expect(again.result.changed).toBe(false);
    expect(canonical(again.data)).toEqual(canonical(data));
  });
});

describe('pruneMemberPersons: shared fixtures (member-persons)', () => {
  it('has the fixtures', () => {
    expect(PRUNE_FIXTURES.length).toBeGreaterThanOrEqual(8);
  });

  it.each(PRUNE_FIXTURES.map((fx) => [fx.name, fx]))('%s', (_name, fx) => {
    const { data, removed } = pruneMemberPersons(structuredClone(fx.input), fx.lost);
    expect(canonical(data)).toEqual(canonical(fx.expected.data));
    expect(removed).toEqual(fx.expected.removed);
  });

  it('returns the same object when nothing goes', () => {
    const data = { items: [], persons: [{ id: 'a', name: 'A', color: '#000000', userId: 7 }] } as unknown as WorkshopData;
    expect(pruneMemberPersons(data, [8]).data).toBe(data);
    expect(pruneMemberPersons(data, []).data).toBe(data);
  });
});

const plan = (patch: Partial<WorkshopData>): WorkshopData => ({
  workshop: { title: 'T', description: '', date: null, startTime: '09:00' },
  blockTypes: [],
  persons: [],
  items: [],
  ...patch,
}) as unknown as WorkshopData;

const block = (id: string, personIds: string[], extra: Partial<WorkshopItem> = {}): WorkshopItem => ({
  id, type: 'block', title: id, duration: 10, blockTypeId: null, notes: '', personIds, ...extra,
});

describe('addMemberPersons', () => {
  let counter = 0;
  const newId = (taken: ReadonlySet<string>) => {
    let id: string;
    do id = `new-${(counter += 1)}`; while (taken.has(id));
    return id;
  };

  it('appends a linked person per account without one, in order, never by name', () => {
    const data = plan({ persons: [{ id: 'p', name: 'Bea Beispiel', color: '#111111' }] });
    const { data: next, added } = addMemberPersons(data, [{ id: 7, name: '  Bea   Beispiel ' }, { id: 8, name: 'Carl' }], newId);
    expect(added.map((person) => person.name)).toEqual(['Bea Beispiel', 'Carl']);
    expect(next.persons.slice(1)).toEqual(added);
    expect(added[0]).toEqual({ id: added[0].id, name: 'Bea Beispiel', color: avatarColor(7), userId: 7 });
    expect(next.persons[0]).toEqual(data.persons[0]);
  });

  it('skips linked accounts and duplicates; creates a missing list; leaves a malformed one', () => {
    const linked = plan({ persons: [{ id: 'a', name: 'A', color: '#111111', userId: 7 }] });
    expect(addMemberPersons(linked, [{ id: 7, name: 'A' }], newId).data).toBe(linked);
    const twice = addMemberPersons(plan({}), [{ id: 9, name: 'X' }, { id: 9, name: 'X' }], newId);
    expect(twice.added).toHaveLength(1);
    const missing = { items: [] } as unknown as WorkshopData;
    expect(addMemberPersons(missing, [{ id: 3, name: 'Y' }], newId).data.persons).toHaveLength(1);
    const malformed = { items: [], persons: 'kaputt' } as unknown as WorkshopData;
    expect(addMemberPersons(malformed, [{ id: 3, name: 'Y' }], newId)).toEqual({ data: malformed, added: [] });
  });

  it('never reuses an id that is still referenced by a deleted person', () => {
    const data = plan({
      items: [block('b', ['ghost'])],
      fields: [{ id: 'f', name: 'F', type: 'longtext', visibleTo: { personIds: ['ghost-2'] } }],
    });
    const taken: string[] = [];
    addMemberPersons(data, [{ id: 7, name: 'Bea' }], (set) => {
      taken.push(...set);
      return 'fresh';
    });
    expect(taken).toEqual(expect.arrayContaining(['ghost', 'ghost-2']));
  });

  it('memberPerson builds the server shape', () => {
    expect(memberPerson('x', { id: 13, name: 'Anna\tBerg' })).toEqual({ id: 'x', name: 'Anna Berg', color: avatarColor(13), userId: 13 });
  });
});

describe('withoutUnassignedAccountPersons (public and snapshot links)', () => {
  it('drops unassigned account persons without team, keeps assigned ones, team members and unlinked persons', () => {
    const data = plan({
      persons: [
        { id: 'free', name: 'Free', color: '#111111', userId: 7 },
        { id: 'assigned', name: 'Assigned', color: '#111111', userId: 8 },
        { id: 'room', name: 'Room', color: '#111111', userId: 9 },
        { id: 'team', name: 'Team', color: '#111111', userId: 10, teamId: 't' },
        { id: 'manual', name: 'Manual', color: '#111111' },
      ],
      items: [block('a', ['assigned']), block('br', [], { type: 'breakout', lanes: 2, lanePersons: { 1: ['room'] } })],
    });
    expect(withoutUnassignedAccountPersons(data).persons.map((person) => person.id)).toEqual(['assigned', 'room', 'team', 'manual']);
  });

  it('is the same object when nothing goes', () => {
    const data = plan({ persons: [{ id: 'm', name: 'M', color: '#111111' }] });
    expect(withoutUnassignedAccountPersons(data)).toBe(data);
  });
});

describe('isInactivePerson', () => {
  const members = { byId: new Map([[7, {}]]), loaded: true };
  it('is a linked person whose account has no access, once the members are known', () => {
    expect(isInactivePerson({ userId: 8 }, members)).toBe(true);
    expect(isInactivePerson({ userId: 7 }, members)).toBe(false);
    expect(isInactivePerson({}, members)).toBe(false);
    expect(isInactivePerson({ userId: 0 }, members)).toBe(false);
    expect(isInactivePerson({ userId: 8 }, { ...members, loaded: false })).toBe(false);
  });
});

describe('restricted field readers', () => {
  const data = plan({
    persons: [
      { id: 'a', name: 'A', color: '#111111', userId: 2 },
      { id: 'b', name: 'B', color: '#111111', userId: 3, teamId: 't' },
      { id: 'o', name: 'O', color: '#111111', userId: 1 },
    ],
    fields: [
      { id: 'open', name: 'Open', type: 'longtext' },
      { id: 'pa', name: 'PA', type: 'longtext', visibleTo: { personIds: ['a', 'o'] } },
      { id: 'team', name: 'Team', type: 'longtext', visibleTo: { teamIds: ['t'] } },
    ],
  });

  it('lists the readers per restricted field without the owner', () => {
    expect(restrictedFieldReaders(data, 1)).toEqual([[1, [2]], [2, [3]]]);
  });

  it('counts the audiences of fields hidden from an editor', () => {
    const after = { ...data, persons: data.persons.map((person) => (person.id === 'a' ? { ...person, teamId: 'x' } : person)) };
    expect(readersChanged(data, after, 1)).toBe(false);
    expect(readersChanged(data, after, 1, [{ teamIds: ['x'] }])).toBe(true);
  });
});

describe('member status in the share dialog', () => {
  const persons: Person[] = [
    { id: 'auto', name: 'Anna Berg', color: '#111111', userId: 7 },
    { id: 'manual', name: 'anna  BÉRG', color: '#222222' },
    { id: 'jana', name: 'Jana', color: '#333333' },
    { id: 'gone', name: 'Gone', color: '#444444', userId: 99 },
  ];

  it('finds the linked person, same-name suggestions (case, diacritics, spaces) and the candidates', () => {
    const status = memberPersonStatus(persons, { id: 7, name: 'Anna Berg' });
    expect(status.linked?.id).toBe('auto');
    expect(status.suggestions.map((person) => person.id)).toEqual(['manual']);
    // Persons linked to another account (even without access) are no candidates.
    expect(status.candidates.map((person) => person.id)).toEqual(['manual', 'jana']);
  });

  it('a member without person and without a match', () => {
    const status = memberPersonStatus(persons, { id: 8, name: 'Carl Kurz' });
    expect(status).toEqual({ linked: null, suggestions: [], candidates: [persons[1], persons[2]] });
  });

  it('orders the accounts for a fixed person: same name, then without person, then linked', () => {
    const members: SessionMember[] = [
      { id: 1, name: 'Owner' },
      { id: 7, name: 'Anna Berg' },
      { id: 8, name: 'Carl Kurz' },
    ];
    const order = accountCandidates(persons, persons[1], members);
    expect(order.map((entry) => [entry.member.id, entry.sameName, entry.linked?.id ?? null])).toEqual([
      [7, true, 'auto'],
      [1, false, null],
      [8, false, null],
    ]);
  });
});

describe('new sessions and templates (other accounts have no access)', () => {
  const data = plan({
    teams: [{ id: 't1', name: 'Technik', color: '#111111' }],
    persons: [
      { id: 'p-me', name: 'Olga', color: '#111111', userId: 1 },
      { id: 'p-carl', name: 'Carl', color: '#222222', userId: 4 },
      { id: 'p-dora', name: 'Dora', color: '#333333', userId: 5 },
      { id: 'p-emil', name: 'Emil', color: '#444444', userId: 6, teamId: 't1' },
      { id: 'p-ines', name: 'Ines', color: '#555555' },
    ],
    items: [block('x', ['p-dora'])],
  });

  it('withoutForeignMemberPersons drops other accounts’ unassigned persons and keeps the rest linked', () => {
    expect(withoutForeignMemberPersons(data, 1).persons.map((person) => [person.id, person.userId ?? null])).toEqual([
      ['p-me', 1], ['p-dora', 5], ['p-emil', 6], ['p-ines', null],
    ]);
    const mine = plan({ persons: [{ id: 'p-me', name: 'Olga', color: '#111111', userId: 1 }], items: [] });
    expect(withoutForeignMemberPersons(mine, 1)).toBe(mine);
  });

  it('templateWithoutAccounts also unlinks the assigned persons of other accounts', () => {
    expect(templateWithoutAccounts(data, 1).persons.map((person) => [person.id, person.userId ?? null])).toEqual([
      ['p-me', 1], ['p-dora', null], ['p-emil', null], ['p-ines', null],
    ]);
  });
});

describe('linkPreview', () => {
  const data = plan({
    teams: [{ id: 'ta', name: 'Team A', color: '#111111' }, { id: 'tb', name: 'Team B', color: '#222222' }],
    persons: [
      { id: 'p', name: 'Anna', color: '#111111', teamId: 'ta' },
      { id: 'auto', name: 'Anna Berg', color: '#222222', userId: 7, teamId: 'tb' },
    ],
    items: [block('x', ['auto']), block('br', ['auto'], { type: 'breakout', lanes: 2, lanePersons: { 0: ['auto'] } })],
    fields: [
      { id: 'fa', name: 'Budget', type: 'longtext', visibleTo: { teamIds: ['ta'] } },
      { id: 'fb', name: 'Regie intern', type: 'longtext', visibleTo: { teamIds: ['tb'] } },
    ],
  });
  const args = { personId: 'p', userId: 7, accountName: 'Anna Berg', useAccountName: false };

  it('counts assignments, names teams and the fields the account gains and loses', () => {
    expect(personAssignmentCount(data, 'auto')).toBe(3);
    const preview = linkPreview(data, args, 1);
    expect(preview.absorbed).toEqual([{ id: 'auto', name: 'Anna Berg', assignments: 3 }]);
    expect(preview.teamAdopted).toBeNull();
    expect(preview.teamsDropped).toEqual(['Team B']);
    expect(preview.widened).toEqual(['Budget']);
    expect(preview.narrowed).toEqual(['Regie intern']);
    expect(preview.readersChange).toBe(true);
    expect(preview.unchanged).toBe(false);
  });

  it('shows no field change for the owner’s own account', () => {
    const preview = linkPreview(data, { ...args, userId: 1 }, 1);
    expect(preview).toMatchObject({ widened: [], narrowed: [], readersChange: false, absorbed: [] });
  });

  it('reports errors and unchanged merges', () => {
    expect(linkPreview(data, { ...args, personId: 'nope' }, 1).error).toBe('unknown_person');
    const linked = linkPersonToAccount(data, args).data;
    expect(linkPreview(linked, args, 1)).toMatchObject({ unchanged: true, readersChange: false, error: null });
  });

  it('lets an editor merge when a hidden field names the account’s own entry (the server points it to the survivor)', () => {
    // The editor's view: Dora's own entry reads a field hidden from the editor.
    const editorView = plan({
      persons: [
        { id: 'p-dora', name: 'Dora', color: '#111111' },
        { id: 'auto-olga', name: 'Olga', color: '#222222', userId: 1 },
        { id: 'auto-emil', name: 'Emil', color: '#333333', userId: 3 },
        { id: 'auto-dora', name: 'Dora', color: '#444444', userId: 4 },
      ],
      items: [],
    });
    const merge = { personId: 'p-dora', userId: 4, accountName: 'Dora', useAccountName: false };
    expect(linkPreview(editorView, merge, 1, [{ personIds: ['auto-dora'] }]).readersChange).toBe(false);
    expect(linkPreview(editorView, merge, 1, [{ personIds: ['auto-dora', 'p-dora'], teamIds: [] }]).readersChange).toBe(false);
    // Widening through a hidden field is still refused: the manual entry reads it, the account would too.
    expect(linkPreview(editorView, merge, 1, [{ personIds: ['p-dora'] }]).readersChange).toBe(true);
    // Another account's entry in the hidden audience is not touched.
    expect(linkPreview(editorView, merge, 1, [{ personIds: ['auto-emil'] }]).readersChange).toBe(false);
  });

  it('remapHiddenAudiences points absorbed ids to the survivor like the server (first stays, no duplicates)', () => {
    expect(remapHiddenAudiences([{ personIds: ['a', 'x', 'b'], teamIds: ['t'] }, { teamIds: ['t'] }], new Set(['a', 'b']), 's'))
      .toEqual([{ personIds: ['s', 'x'], teamIds: ['t'] }, { teamIds: ['t'] }]);
    expect(remapHiddenAudiences([{ personIds: ['s', 'a'] }], new Set(['a']), 's')).toEqual([{ personIds: ['s'] }]);
  });

  it('referencedPersonIdsWide also reads rooms stored as a list', () => {
    const odd = plan({ items: [block('br', [], { lanePersons: [['r1'], ['r2']] as unknown as Record<number, string[]> })] });
    expect([...referencedPersonIdsWide(odd)]).toEqual(['r1', 'r2']);
  });
});
