/**
 * usePeopleDropTarget — a card as a target for persons and teams dragged
 * from „Mitwirkende“: a block (at any depth), the title card of a group or
 * the header of a breakout. Enabled only while such a drag runs, and never in
 * a read-only planner, so block drags and viewers never meet it.
 *
 * Returns the ref for the target element and, while the drag hovers it, what
 * dropping would do (the same resolver as the drop itself).
 */
import { useDroppable } from '@dnd-kit/core';
import { usePeopleDrag } from '@/hooks/useDragDropContext';
import { PEOPLE_TARGET, peopleDropStateOf, peopleTargetId, resolvePeopleDrop, type PeopleDrop, type PeopleDropState } from '@/lib/peopleDrop';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';
import { usePlanTeams } from '@/modules/planner/planTeams';
import type { PeopleTargetData } from '@/types/dnd';
import type { Person, WorkshopItem } from '@/types/workshop';

export interface PeopleDropTarget {
  setNodeRef: (element: HTMLElement | null) => void;
  /** What dropping the hovering person or team here would do; null while nothing hovers. */
  drop: PeopleDrop | null;
  state: PeopleDropState;
}

export const usePeopleDropTarget = (item: WorkshopItem, persons: readonly Person[]): PeopleDropTarget => {
  const drag = usePeopleDrag();
  const readOnly = usePlannerReadOnly();
  const teams = usePlanTeams();
  const data: PeopleTargetData = { type: PEOPLE_TARGET, itemId: item.id };
  const { setNodeRef, isOver } = useDroppable({ id: peopleTargetId(item.id), disabled: readOnly || !drag, data });
  const drop = isOver && drag && !readOnly
    ? resolvePeopleDrop(drag, { kind: 'item', itemId: item.id }, { items: [item], persons, teams })
    : null;
  return { setNodeRef, drop, state: peopleDropStateOf(drop) };
};
