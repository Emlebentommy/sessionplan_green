/**
 * peopleSearch — the search of „Mitwirkende“ (SIDEBAR_SPEC §3.5, §6.3) and
 * the order of its rows.
 *
 * Shown from 8 persons (inactive ones count). A query matches a person's
 * name, the name of its linked account and its team's name (accents, case
 * and repeated spaces are ignored, `normalizePersonSearch`); a team whose
 * name matches shows with all its members.
 */
import { findTeam, normalizePersonSearch } from '@/lib/people';
import type { Person, Team } from '@/types/workshop';

/** Persons from which „Mitwirkende“ offers a search. */
export const PEOPLE_SEARCH_THRESHOLD = 8;

export interface PeopleSearchResult {
  /** IDs of the persons shown. */
  persons: ReadonlySet<string>;
  /** IDs of the teams shown (a match of their own or a shown member). */
  teams: ReadonlySet<string>;
}

/** What a query shows; null for an empty query (everything). `accountName` gives the linked account's name. */
export const searchPeople = (
  persons: readonly Person[],
  teams: readonly Team[],
  query: string,
  accountName: (person: Person) => string | null = () => null,
): PeopleSearchResult | null => {
  const needle = normalizePersonSearch(query);
  if (!needle) return null;
  const hit = (text: string | null | undefined) => !!text && normalizePersonSearch(text).includes(needle);
  const matchedTeams = new Set(teams.filter((team) => hit(team.name)).map((team) => team.id));
  const shownPersons = new Set<string>();
  const shownTeams = new Set<string>(matchedTeams);
  for (const person of persons) {
    const team = findTeam(teams, person.teamId);
    if (hit(person.name) || hit(accountName(person)) || (team && matchedTeams.has(team.id))) {
      shownPersons.add(person.id);
      if (team) shownTeams.add(team.id);
    }
  }
  return { persons: shownPersons, teams: shownTeams };
};

/** Inactive persons last within their group; otherwise the plan's order. */
export const inactiveLast = (persons: readonly Person[], isInactive: (person: Person) => boolean): Person[] => [
  ...persons.filter((person) => !isInactive(person)),
  ...persons.filter((person) => isInactive(person)),
];
