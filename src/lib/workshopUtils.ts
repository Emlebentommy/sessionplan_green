/**
 * workshopUtils — Pure tree-traversal and duration utilities for WorkshopItem[].
 *
 * Role: All recursive operations on the workshop item tree (find, update, remove,
 *       duration aggregation), clock times of items, and the items that the
 *       add actions create. No React, no side effects.
 * Used by: useWorkshop, useDragHandlers, the planner and timeline
 */
import { WorkshopData, WorkshopItem, BlockType, DEFAULT_WORKSHOP_TITLE, generateId, type ItemUpdate, type PlanField } from '@/types/workshop';
import { filterFieldValuesForPlan, hasAnyFieldValue } from '@/lib/plan-fields';
import { MATERIAL_FIELD_ID, upgradePlanData, type PlanUpgradeOptions } from '@/lib/plan-upgrade';
import { DEFAULT_BLOCK_DURATION, DEFAULT_BREAKOUT_DURATION, DEFAULT_LANES, MAX_DEFAULT_DURATION, MIN_DEFAULT_DURATION } from '@/lib/workshopDefaults';
import { minutesToTime, timeToMinutes } from '@/lib/clock-time';
import type { TFunction } from 'i18next';

// Frozen: the stored names that mark a built-in block type as not renamed in
// existing plans and share links. These are not translations (those live in
// public/locales), so changing a translation or adding a language leaves this
// list untouched. Never change or remove existing entries.
// English names are listed too, so templates and AI-generated plans in
// English count as unchanged as well.
const UNCUSTOMIZED_BLOCK_TYPE_NAMES = new Map<string, readonly string[]>([
  // Defaults until 2026 (kept for older plans).
  ['input', ['🎤 Vortrag/Input', '🎤 Lecture/Input']],
  ['activity', ['🏃 Übung/Aktivität', '🏃 Exercise/Activity']],
  ['discussion', ['💬 Diskussion', '💬 Discussion']],
  ['break', ['☕ Pause', '☕ Break', 'Pause', 'Break']],
  ['energizer', ['⚡ Energizer']],
  // Current defaults (`DEFAULT_BLOCK_TYPES`).
  ['motion', ['Antrag', 'Motion']],
  ['election', ['Wahl', 'Election']],
  ['vote', ['Abstimmung', 'Vote']],
  ['introduction', ['Einbringung', 'Introduction']],
  ['counter-speech', ['Gegenrede', 'Counter-speech']],
  ['staging', ['Inszenierung', 'Staging']],
  ['instruction', ['Anweisung', 'Instruction']],
]);

/**
 * Returns the display name for a block type.
 * For a built-in block type that was not renamed, returns the locale-translated name.
 * For renamed and user-created block types, returns the stored name.
 */
export const getBlockTypeName = (type: BlockType, t: TFunction): string => {
  return UNCUSTOMIZED_BLOCK_TYPE_NAMES.get(type.id)?.includes(type.name)
    ? t(`blockTypes.${type.id}`)
    : type.name;
};

/**
 * The category a block points to, or `null` for none. A deleted category
 * leaves its id on the blocks (undo can bring it back); such a dangling id
 * also gives `null`, so the UI treats the block as uncategorised.
 */
export const findBlockType = (blockTypes: readonly BlockType[], id: string | null | undefined): BlockType | null =>
  id ? blockTypes.find((type) => type.id === id) ?? null : null;

/**
 * Returns the display title for a workshop. The built-in default is translated,
 * while titles entered by the user are returned unchanged.
 */
export const getWorkshopTitle = (title: string, t: TFunction): string => {
  return title === DEFAULT_WORKSHOP_TITLE ? t('planner.defaultWorkshopTitle') : title;
};

/**
 * Returns a copy of the workshop with its title and block type names as they
 * are displayed, for exports that show names to people. Never persist the result.
 */
export const withDisplayNames = (data: WorkshopData, t: TFunction): WorkshopData => ({
  ...data,
  workshop: { ...data.workshop, title: getWorkshopTitle(data.workshop.title, t) },
  blockTypes: data.blockTypes.map((type) => ({ ...type, name: getBlockTypeName(type, t) })),
});

/**
 * Finds an item by ID in a nested item structure
 */
export const findItemById = (
  items: WorkshopItem[],
  id: string
): WorkshopItem | null => {
  for (const item of items) {
    if (item.id === id) return item;
    if (item.children) {
      const found = findItemById(item.children, id);
      if (found) return found;
    }
  }
  return null;
};

