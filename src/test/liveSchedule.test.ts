import { describe, expect, it } from 'vitest';
import {
  buildLiveSteps,
  computeItemStates,
  computeItemTimes,
  computeLiveSchedule,
  describeStep,
  MINUTE_MS,
  resolveJumpTarget,
  type LiveRunTiming,
} from '@/lib/liveSchedule';
import { countdownOf } from '@/lib/liveFormat';
import { calculateBlockTime, calculateNestedBlockTime } from '@/lib/workshopUtils';
import { timeToMinutes } from '@/lib/clock-time';
import { makeBlock, makeBreakout, makeGroup } from './test-helpers';

const ORIGIN = Date.UTC(2026, 9, 12, 9, 0);
const at = (min: number) => ORIGIN + min * MINUTE_MS;
const run = (overrides: Partial<LiveRunTiming> = {}): LiveRunTiming => ({
  origin: ORIGIN,
  anchor: null,
  extendMs: {},
  pausedAt: null,
  autoAdvance: true,
  ...overrides,
});

const block = (id: string, duration: number, extra: Parameters<typeof makeBlock>[0] = {}) =>
  makeBlock({ id, title: id.toUpperCase(), duration, ...extra });

describe('buildLiveSteps', () => {
  it('turns blocks, group children and breakouts into steps', () => {
    const steps = buildLiveSteps([
      block('a', 10),
      makeGroup([block('g1', 5), block('g2', 5)], { id: 'g', title: 'G' }),
      makeBreakout([block('r0', 20, { laneIndex: 0 }), block('r1', 15, { laneIndex: 1 })], { id: 'br', duration: 20 }),
      makeGroup([], { id: 'empty', duration: 7 }),
    ], '09:00');
    expect(steps.map((step) => [step.id, step.kind, step.plannedStartMin, step.plannedDurationMin])).toEqual([
      ['a', 'block', 0, 10],
      ['g1', 'block', 10, 5],
      ['g2', 'block', 15, 5],
      ['br', 'breakout', 20, 20],
      ['empty', 'group', 40, 7],
    ]);
    expect(steps[1].containers).toEqual([{ id: 'g', title: 'G', kind: 'group' }]);
    expect(steps[3].lanes?.map((lane) => [lane.id, lane.laneIndex, lane.offsetMin, lane.isLastInLane])).toEqual([
      ['r0', 0, 0, true],
      ['r1', 1, 0, true],
    ]);
  });

  it('gives a locked group its own span, like the times on the cards', () => {
    const items = [
      block('a', 10),
      makeGroup([block('g1', 10)], { id: 'g', duration: 30, durationLocked: true }),
      block('after', 10),
    ];
    const steps = buildLiveSteps(items, '09:00');
    const after = steps.find((step) => step.id === 'after')!;
    expect(after.plannedStartMin).toBe(timeToMinutes(calculateBlockTime('09:00', items, 2)!) - 540);
    expect(after.plannedStartMin).toBe(40);
    // The group's spare time before it is a planned gap: a delay is absorbed there.
    expect(after.holdPoint).toBe(true);
  });

  it('uses fixed start times as anchors and hold points', () => {
    const items = [block('a', 10), block('b', 10, { fixedStartTime: '09:30' }), block('c', 10)];
    const steps = buildLiveSteps(items, '09:00');
    expect(steps.map((step) => [step.id, step.plannedStartMin, step.holdPoint])).toEqual([
      ['a', 0, false],
      ['b', 30, true],
      ['c', 40, false],
    ]);
  });

  it('matches the nested times of a breakout inside a group', () => {
    const breakout = makeBreakout(
      [block('x', 10, { laneIndex: 0 }), block('y', 5, { laneIndex: 0, fixedStartTime: '09:40' })],
      { id: 'br', duration: 45 },
    );
    const group = makeGroup([block('g1', 15), breakout], { id: 'g' });
    const steps = buildLiveSteps([group], '09:00');
    const step = steps.find((candidate) => candidate.id === 'br')!;
    const breakoutTime = calculateNestedBlockTime('09:00', group, 1)!;
    expect(step.plannedStartMin).toBe(timeToMinutes(breakoutTime) - 540);
    expect(step.lanes?.map((lane) => step.plannedStartMin + lane.offsetMin)).toEqual([
      timeToMinutes(calculateNestedBlockTime(breakoutTime, breakout, 0)!) - 540,
      timeToMinutes(calculateNestedBlockTime(breakoutTime, breakout, 1)!) - 540,
    ]);
  });

  it('makes each block of a same-in-all breakout a step', () => {
    const steps = buildLiveSteps([
      makeBreakout([block('p1', 10, { laneIndex: 0 }), block('p2', 15, { laneIndex: 0 })], {
        id: 'same', title: 'Räume', duration: 30, sameInAllBreakouts: true, lanes: 3,
      }),
      block('after', 5),
    ], null);
    expect(steps.map((step) => [step.id, step.plannedStartMin])).toEqual([['p1', 0], ['p2', 10], ['after', 30]]);
    expect(steps[0].containers).toEqual([{ id: 'same', title: 'Räume', kind: 'breakout' }]);
    expect(steps[2].holdPoint).toBe(true);
  });

  it('ignores fixed start times without a day start time', () => {
    const steps = buildLiveSteps([block('a', 10), block('b', 10, { fixedStartTime: '11:00' })], null);
    expect(steps.map((step) => step.plannedStartMin)).toEqual([0, 10]);
  });
});

