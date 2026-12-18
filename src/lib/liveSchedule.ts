/**
 * liveSchedule — Timetable of Live Mode: the steps of a day and where a run stands.
 *
 * Role: Pure functions, no React. A day's items become an ordered list of
 *       steps (what can be "current"), with planned times exactly as the cards
 *       show them (`calculateBlockTime` / `calculateNestedBlockTime`: a group
 *       spans its own duration, fixed start times are anchors). A run
 *       (`LiveRunTiming`, see liveRun.ts) lays the steps onto the clock: its
 *       origin is minute 0 of the plan, an anchor pins one step to the moment
 *       it was jumped to, extensions lengthen single steps, a pause freezes the
 *       clock and with auto-advance off the current step is held past its end.
 *       The plan itself is never changed.
 *
 *       Which items become steps:
 *       - a top-level block: one step
 *       - a group: each child; an empty group is a step itself
 *       - a breakout with different content per room: one step (all rooms return together)
 *       - a breakout with the same content in all rooms: each of its blocks
 *
 *       A step is a hold point when it has a fixed start time or the plan leaves
 *       a gap before it: a delay is absorbed by the gap, and a run that is early
 *       waits there instead of starting the step before its planned time.
 * Used by: liveRun, usePlayMode, useLiveRun, the Live Mode UI
 */
import type { WorkshopItem } from '@/types/workshop';
import { timeToMinutes } from '@/lib/clock-time';

export type PlayState = 'past' | 'current' | 'future';

export const MINUTE_MS = 60_000;

/** A room of a breakout whose rooms run different content. */
export interface LiveLane {
  /** Item id of the room's block. */
  id: string;
  laneIndex: number;
  /** Minutes from the breakout's start. */
  offsetMin: number;
  durationMin: number;
  title: string;
  /** Last block of its room: stays current until the whole breakout ends. */
  isLastInLane: boolean;
}

export interface LiveContainer {
  id: string;
  title: string;
  kind: 'group' | 'breakout';
}

export interface LiveStep {
  /** Item id of the step (a block, a breakout or an empty group). */
  id: string;
  kind: 'block' | 'breakout' | 'group';
  title: string;
  /** Enclosing containers, outermost first: a group and/or a breakout with the same content in all rooms. */
  containers: LiveContainer[];
  /** Minutes from the day's start time (or from 0 without one). */
  plannedStartMin: number;
  plannedDurationMin: number;
  /** Never starts before its planned time unless jumped to (fixed start or a planned gap before it). */
  holdPoint: boolean;
  /** Rooms of a breakout step. */
  lanes?: LiveLane[];
}

/** Where a run pins a step to the clock: it started (or restarted) at `at`, `offsetMin` into it. */
export interface LiveAnchor {
  stepId: string;
  /** Epoch ms (server clock). */
  at: number;
  offsetMin: number;
  /** Planned start of the step, to find a replacement when the step is deleted. */
  plannedStartMin: number;
}

/** What the schedule needs to know of a run (see `LiveRunState` in liveRun.ts). */
export interface LiveRunTiming {
  /** Epoch ms (server clock) of plan minute 0 of the day. */
  origin: number;
  anchor: LiveAnchor | null;
  /** Extension per step id in ms (negative = shortened). */
  extendMs: Record<string, number>;
  pausedAt: number | null;
  autoAdvance: boolean;
}

export interface ScheduledStep {
  step: LiveStep;
  index: number;
  startMs: number;
  endMs: number;
  plannedStartMs: number;
  plannedEndMs: number;
  state: PlayState;
  /** Time past the end while the step is held (auto-advance off). */
  overrunMs: number;
}

export interface LiveSchedule {
  /** The clock the schedule was computed for: the pause moment, otherwise now. */
  effectiveNow: number;
  paused: boolean;
  steps: ScheduledStep[];
  /** Index of the running (or held) step. */
  current: number | null;
  /** Next step with a duration: after the current one, or the one the run waits for. */
  upcoming: number | null;
  /** Last step with a duration before the current (or awaited) one. */
  previous: number | null;
  /** In a gap before a hold point: when the awaited step starts. */
  waitingUntilMs: number | null;
  /** Nothing is current or still to come. */
  ended: boolean;
  /**
   * Behind (+) or ahead of (−) the plan: the current step's projected end
   * minus its planned end, or the awaited step's start minus its planned start.
   */
  delayMs: number;
  projectedEndMs: number | null;
  plannedEndMs: number | null;
  /** Plan minute the run is at (for the time strip); null without steps. */
  planPositionMin: number | null;
}