/**
 * Finds an item and its parent ID in a nested structure
 */
export const findItemAndParent = (
  items: WorkshopItem[],
  id: string,
  parentId: string | null = null
): { item: WorkshopItem | null; parentId: string | null } => {
  for (const item of items) {
    if (item.id === id) {
      return { item, parentId };
    }
    if (item.children) {
      const result = findItemAndParent(item.children, id, item.id);
      if (result.item) return result;
    }
  }
  return { item: null, parentId: null };
};

/**
 * Finds the parent ID of an item
 */
export const findParentId = (
  items: WorkshopItem[],
  targetId: string,
  parentId: string | null = null
): string | null | undefined => {
  for (const item of items) {
    if (item.id === targetId) return parentId;
    if (item.children) {
      const result = findParentId(item.children, targetId, item.id);
      if (result !== undefined) return result;
    }
  }
  return undefined;
};

/**
 * Updates an item deeply in the nested structure
 */
export const updateItemInTree = (
  items: WorkshopItem[],
  id: string,
  updates: ItemUpdate
): WorkshopItem[] => {
  // Only the path to the item is copied: every other item (and list) stays the same object,
  // so the cards of untouched items need not render again (memoized timeline rows).
  let changed = false;
  const next = items.map(item => {
    if (item.id === id) {
      changed = true;
      return { ...item, ...(typeof updates === 'function' ? updates(item) : updates) };
    }
    if (item.children) {
      const children = updateItemInTree(item.children, id, updates);
      if (children !== item.children) {
        changed = true;
        return { ...item, children };
      }
    }
    return item;
  });
  return changed ? next : items;
};

/**
 * Removes an item from the nested structure
 */
export const removeItemFromTree = (
  items: WorkshopItem[],
  id: string
): WorkshopItem[] => {
  return items
    .filter(item => item.id !== id)
    .map(item => {
      if (item.children) {
        return { ...item, children: removeItemFromTree(item.children, id) };
      }
      return item;
    });
};

/**
 * Moves an item to `targetIndex` among the top-level items (`targetParentId`
 * null) or the children of `targetParentId`, at the end when no index is
 * given. Returns null when the item is not in the tree. Group durations are
 * left to the caller.
 */
export const moveItemInTree = (
  items: WorkshopItem[],
  itemId: string,
  targetParentId: string | null,
  targetIndex?: number,
  additionalUpdates?: Partial<WorkshopItem>,
): { items: WorkshopItem[]; movedItem: WorkshopItem } | null => {
  let movedItem: WorkshopItem | null = null;

  const removeItem = (list: WorkshopItem[]): WorkshopItem[] => {
    const result: WorkshopItem[] = [];
    for (const item of list) {
      if (item.id === itemId) {
        movedItem = item;
        continue;
      }
      result.push(item.children ? { ...item, children: removeItem(item.children) } : item);
    }
    return result;
  };

  const itemsWithoutMoved = removeItem(items);
  if (!movedItem) return null;
  const placed: WorkshopItem = additionalUpdates ? { ...movedItem, ...additionalUpdates } : movedItem;

  if (targetParentId === null) {
    const next = [...itemsWithoutMoved];
    next.splice(targetIndex ?? next.length, 0, placed);
    return { items: next, movedItem: placed };
  }

  const addToParent = (list: WorkshopItem[]): WorkshopItem[] =>
    list.map((item) => {
      if (item.id === targetParentId && item.children) {
        const children = [...item.children];
        children.splice(targetIndex ?? children.length, 0, placed);
        return { ...item, children };
      }
      return item.children ? { ...item, children: addToParent(item.children) } : item;
    });

  return { items: addToParent(itemsWithoutMoved), movedItem: placed };
};

/**
 * Gets the index of an item in a flat list
 */
export const getItemIndex = (items: WorkshopItem[], id: string): number => {
  return items.findIndex(item => item.id === id);
};

/**
 * Calculates the total duration of children in a group.
 * For breakouts, uses their duration directly (parallel time).
 * For blocks, sums their durations (sequential time).
 */
export const calculateChildrenDuration = (children?: WorkshopItem[]): number => {
  if (!children || children.length === 0) return 0;
  return children.reduce((sum, child) => {
    // For breakouts, use their duration directly (parallel time, not sum of children)
    // For blocks and groups, add their duration (sequential time)
    return sum + child.duration;
  }, 0);
};

