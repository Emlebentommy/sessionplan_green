/**
 * planRebase — Lays unsynced local edits over a newer server state when the
 * two cannot collide, so the planner needs no conflict banner. Pure.
 *
 * Used by useWorkshopServerSync (a PUT answered 409, a poll that finds a newer
 * version) and useWorkshop (undo/redo stacks). Tried in this order:
 *
 *  (a) Persons-only server change ({@link serverPersonsDelta}): the server
 *      state differs from the last synced one only in `persons` – persons
 *      linked to an account appended at the end, and/or linked persons
 *      removed. The server does exactly this when accounts gain or lose
 *      access to the session. The same change is applied to the local state
 *      ({@link applyPersonsDelta}) and to every undo/redo state; it is never
 *      an undo step of its own. A version bump with identical data is such a
 *      change with nothing in it.
 *  (b) Text-only local edits ({@link mergeLocalTextEdits}): the local state
 *      differs from the last synced one only in texts (item titles, notes,
 *      own text field values). They are laid over the server state unless
 *      the server changed the same text too, or the item or field is gone.
 *
 * Anything else keeps the conflict flow (banner, the person decides): no
 * function here ever drops a change of either side silently.
 */
import type { Person, PlanField, WorkshopData, WorkshopItem } from '@/types/workshop';
import { isAccountId } from '@/lib/people';
import { withFieldValue } from '@/lib/plan-fields';

// ── Structural equality ───────────────────────────────────────────────────────

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Equality of JSON data: object keys in any order, keys whose value is
 * `undefined` count as absent (JSON drops them), arrays in order.
 */
export const jsonEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) if (!jsonEqual(a[i], b[i])) return false;
    return true;
  }
  if (isPlainObject(a)) {
    if (!isPlainObject(b)) return false;
    const keysA = Object.keys(a).filter((key) => a[key] !== undefined);
    const keysB = Object.keys(b).filter((key) => b[key] !== undefined);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, key) || !jsonEqual(a[key], b[key])) return false;
    }
    return true;
  }
  // Numbers, strings, booleans, null: only identical values are equal (a === b above).
  return typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b);
};

// ── Walking every item ────────────────────────────────────────────────────────

const itemLists = (data: WorkshopData): WorkshopItem[][] => [
  Array.isArray(data.items) ? data.items : [],
  ...(Array.isArray(data.days) ? data.days.map((day) => (Array.isArray(day?.items) ? day.items : [])) : []),
];

const forEachItemDeep = (items: WorkshopItem[], visit: (item: WorkshopItem) => void): void => {
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    visit(item);
    if (Array.isArray(item.children)) forEachItemDeep(item.children, visit);
  }
};

/** Every item of every day at every depth (also the stored copy of day 1, if any). */
const forEachPlanItem = (data: WorkshopData, visit: (item: WorkshopItem) => void): void => {
  for (const items of itemLists(data)) forEachItemDeep(items, visit);
};

const mapItemsDeep = (items: WorkshopItem[], fn: (item: WorkshopItem) => WorkshopItem): WorkshopItem[] => {
  let changed = false;
  const next = items.map((item) => {
    if (!isPlainObject(item)) return item;
    let mapped = fn(item);
    if (Array.isArray(mapped.children)) {
      const children = mapItemsDeep(mapped.children, fn);
      if (children !== mapped.children) mapped = { ...mapped, children };
    }
    if (mapped !== item) changed = true;
    return mapped;
  });
  return changed ? next : items;
};

/** `data` with `fn` applied to every item; the same object when nothing changed. */
const mapPlanItemsKeeping = (data: WorkshopData, fn: (item: WorkshopItem) => WorkshopItem): WorkshopData => {
  const items = Array.isArray(data.items) ? mapItemsDeep(data.items, fn) : data.items;
  let days = data.days;
  if (Array.isArray(data.days)) {
    let changed = false;
    const mapped = data.days.map((day) => {
      if (!Array.isArray(day?.items)) return day;
      const dayItems = mapItemsDeep(day.items, fn);
      if (dayItems === day.items) return day;
      changed = true;
      return { ...day, items: dayItems };
    });
    if (changed) days = mapped;
  }
  if (items === data.items && days === data.days) return data;
  return { ...data, items, ...(days !== undefined && { days }) };
};

