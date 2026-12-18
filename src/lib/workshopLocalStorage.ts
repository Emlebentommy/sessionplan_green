/**
 * @file workshopLocalStorage — localStorage/sessionStorage persistence.
 *
 * Storage keys use the `sp:` namespace prefix to avoid collisions.
 * Call `migrateStorageKeys()` once on app startup to migrate pre-v2 keys.
 *
 * Library, templates and planner preferences are stored per person on the
 * server (`src/lib/libraryApi.ts`, `src/lib/userPrefsStore.ts`); this file
 * only keeps device-local UI state and reads what earlier versions left on
 * the device, so it can be taken over once.
 */
import { MAX_DAYS, MAX_FIELDS, WorkshopData, WorkshopDay, WorkshopItem } from '@/types/workshop';
import { isValidDefaultDuration, withoutNegativeDurations } from '@/lib/workshopUtils';
import { isFieldType, sanitizePlanFields } from '@/lib/plan-fields';
import { upgradePlanData } from '@/lib/plan-upgrade';
import { sanitizeLayout } from '@/lib/plan-layout';

// ── Storage keys ──────────────────────────────────────────────────────────────

export const KEYS = {
  /** Local session list of earlier versions (read once by the dashboard import). */
  sessions: 'sp:sessions',
  /** Per-locale workshop templates of earlier versions (now on the server). */
  templates: (locale: string) => `sp:templates:${locale}`,
  /** Per-locale block library of earlier versions (now on the server). */
  lib: (locale: string) => `sp:lib:${locale}`,
  /** Per-locale "default library seeded" flag of earlier versions. */
  libInit: (locale: string) => `sp:lib-init:${locale}`,
  /** Device-local UI state (`plannerPanel`, `plannerToolsCollapsed`; earlier versions also planner preferences and `sidebarCollapsed`). */
  prefs: 'sp:prefs',
  /** Theme preference (`light` / `dark` / `system`), managed by next-themes. */
  theme: 'sp:theme',
  /** Migration guard. */
  migrated: 'sp:_migrated_v1',
} as const;

// ── Storage migration (legacy → sp: keys) ────────────────────────────────────

/**
 * One-time migration from the pre-v2 key scheme to the `sp:` namespace.
 * Safe to call multiple times — skips if the migration guard is already set.
 * Must be called synchronously before `ReactDOM.createRoot()`.
 */
export const migrateStorageKeys = (): void => {
  try {
    // The former auto-save copy of the open session, now covered by `sp:sessions`.
    // Dynamic Link content in it was stored decrypted.
    localStorage.removeItem('sp:temp');

    if (localStorage.getItem(KEYS.migrated)) return;

    for (const locale of ['de', 'en']) {
      const templatesOld = `workshop-templates-${locale}`;
      const libOld = `block-library-${locale}`;
      const libInitOld = `library-initialized-${locale}`;

      const templates = localStorage.getItem(templatesOld);
      if (templates) {
        localStorage.setItem(KEYS.templates(locale), templates);
        localStorage.removeItem(templatesOld);
      }

      const lib = localStorage.getItem(libOld);
      if (lib) {
        localStorage.setItem(KEYS.lib(locale), lib);
        localStorage.removeItem(libOld);
      }

      const libInit = localStorage.getItem(libInitOld);
      if (libInit) {
        localStorage.setItem(KEYS.libInit(locale), libInit);
        localStorage.removeItem(libInitOld);
      }
    }

    // Remove bare (non-locale-suffixed) legacy keys.
    for (const oldKey of ['workshop-templates', 'block-library', 'library-initialized']) {
      localStorage.removeItem(oldKey);
    }

    localStorage.removeItem('temp-current-workshop');

    // Migrate UI prefs (taken over into the account later, see takeLegacyPlannerPrefs).
    // The collapsed sidebar of earlier versions has no successor (the tool panel is remembered anew).
    localStorage.removeItem('sidebarCollapsed');
    const previewOld = localStorage.getItem('showFullPreviewText');
    if (previewOld !== null) {
      localStorage.setItem(KEYS.prefs, JSON.stringify({ showFullPreviewText: previewOld === 'true' }));
      localStorage.removeItem('showFullPreviewText');
    }

    localStorage.setItem(KEYS.migrated, '1');
  } catch (error) {
    console.error('Storage migration failed:', error);
  }
};

// ── Library of earlier versions (device-local) ────────────────────────────────

