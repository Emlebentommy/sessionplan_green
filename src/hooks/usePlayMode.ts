/**
 * usePlayMode — Where a Live Mode run stands, for the UI: schedule, item states, sounds.
 *
 * Role: Lays the run in effect (see useLiveRun) onto the clock with
 *       liveSchedule, derives what the cards need (play state, projected
 *       start, extension per item; as maps whose identity only changes when
 *       their content does, so the timeline does not re-render every tick)
 *       and plays the cues: a chime when Live Mode starts, a gong when the
 *       step changes by itself or by someone else, a chime one minute before a
 *       step ends and when a held step starts to overrun, a fanfare at the end.
 *       It also tells when the next thing changes, so the clock can tick
 *       exactly at step boundaries instead of up to 5 s late.
 * Used by: useLiveDay
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeItemStates,
  computeItemTimes,
  computeLiveSchedule,
  MINUTE_MS,
  type LiveSchedule,
  type LiveStep,
  type PlayState,
  type ScheduledStep,
} from '@/lib/liveSchedule';
import type { LiveRunState } from '@/lib/liveRun';
import { roundToMinute } from '@/lib/liveFormat';

const DING_SOUND = '/assets/ding.mp3';
const DINGDONG_SOUND = '/assets/dingdong.mp3';
const SUCCESS_SOUND = '/assets/success.mp3';

/** A step longer than this gets the one-minute warning. */
const WARNING_MIN_STEP_MS = 2 * MINUTE_MS;
const WARNING_BEFORE_END_MS = MINUTE_MS;
/** Step changes within this time after an own action make no sound (the person just pressed it). */
const OWN_ACTION_QUIET_MS = 2_000;

/** What a card shows about its item while Live Mode runs. */
export interface LiveItemInfo {
  state: PlayState;
  /** Projected start (epoch ms) of a future item, when it deviates from the plan or the run is a rehearsal; else null. */
  projectedStartMs: number | null;
  /** Whole minutes a step was lengthened (+) or shortened (−) in this run. */
  extendedMin: number;
}

export interface PlayModeView {
  schedule: LiveSchedule | null;
  current: ScheduledStep | null;
  upcoming: ScheduledStep | null;
  previous: ScheduledStep | null;
  blockPlayStates: Map<string, PlayState>;
  itemInfo: Map<string, LiveItemInfo>;
  /** Plan minute the run is at (time strip), null without a run. */
  planPositionMin: number | null;
  /** Epoch ms (server clock) of the next boundary, warning or overrun start; null if none ahead. */
  nextChangeMs: number | null;
  /** Bumped whenever a cue played (the bar flashes its bell). */
  soundPulse: number;
}

export interface UsePlayModeArgs {
  steps: LiveStep[];
  /** The run in effect, null when Live Mode is off. */
  run: LiveRunState | null;
  /** Epoch ms of the day's scheduled start, null without date and start time. */
  scheduledStartMs: number | null;
  /** Server clock. */
  now: number;
  soundsEnabled: boolean;
  /** Epoch ms (server clock) of the last action taken on this device. */
  lastOwnActionAt: number;
}

const EMPTY_STATES = new Map<string, PlayState>();
const EMPTY_INFO = new Map<string, LiveItemInfo>();

/** Keeps a map's identity while its content stays the same. */
const useStableMap = <V>(map: Map<string, V>, keyOf: (value: V) => string): Map<string, V> => {
  const cache = useRef<{ key: string; map: Map<string, V> } | null>(null);
  const key = [...map].map(([id, value]) => `${id}:${keyOf(value)}`).join('|');
  if (!cache.current || cache.current.key !== key) cache.current = { key, map };
  return cache.current.map;
};

