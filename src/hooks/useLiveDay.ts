/**
 * useLiveDay — Live Mode of a whole plan: which day runs, where it stands, and its controls.
 *
 * Role: Composes the run (useLiveRun: shared, local or implicit) with its
 *       schedule (usePlayMode) and a clock that ticks every few seconds and
 *       exactly at the next step boundary. The live day is the run's day,
 *       otherwise the shown day. A run of a deleted day ends with it.
 *       Followers of a shared run cannot change it; for them start/stop only
 *       shows or hides it on their device.
 * Used by: WorkshopPlanner
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { WorkshopData } from '@/types/workshop';
import type { UserRef } from '@/lib/api/types';
import type { LiveChannel } from '@/lib/liveSync';
import { describeStep, resolveJumpTarget, type LiveSchedule, type PlayState, type ScheduledStep } from '@/lib/liveSchedule';
import { scheduledStartOf, type LiveAction, type LiveDayPlan, type LiveRunState } from '@/lib/liveRun';
import { findDayIdOfItem } from '@/lib/workshop-days';
import { PLAY_MODE_TICK_MS } from '@/lib/timing';
import { useLiveRun, type LiveRunSource, type LiveSyncState } from '@/hooks/useLiveRun';
import { usePlayMode, type LiveItemInfo } from '@/hooks/usePlayMode';

export type { LiveItemInfo } from '@/hooks/usePlayMode';

const AUTO_ADVANCE_KEY = 'sp:live:autoAdvance';

/** Live toasts appear at the bottom: at the top they would cover the live bar and its controls. */
export const LIVE_TOAST_OPTIONS = { position: 'bottom-center' } as const;

const readAutoAdvance = (): boolean => {
  try {
    return localStorage.getItem(AUTO_ADVANCE_KEY) !== '0';
  } catch {
    return true;
  }
};

export interface PlayModeState {
  /** A run is in effect on this device (and not hidden). */
  isActive: boolean;
  run: LiveRunState | null;
  /** The live day's steps and schedule data. */
  day: LiveDayPlan;
  schedule: LiveSchedule | null;
  current: ScheduledStep | null;
  upcoming: ScheduledStep | null;
  previous: ScheduledStep | null;
  blockPlayStates: Map<string, PlayState>;
  itemInfo: Map<string, LiveItemInfo>;
  planPositionMin: number | null;
  soundPulse: number;
  /** This person may change the run (followers of a shared run may not). */
  canControl: boolean;
  isShared: boolean;
  isFollowing: boolean;
  /** A shared run is hidden on this device. */
  isHidden: boolean;
  controlledBy: UserRef | null;
  syncState: LiveSyncState;
  /** Server clock minus local clock in ms: `Date.now() + skewMs` is the run's clock. */
  skewMs: number;
  canUndo: boolean;
  /** Starts Live Mode on the shown day (followers: shows the shared run again). */
  activate: () => void;
  /** Stops it, with an undo toast (followers: hides the shared run on this device). */
  deactivate: () => void;
  /** Continues at an item now (see liveRun); false when it cannot be jumped to. */
  jumpTo: (itemId: string) => boolean;
  next: () => void;
  previousStep: () => void;
  /** Lengthens (+) or shortens (−) the current step by ms. */
  extend: (ms: number) => void;
  togglePause: () => void;
  setAutoAdvance: (value: boolean) => void;
  undo: () => void;
}

export interface UseLiveDayOptions {
  soundsEnabled: boolean;
  /** Where the plan comes from (storage key, sharing). Default: a plan of its own (local only). */
  source?: LiveRunSource;
  /** May change the shared run. */
  canEdit?: boolean;
  liveChannel?: LiveChannel | null;
  /**
   * False: no Live Mode at all (the preview of a saved version): no stored,
   * local or implicit run (a plan scheduled for today would otherwise start
   * by itself), and starting it does nothing. Default true.
   */
  enabled?: boolean;
}

