import { describe, expect, it } from 'vitest';
import {
  applyLiveAction,
  compactRun,
  implicitAutoRun,
  isRunExpired,
  liveDayPlan,
  parseLiveRun,
  type LiveAction,
  type LiveActionContext,
  type LiveDayPlan,
  type LiveRunState,
} from '@/lib/liveRun';
import { computeLiveSchedule, MINUTE_MS } from '@/lib/liveSchedule';
import { LIVE_ENDED_LINGER_MS, LIVE_EXPIRY_MS } from '@/lib/timing';
import { createEmptyWorkshop, type WorkshopData } from '@/types/workshop';
import { makeBlock, makeGroup } from './test-helpers';

const block = (id: string, duration = 10) => makeBlock({ id, title: id, duration });

/** Monday 12 October 2026, local time. */
const local = (hours: number, minutes = 0, day = 12) => new Date(2026, 9, day, hours, minutes).getTime();

const plan = (): WorkshopData => ({
  ...createEmptyWorkshop(),
  workshop: { title: 'Tagung', description: '', date: '2026-10-12', startTime: '09:00' },
  items: [block('a'), makeGroup([block('g1'), block('g2')], { id: 'g' }), block('c')],
  days: [
    { id: 'day-1' },
    { id: 'day-2', date: '2026-10-13', startTime: '10:00', items: [block('x'), block('y')] },
  ],
});

let opCounter = 0;
const context = (data: WorkshopData, now: number, overrides: Partial<LiveActionContext> = {}): LiveActionContext => {
  const days: LiveDayPlan[] = ['day-1', 'day-2'].map((id) => liveDayPlan(data, id));
  opCounter += 1;
  return {
    now,
    day: days[0],
    getDay: (id) => days.find((day) => day.dayId === id) ?? null,
    findDayOfItem: (itemId) => days.find((day) => day.steps.some((step) => step.id === itemId || step.containers.some((c) => c.id === itemId))) ?? null,
    autoAdvance: true,
    opId: `op${opCounter}`,
    newRunId: () => 'run1',
    ...overrides,
  };
};

const apply = (base: LiveRunState | null, action: LiveAction, now: number, overrides: Partial<LiveActionContext> = {}) =>
  applyLiveAction(base, action, context(plan(), now, overrides));

const currentId = (run: LiveRunState, now: number) => {
  const day = liveDayPlan(plan(), run.dayId);
  const schedule = computeLiveSchedule(day.steps, run, now);
  return schedule.current === null ? null : schedule.steps[schedule.current].step.id;
};

describe('start', () => {
  it('follows the schedule on the day itself', () => {
    const run = apply(null, { type: 'start' }, local(9, 15))!;
    expect(run.origin).toBe(local(9));
    expect(run.anchor).toBeNull();
    expect(currentId(run, local(9, 15))).toBe('g1');
  });

  it('waits for the start when pressed shortly before it', () => {
    const run = apply(null, { type: 'start' }, local(8, 50))!;
    expect(run.origin).toBe(local(9));
    expect(currentId(run, local(8, 50))).toBeNull();
  });

  it('runs a rehearsal from now on another day', () => {
    const run = apply(null, { type: 'start' }, local(16, 0, 11))!;
    expect(run.origin).toBe(local(16, 0, 11));
    expect(currentId(run, local(16, 5, 11))).toBe('a');
  });

  it('does nothing while a run is going', () => {
    const run = apply(null, { type: 'start' }, local(9))!;
    expect(apply(run, { type: 'start' }, local(9, 1))).toBe(run);
  });
});