export type { BlockTemplate, DeletedEntry, WorkshopTemplate } from './libraryApi';

const LOCALES_STORED = ['de', 'en'] as const;

const readJsonArray = (key: string): unknown[] => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

/**
 * Block and session templates that earlier versions kept on this device
 * (both languages, unvalidated). The settings offer to take them over into
 * the account library; see {@link clearLegacyLibrary}.
 */
export const readLegacyLibrary = (): { blocks: unknown[]; templates: unknown[] } => ({
  blocks: LOCALES_STORED.flatMap((locale) => readJsonArray(KEYS.lib(locale))),
  templates: LOCALES_STORED.flatMap((locale) => readJsonArray(KEYS.templates(locale))),
});

/** Removes the device-local library of earlier versions (after taking it over or declining). */
export const clearLegacyLibrary = (): void => {
  for (const locale of LOCALES_STORED) {
    localStorage.removeItem(KEYS.lib(locale));
    localStorage.removeItem(KEYS.templates(locale));
    localStorage.removeItem(KEYS.libInit(locale));
  }
};

// ── Device-local UI state ─────────────────────────────────────────────────────

/** Planner preferences earlier versions stored on the device (now `prefs.planner` in the account). */
export interface LegacyPlannerPrefs {
  showFullPreviewText?: boolean;
  playModeSounds?: boolean;
  timeVisualizationStrip?: boolean;
  keyboardShortcutsEnabled?: boolean;
}

const LEGACY_PLANNER_FIELDS = ['showFullPreviewText', 'playModeSounds', 'timeVisualizationStrip', 'keyboardShortcutsEnabled'] as const;

const readDevicePrefs = (): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEYS.prefs) ?? '{}');
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/**
 * Returns the planner preferences earlier versions stored on this device
 * (null if there are none) and removes them, keeping only device-local state.
 */
export const takeLegacyPlannerPrefs = (): LegacyPlannerPrefs | null => {
  const stored = readDevicePrefs();
  const legacy: LegacyPlannerPrefs = {};
  for (const field of LEGACY_PLANNER_FIELDS) {
    if (typeof stored[field] === 'boolean') legacy[field] = stored[field] as boolean;
  }
  if (!LEGACY_PLANNER_FIELDS.some((field) => field in stored)) return null;
  const rest = Object.fromEntries(Object.entries(stored).filter(([key]) => !(LEGACY_PLANNER_FIELDS as readonly string[]).includes(key)));
  try {
    localStorage.setItem(KEYS.prefs, JSON.stringify(rest));
  } catch {
    // Storage unavailable: the values are adopted again next time, which is harmless.
  }
  return Object.keys(legacy).length > 0 ? legacy : null;
};

/** Device-local keys that earlier versions stored and that are no longer read (dropped on the next write). */
const OBSOLETE_DEVICE_KEYS = ['sidebarCollapsed'] as const;

/** The planner's tool panel that was open last on this device (≥ lg): Hinzufügen, Mitwirkende, Session einrichten. */
export type PlannerPanelPreference = 'add' | 'people' | 'setup';

const isPlannerPanel = (value: unknown): value is PlannerPanelPreference =>
  value === 'add' || value === 'people' || value === 'setup';

/** The tool panel to open on this device (≥ lg), or null for none (default). */
export const getPlannerPanel = (): PlannerPanelPreference | null => {
  const value = readDevicePrefs().plannerPanel;
  return isPlannerPanel(value) ? value : null;
};

/** Writes device preferences; earlier keys go with the write. */
const writeDevicePrefs = (patch: Record<string, unknown>): void => {
  try {
    const prefs: Record<string, unknown> = { ...readDevicePrefs(), ...patch };
    for (const key of OBSOLETE_DEVICE_KEYS) delete prefs[key];
    localStorage.setItem(KEYS.prefs, JSON.stringify(prefs));
  } catch {
    // Storage unavailable: the state is not remembered.
  }
};

/** Remembers the open tool panel on this device (null: none is open). */
export const setPlannerPanel = (panel: PlannerPanelPreference | null): void => writeDevicePrefs({ plannerPanel: panel });

/** The tool bar was collapsed by hand on this device (default: expanded). Never set automatically. */
export const getPlannerToolsCollapsed = (): boolean => readDevicePrefs().plannerToolsCollapsed === true;

export const setPlannerToolsCollapsed = (collapsed: boolean): void => writeDevicePrefs({ plannerToolsCollapsed: collapsed });

