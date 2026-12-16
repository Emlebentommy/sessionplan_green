import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  findPersonByUserId,
  findTeam,
  getInitials,
  getTeamMemberIds,
  getTeams,
  groupPersonsByTeam,
  isAccountId,
  isWholeTeamSelected,
  linkedMember,
  MIN_TEAM_PILL_SIZE,
  personDisplay,
  personForMember,
  personLabel,
  segmentAssignedPersons,
  teamColor,
  toggleTeamMembers,
  withoutAccountLinks,
} from '@/lib/people';
import type { SessionMember } from '@/lib/api/types';
import { avatarColor } from '@/lib/userAvatar';
import { DEFAULT_TEAM_COLOR } from '@/lib/workshopDefaults';
import type { Person, Team, WorkshopData } from '@/types/workshop';

const teams: Team[] = [
  { id: 'tech', name: 'Technik', color: '#0891B2' },
  { id: 'mod', name: 'Moderation', color: '#C2410C' },
  { id: 'empty', name: 'Presse', color: '#6B7280' },
];

const persons: Person[] = [
  { id: 'a', name: 'Anna Berg', color: '#ff0000', teamId: 'mod' },
  { id: 'b', name: 'Ben Cho', color: '#00ff00', teamId: 'tech' },
  { id: 'c', name: 'Cem Dal', color: '#0000ff' },
  { id: 'd', name: 'Dana Eck', color: '#000000', teamId: 'tech' },
  { id: 'e', name: 'Eva Fink', color: '#ffffff', teamId: 'gone' },
];

describe('getTeams / findTeam', () => {
  it('reads teams only when they are a list', () => {
    expect(getTeams({ teams })).toBe(teams);
    expect(getTeams({})).toEqual([]);
    expect(getTeams({ teams: null })).toEqual([]);
    expect(getTeams({ teams: 'x' })).toEqual([]);
  });

  it('finds a team by id; unknown and missing ids give null', () => {
    expect(findTeam(teams, 'mod')?.name).toBe('Moderation');
    expect(findTeam(teams, 'gone')).toBeNull();
    expect(findTeam(teams, undefined)).toBeNull();
    expect(findTeam(teams, '')).toBeNull();
  });
});

describe('groupPersonsByTeam', () => {
  it('lists teams in plan order, then persons without a known team, keeping the plan order', () => {
    const groups = groupPersonsByTeam(persons, teams);
    expect(groups.map((group) => group.team?.id ?? null)).toEqual(['tech', 'mod', null]);
    expect(groups[0].persons.map((p) => p.id)).toEqual(['b', 'd']);
    // An unknown teamId counts as "no team".
    expect(groups[2].persons.map((p) => p.id)).toEqual(['c', 'e']);
  });

  it('includes teams without members only on request', () => {
    const groups = groupPersonsByTeam(persons, teams, { includeEmpty: true });
    expect(groups.map((group) => group.team?.id ?? null)).toEqual(['tech', 'mod', 'empty', null]);
    expect(groups[2].persons).toEqual([]);
  });

  it('leaves out the no-team group when everybody has a team, and is one group without teams', () => {
    expect(groupPersonsByTeam(persons.slice(0, 2), teams).map((g) => g.team?.id)).toEqual(['tech', 'mod']);
    const flat = groupPersonsByTeam(persons, []);
    expect(flat).toHaveLength(1);
    expect(flat[0].team).toBeNull();
    expect(flat[0].persons).toEqual(persons);
  });
});

describe('team selection helpers', () => {
  it('lists the members of a team', () => {
    expect(getTeamMemberIds(persons, 'tech')).toEqual(['b', 'd']);
    expect(getTeamMemberIds(persons, 'empty')).toEqual([]);
  });

  it('adds the missing members and keeps the order of the others', () => {
    expect(toggleTeamMembers(['c', 'd'], ['b', 'd'])).toEqual(['c', 'd', 'b']);
  });

  it('removes all members when the whole team is selected', () => {
    expect(isWholeTeamSelected(['b', 'c', 'd'], ['b', 'd'])).toBe(true);
    expect(toggleTeamMembers(['b', 'c', 'd'], ['b', 'd'])).toEqual(['c']);
  });

  it('never counts an empty team as selected', () => {
    expect(isWholeTeamSelected(['a'], [])).toBe(false);
    expect(toggleTeamMembers(['a'], [])).toEqual(['a']);
  });
});