describe('jump', () => {
  it('pins the target to now and keeps the real clock on the scheduled day', () => {
    const run = apply(null, { type: 'jump', itemId: 'c' }, local(9, 5))!;
    expect(run.origin).toBe(local(9));
    expect(run.anchor).toEqual({ stepId: 'c', at: local(9, 5), offsetMin: 0, plannedStartMin: 30 });
    expect(currentId(run, local(9, 6))).toBe('c');
  });

  it('jumps to the first child of a group', () => {
    const run = apply(null, { type: 'jump', itemId: 'g' }, local(9, 5))!;
    expect(run.anchor?.stepId).toBe('g1');
  });

  it('starts a new run on the other day for an item of another day', () => {
    const first = apply(null, { type: 'start' }, local(9, 5))!;
    const run = apply(first, { type: 'jump', itemId: 'y' }, local(9, 6))!;
    expect(run.dayId).toBe('day-2');
    expect(run.runId).toBe('run1');
    // Not scheduled today: the run is shifted so that "y" starts now.
    expect(run.origin).toBe(local(9, 6) - 10 * MINUTE_MS);
    expect(currentId(run, local(9, 7))).toBe('y');
  });

  it('drops extensions of the target and later steps', () => {
    let run = apply(null, { type: 'start' }, local(9, 5))!;
    run = apply(run, { type: 'extend', ms: 5 * MINUTE_MS }, local(9, 6))!;
    expect(run.extendMs).toEqual({ a: 5 * MINUTE_MS });
    const back = apply(run, { type: 'jump', itemId: 'a' }, local(9, 7))!;
    expect(back.extendMs).toEqual({});
    const ahead = apply(run, { type: 'jump', itemId: 'c' }, local(9, 7))!;
    expect(ahead.extendMs).toEqual({ a: 5 * MINUTE_MS });
  });
});

describe('next and previous', () => {
  it('moves on to the next step now', () => {
    const run = apply(apply(null, { type: 'start' }, local(9, 2)), { type: 'next', fromStepId: 'a' }, local(9, 3))!;
    expect(currentId(run, local(9, 3))).toBe('g1');
    expect(run.anchor?.at).toBe(local(9, 3));
  });

  it('starts the awaited step while the run waits', () => {
    const run = apply(null, { type: 'start' }, local(8, 50))!;
    const started = apply(run, { type: 'next', fromStepId: 'a' }, local(8, 52))!;
    expect(currentId(started, local(8, 52))).toBe('a');
  });

  it('does nothing on the last step (a clicker pressed once too often must not end the run)', () => {
    const run = apply(null, { type: 'jump', itemId: 'c' }, local(9))!;
    expect(apply(run, { type: 'next', fromStepId: 'c' }, local(9, 1))).toBe(run);
    expect(currentId(run, local(9, 1))).toBe('c');
  });

  it('goes back to the step before', () => {
    const run = apply(apply(null, { type: 'start' }, local(9, 25)), { type: 'previous', fromStepId: 'g2' }, local(9, 26))!;
    expect(currentId(run, local(9, 26))).toBe('g1');
  });

  it('is not applied twice when someone else already moved on', () => {
    const run = apply(null, { type: 'start' }, local(9, 2))!;
    const byOther = apply(run, { type: 'next', fromStepId: 'a' }, local(9, 3))!;
    // The same press, re-applied to the newer state after a conflict:
    expect(apply(byOther, { type: 'next', fromStepId: 'a' }, local(9, 3))).toBe(byOther);
  });
});

describe('extend', () => {
  it('lengthens the current step and counts from now while it overruns', () => {
    const run = apply(null, { type: 'start' }, local(9, 1), { autoAdvance: false })!;
    expect(run.autoAdvance).toBe(false);
    expect(currentId(run, local(9, 13))).toBe('a');
    // 3 minutes past the end of "a" (09:10), +1 means one more minute from now.
    const extended = apply(run, { type: 'extend', ms: MINUTE_MS }, local(9, 13))!;
    expect(extended.extendMs.a).toBe(4 * MINUTE_MS);
  });

  it('shortens while more than that is left, and never ends a step', () => {
    const run = apply(null, { type: 'start' }, local(9, 5))!;
    const shortened = apply(run, { type: 'extend', ms: -MINUTE_MS }, local(9, 5))!;
    expect(shortened.extendMs.a).toBe(-MINUTE_MS);
    expect(currentId(shortened, local(9, 5))).toBe('a');
    // 30 s left: −1 would end the step (and auto-advance would skip on) – nothing happens.
    const late = local(9, 9) + 30_000;
    expect(apply(run, { type: 'extend', ms: -MINUTE_MS }, late)).toBe(run);
    // Exactly as much left as it would take: nothing either.
    expect(apply(run, { type: 'extend', ms: -MINUTE_MS }, local(9, 9))).toBe(run);
  });

  it('does not shorten a held step that overruns (its overrun would silently reset)', () => {
    const run = apply(null, { type: 'start' }, local(9, 1), { autoAdvance: false })!;
    expect(apply(run, { type: 'extend', ms: -MINUTE_MS }, local(9, 13))).toBe(run);
  });

  it('does nothing without a current step', () => {
    const run = apply(null, { type: 'start' }, local(8, 50))!;
    expect(apply(run, { type: 'extend', ms: MINUTE_MS }, local(8, 51))).toBe(run);
  });

  it('counts an extension once when re-applied with the same op id (rebase)', () => {
    const run = apply(null, { type: 'start' }, local(9, 1))!;
    const ctx = context(plan(), local(9, 2));
    const once = applyLiveAction(run, { type: 'extend', ms: MINUTE_MS }, ctx)!;
    expect(applyLiveAction(once, { type: 'extend', ms: MINUTE_MS }, ctx)).toBe(once);
    // Another person's extension meanwhile: re-applying ours on top keeps both.
    const other = apply(run, { type: 'extend', ms: 5 * MINUTE_MS }, local(9, 2))!;
    expect(applyLiveAction(other, { type: 'extend', ms: MINUTE_MS }, ctx)!.extendMs.a).toBe(6 * MINUTE_MS);
  });
});