// ── Export / Import ───────────────────────────────────────────────────────────

export const exportWorkshopAsJson = (data: WorkshopData): void => {
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${data.workshop.title.replace(/[^a-z0-9]/gi, '_')}_workshop.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

export const importWorkshopFromJson = (file: File): Promise<WorkshopData> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        resolve(parseWorkshopJson(e.target?.result as string));
      } catch {
        reject(new Error('Invalid JSON file'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsText(file);
  });
};

/** Parses JSON pasted from an LLM or read from an imported file. */
export const parseWorkshopJson = (value: string): WorkshopData => {
  let parsed: unknown = JSON.parse(cleanImportedJson(value));

  // Some LLMs return a JSON string containing the actual JSON object.
  if (typeof parsed === 'string') {
    parsed = JSON.parse(cleanImportedJson(parsed));
  }

  // Older files (material, field type "text") are brought into today's format first (plan-upgrade.ts).
  const data = upgradePlanData(normalizeImportedWorkshop(parsed));
  if (!isWorkshopData(data)) {
    throw new Error('Invalid workshop data');
  }
  // Own fields: values fit their field, files are dropped (a JSON file cannot carry them).
  return withoutNegativeDurations(sanitizePlanFields(data));
};

/** Removes the Markdown fence users commonly copy from an LLM response. */
export const cleanImportedJson = (value: string): string => {
  return value
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
};

/** Fills optional fields that are safe to omit in LLM-generated JSON and drops unusable optional values. */
export const normalizeImportedWorkshop = (value: unknown): unknown => {
  if (!isRecord(value)) return value;

  const workshop = isRecord(value.workshop)
    ? {
        ...value.workshop,
        description: value.workshop.description ?? '',
        date: value.workshop.date ?? null,
        startTime: value.workshop.startTime ?? null,
      }
    : value.workshop;

  // `teams: null` / `fields: null` mean none: the key goes, as in plans that never had any.
  // `layout` keeps only what may be stored (`{ wide: true }`); anything else means the default.
  const { teams, fields, layout: rawLayout, ...rest } = value;
  const layout = sanitizeLayout(rawLayout);

  return {
    ...rest,
    ...(teams !== null && teams !== undefined && { teams }),
    ...(fields !== null && fields !== undefined && { fields }),
    ...(layout && { layout }),
    workshop,
    blockTypes: Array.isArray(value.blockTypes) ? value.blockTypes.map(normalizeImportedBlockType) : value.blockTypes,
    persons: Array.isArray(value.persons) ? value.persons.map(normalizeImportedPerson) : value.persons,
    items: Array.isArray(value.items) ? value.items.map(normalizeImportedItem) : value.items,
    ...(Array.isArray(value.days) ? { days: value.days.map(normalizeImportedDay) } : {}),
  };
};

/** Keeps a category's `defaultDuration` only when valid (whole minutes 1–1440). */
const normalizeImportedBlockType = (value: unknown): unknown => {
  if (!isRecord(value) || value.defaultDuration === undefined || isValidDefaultDuration(value.defaultDuration)) return value;
  const { defaultDuration: _defaultDuration, ...blockType } = value;
  return blockType;
};

/**
 * Keeps `teamId` only as a non-empty string (an unknown ID is fine: it counts
 * as "no team"). Always drops `userId`: an imported file may come from another
 * instance, where the account ID means somebody else (re-linking is one click).
 */
const normalizeImportedPerson = (value: unknown): unknown => {
  if (!isRecord(value)) return value;
  const { teamId, userId: _userId, ...person } = value;
  return typeof teamId === 'string' && teamId !== '' ? { ...person, teamId } : person;
};

const normalizeImportedDay = (value: unknown): unknown => {
  if (!isRecord(value) || !Array.isArray(value.items)) return value;

  return { ...value, items: value.items.map(normalizeImportedItem) };
};

