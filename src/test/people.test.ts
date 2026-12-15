import { describe, expect, it } from 'vitest';
import {
  findTeam,
  getInitials,
  getTeamMemberIds,
  getTeams,
  groupPersonsByTeam,
  isWholeTeamSelected,
  personLabel,
  toggleTeamMembers,
} from '@/lib/people';
import type { Person, Team } from '@/types/workshop';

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
