/**
 * libraryApi — the personal library (block templates and session templates)
 * as one JSON document stored per person via `GET/PUT /api/me/library`.
 *
 * Document shape (`library` of the API, ≤ 1 MB):
 *   { v: 1, seededLocale: 'de' | 'en' | null, defaultsVersion?: number,
 *     blocks: BlockTemplate[], templates: WorkshopTemplate[] }
 *
 * The server stores `null` until the first save; the client then seeds the
 * built-in defaults (`public/data/defaultLibrary(.en).json`) in the current
 * language. When the built-in entries change, `DEFAULTS_VERSION` goes up and
 * a stored library of an older version is migrated once on load
 * ({@link migrateDefaults}): built-in entries the person left unchanged are
 * replaced, their own and changed entries stay. All list helpers here are
 * pure: they return a new document and the unchanged input when nothing
 * changes. State, optimistic updates and the write queue live in
 * `src/contexts/LibraryContext.tsx`.
 */
import i18next from 'i18next';
import { toast } from 'sonner';
import { ApiError } from '@/lib/api/client';
import { getLibrary, putLibrary } from '@/lib/api/me';
import type { Locale } from '@/lib/i18n';
import type { WorkshopData, WorkshopItem } from '@/types/workshop';
import { upgradeLibraryItem, upgradePlanData } from '@/lib/plan-upgrade';

export interface BlockTemplate {
  id: string;
  name: string;
  createdAt: string;
  item: WorkshopItem;
  isDefault?: boolean;
}

export interface WorkshopTemplate {
  id: string;
  name: string;
  createdAt: string;
  data: WorkshopData;
  isDefault?: boolean;
}

/** A deleted library entry and its position, for putting it back (undo). */
export interface DeletedEntry<T> {
  entry: T;
  index: number;
}

export interface LibraryDocument {
  v: 1;
  /** Language of the built-in entries the library was seeded with; null if not seeded. */
  seededLocale: Locale | null;
  /** Version of the built-in entries the library is up to date with; absent = 1. */
  defaultsVersion?: number;
  blocks: BlockTemplate[];
  templates: WorkshopTemplate[];
}

export type LibraryKind = 'blocks' | 'templates';

export const EMPTY_LIBRARY: LibraryDocument = { v: 1, seededLocale: null, blocks: [], templates: [] };

/** Path of the built-in library per language. */
export const DEFAULT_LIBRARY_PATHS: Record<Locale, string> = {
  de: '/data/defaultLibrary.json',
  en: '/data/defaultLibrary.en.json',
};

/**
 * Version of the built-in entries in {@link DEFAULT_LIBRARY_PATHS}. Raise it
 * whenever they change, and keep the previous files to recognise unchanged
 * entries (see {@link LEGACY_DEFAULT_LIBRARY_PATHS}).
 * 2: categories and entries for assemblies (Antrag, Wahl, Abstimmung …).
 * 3: without the built-in „Material“; templates start with „Notizen“ and
 *    „Regie“ side by side, like a new session (wave 6).
 */
export const DEFAULTS_VERSION = 3;

/**
 * The built-in libraries of the older versions (1: workshop categories,
 * 2: assemblies with material), every language. Only read by
 * {@link migrateDefaults} to tell unchanged built-in entries apart.
 */
export const LEGACY_DEFAULT_LIBRARY_PATHS: readonly string[] = [
  '/data/defaultLibrary.v1.json',
  '/data/defaultLibrary.v1.en.json',
  '/data/defaultLibrary.v2.json',
  '/data/defaultLibrary.v2.en.json',
];

// ── Validation ───────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

const toBlock = (raw: unknown, fallbackDate: string): BlockTemplate | null => {
  if (!isRecord(raw) || !nonEmptyString(raw.id) || typeof raw.name !== 'string') return null;
  if (!isRecord(raw.item) || typeof raw.item.type !== 'string') return null;
  return {
    id: raw.id,
    name: raw.name,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : fallbackDate,
    // Entries saved before wave 6 may carry material: it moves into fieldValues["material-field"].
    item: upgradeLibraryItem(raw.item) as unknown as WorkshopItem,
    ...(raw.isDefault === true ? { isDefault: true } : {}),
  };
};

