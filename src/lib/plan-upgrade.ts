/**
 * Datenformat-Umstellung (wave 6): brings plan data from older states into
 * today's format. The exact mirror of `api/_lib/plan_upgrade.php` – both give
 * deep-equal results for every input (shared golden fixtures in
 * `tests/api/fixtures/plan-upgrade/`, cross-language property test in
 * `tests/api/plan-upgrade.test.ts`). Change both together.
 *
 * - The built-in field „Material“ is gone: `item.material` is removed and
 *   non-empty values move into the own text field „Material“ (id
 *   `material-field`, or the first free `material-field-2`, …; width = the old
 *   material width or `half`). With 20 own fields they are appended to the
 *   notes instead („Material: …“). `builtinFields.material` is always removed.
 * - With material switched off (the normal case since wave 4), values that
 *   equal a material text of the built-in library v1/v2 (de/en; outer and
 *   repeated whitespace ignored) are dropped: they were copied boilerplate,
 *   older versions keep them. Everything else is kept.
 * - Field type `text` (one line) is gone: it becomes `longtext`, an automatic
 *   width becomes `half`.
 *
 * Deterministic and idempotent. It NEVER adds the defaults of a new session
 * (`createNewSessionPlan`), or deleting the default field would be undone.
 * Pure: the input is never changed; without anything to upgrade the same
 * object is returned.
 */
import { MAX_LONGTEXT_LENGTH } from '@/lib/plan-fields';
import type { WorkshopData, WorkshopItem } from '@/types/workshop';

/** Id of the own field „Material“ that old material values move into. */
export const MATERIAL_FIELD_ID = 'material-field';
/** Name of that field (the same word in German and English). */
export const MATERIAL_FIELD_NAME = 'Material';
/** Prefix when material is appended to the notes (the plan already has 20 fields). */
export const MATERIAL_NOTES_PREFIX = 'Material: ';

const FIELD_WIDTHS: readonly unknown[] = ['full', 'half', 'third'];

/**
 * Material texts of the built-in library v1 (`public/data/defaultLibrary.v1*.json`)
 * and v2 (`public/data/defaultLibrary.v2*.json`), German and English, with
 * normalised whitespace. Must equal `SP_LEGACY_LIBRARY_MATERIAL` in
 * `api/_lib/plan_upgrade.php` (checked in src/test/planUpgrade.test.ts).
 */
export const LEGACY_LIBRARY_MATERIAL: readonly string[] = [
  'Namensschilder, Moderationskarten',
  'Entweder-Oder-Fragen -> [Generator](https://example.com/check-in)',
  'Kaffee, Tee, Snacks',
  'Flipcharts, Marker, Post-Its',
  'Beamer, Flipcharts',
  'Feedback-Karten',
  'Agenda-Folien',
  'Präsentation',
  'Kaffee, Tee',
  'Arbeitsmaterialien',
  'Flipchart',
  'Feedback-Bögen',
  '[Check-In-Frage](https://example.com/check-in)',
  'Name tags, index cards',
  'Either-Or questions -> [Generator](https://example.com/check-in)',
  'Coffee, tea, snacks',
  'Flipcharts, markers, sticky notes',
  'Projector, flipcharts',
  'Feedback cards',
  'Agenda slides',
  'Presentation',
  'Coffee, tea',
  'Work materials',
  'Feedback forms',
  '[Check-In question](https://example.com/check-in)',
  'Mikrofon, Musik, Präsentation',
  'Stimmkarten',
  'Stimmzettel, Wahlurne, Zählkommission',
  'Kaffee, Tee, Wasser',
  'Stimmzettel, Wahlurne',
  'Musik, Licht, Mikrofone',
  'Microphone, music, slides',
  'Voting cards',
  'Ballot papers, ballot box, counting committee',
  'Coffee, tea, water',
  'Ballot papers, ballot box',
  'Music, lights, microphones',
];

const LIBRARY_MATERIAL_SET = new Set(LEGACY_LIBRARY_MATERIAL);

/** Removes ASCII whitespace (tab, LF, VT, FF, CR, space) at both ends – like the PHP side, unlike `trim()`. */
export const asciiTrim = (value: string): string => value.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '');

