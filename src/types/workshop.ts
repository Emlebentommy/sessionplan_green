export interface BlockType {
  id: string;
  name: string;
  color: string;
}

export interface Person {
  id: string;
  name: string;
  color: string;
  /** Team the person belongs to (at most one); absent = no team. An unknown ID counts as "no team". */
  teamId?: string;
}

/** A team of persons ("Mitwirkende"); persons point to it with `teamId`. */
export interface Team {
  id: string;
  name: string;
  color: string;
}

export interface WorkshopItem {
  id: string;
  type: 'block' | 'group' | 'breakout';
  blockTypeId: string | null;
  title: string;
  duration: number;
  durationLocked?: boolean; // For groups: if true, duration is not auto-updated
  fixedStartTime?: string; // Optional fixed absolute start time "HH:MM". If set, block starts at this clock time.
  notes: string;
  material: string;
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
 * Keep `empty_session_data()` in `api/_lib/models.php` and `src/test/fake-api.ts` in sync.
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

export const generateId = (): string => {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
};