const toTemplate = (raw: unknown, fallbackDate: string): WorkshopTemplate | null => {
  if (!isRecord(raw) || !nonEmptyString(raw.id) || typeof raw.name !== 'string') return null;
  if (!isRecord(raw.data) || !Array.isArray(raw.data.items)) return null;
  return {
    id: raw.id,
    name: raw.name,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : fallbackDate,
    data: upgradePlanData(raw.data) as unknown as WorkshopData,
    ...(raw.isDefault === true ? { isDefault: true } : {}),
  };
};

const uniqueById = <T extends { id: string }>(entries: T[]): T[] => {
  const seen = new Set<string>();
  return entries.filter((entry) => (seen.has(entry.id) ? false : (seen.add(entry.id), true)));
};

/**
 * Turns stored or imported JSON into a valid document: invalid entries are
 * dropped, missing `createdAt` filled in, duplicate IDs removed. Accepts the
 * document itself or just `{ blocks, templates }`; null for anything else.
 */
export const normalizeLibrary = (raw: unknown, now: string = new Date().toISOString()): LibraryDocument | null => {
  if (!isRecord(raw)) return null;
  const blocks = Array.isArray(raw.blocks) ? raw.blocks : [];
  const templates = Array.isArray(raw.templates) ? raw.templates : [];
  if (!Array.isArray(raw.blocks) && !Array.isArray(raw.templates)) return null;
  return {
    v: 1,
    seededLocale: raw.seededLocale === 'de' || raw.seededLocale === 'en' ? raw.seededLocale : null,
    ...(Number.isInteger(raw.defaultsVersion) && (raw.defaultsVersion as number) >= 1
      ? { defaultsVersion: raw.defaultsVersion as number }
      : {}),
    blocks: uniqueById(blocks.map((entry) => toBlock(entry, now)).filter((entry): entry is BlockTemplate => entry !== null)),
    templates: uniqueById(templates.map((entry) => toTemplate(entry, now)).filter((entry): entry is WorkshopTemplate => entry !== null)),
  };
};

// ── Pure list operations ─────────────────────────────────────────────────────

/** Takes the entry with this ID out of the list; null when there is none. */
export const takeOut = <T extends { id: string }>(list: readonly T[], id: string): { list: T[]; deleted: DeletedEntry<T> } | null => {
  const index = list.findIndex((entry) => entry.id === id);
  if (index === -1) return null;
  return { list: [...list.slice(0, index), ...list.slice(index + 1)], deleted: { entry: list[index], index } };
};

/** Puts a deleted entry back at its old position, unless it is there again already (then null). */
export const putBack = <T extends { id: string }>(list: readonly T[], { entry, index }: DeletedEntry<T>): T[] | null => {
  if (list.some((existing) => existing.id === entry.id)) return null;
  const position = Math.min(index, list.length);
  return [...list.slice(0, position), entry, ...list.slice(position)];
};

/** Appends entries (no-op for an empty list). */
export const appendEntries = <K extends LibraryKind>(
  doc: LibraryDocument,
  kind: K,
  entries: LibraryDocument[K],
): LibraryDocument => (entries.length === 0 ? doc : { ...doc, [kind]: [...doc[kind], ...entries] });

/** Removes an entry; unchanged document when the ID is unknown. */
export const removeEntry = (doc: LibraryDocument, kind: LibraryKind, id: string): LibraryDocument => {
  const result = takeOut<{ id: string }>(doc[kind], id);
  return result ? { ...doc, [kind]: result.list } : doc;
};

