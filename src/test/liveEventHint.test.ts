/**
 * The `event` hint of `PUT …/live` (docs/API.md, „Live-Zustand“): only what the
 * server accepts (otherwise it would answer 422 and the Live Mode write fails).
 */
import { describe, expect, it } from 'vitest';
import { liveEventHint } from '@/lib/liveEventHint';
import type { LiveRunState } from '@/lib/liveRun';
import type { LiveStep } from '@/lib/liveSchedule';

const step = (id: string, start: number): LiveStep => ({
  id, kind: 'block', title: id, containers: [], plannedStartMin: start, plannedDurationMin: 10, holdPoint: false,
});
const steps = [step('a', 0), step('b', 10), step('c', 20)];
/** A run that is at `stepId` since `at` (as after a jump there). */
const run = (stepId: string, at: number): LiveRunState => ({
  v: 1, runId: 'r', dayId: 'd', origin: at, extendMs: {}, pausedAt: null, autoAdvance: true, endedAt: null, ops: [],
  anchor: { stepId, at, offsetMin: 0, plannedStartMin: steps.find((s) => s.id === stepId)!.plannedStartMin },
});

describe('liveEventHint', () => {
  it('names the block a jump, „Weiter“ or „Zurück“ leads to', () => {
    expect(liveEventHint({ type: 'jump', itemId: 'b' }, null, null, 0)).toEqual({ type: 'jump', itemId: 'b' });
    const at = Date.UTC(2026, 11, 16, 9);
    expect(liveEventHint({ type: 'next', fromStepId: 'a' }, run('b', at), steps, at)).toEqual({ type: 'next', itemId: 'b' });
    expect(liveEventHint({ type: 'previous', fromStepId: 'c' }, run('b', at), steps, at)).toEqual({ type: 'previous', itemId: 'b' });
    // Without a run or steps the server logs the step without a block.
    expect(liveEventHint({ type: 'next', fromStepId: 'a' }, null, steps, at)).toEqual({ type: 'next' });
  });

  it('leaves out what the server would refuse', () => {
    expect(liveEventHint({ type: 'jump', itemId: 'x'.repeat(65) }, null, null, 0)).toEqual({ type: 'jump' });
    expect(liveEventHint({ type: 'jump', itemId: 'a\u0007' }, null, null, 0)).toEqual({ type: 'jump' });
    expect(liveEventHint({ type: 'extend', ms: 0 }, null, null, 0)).toBeNull();
    expect(liveEventHint({ type: 'extend', ms: 1.5 }, null, null, 0)).toBeNull();
    expect(liveEventHint({ type: 'extend', ms: 86_400_001 }, null, null, 0)).toBeNull();
    expect(liveEventHint({ type: 'extend', ms: -60_000 }, null, null, 0)).toEqual({ type: 'extend', ms: -60_000 });
  });

  it('sends pause, resume and auto-advance; nothing for start, stop and undo', () => {
    expect(liveEventHint({ type: 'pause' }, null, null, 0)).toEqual({ type: 'pause' });
    expect(liveEventHint({ type: 'resume' }, null, null, 0)).toEqual({ type: 'resume' });
    expect(liveEventHint({ type: 'setAutoAdvance', value: true }, null, null, 0)).toEqual({ type: 'setAutoAdvance', value: true });
    expect(liveEventHint({ type: 'start' }, null, null, 0)).toBeNull();
    expect(liveEventHint({ type: 'stop' }, null, null, 0)).toBeNull();
    expect(liveEventHint({ type: 'replace' }, null, null, 0)).toBeNull();
  });
});