// ── (a) Persons-only server changes ───────────────────────────────────────────

/** A persons change the server made between two of its states. */
export interface PersonsDelta {
  /** Persons appended at the end, each linked to an account. */
  added: Person[];
  /** IDs of linked persons that were removed. */
  removedIds: string[];
}

export const isEmptyPersonsDelta = (delta: PersonsDelta): boolean =>
  delta.added.length === 0 && delta.removedIds.length === 0;

const personsOf = (data: { persons?: unknown }): Person[] =>
  Array.isArray(data.persons) ? (data.persons as Person[]).filter(isPlainObject) : [];

const isPersonId = (value: unknown): value is string => typeof value === 'string' && value !== '';

/**
 * The persons change between two server states when `incoming` equals `base`
 * except that (i) persons linked to an account (valid `userId`, an id `base`
 * does not use, an account no remaining person is linked to) were appended at
 * the end and/or (ii) persons that are linked to an account were removed;
 * every other person stays as it was, in order. An empty delta when the states
 * are equal (a version bump without a data change); null when anything else
 * differs. A missing `persons` counts as none.
 */
export const serverPersonsDelta = (base: WorkshopData, incoming: WorkshopData): PersonsDelta | null => {
  const { persons: _basePersons, ...baseRest } = base;
  const { persons: _incomingPersons, ...incomingRest } = incoming;
  if (!jsonEqual(baseRest, incomingRest)) return null;

  const basePersons = Array.isArray(base.persons) ? base.persons : [];
  const incomingPersons = Array.isArray(incoming.persons) ? incoming.persons : [];
  const incomingIds = new Set(incomingPersons.map((person) => (isPlainObject(person) ? person.id : undefined)));
  const removedIds: string[] = [];
  const keptUserIds = new Set<number>();
  let next = 0;
  for (const person of basePersons) {
    if (next < incomingPersons.length && jsonEqual(person, incomingPersons[next])) {
      next += 1;
      if (isPlainObject(person) && isAccountId(person.userId)) keptUserIds.add(person.userId);
      continue;
    }
    // Only a linked person may go, and only as a whole (not changed and kept).
    if (!isPlainObject(person) || !isPersonId(person.id) || !isAccountId(person.userId) || incomingIds.has(person.id)) {
      return null;
    }
    removedIds.push(person.id);
  }

  const baseIds = new Set(basePersons.map((person) => (isPlainObject(person) ? person.id : undefined)));
  const added: Person[] = [];
  const addedIds = new Set<string>();
  for (const person of incomingPersons.slice(next)) {
    if (
      !isPlainObject(person)
      || !isPersonId(person.id)
      || typeof person.name !== 'string'
      || !isAccountId(person.userId)
      || baseIds.has(person.id)
      || addedIds.has(person.id)
      || keptUserIds.has(person.userId)
    ) {
      return null;
    }
    addedIds.add(person.id);
    keptUserIds.add(person.userId);
    added.push(person);
  }
  return { added, removedIds };
};

/**
 * IDs of the persons the plan refers to: assignments (`personIds` of every
 * item of every day at every depth, `lanePersons` of rooms) and the audiences
 * of own fields (`visibleTo.personIds`).
 */
export const referencedPersonIds = (data: WorkshopData): Set<string> => {
  const ids = new Set<string>();
  const addAll = (list: unknown) => {
    if (Array.isArray(list)) for (const id of list) if (typeof id === 'string') ids.add(id);
  };
  forEachPlanItem(data, (item) => {
    addAll(item.personIds);
    if (isPlainObject(item.lanePersons)) for (const list of Object.values(item.lanePersons)) addAll(list);
  });
  if (Array.isArray(data.fields)) {
    for (const field of data.fields as PlanField[]) {
      if (isPlainObject(field) && isPlainObject(field.visibleTo)) addAll(field.visibleTo.personIds);
    }
  }
  return ids;
};