describe('pause, resume, stop, auto-advance', () => {
  it('resumes where it paused', () => {
    const run = apply(null, { type: 'start' }, local(9, 2))!;
    const paused = apply(run, { type: 'pause' }, local(9, 4))!;
    expect(paused.pausedAt).toBe(local(9, 4));
    const resumed = apply(paused, { type: 'resume' }, local(9, 10))!;
    expect(resumed.pausedAt).toBeNull();
    expect(resumed.extendMs.a).toBe(6 * MINUTE_MS);
    expect(currentId(resumed, local(9, 15))).toBe('a');
  });

  it('stops with an end time', () => {
    const run = apply(null, { type: 'start' }, local(9, 2))!;
    expect(apply(run, { type: 'stop' }, local(9, 3))!.endedAt).toBe(local(9, 3));
  });

  it('switching auto-advance off keeps the running step (no fall-back to a finished one)', () => {
    const schedule = (run: LiveRunState, now: number) => computeLiveSchedule(liveDayPlan(plan(), 'day-1').steps, run, now);
    const run = apply(null, { type: 'start' }, local(9))!;
    expect(currentId(run, local(9, 25))).toBe('g2');
    const off = apply(run, { type: 'setAutoAdvance', value: false }, local(9, 25))!;
    expect(off.autoAdvance).toBe(false);
    expect(currentId(off, local(9, 25))).toBe('g2');
    const now = schedule(off, local(9, 25));
    expect(now.steps[now.current!].overrunMs).toBe(0);
    expect(now.delayMs).toBe(0);
    // It is held at its end from then on.
    expect(currentId(off, local(9, 34))).toBe('g2');
    expect(schedule(off, local(9, 34)).steps[schedule(off, local(9, 34)).current!].overrunMs).toBe(4 * MINUTE_MS);

    // The same for the implicit run and after a jump.
    const implicit = implicitAutoRun(liveDayPlan(plan(), 'day-1'), local(9, 25))!;
    expect(currentId(apply(implicit, { type: 'setAutoAdvance', value: false }, local(9, 25))!, local(9, 25))).toBe('g2');
    const jumped = apply(null, { type: 'jump', itemId: 'a' }, local(9))!;
    expect(currentId(apply(jumped, { type: 'setAutoAdvance', value: false }, local(9, 15))!, local(9, 15))).toBe('g1');
  });

  it('switching auto-advance off while waiting keeps waiting for the same step', () => {
    const run = apply(null, { type: 'start' }, local(8, 50))!;
    const off = apply(run, { type: 'setAutoAdvance', value: false }, local(8, 52))!;
    expect(currentId(off, local(8, 55))).toBeNull();
    expect(currentId(off, local(9, 5))).toBe('a');
  });

  it('a late start without auto-advance continues where the plan is', () => {
    const run = apply(null, { type: 'start' }, local(9, 25), { autoAdvance: false })!;
    expect(run.autoAdvance).toBe(false);
    expect(currentId(run, local(9, 25))).toBe('g2');
  });

  it('switching auto-advance on ends a held step now instead of skipping ahead', () => {
    let run = apply(null, { type: 'start' }, local(9, 1))!;
    run = apply(run, { type: 'setAutoAdvance', value: false }, local(9, 2))!;
    run = apply(run, { type: 'setAutoAdvance', value: true }, local(9, 14))!;
    expect(run.extendMs.a).toBe(4 * MINUTE_MS);
    expect(currentId(run, local(9, 14))).toBe('g1');
  });
});

