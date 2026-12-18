/**
 * useWorkshop — Master state hook for the workshop planner.
 *
 * Role: Single source of truth for the plan shown by the planner. Opens its
 *       source (a stored session, the public read link or a snapshot), owns
 *       every mutation plus undo/redo, and composes useWorkshopServerSync for
 *       loading, saving and following changes made elsewhere.
 *
 * Read-only: without edit permission (a `view` share, a withdrawn write
 *       permission, the public link, a snapshot, a version preview) every
 *       mutation is a no-op; the planner additionally renders its read-only UI.
 * Versions: restoring a saved version replaces the plan on the server (the
 *       sync's replacePlanOnServer). Undo and redo never reach across a
 *       restore: the stacks are cleared here, and on other planners when a
 *       poll brings a state that a restore produced (`lastRestore`).
 * Undo steps: changes of the same kind within 500 ms are one step; typing
 *       into a text field (card fields, titles: beginTextBurst/endTextBurst)
 *       is one step per burst (1.5 s pause, 15 s at most, until it loses the
 *       focus). Persons the server adds or removes for accounts (see
 *       useWorkshopServerSync) are no step: the undo/redo states take them over.
 * Used by: WorkshopPlanner
 */
import { useState, useCallback, useRef, useMemo } from 'react';
import { restoreSessionVersion } from '@/lib/api/history';
import { linkSessionPerson, type LinkSessionPersonInput, type LinkSessionPersonResult } from '@/lib/api/sessions';
import type { LastRestore, RestoreResult } from '@/lib/api/types';
import i18next from 'i18next';
import { toast } from 'sonner';
import {
  WorkshopData,
  WorkshopItem,
  BlockType,
  Person,
  Team,
  PlanField,
  MAX_FIELDS,
  type BlockTypeUpdates,
  type FieldVisibility,
  type ItemUpdate,
  createEmptyWorkshop,
  generateId,
} from '@/types/workshop';
import { applyItemConversion, type ItemConversionKind } from '@/lib/item-conversions';
import { withWideView } from '@/lib/plan-layout';
import {
  addDay as addDayToPlan,
  duplicateDay as duplicateDayInPlan,
  removeDay as removeDayFromPlan,
  moveDay as moveDayInPlan,
  updateDayItems,
  updateDayMeta,
  updatePlanMetadata,
  getDay,
  getDays,
  getAllItems,
  projectDay,
  findDayIdOfItem,
  type DayMetaUpdates,
} from '@/lib/workshop-days';
import {
  updateItemInTree,
  removeItemFromTree,
  updateGroupDurations,
  findItemById,
  findItemAndParent,
  moveItemInTree,
  removeBreakoutLane,
  isValidDefaultDuration,
} from '@/lib/workshopUtils';
import {
  assignPersonsUpdate,
  findPersonByUserId,
  findTeam,
  getTeamMemberIds,
  getTeams,
  isAccountId,
  normalizePersonName,
  unassignPersonsUpdate,
  type AssignmentUpdate,
} from '@/lib/people';
import { withPersonTeam } from '@/lib/peopleDrop';
import { DEFAULT_LANES } from '@/lib/workshopDefaults';
import {
  addField as addFieldToPlan,
  canAddField,
  createPlanField,
  moveField as moveFieldInPlan,
  removeField as removeFieldFromPlan,
  setBuiltinFieldSettings,
  updateField as updateFieldInPlan,
  type BuiltinFieldKey,
  type BuiltinFieldUpdates,
  type NewPlanField,
  type PlanFieldUpdates,
  visibilityViolation,
} from '@/lib/plan-fields';
import { addMaterialToItems, type PlanUpgradeReport } from '@/lib/plan-upgrade';
import { applyPersonsDelta, type PersonsDelta } from '@/lib/planRebase';
import type { WorkshopSource } from '@/lib/workshopServer';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { useWorkshopServerSync, type ExternalUpdate, type ReplaceOutcome } from './useWorkshopServerSync';
import { useActiveDay } from './useActiveDay';

const UNDO_LIMIT = 20;
const UNDO_COALESCE_MS = 500;
/** Typing into a text field (a burst, see beginTextBurst): a pause this long starts a new undo step … */
export const UNDO_TEXT_IDLE_MS = 1_500;
/** … and one step never spans more typing than this. */
export const UNDO_TEXT_MAX_MS = 15_000;

/** A state before a change, and the history key of the change that left it. */
interface UndoEntry {
  data: WorkshopData;
  key: string;
}

/**
 * The item (any day, nested ones included) whose persons may be changed, with
 * its day. With `laneIndex` the item must be a breakout with separate rooms
 * that has this room. Null otherwise.
 */
const findAssignableItem = (
  data: WorkshopData,
  itemId: string,
  laneIndex: number | undefined,
): { dayId: string; item: WorkshopItem } | null => {
  const dayId = findDayIdOfItem(data, itemId);
  const item = dayId ? findItemById(getDay(data, dayId).items, itemId) : null;
  if (!dayId || !item) return null;
  if (laneIndex === undefined) return { dayId, item };
  const isRoom = item.type === 'breakout'
    && !item.sameInAllBreakouts
    && Number.isInteger(laneIndex)
    && laneIndex >= 0
    && laneIndex < (item.lanes || DEFAULT_LANES);
  return isRoom ? { dayId, item } : null;
};

/** Outcome of {@link useWorkshop}'s `restoreVersion`. */
export type RestoreOutcome =
  /** Restored (`result` null when the answer got lost but the reloaded state shows it). */
  | { status: 'restored'; result: RestoreResult | null }
  /** Nothing was sent (pending edits could not be saved first, read-only, offline, busy). */
  | { status: 'blocked'; reason: Extract<ReplaceOutcome, { status: 'blocked' }>['reason'] }
  /** The server refused it; nothing changed. */
  | { status: 'failed'; error: unknown }
  /** The connection broke and the reloaded state shows no restore: nothing was restored. */
  | { status: 'notRestored' };