/** A person that may be dropped from this state: not referenced and in no team. */
const isRemovable = (person: Person, referenced: ReadonlySet<string>): boolean =>
  !referenced.has(person.id) && (person.teamId === undefined || person.teamId === null || person.teamId === '');

/**
 * Whether the server's persons change fits the local state without touching a
 * local edit: every removed person that is still there is referenced nowhere
 * and has no team, and no added person's id is taken by another local person.
 */
export const canApplyPersonsDelta = (local: WorkshopData, delta: PersonsDelta): boolean => {
  const persons = personsOf(local);
  if (delta.removedIds.length > 0) {
    const referenced = referencedPersonIds(local);
    const removed = new Set(delta.removedIds);
    if (persons.some((person) => removed.has(person.id) && !isRemovable(person, referenced))) return false;
  }
  for (const person of delta.added) {
    const sameId = persons.find((local) => local.id === person.id);
    if (sameId && sameId.userId !== person.userId) return false;
  }
  return true;
};

/**
 * `data` with the server's persons change: added persons are appended unless
 * their id is taken or their account is linked to a person already; removed
 * persons are dropped where they are referenced nowhere and have no team (else
 * they stay). Used for the local state and for every undo/redo state. The
 * same object when nothing changes.
 */
export const applyPersonsDelta = <T extends WorkshopData>(data: T, delta: PersonsDelta): T => {
  if (isEmptyPersonsDelta(delta)) return data;
  let persons = Array.isArray(data.persons) ? data.persons : [];
  if (delta.removedIds.length > 0) {
    const removed = new Set(delta.removedIds);
    if (persons.some((person) => isPlainObject(person) && removed.has(person.id))) {
      const referenced = referencedPersonIds(data);
      const kept = persons.filter((person) => !(isPlainObject(person) && removed.has(person.id) && isRemovable(person, referenced)));
      if (kept.length !== persons.length) persons = kept;
    }
  }
  const additions = delta.added.filter((person) =>
    !persons.some((local) => isPlainObject(local) && (local.id === person.id || local.userId === person.userId)));
  if (additions.length > 0) persons = [...persons, ...additions];
  return persons === data.persons ? data : { ...data, persons };
};

// ── (b) Text-only local edits ─────────────────────────────────────────────────

/** A text of an item: its title, its notes or the value of an own text field. */
export type TextKey = 'title' | 'notes' | `field:${string}`;

/** A local text edit: the item, the text and its local value. */
export interface TextEdit {
  itemId: string;
  key: TextKey;
  value: string;
}

export type TextMergeResult =
  /** The edits laid over the server state (`data` is the server state itself when there were none). */
  | { kind: 'merged'; data: WorkshopData; applied: TextEdit[] }
  /** The local state differs from the base in more than texts. */
  | { kind: 'notTextOnly' }
  /** The server changed the same texts too, or their item or field is gone there. */
  | { kind: 'clash'; edits: TextEdit[] };

/** Own fields that hold text (the former one-line type is upgraded, but accept it). */
const textFieldIds = (data: WorkshopData): Set<string> => {
  const ids = new Set<string>();
  if (Array.isArray(data.fields)) {
    for (const field of data.fields as Array<{ id?: unknown; type?: unknown }>) {
      if (isPlainObject(field) && typeof field.id === 'string' && (field.type === 'longtext' || field.type === 'text')) ids.add(field.id);
    }
  }
  return ids;
};

/** A copy without the texts (and without `workshop.lastModified`, which every edit renews). */
const withoutTexts = (data: WorkshopData, textFields: ReadonlySet<string>): unknown => {
  const strip = (item: WorkshopItem): WorkshopItem => {
    const { title: _title, notes: _notes, ...rest } = item;
    const copy = rest as WorkshopItem;
    if (isPlainObject(item.fieldValues)) {
      const values = Object.fromEntries(Object.entries(item.fieldValues).filter(([id]) => !textFields.has(id)));
      if (Object.keys(values).length > 0) copy.fieldValues = values;
      else delete copy.fieldValues;
    }
    return copy;
  };
  const stripped = mapPlanItemsKeeping(data, strip);
  const workshop = isPlainObject(data.workshop) ? (({ lastModified: _lastModified, ...rest }) => rest)(data.workshop) : data.workshop;
  return { ...stripped, workshop };
};

