/**
 * liveRun — A Live Mode run as data, and the actions that change it.
 *
 * Role: Pure functions, no React. A run (`LiveRunState`, version 1) is the
 *       small overlay Live Mode lays over a day of the plan: where minute 0
 *       is on the clock, which step was jumped to and when, extensions per
 *       step, a pause, auto-advance and whether it was stopped. The plan is
 *       never changed. A run is shared through `PUT /api/sessions/{id}/live`
 *       (the server keeps it as opaque JSON ≤ 8 KB) or kept on this device.
 *
 *       Timestamps are epoch milliseconds of the server clock. `applyLiveAction`
 *       is the reducer: every action carries an `opId` that the run remembers,
 *       so re-applying it to a newer state after a write conflict (rebase) never
 *       counts it twice; "next" and "previous" also name the step they were
 *       pressed on and do nothing once someone else has moved on.
 *
 *       Without a stored run, a day runs by itself while its scheduled window
 *       (date + start time + planned duration) contains now: the implicit run.
 *       A run stopped in that window keeps it off.
 * Used by: useLiveRun, usePlayMode
 */
import {
  canShortenBy,
  computeLiveSchedule,
  MINUTE_MS,
  plannedDayEndMin,
  resolveJumpTarget,
  buildLiveSteps,
  type JumpTarget,
  type LiveRunTiming,
  type LiveStep,
} from '@/lib/liveSchedule';
import { getDay, getDays, isMultiDay } from '@/lib/workshop-days';
import { LIVE_ENDED_LINGER_MS, LIVE_EXPIRY_MS, LIVE_LEAD_MS } from '@/lib/timing';
import type { WorkshopData } from '@/types/workshop';

export interface LiveRunState extends LiveRunTiming {
  v: 1;
  /** Random id of this run; an implicit run is named after its day and window. */
  runId: string;
  dayId: string;
  /** Set when the run was stopped (stays stored, so the scheduled window does not restart it). */
  endedAt: number | null;
  /** Ids of the latest actions, oldest first (rebase without double counting). */
  ops: string[];
}

export type LiveAction =
  /** Starts a run on the given day: following the schedule when it is about to start or running, otherwise from now. */
  | { type: 'start' }
  /** Continues at an item now (a group: its first step; a room's block: the breakout from that block on). */
  | { type: 'jump'; itemId: string }
  /** To the step after `fromStepId` (the current or awaited step when pressed); nothing on the last step (stop ends a run). */
  | { type: 'next'; fromStepId: string | null }
  /** Restarts the step before `fromStepId` now. */
  | { type: 'previous'; fromStepId: string | null }
  /**
   * Lengthens (or with a negative value shortens) the current step, counted from now when it is
   * overrunning. Shortening never ends a step: nothing while it overruns or has no more left.
   */
  | { type: 'extend'; ms: number }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'stop' }
  /** Off: a step that ends is held (and counts its overrun) until someone moves on. */
  | { type: 'setAutoAdvance'; value: boolean };

/** One day of the plan as Live Mode needs it. */
export interface LiveDayPlan {
  dayId: string;
  date: string | null;
  startTime: string | null;
  steps: LiveStep[];
}

export interface LiveActionContext {
  /** Epoch ms, server clock. */
  now: number;
  /** Day a new run starts on ("start"). */
  day: LiveDayPlan;
  /** A day of the plan by id (the running run's day); null when it no longer exists. */
  getDay: (dayId: string) => LiveDayPlan | null;
  /** The day containing an item (for jumps across days). */
  findDayOfItem: (itemId: string) => LiveDayPlan | null;
  /** Auto-advance of a new run. */
  autoAdvance: boolean;
  /** Id of this action (see the module comment). */
  opId: string;
  /** Id for a new run; random by default. */
  newRunId?: () => string;
}

