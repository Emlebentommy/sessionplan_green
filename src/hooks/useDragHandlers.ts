/**
 * useDragHandlers — Centralised drag-and-drop state and handlers for the
 * planner's top-level DndContext. Encapsulates:
 *   - the 4 drag state fields (activeId, activeData, activeParentId, dropIndicator)
 *   - the lifecycle handlers (handleDragStart, handleDragOver, handleDragEnd, handleDragCancel)
 *   - the drop handler of rows dragged from a tool panel (handlePanelDrag)
 *   - Alt/Option-drag of a timeline item, which drops a copy and keeps the original
 *   - the memoised custom collision detection
 *   - person/team drags from „Mitwirkende“ (src/lib/peopleDrop.ts): resolved
 *     against the plan while hovering (`peopleDropPreview`) and on drop
 *     (`onPeopleDrop`); they never reach the block-drag code paths
 *
 */
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { TFunction } from 'i18next';
import {
  DragCancelEvent,
  DragEndEvent,
  DragOverEvent,
  DragStartEvent,
  type AutoScrollOptions,
} from '@dnd-kit/core';
import { arrayMove } from '@dnd-kit/sortable';
import {
  WorkshopItem,
  generateId,
  type PlanField,
  type Person,
  type Team,
} from '@/types/workshop';
import {
  createBlockOfType,
  createDuplicateOf,
  createItemFromLibrary,
  createNewBlock,
  createNewBreakout,
  createNewGroup,
  findItemById,
  findItemAndParent,
  findParentId,
  getItemIndex,
  moveItemInTree,
  updateItemInTree,
} from '@/lib/workshopUtils';
import { createCustomCollisionDetection, PEOPLE_DRAG_OVERLAY_CLASS } from '@/lib/collisionDetection';
import {
  isPeopleDragData,
  peopleDropTargetOf,
  resolvePeopleDrop,
  type PeopleDrop,
  type PeopleDragData,
} from '@/lib/peopleDrop';
import {
  DROP_ZONE_BOTTOM,
  DROP_ZONE_TOP,
  getContainedItemId,
  isContainerId,
  isDropZoneId,
  isLaneId,
} from '@/lib/dndConstants';
import type { ActiveData, DropIndicator } from '@/types/dnd';

interface UseDragHandlersArgs {
  workshopItems: WorkshopItem[];
  addItem: (item: Omit<WorkshopItem, 'id'>, parentId?: string, position?: 'start' | 'end', id?: string) => void;
  updateItem: (id: string, updates: Partial<WorkshopItem>) => void;
  moveItem: (
    itemId: string,
    targetParentId: string | null,
    targetIndex?: number,
    additionalUpdates?: Partial<WorkshopItem>,
  ) => void;
  reorderItems: (items: WorkshopItem[]) => void;
  t: TFunction;
  /** The plan's own fields: a library entry keeps only the values that fit them. */
  planFields?: PlanField[];
  /** A library entry (`libraryItem`) was dropped into the plan, as `item` (with the ID it got). */
  onLibraryItemAdded?: (item: WorkshopItem, libraryItem: WorkshopItem) => void;
  /** The plan's persons and teams: what person/team drags resolve against. */
  persons?: readonly Person[];
  teams?: readonly Team[];
  /**
   * Why a person may not move into this team (field visibility, the person
   * form's check), or null; absent for the owner.
   */
  personTeamWarning?: (person: Person, teamId: string | null) => string | null;
  /** A person or team was dropped on a target: what it does, resolved against the current plan. */
  onPeopleDrop?: (drop: PeopleDrop) => void;
}

/** How the drag overlay behaves for the current (or last) drag. */
export interface DragOverlaySettings {
  /** null: no drop animation (a person/team overlay must not fly back into the panel); undefined: the default. */
  dropAnimation: null | undefined;
  /** A person/team overlay is never hit by the pointer (targets are found under it). */
  className: string | undefined;
}