/** Outcome of {@link useWorkshop}'s `linkPersonToAccount`. */
export type LinkPersonOutcome =
  /**
   * Done. `stepKey`: the undo step that takes it back (null when nothing
   * changed, or when the answer got lost and the reloaded state shows it).
   */
  | { status: 'linked'; stepKey: string | null; result: LinkSessionPersonResult | null }
  /** Nothing was sent (pending edits could not be saved first, read-only, offline, busy). */
  | { status: 'blocked'; reason: Extract<ReplaceOutcome, { status: 'blocked' }>['reason'] }
  /** The server refused it (e.g. 403 visibility_owner_only, 422); nothing changed. */
  | { status: 'failed'; error: unknown }
  /** The connection broke and the reloaded state shows nothing linked. */
  | { status: 'notLinked' };

/**
 * Opens `source` in the planner. The source is read on mount: render the
 * planner with a `key` per source to switch to another one.
 */
export const useWorkshop = (source: WorkshopSource) => {
  const [workshop, setWorkshopState] = useState<WorkshopData>(() =>
    source.kind === 'snapshot' || source.kind === 'version' ? source.data : createEmptyWorkshop(),
  );

  // Lets the server sync replace the plan (load, accepted or applied updates).
  const setWorkshop = useCallback((updater: (prev: WorkshopData) => WorkshopData) => {
    setWorkshopState(updater);
  }, []);

  const workshopRef = useRef(workshop);
  workshopRef.current = workshop;

  const undoStackRef = useRef<UndoEntry[]>([]);
  // Makes the history key of a change that offers its own Undo unique.
  const undoStepSeqRef = useRef(0);
  const redoStackRef = useRef<WorkshopData[]>([]);
  const lastUndoRecordRef = useRef<{ key: string; at: number; startedAt: number } | null>(null);
  // The text field being typed into (card fields, titles): its edits share one undo step per burst.
  const textBurstRef = useRef<{ itemId: string; key: string } | null>(null);
  const textBurstSeqRef = useRef(0);
  const recordExternalUpdateRef = useRef<(update: ExternalUpdate) => void>(() => {});
  const onExternalUpdate = useCallback((update: ExternalUpdate) => {
    recordExternalUpdateRef.current(update);
  }, []);
  // The server added or removed persons linked to accounts (no undo step): the history takes it over too.
  const onPersonsRebase = useCallback((delta: PersonsDelta) => {
    const map = (data: WorkshopData) => applyPersonsDelta(data, delta);
    undoStackRef.current = undoStackRef.current.map((entry) => {
      const data = map(entry.data);
      return data === entry.data ? entry : { ...entry, data };
    });
    redoStackRef.current = redoStackRef.current.map(map);
  }, []);
  // Someone else restored a version (shown once as a notice by the planner).
  const [restoreNotice, setRestoreNotice] = useState<LastRestore | null>(null);
  // Renders after an undo step recorded outside a state change (canUndo, latestUndoKey).
  const [, setHistoryRevision] = useState(0);

  const userId = useOptionalAuth()?.user?.id ?? null;
  const sync = useWorkshopServerSync({ source, workshop, setWorkshop, onExternalUpdate, onPersonsRebase, userId });

  // Read inside mutations, which may run from callbacks created before the
  // permission was known or changed.
  // While a restore replaces the plan on the server, nothing may be edited.
  const canEditRef = useRef(sync.canEdit);
  canEditRef.current = sync.canEdit && !sync.isReplacing;
  const isReplacingNow = sync.isReplacingNow;
  // Own fields this person may add: fields hidden from them (visibleTo) count towards the limit.
  const fieldLimit = MAX_FIELDS - Math.min(MAX_FIELDS, sync.sessionInfo?.hiddenFieldCount ?? 0);
  const fieldLimitRef = useRef(fieldLimit);
  fieldLimitRef.current = fieldLimit;

  const { activeDayId, activeDayRef, setActiveDay, selectDay, showChangedDay } = useActiveDay(
    workshop,
    sync.isLoading,
  );

  const markDirty = sync.markDirty;

  /** Applies a change of the plan; does nothing without edit permission or while a restore runs. */
  const mutate = useCallback((updater: (prev: WorkshopData) => WorkshopData) => {
    if (!canEditRef.current || isReplacingNow()) return;
    setWorkshopState(updater);
  }, [isReplacingNow]);

  const recordUndoState = useCallback((previous: WorkshopData, key = 'mutation') => {
    const now = Date.now();
    const last = lastUndoRecordRef.current;
    redoStackRef.current = [];
    if (last?.key === key) {
      // Typing (a text burst): one step while the pauses stay short, at most 15 s long.
      if (key.startsWith('text:')) {
        if (now - last.at < UNDO_TEXT_IDLE_MS && now - last.startedAt < UNDO_TEXT_MAX_MS) {
          last.at = now;
          return;
        }
      } else if (now - last.at < UNDO_COALESCE_MS) {
        return;
      }
    }

    // React may invoke state updaters more than once in development. Avoid
    // recording the same immutable state twice in that case.
    if (undoStackRef.current.at(-1)?.data === previous) return;

    undoStackRef.current = [...undoStackRef.current.slice(-(UNDO_LIMIT - 1)), { data: previous, key }];
    lastUndoRecordRef.current = { key, at: now, startedAt: now };
  }, []);

  /**
   * Typing into a text field of an item starts (focus): its edits share one
   * undo step until a pause of 1.5 s, 15 s of typing or {@link endTextBurst}.
   * `fieldKey`: `title`, `notes` or the own field's ID.
   */
  const beginTextBurst = useCallback((itemId: string, fieldKey: string) => {
    textBurstRef.current = { itemId, key: `text:${itemId}:${fieldKey}:${++textBurstSeqRef.current}` };
  }, []);

  /** The text field lost the focus: the next edit is a new undo step. */
  const endTextBurst = useCallback(() => {
    const burst = textBurstRef.current;
    textBurstRef.current = null;
    if (burst && lastUndoRecordRef.current?.key === burst.key) lastUndoRecordRef.current = null;
  }, []);

  /** A history key no other change shares: the change stays its own undo step, and Undo can address it. */
  const nextUndoStepKey = useCallback((action: string) => `${action}:${++undoStepSeqRef.current}`, []);

  /** Forgets undo and redo (after a restore: undo never reaches across it). */
  const clearHistory = useCallback(() => {
    undoStackRef.current = [];
    redoStackRef.current = [];
    lastUndoRecordRef.current = null;
  }, []);

  // A change from elsewhere becomes an undo step for those who can edit:
  // undoing it is a regular edit, saved on top of that version. A restore of
  // a version is not undone this way: it clears the history (the way back is
  // the „Vor Wiederherstellung“ version), and someone else's restore is told.
  recordExternalUpdateRef.current = ({ toVersion, restore, ownRestore }: ExternalUpdate) => {
    if (restore) {
      clearHistory();
      if (!ownRestore) setRestoreNotice(restore);
      return;
    }
    if (canEditRef.current) recordUndoState(workshopRef.current, `external:${toVersion}`);
  };

  const withLastModified = useCallback(
    (data: WorkshopData, historyKey = 'mutation'): WorkshopData => {
      recordUndoState(workshopRef.current, historyKey);
      markDirty();
      return {
        ...data,
        workshop: {
          ...data.workshop,
          lastModified: new Date().toISOString(),
        },
      };
    },
    [markDirty, recordUndoState],
  );

  const updateMetadata = useCallback(
    (updates: Partial<WorkshopData['workshop']>) => {
      // Description, date, start time and target belong to the active day;
      // the title stays plan-wide.
      mutate((prev) =>
        withLastModified(updatePlanMetadata(prev, activeDayRef.current, updates), 'metadata'),
      );
    },
    [mutate, withLastModified, activeDayRef],
  );

  /** Adds an item (at the end of the active day, or into `parentId`); `id` = the ID it gets (else a new one). */
  const addItem = useCallback(
    (item: Omit<WorkshopItem, 'id'>, parentId?: string, position: 'start' | 'end' = 'end', id?: string) => {
      const newItem: WorkshopItem = { ...item, id: id ?? generateId() };
      const withNewItem = (items: WorkshopItem[]) =>
        position === 'start' ? [newItem, ...items] : [...items, newItem];

      mutate((prev) => {
        const dayId = (parentId && findDayIdOfItem(prev, parentId)) || activeDayRef.current;
        const next = updateDayItems(prev, dayId, (dayItems) => {
          let updatedItems = dayItems;

          if (parentId) {
            const addToParent = (items: WorkshopItem[]): WorkshopItem[] => {
              return items.map((i) => {
                if (i.id === parentId) {
                  return { ...i, children: withNewItem(i.children || []) };
                }
                if (i.children) {
                  return { ...i, children: addToParent(i.children) };
                }
                return i;
              });
            };
            updatedItems = addToParent(dayItems);
          } else {
            updatedItems = withNewItem(dayItems);
          }

          return updateGroupDurations(updatedItems);
        });
        return withLastModified(next);
      });

      return newItem.id;
    },
    [mutate, withLastModified, activeDayRef],
  );

  const insertItemAfter = useCallback(
    (afterId: string, newItem: Omit<WorkshopItem, 'id'>): string | null => {
      // The state updater may run asynchronously. Validate the reference before
      // scheduling the update so the generated ID can be returned synchronously.
      if (!canEditRef.current || !findItemById(getAllItems(workshopRef.current), afterId)) return null;

      const generated: WorkshopItem = { ...newItem, id: generateId() };

      mutate((prev) => {
        const dayId = findDayIdOfItem(prev, afterId);
        if (!dayId) return prev;
        const dayItems = getDay(prev, dayId).items;
        const { parentId } = findItemAndParent(dayItems, afterId);
        const reference = findItemById(dayItems, afterId);
        if (!reference) return prev;

        let finalItem: WorkshopItem = generated;
        if (parentId) {
          const parent = findItemById(dayItems, parentId);
          if (parent?.type === 'breakout' && generated.laneIndex === undefined) {
            finalItem = { ...generated, laneIndex: reference.laneIndex ?? 0 };
          }
        }

        const insertInto = (items: WorkshopItem[]): WorkshopItem[] => {
          const idx = items.findIndex((i) => i.id === afterId);
          if (idx !== -1) {
            const next = [...items];
            next.splice(idx + 1, 0, finalItem);
            return next;
          }
          return items.map((i) => {
            if (!i.children) return i;
            const updatedChildren = insertInto(i.children);
            if (updatedChildren !== i.children) {
              return { ...i, children: updatedChildren };
            }
            return i;
          });
        };

        const updatedItems = updateGroupDurations(insertInto(dayItems));
        return withLastModified(updateDayItems(prev, dayId, () => updatedItems));
      });

      return generated.id;
    },
    [mutate, withLastModified],
  );

  const updateItem = useCallback(
    (id: string, updates: ItemUpdate) => {
      // While a text field of this item is typed into, its edits form one undo step per burst.
      const burst = textBurstRef.current;
      const historyKey = burst?.itemId === id ? burst.key : `item:${id}`;
      mutate((prev) => {
        // Live Mode may extend a block of a day other than the visible one.
        const dayId = findDayIdOfItem(prev, id) ?? activeDayRef.current;
        const next = updateDayItems(prev, dayId, (items) =>
          updateGroupDurations(updateItemInTree(items, id, updates)),
        );
        return withLastModified(next, historyKey);
      });
    },
    [mutate, withLastModified, activeDayRef],
  );

  /** Returns the history key of the deletion, for an Undo of exactly this step. */
  const deleteItem = useCallback(
    (id: string): string => {
      const stepKey = nextUndoStepKey(`delete:${id}`);
      mutate((prev) => {
        const dayId = findDayIdOfItem(prev, id) ?? activeDayRef.current;
        const next = updateDayItems(prev, dayId, (items) =>
          updateGroupDurations(removeItemFromTree(items, id)),
        );
        return withLastModified(next, stepKey);
      });
      return stepKey;
    },
    [mutate, withLastModified, activeDayRef, nextUndoStepKey],
  );

  /** Removes one room of a breakout with its blocks; returns the history key, or null without such a room. */
  const removeBreakoutRoom = useCallback(
    (id: string, laneIndex: number): string | null => {
      const current = workshopRef.current;
      const dayId = findDayIdOfItem(current, id);
      const breakout = dayId ? findItemById(getDay(current, dayId).items, id) : null;
      if (!canEditRef.current || !breakout || breakout.type !== 'breakout') return null;

      const stepKey = nextUndoStepKey(`room-remove:${id}`);
      mutate((prev) => {
        const prevDayId = findDayIdOfItem(prev, id);
        const item = prevDayId ? findItemById(getDay(prev, prevDayId).items, id) : null;
        if (!prevDayId || !item) return prev;
        const next = updateDayItems(prev, prevDayId, (items) =>
          updateGroupDurations(updateItemInTree(items, id, removeBreakoutLane(item, laneIndex))),
        );
        return withLastModified(next, stepKey);
      });
      return stepKey;
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  const reorderItems = useCallback(
    (newItems: WorkshopItem[]) => {
      mutate((prev) => {
        const updatedItems = updateGroupDurations(newItems);
        return withLastModified(updateDayItems(prev, activeDayRef.current, () => updatedItems));
      });
    },
    [mutate, withLastModified, activeDayRef],
  );

  const moveItem = useCallback(
    (
      itemId: string,
      targetParentId: string | null,
      targetIndex?: number,
      additionalUpdates?: Partial<WorkshopItem>,
    ) => {
      mutate((prev) => {
        const dayId = findDayIdOfItem(prev, itemId);
        if (!dayId) return prev;
        const dayItems = getDay(prev, dayId).items;
        const moved = moveItemInTree(dayItems, itemId, targetParentId, targetIndex, additionalUpdates);
        if (!moved) return prev;
        const updatedItems = updateGroupDurations(moved.items);
        return withLastModified(updateDayItems(prev, dayId, () => updatedItems));
      });
    },
    [mutate, withLastModified],
  );

  /** Converts or dissolves an item; returns the history key, or null when that is not possible for it. */
  const convertItem = useCallback(
    (id: string, kind: ItemConversionKind): string | null => {
      const current = workshopRef.current;
      const dayId = findDayIdOfItem(current, id);
      if (!canEditRef.current || !dayId || !applyItemConversion(getDay(current, dayId).items, id, kind)) return null;

      const stepKey = nextUndoStepKey(`convert:${kind}:${id}`);
      mutate((prev) => {
        const prevDayId = findDayIdOfItem(prev, id);
        if (!prevDayId) return prev;
        const converted = applyItemConversion(getDay(prev, prevDayId).items, id, kind);
        if (!converted) return prev;
        return withLastModified(updateDayItems(prev, prevDayId, () => converted), stepKey);
      });
      return stepKey;
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  /** Adds a category; a `defaultDuration` is kept only when valid (1–1440 whole minutes). */
  const addBlockType = useCallback(
    (blockType: Omit<BlockType, 'id'>) => {
      const { defaultDuration, ...rest } = blockType;
      const newType: BlockType = { ...rest, ...(isValidDefaultDuration(defaultDuration) && { defaultDuration }), id: generateId() };
      mutate((prev) =>
        withLastModified({
          ...prev,
          blockTypes: [...prev.blockTypes, newType],
        }),
      );
      return newType.id;
    },
    [mutate, withLastModified],
  );

  /**
   * Merges `updates` into a category. `defaultDuration: null` (or undefined,
   * or an invalid value) removes the default; existing blocks keep their durations.
   */
  const updateBlockType = useCallback(
    (id: string, updates: BlockTypeUpdates) => {
      mutate((prev) =>
        withLastModified({
          ...prev,
          blockTypes: prev.blockTypes.map((bt) => {
            if (bt.id !== id) return bt;
            const { defaultDuration, ...rest } = updates;
            const next: BlockType = { ...bt, ...rest };
            if ('defaultDuration' in updates) {
              if (isValidDefaultDuration(defaultDuration)) next.defaultDuration = defaultDuration;
              else delete next.defaultDuration;
            }
            return next;
          }),
        }),
      );
    },
    [mutate, withLastModified],
  );

  /** Returns the history key of the deletion, for an Undo of exactly this step. */
  const deleteBlockType = useCallback(
    (id: string): string => {
      const stepKey = nextUndoStepKey(`block-type-delete:${id}`);
      mutate((prev) =>
        withLastModified({
          ...prev,
          blockTypes: prev.blockTypes.filter((bt) => bt.id !== id),
        }, stepKey),
      );
      return stepKey;
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  /**
   * Adds a person (in the team `teamId`, if given); returns its ID. A person
   * for an account (`userId`) is added only once: when a person already stands
   * for that account, nothing is added and that person's ID is returned (a
   * double tap in the picker). An invalid `userId` is dropped.
   */
  const addPerson = useCallback(
    (person: Omit<Person, 'id'>) => {
      const { teamId, userId, ...rest } = person;
      const accountId = isAccountId(userId) ? userId : null;
      if (accountId !== null) {
        const existing = findPersonByUserId(workshopRef.current.persons || [], accountId);
        if (existing) return existing.id;
      }
      const newPerson: Person = { ...rest, ...(teamId && { teamId }), ...(accountId !== null && { userId: accountId }), id: generateId() };
      mutate((prev) => {
        const persons = prev.persons || [];
        // Linked meanwhile (a change from elsewhere): keep the person, but one link per account.
        const added = accountId !== null && findPersonByUserId(persons, accountId)
          ? (({ userId: _userId, ...unlinked }) => unlinked)(newPerson)
          : newPerson;
        return withLastModified({
          ...prev,
          persons: [...persons, added],
        });
      });
      return newPerson.id;
    },
    [mutate, withLastModified],
  );

  /** Merges `updates`; `teamId: undefined` (or empty) takes the person out of its team. */
  const updatePerson = useCallback(
    (id: string, updates: Partial<Person>) => {
      mutate((prev) =>
        withLastModified({
          ...prev,
          persons: (prev.persons || []).map((p) => {
            if (p.id !== id) return p;
            const next: Person = { ...p, ...updates };
            // No `teamId: undefined/null/""` in stored plans.
            if (!next.teamId) delete next.teamId;
            // `userId: undefined/null` unlinks the account; invalid IDs are never stored.
            if ('userId' in next && !isAccountId(next.userId)) delete next.userId;
            return next;
          }),
        }),
      );
    },
    [mutate, withLastModified],
  );

  /** Returns the history key of the deletion, for an Undo of exactly this step. */
  const deletePerson = useCallback(
    (id: string): string => {
      const stepKey = nextUndoStepKey(`person-delete:${id}`);
      mutate((prev) =>
        withLastModified({
          ...prev,
          persons: (prev.persons || []).filter((p) => p.id !== id),
        }, stepKey),
      );
      return stepKey;
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  // ── Assigning persons to items (the "+" on cards; drag and drop reuses these) ──
  // Each call is one undo step of its own (a unique history key, never merged
  // with neighbouring edits), so an Undo toast can address exactly it. Checked
  // against the current plan first (so the key can be returned), then applied
  // to the latest state (a change from elsewhere in between is kept).

  /** Applies `build`'s change to an item (or one room of a breakout); see the mutations below. */
  const changeAssignments = useCallback(
    (
      itemId: string,
      laneIndex: number | undefined,
      action: string,
      build: (item: WorkshopItem, data: WorkshopData) => AssignmentUpdate | null,
    ): string | null => {
      if (!canEditRef.current) return null;
      const current = workshopRef.current;
      const found = findAssignableItem(current, itemId, laneIndex);
      if (!found || !build(found.item, current)) return null;
      const stepKey = nextUndoStepKey(`${action}:${itemId}`);
      mutate((prev) => {
        const target = findAssignableItem(prev, itemId, laneIndex);
        const update = target && build(target.item, prev);
        if (!target || !update) return prev;
        return withLastModified(updateDayItems(prev, target.dayId, (items) => updateItemInTree(items, itemId, update)), stepKey);
      });
      return stepKey;
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  /**
   * Assigns persons of the plan to an item (any day; nested items included).
   * With `laneIndex` also to that room of a breakout (`lanePersons`). Only
   * missing IDs are appended, in their order; unknown persons are skipped.
   * Returns the history key, or null when nothing changes (read-only, unknown
   * item or room, everybody assigned already).
   */
  const assignPersons = useCallback(
    (itemId: string, personIds: readonly string[], laneIndex?: number): string | null =>
      changeAssignments(itemId, laneIndex, 'assign', (item, data) => {
        const known = personIds.filter((id) => (data.persons || []).some((person) => person.id === id));
        return assignPersonsUpdate(item, known, laneIndex);
      }),
    [changeAssignments],
  );

  /**
   * Takes persons off an item. With `laneIndex` only off that room of a
   * breakout; without it off the item and off all rooms of a breakout. Returns
   * the history key, or null when none of them is assigned.
   */
  const unassignPersons = useCallback(
    (itemId: string, personIds: readonly string[], laneIndex?: number): string | null =>
      changeAssignments(itemId, laneIndex, 'unassign', (item) => unassignPersonsUpdate(item, personIds, laneIndex)),
    [changeAssignments],
  );

  /**
   * Assigns the current members of a team (plan order; „Ganzes Team“) to an
   * item or a room, the missing ones only. Later members are not added: the
   * item keeps persons, not the team. Returns the history key, or null when
   * nothing changes (unknown team, no members, all assigned already).
   */
  const assignTeam = useCallback(
    (itemId: string, teamId: string, laneIndex?: number): string | null =>
      changeAssignments(itemId, laneIndex, 'assign-team', (item, data) =>
        findTeam(getTeams(data), teamId)
          ? assignPersonsUpdate(item, getTeamMemberIds(data.persons || [], teamId), laneIndex)
          : null),
    [changeAssignments],
  );

  /**
   * Creates a person and assigns it to an item (or a room) as ONE undo step:
   * Undo removes both. The name is normalized (whitespace, at most 100
   * characters). A person for an account (`userId`) is created only once: when
   * a person already stands for that account, that one is assigned instead.
   * Never puts the person into a team, so it cannot change who reads a
   * restricted field. Returns the person's ID and the history key (null when
   * the existing person was assigned already), or null (read-only, unknown
   * item or room, empty name).
   */
  const createPersonOnItem = useCallback(
    (
      itemId: string,
      person: Pick<Person, 'name' | 'color' | 'userId'>,
      laneIndex?: number,
    ): { personId: string; stepKey: string | null } | null => {
      const name = normalizePersonName(person.name);
      const current = workshopRef.current;
      if (!canEditRef.current || !name || !findAssignableItem(current, itemId, laneIndex)) return null;
      const accountId = isAccountId(person.userId) ? person.userId : null;
      const linked = accountId !== null ? findPersonByUserId(current.persons || [], accountId) : null;
      if (linked) {
        return { personId: linked.id, stepKey: assignPersons(itemId, [linked.id], laneIndex) };
      }
      const created: Person = { id: generateId(), name, color: person.color, ...(accountId !== null && { userId: accountId }) };
      const stepKey = nextUndoStepKey(`assign-new:${itemId}`);
      mutate((prev) => {
        const target = findAssignableItem(prev, itemId, laneIndex);
        if (!target) return prev;
        const persons = prev.persons || [];
        // Linked meanwhile (a change from elsewhere): assign that person, one per account.
        const existing = accountId !== null ? findPersonByUserId(persons, accountId) : null;
        const personId = existing?.id ?? created.id;
        const update = assignPersonsUpdate(target.item, [personId], laneIndex);
        if (existing && !update) return prev;
        const withPerson = existing ? prev : { ...prev, persons: [...persons, created] };
        const next = update ? updateDayItems(withPerson, target.dayId, (items) => updateItemInTree(items, itemId, update)) : withPerson;
        return withLastModified(next, stepKey);
      });
      return { personId: created.id, stepKey };
    },
    [mutate, withLastModified, nextUndoStepKey, assignPersons],
  );

  const addTeam = useCallback(
    (team: Omit<Team, 'id'>): string => {
      const newTeam: Team = { ...team, id: generateId() };
      mutate((prev) => withLastModified({ ...prev, teams: [...getTeams(prev), newTeam] }));
      return newTeam.id;
    },
    [mutate, withLastModified],
  );

  const updateTeam = useCallback(
    (id: string, updates: Partial<Omit<Team, 'id'>>) => {
      mutate((prev) =>
        withLastModified({
          ...prev,
          teams: getTeams(prev).map((team) => (team.id === id ? { ...team, ...updates } : team)),
        }),
      );
    },
    [mutate, withLastModified],
  );

  /**
   * Deletes a team; its members stay, without a team. Returns the history key
   * of the deletion (its own undo step, which also restores the memberships).
   */
  const deleteTeam = useCallback(
    (id: string): string => {
      const stepKey = nextUndoStepKey(`team-delete:${id}`);
      mutate((prev) => {
        const { teams: _teams, ...rest } = prev;
        const teams = getTeams(prev).filter((team) => team.id !== id);
        return withLastModified({
          ...rest,
          // Without teams the key goes away, as in plans that never had any.
          ...(teams.length > 0 && { teams }),
          persons: (prev.persons || []).map((person) => {
            if (person.teamId !== id) return person;
            const { teamId: _teamId, ...withoutTeam } = person;
            return withoutTeam;
          }),
        }, stepKey);
      });
      return stepKey;
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  /**
   * Adds an own field for all items of all days; returns its ID, or null
   * (read-only, at the limit incl. fields hidden from this person, no name).
   * `visibleTo` restricts it (only the owner may; the server refuses it from others).
   */
  const addField = useCallback(
    (field: NewPlanField): string | null => {
      if (!canEditRef.current || !canAddField(workshopRef.current, fieldLimitRef.current)) return null;
      const newField = createPlanField(field.name, field.type, { width: field.width, visibleTo: field.visibleTo });
      if (!newField.name) return null;
      mutate((prev) => withLastModified(addFieldToPlan(prev, newField, fieldLimitRef.current)));
      return newField.id;
    },
    [mutate, withLastModified],
  );

  /** Renames a field, changes its width or (owner) who sees it; values stay. */
  const updateField = useCallback(
    (id: string, updates: PlanFieldUpdates) => {
      mutate((prev) => withLastModified(updateFieldInPlan(prev, id, updates), `field:${id}`));
    },
    [mutate, withLastModified],
  );

  /**
   * Sets the width of the notes (plan-wide). Returns the history key of the change.
   */
  const updateBuiltinField = useCallback(
    (key: BuiltinFieldKey, updates: BuiltinFieldUpdates): string => {
      const stepKey = nextUndoStepKey(`builtin:${key}`);
      mutate((prev) => {
        const next = setBuiltinFieldSettings(prev, key, updates);
        return next === prev ? prev : withLastModified(next, stepKey);
      });
      return stepKey;
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  /**
   * Material of library entries for items already in the plan (the toast
   * action „Feld „Material“ anlegen“, values by item ID): into the own field
   * „Material“ (added when missing, at the field limit incl. hidden fields
   * the notes), in ONE undo step. Returns where it went, or null when nothing
   * changed (read-only, the items are gone).
   */
  const addLibraryMaterial = useCallback(
    (valuesByItemId: Record<string, string>): PlanUpgradeReport['materialTarget'] => {
      if (!canEditRef.current) return null;
      const { data: preview, report } = addMaterialToItems(workshopRef.current, valuesByItemId, fieldLimitRef.current);
      if (preview === workshopRef.current) return null;
      const stepKey = nextUndoStepKey('field:material');
      mutate((prev) => {
        const { data: next } = addMaterialToItems(prev, valuesByItemId, fieldLimitRef.current);
        return next === prev ? prev : withLastModified(next, stepKey);
      });
      return report.materialTarget;
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  /**
   * Switches „Breite Ansicht“ on or off: a setting of the session (`layout.wide`),
   * the same for everyone who views it. Its own undo step.
   */
  const setWideView = useCallback(
    (wide: boolean) => {
      const stepKey = nextUndoStepKey('layout:wide');
      mutate((prev) => {
        const next = withWideView(prev, wide);
        return next === prev ? prev : withLastModified(next, stepKey);
      });
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  const moveField = useCallback(
    (id: string, toIndex: number) => {
      mutate((prev) => withLastModified(moveFieldInPlan(prev, id, toIndex), `field-move:${id}`));
    },
    [mutate, withLastModified],
  );

  /**
   * Deletes a field with its values on every item of every day. Returns the
   * history key of the deletion (its own undo step, which restores the values).
   */
  const deleteField = useCallback(
    (id: string): string => {
      const stepKey = nextUndoStepKey(`field-delete:${id}`);
      mutate((prev) => withLastModified(removeFieldFromPlan(prev, id), stepKey));
      return stepKey;
    },
    [mutate, withLastModified, nextUndoStepKey],
  );

  const addDay = useCallback((): string | null => {
    if (!canEditRef.current) return null;
    const result = addDayToPlan(workshopRef.current, getDays(workshopRef.current).at(-1)?.id);
    if (!result) return null;
    mutate(() => withLastModified(result.data, `day-add:${result.dayId}`));
    setActiveDay(result.dayId);
    return result.dayId;
  }, [mutate, withLastModified, setActiveDay]);

  const duplicateDay = useCallback((dayId: string): string | null => {
    if (!canEditRef.current) return null;
    const result = duplicateDayInPlan(workshopRef.current, dayId);
    if (!result) return null;
    mutate(() => withLastModified(result.data, `day-add:${result.dayId}`));
    setActiveDay(result.dayId);
    return result.dayId;
  }, [mutate, withLastModified, setActiveDay]);

  const removeDay = useCallback((dayId: string) => {
    const current = workshopRef.current;
    const days = getDays(current);
    const index = days.findIndex((day) => day.id === dayId);
    if (!canEditRef.current || index === -1 || days.length <= 1) return;
    const neighbour = days[index + 1] ?? days[index - 1];
    mutate(() => withLastModified(removeDayFromPlan(current, dayId), `day-remove:${dayId}`));
    if (dayId === activeDayRef.current) setActiveDay(neighbour.id);
  }, [mutate, withLastModified, setActiveDay, activeDayRef]);

  const moveDay = useCallback((dayId: string, toIndex: number) => {
    const current = workshopRef.current;
    const next = moveDayInPlan(current, dayId, toIndex);
    if (next === current) return;
    mutate(() => withLastModified(next, `day-move:${dayId}`));
  }, [mutate, withLastModified]);

  const updateDay = useCallback((dayId: string, updates: DayMetaUpdates) => {
    mutate((prev) => withLastModified(updateDayMeta(prev, dayId, updates), `day:${dayId}`));
  }, [mutate, withLastModified]);

  // Read at call time: undo/redo run from shortcuts and toasts created before the info changed.
  const sessionInfoRef = useRef(sync.sessionInfo);
  sessionInfoRef.current = sync.sessionInfo;
  const getLastSyncedData = sync.getLastSyncedData;

  /**
   * Someone who is not the owner may not reach a state the server refuses
   * (403 visibility_owner_only): e.g. undoing the deletion of a restricted
   * field, of a person a hidden field names, or the owner's change to a team.
   * Checked against the last saved state, including the fields hidden from
   * this person (their audiences come with the session).
   */
  const isRefusedHistoryState = useCallback((candidate: WorkshopData): boolean => {
    const info = sessionInfoRef.current;
    if (!info || info.permission === 'owner') return false;
    const base = getLastSyncedData() ?? workshopRef.current;
    return visibilityViolation(base, candidate, info.owner?.id ?? null, info.hiddenFieldAudiences) !== null;
  }, [getLastSyncedData]);

  /**
   * Moves a person into a team (`null`: out of its team) as one undo step of
   * its own (dropping a person onto a team in „Mitwirkende“). Someone who is
   * not the owner cannot make a move the server would refuse (it would let
   * another account read a restricted field; checked against the last saved
   * state like Undo). Returns the history key, or null (read-only, unknown
   * person or team, unchanged, refused).
   */
  const setPersonTeam = useCallback((personId: string, teamId: string | null): string | null => {
    if (!canEditRef.current) return null;
    const candidate = withPersonTeam(workshopRef.current, personId, teamId);
    if (!candidate || isRefusedHistoryState(candidate)) return null;
    const stepKey = nextUndoStepKey(`person-team:${personId}`);
    mutate((prev) => {
      const next = withPersonTeam(prev, personId, teamId);
      return next ? withLastModified(next, stepKey) : prev;
    });
    return stepKey;
  }, [mutate, withLastModified, nextUndoStepKey, isRefusedHistoryState]);

  const refuseHistoryStep = useCallback((step: 'undo' | 'redo') => {
    lastUndoRecordRef.current = null;
    toast(i18next.t(step === 'undo' ? 'fields:visibility.undoRefused' : 'fields:visibility.redoRefused'));
  }, []);

  const undo = useCallback(() => {
    if (!canEditRef.current) return false;
    const previous = undoStackRef.current.pop()?.data;
    if (!previous) return false;
    if (isRefusedHistoryState(previous)) {
      // The step is gone from the history: the next Undo goes further back.
      refuseHistoryStep('undo');
      return false;
    }

    redoStackRef.current = [...redoStackRef.current.slice(-(UNDO_LIMIT - 1)), workshopRef.current];
    lastUndoRecordRef.current = null;
    showChangedDay(workshopRef.current, previous);
    setWorkshopState(previous);
    workshopRef.current = previous;
    markDirty();
    return true;
  }, [markDirty, showChangedDay, isRefusedHistoryState, refuseHistoryStep]);

  /**
   * Undoes the change with this history key, but only while it is the latest
   * one: an Undo offered for one change never takes back a later one.
   */
  const undoStep = useCallback(
    (stepKey: string) => undoStackRef.current.at(-1)?.key === stepKey && undo(),
    [undo],
  );

  const redo = useCallback(() => {
    if (!canEditRef.current) return false;
    const next = redoStackRef.current.pop();
    if (!next) return false;
    if (isRefusedHistoryState(next)) {
      refuseHistoryStep('redo');
      return false;
    }

    undoStackRef.current = [...undoStackRef.current.slice(-(UNDO_LIMIT - 1)), { data: workshopRef.current, key: 'redo' }];
    lastUndoRecordRef.current = null;
    showChangedDay(workshopRef.current, next);
    setWorkshopState(next);
    workshopRef.current = next;
    markDirty();
    return true;
  }, [markDirty, showChangedDay, isRefusedHistoryState, refuseHistoryStep]);

  const sessionId = source.kind === 'session' ? source.id : null;
  const replacePlanOnServer = sync.replacePlanOnServer;
  /**
   * Restores a saved version: pending edits are saved first, the server keeps
   * the current state as „Vor Wiederherstellung“ and writes the version; the
   * answer becomes the synced state and undo/redo start afresh.
   */
  const restoreVersion = useCallback(async (versionId: number): Promise<RestoreOutcome> => {
    if (!sessionId) return { status: 'blocked', reason: 'readOnly' };
    let result: RestoreResult | null = null;
    const outcome = await replacePlanOnServer(async (commitId) => {
      result = await restoreSessionVersion(sessionId, versionId, commitId);
      return result.session;
    });
    if (outcome.status === 'replaced' || (outcome.status === 'uncertain' && outcome.replaced)) {
      // Nothing was written when the content was the same already: the history stays.
      const restored = result as RestoreResult | null;
      if (!restored?.unchanged) clearHistory();
      return { status: 'restored', result: restored };
    }
    if (outcome.status === 'uncertain') return { status: 'notRestored' };
    if (outcome.status === 'blocked') return { status: 'blocked', reason: outcome.reason };
    return { status: 'failed', error: outcome.error };
  }, [sessionId, replacePlanOnServer, clearHistory]);

  /**
   * „Zusammenlegen“ / „Hinzufügen“ (wave 6, R5): the server makes a person
   * stand for an account with access, or adds one for it
   * (`POST …/persons/link`). Like a restore, pending edits are saved first and
   * the answer becomes the synced state; unlike a restore it is ONE undo step:
   * Undo puts the state before back and saves it as a normal edit.
   */
  const linkPersonToAccount = useCallback(async (input: Omit<LinkSessionPersonInput, 'commitId'>): Promise<LinkPersonOutcome> => {
    if (!sessionId) return { status: 'blocked', reason: 'readOnly' };
    let before: WorkshopData | null = null;
    let hiddenBefore: readonly FieldVisibility[] = [];
    let result: LinkSessionPersonResult | null = null;
    const outcome = await replacePlanOnServer(async (commitId) => {
      // Pending edits are saved by now: this is the state the server changes.
      before = workshopRef.current;
      const info = sessionInfoRef.current;
      hiddenBefore = info && info.permission !== 'owner' ? info.hiddenFieldAudiences ?? [] : [];
      result = await linkSessionPerson(sessionId, { ...input, commitId });
      return result.session;
    });
    if (outcome.status === 'replaced') {
      const linked = result as LinkSessionPersonResult | null;
      const previous = before as WorkshopData | null;
      if (!linked?.changed || !previous) return { status: 'linked', stepKey: null, result: linked };
      // A merged entry named by a field hidden from this person: the server pointed that field
      // to the survivor. Putting the state before back (Undo, also of earlier steps) could not
      // point it back and would silently take the account's reading away – so no Undo here.
      const merged = new Set(linked.mergedPersonIds);
      if (hiddenBefore.some((audience) => (audience.personIds ?? []).some((id) => merged.has(id)))) {
        clearHistory();
        return { status: 'linked', stepKey: null, result: linked };
      }
      const stepKey = nextUndoStepKey(`person-link:${linked.person.id}`);
      recordUndoState(previous, stepKey);
      setHistoryRevision((revision) => revision + 1);
      return { status: 'linked', stepKey, result: linked };
    }
    if (outcome.status === 'uncertain') return outcome.replaced ? { status: 'linked', stepKey: null, result: null } : { status: 'notLinked' };
    if (outcome.status === 'blocked') return { status: 'blocked', reason: outcome.reason };
    return { status: 'failed', error: outcome.error };
  }, [sessionId, replacePlanOnServer, nextUndoStepKey, recordUndoState, clearHistory]);

  const clearRestoreNotice = useCallback(() => setRestoreNotice(null), []);

  const days = useMemo(() => getDays(workshop), [workshop]);
  const dayWorkshop = useMemo(() => projectDay(workshop, activeDayId), [workshop, activeDayId]);

  return {
    workshop,
    /** The active day as a regular single-day plan (the full plan when single-day). */
    dayWorkshop,
    days,
    activeDayId,
    setActiveDay,
    selectDay,
    addDay,
    duplicateDay,
    removeDay,
    moveDay,
    updateDay,
    updateMetadata,
    addItem,
    insertItemAfter,
    updateItem,
    deleteItem,
    removeBreakoutRoom,
    reorderItems,
    moveItem,
    convertItem,
    addBlockType,
    updateBlockType,
    deleteBlockType,
    addPerson,
    updatePerson,
    deletePerson,
    assignPersons,
    unassignPersons,
    assignTeam,
    createPersonOnItem,
    setPersonTeam,
    addTeam,
    updateTeam,
    deleteTeam,
    addField,
    updateField,
    updateBuiltinField,
    addLibraryMaterial,
    setWideView,
    moveField,
    deleteField,
    undo,
    undoStep,
    redo,
    /** Typing into a text field of an item starts / ends: one undo step per burst. */
    beginTextBurst,
    endTextBurst,
    canUndo: sync.canEdit && undoStackRef.current.length > 0,
    /** Something undone can be redone (a new change clears that). */
    canRedo: sync.canEdit && redoStackRef.current.length > 0,
    /** History key of the latest change that can be undone. */
    latestUndoKey: undoStackRef.current.at(-1)?.key ?? null,
    /** Mutations take effect and get saved; false for read-only sources and views. */
    canEdit: sync.canEdit,
    isLoading: sync.isLoading,
    loadError: sync.loadError,
    retryLoad: sync.retryLoad,
    sessionInfo: sync.sessionInfo,
    pollNow: sync.pollNow,
    incomingUpdate: sync.incomingUpdate,
    hasUnsyncedChanges: sync.hasUnsyncedChanges,
    syncFailureReason: sync.syncFailureReason,
    /** Code and server message of a refused save (banner text). */
    syncFailureDetail: sync.syncFailureDetail,
    /** Most own fields this person may have in the plan (20 minus the fields hidden from them). */
    fieldLimit,
    restoredEdits: sync.restoredEdits,
    /** Takes the incoming state of a conflict (after a restore: undo/redo start afresh). */
    acceptIncomingUpdate: sync.acceptIncomingUpdate,
    discardUnsavedChanges: sync.discardUnsavedChanges,
    /** After a refused save: back to the server state (the refused one is given up). */
    reloadServerState: sync.reloadServerState,
    setHasPendingFormEdits: sync.setHasPendingFormEdits,
    getHasUnsavedCloseRisk: sync.getHasUnsavedCloseRisk,
    /** Shared Live Mode state of a server source (null for snapshots). */
    liveChannel: sync.liveChannel,
    /** Saves pending edits now and resolves once the server has them (or why not). */
    flushPendingSave: sync.flushPendingSave,
    /** Restores a saved version of this session (see {@link RestoreOutcome}). */
    restoreVersion,
    /** Merges a person with an account, or adds one for it, on the server (see {@link LinkPersonOutcome}). */
    linkPersonToAccount,
    /** A restore runs: the history sheet shows it busy, edits wait. */
    isReplacing: sync.isReplacing,
    /** Calls back whenever the synced version rises (no renders); returns the unsubscribe function. */
    subscribeServerVersion: sync.subscribeServerVersion,
    /** Someone else (or this person elsewhere) restored a version; shown once by the planner. */
    restoreNotice,
    clearRestoreNotice,
  };
};
