export interface BlockType {
  id: string;
  name: string;
  color: string;
  /**
   * Minutes a NEW block of this category starts with (whole number 1–1440).
   * Absent = DEFAULT_BLOCK_DURATION (15). Existing blocks are never changed by it.
   * Read it with `getDefaultDuration()` (src/lib/workshopUtils.ts), which ignores invalid values.
   */
  defaultDuration?: number;
}

/** Changes to a category; `defaultDuration: null` removes its default duration. */
export type BlockTypeUpdates = Partial<Omit<BlockType, 'id' | 'defaultDuration'>> & { defaultDuration?: number | null };

export interface Person {
  id: string;
  name: string;
  color: string;
  /** Team the person belongs to (at most one); absent = no team. An unknown ID counts as "no team". */
  teamId?: string;
  /**
   * The account this person stands for (the session's owner or someone it is
   * shared with), set by the person picker; at most one person per account.
   * Name and colour stay the plan's own. Never in public or snapshot links
   * and dropped on JSON import. Accounts without access (any more) show as a
   * plain person. Read it with the helpers in `src/lib/people.ts`.
   */
  userId?: number;
}

/** A team of persons ("Mitwirkende"); persons point to it with `teamId`. */
export interface Team {
  id: string;
  name: string;
  color: string;
}

/**
 * A block, group or breakout. The Ablauf-Link (`/a/:token`) gets items only
 * through the server's allowlist `session_agenda_data()` (api/_lib/agenda.php):
 * a new key that changes computed start times or Live Mode steps
 * (`buildLiveSteps`) must be added there too, or the agenda shows wrong times.
 */
export interface WorkshopItem {
  id: string;
  type: 'block' | 'group' | 'breakout';
  blockTypeId: string | null;
  title: string;
  duration: number;
  durationLocked?: boolean; // For groups: if true, duration is not auto-updated
  fixedStartTime?: string; // Optional fixed absolute start time "HH:MM". If set, block starts at this clock time.
  notes: string;
  personIds?: string[]; // IDs of assigned persons
  lanePersons?: Record<number, string[]>; // For breakouts: persons per lane/room
  laneNames?: Record<number, string>; // For breakouts: custom room names per lane/room; missing or empty shows "Room N"
  children?: WorkshopItem[];
  parallel?: boolean;
  lanes?: number; // For breakout: number of parallel lanes/rooms
  sameInAllBreakouts?: boolean; // For breakout: if true, same content in all lanes
  laneIndex?: number; // For blocks in breakouts: which lane/room they belong to (0-based)
  /**
   * Groups and breakouts only: own colour as `#rrggbb`; absent = the default
   * (violet for groups, pink for breakouts). Never put it into styles unchecked,
   * derive them with `src/lib/theme/containerColor.ts`.
   */
  color?: string;
  /**
   * Values of the plan's own fields (`WorkshopData.fields`), keyed by field ID.
   * Absent while the item has none; empty values are not stored. Read and
   * write them with `src/lib/plan-fields.ts`, which checks the shape per type.
   */
  fieldValues?: Record<string, FieldValue>;
}

/**
 * Changes to one item: the new values, or a function that derives them from
 * the item as it is when the change is applied. Use the function form for
 * changes that finish later (uploads, links added from a popover): it builds
 * on the latest state, so two of them finishing close together keep both.
 */
export type ItemUpdate = Partial<WorkshopItem> | ((item: WorkshopItem) => Partial<WorkshopItem>);

/**
 * Type of an own field: text with formatting (shown as „Text“), links or
 * files. Fixed once created. The former one-line type `text` is upgraded to
 * `longtext` wherever plan data comes in (src/lib/plan-upgrade.ts).
 */
export type FieldType = 'longtext' | 'link' | 'file';

/**
 * Width of a field on the cards: the whole card, half or a third of it. Half
 * and third fields stand side by side on wide cards and below each other on
 * narrow ones (phones, rooms). Absent = automatic: text the whole width,
 * links and files as wide as their content.
 */