describe('computeLiveSchedule', () => {
  const steps = buildLiveSteps([block('a', 10), block('b', 10), block('c', 10)], '09:00');

  it('follows the plan without adjustments', () => {
    const schedule = computeLiveSchedule(steps, run(), at(15));
    expect(schedule.steps.map((entry) => entry.state)).toEqual(['past', 'current', 'future']);
    expect(schedule.current).toBe(1);
    expect(schedule.upcoming).toBe(2);
    expect(schedule.previous).toBe(0);
    expect(schedule.delayMs).toBe(0);
    expect(schedule.projectedEndMs).toBe(at(30));
    expect(schedule.planPositionMin).toBe(15);
  });

  it('carries an extension forward to the later steps', () => {
    const schedule = computeLiveSchedule(steps, run({ extendMs: { b: 5 * MINUTE_MS } }), at(15));
    expect(schedule.steps[1].endMs).toBe(at(25));
    expect(schedule.steps[2].startMs).toBe(at(25));
    expect(schedule.delayMs).toBe(5 * MINUTE_MS);
    expect(schedule.projectedEndMs).toBe(at(35));
  });

  it('restarts the anchored step and shifts everything after it', () => {
    const schedule = computeLiveSchedule(
      steps,
      run({ anchor: { stepId: 'a', at: at(4), offsetMin: 0, plannedStartMin: 0 } }),
      at(6),
    );
    expect(schedule.current).toBe(0);
    expect(schedule.steps[1].startMs).toBe(at(14));
  });

  it('never shows the step just jumped to as still to come when the clock lags behind the anchor', () => {
    // E.g. the clock offset to the server was measured anew right after the jump.
    const schedule = computeLiveSchedule(
      steps,
      run({ anchor: { stepId: 'b', at: at(12), offsetMin: 0, plannedStartMin: 10 } }),
      at(12) - 400,
    );
    expect(schedule.effectiveNow).toBe(at(12));
    expect(schedule.steps.map((entry) => entry.state)).toEqual(['past', 'current', 'future']);
    expect(schedule.waitingUntilMs).toBeNull();
    expect(countdownOf(schedule, at(12) - 400)).toMatchObject({ state: 'normal', ms: 10 * MINUTE_MS });
  });

  it('treats steps before a later anchor as past (jump ahead)', () => {
    const schedule = computeLiveSchedule(
      steps,
      run({ anchor: { stepId: 'c', at: at(3), offsetMin: 0, plannedStartMin: 20 } }),
      at(3),
    );
    expect(schedule.steps.map((entry) => entry.state)).toEqual(['past', 'past', 'current']);
    expect(schedule.delayMs).toBe(-17 * MINUTE_MS);
    expect(schedule.previous).toBe(1);
  });

  it('falls back to the next step when the anchored step was deleted', () => {
    const schedule = computeLiveSchedule(
      buildLiveSteps([block('a', 10), block('c', 10)], '09:00'),
      run({ anchor: { stepId: 'b', at: at(12), offsetMin: 0, plannedStartMin: 10 } }),
      at(12),
    );
    expect(schedule.steps[0].state).toBe('past');
    expect(schedule.steps[1].state).toBe('current');
    expect(schedule.steps[1].startMs).toBe(at(12));
  });

  it('lets a gap before a fixed start absorb a delay', () => {
    const fixed = buildLiveSteps([block('a', 10), block('b', 10, { fixedStartTime: '09:30' })], '09:00');
    const late = computeLiveSchedule(fixed, run({ extendMs: { a: 15 * MINUTE_MS } }), at(5));
    expect(late.steps[1].startMs).toBe(at(30));
    const veryLate = computeLiveSchedule(fixed, run({ extendMs: { a: 25 * MINUTE_MS } }), at(5));
    expect(veryLate.steps[1].startMs).toBe(at(35));
  });

  it('waits at a hold point when the run is early', () => {
    const fixed = buildLiveSteps([block('a', 10), block('b', 10, { fixedStartTime: '09:30' })], '09:00');
    const schedule = computeLiveSchedule(fixed, run(), at(20));
    expect(schedule.current).toBeNull();
    expect(schedule.upcoming).toBe(1);
    expect(schedule.waitingUntilMs).toBe(at(30));
    expect(schedule.ended).toBe(false);
    expect(schedule.delayMs).toBe(0);
    expect(schedule.planPositionMin).toBe(20);
  });

  it('starts a planned overlap only when the step before ends', () => {
    const overlap = buildLiveSteps([block('a', 40), block('b', 10, { fixedStartTime: '09:30' })], '09:00');
    const schedule = computeLiveSchedule(overlap, run(), at(35));
    expect(schedule.current).toBe(0);
    expect(schedule.steps[1].startMs).toBe(at(40));
  });

  it('holds the step past its end without auto-advance', () => {
    const schedule = computeLiveSchedule(steps, run({ autoAdvance: false }), at(13));
    expect(schedule.current).toBe(0);
    expect(schedule.steps[0].overrunMs).toBe(3 * MINUTE_MS);
    expect(schedule.steps[1].state).toBe('future');
    expect(schedule.steps[1].startMs).toBe(at(13));
    expect(schedule.delayMs).toBe(3 * MINUTE_MS);
    expect(schedule.projectedEndMs).toBe(at(33));
    expect(schedule.planPositionMin).toBe(10);
  });

  it('freezes the clock while paused', () => {
    const schedule = computeLiveSchedule(steps, run({ pausedAt: at(5) }), at(50));
    expect(schedule.paused).toBe(true);
    expect(schedule.effectiveNow).toBe(at(5));
    expect(schedule.current).toBe(0);
  });

  it('skips zero-length steps for "next" and never makes them current', () => {
    const withZero = buildLiveSteps([block('a', 10), block('zero', 0), block('c', 10)], '09:00');
    const schedule = computeLiveSchedule(withZero, run(), at(5));
    expect(schedule.upcoming).toBe(2);
    const atBoundary = computeLiveSchedule(withZero, run(), at(10));
    expect(atBoundary.steps[1].state).toBe('past');
    expect(atBoundary.current).toBe(2);
    expect(atBoundary.previous).toBe(0);
  });

  it('ends after the last step', () => {
    const schedule = computeLiveSchedule(steps, run(), at(31));
    expect(schedule.ended).toBe(true);
    expect(schedule.current).toBeNull();
    expect(schedule.previous).toBe(2);
    expect(schedule.planPositionMin).toBe(30);
  });

  it('extends a breakout as a whole', () => {
    const breakoutSteps = buildLiveSteps([
      makeBreakout([block('r0', 10, { laneIndex: 0 }), block('r1', 20, { laneIndex: 1 })], { id: 'br', duration: 20 }),
      block('after', 10),
    ], '09:00');
    const schedule = computeLiveSchedule(breakoutSteps, run({ extendMs: { br: 5 * MINUTE_MS } }), at(22));
    expect(schedule.current).toBe(0);
    expect(schedule.steps[1].startMs).toBe(at(25));
    const states = computeItemStates(schedule);
    expect(states.get('r0')).toBe('current');
    expect(states.get('r1')).toBe('current');
  });
});

