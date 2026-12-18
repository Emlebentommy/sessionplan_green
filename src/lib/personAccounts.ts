/**
 * personAccounts — Persons ("Mitwirkende") that stand for accounts with access
 * to a session (wave 6, R4 and R5). Pure; mirrors api/_lib/member_persons.php.
 *
 * - The server appends a linked person when an account gains access (new
 *   session, share, edit-link join, transfer, reactivation) and removes such a
 *   person on access loss when nothing refers to it and it is in no team
 *   ({@link addMemberPersons}, {@link pruneMemberPersons}). Open planners take
 *   these persons-only changes over without a conflict (src/lib/planRebase.ts).
 * - A linked person whose account has no access (any more) stays where it is
 *   assigned and is shown as inactive ({@link isInactivePerson}).
 * - „Zusammenlegen“ (R5, `POST /api/sessions/{id}/persons/link`): a person
 *   without account comes to stand for an account; every other person linked
 *   to it is absorbed and its references point to the survivor
 *   ({@link linkPersonToAccount}, checked against the shared fixtures in
 *   tests/api/fixtures/person-link/). The share dialog and the person's row
 *   menu use {@link memberPersonStatus}, {@link accountCandidates} and
 *   {@link linkPreview}.
 */
import type { SessionMember } from '@/lib/api/types';
import { getPlanFields, isFieldVisibleTo, type FieldAudience } from '@/lib/plan-fields';
import { isAccountId, normalizePersonName, normalizePersonSearch } from '@/lib/people';
import { avatarColor } from '@/lib/userAvatar';
import type { FieldVisibility, Person, PlanField, WorkshopData, WorkshopItem } from '@/types/workshop';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The account a person stands for (a valid `userId`), or null – like field_person_account(). */
export const personAccount = (person: unknown): number | null =>
  isPlainObject(person) && isAccountId(person.userId) ? person.userId : null;

/** Whether a person is in no team (`teamId` missing, null or empty) – like person_without_team(). */
const withoutTeam = (person: Record<string, unknown>): boolean =>
  person.teamId === undefined || person.teamId === null || person.teamId === '';

/** Calls `visit` for every item of every day at every depth (field_visibility_walk_items()). */
const forEachItem = (data: WorkshopData, visit: (item: WorkshopItem) => void): void => {
  const walk = (items: unknown): void => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!isPlainObject(item)) continue;
      visit(item as unknown as WorkshopItem);
      walk(item.children);
    }
  };
  walk(data.items);
  if (Array.isArray(data.days)) for (const day of data.days) if (isPlainObject(day)) walk(day.items);
};

/** The id lists of a room map (stored as an object, or – leniently – as an array). */
const laneLists = (lanes: unknown): unknown[] =>
  Array.isArray(lanes) ? lanes : isPlainObject(lanes) ? Object.values(lanes) : [];

/**
 * IDs the plan refers to: `personIds` and rooms of every item, and
 * `visibleTo.personIds` of own fields (also of malformed audiences with extra
 * keys) – like session_person_ids_referenced(), so nothing referred to is removed.
 */
export const referencedPersonIdsWide = (data: WorkshopData): Set<string> => {
  const ids = new Set<string>();
  const addAll = (list: unknown) => {
    if (Array.isArray(list)) for (const id of list) if (typeof id === 'string') ids.add(id);
  };
  forEachItem(data, (item) => {
    addAll(item.personIds);
    for (const list of laneLists(item.lanePersons)) addAll(list);
  });
  for (const field of Array.isArray(data.fields) ? (data.fields as unknown[]) : []) {
    if (isPlainObject(field) && isPlainObject(field.visibleTo)) addAll(field.visibleTo.personIds);
  }
  return ids;
};