export type FieldWidth = 'full' | 'half' | 'third';

/**
 * Who may read a restricted own field besides the session's owner: the
 * accounts linked (`Person.userId`) to one of these persons or to a person of
 * one of these teams. Everyone else – editors included, the public link, the
 * agenda link and snapshot links – never gets the field or its values (the
 * server removes them). `{}` = the owner only. Dangling ids are ignored.
 * Only the owner may add, change or remove it.
 */
export interface FieldVisibility {
  personIds?: string[];
  teamIds?: string[];
}

/** An own field ("Spalte") of a plan: every item of every day can have a value. */
export interface PlanField {
  id: string;
  name: string;
  type: FieldType;
  /** Width on the cards; absent = automatic (never stored as "auto"). */
  width?: FieldWidth;
  /**
   * Restricts who sees the field (see FieldVisibility); absent = everyone
   * who can open the session. Read it with the helpers in `src/lib/plan-fields.ts`.
   */
  visibleTo?: FieldVisibility;
}

/**
 * Settings of the built-in field notes (`WorkshopData.builtinFields`); the
 * former built-in „Material“ is an own field since wave 6 (plan-upgrade.ts).
 * Only non-defaults are stored; an empty object is left out.
 */
export interface BuiltinFieldsSettings {
  /** Notes are always shown; only their width can be chosen. */
  notes?: { width?: FieldWidth };
}

/** A link value; only http(s) URLs. Shown as `label`, else the host name. */
export interface LinkValue {
  url: string;
  label?: string;
}

/**
 * A file stored with the session (`/api/sessions/{id}/attachments`). Exactly
 * what the server returns on upload; it finds the references by `attachmentId`.
 */
export interface AttachmentRef {
  attachmentId: string;
  name: string;
  size: number;
  mime: string;
}

/** longtext → string, link → LinkValue[], file → AttachmentRef[]. */
export type FieldValue = string | LinkValue[] | AttachmentRef[];

/** Most own fields per plan. */
export const MAX_FIELDS = 20;

/**
 * Layout of the session in the planner (`WorkshopData.layout`), the same for
 * everyone who views it. Only non-defaults are stored; absent = defaults.
 */
export interface PlanLayout {
  /**
   * „Breite Ansicht“: blocks use almost the whole window width on large
   * screens (from 1024 px). Stored only when on.
   */
  wide?: true;
}

export interface WorkshopMetadata {
  title: string;
  description: string;
  date: string | null;
  startTime: string | null;
  targetDuration?: number; // Target duration in minutes
  durationLocked?: boolean; // If true, target duration is set
  lastModified?: string;
}

/**
 * One day of a multi-day plan. `days[0]` describes the root day: it carries
 * only `id` and `title`, while its items, description, date, start time and
 * target live in the regular `items` / `workshop` fields. `days[1..]` carry their own values.
 * Only `src/lib/workshop-days.ts` should rely on this convention.
 */
export interface WorkshopDay {
  id: string;
  title?: string;
  description?: string;
  date?: string | null;
  startTime?: string | null;
  targetDuration?: number;
  durationLocked?: boolean;
  items?: WorkshopItem[];
}

export interface WorkshopData {
  version: string;
  workshop: WorkshopMetadata;
  blockTypes: BlockType[];
  persons: Person[];
  /**
   * Optional teams that group `persons` (plan-wide, like persons). Absent while
   * a plan has no teams, so older plans and links stay byte-identical; read it
   * with `getTeams()` from `src/lib/people.ts`.
   */
  teams?: Team[];
  /**
   * Optional own fields shown next to the notes on every item of every day
   * (plan-wide, like persons). Absent while a plan has none; read it with
   * `getPlanFields()` from `src/lib/plan-fields.ts`.
   */
  fields?: PlanField[];
  /**
   * Optional settings of the notes (width). Absent = automatic width. Read it
   * with `getBuiltinFieldWidth()` from `src/lib/plan-fields.ts`.
   */
  builtinFields?: BuiltinFieldsSettings;
  /**
   * Optional layout settings of the session (plan-wide, not per day), e.g.
   * `{ wide: true }` for „Breite Ansicht“. Absent = normal layout. Read it
   * with `isWideView()` from `src/lib/plan-layout.ts`.
   */
  layout?: PlanLayout;
  items: WorkshopItem[];
  /** Optional; absent or a single entry means a regular single-day plan. */
  days?: WorkshopDay[];
}