/** Outer whitespace removed, inner ASCII whitespace runs collapsed to one space. */
export const normaliseSpace = (value: string): string => asciiTrim(value).replace(/[\t\n\v\f\r ]+/g, ' ');

/** Whether `value` (normalised) is a material text of the built-in library v1/v2. */
export const isLibraryMaterial = (value: string): boolean => LIBRARY_MATERIAL_SET.has(normaliseSpace(value));

export interface PlanUpgradeOptions {
  /** At most this many own fields before material goes to the notes (default 20). */
  maxFields?: number;
  /** false keeps library texts too (default true). */
  dropLibraryMaterial?: boolean;
  /**
   * Field ids that are never the target and never given to a new field (on the
   * server: the fields hidden from the writer). Default none.
   */
  reservedIds?: readonly string[];
}

/** Length in Unicode code points (PHP mb_strlen), without allocating. */
export const codePointLength = (value: string): number => {
  let length = value.length;
  for (let i = 0; i < value.length - 1; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        length--;
        i++;
      }
    }
  }
  return length;
};

export interface PlanUpgradeReport {
  changed: boolean;
  /** Items whose material moved (field or notes). */
  materialItems: number;
  /** Library texts dropped (material was off). */
  materialDropped: number;
  /** `builtinFields.material.enabled === true` before. */
  materialEnabled: boolean;
  materialTarget: 'existing' | 'field' | 'notes' | null;
  materialFieldId: string | null;
  builtinMaterialRemoved: boolean;
  /** Indexes of fields that were of type `text`. */
  textFields: number[];
}

type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (obj: Obj, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

/** A material value as text (numbers like `String(n)`), null for what was never shown. */
const materialText = (raw: unknown): string | null => {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : null;
  return null;
};

/** Calls `fn` for every item object in `items` and `days[*].items`, at every depth, in a fixed order. */
const walkItems = (data: Obj, fn: (item: Obj) => void): void => {
  const walk = (items: unknown): void => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!isObj(item)) continue;
      fn(item);
      if (has(item, 'children')) walk(item.children);
    }
  };
  if (has(data, 'items')) walk(data.items);
  if (has(data, 'days') && Array.isArray(data.days)) {
    for (const day of data.days) {
      if (isObj(day) && has(day, 'items')) walk(day.items);
    }
  }
};

/** Whether `data` has anything to upgrade (cheap; no copy). */
export const planNeedsUpgrade = (data: unknown): boolean => {
  if (!isObj(data)) return false;
  if (isObj(data.builtinFields) && has(data.builtinFields, 'material')) return true;
  if (Array.isArray(data.fields) && data.fields.some((f) => isObj(f) && has(f, 'type') && f.type === 'text')) return true;
  let found = false;
  walkItems(data, (item) => {
    if (has(item, 'material')) found = true;
  });
  return found;
};

const emptyReport = (): PlanUpgradeReport => ({
  changed: false,
  materialItems: 0,
  materialDropped: 0,
  materialEnabled: false,
  materialTarget: null,
  materialFieldId: null,
  builtinMaterialRemoved: false,
  textFields: [],
});

/**
 * Field ids whose value in at least one of `found` would grow above
 * MAX_LONGTEXT_LENGTH when the material is appended ("old\n\nnew").
 * Mirrors plan_upgrade_overflowing_fields().
 */
const overflowingFields = (found: Array<[Obj, string]>): Set<string> => {
  const over = new Set<string>();
  for (const [item, text] of found) {
    if (!has(item, 'fieldValues') || !isObj(item.fieldValues)) continue;
    let textLength: number | null = null;
    for (const [key, old] of Object.entries(item.fieldValues)) {
      // UTF-16 units >= code points: certainly fits.
      if (over.has(key) || typeof old !== 'string' || old === '' || old === text || old.length + 2 + text.length <= MAX_LONGTEXT_LENGTH) continue;
      textLength ??= codePointLength(text);
      if (codePointLength(old) + 2 + textLength > MAX_LONGTEXT_LENGTH) over.add(key);
    }
  }
  return over;
};