export function usePlayMode({
  steps,
  run,
  scheduledStartMs,
  now,
  soundsEnabled,
  lastOwnActionAt,
}: UsePlayModeArgs): PlayModeView {
  const schedule = useMemo(() => (run ? computeLiveSchedule(steps, run, now) : null), [steps, run, now]);
  const followsSchedule = !!run && scheduledStartMs !== null && run.origin === scheduledStartMs;

  const states = useMemo(() => (schedule ? computeItemStates(schedule) : EMPTY_STATES), [schedule]);
  const info = useMemo(() => {
    if (!schedule || !run) return EMPTY_INFO;
    const times = computeItemTimes(schedule);
    const result = new Map<string, LiveItemInfo>();
    for (const [id, state] of states) {
      const time = times.get(id);
      const deviates = !!time && Math.abs(time.shiftMs) >= MINUTE_MS;
      const extension = run.extendMs[id] ?? 0;
      result.set(id, {
        state,
        projectedStartMs: state === 'future' && time && (deviates || !followsSchedule)
          ? roundToMinute(time.startMs)
          : null,
        extendedMin: Math.round(extension / MINUTE_MS),
      });
    }
    return result;
  }, [schedule, run, states, followsSchedule]);

  const blockPlayStates = useStableMap(states, (state) => state);
  const itemInfo = useStableMap(info, (value) => `${value.state},${value.projectedStartMs},${value.extendedMin}`);

  const current = schedule?.current !== null && schedule ? schedule.steps[schedule.current] : null;
  const upcoming = schedule?.upcoming !== null && schedule ? schedule.steps[schedule.upcoming] : null;
  const previous = schedule?.previous !== null && schedule ? schedule.steps[schedule.previous] : null;

  const nextChangeMs = useMemo(() => {
    if (!schedule || schedule.paused) return null;
    const candidates: number[] = [];
    if (current) {
      candidates.push(current.endMs, current.endMs - WARNING_BEFORE_END_MS);
      for (const lane of current.step.lanes ?? []) {
        const laneStart = current.startMs + lane.offsetMin * MINUTE_MS;
        candidates.push(laneStart, laneStart + lane.durationMin * MINUTE_MS);
      }
    }
    if (upcoming) candidates.push(upcoming.startMs);
    const ahead = candidates.filter((ms) => ms > now);
    return ahead.length > 0 ? Math.min(...ahead) : null;
  }, [schedule, current, upcoming, now]);

  // ── Sounds ─────────────────────────────────────────────────────────────────
  const [soundPulse, setSoundPulse] = useState(0);
  const soundsEnabledRef = useRef(soundsEnabled);
  soundsEnabledRef.current = soundsEnabled;
  const audioCache = useRef(new Map<string, HTMLAudioElement>());
  const getAudio = useCallback((src: string) => {
    let audio = audioCache.current.get(src);
    if (!audio) {
      audio = new Audio(src);
      audio.preload = 'auto';
      audioCache.current.set(src, audio);
    }
    return audio;
  }, []);

  const isActive = run !== null;
  // Fetched ahead of time, so the cues play on the second even if the connection drops.
  useEffect(() => {
    if (!isActive || !soundsEnabled) return;
    getAudio(DINGDONG_SOUND);
    getAudio(SUCCESS_SOUND);
  }, [isActive, soundsEnabled, getAudio]);

  const play = useCallback((sound: string, vibrate = false) => {
    if (!soundsEnabledRef.current) return;
    if (vibrate) navigator.vibrate?.(200);
    const audio = getAudio(sound);
    audio.currentTime = 0;
    void audio
      .play()
      .then(() => {
        if (soundsEnabledRef.current) setSoundPulse((pulse) => pulse + 1);
      })
      .catch(() => {
        // Browsers may block playback when Live Mode starts by itself.
      });
  }, [getAudio]);

  const previousCue = useRef<{ isActive: boolean; stepId: string | null; ended: boolean; warned: string | null; overrun: string | null }>({
    isActive: false, stepId: null, ended: false, warned: null, overrun: null,
  });
  const stepId = current?.step.id ?? null;
  const ended = !!schedule?.ended;
  const remainingMs = current && schedule ? current.endMs - schedule.effectiveNow : null;
  const stepKey = current ? `${current.step.id}@${current.startMs}` : null;
  const warnDue = !!current && !schedule?.paused && current.overrunMs === 0
    && current.endMs - current.startMs > WARNING_MIN_STEP_MS
    && remainingMs !== null && remainingMs > 0 && remainingMs <= WARNING_BEFORE_END_MS;
  const overrunDue = !!current && current.overrunMs > 0;

  useEffect(() => {
    const before = previousCue.current;
    const quiet = now - lastOwnActionAt < OWN_ACTION_QUIET_MS;
    previousCue.current = {
      isActive,
      stepId,
      ended,
      warned: warnDue ? stepKey : before.warned,
      overrun: overrunDue ? stepKey : before.overrun,
    };
    if (isActive && !before.isActive) {
      play(DING_SOUND);
    } else if (isActive && ended && !before.ended && before.stepId !== null) {
      play(SUCCESS_SOUND, true);
    } else if (isActive && stepId !== null && before.stepId !== null && stepId !== before.stepId) {
      if (!quiet) play(DINGDONG_SOUND, true);
    } else if (!isActive && before.isActive && before.stepId !== null && !quiet) {
      // The scheduled window closed while its last step ran.
      play(SUCCESS_SOUND);
    } else if (warnDue && before.warned !== stepKey) {
      play(DING_SOUND, true);
    } else if (overrunDue && before.overrun !== stepKey) {
      play(DING_SOUND, true);
    }
  }, [isActive, stepId, ended, warnDue, overrunDue, stepKey, now, lastOwnActionAt, play]);

  return {
    schedule,
    current,
    upcoming,
    previous,
    blockPlayStates: run ? blockPlayStates : EMPTY_STATES,
    itemInfo: run ? itemInfo : EMPTY_INFO,
    planPositionMin: schedule?.planPositionMin ?? null,
    nextChangeMs,
    soundPulse,
  };
}