describe('resolveJumpTarget', () => {
  const steps = buildLiveSteps([
    makeGroup([block('g1', 5), block('g2', 5)], { id: 'g' }),
    makeBreakout([block('r0a', 10, { laneIndex: 0 }), block('r0b', 10, { laneIndex: 0 }), block('r1', 20, { laneIndex: 1 })], { id: 'br', duration: 20 }),
    makeBreakout([block('s1', 5, { laneIndex: 0 })], { id: 'same', sameInAllBreakouts: true, duration: 5 }),
  ], null);

  it('leads a group to its first child', () => {
    expect(resolveJumpTarget(steps, 'g')).toEqual({ index: 0, offsetMin: 0 });
    expect(resolveJumpTarget(steps, 'g2')).toEqual({ index: 1, offsetMin: 0 });
  });

  it('leads a room block to its breakout at its offset', () => {
    expect(resolveJumpTarget(steps, 'r0b')).toEqual({ index: 2, offsetMin: 10 });
    expect(resolveJumpTarget(steps, 'br')).toEqual({ index: 2, offsetMin: 0 });
  });

  it('leads a same-in-all breakout to its first block', () => {
    expect(resolveJumpTarget(steps, 'same')).toEqual({ index: 3, offsetMin: 0 });
    expect(resolveJumpTarget(steps, 'unknown')).toBeNull();
  });

  it('starts all rooms from the chosen block on', () => {
    const target = resolveJumpTarget(steps, 'r0b')!;
    const schedule = computeLiveSchedule(steps, run({
      anchor: { stepId: steps[target.index].id, at: at(0), offsetMin: target.offsetMin, plannedStartMin: 10 },
    }), at(1));
    const states = computeItemStates(schedule);
    expect(states.get('r0a')).toBe('past');
    expect(states.get('r0b')).toBe('current');
    expect(states.get('r1')).toBe('current');
    expect(schedule.steps[2].endMs).toBe(at(10));
  });
});