describe('implicit run', () => {
  const day = () => liveDayPlan(plan(), 'day-1');

  it('runs inside the scheduled window only', () => {
    expect(implicitAutoRun(day(), local(8, 59))).toBeNull();
    expect(implicitAutoRun(day(), local(9, 10))).toMatchObject({ origin: local(9), anchor: null, autoAdvance: true });
    expect(implicitAutoRun(day(), local(9, 40))).toBeNull();
  });

  it('stays off after a stop in the window, not after a stop before it', () => {
    const stoppedEarly = { ...apply(null, { type: 'start' }, local(7))!, endedAt: local(7, 30) };
    expect(implicitAutoRun(day(), local(9, 10), [stoppedEarly])).not.toBeNull();
    const stoppedInWindow = { ...stoppedEarly, endedAt: local(9, 5) };
    expect(implicitAutoRun(day(), local(9, 10), [stoppedInWindow])).toBeNull();
  });
});

describe('expiry', () => {
  it('expires a stopped run after the expiry time', () => {
    const run = { ...apply(null, { type: 'start' }, local(9))!, endedAt: local(9, 30) };
    expect(isRunExpired(run, local(9, 30) + LIVE_EXPIRY_MS - 1, null)).toBe(false);
    expect(isRunExpired(run, local(9, 30) + LIVE_EXPIRY_MS + 1, null)).toBe(true);
  });

  it('expires a run soon after its last step ended by itself', () => {
    const run = apply(null, { type: 'start' }, local(9))!;
    const steps = liveDayPlan(plan(), 'day-1').steps;
    expect(isRunExpired(run, local(9, 40), steps)).toBe(false);
    expect(isRunExpired(run, local(9, 40) + LIVE_ENDED_LINGER_MS - 1, steps)).toBe(false);
    expect(isRunExpired(run, local(9, 40) + LIVE_ENDED_LINGER_MS + 1, steps)).toBe(true);
    // A held last step (auto-advance off) has not ended: it stays.
    const held = apply(run, { type: 'setAutoAdvance', value: false }, local(9, 35))!;
    expect(isRunExpired(held, local(9, 40) + LIVE_ENDED_LINGER_MS + 1, steps)).toBe(false);
  });

  it('a run that finished early keeps the scheduled window from restarting it', () => {
    const day = liveDayPlan(plan(), 'day-1');
    // Jumped to the last step at 09:05: over at 09:15, the window lasts until 09:40.
    const early = apply(null, { type: 'jump', itemId: 'c' }, local(9, 5))!;
    expect(implicitAutoRun(day, local(9, 30), [early])).toBeNull();
  });
});

describe('parseLiveRun and compactRun', () => {
  it('accepts a valid run and rejects garbage', () => {
    const run = apply(null, { type: 'start' }, local(9))!;
    expect(parseLiveRun(JSON.parse(JSON.stringify(run)))).toEqual(run);
    expect(parseLiveRun(null)).toBeNull();
    expect(parseLiveRun({ ...run, v: 2 })).toBeNull();
    expect(parseLiveRun({ ...run, origin: 'soon' })).toBeNull();
    expect(parseLiveRun({ ...run, anchor: { stepId: 'a' } })).toBeNull();
    expect(parseLiveRun({ ...run, extendMs: { a: 'x', b: 60_000 } })?.extendMs).toEqual({ b: 60_000 });
  });

  it('drops extensions of deleted steps and stays below the size limit', () => {
    const steps = liveDayPlan(plan(), 'day-1').steps;
    const run = { ...apply(null, { type: 'start' }, local(9))!, extendMs: { a: 60_000, gone: 60_000 } };
    expect(compactRun(run, steps).extendMs).toEqual({ a: 60_000 });
    const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`x${'y'.repeat(60)}${i}`, 1]));
    const manySteps = Object.keys(many).map((id, i) => ({ ...steps[0], id, plannedStartMin: i }));
    const compacted = compactRun({ ...run, extendMs: many }, manySteps);
    expect(new TextEncoder().encode(JSON.stringify(compacted)).length).toBeLessThanOrEqual(6000);
  });
});
