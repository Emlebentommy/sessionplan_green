/**
 * people — helpers for persons ("Mitwirkende") and their teams.
 *
 * A person belongs to at most one team (`Person.teamId`); plans without teams
 * have no `teams` key. Readers always go through {@link getTeams}, and an
 * unknown `teamId` counts as "no team", like an unknown person ID on an item.
 *
 * A person may stand for an account with access to the session
 * (`Person.userId`). The plan stores only the account ID; name, picture and
 * access come from the session's members at runtime ({@link personDisplay}),
 * so a person shows the account's picture only while that account still has
 * access. Public and snapshot links never carry the link ({@link withoutAccountLinks}).
 */
import type { TFunction } from 'i18next';
import type { SessionMember } from '@/lib/api/types';
import { normalizeHexColor } from '@/lib/theme/deriveAccent';
import { avatarColor, safeAvatarUrl } from '@/lib/userAvatar';
import { DEFAULT_TEAM_COLOR } from '@/lib/workshopDefaults';
import type { Person, Team, WorkshopData } from '@/types/workshop';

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

// ── Accounts (Person.userId) ─────────────────────────────────────────────────

/** A valid account ID for `Person.userId`: a whole number from 1 to 2147483647. */
export const isAccountId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2147483647;

/** The (first) person that stands for this account, or null. */
export const findPersonByUserId = (persons: readonly Person[], userId: number): Person | null =>
  persons.find((person) => person.userId === userId) ?? null;

/** The member a person stands for, while that account still has access; else null. */
export const linkedMember = (person: Person, members: ReadonlyMap<number, SessionMember>): SessionMember | null =>
  isAccountId(person.userId) ? members.get(person.userId) ?? null : null;

/** A new plan person for an account: its name, its avatar colour and the link. */
export const personForMember = (member: SessionMember): Omit<Person, 'id'> => ({
  name: member.name,
  color: avatarColor(member.id),
  userId: member.id,
});

/** Picture and tooltip of a person as the planner shows them. */
export interface PersonDisplay {
  /** The account's picture (a checked same-origin URL) while the account has access; else null (initials). */
  imageUrl: string | null;
  /** "Name · Team", plus "(Konto: …)" when the linked account is named differently. */
  title: string;
  /** The member the person stands for, while the account has access. */
  member: SessionMember | null;
}

/**
 * How a person is shown: always with the plan's name; a linked person whose
 * account still has access also gets the account's picture, and its account
 * name in the tooltip when it differs (so a picture never hides behind another name).
 */
export const personDisplay = (
  person: Person,
  teams: readonly Team[],
  members: ReadonlyMap<number, SessionMember>,
  t: TFunction,
): PersonDisplay => {
  const member = linkedMember(person, members);
  const label = personLabel(person, teams);
  return {
    member,
    imageUrl: member ? safeAvatarUrl(member.avatarUrl) : null,
    title: member && member.name !== person.name ? t('people.accountSuffix', { name: label, account: member.name }) : label,
  };
};

/**
 * The plan without account links (`persons[].userId`), for anonymous views
 * (snapshot links) and imports from elsewhere. Returns the same object when
 * there is nothing to remove.
 */
export const withoutAccountLinks = <T extends Pick<WorkshopData, 'persons'>>(data: T): T => {
  if (!Array.isArray(data.persons) || !data.persons.some((person) => person && typeof person === 'object' && 'userId' in person)) {
    return data;
  }
  return {
    ...data,
    persons: data.persons.map((person) => {
      if (!person || typeof person !== 'object' || !('userId' in person)) return person;
      const { userId: _userId, ...rest } = person;
      return rest;
    }),
  };
};

// ── Whole teams on cards ("Team-Pill") ───────────────────────────────────────

/** Smallest team that is shown as one bubble when all of its members are assigned. */
export const MIN_TEAM_PILL_SIZE = 2;

/** Assigned persons for display: a whole team as one segment, everyone else on their own. */
export type AssignedSegment =
  | { kind: 'team'; team: Team; members: Person[] }
  | { kind: 'person'; person: Person };

/**
 * The assigned persons in display order. A team with at least `minTeamSize`
 * members whose members are all assigned becomes one segment at the place of
 * its first assigned member (members in plan order); everyone else stays a
 * single person in assignment order. Unknown IDs and duplicates are skipped.
 */
export const segmentAssignedPersons = (
  personIds: readonly string[],
  persons: readonly Person[],
  teams: readonly Team[],
  { minTeamSize = MIN_TEAM_PILL_SIZE }: { minTeamSize?: number } = {},
): AssignedSegment[] => {
  const byId = new Map(persons.map((person) => [person.id, person]));
  const assigned = new Set(personIds.filter((id) => byId.has(id)));
  const wholeTeams = new Map<string, { team: Team; members: Person[] }>();
  for (const team of teams) {
    if (wholeTeams.has(team.id)) continue;
    const members = persons.filter((person) => person.teamId === team.id);
    if (members.length >= Math.max(1, minTeamSize) && members.every((person) => assigned.has(person.id))) {
      wholeTeams.set(team.id, { team, members });
    }
  }
  const segments: AssignedSegment[] = [];
  const seen = new Set<string>();
  const shownTeams = new Set<string>();
  for (const id of personIds) {
    const person = byId.get(id);
    if (!person || seen.has(id)) continue;
    seen.add(id);
    const whole = person.teamId ? wholeTeams.get(person.teamId) : undefined;
    if (whole) {
      if (!shownTeams.has(whole.team.id)) {
        shownTeams.add(whole.team.id);
        segments.push({ kind: 'team', team: whole.team, members: whole.members });
      }
    } else {
      segments.push({ kind: 'person', person });
    }
  }
  return segments;
};

/** A team's colour as a safe `#rrggbb` for styles (the default team colour when it is invalid). */
export const teamColor = (team: Pick<Team, 'color'>): string => normalizeHexColor(team.color) ?? DEFAULT_TEAM_COLOR;