/** The algorithm, in place on `data` (a private copy). Mirrors plan_upgrade() step by step. */
const upgradeInPlace = (data: Obj, maxFields: number, dropLibraryMaterial: boolean, reservedIds: readonly string[]): PlanUpgradeReport => {
  const report = emptyReport();

  // 1. Built-in settings: was material on, with which width?
  const builtin = has(data, 'builtinFields') && isObj(data.builtinFields) ? data.builtinFields : null;
  const material = builtin && has(builtin, 'material') && isObj(builtin.material) ? builtin.material : null;
  const enabled = material !== null && has(material, 'enabled') && material.enabled === true;
  const materialWidth =
    material !== null && has(material, 'width') && FIELD_WIDTHS.includes(material.width) ? (material.width as string) : null;
  report.materialEnabled = enabled;
  if (builtin && has(builtin, 'material')) {
    delete builtin.material;
    report.builtinMaterialRemoved = true;
    report.changed = true;
  }

  // 2. Collect material values and remove the key everywhere.
  const found: Array<[Obj, string]> = [];
  walkItems(data, (item) => {
    if (!has(item, 'material')) return;
    const text = materialText(item.material);
    delete item.material;
    report.changed = true;
    if (text === null || asciiTrim(text) === '') return;
    if (!enabled && dropLibraryMaterial && isLibraryMaterial(text)) {
      report.materialDropped++;
      return;
    }
    found.push([item, text]);
  });

  // 3. Field type "text" → "longtext" (automatic width → "half").
  if (has(data, 'fields') && Array.isArray(data.fields)) {
    data.fields.forEach((field, index) => {
      if (isObj(field) && has(field, 'type') && field.type === 'text') {
        field.type = 'longtext';
        if (!has(field, 'width') || !FIELD_WIDTHS.includes(field.width)) field.width = 'half';
        report.textFields.push(index);
        report.changed = true;
      }
    });
  }

  // 4. Place the material.
  if (found.length > 0) {
    report.materialItems = found.length;
    const fieldsUsable = !has(data, 'fields') || data.fields === null || Array.isArray(data.fields);
    const fields: unknown[] = fieldsUsable && has(data, 'fields') && Array.isArray(data.fields) ? data.fields : [];
    let target: string | null = null;
    if (fieldsUsable) {
      // The first definition per id, looked up once (linear even with very many fields).
      const byId = new Map<string, Obj>();
      for (const f of fields) {
        if (isObj(f) && has(f, 'id') && typeof f.id === 'string' && !byId.has(f.id)) byId.set(f.id, f);
      }
      const reserved = new Set(reservedIds);
      const overflowing = overflowingFields(found);
      // First id of material-field, material-field-2, …: a text field with it is the target,
      // a free one is created, another (or reserved) field with it is skipped. One of the
      // first byId.size + reserved.size + 1 ids is free.
      const last = byId.size + reserved.size + 1;
      for (let n = 1; n <= last; n++) {
        const candidate = n === 1 ? MATERIAL_FIELD_ID : `${MATERIAL_FIELD_ID}-${n}`;
        if (reserved.has(candidate)) continue;
        const existing = byId.get(candidate) ?? null;
        if (existing === null) {
          if (fields.length < maxFields) {
            fields.push({ id: candidate, name: MATERIAL_FIELD_NAME, type: 'longtext', width: materialWidth ?? 'half' });
            data.fields = fields;
            target = candidate;
            report.materialTarget = 'field';
            if (enabled && materialWidth === null && builtin) {
              // Notes and material stood side by side: keep it (notes at half width).
              const notes = has(builtin, 'notes') && isObj(builtin.notes) ? builtin.notes : null;
              if (notes === null) builtin.notes = { width: 'half' };
              else if (!has(notes, 'width') || !FIELD_WIDTHS.includes(notes.width)) notes.width = 'half';
            }
          }
          break;
        }
        if (has(existing, 'type') && existing.type === 'longtext' && !overflowing.has(candidate)) {
          target = candidate;
          report.materialTarget = 'existing';
          break;
        }
      }
    }
    if (target !== null) {
      report.materialFieldId = target;
      for (const [item, text] of found) {
        if (!has(item, 'fieldValues') || !isObj(item.fieldValues)) item.fieldValues = {};
        const values = item.fieldValues as Obj;
        const old = has(values, target) ? values[target] : null;
        values[target] = typeof old === 'string' && old !== '' && old !== text ? `${old}\n\n${text}` : text;
      }
    } else {
      report.materialTarget = 'notes';
      for (const [item, text] of found) {
        const notes = has(item, 'notes') ? (materialText(item.notes) ?? '') : '';
        item.notes = `${notes === '' ? '' : `${notes}\n\n`}${MATERIAL_NOTES_PREFIX}${text}`;
      }
    }
  }

  // 5. Empty built-in settings are left out.
  if (report.builtinMaterialRemoved && builtin && Object.keys(builtin).length === 0) {
    delete data.builtinFields;
  }
  return report;
};