/**
 * Calculates the maximum duration across all lanes in a breakout
 */
export const calculateBreakoutDuration = (item: WorkshopItem): number => {
  if (!item.children || item.children.length === 0) return 0;
  
  const lanes = item.lanes || 2;
  const laneDurations: number[] = [];
  
  // Calculate duration for each lane
  for (let laneIndex = 0; laneIndex < lanes; laneIndex++) {
    const laneChildren = item.children.filter(child => (child.laneIndex ?? 0) === laneIndex);
    const laneDuration = laneChildren.reduce((sum, child) => sum + child.duration, 0);
    laneDurations.push(laneDuration);
  }
  
  // Return the maximum duration across all lanes
  return Math.max(...laneDurations, 0);
};

/** Nothing would be lost without it: no title, notes, field values, people or content. */
export const isBlankItem = (item: WorkshopItem): boolean =>
  !item.title.trim() &&
  !item.notes?.trim() &&
  !hasAnyFieldValue(item) &&
  !item.personIds?.length &&
  !item.children?.length;

/** Whether a breakout room has blocks or assigned people. */
export const isBreakoutLaneFilled = (item: WorkshopItem, laneIndex: number): boolean =>
  !!item.children?.some((child) => (child.laneIndex ?? 0) === laneIndex) ||
  !!item.lanePersons?.[laneIndex]?.length;

/** The custom name of a breakout room, or undefined when it shows its default "Room N". */
export const getRoomName = (item: WorkshopItem, laneIndex: number): string | undefined =>
  item.laneNames?.[laneIndex]?.trim() || undefined;

/**
 * The update that renames a breakout room; an empty name returns it to its default.
 * Undefined when nothing changes.
 */
export const renameBreakoutLane = (
  item: WorkshopItem,
  laneIndex: number,
  name: string,
): Pick<WorkshopItem, 'laneNames'> | undefined => {
  const trimmed = name.trim();
  if (trimmed === (getRoomName(item, laneIndex) ?? '')) return undefined;
  const { [laneIndex]: _previous, ...others } = item.laneNames ?? {};
  return { laneNames: trimmed ? { ...others, [laneIndex]: trimmed } : others };
};

/**
 * The updates that remove one room of a breakout: its blocks go with it, and the
 * rooms after it (their blocks, assigned people and names) move up by one.
 */
export const removeBreakoutLane = (
  item: WorkshopItem,
  laneIndex: number,
): Pick<WorkshopItem, 'lanes' | 'children' | 'lanePersons' | 'laneNames'> => {
  const lanes = item.lanes || DEFAULT_LANES;
  const shift = (index: number) => (index > laneIndex ? index - 1 : index);

  const children = item.children
    ?.filter((child) => (child.laneIndex ?? 0) !== laneIndex)
    .map((child) => {
      const index = child.laneIndex ?? 0;
      return index > laneIndex ? { ...child, laneIndex: shift(index) } : child;
    });

  const shiftLaneMap = <T>(map: Record<number, T> | undefined) =>
    map
      ? Object.fromEntries(
          Object.entries(map)
            .filter(([index]) => Number(index) !== laneIndex)
            .map(([index, value]) => [shift(Number(index)), value]),
        )
      : undefined;

  return {
    lanes: lanes - 1,
    children,
    lanePersons: shiftLaneMap(item.lanePersons),
    laneNames: shiftLaneMap(item.laneNames),
  };
};

/**
 * Updates group and breakout duration based on children, if not locked
 */
export const updateGroupDurations = (items: WorkshopItem[]): WorkshopItem[] => {
  // Items whose duration and children stay as they are keep their identity (see updateItemInTree).
  let changed = false;
  const next = items.map(item => {
    // Update children first (recursive)
    let updatedItem = item;
    if (item.children) {
      const children = updateGroupDurations(item.children);
      if (children !== item.children) updatedItem = { ...item, children };
    }

    // Update duration if it's a group and not locked
    if (updatedItem.type === 'group' && !updatedItem.durationLocked && updatedItem.children) {
      const childrenDuration = calculateChildrenDuration(updatedItem.children);
      if (childrenDuration !== updatedItem.duration) updatedItem = { ...updatedItem, duration: childrenDuration };
    }

    // Update duration if it's a breakout and not locked
    if (updatedItem.type === 'breakout' && !updatedItem.durationLocked && updatedItem.children) {
      const maxLaneDuration = calculateBreakoutDuration(updatedItem);
      if (maxLaneDuration !== updatedItem.duration) updatedItem = { ...updatedItem, duration: maxLaneDuration };
    }

    if (updatedItem !== item) changed = true;
    return updatedItem;
  });
  return changed ? next : items;
};

