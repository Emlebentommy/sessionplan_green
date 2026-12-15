/**
 * The Live bar, its countdown and the cards' live status, from a given run:
 * countdown format and states, the controls by permission, the one-second
 * tick that needs no re-render of the bar's parent.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayModeState } from '@/hooks/useLiveDay';
import { countdownParts, formatClockTime, formatCountdown, countdownOf } from '@/lib/liveFormat';
import { buildLiveSteps, computeLiveSchedule, MINUTE_MS } from '@/lib/liveSchedule';
import type { LiveRunState } from '@/lib/liveRun';
import { PlayModeBar } from '@/modules/planner/PlayModeBar';
import { PlannerLiveContext, type PlannerLive } from '@/modules/planner/plannerLive';
import { LiveCardStatus } from '@/modules/timeline/atoms/LiveCardStatus';
import { makeBlock } from './test-helpers';

const NOW = new Date(2026, 9, 12, 10, 0).getTime();

const steps = buildLiveSteps([
  makeBlock({ id: 'a', title: 'Begrüßung', duration: 10 }),
  makeBlock({ id: 'b', title: 'Antrag A1', duration: 20 }),
], null);

const run = (overrides: Partial<LiveRunState> = {}): LiveRunState => ({
  v: 1, runId: 'r', dayId: 'day-1', origin: NOW, anchor: null, extendMs: {}, pausedAt: null,
  autoAdvance: true, endedAt: null, ops: [], ...overrides,
});

/** Live Mode at `now` (the clock is set there too: the countdown reads it). */
const playModeAt = (now: number, runState = run(), overrides: Partial<PlayModeState> = {}): PlayModeState => {
  vi.setSystemTime(now);
  const schedule = computeLiveSchedule(steps, runState, now);
  const at = (index: number | null) => (index === null ? null : schedule.steps[index]);
  return {
    isActive: true, run: runState, day: { dayId: 'day-1', date: null, startTime: null, steps }, schedule,
    current: at(schedule.current), upcoming: at(schedule.upcoming), previous: at(schedule.previous),
    blockPlayStates: new Map(), itemInfo: new Map(), planPositionMin: schedule.planPositionMin,
    soundPulse: 0, canControl: true, isShared: false, isFollowing: false, isHidden: false, controlledBy: null,
    syncState: 'synced', skewMs: 0, canUndo: false,
    activate: vi.fn(), deactivate: vi.fn(), jumpTo: vi.fn(() => true), next: vi.fn(), previousStep: vi.fn(),
    extend: vi.fn(), togglePause: vi.fn(), setAutoAdvance: vi.fn(), undo: vi.fn(),
    ...overrides,
  };
};

const renderBar = (playMode: PlayModeState) => render(
  <PlayModeBar
    playMode={playMode}
    soundsEnabled={false}
    onToggleSounds={vi.fn()}
    follow
    onFollowChange={vi.fn()}
    onBackToCurrent={vi.fn()}
    onOpenPresenter={vi.fn()}
    jumpMenuOpen={false}
    onJumpMenuOpenChange={vi.fn()}
  />,
);

const countdown = () => document.querySelector('[data-live-countdown]')!;

beforeEach(() => vi.useFakeTimers({ now: NOW }));
afterEach(() => vi.useRealTimers());

describe('formatCountdown', () => {
  it('shows minutes and seconds, hours when needed, rounded up while counting down', () => {
    expect(formatCountdown(9 * MINUTE_MS + 59_400)).toBe('10:00');
    expect(formatCountdown(61_000)).toBe('01:01');
    expect(formatCountdown(500)).toBe('00:01');
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(65 * MINUTE_MS)).toBe('1:05:00');
    expect(formatCountdown(2_500, false)).toBe('00:02');
  });

  it('splits a countdown into hours, minutes and seconds for the spoken form', () => {
    expect(countdownParts(3 * MINUTE_MS + 55_000)).toEqual({ hours: 0, minutes: 3, seconds: 55 });
    expect(countdownParts(65 * MINUTE_MS + 500)).toEqual({ hours: 1, minutes: 5, seconds: 1 });
    expect(countdownParts(2_500, false)).toEqual({ hours: 0, minutes: 0, seconds: 2 });
  });

  it('shows projected clock times to the nearest minute, like the cards', () => {
    const at = new Date(2026, 9, 12, 18, 9, 40).getTime();
    expect(formatClockTime(at, 'de')).toBe('18:10');
    expect(formatClockTime(at - 20_000, 'de')).toBe('18:09');
  });
});

