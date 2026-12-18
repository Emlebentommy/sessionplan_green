/**
 * peopleDrop — dragging persons and teams from „Mitwirkende“ (pure).
 *
 * A person or a team is dropped onto a block (any depth), the title card of a
 * group, the header of a breakout or a room of a breakout; a person also onto
 * a team or „Ohne Team“. Assignments stay `item.personIds` (+ `lanePersons`
 * for rooms): a team drop assigns the team's current members, like „Ganzes
 * Team“. Drag data carries IDs only; names come from the current plan.
 *
 * Their droppables exist next to the ones of block drags, are enabled only
 * while a person or team is dragged, and are told apart by their data type
 * (collisionDetection.ts, useDragHandlers.ts). What a drop does is decided
 * here, by {@link resolvePeopleDrop}, for the drop itself and for the
 * feedback while hovering (cards, teams, the overlay's badge), so both agree.
 */
import type { ActiveData, PeopleTargetData, TeamTargetData } from '@/types/dnd';
import type { Person, Team, WorkshopData, WorkshopItem } from '@/types/workshop';
import { findTeam, getTeamMemberIds, getTeams } from '@/lib/people';
import { findItemById } from '@/lib/workshopUtils';
import { DEFAULT_LANES } from '@/lib/workshopDefaults';

/** What is dragged from „Mitwirkende“. */
export type PeopleDragData = Extract<ActiveData, { type: 'person' | 'team' }>;

export const PEOPLE_TARGET: PeopleTargetData['type'] = 'people-target';
export const TEAM_TARGET: TeamTargetData['type'] = 'team-target';
const BREAKOUT_LANE = 'breakout-lane';

const PERSON_DRAG_PREFIX = 'person:';
const TEAM_DRAG_PREFIX = 'team:';

/** Draggable ID of a person row (never `-lane-` or `container-`, so block-drag code never mistakes it). */
export const personDragId = (personId: string): string => `${PERSON_DRAG_PREFIX}${personId}`;
/** Draggable ID of a team header. */
export const teamDragId = (teamId: string): string => `${TEAM_DRAG_PREFIX}${teamId}`;
/** Droppable ID of a card (block, group title card, breakout header) for persons and teams. */
export const peopleTargetId = (itemId: string): string => `people:${itemId}`;
/** Droppable ID of a team in the sidebar; `null` = „Ohne Team“. */
export const teamTargetId = (teamId: string | null): string => `team-drop:${teamId ?? ''}`;

/** The draggable ID belongs to a person or team row. */
export const isPeopleDragId = (id: unknown): boolean =>
  typeof id === 'string' && (id.startsWith(PERSON_DRAG_PREFIX) || id.startsWith(TEAM_DRAG_PREFIX));

/** IDs of the other rows of the tool panels: categories, structure tiles („Ohne Kategorie“, Gruppe, Breakout), block templates. */
const PANEL_DRAG_PREFIXES = ['blocktype-', 'library-', 'special-'] as const;

/** The draggable ID belongs to a row of a tool panel (persons and teams included). */
export const isPanelDragId = (id: unknown): boolean =>
  isPeopleDragId(id) || (typeof id === 'string' && PANEL_DRAG_PREFIXES.some((prefix) => id.startsWith(prefix)));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** Drag data of a person or a team (anything else: block types, library, timeline items). */
export const isPeopleDragData = (data: unknown): data is PeopleDragData =>
  isRecord(data)
  && ((data.type === 'person' && typeof data.personId === 'string')
    || (data.type === 'team' && typeof data.teamId === 'string'));

/** Where a person or team was dropped (or is hovering). */
export type PeopleDropTarget =
  | { kind: 'item'; itemId: string }
  | { kind: 'room'; breakoutId: string; laneIndex: number }
  | { kind: 'team'; teamId: string | null };

/**
 * The target behind a droppable's data: a card, a room of a breakout (the
 * rooms' existing droppables) or a team; null for anything else.
 */
export const peopleDropTargetOf = (over: { data?: { current?: unknown } } | null | undefined): PeopleDropTarget | null => {
  const data = over?.data?.current;
  if (!isRecord(data)) return null;
  if (data.type === PEOPLE_TARGET && typeof data.itemId === 'string') return { kind: 'item', itemId: data.itemId };
  if (data.type === BREAKOUT_LANE && typeof data.parentId === 'string' && typeof data.laneIndex === 'number') {
    return { kind: 'room', breakoutId: data.parentId, laneIndex: data.laneIndex };
  }
  if (data.type !== TEAM_TARGET) return null;
  if (typeof data.teamId === 'string') return { kind: 'team', teamId: data.teamId };
  return data.teamId === null ? { kind: 'team', teamId: null } : null;
};

/** What a drop does (see the table in ARCHITECTURE.md, „Mitwirkende ziehen“). */
export type PeopleDrop =
  /** Assigns `personIds` (the missing ones; for a team: of its `total` members) to an item or a room. */
  | { kind: 'assign'; itemId: string; laneIndex?: number; personId?: string; teamId?: string; personIds: string[]; total: number }
  /** Everyone is assigned there already: nothing changes. */
  | { kind: 'already'; itemId: string; laneIndex?: number; personId?: string; teamId?: string }
  /** A team without members: nothing to assign. */
  | { kind: 'team-empty'; teamId: string }
  /** Moves a person into a team (`null`: out of its team). */
  | { kind: 'move'; personId: string; teamId: string | null }
  /** The person is in that team already (or without one, dropped on „Ohne Team“). */
  | { kind: 'same-team'; personId: string; teamId: string | null }
  /** Refused: the move would let another account read a restricted field (`message` as in the person form). */
  | { kind: 'blocked'; personId: string; teamId: string | null; message: string };

