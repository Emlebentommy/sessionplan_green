/**
 * plan-fields — The plan's own fields ("Spalten") and their values on items.
 *
 * A plan may define up to {@link MAX_FIELDS} fields (`WorkshopData.fields`,
 * plan-wide like persons); every item of every day can carry a value per
 * field in `item.fieldValues[field.id]`. Notes and material stay the items'
 * own `notes` / `material` and are shown as built-in fields next to them;
 * `WorkshopData.builtinFields` holds their width and whether material is
 * shown at all (off unless switched on, {@link isMaterialEnabled}). Every
 * field can have a width on the cards ({@link ownCellWidth},
 * {@link builtinCellWidths}).
 *
 * A field can be restricted to the owner plus selected persons/teams
 * (`visibleTo`, {@link isFieldVisibleTo}). The server enforces it on every
 * read and write path (api/_lib/field_visibility.php); the helpers here
 * mirror its rules for the UI, the fake API and snapshot links
 * ({@link redactPlanFields}).
 *
 * Values are checked against the field type whenever they are read, so a
 * value left behind by a type change or a hand-edited file never breaks a
 * card: text/longtext → string, link → {@link LinkValue}[] (http(s) only),
 * file → {@link AttachmentRef}[] (files stored with the session on the server).
 * Files cannot travel in a JSON file, a template or the library: those paths
 * strip them ({@link stripAttachmentValues}); "Als Kopie speichern" copies them
 * on the server instead (`attachmentsFrom`).
 *
 * All functions are pure. Used by: useWorkshop (mutations), cards and the
 * details dialog, FieldsPanel, CSV export, JSON import, library and copies.
 */
import { isValidHttpUrl } from '@/lib/textFormatting';
import {
  MAX_FIELDS,
  generateId,
  type AttachmentRef,
  type BuiltinFieldsSettings,
  type FieldType,
  type FieldValue,
  type FieldVisibility,
  type FieldWidth,
  type LinkValue,
  type Person,
  type PlanField,
  type Team,
  type WorkshopData,
  type WorkshopItem,
} from '@/types/workshop';

export const FIELD_TYPES: readonly FieldType[] = ['text', 'longtext', 'link', 'file'];

export const MAX_FIELD_NAME_LENGTH = 60;
export const MAX_TEXT_LENGTH = 2_000;
export const MAX_LONGTEXT_LENGTH = 20_000;
export const MAX_LINKS = 20;
export const MAX_URL_LENGTH = 2_048;
export const MAX_LINK_LABEL_LENGTH = 200;
export const MAX_FILES = 20;

/** Notes and material: shown as fields, stored as `item.notes` / `item.material`. */
export const BUILTIN_FIELD_KEYS = ['notes', 'material'] as const;
export type BuiltinFieldKey = (typeof BUILTIN_FIELD_KEYS)[number];

const NO_FIELDS: PlanField[] = [];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isFieldType = (value: unknown): value is FieldType =>
  typeof value === 'string' && (FIELD_TYPES as readonly string[]).includes(value);

/** The plan's own fields in order; empty (same array every time) without any. */
export const getPlanFields = (data: { fields?: PlanField[] | null }): PlanField[] =>
  Array.isArray(data.fields) && data.fields.length > 0 ? data.fields : NO_FIELDS;

// ── Widths and built-in fields ────────────────────────────────────────────────

export const FIELD_WIDTHS: readonly FieldWidth[] = ['full', 'half', 'third'];

export const isFieldWidth = (value: unknown): value is FieldWidth =>
  typeof value === 'string' && (FIELD_WIDTHS as readonly string[]).includes(value);

/** A width as chosen in a form: `auto` = automatic, nothing is stored. */
export type FieldWidthChoice = FieldWidth | 'auto';

export const FIELD_WIDTH_CHOICES: readonly FieldWidthChoice[] = ['auto', ...FIELD_WIDTHS];

/** The stored width as a form choice (`auto` without a valid width). */
export const fieldWidthChoice = (width: unknown): FieldWidthChoice => (isFieldWidth(width) ? width : 'auto');

/** How wide a value is on a card: `content` = as wide as the value itself. */
export type CellWidth = 'content' | FieldWidth;

/** Own field: its width, else long text the whole width and everything else as wide as its content. */
export const ownCellWidth = (field: Pick<PlanField, 'type' | 'width'>): CellWidth =>
  isFieldWidth(field.width) ? field.width : field.type === 'longtext' ? 'full' : 'content';

/**
 * Notes and material on a card. Automatic: side by side (halves) when both
 * are shown, else the whole width; automatic material stands at the end of
 * its cell (as it always did). A chosen width is used as it is.
 */
