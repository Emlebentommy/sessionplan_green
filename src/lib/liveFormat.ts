/**
 * liveFormat — How Live Mode shows time: countdown text and state, delay, clock times.
 *
 * Role: Pure helpers for the bar, the presenter view and the cards. The
 *       countdown is recomputed every second from the schedule's timestamps
 *       (server clock), so it needs no schedule update to run down.
 * Used by: LiveCountdown, PlayModeBar, LivePresenterView, LiveCardStatus
 */
import { MINUTE_MS, type LiveSchedule } from '@/lib/liveSchedule';
import { LIVE_WARNING_MS, LIVE_WARNING_RATIO } from '@/lib/timing';

/**
 * - `normal` / `warning`: a step runs (warning shortly before its end)
 * - `overrun`: a held step is past its end (auto-advance off)
 * - `paused`, `waiting` (a gap before a step with a fixed time), `ended`
 */
export type CountdownState = 'normal' | 'warning' | 'overrun' | 'paused' | 'waiting' | 'ended';

export interface Countdown {
  state: CountdownState;
  /** Time left; over time while overrunning; until the start while waiting. */
  ms: number;
  /** `ms` is time over the end ("+02:13"): overrunning, or paused while overrunning. */
  over: boolean;
  /** Share of the current step that has passed (0–1). */
  progress: number;
}

/** Whole seconds, rounded up while counting down, as "m:ss" / "mm:ss" or "h:mm:ss". */
export const formatCountdown = (ms: number, roundUp = true): string => {
  const totalSeconds = Math.max(0, roundUp ? Math.ceil(ms / 1000) : Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
};

/** The countdown of a schedule at `now` (server clock). */
export const countdownOf = (schedule: LiveSchedule, now: number): Countdown => {
  // Never behind the schedule's own clock (see computeLiveSchedule): the countdown ticks separately.
  const effective = schedule.paused ? schedule.effectiveNow : Math.max(now, schedule.effectiveNow);
  if (schedule.current !== null) {
    const step = schedule.steps[schedule.current];
    const total = Math.max(1, step.endMs - step.startMs);
    const progress = Math.min(1, Math.max(0, (effective - step.startMs) / total));
    const over = step.overrunMs > 0;
    // A pause shows as one, also while overrunning (the overrun then stands still).
    if (schedule.paused) {
      return over
        ? { state: 'paused', ms: effective - step.endMs, over, progress: 1 }
        : { state: 'paused', ms: Math.max(0, step.endMs - effective), over, progress };
    }
    if (over) return { state: 'overrun', ms: effective - step.endMs, over, progress: 1 };
    const left = Math.max(0, step.endMs - effective);
    const warnAt = Math.min(LIVE_WARNING_MS, total * LIVE_WARNING_RATIO);
    return { state: left <= warnAt ? 'warning' : 'normal', ms: left, over, progress };
  }
  if (schedule.waitingUntilMs !== null) {
    return { state: 'waiting', ms: Math.max(0, schedule.waitingUntilMs - effective), over: false, progress: 0 };
  }
  return { state: 'ended', ms: 0, over: false, progress: 1 };
};

/** Hours, minutes and seconds of a countdown, for the spoken form ("6 Minuten 5 Sekunden"). */
export const countdownParts = (ms: number, roundUp = true): { hours: number; minutes: number; seconds: number } => {
  const totalSeconds = Math.max(0, roundUp ? Math.ceil(ms / 1000) : Math.floor(ms / 1000));
  return {
    hours: Math.floor(totalSeconds / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
  };
};

/** Delay in whole minutes (rounded towards zero below a minute): + behind, − ahead. */
export const delayMinutes = (delayMs: number): number => Math.trunc(delayMs / MINUTE_MS);

/** Epoch ms to the nearest whole minute: projected times read the same on cards, bar and presenter. */
export const roundToMinute = (ms: number): number => Math.round(ms / MINUTE_MS) * MINUTE_MS;

/** "14:05" in the person's language, to the nearest minute (see {@link roundToMinute}). */
export const formatClockTime = (ms: number, locale: string): string =>
  new Date(roundToMinute(ms)).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });

/** Whole minutes left, rounded up (30 s left still reads "1 min"). */
export const minutesLeft = (ms: number): number => Math.max(0, Math.ceil(ms / MINUTE_MS));