const MAX_OPS = 8;
/** Stored runs stay well below the server's 8 KB. */
const MAX_STATE_BYTES = 6_000;
const MAX_EXTENSIONS = 40;
const MAX_EXTENSION_MS = 24 * 60 * MINUTE_MS;
/** A run nobody touched for this long is over, even if it would still be held or paused. */
const MAX_UNTOUCHED_MS = 2 * LIVE_EXPIRY_MS;

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A random id of base62 characters. */
export const createLiveId = (length = 12): string => {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join('');
};

/** Local calendar date of an epoch ms as YYYY-MM-DD. */
const localIsoDate = (ms: number): string => {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/** Epoch ms of the day's date + start time (local time), or null without both. */
export const scheduledStartOf = (day: Pick<LiveDayPlan, 'date' | 'startTime'>): number | null => {
  if (!day.date || !day.startTime) return null;
  const start = new Date(`${day.date}T${day.startTime}`).getTime();
  return Number.isNaN(start) ? null : start;
};

/** Scheduled window of a day: [start, planned end). Null without date, start time or steps. */
export const scheduledWindowOf = (day: LiveDayPlan): { startMs: number; endMs: number } | null => {
  const startMs = scheduledStartOf(day);
  if (startMs === null || day.steps.length === 0) return null;
  return { startMs, endMs: startMs + plannedDayEndMin(day.steps) * MINUTE_MS };
};

/** The steps and schedule data of one day of a plan (an unknown id means the first day). */
export const liveDayPlan = (plan: WorkshopData, dayId: string): LiveDayPlan => {
  const day = getDay(plan, dayId);
  return { dayId: day.id, date: day.date, startTime: day.startTime, steps: buildLiveSteps(day.items, day.startTime) };
};

/**
 * Whether a stored run's day still exists. A single-day plan has only one
 * day, whatever its id: a plan that lost its other days keeps its run.
 */
export const runDayExists = (plan: WorkshopData, dayId: string): boolean =>
  !isMultiDay(plan) || getDays(plan).some((day) => day.id === dayId);

const withOp = (state: LiveRunState, opId: string): LiveRunState => ({
  ...state,
  ops: [...state.ops.filter((op) => op !== opId), opId].slice(-MAX_OPS),
});

const byteSize = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * Keeps a run small: extensions of steps that no longer exist are dropped, and
 * if it is still too big those before the anchored step, then the oldest.
 */
export const compactRun = (run: LiveRunState, steps: LiveStep[]): LiveRunState => {
  const order = new Map(steps.map((step, index) => [step.id, index]));
  const entries = Object.entries(run.extendMs).filter(([id, ms]) => order.has(id) && ms !== 0);
  let next: LiveRunState = { ...run, extendMs: Object.fromEntries(entries) };
  if (entries.length <= MAX_EXTENSIONS && byteSize(next) <= MAX_STATE_BYTES) return next;
  const anchorIndex = run.anchor ? order.get(run.anchor.stepId) ?? 0 : 0;
  const kept = entries
    .filter(([id]) => (order.get(id) ?? 0) >= anchorIndex)
    .sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
    .slice(-MAX_EXTENSIONS);
  next = { ...run, extendMs: Object.fromEntries(kept) };
  while (Object.keys(next.extendMs).length > 0 && byteSize(next) > MAX_STATE_BYTES) {
    const [, ...rest] = Object.entries(next.extendMs);
    next = { ...next, extendMs: Object.fromEntries(rest) };
  }
  return next;
};

const emptyRun = (day: LiveDayPlan, origin: number, autoAdvance: boolean, runId: string): LiveRunState => ({
  v: 1,
  runId,
  dayId: day.dayId,
  origin,
  anchor: null,
  extendMs: {},
  pausedAt: null,
  autoAdvance,
  endedAt: null,
  ops: [],
});

/** Pins a step to now (restarting it, or a breakout at a room block's offset). */
const jumpTo = (run: LiveRunState, steps: LiveStep[], target: JumpTarget, now: number): LiveRunState => {
  const step = steps[target.index];
  // Extensions of the steps before stay (their cards show them); later ones start over.
  const earlier = new Set(steps.slice(0, target.index).map((candidate) => candidate.id));
  return {
    ...run,
    anchor: { stepId: step.id, at: now, offsetMin: target.offsetMin, plannedStartMin: step.plannedStartMin },
    extendMs: Object.fromEntries(Object.entries(run.extendMs).filter(([id]) => earlier.has(id))),
    pausedAt: null,
    endedAt: null,
  };
};

/**
 * A new run for a day. It keeps the real clock when the day is scheduled today
 * (a late start then shows as a delay); a rehearsal or an unscheduled day runs
 * from now (`at` = the step that starts now).
 */
const newRun = (day: LiveDayPlan, ctx: LiveActionContext, at: JumpTarget | null): LiveRunState => {
  const runId = (ctx.newRunId ?? createLiveId)();
  const window = scheduledWindowOf(day);
  if (at) {
    const scheduledToday = window !== null && day.date === localIsoDate(ctx.now);
    const step = day.steps[at.index];
    const origin = scheduledToday ? window.startMs : ctx.now - (step.plannedStartMin + at.offsetMin) * MINUTE_MS;
    return emptyRun(day, origin, ctx.autoAdvance, runId);
  }
  // "Start": follow the schedule from shortly before the start until its planned end.
  if (window && ctx.now >= window.startMs - LIVE_LEAD_MS && ctx.now < window.endMs) {
    const run = emptyRun(day, window.startMs, ctx.autoAdvance, runId);
    // A late start without auto-advance continues where the plan is, not held on step 1.
    return ctx.autoAdvance ? run : pinCurrentStep(run, day.steps, ctx.now);
  }
  const firstStartMin = day.steps[0]?.plannedStartMin ?? 0;
  return emptyRun(day, ctx.now - firstStartMin * MINUTE_MS, ctx.autoAdvance, runId);
};

/**
 * The run with its current step (or the step it waits for) pinned where it is
 * now. Without auto-advance the first step after the anchor whose end has
 * passed is held; pinning first keeps what runs now instead of falling back
 * to a step that is long over (with its "overrun" and delay).
 */
const pinCurrentStep = (run: LiveRunState, steps: LiveStep[], now: number): LiveRunState => {
  const schedule = computeLiveSchedule(steps, { ...run, autoAdvance: true }, now);
  const index = schedule.current ?? schedule.upcoming;
  if (index === null) return run;
  const entry = schedule.steps[index];
  const at = schedule.effectiveNow;
  return {
    ...run,
    // Same start as before (negative offset: a step that is still awaited); extensions stay.
    anchor: { stepId: entry.step.id, at, offsetMin: (at - entry.startMs) / MINUTE_MS, plannedStartMin: entry.step.plannedStartMin },
  };
};

const isRunning = (run: LiveRunState | null): run is LiveRunState => run !== null && run.endedAt === null;

/**
 * Applies an action at `ctx.now` to the run in effect (`base`: the stored run
 * or the implicit one; null or a stopped run when nothing runs). Returns the
 * new state, or `base` itself when the action changes nothing (or was already
 * applied: its `opId` is in `base.ops`).
 */
export function applyLiveAction(base: LiveRunState | null, action: LiveAction, ctx: LiveActionContext): LiveRunState | null {
  if (base?.ops.includes(ctx.opId)) return base;
  const finish = (state: LiveRunState, steps: LiveStep[]): LiveRunState => withOp(compactRun(state, steps), ctx.opId);

  if (action.type === 'start') {
    if (isRunning(base)) return base;
    return finish(newRun(ctx.day, ctx, null), ctx.day.steps);
  }

  if (action.type === 'jump') {
    const day = ctx.findDayOfItem(action.itemId);
    const target = day ? resolveJumpTarget(day.steps, action.itemId) : null;
    if (!day || !target) return base;
    const run = isRunning(base) && base.dayId === day.dayId ? base : newRun(day, ctx, target);
    return finish(jumpTo(run, day.steps, target, ctx.now), day.steps);
  }

  if (!isRunning(base)) return base;
  const day = ctx.getDay(base.dayId);
  if (!day) return base;
  const { steps } = day;
  const schedule = computeLiveSchedule(steps, base, ctx.now);

  switch (action.type) {
    case 'next':
    case 'previous': {
      const reference = schedule.current ?? schedule.upcoming;
      // Someone else already moved on from the step this was pressed on.
      if (reference !== null && action.fromStepId !== null && schedule.steps[reference].step.id !== action.fromStepId) {
        return base;
      }
      if (action.type === 'next') {
        if (reference === null) return base;
        if (schedule.current === null) return finish(jumpTo(base, steps, { index: reference, offsetMin: 0 }, ctx.now), steps);
        // The last step: a clicker pressed once too often must not end the run for everyone.
        if (schedule.upcoming === null) return base;
        return finish(jumpTo(base, steps, { index: schedule.upcoming, offsetMin: 0 }, ctx.now), steps);
      }
      const target = schedule.previous ?? schedule.current;
      if (target === null) return base;
      return finish(jumpTo(base, steps, { index: target, offsetMin: 0 }, ctx.now), steps);
    }
    case 'extend': {
      if (schedule.current === null || !Number.isFinite(action.ms) || action.ms === 0) return base;
      const entry = schedule.steps[schedule.current];
      if (action.ms < 0 && !canShortenBy(schedule, -action.ms)) return base;
      const id = entry.step.id;
      // The extension that would end the step right now.
      const endsNow = schedule.effectiveNow - entry.startMs - entry.step.plannedDurationMin * MINUTE_MS;
      const extended = Math.max(base.extendMs[id] ?? 0, endsNow) + action.ms;
      const value = Math.round(Math.min(MAX_EXTENSION_MS, Math.max(endsNow, extended)));
      if (value === (base.extendMs[id] ?? 0)) return base;
      return finish({ ...base, extendMs: { ...base.extendMs, [id]: value } }, steps);
    }
    case 'pause': {
      if (base.pausedAt !== null || schedule.current === null) return base;
      return finish({ ...base, pausedAt: ctx.now }, steps);
    }
    case 'resume': {
      if (base.pausedAt === null) return base;
      const extendMs = { ...base.extendMs };
      if (schedule.current !== null) {
        const id = schedule.steps[schedule.current].step.id;
        extendMs[id] = (extendMs[id] ?? 0) + Math.max(0, ctx.now - base.pausedAt);
      }
      return finish({ ...base, pausedAt: null, extendMs }, steps);
    }
    case 'stop':
      return finish({ ...base, endedAt: ctx.now, pausedAt: null }, steps);
    case 'setAutoAdvance': {
      if (base.autoAdvance === action.value) return base;
      // Off: what runs now keeps running (see pinCurrentStep).
      if (!action.value) return finish({ ...pinCurrentStep(base, steps, ctx.now), autoAdvance: false }, steps);
      const extendMs = { ...base.extendMs };
      const current = schedule.current !== null ? schedule.steps[schedule.current] : null;
      // A held step ends now instead of skipping ahead by its overrun.
      if (current && current.overrunMs > 0) {
        extendMs[current.step.id] = (extendMs[current.step.id] ?? 0) + current.overrunMs;
      }
      return finish({ ...base, autoAdvance: true, extendMs }, steps);
    }
    default:
      return base;
  }
}

/**
 * When a run of this day ended: stopped, or its last step over by itself
 * (as of `now`); null while it still runs.
 */
const endOfRun = (run: LiveRunState, day: LiveDayPlan, now: number): number | null => {
  if (run.endedAt !== null) return run.endedAt;
  const schedule = computeLiveSchedule(day.steps, run, now);
  return schedule.ended ? schedule.projectedEndMs : null;
};

/**
 * The run a day has by itself while its scheduled window contains `now` —
 * unless a run of that day ended (stopped or finished) since the window started.
 */
export function implicitAutoRun(day: LiveDayPlan, now: number, stopped: (LiveRunState | null)[] = []): LiveRunState | null {
  const window = scheduledWindowOf(day);
  if (!window || now < window.startMs || now >= window.endMs) return null;
  const isStoppedHere = stopped.some((run) => {
    if (run === null || run.dayId !== day.dayId) return false;
    const end = endOfRun(run, day, now);
    return end !== null && end >= window.startMs;
  });
  if (isStoppedHere) return null;
  return emptyRun(day, window.startMs, true, `auto-${day.dayId}-${window.startMs}`);
}

/**
 * Whether a run no longer counts: stopped more than LIVE_EXPIRY_MS ago; its
 * last step over by itself more than LIVE_ENDED_LINGER_MS ago (otherwise every
 * open tab would show "ended" and poll fast for hours); or untouched for
 * twice LIVE_EXPIRY_MS.
 */
export function isRunExpired(run: LiveRunState, now: number, steps: LiveStep[] | null): boolean {
  if (run.endedAt !== null) return now - run.endedAt > LIVE_EXPIRY_MS;
  const lastTouch = Math.max(run.origin, run.anchor?.at ?? -Infinity, run.pausedAt ?? -Infinity);
  if (now - lastTouch > MAX_UNTOUCHED_MS) return true;
  if (!steps) return false;
  const schedule = computeLiveSchedule(steps, run, now);
  const end = schedule.projectedEndMs;
  return end !== null && now - end > (schedule.ended ? LIVE_ENDED_LINGER_MS : LIVE_EXPIRY_MS);
}

// ── Validation ───────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isShortString = (value: unknown, max = 200): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max;
const nullableNumber = (value: unknown): number | null | undefined =>
  value === null ? null : isFiniteNumber(value) ? value : undefined;

/** A run read from the server or storage, or null when it is not a valid version-1 run. */
export function parseLiveRun(raw: unknown): LiveRunState | null {
  if (!isRecord(raw) || raw.v !== 1) return null;
  if (!isShortString(raw.runId, 100) || !isShortString(raw.dayId) || !isFiniteNumber(raw.origin)) return null;
  if (typeof raw.autoAdvance !== 'boolean') return null;
  const pausedAt = nullableNumber(raw.pausedAt ?? null);
  const endedAt = nullableNumber(raw.endedAt ?? null);
  if (pausedAt === undefined || endedAt === undefined) return null;

  let anchor: LiveRunState['anchor'] = null;
  if (raw.anchor !== null && raw.anchor !== undefined) {
    const a = raw.anchor;
    if (!isRecord(a) || !isShortString(a.stepId) || !isFiniteNumber(a.at) || !isFiniteNumber(a.offsetMin) || !isFiniteNumber(a.plannedStartMin)) {
      return null;
    }
    anchor = { stepId: a.stepId, at: a.at, offsetMin: a.offsetMin, plannedStartMin: a.plannedStartMin };
  }

  const extendMs: Record<string, number> = {};
  if (raw.extendMs !== undefined) {
    if (!isRecord(raw.extendMs)) return null;
    for (const [id, ms] of Object.entries(raw.extendMs)) {
      if (id.length > 0 && id.length <= 200 && isFiniteNumber(ms)) {
        extendMs[id] = Math.max(-MAX_EXTENSION_MS, Math.min(MAX_EXTENSION_MS, ms));
      }
    }
  }
  const ops = Array.isArray(raw.ops) ? raw.ops.filter((op): op is string => isShortString(op, 64)).slice(-MAX_OPS) : [];

  return {
    v: 1,
    runId: raw.runId,
    dayId: raw.dayId,
    origin: raw.origin,
    anchor,
    extendMs,
    pausedAt,
    autoAdvance: raw.autoAdvance,
    endedAt,
    ops,
  };
}