/** A valid default duration of a category: a whole number of minutes from 1 to 1440. */
export const isValidDefaultDuration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= MIN_DEFAULT_DURATION && value <= MAX_DEFAULT_DURATION;

/** Minutes a new block of this category (or an untyped block) starts with; invalid values count as none. */
export const getDefaultDuration = (type: BlockType | null | undefined): number =>
  type && isValidDefaultDuration(type.defaultDuration) ? type.defaultDuration : DEFAULT_BLOCK_DURATION;

/**
 * The update that gives a block another category (`null` = none). While the
 * block still has the default duration of its current category (nobody
 * changed it), the duration follows to the new category's default; a
 * duration set by hand stays. One update, so one undo step restores both.
 */
export const changeBlockTypeUpdate = (
  item: Pick<WorkshopItem, 'blockTypeId' | 'duration'>,
  nextTypeId: string | null,
  blockTypes: readonly BlockType[],
): Pick<WorkshopItem, 'blockTypeId'> & Partial<Pick<WorkshopItem, 'duration'>> => {
  const before = getDefaultDuration(findBlockType(blockTypes, item.blockTypeId));
  const after = getDefaultDuration(findBlockType(blockTypes, nextTypeId));
  return item.duration === before && after !== before
    ? { blockTypeId: nextTypeId, duration: after }
    : { blockTypeId: nextTypeId };
};

/**
 * The block a sidebar block type creates, whether it is clicked, dragged or
 * added by shortcut: titled after the category, with its default duration.
 */
export const createBlockOfType = (blockType: BlockType, t: TFunction): Omit<WorkshopItem, 'id'> => ({
  type: 'block',
  blockTypeId: blockType.id,
  title: getBlockTypeName(blockType, t),
  duration: getDefaultDuration(blockType),
  notes: '',
});

/** A new untyped block with its default title and duration. */
export const createNewBlock = (t: TFunction): Omit<WorkshopItem, 'id'> => ({
  type: 'block',
  blockTypeId: null,
  title: t('block.newBlock'),
  duration: DEFAULT_BLOCK_DURATION,
  notes: '',
});

/** A new empty group, its duration following its children. */
export const createNewGroup = (t: TFunction): Omit<WorkshopItem, 'id'> => ({
  type: 'group',
  blockTypeId: null,
  title: t('block.newGroup'),
  duration: 0,
  notes: '',
  children: [],
  durationLocked: false,
});

/** A new empty breakout with the default number of rooms. */
export const createNewBreakout = (t: TFunction): Omit<WorkshopItem, 'id'> => ({
  type: 'breakout',
  blockTypeId: null,
  title: t('block.newBreakout'),
  duration: DEFAULT_BREAKOUT_DURATION,
  notes: '',
  children: [],
  parallel: true,
  lanes: DEFAULT_LANES,
  sameInAllBreakouts: false,
});

const copyWithNewIds = (item: WorkshopItem): WorkshopItem => ({
  ...item,
  id: generateId(),
  ...(item.children ? { children: item.children.map(copyWithNewIds) } : {}),
});

const withoutPersons = ({ personIds: _personIds, lanePersons: _lanePersons, ...item }: WorkshopItem): WorkshopItem => ({
  ...item,
  ...(item.children ? { children: item.children.map(withoutPersons) } : {}),
});

/**
 * The item a library entry creates, whether it is clicked or dragged. Keeps all
 * of its settings, gives every nested item its own ID so that an entry can be
 * added repeatedly, and leaves the room to the place it is dropped in. Persons
 * belong to the plan the entry was saved from, so their assignments are dropped
 * at every depth. Field values are kept only for fields of the target plan
 * (`planFields`, same ID and a fitting type), files never.
 */
export const createItemFromLibrary = (libraryItem: WorkshopItem, planFields: PlanField[] = []): Omit<WorkshopItem, 'id'> => {
  const { id: _id, laneIndex: _laneIndex, ...item } = copyWithNewIds(
    filterFieldValuesForPlan(withoutPersons(libraryItem), planFields),
  );
  return item;
};

