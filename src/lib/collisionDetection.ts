/**
 * collisionDetection — Custom dnd-kit collision detection for the timeline.
 *
 * Role: Distinguishes between sidebar drags (new blocks dropped onto the timeline),
 *       timeline-item drags (reordering) and person/team drags from „Mitwirkende“
 *       (assigning; src/lib/peopleDrop.ts), applying different hit-test priority
 *       rules for each. Replaces the default dnd-kit strategy.
 * Used by: WorkshopPlanner (DndContext collisionDetection prop)
 */
import { pointerWithin, closestCenter, CollisionDetection } from '@dnd-kit/core';
import type { Active, ClientRect, Collision, DroppableContainer, UniqueIdentifier } from '@dnd-kit/core';
import { WorkshopItem } from '@/types/workshop';
import { findParentId } from '@/lib/workshopUtils';
import { isPeopleDragData, PEOPLE_TARGET, TEAM_TARGET } from '@/lib/peopleDrop';

type CollisionArgs = {
  active: Active;
  collisionRect: ClientRect;
  droppableRects: Map<UniqueIdentifier, ClientRect>;
  droppableContainers: DroppableContainer[];
  pointerCoordinates: { x: number; y: number } | null;
};

/**
 * The topmost element at a point of the viewport (the drag overlay left out),
 * null when there is none, undefined where the browser cannot tell (tests).
 */
export type PointHitTest = (point: { x: number; y: number }) => Element | null | undefined;

/** Class of the drag overlay while a person or team is dragged: never a drop target itself. */
export const PEOPLE_DRAG_OVERLAY_CLASS = 'people-drag-overlay';

/** {@link PointHitTest} on the page: `document.elementsFromPoint`, skipping the people drag's overlay. */
export const elementAtPoint: PointHitTest = ({ x, y }) => {
  if (typeof document === 'undefined' || typeof document.elementsFromPoint !== 'function') return undefined;
  return document.elementsFromPoint(x, y).find((element) => !element.closest(`.${PEOPLE_DRAG_OVERLAY_CLASS}`)) ?? null;
};

export interface CollisionDetectionOptions {
  /** What is under the pointer, for person/team drags (default: {@link elementAtPoint}). */
  hitTest?: PointHitTest;
}

const droppableType = (container: DroppableContainer | undefined): unknown => container?.data?.current?.type;

const collisionType = (collision: Collision): unknown =>
  droppableType(collision.data?.droppableContainer as DroppableContainer | undefined);

/** Droppables only person/team drags use: never a result for any other drag. */
const isPeopleOnlyCollision = (collision: Collision): boolean => {
  const type = collisionType(collision);
  return type === PEOPLE_TARGET || type === TEAM_TARGET;
};

const withoutPeopleTargets = (collisions: Collision[]): Collision[] => collisions.filter((collision) => !isPeopleOnlyCollision(collision));

/**
 * Person/team drags: only what is under the pointer counts, never the closest
 * droppable. Priority: a team in „Mitwirkende“ (persons only), else the
 * innermost card (a block in a room wins over the room), else a breakout room.
 * Nothing under the pointer (gaps, a group's children area, drop zones, the
 * footer, header or toasts above a card) means no target.
 *
 * With a hit test (the browser), the topmost element under the pointer
 * decides, so a card scrolled under the sticky header or a team scrolled out
 * of the sidebar's list is never hit; without one (tests), the measured rects.
 */