describe('personLabel', () => {
  it('names the team after the person', () => {
    expect(personLabel(persons[1], teams)).toBe('Ben Cho · Technik');
  });

  it('is just the name without (known) team', () => {
    expect(personLabel(persons[2], teams)).toBe('Cem Dal');
    expect(personLabel(persons[4], teams)).toBe('Eva Fink');
  });
});

describe('getInitials', () => {
  it('still takes the first letters of the first two words', () => {
    expect(getInitials('anna maria berg')).toBe('AM');
  });
});

// ── Accounts (Person.userId) ─────────────────────────────────────────────────

const t = ((key: string, options?: Record<string, unknown>) =>
  key === 'people.accountSuffix' ? `${options?.name} (Konto: ${options?.account})` : key) as unknown as TFunction;

const members: SessionMember[] = [
  { id: 1, name: 'Tom Owner', avatarUrl: '/api/users/1/avatar?v=3f9a0c1b2d4e5f60', permission: 'owner' },
  { id: 4, name: 'alex.m', avatarUrl: null, permission: 'edit' },
  { id: 7, name: 'Bea', avatarUrl: 'https://evil.example/pic.png', permission: 'view' },
];
const byId = new Map(members.map((member) => [member.id, member]));

describe('account links', () => {
  const linked: Person[] = [
    { id: 'p1', name: 'Tom Owner', color: '#111111', userId: 1, teamId: 'mod' },
    { id: 'p2', name: 'Alex Meier', color: '#222222', userId: 4 },
    { id: 'p3', name: 'Ehemals', color: '#333333', userId: 99 },
    { id: 'p4', name: 'Gast', color: '#444444' },
    { id: 'p5', name: 'Bea', color: '#555555', userId: 7 },
  ];

  it('accepts only whole account ids from 1 to 2147483647', () => {
    expect(isAccountId(1)).toBe(true);
    expect(isAccountId(2147483647)).toBe(true);
    for (const bad of [0, -1, 1.5, '4', null, undefined, Number.NaN, 2147483648]) expect(isAccountId(bad), String(bad)).toBe(false);
  });

  it('finds the person of an account', () => {
    expect(findPersonByUserId(linked, 4)?.id).toBe('p2');
    expect(findPersonByUserId(linked, 5)).toBeNull();
    // Readers take the first match of a (rare) duplicate.
    expect(findPersonByUserId([...linked, { id: 'dup', name: 'X', color: '#000000', userId: 4 }], 4)?.id).toBe('p2');
  });

  it('resolves the member only while the account has access', () => {
    expect(linkedMember(linked[0], byId)?.name).toBe('Tom Owner');
    expect(linkedMember(linked[2], byId)).toBeNull(); // former member
    expect(linkedMember(linked[3], byId)).toBeNull(); // not linked
  });

  it('creates a person for a member with its name, its avatar colour and the link', () => {
    expect(personForMember(members[1])).toEqual({ name: 'alex.m', color: avatarColor(4), userId: 4 });
  });

  it('shows the picture of current members only, and the account name when it differs', () => {
    expect(personDisplay(linked[0], teams, byId, t)).toEqual({
      member: members[0],
      imageUrl: '/api/users/1/avatar?v=3f9a0c1b2d4e5f60',
      title: 'Tom Owner · Moderation',
    });
    expect(personDisplay(linked[1], teams, byId, t)).toMatchObject({ imageUrl: null, title: 'Alex Meier (Konto: alex.m)' });
    expect(personDisplay(linked[2], teams, byId, t)).toEqual({ member: null, imageUrl: null, title: 'Ehemals' });
    expect(personDisplay(linked[3], teams, byId, t)).toEqual({ member: null, imageUrl: null, title: 'Gast' });
    // A foreign picture URL is never used.
    expect(personDisplay(linked[4], teams, byId, t).imageUrl).toBeNull();
    // Without members (public and snapshot links) nobody has a picture.
    expect(personDisplay(linked[0], teams, new Map(), t)).toMatchObject({ imageUrl: null, title: 'Tom Owner · Moderation' });
  });

  it('removes account links for anonymous views and keeps everything else', () => {
    const plan = { persons: linked, teams } as unknown as WorkshopData;
    const stripped = withoutAccountLinks(plan);
    expect(stripped.persons.map((person) => 'userId' in person)).toEqual([false, false, false, false, false]);
    expect(stripped.persons[0]).toEqual({ id: 'p1', name: 'Tom Owner', color: '#111111', teamId: 'mod' });
    expect(stripped.teams).toBe(teams);
    expect(plan.persons[0].userId).toBe(1); // not changed in place
    const unlinked = { persons: [linked[3]] } as unknown as WorkshopData;
    expect(withoutAccountLinks(unlinked)).toBe(unlinked);
  });
});

