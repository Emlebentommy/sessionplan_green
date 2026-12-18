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
import type { Person, Team, WorkshopData, WorkshopItem } from '@/types/workshop';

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
  /**
   * "Name · Team", plus "(Konto: …)" when the linked account is named
   * differently, or "(Inaktiv – kein Zugriff mehr)" for an inactive person.
   */
  title: string;
  /** The member the person stands for, while the account has access. */
  member: SessionMember | null;
  /**
   * Linked to an account that has no access to the session (any more): the
   * person stays where it is assigned but is shown greyed out („Inaktiv“).
   * Only once the members have loaded (`membersLoaded`).
   */
  inactive: boolean;
}

/**
 * How a person is shown: always with the plan's name; a linked person whose
 * account still has access also gets the account's picture, and its account
 * name in the tooltip when it differs (so a picture never hides behind another
 * name). With `membersLoaded`, a linked person whose account is not among the
 * members is inactive.
 */
export const personDisplay = (
  person: Person,
  teams: readonly Team[],
  members: ReadonlyMap<number, SessionMember>,
  t: TFunction,
  membersLoaded = false,
): PersonDisplay => {
  const member = linkedMember(person, members);
  const label = personLabel(person, teams);
  const inactive = membersLoaded && !member && isAccountId(person.userId);
  let title = label;
  if (member && member.name !== person.name) title = t('people.accountSuffix', { name: label, account: member.name });
  else if (inactive) title = t('people.inactiveSuffix', { name: label });
  return {
    member,
    imageUrl: member ? safeAvatarUrl(member.avatarUrl) : null,
    title,
    inactive,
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

// ── Assigning persons to items (the "+" on cards, drag and drop) ─────────────

/** Longest name taken when a person is created by typing it (the plan itself sets no limit). */
export const MAX_PERSON_NAME_INPUT = 100;

/** A typed name as it is stored: inner whitespace collapsed, trimmed, at most {@link MAX_PERSON_NAME_INPUT} characters. */
export const normalizePersonName = (text: string): string =>
  text.replace(/\s+/gu, ' ').trim().slice(0, MAX_PERSON_NAME_INPUT).trim();

/** A name for searching: without diacritics, in lower case, whitespace collapsed („José“ finds „jose“ and back). */
export const normalizePersonSearch = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('de');

/** IDs of `add` that are not in `ids`, each once, in the order of `add`. */
const missingIds = (ids: readonly string[], add: readonly string[]): string[] =>
  add.filter((id, index) => !ids.includes(id) && add.indexOf(id) === index);

/** `ids` with the missing ones of `add` appended in their order: never a duplicate, the others keep their order. */
export const withPersonsAssigned = (ids: readonly string[] | undefined, add: readonly string[]): string[] =>
  [...(ids ?? []), ...missingIds(ids ?? [], add)];

/** `ids` with `id` appended when it is missing. */
export const withPersonAssigned = (ids: readonly string[] | undefined, id: string): string[] => withPersonsAssigned(ids, [id]);

/** `ids` without the IDs of `remove`; the others keep their order. */
export const withoutPersonIds = (ids: readonly string[] | undefined, remove: readonly string[]): string[] =>
  (ids ?? []).filter((id) => !remove.includes(id));

/** Appends `id` when it is missing, else removes it; the other IDs keep their order. */
export const togglePersonId = (ids: readonly string[] | undefined, id: string): string[] =>
  (ids ?? []).includes(id) ? withoutPersonIds(ids, [id]) : withPersonAssigned(ids, id);

type AssignableItem = Pick<WorkshopItem, 'personIds' | 'lanePersons'>;
/** A change of an item's assignments (for `updateItemInTree`). */
export type AssignmentUpdate = Pick<WorkshopItem, 'personIds'> & Partial<Pick<WorkshopItem, 'lanePersons'>>;

const laneList = (item: AssignableItem, laneIndex: number): string[] => {
  const lane = item.lanePersons?.[laneIndex];
  return Array.isArray(lane) ? lane : [];
};

/**
 * The change that assigns `personIds` to an item: only missing IDs are
 * appended. With `laneIndex` (a room of a breakout) they also go into that
 * room (`lanePersons[laneIndex]`), as a room only offers the breakout's own
 * persons. Null when nothing changes.
 */
export const assignPersonsUpdate = (
  item: AssignableItem,
  personIds: readonly string[],
  laneIndex?: number,
): AssignmentUpdate | null => {
  const current = item.personIds ?? [];
  const addToItem = missingIds(current, personIds);
  if (laneIndex === undefined) return addToItem.length > 0 ? { personIds: [...current, ...addToItem] } : null;
  const lane = laneList(item, laneIndex);
  const addToLane = missingIds(lane, personIds);
  if (addToItem.length === 0 && addToLane.length === 0) return null;
  return {
    personIds: [...current, ...addToItem],
    ...(addToLane.length > 0 && { lanePersons: { ...item.lanePersons, [laneIndex]: [...lane, ...addToLane] } }),
  };
};

/**
 * The change that takes `personIds` off an item. With `laneIndex` only off
 * that room of a breakout; without it off the item and, for a breakout, off
 * all of its rooms too (a room only offers the breakout's persons, so an entry
 * left there could not be removed any more). Null when none of them is assigned.
 */
export const unassignPersonsUpdate = (
  item: AssignableItem,
  personIds: readonly string[],
  laneIndex?: number,
): AssignmentUpdate | null => {
  const current = item.personIds ?? [];
  if (laneIndex !== undefined) {
    const lane = laneList(item, laneIndex);
    if (!lane.some((id) => personIds.includes(id))) return null;
    return { personIds: [...current], lanePersons: { ...item.lanePersons, [laneIndex]: withoutPersonIds(lane, personIds) } };
  }
  const itemChanged = current.some((id) => personIds.includes(id));
  const lanes = item.lanePersons && typeof item.lanePersons === 'object' ? item.lanePersons : null;
  const lanesChanged = !!lanes && Object.values(lanes).some((ids) => Array.isArray(ids) && ids.some((id) => personIds.includes(id)));
  if (!itemChanged && !lanesChanged) return null;
  const update: AssignmentUpdate = { personIds: withoutPersonIds(current, personIds) };
  if (lanes && lanesChanged) {
    update.lanePersons = Object.fromEntries(
      Object.entries(lanes).map(([key, ids]) => [key, Array.isArray(ids) ? withoutPersonIds(ids, personIds) : ids]),
    );
  }
  return update;
};

/** One entry of the person picker on cards (AssignPersonsPopover). */
export type PersonPickerOption =
  | { kind: 'team'; key: string; team: Team; memberIds: string[]; selected: boolean }
  | { kind: 'person'; key: string; person: Person; selected: boolean }
  | { kind: 'member'; key: string; member: SessionMember; isYou: boolean; viewOnly: boolean }
  | { kind: 'create'; key: string; name: string };

/** A heading with its entries: one per team, "Ohne Team", all persons (plans without teams), or the accounts with access. */
export interface PersonPickerSection {
  kind: 'team' | 'noTeam' | 'flat' | 'members';
  key: string;
  team: Team | null;
  options: PersonPickerOption[];
}

export interface PersonPickerModel {
  sections: PersonPickerSection[];
  /** The name offered for „… neu anlegen“ (the typed name, normalized), or null. */
  createName: string | null;
  /** Every entry in display order, the create entry last: the arrow keys move through these. */
  options: PersonPickerOption[];
  /** Nobody to offer at all (no persons, no accounts to pick), whatever is typed. */
  empty: boolean;
}

export interface PersonPickerInput {
  persons: readonly Person[];
  teams: readonly Team[];
  /** The accounts with access (owner first), or null when they are not offered (not loaded, no create action). */
  members: readonly SessionMember[] | null;
  currentUserId: number | null;
  /** The item's assigned person IDs. */
  selectedIds: readonly string[];
  query: string;
  /** Whether a person may be created from the typed name. */
  canCreate: boolean;
}

/**
 * What the person picker on a card offers, in plan order: per team its
 * „Ganzes Team“ entry and its members, then the persons without a team (a
 * flat list in plans without teams), then the accounts with access that no
 * person stands for yet, and finally „„Name“ neu anlegen“.
 *
 * Search ignores case and diacritics: a match on a team's name shows the
 * whole team, a match on a person shows that person under its team, and
 * accounts are found by name. No create entry for a name that a person or an
 * offered account already has (steers to the existing one or to linking).
 */
export const personPickerModel = ({
  persons,
  teams,
  members,
  currentUserId,
  selectedIds,
  query,
  canCreate,
}: PersonPickerInput): PersonPickerModel => {
  const q = normalizePersonSearch(query);
  const matches = (name: string) => q === '' || normalizePersonSearch(name).includes(q);
  const personOption = (person: Person): PersonPickerOption => ({
    kind: 'person',
    key: `person:${person.id}`,
    person,
    selected: selectedIds.includes(person.id),
  });

  const sections: PersonPickerSection[] = [];
  if (teams.length === 0) {
    const options = persons.filter((person) => matches(person.name)).map(personOption);
    if (options.length > 0) sections.push({ kind: 'flat', key: 'flat', team: null, options });
  } else {
    for (const group of groupPersonsByTeam(persons, teams)) {
      const { team } = group;
      const wholeTeam = team !== null && q !== '' && matches(team.name);
      const shown = wholeTeam ? group.persons : group.persons.filter((person) => matches(person.name));
      const options: PersonPickerOption[] = shown.map(personOption);
      if (team && (q === '' || wholeTeam)) {
        const memberIds = group.persons.map((person) => person.id);
        options.unshift({ kind: 'team', key: `team:${team.id}`, team, memberIds, selected: isWholeTeamSelected(selectedIds, memberIds) });
      }
      if (options.length > 0) {
        sections.push({ kind: team ? 'team' : 'noTeam', key: team ? `team-section:${team.id}` : 'no-team', team, options });
      }
    }
  }

  const unlinked = (members ?? []).filter((member) => !findPersonByUserId(persons, member.id));
  const memberOptions: PersonPickerOption[] = unlinked
    .filter((member) => matches(member.name))
    .map((member) => ({
      kind: 'member',
      key: `member:${member.id}`,
      member,
      isYou: member.id === currentUserId,
      viewOnly: member.permission === 'view',
    }));
  if (memberOptions.length > 0) sections.push({ kind: 'members', key: 'members', team: null, options: memberOptions });

  const name = normalizePersonName(query);
  const taken = (other: string) => normalizePersonSearch(other) === normalizePersonSearch(name);
  const createName = canCreate && name !== '' && !persons.some((person) => taken(person.name)) && !unlinked.some((member) => taken(member.name))
    ? name
    : null;

  const options = sections.flatMap((section) => section.options);
  if (createName !== null) options.push({ kind: 'create', key: 'create', name: createName });
  return { sections, createName, options, empty: persons.length === 0 && unlinked.length === 0 };
};