export function useLiveDay(
  plan: WorkshopData,
  activeDayId: string,
  { soundsEnabled, source, canEdit = false, liveChannel = null, enabled = true }: UseLiveDayOptions,
): { playMode: PlayModeState; liveDayId: string } {
  const { t } = useTranslation('live');
  const [initialSource] = useState<LiveRunSource>(() => source ?? { kind: 'snapshot', data: plan });
  const [autoAdvanceDefault, setAutoAdvanceDefault] = useState(readAutoAdvance);
  const [localNow, setLocalNow] = useState(() => Date.now());
  const lastOwnActionAt = useRef(-Infinity);

  const controls = useLiveRun({
    plan,
    activeDayId,
    source: initialSource,
    canEdit,
    liveChannel,
    now: localNow + (liveChannel?.skewMs() ?? 0),
    autoAdvanceDefault,
  });
  const now = localNow + controls.skewMs;
  const { day } = controls;
  const run = enabled ? controls.run : null;

  // A hidden (followed) run shows nothing and makes no sound on this device.
  const view = usePlayMode({
    steps: day.steps,
    run: controls.isHidden ? null : run,
    scheduledStartMs: scheduledStartOf(day),
    now,
    soundsEnabled,
    lastOwnActionAt: lastOwnActionAt.current,
  });

  // The clock: every few seconds, and right at the next boundary.
  useEffect(() => {
    const interval = setInterval(() => setLocalNow(Date.now()), PLAY_MODE_TICK_MS);
    return () => clearInterval(interval);
  }, []);
  const nextChangeMs = view.nextChangeMs;
  useEffect(() => {
    if (nextChangeMs === null) return;
    const delay = nextChangeMs - (Date.now() + controls.skewMs);
    if (delay > PLAY_MODE_TICK_MS) return;
    const timeout = setTimeout(() => setLocalNow(Date.now()), Math.max(0, delay) + 20);
    return () => clearTimeout(timeout);
  }, [nextChangeMs, controls.skewMs]);

  // Read by the stable actions below, so consumers (the cards' context) keep their identity.
  const latest = useRef({ controls, view, plan, day, t, enabled });
  latest.current = { controls, view, plan, day, t, enabled };

  const actions = useMemo(() => {
    const dispatch = (action: LiveAction): boolean => {
      const { controls: current } = latest.current;
      if (!latest.current.enabled) return false;
      const changed = current.dispatch(action);
      if (changed) {
        lastOwnActionAt.current = current.serverNow();
        setLocalNow(Date.now());
      }
      return changed;
    };
    const reference = () => {
      const { view: current } = latest.current;
      return (current.current ?? current.upcoming)?.step.id ?? null;
    };
    const undo = () => latest.current.controls.undo();
    return {
      activate: () => {
        if (!latest.current.enabled) return;
        if (latest.current.controls.isFollowing) latest.current.controls.setHidden(false);
        else dispatch({ type: 'start' });
      },
      deactivate: () => {
        const { controls: current, t: translate } = latest.current;
        if (current.isFollowing) {
          current.setHidden(true);
          return;
        }
        // One click or key ends a shared run for everyone: the undo must stay reachable after
        // the live bar (with its menu) is gone.
        const shared = current.isShared;
        if (dispatch({ type: 'stop' })) {
          toast(translate(shared ? 'toast.stoppedShared' : 'toast.stopped'), {
            action: { label: translate('toast.undo'), onClick: undo },
            ...LIVE_TOAST_OPTIONS,
          });
        }
      },
      jumpTo: (itemId: string): boolean => {
        const { plan: currentPlan, day: currentDay, t: translate } = latest.current;
        const dayId = findDayIdOfItem(currentPlan, itemId);
        if (!dayId || !dispatch({ type: 'jump', itemId })) return false;
        const target = dayId === currentDay.dayId ? resolveJumpTarget(currentDay.steps, itemId) : null;
        const title = target ? describeStep(currentDay.steps[target.index], translate('untitled')) : null;
        toast(title ? translate('toast.jumpedTo', { title }) : translate('toast.jumped'), {
          action: { label: translate('toast.undo'), onClick: undo },
          ...LIVE_TOAST_OPTIONS,
        });
        return true;
      },
      next: () => { dispatch({ type: 'next', fromStepId: reference() }); },
      previousStep: () => { dispatch({ type: 'previous', fromStepId: reference() }); },
      extend: (ms: number) => { dispatch({ type: 'extend', ms }); },
      togglePause: () => {
        dispatch({ type: latest.current.controls.run?.pausedAt != null ? 'resume' : 'pause' });
      },
      setAutoAdvance: (value: boolean) => {
        setAutoAdvanceDefault(value);
        try {
          localStorage.setItem(AUTO_ADVANCE_KEY, value ? '1' : '0');
        } catch {
          // Unavailable storage: the choice still applies to this run.
        }
        dispatch({ type: 'setAutoAdvance', value });
      },
      undo,
    };
  }, []);

  // A shared run replaced the run this person started here: say why the view changed.
  const { isFollowing, localRunReplaced } = controls;
  const noticedReplaced = useRef(localRunReplaced);
  useEffect(() => {
    if (localRunReplaced > noticedReplaced.current) toast.info(t('toast.followingShared'), LIVE_TOAST_OPTIONS);
    noticedReplaced.current = localRunReplaced;
  }, [localRunReplaced, t]);

  const isActive = run !== null && !controls.isHidden;

  return {
    liveDayId: run ? run.dayId : activeDayId,
    playMode: {
      isActive,
      run: isActive ? run : null,
      day,
      schedule: isActive ? view.schedule : null,
      current: isActive ? view.current : null,
      upcoming: isActive ? view.upcoming : null,
      previous: isActive ? view.previous : null,
      blockPlayStates: isActive ? view.blockPlayStates : EMPTY_STATES,
      itemInfo: isActive ? view.itemInfo : EMPTY_INFO,
      planPositionMin: isActive ? view.planPositionMin : null,
      soundPulse: view.soundPulse,
      canControl: controls.canControl,
      isShared: controls.isShared,
      isFollowing,
      isHidden: controls.isHidden,
      controlledBy: controls.controlledBy,
      syncState: controls.syncState,
      skewMs: controls.skewMs,
      canUndo: controls.canUndo,
      ...actions,
    },
  };
}

const EMPTY_STATES = new Map<string, PlayState>();
const EMPTY_INFO = new Map<string, LiveItemInfo>();