describe('the countdown', () => {
  it('runs down every second on its own', () => {
    renderBar(playModeAt(NOW));
    expect(countdown()).toHaveAttribute('data-state', 'normal');
    expect(within(countdown() as HTMLElement).getByRole('timer')).toHaveTextContent('10:00');
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(within(countdown() as HTMLElement).getByRole('timer')).toHaveTextContent('09:59');
  });

  it('warns shortly before the end', () => {
    renderBar(playModeAt(NOW + 8 * MINUTE_MS + 30_000));
    expect(countdown()).toHaveAttribute('data-state', 'warning');
    expect(screen.getByRole('timer')).toHaveTextContent('01:30');
  });

  it('counts the overrun of a held step, without blinking digits', () => {
    renderBar(playModeAt(NOW + 12 * MINUTE_MS, run({ autoAdvance: false })));
    expect(countdown()).toHaveAttribute('data-state', 'overrun');
    expect(screen.getByRole('timer')).toHaveTextContent('+02:00');
    expect(screen.getByRole('timer').className).not.toMatch(/animate/);
  });

  it('shows a pause during an overrun as a pause, with the overrun', () => {
    renderBar(playModeAt(NOW + 14 * MINUTE_MS, run({ autoAdvance: false, pausedAt: NOW + 12 * MINUTE_MS + 16_000 })));
    expect(countdown()).toHaveAttribute('data-state', 'paused');
    expect(screen.getByRole('timer')).toHaveTextContent('+02:16');
    expect(screen.getByText('countdown.pausedOverrun')).toBeInTheDocument();
  });

  it('names the time as a duration for screen readers', () => {
    renderBar(playModeAt(NOW + 3 * MINUTE_MS + 55_000));
    // i18n returns keys here: caption + spoken minutes and seconds.
    expect(screen.getByRole('timer')).toHaveAttribute('aria-label', 'countdown.timerAria');
  });

  it('stands still while paused', () => {
    renderBar(playModeAt(NOW + 5 * MINUTE_MS, run({ pausedAt: NOW + 3 * MINUTE_MS })));
    expect(countdown()).toHaveAttribute('data-state', 'paused');
    expect(screen.getByRole('timer')).toHaveTextContent('07:00');
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(screen.getByRole('timer')).toHaveTextContent('07:00');
  });

  it('waits for a later start', () => {
    renderBar(playModeAt(NOW - 4 * MINUTE_MS - 12_000));
    expect(countdown()).toHaveAttribute('data-state', 'waiting');
    expect(screen.getByRole('timer')).toHaveTextContent('04:12');
    expect(screen.getByRole('button', { name: 'controls.startNow' })).toBeInTheDocument();
  });

  it('knows the end of the session', () => {
    expect(countdownOf(computeLiveSchedule(steps, run(), NOW + 31 * MINUTE_MS), NOW + 31 * MINUTE_MS).state).toBe('ended');
    renderBar(playModeAt(NOW + 31 * MINUTE_MS));
    expect(screen.getByText('bar.sessionEnded')).toBeInTheDocument();
  });
});