/** Restores a deleted entry at its position; unchanged document when it exists again. */
export const restoreEntry = <K extends LibraryKind>(
  doc: LibraryDocument,
  kind: K,
  deleted: DeletedEntry<LibraryDocument[K][number]>,
): LibraryDocument => {
  const list = putBack<{ id: string }>(doc[kind], deleted);
  return list ? { ...doc, [kind]: list } : doc;
};

/** Renames an entry; unchanged document when the ID is unknown or the name is the same. */
export const renameEntry = (doc: LibraryDocument, kind: LibraryKind, id: string, name: string): LibraryDocument => {
  const index = doc[kind].findIndex((entry) => entry.id === id);
  if (index === -1 || doc[kind][index].name === name) return doc;
  const list = [...doc[kind]] as Array<BlockTemplate | WorkshopTemplate>;
  list[index] = { ...list[index], name };
  return { ...doc, [kind]: list };
};

/** Adds the entries of `extra` whose IDs are not in `base` yet. */
export const mergeLibraries = (base: LibraryDocument, extra: Pick<LibraryDocument, 'blocks' | 'templates'>): LibraryDocument => {
  const blockIds = new Set(base.blocks.map((entry) => entry.id));
  const templateIds = new Set(base.templates.map((entry) => entry.id));
  const withBlocks = appendEntries(base, 'blocks', extra.blocks.filter((entry) => !blockIds.has(entry.id)));
  return appendEntries(withBlocks, 'templates', extra.templates.filter((entry) => !templateIds.has(entry.id)));
};

/** Number of entries in `after` that were not in `before` (by ID). */
export const countAdded = (before: LibraryDocument, after: LibraryDocument): number => {
  const known = new Set([...before.blocks, ...before.templates].map((entry) => entry.id));
  return [...after.blocks, ...after.templates].filter((entry) => !known.has(entry.id)).length;
};

// ── Server and defaults ──────────────────────────────────────────────────────

/** `GET /api/me/library`, normalised. `library` is null while the person never saved one. */
export const fetchLibrary = async (): Promise<{ library: LibraryDocument | null; updatedAt: string | null }> => {
  const response = await getLibrary();
  return { library: response.library === null ? null : normalizeLibrary(response.library) ?? EMPTY_LIBRARY, updatedAt: response.updatedAt };
};

/** `PUT /api/me/library` (whole document, ≤ 1 MB, else 413). Returns `updatedAt`. */
export const storeLibrary = (library: LibraryDocument): Promise<string> => putLibrary(library);