export interface DragHandlers {
  activeId: string | null;
  activeData: ActiveData | undefined;
  activeParentId: string | null;
  dropIndicator: DropIndicator | null;
  /** A timeline item is being dragged with Alt/Option held: dropping copies it. */
  isDuplicating: boolean;
  /** What dropping the dragged person or team here would do (null: not over a target, or another drag). */
  peopleDropPreview: PeopleDrop | null;
  /** Kept after the drop: the overlay reads it while it goes away. */
  overlay: DragOverlaySettings;
  /** For the DndContext: drags from a tool panel scroll its body only while the pointer is over it. */
  autoScroll: AutoScrollOptions;
  customCollisionDetection: ReturnType<typeof createCustomCollisionDetection>;
  handleDragStart: (event: DragStartEvent) => void;
  handleDragOver: (event: DragOverEvent) => void;
  handleDragEnd: (event: DragEndEvent) => void;
  handleDragCancel: (event: DragCancelEvent) => void;
}

type PanelDragData = Extract<ActiveData, { type: 'blocktype' | 'library' | 'new-block' | 'new-group' | 'new-breakout' }>;

const NO_FIELDS: PlanField[] = [];
const NO_PERSONS: readonly Person[] = [];
const NO_TEAMS: readonly Team[] = [];
const DEFAULT_OVERLAY: DragOverlaySettings = { dropAnimation: undefined, className: undefined };
const PEOPLE_OVERLAY: DragOverlaySettings = { dropAnimation: null, className: PEOPLE_DRAG_OVERLAY_CLASS };
/** The open tool panel's scrolling body (src/modules/tools/PanelParts.tsx). */
const TOOLS_SCROLL_ATTRIBUTE = 'data-tools-scroll';
/** Autoscroll of the panel body during drags from a panel: a band of about 6 % (≈ 40 px), slow. */
export const PANEL_AUTOSCROLL = { threshold: { x: 0.05, y: 0.06 }, acceleration: 4 } as const;

const buildNewItem = (data: PanelDragData, t: TFunction, planFields: PlanField[]): Omit<WorkshopItem, 'id'> => {
  switch (data.type) {
    case 'blocktype':
      return createBlockOfType(data.blockType, t);
    case 'new-block':
      return createNewBlock(t);
    case 'new-group':
      return createNewGroup(t);
    case 'new-breakout':
      return createNewBreakout(t);
    default:
      return createItemFromLibrary(data.item, planFields);
  }
};

// Cards being sorted carry sortable data of their own, without one of these types.
const PANEL_DRAG_TYPES: ReadonlySet<string> = new Set<PanelDragData['type']>([
  'blocktype',
  'library',
  'new-block',
  'new-group',
  'new-breakout',
]);

const isPanelDrag = (data: ActiveData | undefined): data is PanelDragData =>
  !!data && PANEL_DRAG_TYPES.has(data.type);

interface DropTarget {
  id: string;
  data: ActiveData | undefined;
}

/** Where dropping a timeline item on `over` puts it, or null when it may not go there. */
type ItemDrop =
  | {
      kind: 'move';
      targetParentId: string | null;
      targetIndex?: number;
      updates?: Partial<WorkshopItem>;
    }
  | { kind: 'reorder'; parentId: string | null; oldIndex: number; newIndex: number };

const resolveItemDrop = (
  items: WorkshopItem[],
  itemId: string,
  over: DropTarget,
): ItemDrop | null => {
  const activeItem = findItemById(items, itemId);
  const isActiveContainer =
    activeItem && (activeItem.type === 'group' || activeItem.type === 'breakout');

  if (over.data?.type === 'breakout-lane') {
    if (isActiveContainer) return null;
    return {
      kind: 'move',
      targetParentId: over.data.parentId,
      updates: { laneIndex: over.data.laneIndex },
    };
  }

  if (over.id === DROP_ZONE_TOP) return { kind: 'move', targetParentId: null, targetIndex: 0 };
  if (over.id === DROP_ZONE_BOTTOM) {
    return { kind: 'move', targetParentId: null, targetIndex: items.length };
  }

  if (isContainerId(over.id)) {
    const containerId = getContainedItemId(over.id);
    const targetContainer = findItemById(items, containerId);
    if (activeItem?.type === 'group') return null;
    if (activeItem?.type === 'breakout' && targetContainer?.type === 'breakout') return null;
    return { kind: 'move', targetParentId: containerId };
  }

  const activeContext = findItemAndParent(items, itemId);
  const overContext = findItemAndParent(items, over.id);

  if (activeContext.parentId !== overContext.parentId) {
    if (activeItem?.type === 'group' && overContext.parentId !== null) return null;
    if (activeItem?.type === 'breakout' && overContext.parentId !== null) {
      const targetParent = findItemById(items, overContext.parentId);
      if (targetParent?.type === 'breakout') return null;
    }

    let targetIndex: number | undefined;
    if (overContext.parentId === null) {
      targetIndex = getItemIndex(items, over.id);
    } else {
      const targetParent = findItemById(items, overContext.parentId);
      if (targetParent?.children) {
        targetIndex = getItemIndex(targetParent.children, over.id);
      }
    }
    return { kind: 'move', targetParentId: overContext.parentId, targetIndex };
  }

  const siblings =
    activeContext.parentId === null
      ? items
      : findItemById(items, activeContext.parentId)?.children;
  if (!siblings) return null;
  const oldIndex = getItemIndex(siblings, itemId);
  const newIndex = getItemIndex(siblings, over.id);
  if (oldIndex === -1 || newIndex === -1) return null;
  return { kind: 'reorder', parentId: activeContext.parentId, oldIndex, newIndex };
};

