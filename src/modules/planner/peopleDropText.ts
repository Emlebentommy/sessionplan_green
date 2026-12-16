/**
 * peopleDropText — the words of dragging persons and teams from „Mitwirkende“:
 * the toast after a drop, the chip on a hovered card and the screen reader
 * announcements (German first, `people.drop.*` in common.json).
 *
 * Names go in through {@link safePeopleT}: i18next never reads them, so a
 * name like „{{item}}“ stays text.
 */
import type { Announcements } from '@dnd-kit/core';
import { findTeam } from '@/lib/people';
import { isPeopleDragData, peopleDropTargetOf, type PeopleDrop, type PeopleDragData, type PeopleDropTarget } from '@/lib/peopleDrop';
import { findItemById, getRoomName } from '@/lib/workshopUtils';
import { safeT, type HistoryT } from '@/modules/history/historyFormat';
import type { Person, Team, WorkshopItem } from '@/types/workshop';

/** Translates keys of the `common` namespace. */
export type PeopleT = (key: string, options?: Record<string, unknown>) => string;

/** `t` that inserts names as plain text (never interpolated or nested by i18next). */
export const safePeopleT = (t: PeopleT): PeopleT => safeT(t as HistoryT);

/** Where names come from: the shown day's items and the plan's persons and teams. */
export interface PeopleNames {
  items: readonly WorkshopItem[];
  persons: readonly Person[];
  teams: readonly Team[];
}

const personName = (names: PeopleNames, personId: string | undefined): string =>
  names.persons.find((person) => person.id === personId)?.name ?? '';

const teamName = (names: PeopleNames, teamId: string | undefined | null): string =>
  findTeam(names.teams, teamId)?.name ?? '';

/** A card's name in messages: its title, or „Ohne Titel“. */
export const itemLabel = (names: PeopleNames, itemId: string, t: PeopleT): string =>
  findItemById(names.items as WorkshopItem[], itemId)?.title.trim() || t('people.drop.untitled');

/** A room's name in messages: its own name, or „Raum 2“. */
export const roomLabel = (names: PeopleNames, breakoutId: string, laneIndex: number, t: PeopleT): string => {
  const breakout = findItemById(names.items as WorkshopItem[], breakoutId);
  return (breakout && getRoomName(breakout, laneIndex)) ?? `${t('block.room')} ${laneIndex + 1}`;
};

/**
 * The toast after a drop (null: nothing to say, e.g. a person dropped on
 * its own team). An `assign` or `move` toast offers Undo.
 */
export const peopleDropMessage = (drop: PeopleDrop, names: PeopleNames, t: PeopleT): string | null => {
  switch (drop.kind) {
    case 'assign':
    case 'already': {
      const room = drop.laneIndex === undefined ? null : roomLabel(names, drop.itemId, drop.laneIndex, t);
      const item = itemLabel(names, drop.itemId, t);
      if (drop.kind === 'already') {
        if (drop.personId) {
          const person = personName(names, drop.personId);
          return room ? t('people.drop.alreadyRoom', { person, room }) : t('people.drop.already', { person, item });
        }
        const team = teamName(names, drop.teamId);
        return room ? t('people.drop.alreadyTeamRoom', { team, room }) : t('people.drop.alreadyTeam', { team, item });
      }
      if (drop.personId) {
        const person = personName(names, drop.personId);
        return room ? t('people.drop.assignedRoom', { person, room }) : t('people.drop.assigned', { person, item });
      }
      const team = teamName(names, drop.teamId);
      const count = drop.personIds.length;
      // The whole team was missing: „Team … hinzugefügt“; else how many of it.
      if (count === drop.total) {
        return room ? t('people.drop.assignedTeamRoom', { team, room }) : t('people.drop.assignedTeam', { team, item });
      }
      return room
        ? t('people.drop.assignedTeamRoomPartial', { team, room, count })
        : t('people.drop.assignedTeamPartial', { team, item, count });
    }
    case 'team-empty':
      return t('people.drop.teamEmpty', { team: teamName(names, drop.teamId) });
    case 'move': {
      const person = personName(names, drop.personId);
      return drop.teamId === null
        ? t('people.drop.removedFromTeam', { person })
        : t('people.drop.movedToTeam', { person, team: teamName(names, drop.teamId) });
    }
    case 'blocked':
      return drop.message;
    default:
      return null;
  }
};

/** The chip on a hovered card: „+ Anna Berg“, „+ Technik (2)“ or „Schon eingetragen“; null for anything else. */
export const peopleDropChipText = (drop: PeopleDrop | null, names: Pick<PeopleNames, 'persons' | 'teams'>, t: PeopleT): string | null => {
  if (drop?.kind === 'already') return t('people.drop.chipAlready');
  if (drop?.kind !== 'assign') return null;
  const all = { items: [], ...names };
  return drop.personId
    ? t('people.drop.chipAdd', { name: personName(all, drop.personId) })
    : t('people.drop.chipAddTeam', { team: teamName(all, drop.teamId), count: drop.personIds.length });
};

const dragName = (drag: PeopleDragData, names: PeopleNames): string =>
  drag.type === 'person' ? personName(names, drag.personId) : teamName(names, drag.teamId);

const targetName = (target: PeopleDropTarget, names: PeopleNames, t: PeopleT): string => {
  switch (target.kind) {
    case 'item':
      return t('people.drop.announce.over', { target: itemLabel(names, target.itemId, t) });
    case 'room':
      return t('people.drop.announce.over', { target: roomLabel(names, target.breakoutId, target.laneIndex, t) });
    default:
      return target.teamId === null
        ? t('people.drop.announce.overNoTeam')
        : t('people.drop.announce.overTeam', { target: teamName(names, target.teamId) });
  }
};

/**
 * Screen reader announcements of the planner's DndContext: German ones for
 * person/team drags (by name, never by ID); every other drag keeps dnd-kit's
 * own (`fallback`). The result toast announces what the drop did.
 */
export const peopleAnnouncements = (
  getNames: () => PeopleNames,
  t: PeopleT,
  fallback: Announcements,
): Announcements => ({
  onDragStart: ({ active }) => {
    const drag = active.data.current;
    if (!isPeopleDragData(drag)) return fallback.onDragStart({ active });
    const name = dragName(drag, getNames());
    return t(drag.type === 'person' ? 'people.drop.announce.start' : 'people.drop.announce.startTeam', { name });
  },
  onDragOver: ({ active, over }) => {
    if (!isPeopleDragData(active.data.current)) return fallback.onDragOver({ active, over });
    const target = peopleDropTargetOf(over);
    return target ? targetName(target, getNames(), t) : t('people.drop.announce.none');
  },
  onDragEnd: ({ active, over }) => {
    if (!isPeopleDragData(active.data.current)) return fallback.onDragEnd({ active, over });
    return t(peopleDropTargetOf(over) ? 'people.drop.announce.dropped' : 'people.drop.announce.droppedNowhere');
  },
  onDragCancel: ({ active, over }) => {
    if (!isPeopleDragData(active.data.current)) return fallback.onDragCancel({ active, over });
    return t('people.drop.announce.cancel');
  },
});