describe('item states and times', () => {
  it('marks a group current while one of its children runs, and in its spare time', () => {
    const items = [
      makeGroup([block('g1', 10)], { id: 'g', duration: 20, durationLocked: true }),
      block('after', 10),
    ];
    const steps = buildLiveSteps(items, '09:00');
    expect(computeItemStates(computeLiveSchedule(steps, run(), at(5))).get('g')).toBe('current');
    const inSlack = computeItemStates(computeLiveSchedule(steps, run(), at(15)));
    expect(inSlack.get('g1')).toBe('past');
    expect(inSlack.get('g')).toBe('current');
    const after = computeItemStates(computeLiveSchedule(steps, run(), at(25)));
    expect(after.get('g')).toBe('past');
    expect(after.get('after')).toBe('current');
  });

  it('moves room blocks along and keeps the last one current until the breakout ends', () => {
    const steps = buildLiveSteps([
      makeBreakout([block('a1', 10, { laneIndex: 0 }), block('a2', 10, { laneIndex: 0 }), block('b1', 5, { laneIndex: 1 })], { id: 'br', duration: 20 }),
    ], null);
    const states = computeItemStates(computeLiveSchedule(steps, run(), at(12)));
    expect(states.get('a1')).toBe('past');
    expect(states.get('a2')).toBe('current');
    expect(states.get('b1')).toBe('current');
  });

  it('projects start times with their shift from the plan', () => {
    const steps = buildLiveSteps([block('a', 10), block('b', 10)], '09:00');
    const times = computeItemTimes(computeLiveSchedule(steps, run({ extendMs: { a: 3 * MINUTE_MS } }), at(1)));
    expect(times.get('b')).toEqual({ startMs: at(13), endMs: at(23), shiftMs: 3 * MINUTE_MS });
  });
});

describe('describeStep', () => {
  it('names the container and the block', () => {
    const steps = buildLiveSteps([makeGroup([block('c1', 5)], { id: 'g', title: 'Group' })], null);
    expect(describeStep(steps[0], '(untitled)')).toBe('Group → C1');
  });

  it('names the blocks the rooms run', () => {
    const steps = buildLiveSteps([
      makeBreakout([block('l0', 10, { laneIndex: 0, title: 'Task' }), block('l1', 10, { laneIndex: 1, title: 'Task' })], { id: 'br', title: 'Breakout', duration: 20 }),
      makeBreakout([block('m0', 10, { laneIndex: 0, title: 'Discuss' }), block('m1', 10, { laneIndex: 1, title: 'Plan' })], { id: 'br2', title: 'Breakout', duration: 20 }),
    ], null);
    expect(describeStep(steps[0], '?', 5)).toBe('Breakout → Task ×2');
    expect(describeStep(steps[1], '?', 5)).toBe('Breakout → Discuss / Plan');
  });

  it('replaces empty titles', () => {
    const steps = buildLiveSteps([block('a', 5, { title: '  ' })], null);
    expect(describeStep(steps[0], '(untitled)')).toBe('(untitled)');
  });
});