const handlePeopleDrag = (args: CollisionArgs, kind: 'person' | 'team', hitTest: PointHitTest): Collision[] => {
  const accepts = (type: unknown) =>
    type === PEOPLE_TARGET || type === 'breakout-lane' || (kind === 'person' && type === TEAM_TARGET);
  const point = args.pointerCoordinates;
  if (!point) return [];
  const hit = hitTest(point);
  if (hit === null) return [];

  let hits: Collision[];
  if (hit === undefined) {
    hits = pointerWithin(args).filter((collision) => accepts(collisionType(collision)));
  } else {
    hits = args.droppableContainers
      .filter((container) => accepts(droppableType(container)) && !!container.node.current?.contains(hit))
      .map((container) => ({ id: container.id, data: { droppableContainer: container, value: 0 } }));
  }

  const team = hits.find((collision) => collisionType(collision) === TEAM_TARGET);
  if (team) return [team];
  const cards = hits.filter((collision) => collisionType(collision) === PEOPLE_TARGET);
  if (cards.length > 0) {
    const nodeOf = (collision: Collision) =>
      (collision.data?.droppableContainer as DroppableContainer | undefined)?.node.current ?? null;
    const area = (collision: Collision) => {
      const rect = args.droppableRects.get(collision.id);
      return rect ? rect.width * rect.height : Infinity;
    };
    // The innermost card: the one inside the others (DOM), else the smallest (rects).
    const innermost = cards.reduce((best, candidate) => {
      const bestNode = nodeOf(best);
      const candidateNode = nodeOf(candidate);
      if (hit && bestNode && candidateNode && bestNode !== candidateNode) {
        return bestNode.contains(candidateNode) ? candidate : best;
      }
      return area(candidate) < area(best) ? candidate : best;
    });
    return [innermost];
  }
  const room = hits.find((collision) => collisionType(collision) === 'breakout-lane');
  return room ? [room] : [];
};

/**
 * Custom collision detection for drag and drop
 * Handles sidebar drags, timeline item drags and person/team drags with different priority levels
 */
export const createCustomCollisionDetection = (
  workshopItems: WorkshopItem[],
  activeParentId: string | null,
  { hitTest = elementAtPoint }: CollisionDetectionOptions = {},
): CollisionDetection => {
  return (args: CollisionArgs) => {
    const { active } = args;

    // Persons and teams from „Mitwirkende“: their own targets and rules.
    const activeData = active.data.current;
    if (isPeopleDragData(activeData)) {
      return handlePeopleDrag(args, activeData.type, hitTest);
    }
    
    // Check if we're dragging from sidebar or add buttons
    const isSidebarDrag = active.data.current?.type === 'blocktype' ||
                          active.data.current?.type === 'library' ||
                          active.data.current?.type === 'new-block' ||
                          active.data.current?.type === 'new-group' ||
                          active.data.current?.type === 'new-breakout';
    
    if (isSidebarDrag) {
      return handleSidebarDrag(args);
    }
    
    // For timeline item drags
    return handleTimelineDrag(args, workshopItems, activeParentId);
  };
};

/**
 * Handles collision detection for sidebar drags
 */
const handleSidebarDrag = (args: CollisionArgs) => {
  // Targets of person/team drags are disabled outside them; never let a stale one through.
  const pointerCollisions = withoutPeopleTargets(pointerWithin(args));
  const closestCenterCollisions = withoutPeopleTargets(closestCenter(args));
  
  if (pointerCollisions.length > 0) {
    // Check for top drop zone first
    const topDropZone = pointerCollisions.find((collision: Collision) => 
      collision.id === 'drop-zone-top'
    );
    if (topDropZone) return [topDropZone];
    
    // Check for bottom drop zone
    const bottomDropZone = pointerCollisions.find((collision: Collision) => 
      collision.id === 'drop-zone-bottom'
    );
    if (bottomDropZone) return [bottomDropZone];
    
    // Check for breakout lane drop zones
    const breakoutLaneDropZone = pointerCollisions.find((collision: Collision) => 
      typeof collision.id === 'string' && collision.id.includes('-lane-')
    );
    if (breakoutLaneDropZone) return [breakoutLaneDropZone];
    
    // Check for container drop zones
    const containerDropZone = pointerCollisions.find((collision: Collision) => 
      typeof collision.id === 'string' && collision.id.startsWith('container-')
    );
    if (containerDropZone) return [containerDropZone];
  }
  
  // Also allow dropping between top-level items
  const itemCollisions = closestCenterCollisions.filter((collision: Collision) => {
    if (typeof collision.id !== 'string') return false;
    
    // Skip drop zones, container zones, and lane zones
    if (collision.id.startsWith('container-') || 
        collision.id.includes('-lane-') ||
        collision.id === 'drop-zone-top' || 
        collision.id === 'drop-zone-bottom') {
      return false;
    }
    
    return true;
  });
  
  return itemCollisions.length > 0 ? itemCollisions : closestCenterCollisions;
};