const copyOf = <T>(value: T): T => structuredClone(value);

/**
 * Upgrades `data` (any input, also unvalidated) and reports what happened.
 * The input is never changed; with nothing to upgrade the same object comes back.
 */
export const upgradePlanDataWithReport = <T>(data: T, options: PlanUpgradeOptions = {}): { data: T; report: PlanUpgradeReport } => {
  if (!planNeedsUpgrade(data)) return { data, report: emptyReport() };
  const copy = copyOf(data);
  const report = upgradeInPlace(copy as unknown as Obj, options.maxFields ?? 20, options.dropLibraryMaterial ?? true, options.reservedIds ?? []);
  return { data: copy, report };
};

/** Upgraded `data` (see the file comment); the same object when nothing changes. */
export const upgradePlanData = <T>(data: T, options: PlanUpgradeOptions = {}): T => upgradePlanDataWithReport(data, options).data;

/**
 * A library block's item (no plan around it): material of the item and its
 * children moves into `fieldValues["material-field"]` (merged with "\n\n" when
 * it differs), nothing is dropped. The same object when there is no material.
 */
export const upgradeLibraryItem = <T>(item: T): T => {
  if (!isObj(item)) return item;
  let needed = false;
  const probe = (value: Obj): void => {
    if (has(value, 'material')) needed = true;
    if (has(value, 'children') && Array.isArray(value.children)) value.children.forEach((c) => isObj(c) && probe(c));
  };
  probe(item);
  if (!needed) return item;
  const copy = copyOf(item) as unknown as Obj;
  const fix = (value: Obj): void => {
    if (has(value, 'material')) {
      const text = materialText(value.material);
      delete value.material;
      if (text !== null && asciiTrim(text) !== '') {
        if (!has(value, 'fieldValues') || !isObj(value.fieldValues)) value.fieldValues = {};
        const values = value.fieldValues as Obj;
        const old = has(values, MATERIAL_FIELD_ID) ? values[MATERIAL_FIELD_ID] : null;
        values[MATERIAL_FIELD_ID] = typeof old === 'string' && old !== '' && old !== text ? `${old}\n\n${text}` : text;
      }
    }
    if (has(value, 'children') && Array.isArray(value.children)) value.children.forEach((c) => isObj(c) && fix(c));
  };
  fix(copy);
  return copy as unknown as T;
};

/**
 * Material for items already in the plan (library entries, the toast action
 * „Feld „Material“ anlegen“): the values go exactly where the upgrade puts old
 * material – an existing text field `material-field` (merged), else a new own
 * field „Material“, at the field limit (`maxFields`) the notes. Values for IDs
 * that are no longer in the plan are ignored; the same plan when nothing changes.
 */
export const addMaterialToItems = (
  data: WorkshopData,
  valuesByItemId: Record<string, string>,
  maxFields = 20,
): { data: WorkshopData; report: PlanUpgradeReport } => {
  const ids = new Set(Object.keys(valuesByItemId));
  let found = false;
  const mark = (items: WorkshopItem[] | undefined): WorkshopItem[] | undefined =>
    items?.map((item) => {
      const children = mark(item.children);
      const own = ids.has(item.id) ? { material: valuesByItemId[item.id] } : {};
      if (ids.has(item.id)) found = true;
      return { ...item, ...own, ...(children && { children }) };
    });
  const marked = {
    ...data,
    items: mark(data.items) ?? [],
    ...(data.days && { days: data.days.map((day) => (day.items ? { ...day, items: mark(day.items) } : day)) }),
  };
  if (!found) return { data, report: emptyReport() };
  return upgradePlanDataWithReport(marked, { maxFields, dropLibraryMaterial: false });
};