/** IDs of persons assigned somewhere (`personIds`, rooms) – what the public strip keeps. */
const assignedPersonIds = (data: WorkshopData): Set<string> => {
  const ids = new Set<string>();
  const addAll = (list: unknown) => {
    if (Array.isArray(list)) for (const id of list) if (typeof id === 'string') ids.add(id);
  };
  forEachItem(data, (item) => {
    addAll(item.personIds);
    for (const list of laneLists(item.lanePersons)) addAll(list);
  });
  return ids;
};

// ── Access gained and lost (the server's automatic changes) ─────────────────

/** A person the server adds for an account: the account's name (normalised), its avatar colour and the link. */
export const memberPerson = (id: string, account: { id: number; name: string }): Person => ({
  id,
  name: normalizePersonName(account.name),
  color: avatarColor(account.id),
  userId: account.id,
});

/**
 * `data` with a person appended for every account no person is linked to yet
 * (never matched by name) – like session_data_add_member_persons(). `newId`
 * must return ids that are neither persons' nor referenced ones (deleted
 * persons leave references behind). A missing `persons` is created; a
 * malformed one stays as it is. Returns the same object when nothing is added.
 */
export const addMemberPersons = (
  data: WorkshopData,
  accounts: ReadonlyArray<{ id: number; name: string }>,
  newId: (taken: ReadonlySet<string>) => string,
): { data: WorkshopData; added: Person[] } => {
  const raw = (data as { persons?: unknown }).persons;
  if (raw !== undefined && raw !== null && !Array.isArray(raw)) return { data, added: [] };
  const persons = Array.isArray(raw) ? (raw as Person[]) : [];
  const linked = new Set(persons.map(personAccount).filter((id): id is number => id !== null));
  let taken: Set<string> | null = null;
  const added: Person[] = [];
  for (const account of accounts) {
    if (!isAccountId(account.id) || linked.has(account.id)) continue;
    taken ??= new Set([...referencedPersonIdsWide(data), ...persons.map((person) => person?.id).filter((id): id is string => typeof id === 'string')]);
    const id = newId(taken);
    taken.add(id);
    linked.add(account.id);
    added.push(memberPerson(id, account));
  }
  return added.length === 0 ? { data, added } : { data: { ...data, persons: [...persons, ...added] }, added };
};

/**
 * `data` without the persons linked to one of `lostUserIds` that nothing
 * refers to and that are in no team – like session_data_prune_member_persons().
 * The others keep their order. The same object when nothing is removed.
 */
export const pruneMemberPersons = (
  data: WorkshopData,
  lostUserIds: readonly number[],
): { data: WorkshopData; removed: Array<{ id: string; name: string; userId: number }> } => {
  const persons = (data as { persons?: unknown }).persons;
  if (lostUserIds.length === 0 || !Array.isArray(persons)) return { data, removed: [] };
  const lost = new Set(lostUserIds);
  let referenced: Set<string> | null = null;
  const kept: unknown[] = [];
  const removed: Array<{ id: string; name: string; userId: number }> = [];
  for (const person of persons as unknown[]) {
    const account = personAccount(person);
    if (account !== null && lost.has(account) && isPlainObject(person) && typeof person.id === 'string' && withoutTeam(person)) {
      referenced ??= referencedPersonIdsWide(data);
      if (!referenced.has(person.id)) {
        removed.push({ id: person.id, name: typeof person.name === 'string' ? person.name : '', userId: account });
        continue;
      }
    }
    kept.push(person);
  }
  return removed.length === 0 ? { data, removed } : { data: { ...data, persons: kept as Person[] }, removed };
};

/**
 * A new session's data (copy, template – like session_data_without_foreign_member_persons()):
 * only `ownerId` has access, so the persons of other accounts that nothing refers to and that are
 * in no team go; assigned ones stay (and show as inactive).
 */
export const withoutForeignMemberPersons = (data: WorkshopData, ownerId: number | null): WorkshopData => {
  const persons = (data as { persons?: unknown }).persons;
  if (!Array.isArray(persons)) return data;
  const others = [...new Set((persons as unknown[]).map(personAccount).filter((id): id is number => id !== null && id !== ownerId))];
  return pruneMemberPersons(data, others).data;
};