/**
 * Handles collision detection for timeline item drags
 */
const handleTimelineDrag = (args: CollisionArgs, workshopItems: WorkshopItem[], activeParentId: string | null) => {
  // Targets of person/team drags are disabled outside them; never let a stale one through.
  const pointerCollisions = withoutPeopleTargets(pointerWithin(args));

  const isAncestorOfActiveItem = (containerId: string): boolean => {
    let parentId = activeParentId;

    while (parentId !== null && parentId !== undefined) {
      if (parentId === containerId) return true;
      parentId = findParentId(workshopItems, parentId);
    }

    return false;
  };

  const isPointerInsideActiveParent = (): boolean => {
    if (!activeParentId || !args.pointerCoordinates) return false;

    const rect = args.droppableRects.get(activeParentId);
    if (!rect) return false;

    const { x, y } = args.pointerCoordinates;
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  };
  
  // PRIORITY 1: Check for explicit drop zones first
  
  // Breakout lane drop zones - highest priority for cross-lane drops
  const breakoutLaneDropZone = pointerCollisions.find((collision: Collision) => 
    typeof collision.id === 'string' && collision.id.includes('-lane-')
  );
  if (breakoutLaneDropZone) {
    return [breakoutLaneDropZone];
  }
  
  // Container drop zones
  const containerDropZone = pointerCollisions.find((collision: Collision) => 
    typeof collision.id === 'string' &&
    collision.id.startsWith('container-') &&
    // Do not let an enclosing group intercept reordering while the pointer is
    // still inside the active breakout. Once it leaves the breakout, that
    // group is a valid drop target again.
    !(isAncestorOfActiveItem(collision.id.slice('container-'.length)) && isPointerInsideActiveParent())
  );
  if (containerDropZone) {
    return [containerDropZone];
  }
  
  // Top/bottom drop zones
  const topDropZone = pointerCollisions.find((collision: Collision) => 
    collision.id === 'drop-zone-top'
  );
  if (topDropZone) return [topDropZone];
  
  const bottomDropZone = pointerCollisions.find((collision: Collision) => 
    collision.id === 'drop-zone-bottom'
  );
  if (bottomDropZone) return [bottomDropZone];
  
  // PRIORITY 2: Get all closest center collisions
  const closestCenterCollisions = withoutPeopleTargets(closestCenter(args));
  
  // Filter for item collisions (not drop zones)
  const itemCollisions = closestCenterCollisions.filter((collision: Collision) => {
    if (typeof collision.id !== 'string') return false;
    
    // Skip drop zones and container zones
    if (collision.id.startsWith('container-') || 
        collision.id.includes('-lane-') ||
        collision.id === 'drop-zone-top' || 
        collision.id === 'drop-zone-bottom') {
      return false;
    }
    
    return true;
  });
  
  // PRIORITY 3: Check for same-level vs cross-level collisions
  const sameLevelCollisions = itemCollisions.filter((collision: Collision) => {
    const targetParentId = findParentId(workshopItems, collision.id as string);
    return targetParentId === activeParentId;
  });
  
  const crossLevelCollisions = itemCollisions.filter((collision: Collision) => {
    const targetParentId = findParentId(workshopItems, collision.id as string);
    return targetParentId !== activeParentId;
  });
  
  // Prefer same-level for smooth sorting
  if (sameLevelCollisions.length > 0) {
    // If cross-level collision is significantly closer, prefer that
    if (crossLevelCollisions.length > 0 && 
        crossLevelCollisions[0].data.value < sameLevelCollisions[0].data.value * 0.8) {
      return crossLevelCollisions;
    }
    return sameLevelCollisions;
  }
  
  // Return cross-level or all collisions as fallback
  return crossLevelCollisions.length > 0 ? crossLevelCollisions : closestCenterCollisions;
};