export const builtinCellWidths = (
  notes: { shown: boolean; width?: unknown },
  material: { shown: boolean; width?: unknown },
): { notes: CellWidth; material: CellWidth; materialAlignEnd: boolean } => {
  const notesWidth = isFieldWidth(notes.width) ? notes.width : undefined;
  const materialWidth = isFieldWidth(material.width) ? material.width : undefined;
  const pair = notes.shown && material.shown && !notesWidth && !materialWidth;
  return {
    notes: notesWidth ?? (pair ? 'half' : 'full'),
    material: materialWidth ?? (pair ? 'half' : 'full'),
    materialAlignEnd: !materialWidth,
  };
};

/** Whether the plan shows material: only when it is switched on (off by default). */
export const isMaterialEnabled = (data: { builtinFields?: BuiltinFieldsSettings | null }): boolean =>
  data.builtinFields?.material?.enabled === true;

/** The chosen width of notes or material; undefined = automatic. */
export const getBuiltinFieldWidth = (
  data: { builtinFields?: BuiltinFieldsSettings | null },
  key: BuiltinFieldKey,
): FieldWidth | undefined => {
  const width = data.builtinFields?.[key]?.width;
  return isFieldWidth(width) ? width : undefined;
};

/** Changes to notes or material: `enabled` (material only), `width` (`auto`/null = automatic). */
export interface BuiltinFieldUpdates {
  enabled?: boolean;
  width?: FieldWidthChoice | null;
}

/** The plan with these settings; without any the key goes, as in plans that never had one. */
const withBuiltinFields = (data: WorkshopData, settings: BuiltinFieldsSettings | undefined): WorkshopData => {
  const { builtinFields: _builtinFields, ...rest } = data;
  return settings && Object.keys(settings).length > 0 ? { ...rest, builtinFields: settings } : rest;
};

/**
 * Switches material on/off or sets the width of notes or material. Stores
 * only non-defaults (`enabled: true`, a valid width); an empty setting goes.
 * Unknown widths are ignored. Unchanged settings return the plan itself.
 */
export const setBuiltinFieldSettings = (
  data: WorkshopData,
  key: BuiltinFieldKey,
  updates: BuiltinFieldUpdates,
): WorkshopData => {
  const current: Record<string, unknown> = isRecord(data.builtinFields) ? data.builtinFields : {};
  const before: Record<string, unknown> = isRecord(current[key]) ? (current[key] as Record<string, unknown>) : {};
  const entry: Record<string, unknown> = { ...before };
  if (key === 'material' && 'enabled' in updates) {
    if (updates.enabled === true) entry.enabled = true;
    else delete entry.enabled;
  }
  if ('width' in updates) {
    if (isFieldWidth(updates.width)) entry.width = updates.width;
    else if (updates.width === 'auto' || updates.width === null || updates.width === undefined) delete entry.width;
  }
  if (before.enabled === entry.enabled && before.width === entry.width && Object.keys(before).length === Object.keys(entry).length) {
    return data;
  }
  const { [key]: _old, ...others } = current;
  const next = Object.keys(entry).length > 0 ? { ...others, [key]: entry } : others;
  return withBuiltinFields(data, next as BuiltinFieldsSettings);
};

/**
 * Settings of notes and material from untrusted input (JSON import, snapshot
 * take-over): known keys only, `enabled` only as `true`, valid widths only;
 * undefined when nothing is left.
 */
export const sanitizeBuiltinFields = (raw: unknown): BuiltinFieldsSettings | undefined => {
  if (!isRecord(raw)) return undefined;
  const out: BuiltinFieldsSettings = {};
  if (isRecord(raw.notes) && isFieldWidth(raw.notes.width)) out.notes = { width: raw.notes.width };
  if (isRecord(raw.material)) {
    const material: NonNullable<BuiltinFieldsSettings['material']> = {};
    if (raw.material.enabled === true) material.enabled = true;
    if (isFieldWidth(raw.material.width)) material.width = raw.material.width;
    if (Object.keys(material).length > 0) out.material = material;
  }
  return Object.keys(out).length > 0 ? out : undefined;
};

/** Material with something in it (not only whitespace). */
const hasMaterial = (item: Pick<WorkshopItem, 'material'>): boolean =>
  typeof item.material === 'string' && item.material.trim() !== '';

/** Whether the item or anything in it carries material (e.g. a library entry). */
export const itemHasMaterial = (item: WorkshopItem | Omit<WorkshopItem, 'id'>): boolean =>
  hasMaterial(item) || (item.children ?? []).some(itemHasMaterial);

// ── Values ────────────────────────────────────────────────────────────────────

export const isLinkValue = (value: unknown): value is LinkValue =>
  isRecord(value) && typeof value.url === 'string' && (value.label === undefined || typeof value.label === 'string');

/**
 * A link that may be offered as a link: an http(s) URL. Plans from the server
 * and snapshot links are not sanitised on the way in, so anything else
 * (`javascript:`, `data:` …) must never reach an `href`.
 */
export const isSafeLinkValue = (value: unknown): value is LinkValue => isLinkValue(value) && isValidHttpUrl(value.url);

export const isAttachmentRef = (value: unknown): value is AttachmentRef =>
  isRecord(value) &&
  typeof value.attachmentId === 'string' &&
  typeof value.name === 'string' &&
  typeof value.size === 'number' &&
  typeof value.mime === 'string';