const textOf = (item: WorkshopItem, key: TextKey): string => {
  if (key === 'title' || key === 'notes') {
    const value = item[key];
    return typeof value === 'string' ? value : '';
  }
  const value = isPlainObject(item.fieldValues) ? item.fieldValues[key.slice('field:'.length)] : undefined;
  return typeof value === 'string' ? value : '';
};

const indexItems = (data: WorkshopData): Map<string, WorkshopItem> => {
  const byId = new Map<string, WorkshopItem>();
  forEachPlanItem(data, (item) => {
    if (typeof item.id === 'string' && !byId.has(item.id)) byId.set(item.id, item);
  });
  return byId;
};

const withText = (item: WorkshopItem, key: TextKey, value: string): WorkshopItem => {
  if (key === 'title' || key === 'notes') return { ...item, [key]: value };
  const fieldValues = withFieldValue(isPlainObject(item.fieldValues) ? item.fieldValues : undefined, key.slice('field:'.length), value);
  const { fieldValues: _old, ...rest } = item;
  return fieldValues ? { ...rest, fieldValues } : (rest as WorkshopItem);
};

/**
 * Lays the local text edits (local against `base`) over the newer server
 * state `remote`: an edit is applied where the server still has the base's
 * text, skipped where the server has the same text already, and a clash where
 * the server changed that text too or lacks the item or the text field.
 * `now` becomes `workshop.lastModified` of a merge that applied something.
 */
export const mergeLocalTextEdits = (
  base: WorkshopData,
  local: WorkshopData,
  remote: WorkshopData,
  now: string = new Date().toISOString(),
): TextMergeResult => {
  const textFields = textFieldIds(base);
  if (!jsonEqual(withoutTexts(base, textFields), withoutTexts(local, textFields))) return { kind: 'notTextOnly' };

  const keys: TextKey[] = ['title', 'notes', ...[...textFields].map((id): TextKey => `field:${id}`)];
  const baseItems = indexItems(base);
  const edits: Array<TextEdit & { baseValue: string }> = [];
  forEachPlanItem(local, (item) => {
    const before = baseItems.get(item.id);
    if (!before) return;
    for (const key of keys) {
      const value = textOf(item, key);
      const baseValue = textOf(before, key);
      if (value !== baseValue && !edits.some((edit) => edit.itemId === item.id && edit.key === key)) {
        edits.push({ itemId: item.id, key, value, baseValue });
      }
    }
  });
  if (edits.length === 0) return { kind: 'merged', data: remote, applied: [] };

  const remoteItems = indexItems(remote);
  const remoteTextFields = textFieldIds(remote);
  const clashes: TextEdit[] = [];
  const applied: TextEdit[] = [];
  for (const { baseValue, ...edit } of edits) {
    const target = remoteItems.get(edit.itemId);
    const fieldGone = edit.key.startsWith('field:') && !remoteTextFields.has(edit.key.slice('field:'.length));
    if (!target || fieldGone) {
      clashes.push(edit);
      continue;
    }
    const remoteValue = textOf(target, edit.key);
    if (remoteValue === edit.value) continue;
    if (remoteValue === baseValue) applied.push(edit);
    else clashes.push(edit);
  }
  if (clashes.length > 0) return { kind: 'clash', edits: clashes };
  if (applied.length === 0) return { kind: 'merged', data: remote, applied };

  const byItem = new Map<string, TextEdit[]>();
  for (const edit of applied) byItem.set(edit.itemId, [...(byItem.get(edit.itemId) ?? []), edit]);
  const merged = mapPlanItemsKeeping(remote, (item) => {
    const itemEdits = byItem.get(item.id);
    return itemEdits ? itemEdits.reduce((current, edit) => withText(current, edit.key, edit.value), item) : item;
  });
  return {
    kind: 'merged',
    data: { ...merged, workshop: { ...merged.workshop, lastModified: now } },
    applied,
  };
};
