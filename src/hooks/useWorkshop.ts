/**
 * useWorkshop — Master state hook for the workshop planner.
 *
 * Role: Single source of truth for the plan shown by the planner. Opens its
 *       source (a stored session, the public read link or a snapshot), owns
 *       every mutation plus undo/redo, and composes useWorkshopServerSync for
 *       loading, saving and following changes made elsewhere.
 *
 * Read-only: without edit permission (a `view` share, a withdrawn write
 *       permission, the public link, a snapshot) every mutation is a no-op;
 *       the planner additionally renders its read-only UI.
 * Used by: WorkshopPlanner
 */
import { useState, useCallback, useRef, useMemo } from 'react';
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
  type ItemUpdate,
  createEmptyWorkshop,
  generateId,
} from '@/types/workshop';
import { applyItemConversion, type ItemConversionKind } from '@/lib/item-conversions';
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
import { findPersonByUserId, getTeams, isAccountId } from '@/lib/people';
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
import type { WorkshopSource } from '@/lib/workshopServer';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { useWorkshopServerSync } from './useWorkshopServerSync';
import { useActiveDay } from './useActiveDay';

const UNDO_LIMIT = 20;
const UNDO_COALESCE_MS = 500;

/** A state before a change, and the history key of the change that left it. */
interface UndoEntry {
  data: WorkshopData;
  key: string;
}

/**
 * Opens `source` in the planner. The source is read on mount: render the
 * planner with a `key` per source to switch to another one.
 */
export const useWorkshop = (source: WorkshopSource) => {
  const [workshop, setWorkshopState] = useState<WorkshopData>(() =>
    source.kind === 'snapshot' ? source.data : createEmptyWorkshop(),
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
  const lastUndoRecordRef = useRef<{ key: string; at: number } | null>(null);
  const recordExternalUpdateRef = useRef<(version: number) => void>(() => {});
  const onExternalUpdate = useCallback((version: number) => {
    recordExternalUpdateRef.current(version);
  }, []);

  const userId = useOptionalAuth()?.user?.id ?? null;
  const sync = useWorkshopServerSync({ source, workshop, setWorkshop, onExternalUpdate, userId });

  // Read inside mutations, which may run from callbacks created before the
  // permission was known or changed.
  const canEditRef = useRef(sync.canEdit);
  canEditRef.current = sync.canEdit;
  // Own fields this person may add: fields hidden from them (visibleTo) count towards the limit.
  const fieldLimit = MAX_FIELDS - Math.min(MAX_FIELDS, sync.sessionInfo?.hiddenFieldCount ?? 0);
  const fieldLimitRef = useRef(fieldLimit);
  fieldLimitRef.current = fieldLimit;

  const { activeDayId, activeDayRef, setActiveDay, selectDay, showChangedDay } = useActiveDay(
    workshop,
    sync.isLoading,
  );

  const markDirty = sync.markDirty;

  /** Applies a change of the plan; does nothing without edit permission. */
  const mutate = useCallback((updater: (prev: WorkshopData) => WorkshopData) => {
    if (!canEditRef.current) return;
    setWorkshopState(updater);
  }, []);

  const recordUndoState = useCallback((previous: WorkshopData, key = 'mutation') => {
    const now = Date.now();
    const last = lastUndoRecordRef.current;
    redoStackRef.current = [];
    if (last?.key === key && now - last.at < UNDO_COALESCE_MS) return;

    // React may invoke state updaters more than once in development. Avoid
    // recording the same immutable state twice in that case.
    if (undoStackRef.current.at(-1)?.data === previous) return;

    undoStackRef.current = [...undoStackRef.current.slice(-(UNDO_LIMIT - 1)), { data: previous, key }];
    lastUndoRecordRef.current = { key, at: now };
  }, []);

  /** A history key no other change shares: the change stays its own undo step, and Undo can address it. */
  const nextUndoStepKey = useCallback((action: string) => `${action}:${++undoStepSeqRef.current}`, []);

  // A change from elsewhere becomes an undo step for those who can edit:
  // undoing it is a regular edit, saved on top of that version.
  recordExternalUpdateRef.current = (version: number) => {
    if (canEditRef.current) recordUndoState(workshopRef.current, `external:${version}`);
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

  const addItem = useCallback(
    (item: Omit<WorkshopItem, 'id'>, parentId?: string, position: 'start' | 'end' = 'end') => {
      const newItem: WorkshopItem = { ...item, id: generateId() };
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
      mutate((prev) => {
        // Live Mode may extend a block of a day other than the visible one.
        const dayId = findDayIdOfItem(prev, id) ?? activeDayRef.current;
        const next = updateDayItems(prev, dayId, (items) =>
          updateGroupDurations(updateItemInTree(items, id, updates)),
        );
        return withLastModified(next, `item:${id}`);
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

  /** Renames a field, switches it between text and longtext, changes its width or (owner) who sees it; values stay. */
  const updateField = useCallback(
    (id: string, updates: PlanFieldUpdates) => {
      mutate((prev) => withLastModified(updateFieldInPlan(prev, id, updates), `field:${id}`));
    },
    [mutate, withLastModified],
  );

  /**
   * Switches material on or off or sets the width of notes or material
   * (plan-wide; values stay). Returns the history key of the change.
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
    addTeam,
    updateTeam,
    deleteTeam,
    addField,
    updateField,
    updateBuiltinField,
    moveField,
    deleteField,
    undo,
    undoStep,
    redo,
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
    acceptIncomingUpdate: sync.acceptIncomingUpdate,
    discardUnsavedChanges: sync.discardUnsavedChanges,
    /** After a refused save: back to the server state (the refused one is given up). */
    reloadServerState: sync.reloadServerState,
    setHasPendingFormEdits: sync.setHasPendingFormEdits,
    getHasUnsavedCloseRisk: sync.getHasUnsavedCloseRisk,
    /** Shared Live Mode state of a server source (null for snapshots). */
    liveChannel: sync.liveChannel,
  };
};