/**
 * A plan saved as a template of `ownerId`'s library: the persons of other accounts that nothing
 * refers to go (they were only listed for their access), the assigned ones stay without their
 * account link (a template links no one else's account). The owner's own person stays linked.
 */
export const templateWithoutAccounts = (data: WorkshopData, ownerId: number | null): WorkshopData => {
  const pruned = withoutForeignMemberPersons(data, ownerId);
  const persons = (pruned as { persons?: unknown }).persons;
  if (!Array.isArray(persons) || !persons.some((person) => { const account = personAccount(person); return account !== null && account !== ownerId; })) {
    return pruned;
  }
  return {
    ...pruned,
    persons: (persons as unknown[]).map((person) => {
      const account = personAccount(person);
      if (account === null || account === ownerId || !isPlainObject(person)) return person;
      const { userId: _userId, ...rest } = person;
      return rest;
    }) as Person[],
  };
};

/**
 * Public and snapshot views: persons with an account that no item names
 * (`personIds`, rooms) and that are in no team are left out – otherwise
 * every account with access would be named in an anonymous link. Like
 * session_data_without_unassigned_accounts(). Same object when nothing goes.
 */
export const withoutUnassignedAccountPersons = <T extends Pick<WorkshopData, 'persons'>>(data: T): T => {
  const persons = (data as { persons?: unknown }).persons;
  if (!Array.isArray(persons) || !persons.some((person) => personAccount(person) !== null)) return data;
  const assigned = assignedPersonIds(data as unknown as WorkshopData);
  const kept = (persons as unknown[]).filter((person) =>
    !(personAccount(person) !== null && isPlainObject(person) && withoutTeam(person)
      && !(typeof person.id === 'string' && assigned.has(person.id))));
  return kept.length === persons.length ? data : { ...data, persons: kept as Person[] };
};

// ── Inactive persons ─────────────────────────────────────────────────────────

/**
 * A person linked to an account that has no access to the session (any
 * more): it stays with its assignments but is shown greyed out as „Inaktiv“.
 * Nothing is claimed before the members have loaded.
 */
export const isInactivePerson = (
  person: Pick<Person, 'userId'>,
  members: { byId: ReadonlyMap<number, unknown>; loaded: boolean },
): boolean => members.loaded && isAccountId(person.userId) && !members.byId.has(person.userId);

// ── Linking a person to an account („Zusammenlegen“, R5) ────────────────────

export type PersonLinkErrorCode = 'unknown_person' | 'linked_elsewhere' | 'malformed_persons';

/** The plan cannot be linked as asked (like PersonLinkError on the server). */
export class PersonLinkError extends Error {
  constructor(readonly code: PersonLinkErrorCode) {
    super(code);
    this.name = 'PersonLinkError';
  }
}

export interface LinkPersonArgs {
  /** The person that will stand for the account (survivor). */
  personId: string;
  userId: number;
  /** The account's name (for `useAccountName`). */
  accountName: string;
  /** Rename the survivor to the account's name (normalised). */
  useAccountName: boolean;
}

/** What linking did (the shape of the shared fixtures' `result`). */
export interface LinkPersonOutcome {
  personId: string;
  /** The survivor's name afterwards. */
  name: string;
  /** Persons that were linked to the account before and were absorbed (removed). */
  absorbed: Array<{ id: string; name: string }>;
  /** The survivor was not linked before. */
  linked: boolean;
  renamed: { from: string; to: string } | null;
  /** The survivor had no team and took the first team of the absorbed persons. */
  team: { from: null; to: string } | null;
  changed: boolean;
}