const applyItemDrop = (items: WorkshopItem[], itemId: string, drop: ItemDrop): WorkshopItem[] => {
  if (drop.kind === 'move') {
    return (
      moveItemInTree(items, itemId, drop.targetParentId, drop.targetIndex, drop.updates)?.items ??
      items
    );
  }
  if (drop.parentId === null) return arrayMove(items, drop.oldIndex, drop.newIndex);
  const parent = findItemById(items, drop.parentId);
  if (!parent?.children) return items;
  return updateItemInTree(items, drop.parentId, {
    children: arrayMove(parent.children, drop.oldIndex, drop.newIndex),
  });
};

const replaceInTree = (items: WorkshopItem[], id: string, replacement: WorkshopItem): WorkshopItem[] =>
  items.map((item) => {
    if (item.id === id) return replacement;
    return item.children ? { ...item, children: replaceInTree(item.children, id, replacement) } : item;
  });

/**
 * Alt/Option-drop: puts a copy where the move would have put the item and
 * leaves the item itself where it was. A stand-in takes the item's place while
 * the drop is resolved, so that indices and allowed targets are exactly those
 * of a move.
 */
const duplicateByDrop = (
  items: WorkshopItem[],
  itemId: string,
  over: DropTarget,
  t: TFunction,
): { items: WorkshopItem[]; copy: WorkshopItem } | null => {
  const original = findItemById(items, itemId);
  if (!original) return null;
  const { parentId } = findItemAndParent(items, itemId);
  const siblings = parentId === null ? items : findItemById(items, parentId)?.children;
  if (!siblings) return null;

  const standIn: WorkshopItem = { ...createDuplicateOf(original, t), id: generateId() };
  const withStandIn = [...siblings];
  withStandIn.splice(getItemIndex(siblings, itemId), 0, standIn);
  const itemsWithStandIn =
    parentId === null ? withStandIn : updateItemInTree(items, parentId, { children: withStandIn });

  const drop = resolveItemDrop(itemsWithStandIn, itemId, over);
  if (!drop) return null;
  const placed = applyItemDrop(itemsWithStandIn, itemId, drop);
  const moved = findItemById(placed, itemId);
  if (!moved) return null;

  const copy: WorkshopItem = { ...createDuplicateOf(moved, t), id: generateId() };
  return {
    items: replaceInTree(replaceInTree(placed, itemId, copy), standIn.id, original),
    copy,
  };
};

const trackItemDuplicated = (type: WorkshopItem['type']) => {
};

/**
 * Whether Alt/Option is held during a drag: read from the pointer that started
 * it, then kept current by key and pointer events until the drag ends. Escape
 * during a drag only cancels it (marked handled, so it never closes the session).
 */