/** Any list with an entry that refers to a stored file (whatever field it belongs to). */
const isAttachmentLike = (value: unknown): boolean =>
  Array.isArray(value) && value.some((entry) => isRecord(entry) && 'attachmentId' in entry);

/** Whether `value` has the shape of a value of this field type. */
export const matchesFieldType = (type: FieldType, value: unknown): value is FieldValue => {
  switch (type) {
    case 'text':
    case 'longtext':
      return typeof value === 'string';
    case 'link':
      return Array.isArray(value) && value.every(isLinkValue);
    case 'file':
      return Array.isArray(value) && value.every(isAttachmentRef);
    default:
      return false;
  }
};

/** The item's value of `field`, or undefined when it has none of the field's shape. */
export const getFieldValue = (item: Pick<WorkshopItem, 'fieldValues'>, field: PlanField): FieldValue | undefined => {
  const value = item.fieldValues?.[field.id];
  return value !== undefined && matchesFieldType(field.type, value) ? value : undefined;
};

export const getTextValue = (item: Pick<WorkshopItem, 'fieldValues'>, field: PlanField): string => {
  const value = getFieldValue(item, field);
  return typeof value === 'string' ? value : '';
};

/** The item's links of `field` that are safe to open (http(s) only, see {@link isSafeLinkValue}). */
export const getLinkValues = (item: Pick<WorkshopItem, 'fieldValues'>, field: PlanField): LinkValue[] => {
  const value = field.type === 'link' ? getFieldValue(item, field) : undefined;
  if (!Array.isArray(value)) return [];
  const links = value as LinkValue[];
  return links.every((link) => isSafeLinkValue(link)) ? links : links.filter(isSafeLinkValue);
};

export const getFileValues = (item: Pick<WorkshopItem, 'fieldValues'>, field: PlanField): AttachmentRef[] => {
  const value = field.type === 'file' ? getFieldValue(item, field) : undefined;
  return Array.isArray(value) ? (value as AttachmentRef[]) : [];
};

/** Something to show: text that is not only whitespace, or at least one link/file. */
export const hasFieldValue = (value: unknown): boolean =>
  typeof value === 'string' ? value.trim() !== '' : Array.isArray(value) && value.length > 0;

/** Whether the item has a value in any own field (also of fields that no longer exist). */
export const hasAnyFieldValue = (item: Pick<WorkshopItem, 'fieldValues'>): boolean =>
  Object.values(item.fieldValues ?? {}).some(hasFieldValue);

/** `fieldValues` with `value` for `fieldId`; an empty value removes the entry, an empty map becomes undefined. */
export const withFieldValue = (
  fieldValues: Record<string, FieldValue> | undefined,
  fieldId: string,
  value: FieldValue | undefined,
): Record<string, FieldValue> | undefined => {
  const next = { ...(fieldValues ?? {}) };
  if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) delete next[fieldId];
  else next[fieldId] = value;
  return Object.keys(next).length > 0 ? next : undefined;
};

/** The item update that sets one field value (see {@link withFieldValue}). */
export const setFieldValue = (
  item: Pick<WorkshopItem, 'fieldValues'>,
  fieldId: string,
  value: FieldValue | undefined,
): Pick<WorkshopItem, 'fieldValues'> => ({ fieldValues: withFieldValue(item.fieldValues, fieldId, value) });

/** The item with these values; without any the key goes, as in items that never had one. */
const withFieldValues = <T extends WorkshopItem>(item: T, values: Record<string, FieldValue>): T => {
  const { fieldValues: _fieldValues, ...rest } = item;
  return (Object.keys(values).length > 0 ? { ...rest, fieldValues: values } : rest) as T;
};

// ── Links and files ───────────────────────────────────────────────────────────

/**
 * `HTTPS://…` → `https://…`: the scheme in lower case, as the canonical
 * schema (`^https?://`) and the MCP validator expect; the rest stays as typed.
 */
const lowerCaseScheme = (url: string): string => url.replace(/^https?:/i, (scheme) => scheme.toLowerCase());

/**
 * A URL as typed: trimmed, `https://` added when no scheme is given, scheme in
 * lower case. Null unless the result is an http(s) URL of at most
 * {@link MAX_URL_LENGTH} characters.
 */
export const normalizeUrlInput = (input: string): string | null => {
  let url = input.trim();
  if (!url) return null;
  if (!/^[a-z][a-z\d+.-]*:/i.test(url)) url = `https://${url}`;
  url = lowerCaseScheme(url);
  return url.length <= MAX_URL_LENGTH && isValidHttpUrl(url) ? url : null;
};

/** A link with a valid URL (scheme in lower case) and a trimmed, clamped label (none when empty); null if unusable. */
export const normalizeLinkValue = (link: LinkValue): LinkValue | null => {
  const url = lowerCaseScheme(link.url.trim());
  if (url.length > MAX_URL_LENGTH || !isValidHttpUrl(url)) return null;
  const label = (link.label ?? '').trim().slice(0, MAX_LINK_LABEL_LENGTH);
  return label ? { url, label } : { url };
};