const loadLibraryFile = async (path: string): Promise<LibraryDocument> => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Default library: HTTP ${response.status}`);
  const library = normalizeLibrary(await response.json());
  if (!library) throw new Error('Default library: invalid file');
  return library;
};

/** The built-in library in a language, with `createdAt` set. Rejects when it cannot be loaded. */
export const loadDefaultLibrary = async (locale: Locale): Promise<LibraryDocument> => ({
  ...(await loadLibraryFile(DEFAULT_LIBRARY_PATHS[locale])),
  seededLocale: locale,
  defaultsVersion: DEFAULTS_VERSION,
});

// ── Migration of the built-in entries ───────────────────────────────────────

/** IDs of the built-in entries of versions 1 and 2 (`default-block-1`, `default-template-v2-2` …). */
const LEGACY_DEFAULT_ID = /^default-(block|template)-(v2-)?\d+$/;

/**
 * True when the library may still hold built-in entries of an older version,
 * i.e. it is older and has entries with their IDs (decided without loading
 * anything; a library without such entries needs no migration).
 */
export const needsDefaultsMigration = (library: LibraryDocument): boolean =>
  (library.defaultsVersion ?? 1) < DEFAULTS_VERSION &&
  [...library.blocks, ...library.templates].some((entry) => LEGACY_DEFAULT_ID.test(entry.id));

/** Deep equality of JSON values; key order does not matter. */
const sameJson = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => sameJson(value, b[i]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameJson(a[key], b[key]));
};

/** The content that makes an entry what it is (`createdAt` and `isDefault` do not count). */
const entryContent = (entry: BlockTemplate | WorkshopTemplate): unknown =>
  'item' in entry ? { name: entry.name, item: entry.item } : { name: entry.name, data: entry.data };

/**
 * Replaces unchanged built-in entries in one list: all entries that equal an
 * entry with the same ID in one of the `legacy` lists are removed, and the
 * `current` built-in entries (those whose IDs are not taken) take the place
 * of the first one. Lists without unchanged built-in entries stay as they are,
 * so a person who deleted or changed all of them gets no new ones.
 */
const replaceUnchanged = <T extends BlockTemplate | WorkshopTemplate>(list: T[], legacy: T[][], current: T[]): T[] => {
  const isUnchanged = (entry: T) =>
    legacy.some((entries) =>
      entries.some((old) => old.id === entry.id && sameJson(entryContent(old), entryContent(entry))));
  const first = list.findIndex(isUnchanged);
  if (first === -1) return list;
  const kept = list.filter((entry) => !isUnchanged(entry));
  const keptIds = new Set(kept.map((entry) => entry.id));
  const insertAt = list.slice(0, first).filter((entry) => !isUnchanged(entry)).length;
  return [...kept.slice(0, insertAt), ...current.filter((entry) => !keptIds.has(entry.id)), ...kept.slice(insertAt)];
};

/**
 * The library brought up to {@link DEFAULTS_VERSION} (pure): built-in entries
 * that are still unchanged from one of the `legacy` libraries (any language)
 * are replaced by the entries of `defaults`; entries of the person and changed
 * built-in entries stay.
 */
export const replaceLegacyDefaults = (
  library: LibraryDocument,
  legacy: LibraryDocument[],
  defaults: LibraryDocument,
): LibraryDocument => ({
  ...library,
  defaultsVersion: DEFAULTS_VERSION,
  blocks: replaceUnchanged(library.blocks, legacy.map((doc) => doc.blocks), defaults.blocks),
  templates: replaceUnchanged(library.templates, legacy.map((doc) => doc.templates), defaults.templates),
});

/**
 * Loads the files {@link replaceLegacyDefaults} needs and migrates the library;
 * the new built-in entries come in the language it was seeded with
 * (`fallbackLocale` when unknown). Rejects when a file cannot be loaded.
 */
export const migrateDefaults = async (library: LibraryDocument, fallbackLocale: Locale): Promise<LibraryDocument> => {
  const locale = library.seededLocale ?? fallbackLocale;
  const [defaults, ...legacy] = await Promise.all([
    loadDefaultLibrary(locale),
    ...LEGACY_DEFAULT_LIBRARY_PATHS.map(loadLibraryFile),
  ]);
  return replaceLegacyDefaults(library, legacy, defaults);
};

/**
 * Message for a failed library change (a full library is named as such);
 * null for 401, where the login page takes over.
 */
export const libraryErrorMessage = (error: unknown): string | null => {
  if (error instanceof ApiError && error.status === 401) return null;
  const full = error instanceof ApiError && error.status === 413;
  return i18next.t(full ? 'account:library.full' : 'account:library.saveFailed');
};

/** Shows {@link libraryErrorMessage} as error toast (use as `.catch(reportLibraryError)`). */
export const reportLibraryError = (error: unknown): void => {
  const message = libraryErrorMessage(error);
  if (message) toast.error(message);
};

// ── File export/import ───────────────────────────────────────────────────────

/** File name for a library export. */
export const LIBRARY_EXPORT_FILE_NAME = 'sessionplan-library.json';

/** JSON text for a library export (the document, pretty printed). */
export const serializeLibrary = (library: LibraryDocument): string => JSON.stringify(library, null, 2);

/** Parses an exported library file; null when it is not a library. */
export const parseLibraryFile = (text: string): LibraryDocument | null => {
  try {
    const library = normalizeLibrary(JSON.parse(text));
    return library && (library.blocks.length > 0 || library.templates.length > 0) ? library : null;
  } catch {
    return null;
  }
};