export interface PeopleDropContext {
  /** Items of the shown day (any depth). */
  items: readonly WorkshopItem[];
  persons: readonly Person[];
  teams: readonly Team[];
  /**
   * Why a person may not move into this team (field visibility; the person
   * form's check), or null. Absent for the owner, who may move anyone.
   */
  teamWarning?: (person: Person, teamId: string | null) => string | null;
}

/** The breakout room `laneIndex` of `item`, when it has separate rooms and this one. */
const isAssignableRoom = (item: WorkshopItem, laneIndex: number): boolean =>
  item.type === 'breakout'
  && !item.sameInAllBreakouts
  && Number.isInteger(laneIndex)
  && laneIndex >= 0
  && laneIndex < (item.lanes || DEFAULT_LANES);

const roomList = (item: WorkshopItem, laneIndex: number): string[] => {
  const list = item.lanePersons?.[laneIndex];
  return Array.isArray(list) ? list : [];
};

/**
 * Of `ids`, those a drop would add: missing on the item, or (for a room)
 * missing in the room or in the breakout's own persons (a room only offers
 * those, so a drop on a room adds to both).
 */
const missingOn = (item: WorkshopItem, ids: readonly string[], laneIndex?: number): string[] => {
  const assigned = Array.isArray(item.personIds) ? item.personIds : [];
  const room = laneIndex === undefined ? null : roomList(item, laneIndex);
  return ids.filter((id, index) => ids.indexOf(id) === index && (!assigned.includes(id) || (room !== null && !room.includes(id))));
};

/**
 * What dropping `drag` on `target` does in the current plan, or null when it
 * does nothing at all (unknown person, team, item or room; a team dropped on
 * a team; no target). Only known persons are ever assigned.
 */
export const resolvePeopleDrop = (
  drag: PeopleDragData,
  target: PeopleDropTarget | null,
  context: PeopleDropContext,
): PeopleDrop | null => {
  if (!target) return null;
  const { persons, teams } = context;
  const person = drag.type === 'person' ? persons.find((candidate) => candidate.id === drag.personId) ?? null : null;
  const team = drag.type === 'team' ? findTeam(teams, drag.teamId) : null;
  if (!person && !team) return null;

  if (target.kind === 'team') {
    // Persons only: a team is no member of a team.
    if (!person) return null;
    if (target.teamId !== null && !findTeam(teams, target.teamId)) return null;
    // An unknown team counts as none.
    const current = findTeam(teams, person.teamId)?.id ?? null;
    if (current === target.teamId) return { kind: 'same-team', personId: person.id, teamId: target.teamId };
    const message = context.teamWarning?.(person, target.teamId) ?? null;
    if (message) return { kind: 'blocked', personId: person.id, teamId: target.teamId, message };
    return { kind: 'move', personId: person.id, teamId: target.teamId };
  }

  const itemId = target.kind === 'item' ? target.itemId : target.breakoutId;
  const item = findItemById(context.items as WorkshopItem[], itemId);
  if (!item) return null;
  const laneIndex = target.kind === 'room' ? target.laneIndex : undefined;
  if (laneIndex !== undefined && !isAssignableRoom(item, laneIndex)) return null;

  const ids = person ? [person.id] : getTeamMemberIds(persons, team!.id);
  if (team && ids.length === 0) return { kind: 'team-empty', teamId: team.id };
  const who = person ? { personId: person.id } : { teamId: team!.id };
  const where = laneIndex === undefined ? { itemId } : { itemId, laneIndex };
  const missing = missingOn(item, ids, laneIndex);
  if (missing.length === 0) return { kind: 'already', ...where, ...who };
  return { kind: 'assign', ...where, ...who, personIds: missing, total: ids.length };
};

/** How a target shows a hovering drop: adds, nothing to add, refused, or nothing to show. */
export type PeopleDropState = 'add' | 'already' | 'blocked' | 'same' | null;

export const peopleDropStateOf = (drop: PeopleDrop | null): PeopleDropState => {
  switch (drop?.kind) {
    case 'assign':
    case 'move':
      return 'add';
    case 'already':
      return 'already';
    case 'blocked':
      return 'blocked';
    case 'same-team':
      return 'same';
    default:
      return null;
  }
};

/**
 * The plan with the person moved into `teamId` (`null`: out of its team;
 * no empty `teamId` is stored). Null when nothing changes: unknown person or
 * team, or the person is in that team already (an unknown team counts as none).
 */
export const withPersonTeam = <T extends Pick<WorkshopData, 'persons' | 'teams'>>(
  data: T,
  personId: string,
  teamId: string | null,
): T | null => {
  const persons = Array.isArray(data.persons) ? data.persons : [];
  const teams = getTeams(data);
  const person = persons.find((candidate) => candidate.id === personId);
  if (!person || (teamId !== null && !findTeam(teams, teamId))) return null;
  if ((findTeam(teams, person.teamId)?.id ?? null) === teamId) return null;
  return {
    ...data,
    persons: persons.map((candidate) => {
      if (candidate.id !== personId) return candidate;
      const { teamId: _teamId, ...rest } = candidate;
      return teamId === null ? rest : { ...rest, teamId };
    }),
  };
};