const useAltDuringDrag = (dragging: boolean) => {
  const [altHeld, setAltHeld] = useState(false);
  const altRef = useRef(false);

  const setAlt = useCallback((held: boolean) => {
    altRef.current = held;
    setAltHeld(held);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const onKey = (event: KeyboardEvent) => {
      // Escape cancels the drag (dnd-kit's sensors); it must not also reach the planner's own
      // Escape (close the session), which skips handled keys.
      if (event.key === 'Escape') {
        if (event.type === 'keydown') event.preventDefault();
        return;
      }
      if (event.key !== 'Alt') return;
      // Keeps Windows from focusing the browser menu on release.
      event.preventDefault();
      setAlt(event.type === 'keydown');
    };
    const onPointer = (event: PointerEvent) => {
      if (event.altKey !== altRef.current) setAlt(event.altKey);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('pointermove', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('pointermove', onPointer, true);
    };
  }, [dragging, setAlt]);

  return { altHeld, altRef, setAlt };
};

type Point = { x: number; y: number };

const isInside = (point: Point, rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>) =>
  point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;

/** Over the open panel's body (it scrolls itself through dnd-kit). */
const isOverPanelBody = (point: Point) => {
  const list = document.querySelector(`[${TOOLS_SCROLL_ATTRIBUTE}]`);
  return !!list && isInside(point, list.getBoundingClientRect());
};

/** The page scrolls while the pointer is this close to the top or bottom of the window (px; at most 18% of its height). */
const PAGE_SCROLL_EDGE_PX = 140;
/** Pixels per frame at the very edge (from 2 at the zone's inner end). */
const PAGE_SCROLL_MAX_STEP_PX = 20;

/** How far to scroll the page this frame for a pointer at `y` (negative: up), 0 outside the edge zones. */
export const pageScrollStep = (y: number, viewportHeight: number): number => {
  const edge = Math.min(PAGE_SCROLL_EDGE_PX, viewportHeight * 0.18);
  const depth = y > viewportHeight - edge ? y - (viewportHeight - edge) : y < edge ? -(edge - y) : 0;
  if (depth === 0) return 0;
  const ratio = Math.min(1, Math.abs(depth) / edge);
  return Math.sign(depth) * Math.round(2 + (PAGE_SCROLL_MAX_STEP_PX - 2) * ratio);
};

/**
 * While a row of a tool panel is dragged (a category, a template, a structure
 * tile, a person or a team): the last pointer position (for the autoscroll
 * check); the page scrolls near the top and bottom of the window wherever the
 * pointer is over the plan (dnd-kit would scroll the panel's body instead: it
 * checks the dragged node's scroll containers first); for touch, no page
 * scrolling by the browser once the drag has started (the row lets vertical
 * swipes scroll the panel until then).
 */
const usePanelDragPointer = (active: boolean) => {
  const pointerRef = useRef<Point | null>(null);
  useEffect(() => {
    if (!active) {
      pointerRef.current = null;
      return;
    }
    const onPointer = (event: PointerEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY };
    };
    const onTouchMove = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    let frame = 0;
    const scrollPage = () => {
      const pointer = pointerRef.current;
      if (pointer && !isOverPanelBody(pointer)) {
        const step = pageScrollStep(pointer.y, window.innerHeight);
        if (step !== 0) window.scrollBy(0, step);
      }
      frame = window.requestAnimationFrame(scrollPage);
    };
    window.addEventListener('pointermove', onPointer, true);
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    frame = window.requestAnimationFrame(scrollPage);
    return () => {
      window.removeEventListener('pointermove', onPointer, true);
      window.removeEventListener('touchmove', onTouchMove, true);
      window.cancelAnimationFrame(frame);
    };
  }, [active]);
  return pointerRef;
};

