/**
 * plan-layout — Layout settings of a session (`WorkshopData.layout`).
 *
 * „Breite Ansicht“ (`layout.wide`) lets the timeline use almost the whole
 * window width on large screens (from 1024 px; capped for ultra-wide screens,
 * see `.timeline-column` in `src/index.css`). It is part of the session data,
 * so it applies to everyone who views the session (editors, viewers, the
 * public link, snapshot links) and every editor can switch it. Print, phones,
 * the Ablauf link (agenda) and the presenter view are not affected.
 *
 * Only non-defaults are stored: `{ wide: true }` or no `layout` key at all,
 * so plans that never switched it stay byte-identical. Anything else (a
 * hand-edited `"ja"`, `1`, `false`) reads as off.
 *
 * All functions are pure. Used by: useWorkshop (mutation), WorkshopPlanner,
 * BreakoutCard (room columns), JSON import and snapshot links.
 */
import type { PlanLayout, WorkshopData } from '@/types/workshop';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether the session is shown in „Breite Ansicht“ (only `layout.wide === true` counts). */
export const isWideView = (data: { layout?: unknown }): boolean =>
  isRecord(data.layout) && data.layout.wide === true;

/**
 * The plan with „Breite Ansicht“ on or off. Returns the same object when
 * nothing changes. The layout is always rewritten to what may be stored:
 * on = `{ wide: true }`; off = no `layout` key (it holds nothing else).
 */
export const withWideView = (data: WorkshopData, wide: boolean): WorkshopData => {
  const current: unknown = data.layout;
  const unchanged = wide
    ? isRecord(current) && current.wide === true && Object.keys(current).length === 1
    : current === undefined;
  if (unchanged) return data;
  const { layout: _layout, ...rest } = data;
  return wide ? { ...rest, layout: { wide: true } } : rest;
};

/** Imported or linked plans: keeps only `{ wide: true }`, drops everything else. */
export const sanitizeLayout = (value: unknown): PlanLayout | undefined =>
  isRecord(value) && value.wide === true ? { wide: true } : undefined;

// ── Breakout rooms in „Breite Ansicht“ ───────────────────────────────────────

/** Narrowest room (in rem) when more rooms than usual stand side by side. */
export const MIN_ROOM_REM = 18;
/** From this room width (in rem) a room shows its fields side by side. */
export const WIDE_ROOM_REM = 26;
/** Padding (both sides together) and gap of the rooms grid, in rem (`sm:p-4`, `sm:gap-4`). */
const ROOMS_PADDING_REM = 2;
const ROOMS_GAP_REM = 1;

/** Rooms side by side as usual: 3 rooms share one row, otherwise two columns. */
export const defaultRoomColumns = (lanes: number): number => (lanes === 3 ? 3 : 2);

/**
 * How many rooms stand side by side. Normally {@link defaultRoomColumns}; in
 * „Breite Ansicht“ as many as fit with at least {@link MIN_ROOM_REM} each, with
 * balanced rows (5 rooms where 4 fit: 3 + 2, not 4 + 1). Never fewer than
 * usual and never more than there are rooms. `gridWidthPx` is the measured
 * width of the rooms grid including its padding (0 = not measured yet).
 */
export const roomColumns = (lanes: number, gridWidthPx: number, wide: boolean, remPx = 16): number => {
  const normal = defaultRoomColumns(lanes);
  if (!wide || !(gridWidthPx > 0) || !(remPx > 0)) return normal;
  const gap = ROOMS_GAP_REM * remPx;
  const fit = Math.floor((gridWidthPx - ROOMS_PADDING_REM * remPx + gap) / (MIN_ROOM_REM * remPx + gap));
  if (fit <= normal) return normal;
  const rows = Math.ceil(lanes / fit);
  return Math.max(normal, Math.min(lanes, Math.ceil(lanes / rows)));
};

/** Width of one room for this many columns (same measures as {@link roomColumns}). */
export const roomWidthPx = (gridWidthPx: number, cols: number, remPx = 16): number =>
  gridWidthPx > 0 && cols > 0
    ? (gridWidthPx - ROOMS_PADDING_REM * remPx - (cols - 1) * ROOMS_GAP_REM * remPx) / cols
    : 0;

/** Whether rooms of this width show their fields side by side (and empty fields with names). */
export const isWideRoom = (roomPx: number, remPx = 16): boolean => roomPx >= WIDE_ROOM_REM * remPx;