/**
 * The material of a library entry that the item it created (`created`, with
 * the IDs it got in the plan) lost because the plan has no text field
 * `material-field` (the former built-in „Material“, see plan-upgrade.ts):
 * value per created item ID, for the toast action „Feld „Material“ anlegen“.
 * Empty when the plan keeps it or the entry has none.
 */
export const droppedLibraryMaterial = (
  libraryItem: WorkshopItem,
  created: WorkshopItem,
  planFields: PlanField[] = [],
): Record<string, string> => {
  const out: Record<string, string> = {};
  if (planFields.some((field) => field.id === MATERIAL_FIELD_ID && field.type === 'longtext')) return out;
  // createItemFromLibrary keeps the shape: children correspond one to one, in order.
  const walk = (source: WorkshopItem, target: WorkshopItem) => {
    const value = source.fieldValues?.[MATERIAL_FIELD_ID];
    if (typeof value === 'string' && value.trim() !== '' && target.id) out[target.id] = value;
    const children = source.children ?? [];
    const targets = target.children ?? [];
    children.forEach((child, index) => targets[index] && walk(child, targets[index]));
  };
  walk(libraryItem, created);
  return out;
};

/**
 * Every inbound plan (server, links, previews): brought into today's format
 * (`upgradePlanData`, src/lib/plan-upgrade.ts), negative durations repaired.
 * `maxFields` = 20 minus the fields hidden from the reader.
 */
export const normalizeInboundPlan = (data: WorkshopData, options: PlanUpgradeOptions = {}): WorkshopData =>
  withoutNegativeDurations(upgradePlanData(data, options));

const withoutFixedStartTimes = ({ fixedStartTime: _fixedStartTime, ...item }: WorkshopItem): WorkshopItem => ({
  ...item,
  ...(item.children ? { children: item.children.map(withoutFixedStartTimes) } : {}),
});

/**
 * The copy "Duplicate" inserts directly after `item`. Keeps all of its settings
 * and its room, and gives every nested item its own ID. Fixed start times stay
 * with the original at every depth: the copy comes after the original, so the
 * same clock time would snap it back on top of it and hide the time it takes.
 */
export const createDuplicateOf = (item: WorkshopItem, t: TFunction): Omit<WorkshopItem, 'id'> => {
  const { id: _id, ...copy } = copyWithNewIds(withoutFixedStartTimes(item));
  return { ...copy, title: `${item.title} ${t('block.copy')}` };
};

const hasNegativeDuration = (items: WorkshopItem[] | null | undefined): boolean =>
  !!items?.some((item) => item.duration < 0 || hasNegativeDuration(item.children));

const clampItemDurations = (items: WorkshopItem[]): WorkshopItem[] =>
  items.map((item) => {
    const clamped = item.duration < 0 ? { ...item, duration: 0 } : item;
    return clamped.children ? { ...clamped, children: clampItemDurations(clamped.children) } : clamped;
  });

type WithTargetDuration = { targetDuration?: number | null };

const hasNegativeTarget = (meta: WithTargetDuration | null | undefined): boolean =>
  (meta?.targetDuration ?? 0) < 0;

const clampTargetDuration = <T extends WithTargetDuration>(meta: T): T =>
  hasNegativeTarget(meta) ? { ...meta, targetDuration: 0 } : meta;

/**
 * Repairs plans from links, files and Dynamic Links that were saved with a
 * negative item or target duration. Plans without one are returned unchanged,
 * so that their links stay byte-identical.
 */
export const withoutNegativeDurations = (data: WorkshopData): WorkshopData => {
  const repair = <T extends WorkshopItem[] | null | undefined>(items: T): T =>
    (hasNegativeDuration(items) ? updateGroupDurations(clampItemDurations(items!)) : items) as T;

  const isClean =
    !hasNegativeDuration(data.items) &&
    !hasNegativeTarget(data.workshop) &&
    !data.days?.some((day) => hasNegativeDuration(day.items) || hasNegativeTarget(day));
  if (isClean) return data;

  return {
    ...data,
    workshop: clampTargetDuration(data.workshop),
    items: repair(data.items),
    ...(data.days ? { days: data.days.map((day) => clampTargetDuration({ ...day, items: repair(day.items) })) } : {}),
  };
};

/**
 * Recursively calculates the total duration of a workshop item tree.
 * Groups recurse into children; blocks/breakouts use their stored duration.
 */