const normalizeImportedItem = (value: unknown): unknown => {
  if (!isRecord(value)) return value;

  // A colour is only kept as a hex colour of a group or breakout.
  const { color, ...item } = value;
  const keepColor = typeof color === 'string' && HEX_COLOR.test(color) && value.type !== 'block';

  return {
    ...item,
    ...(keepColor && { color }),
    blockTypeId: value.blockTypeId ?? null,
    notes: value.notes ?? '',
    children: Array.isArray(value.children) ? value.children.map(normalizeImportedItem) : value.children,
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const HEX_COLOR = /^#[\da-f]{6}$/i;

const isTeam = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.id.length > 0 &&
  typeof value.name === 'string' &&
  typeof value.color === 'string';

const isPlanField = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  value.id.length > 0 &&
  typeof value.name === 'string' &&
  isFieldType(value.type);

/** No own fields, or at most MAX_FIELDS valid fields with distinct IDs. */
const hasValidFields = (data: Record<string, unknown>): boolean => {
  if (data.fields === undefined) return true;
  if (!Array.isArray(data.fields) || data.fields.length > MAX_FIELDS || !data.fields.every(isPlanField)) return false;
  const ids = (data.fields as { id: string }[]).map((field) => field.id);
  return new Set(ids).size === ids.length;
};

/** No teams, or a list of valid teams with distinct IDs. */
const hasValidTeams = (data: Record<string, unknown>): boolean => {
  if (data.teams === undefined) return true;
  if (!Array.isArray(data.teams) || !data.teams.every(isTeam)) return false;
  const ids = (data.teams as { id: string }[]).map((team) => team.id);
  return new Set(ids).size === ids.length;
};

const isWorkshopItem = (value: unknown): boolean => {
  if (!isRecord(value)) return false;
  if (
    typeof value.id !== 'string' ||
    (value.type !== 'block' && value.type !== 'group' && value.type !== 'breakout') ||
    (value.blockTypeId !== undefined && value.blockTypeId !== null && typeof value.blockTypeId !== 'string') ||
    typeof value.title !== 'string' ||
    typeof value.duration !== 'number' ||
    (value.notes !== undefined && typeof value.notes !== 'string') ||
    (value.color !== undefined && typeof value.color !== 'string') ||
    // Own field values: an object (each value is checked against its field afterwards).
    (value.fieldValues !== undefined && value.fieldValues !== null &&
      (typeof value.fieldValues !== 'object' || Array.isArray(value.fieldValues)))
  ) {
    return false;
  }

  return value.children === undefined ||
    (Array.isArray(value.children) && value.children.every(isWorkshopItem));
};

const isWorkshopDay = (value: unknown): boolean => {
  if (!isRecord(value)) return false;

  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    (value.title === undefined || typeof value.title === 'string') &&
    (value.description === undefined || typeof value.description === 'string') &&
    (value.date === undefined || value.date === null || typeof value.date === 'string') &&
    (value.startTime === undefined || value.startTime === null || typeof value.startTime === 'string') &&
    (value.targetDuration === undefined || typeof value.targetDuration === 'number') &&
    (value.durationLocked === undefined || typeof value.durationLocked === 'boolean') &&
    (value.items === undefined || (Array.isArray(value.items) && value.items.every(isWorkshopItem)))
  );
};

const collectItemIds = (items: WorkshopItem[]): string[] =>
  items.flatMap((item) => [item.id, ...collectItemIds(item.children ?? [])]);

/** Mirrors the backend rules for `days`, so an import cannot lose or mix up items. */
const hasValidDays = (data: Record<string, unknown>): boolean => {
  if (data.days === undefined) return true;
  if (!Array.isArray(data.days) || data.days.length > MAX_DAYS || !data.days.every(isWorkshopDay)) return false;

  const days = data.days as WorkshopDay[];
  // The first day's items live in `items`; any here would be dropped silently.
  if (days[0]?.items !== undefined) return false;
  if (new Set(days.map((day) => day.id)).size !== days.length) return false;

  const itemIds = [data.items as WorkshopItem[], ...days.map((day) => day.items ?? [])].flatMap(collectItemIds);
  return new Set(itemIds).size === itemIds.length;
};

const isWorkshopData = (value: unknown): value is WorkshopData => {
  if (!isRecord(value) || !isRecord(value.workshop)) return false;

  const metadata = value.workshop;
  return (
    typeof value.version === 'string' &&
    typeof metadata.title === 'string' &&
    typeof metadata.description === 'string' &&
    (metadata.date === null || typeof metadata.date === 'string') &&
    (metadata.startTime === null || typeof metadata.startTime === 'string') &&
    Array.isArray(value.blockTypes) &&
    Array.isArray(value.persons) &&
    hasValidTeams(value) &&
    hasValidFields(value) &&
    Array.isArray(value.items) &&
    value.items.every(isWorkshopItem) &&
    hasValidDays(value)
  );
};