export const useDragHandlers = ({
  workshopItems,
  addItem,
  updateItem,
  moveItem,
  reorderItems,
  t,
  planFields = NO_FIELDS,
  onLibraryItemAdded,
  persons = NO_PERSONS,
  teams = NO_TEAMS,
  personTeamWarning,
  onPeopleDrop,
}: UseDragHandlersArgs): DragHandlers => {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeData, setActiveData] = useState<ActiveData | undefined>(undefined);
  const [activeParentId, setActiveParentId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);
  const [peopleDropPreview, setPeopleDropPreview] = useState<PeopleDrop | null>(null);
  // Set when a drag starts and kept after it ends (the overlay reads it while it goes away).
  const [overlay, setOverlay] = useState<DragOverlaySettings>(DEFAULT_OVERLAY);
  const { altHeld, altRef, setAlt } = useAltDuringDrag(activeId !== null);
  const panelDragActive = activeId !== null && (isPeopleDragData(activeData) || isPanelDrag(activeData));
  const pointerRef = usePanelDragPointer(panelDragActive);
  const panelDragRef = useRef(false);
  panelDragRef.current = panelDragActive;

  // dnd-kit scrolls the dragged node's scroll containers closest first and only checks the
  // distance to their top/bottom edges: dragging a block or person from a long panel towards the
  // plan's bottom would scroll the panel's body. Drags from a panel scroll it only while the
  // pointer is over it, and the page only by usePanelDragPointer (never both). Drags of cards: unchanged.
  const canScroll = useCallback((element: Element) => {
    if (!panelDragRef.current) return true;
    if (element === document.scrollingElement || element === document.documentElement || element === document.body) return false;
    if (!element.hasAttribute(TOOLS_SCROLL_ATTRIBUTE)) return true;
    const pointer = pointerRef.current;
    return !!pointer && isInside(pointer, element.getBoundingClientRect());
  }, [pointerRef]);
  // dnd-kit's default band (20 % of the body, fast) scrolled the panel under the pointer while
  // aiming at a team near its top or bottom, so the drop landed on the wrong team. Panel drags get a
  // narrow, slow band (about 40 px); card drags keep the defaults.
  const autoScroll = useMemo<AutoScrollOptions>(
    () => (panelDragActive ? { canScroll, ...PANEL_AUTOSCROLL } : { canScroll }),
    [canScroll, panelDragActive],
  );

  /** What dropping `data` on `over` does in the current plan. */
  const resolvePeople = useCallback(
    (data: PeopleDragData, over: DragOverEvent['over']): PeopleDrop | null =>
      resolvePeopleDrop(data, peopleDropTargetOf(over), {
        items: workshopItems,
        persons,
        teams,
        teamWarning: personTeamWarning,
      }),
    [workshopItems, persons, teams, personTeamWarning],
  );

  const customCollisionDetection = useMemo(
    () => createCustomCollisionDetection(workshopItems, activeParentId),
    [workshopItems, activeParentId],
  );

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      const id = event.active.id as string;
      const activator = event.activatorEvent as Partial<MouseEvent> | null;
      setAlt(!!activator?.altKey);
      setActiveId(id);
      setActiveData(event.active.data.current as ActiveData | undefined);

      const data = event.active.data.current as ActiveData | undefined;
      const peopleDrag = isPeopleDragData(data);
      setOverlay(peopleDrag ? PEOPLE_OVERLAY : DEFAULT_OVERLAY);
      setPeopleDropPreview(null);
      const parentId = peopleDrag ? null : data?.type === 'breakout-lane' ? data.parentId : findParentId(workshopItems, id);
      setActiveParentId(parentId ?? null);
    },
    [workshopItems, setAlt],
  );

  const handleDragOver = useCallback(
    (event: DragOverEvent) => {
      const { over } = event;

      // Persons and teams: no insertion line, but what the drop would do.
      const data = event.active.data.current;
      if (isPeopleDragData(data)) {
        setDropIndicator(null);
        setPeopleDropPreview(over ? resolvePeople(data, over) : null);
        return;
      }

      if (!over || !activeId) {
        setDropIndicator(null);
        return;
      }

      const overId = over.id as string;

      // Skip indicator for special drop zones (they show their own visual feedback)
      if (isLaneId(overId) || isDropZoneId(overId)) {
        setDropIndicator(null);
        return;
      }

      // Dragging a row of a tool panel (category, structure, template)
      const panelDrag = isPanelDrag(activeData);

      if (panelDrag) {
        const overParentId = findParentId(workshopItems, overId);
        if (overParentId === null) {
          setDropIndicator({ overId, position: 'before' });
        } else {
          setDropIndicator(null);
        }
        return;
      }

      const overParentId = findParentId(workshopItems, overId);

      if (activeParentId !== overParentId) {
        setDropIndicator({ overId, position: 'before' });
      } else {
        setDropIndicator(null);
      }
    },
    [activeId, activeData, activeParentId, workshopItems, resolvePeople],
  );

  /** Puts an item from a tool panel where it was dropped: the ID it got, or null when it cannot go there. */
  const insertPanelItem = useCallback(
    (newBlock: Omit<WorkshopItem, 'id'>, over: NonNullable<DragEndEvent['over']>): string | null => {
      const id = generateId();
      const overData = over.data?.current as ActiveData | undefined;
      if (overData?.type === 'breakout-lane') {
        if (newBlock.type !== 'block') return null;
        addItem(
          { ...newBlock, laneIndex: overData.laneIndex },
          overData.parentId,
          'end',
          id,
        );
        return id;
      }

      if (over.id === DROP_ZONE_TOP) {
        const newItems = [...workshopItems];
        const newItemWithId = { ...newBlock, id };
        newItems.splice(0, 0, newItemWithId);
        reorderItems(newItems);
        return id;
      }

      if (over.id === DROP_ZONE_BOTTOM) {
        addItem(newBlock, undefined, 'end', id);
        return id;
      }

      if (isContainerId(over.id)) {
        const containerId = getContainedItemId(over.id as string);
        const targetContainer = findItemById(workshopItems, containerId);
        if (newBlock.type === 'group') return null;
        if (newBlock.type === 'breakout' && targetContainer?.type === 'breakout') return null;
        addItem(newBlock, containerId, 'end', id);
        return id;
      }

      const targetIndex = getItemIndex(workshopItems, over.id as string);
      if (targetIndex !== -1) {
        const newItems = [...workshopItems];
        const newItemWithId = { ...newBlock, id };
        newItems.splice(targetIndex, 0, newItemWithId);
        reorderItems(newItems);
      } else {
        addItem(newBlock, undefined, 'end', id);
      }
      return id;
    },
    [addItem, reorderItems, workshopItems],
  );

  const handlePanelDrag = useCallback(
    (event: DragEndEvent, activeDataCurrent: PanelDragData) => {
      const { over } = event;
      if (!over) return;

      const newBlock = buildNewItem(activeDataCurrent, t, planFields);
      const id = insertPanelItem(newBlock, over);
      if (id === null) return;
      if (activeDataCurrent.type === 'library') onLibraryItemAdded?.({ ...newBlock, id }, activeDataCurrent.item);
    },
    [insertPanelItem, t, planFields, onLibraryItemAdded],
  );

  const resetDrag = useCallback(() => {
    setActiveId(null);
    setActiveData(undefined);
    setActiveParentId(null);
    setDropIndicator(null);
    setPeopleDropPreview(null);
    setAlt(false);
  }, [setAlt]);

  const handleDragCancel = useCallback(() => resetDrag(), [resetDrag]);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      const duplicate = altRef.current;

      resetDrag();

      if (!over) return;

      const activeDataCurrent = active.data.current as ActiveData | undefined;
      // A person or team never reaches the block paths below (it is no timeline item).
      if (isPeopleDragData(activeDataCurrent)) {
        const drop = resolvePeople(activeDataCurrent, over);
        if (drop) onPeopleDrop?.(drop);
        return;
      }
      if (isPanelDrag(activeDataCurrent)) {
        handlePanelDrag(event, activeDataCurrent);
        return;
      }

      if (active.id === over.id) return;
      const itemId = active.id as string;
      const overTarget = { id: over.id as string, data: over.data?.current as ActiveData | undefined };

      if (duplicate) {
        const result = duplicateByDrop(workshopItems, itemId, overTarget, t);
        if (!result) return;
        reorderItems(result.items);
        trackItemDuplicated(result.copy.type);
        return;
      }

      const drop = resolveItemDrop(workshopItems, itemId, overTarget);
      if (!drop) return;
      if (drop.kind === 'move') {
        moveItem(itemId, drop.targetParentId, drop.targetIndex, drop.updates);
      } else if (drop.parentId === null) {
        reorderItems(arrayMove(workshopItems, drop.oldIndex, drop.newIndex));
      } else {
        const parentItem = findItemById(workshopItems, drop.parentId);
        if (parentItem?.children) {
          updateItem(drop.parentId, {
            children: arrayMove(parentItem.children, drop.oldIndex, drop.newIndex),
          });
        }
      }
    },
    [altRef, resetDrag, handlePanelDrag, moveItem, reorderItems, updateItem, workshopItems, t, resolvePeople, onPeopleDrop],
  );

  return {
    activeId,
    activeData,
    activeParentId,
    dropIndicator,
    isDuplicating: altHeld && activeId !== null && !isPanelDrag(activeData) && !isPeopleDragData(activeData),
    peopleDropPreview,
    overlay,
    autoScroll,
    customCollisionDetection,
    handleDragStart,
    handleDragOver,
    handleDragEnd,
    handleDragCancel,
  };
};