/**
 * Whether shortening the current step by `ms` keeps it running: not while it
 * overruns, and only with more than `ms` left (−1 never ends a step). The
 * reducer, the bar, the keys and the presenter view all use this rule.
 */
export const canShortenBy = (schedule: LiveSchedule, ms: number): boolean => {
  const entry = schedule.current !== null ? schedule.steps[schedule.current] : null;
  return !!entry && entry.overrunMs === 0 && entry.endMs - schedule.effectiveNow > ms;
};

/**
 * Whether "Weiter" does something: start the awaited step, or move on to the
 * next one. On the last step it does nothing (stopping ends a run).
 */
export const canAdvance = (schedule: LiveSchedule): boolean =>
  !schedule.ended && (schedule.current === null || schedule.upcoming !== null);

const MINUTES_PER_DAY = 1440;

/**
 * Minutes of a fixed start time from the day's start. A time far before the
 * start (more than 12 h) belongs to the next day, e.g. 00:30 after a 22:00 start.
 */
const fixedOffsetMin = (fixed: string | undefined, baseMin: number | null): number | null => {
  if (!fixed || baseMin === null) return null;
  const offset = timeToMinutes(fixed) - baseMin;
  if (!Number.isFinite(offset)) return null;
  return offset < -MINUTES_PER_DAY / 2 ? offset + MINUTES_PER_DAY : offset;
};

const durationOf = (item: WorkshopItem): number => (Number.isFinite(item.duration) ? Math.max(0, item.duration) : 0);

const isInLane = (item: WorkshopItem, laneIndex: number) => (item.laneIndex ?? 0) === laneIndex;

interface DraftStep extends Omit<LiveStep, 'holdPoint'> {
  fixed: boolean;
}

/**
 * The steps of a day in order, with the planned times the cards show.
 * `startTime` is the day's start ("HH:MM"); without one, fixed start times are ignored.
 */
export function buildLiveSteps(items: WorkshopItem[], startTime: string | null): LiveStep[] {
  const baseMin = startTime ? timeToMinutes(startTime) : null;
  const drafts: DraftStep[] = [];

  const addBreakout = (item: WorkshopItem, start: number, containers: LiveContainer[], fixed: boolean) => {
    const children = item.children ?? [];
    if (item.sameInAllBreakouts) {
      const blocks = children.filter((child) => isInLane(child, 0));
      if (blocks.length > 0) {
        const inner = [...containers, { id: item.id, title: item.title, kind: 'breakout' as const }];
        let cursor = start;
        blocks.forEach((child, index) => {
          const childFixed = fixedOffsetMin(child.fixedStartTime, baseMin);
          const childStart = childFixed ?? cursor;
          drafts.push({
            id: child.id,
            kind: 'block',
            title: child.title,
            containers: inner,
            plannedStartMin: childStart,
            plannedDurationMin: durationOf(child),
            fixed: childFixed !== null || (index === 0 && fixed),
          });
          cursor = childStart + durationOf(child);
        });
        return;
      }
    }
    const laneCount = Math.max(item.lanes ?? 0, ...children.map((child) => (child.laneIndex ?? 0) + 1), 0);
    const lanes: LiveLane[] = [];
    for (let laneIndex = 0; laneIndex < laneCount; laneIndex += 1) {
      const laneChildren = item.sameInAllBreakouts ? [] : children.filter((child) => isInLane(child, laneIndex));
      let cursor = start;
      laneChildren.forEach((child, index) => {
        const childFixed = fixedOffsetMin(child.fixedStartTime, baseMin);
        const childStart = childFixed ?? cursor;
        lanes.push({
          id: child.id,
          laneIndex,
          offsetMin: childStart - start,
          durationMin: durationOf(child),
          title: child.title,
          isLastInLane: index === laneChildren.length - 1,
        });
        cursor = childStart + durationOf(child);
      });
    }
    drafts.push({
      id: item.id,
      kind: 'breakout',
      title: item.title,
      containers,
      plannedStartMin: start,
      plannedDurationMin: durationOf(item),
      fixed,
      lanes,
    });
  };

  let cursor = 0;
  for (const item of items) {
    const ownFixed = fixedOffsetMin(item.fixedStartTime, baseMin);
    const start = ownFixed ?? cursor;
    const fixed = ownFixed !== null;
    if (item.type === 'group' && (item.children?.length ?? 0) > 0) {
      const container: LiveContainer = { id: item.id, title: item.title, kind: 'group' };
      let childCursor = start;
      item.children!.forEach((child, index) => {
        const childFixed = fixedOffsetMin(child.fixedStartTime, baseMin);
        const childStart = childFixed ?? childCursor;
        const childIsFixed = childFixed !== null || (index === 0 && fixed);
        if (child.type === 'breakout') {
          addBreakout(child, childStart, [container], childIsFixed);
        } else {
          drafts.push({
            id: child.id,
            kind: 'block',
            title: child.title,
            containers: [container],
            plannedStartMin: childStart,
            plannedDurationMin: durationOf(child),
            fixed: childIsFixed,
          });
        }
        childCursor = childStart + durationOf(child);
      });
    } else if (item.type === 'breakout') {
      addBreakout(item, start, [], fixed);
    } else {
      drafts.push({
        id: item.id,
        kind: item.type === 'group' ? 'group' : 'block',
        title: item.title,
        containers: [],
        plannedStartMin: start,
        plannedDurationMin: durationOf(item),
        fixed,
      });
    }
    cursor = start + durationOf(item);
  }

  let previousEnd: number | null = null;
  return drafts.map(({ fixed, ...step }) => {
    const holdPoint = fixed || (previousEnd !== null && step.plannedStartMin > previousEnd);
    previousEnd = step.plannedStartMin + step.plannedDurationMin;
    return { ...step, holdPoint };
  });
}