export const calculateTotalDuration = (items: WorkshopItem[]): number => {
  return items.reduce((total, item) => total + item.duration, 0);
};

/** Calculates the absolute clock time for a block at a given index. */
export const calculateBlockTime = (
  startTime: string | null,
  items: WorkshopItem[],
  targetIndex: number
): string | null => {
  // If this item itself has a fixed start time, return it directly
  if (items[targetIndex]?.fixedStartTime) {
    return items[targetIndex].fixedStartTime!;
  }

  // Find the last fixed-time anchor before targetIndex
  let anchorIndex = -1;
  for (let i = targetIndex - 1; i >= 0; i--) {
    if (items[i]?.fixedStartTime) {
      anchorIndex = i;
      break;
    }
  }

  // Base time: last fixed anchor, or workshop start time
  const baseTime = anchorIndex >= 0 ? items[anchorIndex].fixedStartTime! : startTime;
  if (!baseTime) return null;

  let totalMinutes = timeToMinutes(baseTime);

  // Accumulate durations from anchor (or index 0) up to targetIndex - 1
  const startFrom = anchorIndex >= 0 ? anchorIndex : 0;
  for (let i = startFrom; i < targetIndex; i++) {
    totalMinutes += items[i].duration;
  }

  return minutesToTime(totalMinutes);
};

/**
 * Clock time of a child within its group or breakout. Starts at the parent's
 * time or the child's last fixed anchor; in a breakout only its own lane counts.
 */
export const calculateNestedBlockTime = (
  parentTime: string | null,
  parentItem: WorkshopItem,
  childIndex: number,
): string | null => {
  if (!parentItem.children) return null;
  const child = parentItem.children[childIndex];
  if (child?.fixedStartTime) return child.fixedStartTime;
  if (!parentTime) return null;

  const laneIndex = child?.laneIndex ?? 0;
  const isSameTrack = (other: WorkshopItem) =>
    parentItem.type !== 'breakout' || (other.laneIndex ?? 0) === laneIndex;

  let anchorIndex = -1;
  for (let i = childIndex - 1; i >= 0; i--) {
    const previous = parentItem.children[i];
    if (previous?.fixedStartTime && isSameTrack(previous)) {
      anchorIndex = i;
      break;
    }
  }

  const baseTime = anchorIndex >= 0 ? parentItem.children[anchorIndex].fixedStartTime! : parentTime;
  let totalMinutes = timeToMinutes(baseTime);
  for (let i = Math.max(anchorIndex, 0); i < childIndex; i++) {
    const previous = parentItem.children[i];
    if (isSameTrack(previous)) totalMinutes += previous.duration;
  }
  return minutesToTime(totalMinutes);
};

/** Clock time at which the last item ends; null without a start time or items. */
export const calculateEndTime = (startTime: string | null, items: WorkshopItem[]): string | null => {
  if (!startTime || items.length === 0) return null;
  const lastIndex = items.length - 1;
  const lastStart = calculateBlockTime(startTime, items, lastIndex);
  if (!lastStart) return null;
  return minutesToTime(timeToMinutes(lastStart) + items[lastIndex].duration);
};

/**
 * Minutes between a fixed start time and the end of what precedes it: the
 * reference time plus its duration. Null if the item has no fixed start time
 * or the reference time is unknown.
 */
export const calculateFixedStartGap = (
  fixedStartTime: string | undefined,
  referenceTime: string | null | undefined,
  referenceDuration = 0,
): number | null => {
  if (!fixedStartTime || !referenceTime) return null;
  return timeToMinutes(fixedStartTime) - (timeToMinutes(referenceTime) + referenceDuration);
};

/**
 * Effective total duration, including any buffers/gaps created by fixedStartTime anchors.
 * Computes the wall-clock span from startTime to the end of the last item.
 * Falls back to a simple sum when startTime is not set.
 */
export const calculateEffectiveDuration = (
  items: WorkshopItem[],
  startTime: string | null
): number => {
  if (items.length === 0) return 0;
  if (!startTime) return items.reduce((total, item) => total + item.duration, 0);

  const lastIndex = items.length - 1;
  const lastStartStr = calculateBlockTime(startTime, items, lastIndex);
  if (!lastStartStr) return items.reduce((total, item) => total + item.duration, 0);

  return timeToMinutes(lastStartStr) - timeToMinutes(startTime) + items[lastIndex].duration;
};
