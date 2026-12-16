import type { BlockType, WorkshopItem } from './workshop';

export type ActiveData =
  | { type: 'blocktype'; blockType: BlockType }
  | { type: 'library'; item: WorkshopItem }
  | { type: 'new-block' }
  | { type: 'new-group' }
  | { type: 'new-breakout' }
  | { type: 'breakout-lane'; parentId: string; laneIndex: number }
  // Persons and teams dragged from „Mitwirkende“ (src/lib/peopleDrop.ts): IDs only.
  | { type: 'person'; personId: string }
  | { type: 'team'; teamId: string };

/** Droppable data of a card, a group's title card or a breakout's header: persons and teams are dropped there. */
export interface PeopleTargetData {
  type: 'people-target';
  itemId: string;
}

/** Droppable data of a team in „Mitwirkende“ (`teamId: null` = „Ohne Team“): persons are dropped there. */
export interface TeamTargetData {
  type: 'team-target';
  teamId: string | null;
}

export interface DropIndicator {
  overId: string;
  position: 'before' | 'after';
}