/** Planned end of the day in minutes from its start (the latest step end). */
export const plannedDayEndMin = (steps: LiveStep[]): number =>
  steps.reduce((end, step) => Math.max(end, step.plannedStartMin + step.plannedDurationMin), 0);

/** Index of the anchored step, or of the first step planned at or after it when it was deleted. */
const resolveAnchorIndex = (steps: LiveStep[], anchor: LiveAnchor | null): number => {
  if (!anchor) return -1;
  const exact = steps.findIndex((step) => step.id === anchor.stepId);
  if (exact >= 0) return exact;
  const later = steps.findIndex((step) => step.plannedStartMin >= anchor.plannedStartMin);
  return later >= 0 ? later : steps.length;
};

const hasDuration = (scheduled: ScheduledStep) => scheduled.endMs > scheduled.startMs;

/** Lays the steps of a day onto the clock for a run at `now` (epoch ms, server clock). */
export function computeLiveSchedule(steps: LiveStep[], run: LiveRunTiming, now: number): LiveSchedule {
  // The run's clock is never before its anchor: the anchor was set at `at`, which has passed.
  // `now` can lag behind it when the clock offset to the server is measured anew after a jump
  // (or another device set it); the jumped-to step must not show as "about to start" then.
  const effectiveNow = run.pausedAt ?? Math.max(now, run.anchor?.at ?? -Infinity);
  const anchorIndex = resolveAnchorIndex(steps, run.anchor);
  const scheduled: ScheduledStep[] = [];
  let previousEnd: number | null = null;
  let current: number | null = null;
  let held = false;

  steps.forEach((step, index) => {
    const plannedStartMs = run.origin + step.plannedStartMin * MINUTE_MS;
    const durationMs = step.plannedDurationMin * MINUTE_MS;
    const plannedEndMs = plannedStartMs + durationMs;
    const extension = run.extendMs[step.id] ?? 0;

    if (index < anchorIndex) {
      scheduled.push({
        step, index, plannedStartMs, plannedEndMs, state: 'past', overrunMs: 0,
        startMs: plannedStartMs,
        endMs: Math.max(plannedStartMs, plannedEndMs + extension),
      });
      return;
    }

    let startMs: number;
    if (index === anchorIndex && run.anchor) {
      const shiftMin = step.id === run.anchor.stepId ? 0 : step.plannedStartMin - run.anchor.plannedStartMin;
      startMs = run.anchor.at + (shiftMin - run.anchor.offsetMin) * MINUTE_MS;
    } else if (previousEnd === null) {
      startMs = plannedStartMs;
    } else {
      startMs = step.holdPoint ? Math.max(previousEnd, plannedStartMs) : previousEnd;
    }
    const endMs = Math.max(startMs, startMs + durationMs + extension);

    let state: PlayState;
    let overrunMs = 0;
    if (current !== null) {
      state = 'future';
    } else if (endMs <= effectiveNow) {
      if (!run.autoAdvance && endMs > startMs) {
        state = 'current';
        held = true;
        current = index;
        overrunMs = effectiveNow - endMs;
      } else {
        state = 'past';
      }
    } else if (startMs <= effectiveNow) {
      state = 'current';
      current = index;
    } else {
      state = 'future';
    }

    scheduled.push({ step, index, startMs, endMs, plannedStartMs, plannedEndMs, state, overrunMs });
    // A held step lasts until someone moves on: what follows starts after now.
    previousEnd = held && current === index ? effectiveNow : endMs;
  });

  const isUpcoming = (entry: ScheduledStep) => entry.state === 'future' && hasDuration(entry);
  const upcoming = current !== null
    ? scheduled.findIndex((entry) => entry.index > current! && isUpcoming(entry))
    : scheduled.findIndex(isUpcoming);
  const upcomingIndex = upcoming >= 0 ? upcoming : null;
  const reference = current ?? upcomingIndex ?? scheduled.length;
  let previous: number | null = null;
  for (let index = reference - 1; index >= 0; index -= 1) {
    if (hasDuration(scheduled[index])) {
      previous = index;
      break;
    }
  }

  const waitingUntilMs = current === null && upcomingIndex !== null ? scheduled[upcomingIndex].startMs : null;
  const ended = current === null && upcomingIndex === null;

  let delayMs = 0;
  if (current !== null) {
    const entry = scheduled[current];
    delayMs = Math.max(entry.endMs, held ? effectiveNow : entry.endMs) - entry.plannedEndMs;
  } else if (upcomingIndex !== null) {
    const entry = scheduled[upcomingIndex];
    delayMs = entry.startMs - entry.plannedStartMs;
  }

  const last = scheduled.at(-1);
  const plannedEndMs = steps.length > 0 ? run.origin + plannedDayEndMin(steps) * MINUTE_MS : null;

  let planPositionMin: number | null = null;
  if (current !== null) {
    const entry = scheduled[current];
    const elapsedMin = (effectiveNow - entry.startMs) / MINUTE_MS;
    planPositionMin = entry.step.plannedStartMin + Math.min(Math.max(0, elapsedMin), entry.step.plannedDurationMin);
  } else if (upcomingIndex !== null) {
    const entry = scheduled[upcomingIndex];
    const floor = previous !== null
      ? scheduled[previous].step.plannedStartMin + scheduled[previous].step.plannedDurationMin
      : Math.min(0, entry.step.plannedStartMin);
    const untilMin = (entry.startMs - effectiveNow) / MINUTE_MS;
    planPositionMin = Math.max(floor, entry.step.plannedStartMin - untilMin);
  } else if (steps.length > 0) {
    planPositionMin = plannedDayEndMin(steps);
  }

  return {
    effectiveNow,
    paused: run.pausedAt !== null,
    steps: scheduled,
    current,
    upcoming: upcomingIndex,
    previous,
    waitingUntilMs,
    ended,
    delayMs,
    projectedEndMs: last ? Math.max(last.endMs, held ? effectiveNow : last.endMs) : null,
    plannedEndMs,
    planPositionMin,
  };
}