/** `list` with the ids of `from` replaced by `to`, without duplicates (the first occurrence stays); null = nothing to change. */
const remapIds = (list: unknown, from: ReadonlySet<string>, to: string): unknown[] | null => {
  if (!Array.isArray(list) || !list.some((id) => typeof id === 'string' && from.has(id))) return null;
  const out: unknown[] = [];
  const seen = new Set<string>();
  for (const value of list) {
    let id = value;
    if (typeof id === 'string') {
      if (from.has(id)) id = to;
      if (seen.has(id as string)) continue;
      seen.add(id as string);
    }
    out.push(id);
  }
  return out;
};

/** A well-formed `visibleTo` (only `personIds`/`teamIds`, lists of strings) – like field_visibility_lists(). */
const isWellFormedVisibility = (visibleTo: unknown): visibleTo is FieldVisibility =>
  isPlainObject(visibleTo)
  && Object.entries(visibleTo).every(([key, ids]) =>
    (key === 'personIds' || key === 'teamIds') && Array.isArray(ids) && ids.every((id) => typeof id === 'string'));

/**
 * „Person P steht für Konto U“ – the pure operation behind the link endpoint
 * (session_data_link_person()). P gets `userId` U; every other person linked
 * to U is absorbed: its assignments (`personIds`, rooms on every day and
 * level) and well-formed field audiences (`visibleTo.personIds`) point to P
 * afterwards, without duplicates (first occurrence wins), and it is removed.
 * P keeps id, place, colour, team and name (`useAccountName`: the account's
 * name). Without a team P takes the first team of the absorbed persons.
 * Throws {@link PersonLinkError}. Never changes `data`.
 */
export const linkPersonToAccount = (
  data: WorkshopData,
  { personId, userId, accountName, useAccountName }: LinkPersonArgs,
): { data: WorkshopData; result: LinkPersonOutcome } => {
  const raw = (data as { persons?: unknown }).persons;
  if (raw !== undefined && raw !== null && !Array.isArray(raw)) throw new PersonLinkError('malformed_persons');
  const next = structuredClone(data);
  const persons: unknown[] = Array.isArray(next.persons) ? (next.persons as unknown[]) : [];
  const survivor = persons.find((person): person is Record<string, unknown> => isPlainObject(person) && person.id === personId);
  if (!survivor) throw new PersonLinkError('unknown_person');
  const current = personAccount(survivor);
  if (current !== null && current !== userId) throw new PersonLinkError('linked_elsewhere');
  // An invalid value (0, text) counts as none and is replaced.
  if (current === null && 'userId' in survivor) delete survivor.userId;

  const absorbed: Array<{ id: string; name: string; teamId: unknown }> = [];
  const absorbedIds = new Set<string>();
  const kept: unknown[] = [];
  for (const person of persons) {
    if (person !== survivor && personAccount(person) === userId) {
      const record = person as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id : null;
      absorbed.push({ id: id ?? '', name: typeof record.name === 'string' ? record.name : '', teamId: record.teamId });
      if (id !== null && id !== personId) absorbedIds.add(id);
      continue;
    }
    kept.push(person);
  }

  const linked = current === null;
  let renamed: LinkPersonOutcome['renamed'] = null;
  let team: LinkPersonOutcome['team'] = null;
  if (useAccountName) {
    const name = normalizePersonName(accountName);
    const old = typeof survivor.name === 'string' ? survivor.name : '';
    if (name !== '' && name !== old) {
      survivor.name = name;
      renamed = { from: old, to: name };
    }
  }
  if (withoutTeam(survivor)) {
    const adopted = absorbed.find((entry) => typeof entry.teamId === 'string' && entry.teamId !== '');
    if (adopted) {
      survivor.teamId = adopted.teamId;
      team = { from: null, to: adopted.teamId as string };
    }
  }
  if (linked) survivor.userId = userId;
  if (absorbed.length > 0) next.persons = kept as Person[];

  if (absorbedIds.size > 0) {
    forEachItem(next, (item) => {
      const record = item as unknown as Record<string, unknown>;
      const ids = remapIds(record.personIds, absorbedIds, personId);
      if (ids !== null) record.personIds = ids;
      const lanes = record.lanePersons;
      if (Array.isArray(lanes) || isPlainObject(lanes)) {
        const entries = lanes as Record<string, unknown>;
        for (const key of Object.keys(entries)) {
          const remapped = remapIds(entries[key], absorbedIds, personId);
          if (remapped !== null) entries[key] = remapped;
        }
      }
    });
    for (const field of Array.isArray(next.fields) ? (next.fields as unknown[]) : []) {
      // A malformed audience stays as it is (only the owner reads such a field).
      if (isPlainObject(field) && 'visibleTo' in field && isWellFormedVisibility(field.visibleTo)) {
        const visibleTo = field.visibleTo as Record<string, unknown>;
        const ids = remapIds(visibleTo.personIds, absorbedIds, personId);
        if (ids !== null) visibleTo.personIds = ids;
      }
    }
  }

  return {
    data: next,
    result: {
      personId,
      name: typeof survivor.name === 'string' ? survivor.name : '',
      absorbed: absorbed.map(({ id, name }) => ({ id, name })),
      linked,
      renamed,
      team,
      changed: linked || absorbed.length > 0 || renamed !== null || team !== null,
    },
  };
};