describe('the bar', () => {
  it('shows what runs, what comes next and the delay', () => {
    renderBar(playModeAt(NOW + MINUTE_MS, run({ extendMs: { a: 7 * MINUTE_MS } })));
    expect(screen.getByText('Begrüßung')).toBeInTheDocument();
    expect(document.querySelector('[data-live-next]')).toHaveTextContent('Antrag A1');
    const delay = document.querySelector('[data-live-delay]')!;
    expect(delay).toHaveAttribute('data-live-delay', '7');
    // The short "+7 Min" is spoken in full; a solid chip keeps its contrast on the translucent bar.
    expect(within(delay as HTMLElement).getByText('bar.behindLong')).toHaveClass('sr-only');
    expect(delay).toHaveClass('bg-card', 'text-warning-text');
  });

  it('keeps the two buttons of followers in the first row', () => {
    renderBar(playModeAt(NOW + MINUTE_MS, run(), { canControl: false, isFollowing: true, isShared: true }));
    const layout = document.querySelector('[data-live-bar] > div')!;
    expect(layout).toHaveClass('flex-row');
    expect(layout).not.toHaveClass('flex-col');
  });

  it('offers the controls to those who run Live Mode', () => {
    const playMode = playModeAt(NOW + MINUTE_MS);
    renderBar(playMode);
    fireEvent.click(screen.getByRole('button', { name: 'controls.extend1' }));
    fireEvent.click(screen.getByRole('button', { name: 'controls.extend5' }));
    fireEvent.click(screen.getByRole('button', { name: 'controls.shorten1' }));
    fireEvent.click(screen.getByRole('button', { name: 'controls.next' }));
    fireEvent.click(screen.getByRole('button', { name: 'controls.pause' }));
    expect(playMode.extend).toHaveBeenNthCalledWith(1, MINUTE_MS);
    expect(playMode.extend).toHaveBeenNthCalledWith(2, 5 * MINUTE_MS);
    expect(playMode.extend).toHaveBeenNthCalledWith(3, -MINUTE_MS);
    expect(playMode.next).toHaveBeenCalledOnce();
    expect(playMode.togglePause).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'controls.next' })).toHaveAttribute('aria-keyshortcuts', 'ArrowRight PageDown');
  });

  it('does not shorten below a minute left', () => {
    renderBar(playModeAt(NOW + 9 * MINUTE_MS + 30_000));
    expect(screen.getByRole('button', { name: 'controls.shorten1' })).toBeDisabled();
  });

  it('does not shorten an overrunning held step', () => {
    renderBar(playModeAt(NOW + 13 * MINUTE_MS, run({ autoAdvance: false })));
    expect(screen.getByRole('button', { name: 'controls.shorten1' })).toBeDisabled();
  });

  it('offers no "Weiter" on the last step: only the stop ends a run', () => {
    renderBar(playModeAt(NOW + 15 * MINUTE_MS));
    expect(screen.getByRole('button', { name: 'controls.next' })).toBeDisabled();
  });

  it('names the stop of a shared run as ending it for everyone', () => {
    const playMode = playModeAt(NOW + MINUTE_MS, run(), { isShared: true });
    renderBar(playMode);
    fireEvent.click(screen.getByRole('button', { name: 'controls.stopShared' }));
    expect(playMode.deactivate).toHaveBeenCalledOnce();
  });

  it('shows followers who runs it and only lets them hide it', () => {
    const playMode = playModeAt(NOW + MINUTE_MS, run(), {
      canControl: false, isFollowing: true, isShared: true, controlledBy: { id: 2, name: 'Alex' },
    });
    renderBar(playMode);
    expect(screen.getByText('bar.controlledBy')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'controls.extend1' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'controls.next' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'controls.jumpTo' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'controls.hide' }));
    expect(playMode.deactivate).toHaveBeenCalledOnce();
  });

  it('says when the shared state could not be saved', () => {
    renderBar(playModeAt(NOW + MINUTE_MS, run(), { syncState: 'failed' }));
    expect(screen.getByRole('status')).toHaveTextContent('bar.notSynced');
  });
});

describe('the live status on a card', () => {
  const live = (overrides: Partial<PlannerLive> = {}): PlannerLive => ({
    active: true,
    canControl: true,
    items: new Map([
      ['a', { state: 'current', projectedStartMs: null, extendedMin: 3 }],
      ['b', { state: 'future', projectedStartMs: NOW + 13 * MINUTE_MS, extendedMin: 0 }],
    ]),
    current: { id: 'a', endMs: NOW + 4 * MINUTE_MS + 10_000, held: false, paused: false },
    skewMs: 0,
    jumpTo: vi.fn(() => true),
    ...overrides,
  });

  const renderStatus = (value: PlannerLive, itemId: string) => render(
    <PlannerLiveContext.Provider value={value}>
      <LiveCardStatus itemId={itemId} title={itemId.toUpperCase()} variant="inline" />
    </PlannerLiveContext.Provider>,
  );

  it('marks the running step with the time left and its extension, without a jump button', () => {
    renderStatus(live(), 'a');
    expect(document.querySelector('[data-live-now]')).toHaveTextContent('card.now');
    expect(document.querySelector('[data-live-now]')).toHaveTextContent('card.remaining');
    expect(screen.getByText('card.extended')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows a later item’s projected start and jumps there', () => {
    const value = live();
    renderStatus(value, 'b');
    expect(screen.getByText('card.projected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'card.jumpHereNamed' }));
    expect(value.jumpTo).toHaveBeenCalledWith('b');
  });

  it('has no jump button for followers and nothing while Live Mode is off', () => {
    renderStatus(live({ canControl: false }), 'b');
    expect(screen.queryByRole('button')).toBeNull();
    const { container } = renderStatus(live({ active: false }), 'b');
    expect(container).toBeEmptyDOMElement();
  });
});