export interface JumpTarget {
  index: number;
  /** Minutes into the step: a room's block starts the whole breakout at its offset. */
  offsetMin: number;
}

/**
 * Where "continue here" on an item leads: its own step; the first step of a
 * group (or of a breakout with the same content in all rooms); for a room's
 * block the breakout, from that block's offset on. Null for unknown items.
 */
export function resolveJumpTarget(steps: LiveStep[], itemId: string): JumpTarget | null {
  const own = steps.findIndex((step) => step.id === itemId);
  if (own >= 0) return { index: own, offsetMin: 0 };
  const inside = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step.containers.some((container) => container.id === itemId));
  if (inside.length > 0) {
    const first = inside.find(({ step }) => step.plannedDurationMin > 0) ?? inside[0];
    return { index: first.index, offsetMin: 0 };
  }
  for (let index = 0; index < steps.length; index += 1) {
    const lane = steps[index].lanes?.find((candidate) => candidate.id === itemId);
    if (lane) return { index, offsetMin: lane.offsetMin };
  }
  return null;
}

/** Rooms whose block runs at `atMin` minutes into a breakout step. */
export const activeLanes = (step: LiveStep, atMin: number): LiveLane[] =>
  (step.lanes ?? []).filter((lane) =>
    lane.offsetMin <= atMin && (atMin < lane.offsetMin + lane.durationMin || (lane.isLastInLane && atMin >= lane.offsetMin)));