// ── Who reads restricted fields (the merge guard) ────────────────────────────

/** Per account its persons and their teams (field_account_audiences()). */
const accountAudiences = (data: Pick<WorkshopData, 'persons'>): Map<number, FieldAudience> => {
  const audiences = new Map<number, { personIds: Set<string>; teamIds: Set<string> }>();
  for (const person of Array.isArray(data.persons) ? data.persons : []) {
    const account = personAccount(person);
    if (account === null || typeof person.id !== 'string') continue;
    const audience = audiences.get(account) ?? { personIds: new Set<string>(), teamIds: new Set<string>() };
    audience.personIds.add(person.id);
    if (typeof person.teamId === 'string') audience.teamIds.add(person.teamId);
    audiences.set(account, audience);
  }
  return audiences;
};

/**
 * For each restricted field (by position; `hiddenAudiences` – the audiences
 * of fields hidden from an editor, SessionDetail.hiddenFieldAudiences – are
 * appended after them), the sorted accounts other than the owner that may
 * read it. Like session_restricted_field_readers().
 */
export const restrictedFieldReaders = (
  data: Pick<WorkshopData, 'persons' | 'fields'>,
  ownerId: number | null,
  hiddenAudiences: readonly FieldVisibility[] = [],
): Array<[number, number[]]> => {
  const audiences = accountAudiences(data);
  const fields: Array<Pick<PlanField, 'visibleTo'>> = [
    ...(Array.isArray(data.fields) ? (data.fields as unknown[]) : []).map((field) => field as Pick<PlanField, 'visibleTo'>),
    ...hiddenAudiences.map((visibleTo) => ({ visibleTo })),
  ];
  const out: Array<[number, number[]]> = [];
  fields.forEach((field, index) => {
    if (!isPlainObject(field) || !('visibleTo' in field)) return;
    const readers = [...audiences.entries()]
      .filter(([account, audience]) => account !== ownerId && isFieldVisibleTo(field, audience))
      .map(([account]) => account)
      .sort((a, b) => a - b);
    out.push([index, readers]);
  });
  return out;
};

/**
 * Whether `after` changes who may read any restricted field – the server then refuses an editor
 * (403 visibility_owner_only). `hiddenAfter`: the audiences of the hidden fields in `after`
 * (default: unchanged; after a merge see {@link remapHiddenAudiences}).
 */
export const readersChanged = (
  before: Pick<WorkshopData, 'persons' | 'fields'>,
  after: Pick<WorkshopData, 'persons' | 'fields'>,
  ownerId: number | null,
  hiddenAudiences: readonly FieldVisibility[] = [],
  hiddenAfter: readonly FieldVisibility[] = hiddenAudiences,
): boolean =>
  JSON.stringify(restrictedFieldReaders(before, ownerId, hiddenAudiences))
  !== JSON.stringify(restrictedFieldReaders(after, ownerId, hiddenAfter));