// ── Whole teams on cards ─────────────────────────────────────────────────────

describe('segmentAssignedPersons', () => {
  const crew: Person[] = [
    { id: 't1', name: 'Tina', color: '#111111', teamId: 'tech' },
    { id: 'm1', name: 'Mia', color: '#222222', teamId: 'mod' },
    { id: 't2', name: 'Tom', color: '#333333', teamId: 'tech' },
    { id: 'x', name: 'Xaver', color: '#444444' },
    { id: 'm2', name: 'Max', color: '#555555', teamId: 'mod' },
    { id: 's1', name: 'Solo', color: '#666666', teamId: 'empty' },
  ];
  const kinds = (segments: ReturnType<typeof segmentAssignedPersons>) =>
    segments.map((segment) => (segment.kind === 'team' ? `team:${segment.team.id}(${segment.members.map((m) => m.id).join(',')})` : segment.person.id));

  it('shows a whole team of two as one segment at the place of its first assigned member', () => {
    expect(kinds(segmentAssignedPersons(['x', 't2', 't1'], crew, teams))).toEqual(['x', 'team:tech(t1,t2)']);
  });

  it('keeps a partial team as single persons', () => {
    expect(kinds(segmentAssignedPersons(['t1', 'm1'], crew, teams))).toEqual(['t1', 'm1']);
  });

  it('keeps a team of one as a single person', () => {
    expect(MIN_TEAM_PILL_SIZE).toBe(2);
    expect(kinds(segmentAssignedPersons(['s1'], crew, teams))).toEqual(['s1']);
    expect(kinds(segmentAssignedPersons(['s1'], crew, teams, { minTeamSize: 1 }))).toEqual(['team:empty(s1)']);
  });

  it('keeps the order of two whole teams with an individual in between', () => {
    expect(kinds(segmentAssignedPersons(['m2', 'x', 't1', 'm1', 't2'], crew, teams))).toEqual(['team:mod(m1,m2)', 'x', 'team:tech(t1,t2)']);
  });

  it('skips unknown and duplicate ids', () => {
    expect(kinds(segmentAssignedPersons(['gone', 'x', 'x', 't1', 't2', 't1'], crew, teams))).toEqual(['x', 'team:tech(t1,t2)']);
    expect(segmentAssignedPersons([], crew, teams)).toEqual([]);
  });

  it('ignores persons whose team does not exist', () => {
    const orphan: Person[] = [
      { id: 'o1', name: 'O1', color: '#000000', teamId: 'gone' },
      { id: 'o2', name: 'O2', color: '#000000', teamId: 'gone' },
    ];
    expect(kinds(segmentAssignedPersons(['o1', 'o2'], orphan, teams))).toEqual(['o1', 'o2']);
  });
});

describe('teamColor', () => {
  it('gives a safe #rrggbb colour', () => {
    expect(teamColor({ color: '#0891B2' })).toBe('#0891b2');
    expect(teamColor({ color: '#abc' })).toBe('#aabbcc');
    expect(teamColor({ color: 'red; background: url(x)' })).toBe(DEFAULT_TEAM_COLOR);
    expect(teamColor({ color: '' })).toBe(DEFAULT_TEAM_COLOR);
  });
});