const joinTitles = (titles: string[]): string => {
  const unique = [...new Set(titles)];
  if (unique.length === 1 && titles.length > 1) return `${unique[0]} ×${titles.length}`;
  return unique.join(' / ');
};

/**
 * Display label of a step: "Gruppe → Block"; a breakout names the blocks its
 * rooms run at `atMin` minutes into it ("Breakout → A / B", "Breakout → A ×3").
 * `untitled` replaces empty titles.
 */
export function describeStep(step: LiveStep, untitled: string, atMin = 0): string {
  const name = (title: string) => title.trim() || untitled;
  const container = step.containers.at(-1);
  if (step.kind === 'breakout') {
    const running = activeLanes(step, atMin);
    const lanes = running.length > 0 ? running : (step.lanes ?? []).filter((lane) => lane.offsetMin === 0);
    const own = container ? `${name(container.title)} → ${name(step.title)}` : name(step.title);
    return lanes.length > 0 ? `${own} → ${joinTitles(lanes.map((lane) => name(lane.title)))}` : own;
  }
  return container ? `${name(container.title)} → ${name(step.title)}` : name(step.title);
}

/** Ids of the containers around a step. */
const containersOf = (step: LiveStep) => step.containers.map((container) => container.id);

/**
 * Play state of every item of the day: steps, the blocks in a breakout's rooms
 * (current while their part runs, the last one until the breakout ends) and
 * containers (current while one of their steps runs or the run waits in their
 * remaining time).
 */
export function computeItemStates(schedule: LiveSchedule): Map<string, PlayState> {
  const states = new Map<string, PlayState>();
  const now = schedule.effectiveNow;
  const containerStates = new Map<string, PlayState[]>();

  for (const entry of schedule.steps) {
    states.set(entry.step.id, entry.state);
    for (const lane of entry.step.lanes ?? []) {
      let state: PlayState = entry.state;
      if (entry.state === 'current') {
        const laneStart = entry.startMs + lane.offsetMin * MINUTE_MS;
        const laneEnd = laneStart + lane.durationMin * MINUTE_MS;
        if (now < laneStart) state = 'future';
        else if (now < laneEnd || lane.isLastInLane) state = 'current';
        else state = 'past';
      }
      states.set(lane.id, state);
    }
    for (const id of containersOf(entry.step)) {
      const list = containerStates.get(id) ?? [];
      list.push(entry.state);
      containerStates.set(id, list);
    }
  }

  const waitingAfter = schedule.current === null && schedule.upcoming !== null && schedule.previous !== null
    ? schedule.steps[schedule.previous].step
    : null;
  const awaited = schedule.upcoming !== null ? schedule.steps[schedule.upcoming].step : null;

  for (const [id, list] of containerStates) {
    let state: PlayState;
    if (list.includes('current')) state = 'current';
    else if (list.every((entry) => entry === 'future')) state = 'future';
    else if (list.every((entry) => entry === 'past')) {
      const waitsInside = !!waitingAfter && containersOf(waitingAfter).includes(id)
        && !(awaited && containersOf(awaited).includes(id));
      state = waitsInside ? 'current' : 'past';
    } else {
      // Some done, some to come: the run waits inside the container.
      state = 'current';
    }
    states.set(id, state);
  }
  return states;
}

export interface LiveItemTime {
  startMs: number;
  endMs: number;
  /** Projected minus planned start. */
  shiftMs: number;
}

/** Projected times of every item of the day (steps, rooms' blocks and containers). */
export function computeItemTimes(schedule: LiveSchedule): Map<string, LiveItemTime> {
  const times = new Map<string, LiveItemTime>();
  const extend = (id: string, time: LiveItemTime) => {
    const known = times.get(id);
    times.set(id, known
      ? { startMs: Math.min(known.startMs, time.startMs), endMs: Math.max(known.endMs, time.endMs), shiftMs: known.shiftMs }
      : time);
  };
  for (const entry of schedule.steps) {
    const shiftMs = entry.startMs - entry.plannedStartMs;
    times.set(entry.step.id, { startMs: entry.startMs, endMs: entry.endMs, shiftMs });
    for (const lane of entry.step.lanes ?? []) {
      const startMs = entry.startMs + lane.offsetMin * MINUTE_MS;
      times.set(lane.id, { startMs, endMs: startMs + lane.durationMin * MINUTE_MS, shiftMs });
    }
    for (const id of containersOf(entry.step)) extend(id, { startMs: entry.startMs, endMs: entry.endMs, shiftMs });
  }
  return times;
}