/**
 * The audiences of fields hidden from the caller after a merge: the server remaps them like the
 * visible ones (absorbed person ids point to the survivor, no duplicates, the first stays), so
 * the readers of such a field do not change by the merge itself.
 */
export const remapHiddenAudiences = (
  hiddenAudiences: readonly FieldVisibility[],
  absorbedIds: ReadonlySet<string>,
  personId: string,
): FieldVisibility[] => hiddenAudiences.map((audience) => {
  if (absorbedIds.size === 0 || !isWellFormedVisibility(audience)) return audience;
  const ids = remapIds(audience.personIds, absorbedIds, personId);
  return ids === null ? audience : { ...audience, personIds: ids as string[] };
});

// ── What the share dialog and the row menu show ──────────────────────────────

/** How often a person is assigned: items (every day and level) plus rooms. */
export const personAssignmentCount = (data: WorkshopData, personId: string): number => {
  let count = 0;
  forEachItem(data, (item) => {
    if (Array.isArray(item.personIds) && item.personIds.includes(personId)) count += 1;
    for (const list of laneLists(item.lanePersons)) if (Array.isArray(list) && list.includes(personId)) count += 1;
  });
  return count;
};

/** Persons without an account (no valid `userId`): the ones that can be merged with an account. */
export const unlinkedPersons = (persons: readonly Person[]): Person[] =>
  persons.filter((person) => isPlainObject(person) && personAccount(person) === null);

const sameName = (a: string, b: string): boolean => normalizePersonSearch(a) !== '' && normalizePersonSearch(a) === normalizePersonSearch(b);

/** Where an account with access stands among the persons of a plan. */
export interface MemberPersonStatus {
  /** The (first) person linked to the account, or null. */
  linked: Person | null;
  /** Persons without account with the same name (case, diacritics and spaces ignored). */
  suggestions: Person[];
  /** Every person without account that could be merged: suggestions first, then plan order. */
  candidates: Person[];
}

export const memberPersonStatus = (persons: readonly Person[], member: Pick<SessionMember, 'id' | 'name'>): MemberPersonStatus => {
  const linked = persons.find((person) => personAccount(person) === member.id) ?? null;
  const unlinked = unlinkedPersons(persons);
  const suggestions = unlinked.filter((person) => sameName(person.name, member.name));
  return { linked, suggestions, candidates: [...suggestions, ...unlinked.filter((person) => !suggestions.includes(person))] };
};

/** An account to choose for a fixed person (row menu „Mit Konto zusammenlegen …“). */
export interface AccountCandidate {
  member: SessionMember;
  /** The person already linked to the account (it would be absorbed), or null. */
  linked: Person | null;
  sameName: boolean;
}

/** The accounts with access for a person without account: same name first, then accounts without person, then the others. */
export const accountCandidates = (persons: readonly Person[], person: Person, members: readonly SessionMember[]): AccountCandidate[] => {
  const rank = (candidate: AccountCandidate) => (candidate.sameName ? 0 : candidate.linked ? 2 : 1);
  return members
    .map((member) => ({
      member,
      linked: persons.find((other) => other.id !== person.id && personAccount(other) === member.id) ?? null,
      sameName: sameName(person.name, member.name),
    }))
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => rank(a.candidate) - rank(b.candidate) || a.index - b.index)
    .map(({ candidate }) => candidate);
};

