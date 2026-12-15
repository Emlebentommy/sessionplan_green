/**
 * people — helpers for persons ("Mitwirkende") and their teams.
 *
 * A person belongs to at most one team (`Person.teamId`); plans without teams
 * have no `teams` key. Readers always go through {@link getTeams}, and an
 * unknown `teamId` counts as "no team", like an unknown person ID on an item.
 */
import type { Person, Team } from '@/types/workshop';

export const getInitials = (name: string, maxLen = 2): string =>
  name
    .split(' ')
    .map((part) => part[0] ?? '')
    .join('')
    .substring(0, maxLen)
    .toUpperCase();

/** The plan's teams; an empty list when there are none (or `teams` is malformed). */
export const getTeams = (data: { teams?: unknown }): Team[] => (Array.isArray(data.teams) ? (data.teams as Team[]) : []);

/** The team with this ID, or null (no ID, or a team that no longer exists). */
export const findTeam = (teams: readonly Team[], teamId: string | null | undefined): Team | null =>
  (teamId ? teams.find((team) => team.id === teamId) ?? null : null);

/** Persons of one team, or (`team: null`) the persons without a (known) team. */
export interface PersonGroup {
  team: Team | null;
  persons: Person[];
}

/**
 * The persons grouped by team: teams in plan order (teams without members only
 * with `includeEmpty`), then the persons without a known team (left out when
 * there are none). Persons keep their plan order within a group.
 */
export const groupPersonsByTeam = (
  persons: readonly Person[],
  teams: readonly Team[],
  { includeEmpty = false }: { includeEmpty?: boolean } = {},
): PersonGroup[] => {
  const teamGroups = teams.map((team) => ({ team, persons: persons.filter((person) => person.teamId === team.id) }));
  const withoutTeam = persons.filter((person) => !findTeam(teams, person.teamId));
  return [
    ...teamGroups.filter((group) => includeEmpty || group.persons.length > 0),
    ...(withoutTeam.length > 0 ? [{ team: null, persons: withoutTeam }] : []),
  ];
};

/** IDs of the members of a team, in plan order. */
export const getTeamMemberIds = (persons: readonly Person[], teamId: string): string[] =>
  persons.filter((person) => person.teamId === teamId).map((person) => person.id);

/** True when every member is selected (false for a team without members). */
export const isWholeTeamSelected = (selected: readonly string[], memberIds: readonly string[]): boolean =>
  memberIds.length > 0 && memberIds.every((id) => selected.includes(id));

/**
 * Toggles a whole team in a selection: when all members are selected they are
 * removed, otherwise the missing ones are appended (the order of the others
 * stays).
 */
export const toggleTeamMembers = (selected: readonly string[], memberIds: readonly string[]): string[] =>
  isWholeTeamSelected(selected, memberIds)
    ? selected.filter((id) => !memberIds.includes(id))
    : [...selected, ...memberIds.filter((id) => !selected.includes(id))];

/** Tooltip of a person: "Anna Berg · Technik" with a team, else just the name. */
export const personLabel = (person: Person, teams: readonly Team[]): string => {
  const team = findTeam(teams, person.teamId);
  return team ? `${person.name} · ${team.name}` : person.name;
};
