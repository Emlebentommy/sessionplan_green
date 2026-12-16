/**
 * agendaModel — The Ablauf-Link's plan as a flat, chronological list.
 *
 * Role: Pure functions, no React. Turns the stripped agenda data
 *       (api/_lib/agenda.php) into what AgendaView shows: per day the leaf
 *       blocks in order, with start time, duration and category. The times
 *       come from the same schedule Live Mode and the cards use
 *       (`buildLiveSteps` in liveSchedule.ts), so they always match the
 *       planner. Groups and breakouts are not shown themselves: a group's
 *       blocks follow one another, the blocks of a breakout with different
 *       content per room form one "parallel" entry (sorted by time, then
 *       room) and carry their room; a breakout with the same content in all
 *       rooms shows its blocks once. Empty groups and breakouts take their
 *       time but show nothing.
 * Used by: AgendaView
 */
import { formatMinAsHHMM, timeToMinutes } from '@/lib/clock-time';
import { buildLiveSteps } from '@/lib/liveSchedule';
import { getDays } from '@/lib/workshop-days';
import { getRoomName } from '@/lib/workshopUtils';
import type { BlockType, WorkshopData, WorkshopItem } from '@/types/workshop';

export interface AgendaRow {
  /** Item id of the block (Live Mode states are keyed by it). */
  id: string;
  title: string;
  /** Planned start in minutes from the day's start time (or from 0 without one). */
  startMin: number;
  /** Planned start as "HH:MM"; null when the day has no start time. */
  clock: string | null;
  /** Minutes. */
  duration: number;
  blockType: BlockType | null;
  /** Room of a block in a breakout with different content per room: index and custom name (undefined = "Raum n"). */
  room: { index: number; name: string | undefined } | null;
}

export type AgendaEntry =
  | { kind: 'row'; row: AgendaRow }
  /** The blocks of one breakout that run side by side in their rooms. */
  | { kind: 'parallel'; id: string; rows: AgendaRow[] };

export interface AgendaDay {
  id: string;
  title: string | undefined;
  date: string | null;
  startTime: string | null;
  entries: AgendaEntry[];
}

/** Every item of a day by id (all nesting levels). */
const indexItems = (items: WorkshopItem[], into = new Map<string, WorkshopItem>()): Map<string, WorkshopItem> => {
  for (const item of items) {
    into.set(item.id, item);
    if (item.children) indexItems(item.children, into);
  }
  return into;
};

const clockOf = (baseMin: number | null, startMin: number): string | null =>
  baseMin === null ? null : formatMinAsHHMM(baseMin + startMin);

/** The agenda of every day of the plan, in day order. */
export function buildAgenda(plan: WorkshopData): AgendaDay[] {
  const blockTypes = new Map((plan.blockTypes ?? []).map((type) => [type.id, type]));
  return getDays(plan).map((day) => {
    const items = indexItems(day.items);
    const baseMin = day.startTime ? timeToMinutes(day.startTime) : null;
    const validBase = baseMin !== null && Number.isFinite(baseMin) ? baseMin : null;
    const rowOf = (id: string, title: string, startMin: number, duration: number, room: AgendaRow['room']): AgendaRow => {
      const blockTypeId = items.get(id)?.blockTypeId ?? null;
      return {
        id,
        title,
        startMin,
        clock: clockOf(validBase, startMin),
        duration,
        blockType: blockTypeId ? blockTypes.get(blockTypeId) ?? null : null,
        room,
      };
    };

    const entries: AgendaEntry[] = [];
    for (const step of buildLiveSteps(day.items, validBase === null ? null : day.startTime)) {
      if (step.kind === 'block') {
        entries.push({ kind: 'row', row: rowOf(step.id, step.title, step.plannedStartMin, step.plannedDurationMin, null) });
      } else if (step.kind === 'breakout' && step.lanes && step.lanes.length > 0) {
        const breakout = items.get(step.id);
        const rows = [...step.lanes]
          .sort((a, b) => a.offsetMin - b.offsetMin || a.laneIndex - b.laneIndex)
          .map((lane) => rowOf(lane.id, lane.title, step.plannedStartMin + lane.offsetMin, lane.durationMin, {
            index: lane.laneIndex,
            name: breakout ? getRoomName(breakout, lane.laneIndex) : undefined,
          }));
        entries.push({ kind: 'parallel', id: step.id, rows });
      }
      // An empty group or breakout: its time counts, but there is nothing to show.
    }
    return { id: day.id, title: day.title, date: day.date, startTime: validBase === null ? null : day.startTime, entries };
  });
}

/** All rows of the agenda, in order. */
export const agendaRows = (days: AgendaDay[]): AgendaRow[] =>
  days.flatMap((day) => day.entries.flatMap((entry) => (entry.kind === 'row' ? [entry.row] : entry.rows)));