export const DEFAULT_WORKSHOP_TITLE = 'Neuer Workshop';

export const MAX_DAYS = 14;

/**
 * Categories of a new plan, in sidebar order (digit shortcuts 1–8). Names are
 * stored in German and shown translated while unchanged (see
 * `getBlockTypeName`). Each colour reaches 3:1 against light and dark cards and
 * stays apart from the default group (violet) and breakout (pink) colours.
 * Keep `SP_DEFAULT_BLOCK_TYPES` in `api/_lib/models.php` and `emptySessionData` in
 * `src/test/fake-api.ts` in sync (checked by `src/test/libraryDefaults.test.ts`).
 */
export const DEFAULT_BLOCK_TYPES: BlockType[] = [
  { id: 'motion', name: 'Antrag', color: '#3B82F6' },
  { id: 'election', name: 'Wahl', color: '#C026D3' },
  { id: 'vote', name: 'Abstimmung', color: '#059669' },
  { id: 'introduction', name: 'Einbringung', color: '#0891B2' },
  { id: 'counter-speech', name: 'Gegenrede', color: '#E11D48' },
  { id: 'break', name: 'Pause', color: '#6B7280' },
  { id: 'staging', name: 'Inszenierung', color: '#D97706' },
  { id: 'instruction', name: 'Anweisung', color: '#C2410C' },
];

export const DEFAULT_PERSONS: Person[] = [];

export const createEmptyWorkshop = (): WorkshopData => ({
  version: '1.0',
  workshop: {
    title: DEFAULT_WORKSHOP_TITLE,
    description: '',
    date: null,
    startTime: null,
    lastModified: new Date().toISOString(),
  },
  blockTypes: [...DEFAULT_BLOCK_TYPES],
  persons: [...DEFAULT_PERSONS],
  items: [],
});

/** Id of the own text field every NEW session starts with („Regie“). */
export const DEFAULT_TEXT_FIELD_ID = 'text-field';
/** Its stored name when the server creates a session (REST, MCP); the client uses `fields:defaults.textFieldName`. */
export const DEFAULT_TEXT_FIELD_NAME = 'Regie';

/**
 * The own text field of a new session and the notes width that goes with it:
 * „Notizen“ and „Regie“ side by side, each half width (adjustable). Keep
 * `SP_DEFAULT_TEXT_FIELD` / `SP_DEFAULT_BUILTIN_FIELDS` in `api/_lib/models.php`
 * and `newSessionData` in `src/test/fake-api.ts` in sync (checked by
 * `src/test/libraryDefaults.test.ts`). Never part of the plan upgrade: existing
 * sessions, imports, copies and user templates do not get them.
 */
export const DEFAULT_TEXT_FIELD: PlanField = { id: DEFAULT_TEXT_FIELD_ID, name: DEFAULT_TEXT_FIELD_NAME, type: 'longtext', width: 'half' };
export const DEFAULT_BUILTIN_FIELDS: BuiltinFieldsSettings = { notes: { width: 'half' } };

/**
 * A new session as „Neue Session“ creates it: the empty plan plus the default
 * text fields. `createEmptyWorkshop()` stays bare (loading placeholder, tests).
 */
export const createNewSessionPlan = (textFieldName: string = DEFAULT_TEXT_FIELD_NAME): WorkshopData => ({
  ...createEmptyWorkshop(),
  fields: [{ ...DEFAULT_TEXT_FIELD, name: textFieldName }],
  builtinFields: { notes: { width: 'half' } },
});

export const generateId = (): string => {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
};