/** Host name of a URL without `www.`, or the URL itself when it does not parse. */
export const linkHost = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

/** What a link shows: its label, else the host name. */
export const linkText = (link: LinkValue): string => link.label?.trim() || linkHost(link.url);

/** Kind of a file for its icon, from the extension (csv and md are stored as text/plain). */
export type FileKind = 'image' | 'pdf' | 'text' | 'spreadsheet' | 'presentation' | 'document' | 'archive' | 'other';

const FILE_KINDS: Record<string, FileKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  pdf: 'pdf',
  txt: 'text', md: 'text',
  csv: 'spreadsheet', xlsx: 'spreadsheet', xls: 'spreadsheet', ods: 'spreadsheet',
  pptx: 'presentation', ppt: 'presentation', odp: 'presentation',
  docx: 'document', doc: 'document', odt: 'document',
  zip: 'archive',
};

export const fileExtension = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

export const fileKind = (name: string): FileKind => FILE_KINDS[fileExtension(name)] ?? 'other';

/** "512 B", "48 KB", "1,2 MB" (decimal separator of `locale`). */
export const formatFileSize = (bytes: number, locale = 'de'): string => {
  const format = (value: number, digits: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value);
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${format(bytes / 1024, bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${format(bytes / (1024 * 1024), 1)} MB`;
};

// ── Field definitions ─────────────────────────────────────────────────────────

export const clampFieldName = (name: string): string => name.trim().slice(0, MAX_FIELD_NAME_LENGTH);

/**
 * A new field with its own ID (the name trimmed and clamped; `auto` or an
 * unknown width = automatic; `visibleTo` normalised, absent = everyone).
 */
export const createPlanField = (
  name: string,
  type: FieldType,
  { width, visibleTo }: { width?: FieldWidthChoice | null; visibleTo?: FieldVisibility | null } = {},
): PlanField => ({
  id: generateId(),
  name: clampFieldName(name),
  type,
  ...(isFieldWidth(width) && { width }),
  ...(visibleTo != null && { visibleTo: normalizeFieldVisibility(visibleTo) }),
});

/** A field to add (ID made on adding): `auto`/null width = automatic, null `visibleTo` = everyone. */
export type NewPlanField = Omit<PlanField, 'id' | 'width' | 'visibleTo'> & {
  width?: FieldWidthChoice | null;
  visibleTo?: FieldVisibility | null;
};

/**
 * Whether another field fits. `max` is the limit for this person: fields
 * hidden from them count too (MAX_FIELDS − hiddenFieldCount, see the planner).
 */
export const canAddField = (data: Pick<WorkshopData, 'fields'>, max: number = MAX_FIELDS): boolean =>
  getPlanFields(data).length < Math.min(max, MAX_FIELDS);

/** Only text ↔ longtext keep their values' shape; links and files keep their type. */
export const canChangeFieldType = (from: FieldType, to: FieldType): boolean =>
  from === to || ((from === 'text' || from === 'longtext') && (to === 'text' || to === 'longtext'));

/** The plan with these fields; without any the key goes, as in plans that never had one. */
const withFields = (data: WorkshopData, fields: PlanField[]): WorkshopData => {
  const { fields: _fields, ...rest } = data;
  return fields.length > 0 ? { ...rest, fields } : rest;
};

/**
 * Appends `field`; unchanged at the limit (`max`, see {@link canAddField}),
 * with an empty name or a duplicate ID. An unknown width is left out,
 * `visibleTo` is normalised.
 */
export const addField = (data: WorkshopData, field: PlanField, max: number = MAX_FIELDS): WorkshopData => {
  const fields = getPlanFields(data);
  const name = clampFieldName(field.name);
  if (!canAddField(data, max) || !name || !isFieldType(field.type) || fields.some((f) => f.id === field.id)) return data;
  const { width, visibleTo, ...rest } = field;
  return withFields(data, [...fields, {
    ...rest,
    name,
    ...(isFieldWidth(width) && { width }),
    ...(visibleTo !== undefined && { visibleTo: normalizeFieldVisibility(visibleTo) }),
  }]);
};

/**
 * Changes to a field: name, type (only text ↔ longtext), width (`auto`,
 * null or undefined = automatic) and who sees it (`visibleTo`; null or
 * undefined = everyone; only the owner may change it, the server refuses it
 * from anyone else). Keys that are not given stay as they are.
 */
export type PlanFieldUpdates = Partial<Pick<PlanField, 'name' | 'type'>> & {
  width?: FieldWidthChoice | null;
  visibleTo?: FieldVisibility | null;
};

/** Renames, changes the type (only text ↔ longtext), the width and/or the visibility; an empty name or an unknown width is ignored. */
export const updateField = (data: WorkshopData, id: string, updates: PlanFieldUpdates): WorkshopData => {
  const fields = getPlanFields(data);
  if (!fields.some((field) => field.id === id)) return data;
  return withFields(
    data,
    fields.map((field) => {
      if (field.id !== id) return field;
      const name = updates.name === undefined ? field.name : clampFieldName(updates.name) || field.name;
      const type = updates.type && canChangeFieldType(field.type, updates.type) ? updates.type : field.type;
      const next: PlanField = { ...field, name, type };
      if ('width' in updates) {
        if (isFieldWidth(updates.width)) next.width = updates.width;
        else if (updates.width === 'auto' || updates.width === null || updates.width === undefined) delete next.width;
      }
      if ('visibleTo' in updates) {
        if (updates.visibleTo == null) delete next.visibleTo;
        // An unchanged restriction keeps its stored form (no change for the server to look at).
        else if (!sameFieldVisibility(field, { visibleTo: updates.visibleTo })) next.visibleTo = normalizeFieldVisibility(updates.visibleTo);
      }
      return next;
    }),
  );
};

/** Moves a field to `toIndex` (clamped to the list). */
export const moveField = (data: WorkshopData, id: string, toIndex: number): WorkshopData => {
  const fields = getPlanFields(data);
  const from = fields.findIndex((field) => field.id === id);
  if (from === -1) return data;
  const to = Math.max(0, Math.min(fields.length - 1, toIndex));
  if (to === from) return data;
  const next = [...fields];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return withFields(data, next);
};

// ── Items of all days ─────────────────────────────────────────────────────────

const mapItemsDeep = (items: WorkshopItem[], fn: (item: WorkshopItem) => WorkshopItem): WorkshopItem[] =>
  items.map((item) => {
    const mapped = fn(item);
    return mapped.children ? { ...mapped, children: mapItemsDeep(mapped.children, fn) } : mapped;
  });

/** Applies `fn` to every item at every depth of every day. */
export const mapPlanItems = (data: WorkshopData, fn: (item: WorkshopItem) => WorkshopItem): WorkshopData => ({
  ...data,
  items: mapItemsDeep(data.items ?? [], fn),
  ...(Array.isArray(data.days)
    ? { days: data.days.map((day) => (Array.isArray(day.items) ? { ...day, items: mapItemsDeep(day.items, fn) } : day)) }
    : {}),
});

const allItemsDeep = (items: WorkshopItem[]): WorkshopItem[] =>
  items.flatMap((item) => [item, ...allItemsDeep(item.children ?? [])]);

const allPlanItems = (data: WorkshopData): WorkshopItem[] => [
  ...allItemsDeep(data.items ?? []),
  ...(data.days ?? []).flatMap((day) => allItemsDeep(day.items ?? [])),
];

/** How many items (all days, all levels) carry material, e.g. while it is switched off. */
export const countItemsWithMaterial = (data: WorkshopData): number => allPlanItems(data).filter(hasMaterial).length;

/** Removes the field and its values from every item of every day (one undo step for the caller). */
export const removeField = (data: WorkshopData, id: string): WorkshopData => {
  const fields = getPlanFields(data);
  if (!fields.some((field) => field.id === id)) return data;
  return mapPlanItems(withFields(data, fields.filter((field) => field.id !== id)), (item) => {
    if (!item.fieldValues || !(id in item.fieldValues)) return item;
    const { [id]: _removed, ...rest } = item.fieldValues;
    return withFieldValues(item, rest);
  });
};

// ── Visibility (who may read a field) ───────────────────────────────────────
// Mirrors api/_lib/field_visibility.php: the server enforces these rules; the
// client uses them for the owner's controls, the lock badges, the hints before
// an edit the server would refuse, snapshot links and the fake API.

/** Most person / team ids in one `visibleTo` (as the JSON schema allows). */
export const MAX_VISIBLE_PERSON_IDS = 500;
export const MAX_VISIBLE_TEAM_IDS = 200;

/** The persons an account stands for in a plan, and their teams. */
export interface FieldAudience {
  personIds: ReadonlySet<string>;
  teamIds: ReadonlySet<string>;
}

/** Anonymous readers (public link, Ablauf-Link, snapshot links): they see no restricted field. */
export const PUBLIC_AUDIENCE: FieldAudience = { personIds: new Set(), teamIds: new Set() };

/** A restricted field: it has `visibleTo` (also a malformed one, which nobody but the owner sees). */
export const isRestrictedField = (field: Pick<PlanField, 'visibleTo'>): boolean =>
  (field as { visibleTo?: unknown }).visibleTo !== undefined;

/** The plan has at least one restricted field. */
export const hasRestrictedFields = (data: { fields?: PlanField[] | null }): boolean => getPlanFields(data).some(isRestrictedField);

/** The id lists of `visibleTo`, or null when it is malformed (only `personIds`/`teamIds`, lists of strings). */
const visibilityLists = (visibleTo: unknown): { personIds: string[]; teamIds: string[] } | null => {
  if (!isRecord(visibleTo)) return null;
  const lists = { personIds: [] as string[], teamIds: [] as string[] };
  for (const [key, ids] of Object.entries(visibleTo)) {
    if ((key !== 'personIds' && key !== 'teamIds') || !Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) return null;
    lists[key] = ids as string[];
  }
  return lists;
};

/** A unique, non-empty id list, capped. */
const idList = (ids: string[], max: number): string[] => [...new Set(ids.filter((id) => id.length > 0))].slice(0, max);

/**
 * `visibleTo` in its stored form: unique non-empty ids, capped, empty lists
 * left out. A malformed value becomes `{}` (the owner only) – never "everyone".
 */
export const normalizeFieldVisibility = (visibleTo: unknown): FieldVisibility => {
  const lists = visibilityLists(visibleTo);
  if (!lists) return {};
  const personIds = idList(lists.personIds, MAX_VISIBLE_PERSON_IDS);
  const teamIds = idList(lists.teamIds, MAX_VISIBLE_TEAM_IDS);
  return { ...(personIds.length > 0 && { personIds }), ...(teamIds.length > 0 && { teamIds }) };
};

/** Comparable form (sorted, unique, empty lists dropped); null = not restricted. Like field_visibility_canonical(). */
const canonicalVisibility = (field: Pick<PlanField, 'visibleTo'>): string | null => {
  if (!isRestrictedField(field)) return null;
  const lists = visibilityLists(field.visibleTo);
  if (!lists) return `raw:${JSON.stringify(field.visibleTo)}`;
  const sorted = (ids: string[]) => [...new Set(ids)].sort();
  return JSON.stringify({
    ...(lists.personIds.length > 0 && { personIds: sorted(lists.personIds) }),
    ...(lists.teamIds.length > 0 && { teamIds: sorted(lists.teamIds) }),
  });
};

/** Both fields are visible to the same persons and teams (or both unrestricted). */
export const sameFieldVisibility = (a: Pick<PlanField, 'visibleTo'>, b: Pick<PlanField, 'visibleTo'>): boolean =>
  canonicalVisibility(a) === canonicalVisibility(b);

const isAccount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2_147_483_647;

/** What an account stands for in the plan: every person linked to it and their teams (null = anonymous). */
export const audienceForUser = (data: { persons?: Person[] | null }, userId: number | null): FieldAudience => {
  if (userId === null) return PUBLIC_AUDIENCE;
  const personIds = new Set<string>();
  const teamIds = new Set<string>();
  for (const person of Array.isArray(data.persons) ? data.persons : []) {
    if (!isRecord(person) || person.userId !== userId || typeof person.id !== 'string') continue;
    personIds.add(person.id);
    if (typeof person.teamId === 'string') teamIds.add(person.teamId);
  }
  return { personIds, teamIds };
};

/**
 * Whether the audience may read the field (do not ask for the owner: the
 * owner reads everything). Unrestricted: yes. Malformed: no (fail closed).
 */
export const isFieldVisibleTo = (field: Pick<PlanField, 'visibleTo'>, audience: FieldAudience): boolean => {
  if (!isRestrictedField(field)) return true;
  const lists = visibilityLists(field.visibleTo);
  if (!lists) return false;
  return lists.personIds.some((id) => audience.personIds.has(id)) || lists.teamIds.some((id) => audience.teamIds.has(id));
};

/**
 * The plan as this audience may read it, like the server's
 * session_data_redact(): fields it may not read are removed with their
 * values on every item of every day (also definitions sharing an id with a
 * hidden one, and values of unknown fields – fail closed); visible restricted
 * fields keep `visibleTo`. Unchanged (same object) without restricted fields.
 */
export const redactPlanFields = <T extends WorkshopData>(data: T, audience: FieldAudience): T => {
  const fields = getPlanFields(data);
  if (!fields.some(isRestrictedField)) return data;
  const hiddenIds = new Set(fields.filter((field) => !isFieldVisibleTo(field, audience)).map((field) => field.id));
  const kept = fields.filter((field) => isFieldVisibleTo(field, audience) && !hiddenIds.has(field.id));
  const visible = new Set(kept.map((field) => field.id));
  return mapPlanItems(withFields(data, kept), (item) => {
    if (item.fieldValues === undefined) return item;
    const values = isRecord(item.fieldValues)
      ? Object.fromEntries(Object.entries(item.fieldValues).filter(([id]) => visible.has(id)))
      : {};
    return withFieldValues(item, values);
  }) as T;
};

/** How many fields of the plan this audience cannot read. */
export const countHiddenFields = (data: { fields?: PlanField[] | null }, audience: FieldAudience): number => {
  const fields = getPlanFields(data);
  const hiddenIds = new Set(fields.filter((field) => !isFieldVisibleTo(field, audience)).map((field) => field.id));
  return fields.filter((field) => hiddenIds.has(field.id)).length;
};

/** The accounts (other than the owner) that can read a restricted field, through persons[].userId and teams. */
export const fieldReaderAccounts = (
  data: { persons?: Person[] | null },
  field: Pick<PlanField, 'visibleTo'>,
  ownerId: number | null,
): Set<number> => {
  const accounts = new Set<number>();
  for (const person of Array.isArray(data.persons) ? data.persons : []) {
    if (isRecord(person) && isAccount(person.userId) && person.userId !== ownerId && !accounts.has(person.userId)
      && isFieldVisibleTo(field, audienceForUser(data, person.userId))) {
      accounts.add(person.userId);
    }
  }
  return accounts;
};

/**
 * Why the server would refuse `after` from someone who is not the owner, as
 * far as the fields in `before` (what this person can see) tell; null = fine.
 * Mirrors session_visibility_violation(): `added`/`changed` = a restriction
 * appears, disappears or changes; `widened` = a restricted field becomes
 * readable for another account (e.g. a linked person moves into a listed
 * team). `hiddenAudiences` (SessionInfo.hiddenFieldAudiences) adds the fields
 * this person cannot see, which the server checks as well.
 */
export const visibilityViolation = (
  before: Pick<WorkshopData, 'fields' | 'persons'>,
  after: Pick<WorkshopData, 'fields' | 'persons'>,
  ownerId: number | null,
  hiddenAudiences: readonly FieldVisibility[] = [],
): 'added' | 'changed' | 'widened' | null => {
  const old = new Map(getPlanFields(before).map((field) => [field.id, field]));
  const kept: Array<[Pick<PlanField, 'visibleTo'>, Pick<PlanField, 'visibleTo'>]> = [];
  for (const field of getPlanFields(after)) {
    const previous = old.get(field.id);
    if (!previous) {
      if (isRestrictedField(field)) return 'added';
      continue;
    }
    if (!sameFieldVisibility(previous, field)) return 'changed';
    if (isRestrictedField(field)) kept.push([previous, field]);
  }
  // Hidden fields cannot be edited by this person: each stays as it is, only its readers may change.
  for (const visibleTo of hiddenAudiences) kept.push([{ visibleTo }, { visibleTo }]);
  for (const [previous, field] of kept) {
    const readersBefore = fieldReaderAccounts(before, previous, ownerId);
    for (const account of fieldReaderAccounts(after, field, ownerId)) {
      if (!readersBefore.has(account)) return 'widened';
    }
  }
  return null;
};

/**
 * Why the server would refuse moving a person into `teamId` (null: out of its
 * team) from someone who is not the owner, or null: the one check behind the
 * person form's team choice and dropping a person onto a team. Fields hidden
 * from this person count too (`hiddenAudiences`).
 */
export const personTeamViolation = (
  data: Pick<WorkshopData, 'fields' | 'persons'>,
  personId: string,
  teamId: string | null,
  ownerId: number | null,
  hiddenAudiences: readonly FieldVisibility[] = [],
): 'added' | 'changed' | 'widened' | null => {
  const persons = Array.isArray(data.persons) ? data.persons : [];
  const after = persons.map((candidate) => {
    if (candidate.id !== personId) return candidate;
    const { teamId: _teamId, ...rest } = candidate;
    return teamId ? { ...rest, teamId } : rest;
  });
  return visibilityViolation({ fields: data.fields, persons }, { fields: data.fields, persons: after }, ownerId, hiddenAudiences);
};

/**
 * Who may read a restricted field, for the lock badge and the owner's list:
 * the names of the listed teams and persons that still exist (teams first,
 * plan order). Empty = only the owner.
 */
export const fieldAudienceNames = (
  field: Pick<PlanField, 'visibleTo'>,
  persons: Pick<Person, 'id' | 'name'>[],
  teams: Pick<Team, 'id' | 'name'>[],
): string[] => {
  const lists = visibilityLists(field.visibleTo);
  if (!lists) return [];
  const personIds = new Set(lists.personIds);
  const teamIds = new Set(lists.teamIds);
  return [
    ...teams.filter((team) => teamIds.has(team.id)).map((team) => team.name),
    ...persons.filter((person) => personIds.has(person.id)).map((person) => person.name),
  ];
};

// ── Attachments ───────────────────────────────────────────────────────────────

const stripOwnAttachments = (item: WorkshopItem): WorkshopItem => {
  if (!item.fieldValues || !Object.values(item.fieldValues).some(isAttachmentLike)) return item;
  return withFieldValues(
    item,
    Object.fromEntries(Object.entries(item.fieldValues).filter(([, value]) => !isAttachmentLike(value))),
  );
};

/** The item (and its children) without file values: for the library, which has no files. */
export const stripItemAttachments = (item: WorkshopItem): WorkshopItem => {
  const stripped = stripOwnAttachments(item);
  return stripped.children ? { ...stripped, children: stripped.children.map(stripItemAttachments) } : stripped;
};

/** The plan without file values: for templates, JSON imports and copies that do not take the files along. */
export const stripAttachmentValues = (data: WorkshopData): WorkshopData =>
  hasAttachmentValues(data) ? mapPlanItems(data, stripOwnAttachments) : data;

/** IDs of the files the plan refers to, in order of appearance. */
export const collectAttachmentIds = (data: WorkshopData): string[] => {
  const ids = new Set<string>();
  for (const item of allPlanItems(data)) {
    for (const value of Object.values(item.fieldValues ?? {})) {
      if (!Array.isArray(value)) continue;
      for (const entry of value) {
        if (isRecord(entry) && typeof entry.attachmentId === 'string') ids.add(entry.attachmentId);
      }
    }
  }
  return [...ids];
};

export const hasAttachmentValues = (data: WorkshopData): boolean =>
  allPlanItems(data).some((item) => Object.values(item.fieldValues ?? {}).some(isAttachmentLike));

// ── Import and library ────────────────────────────────────────────────────────

/** A value of `field` from untrusted input: coerced to its shape and limits, or undefined. */
export const sanitizeFieldValue = (field: PlanField, value: unknown): FieldValue | undefined => {
  switch (field.type) {
    case 'text':
    case 'longtext': {
      if (typeof value !== 'string' || value === '') return undefined;
      return value.slice(0, field.type === 'text' ? MAX_TEXT_LENGTH : MAX_LONGTEXT_LENGTH);
    }
    case 'link': {
      if (!Array.isArray(value)) return undefined;
      const links = value
        .filter(isLinkValue)
        .map(normalizeLinkValue)
        .filter((link): link is LinkValue => link !== null)
        .slice(0, MAX_LINKS);
      return links.length > 0 ? links : undefined;
    }
    case 'file': {
      if (!Array.isArray(value)) return undefined;
      const files = value
        .filter(isAttachmentRef)
        .map(({ attachmentId, name, size, mime }) => ({ attachmentId, name, size, mime }))
        .slice(0, MAX_FILES);
      return files.length > 0 ? files : undefined;
    }
    default:
      return undefined;
  }
};

/**
 * Cleans the fields and values of an imported plan (the shapes of `fields`
 * and `fieldValues` are checked before): names clamped, unknown widths
 * dropped, values of unknown fields dropped, values coerced to their field's
 * type and limits, the settings of notes and material reduced to what they
 * may hold ({@link sanitizeBuiltinFields}). File values are dropped unless
 * `keepAttachments` (a JSON file cannot carry files).
 */
export const sanitizePlanFields = (
  data: WorkshopData,
  { keepAttachments = false }: { keepAttachments?: boolean } = {},
): WorkshopData => {
  const fields = getPlanFields(data).map((field): PlanField => ({
    id: field.id,
    name: clampFieldName(field.name) || field.id,
    type: field.type,
    ...(isFieldWidth(field.width) && { width: field.width }),
    // Fail closed: a malformed restriction becomes "the owner only", never "everyone".
    ...(isRestrictedField(field) && { visibleTo: normalizeFieldVisibility(field.visibleTo) }),
  }));
  const byId = new Map(fields.map((field) => [field.id, field]));
  const cleaned = withBuiltinFields(withFields(data, fields), sanitizeBuiltinFields(data.builtinFields));
  return mapPlanItems(cleaned, (item) => {
    if (item.fieldValues === undefined) return item;
    const values: Record<string, FieldValue> = {};
    if (isRecord(item.fieldValues)) {
      for (const [id, raw] of Object.entries(item.fieldValues)) {
        const field = byId.get(id);
        if (!field || (field.type === 'file' && !keepAttachments)) continue;
        const value = sanitizeFieldValue(field, raw);
        if (value !== undefined) values[id] = value;
      }
    }
    return withFieldValues(item, values);
  });
};

/**
 * The item (and its children) for a plan with these fields: keeps the values
 * of fields that exist there with a compatible type, never files (they belong
 * to the session the entry came from). For library entries.
 */
export const filterFieldValuesForPlan = (item: WorkshopItem, fields: PlanField[]): WorkshopItem => {
  let next = item;
  if (item.fieldValues) {
    const values: Record<string, FieldValue> = {};
    for (const field of fields) {
      if (field.type === 'file') continue;
      const value = getFieldValue(item, field);
      if (value !== undefined && hasFieldValue(value)) values[field.id] = value;
    }
    next = withFieldValues(item, values);
  }
  return next.children ? { ...next, children: next.children.map((child) => filterFieldValuesForPlan(child, fields)) } : next;
};

// ── Export ────────────────────────────────────────────────────────────────────

/** A value as one CSV cell: text as is, links as "label (url)" joined with "; ", file names joined with ", ". */
export const formatFieldValueForCsv = (field: PlanField, value: FieldValue | undefined): string => {
  if (value === undefined || !matchesFieldType(field.type, value)) return '';
  if (typeof value === 'string') return value;
  if (field.type === 'link') {
    return (value as LinkValue[]).map((link) => (link.label?.trim() ? `${link.label.trim()} (${link.url})` : link.url)).join('; ');
  }
  return (value as AttachmentRef[]).map((file) => file.name).join(', ');
};