/** What a merge would do, for the confirmation (computed with {@link linkPersonToAccount}). */
export interface LinkPreview {
  /** Persons that go into the survivor, with how many assignments move over. */
  absorbed: Array<{ id: string; name: string; assignments: number }>;
  /** Name of a team the survivor takes over. */
  teamAdopted: string | null;
  /** Teams of absorbed persons the account leaves (the survivor keeps its own). */
  teamsDropped: string[];
  /** Restricted fields (visible to the caller) the account reads afterwards and did not before, and the reverse. */
  widened: string[];
  narrowed: string[];
  /** Who reads some restricted field changes (incl. fields hidden from the caller): only the owner may merge. */
  readersChange: boolean;
  /** The operation changes nothing. */
  unchanged: boolean;
  /** Why it cannot be done. */
  error: PersonLinkErrorCode | null;
}

const teamName = (data: WorkshopData, teamId: unknown): string | null => {
  if (typeof teamId !== 'string' || teamId === '') return null;
  const team = (Array.isArray(data.teams) ? data.teams : []).find((candidate) => candidate?.id === teamId);
  return team && typeof team.name === 'string' ? team.name : null;
};

/** Field names the account may read in a state (owner: none – the owner reads everything anyway). */
const readableRestrictedFields = (data: WorkshopData, userId: number): Map<string, string> => {
  const audience = accountAudiences(data).get(userId) ?? { personIds: new Set<string>(), teamIds: new Set<string>() };
  return new Map(getPlanFields(data)
    .filter((field) => isPlainObject(field) && 'visibleTo' in field && isFieldVisibleTo(field, audience))
    .map((field) => [field.id, field.name]));
};

/**
 * Preview of merging `personId` with account `userId` in `data` (as the
 * caller sees it): assignments that move, teams, and – unless the account is
 * the owner's – restricted fields it gains or loses. `hiddenAudiences` lets an
 * editor's preview tell a refusal caused by fields it cannot see.
 */
export const linkPreview = (
  data: WorkshopData,
  args: LinkPersonArgs,
  ownerId: number | null,
  hiddenAudiences: readonly FieldVisibility[] = [],
): LinkPreview => {
  const empty: LinkPreview = {
    absorbed: [], teamAdopted: null, teamsDropped: [], widened: [], narrowed: [], readersChange: false, unchanged: true, error: null,
  };
  let outcome: ReturnType<typeof linkPersonToAccount>;
  try {
    outcome = linkPersonToAccount(data, args);
  } catch (error) {
    return { ...empty, error: error instanceof PersonLinkError ? error.code : 'malformed_persons' };
  }
  const { result } = outcome;
  const persons = Array.isArray(data.persons) ? data.persons : [];
  const survivor = persons.find((person) => person?.id === args.personId);
  const survivorTeam = survivor && typeof survivor.teamId === 'string' && survivor.teamId !== '' ? survivor.teamId : null;
  const absorbedPersons = persons.filter((person) => person !== survivor && personAccount(person) === args.userId);
  const teamsDropped = survivorTeam === null ? [] : [...new Set(absorbedPersons
    .map((person) => person.teamId)
    .filter((teamId) => typeof teamId === 'string' && teamId !== '' && teamId !== survivorTeam)
    .map((teamId) => teamName(data, teamId))
    .filter((name): name is string => name !== null))];
  let widened: string[] = [];
  let narrowed: string[] = [];
  if (args.userId !== ownerId) {
    const before = readableRestrictedFields(data, args.userId);
    const after = readableRestrictedFields(outcome.data, args.userId);
    widened = [...after].filter(([id]) => !before.has(id)).map(([, name]) => name);
    narrowed = [...before].filter(([id]) => !after.has(id)).map(([, name]) => name);
  }
  return {
    absorbed: result.absorbed.map((entry) => ({ ...entry, assignments: personAssignmentCount(data, entry.id) })),
    teamAdopted: result.team ? teamName(data, result.team.to) : null,
    teamsDropped,
    widened,
    narrowed,
    readersChange: result.changed && readersChanged(data, outcome.data, ownerId, hiddenAudiences,
      remapHiddenAudiences(hiddenAudiences, new Set(result.absorbed.map((entry) => entry.id).filter((id) => id !== args.personId)), args.personId)),
    unchanged: !result.changed,
    error: null,
  };
};
