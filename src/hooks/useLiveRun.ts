/**
 * useLiveRun — Owns the Live Mode run of a plan: shared, on this device or implicit.
 *
 * Role: Decides which run is in effect and applies actions to it.
 *       - Owner and editors of a stored session control one shared run on the
 *         server (`/api/sessions/{id}/live`): actions apply at once
 *         (optimistically) and are written with the version they are based
 *         on. A 409 re-applies the not yet confirmed actions to the newer state
 *         (at their original time; their op ids prevent double counting).
 *       - View shares, the public link and the Ablauf-Link follow a shared
 *         run; without one they may run Live Mode on their own device. A shared run that
 *         appears replaces such a local run.
 *       - Snapshots (and servers without live support) only run locally.
 *       - Without any run, a day runs by itself in its scheduled window (the
 *         implicit run); a stop in that window keeps it off.
 *       Local runs, local stops and a hidden shared run are kept in
 *       localStorage (`sp:live:<source>`), so reloads and projector restarts
 *       keep their place. Timestamps are server milliseconds: the clock offset
 *       comes from `liveChannel` (0 without a server).
 * Used by: useLiveDay
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { WorkshopData } from '@/types/workshop';
import type { UserRef } from '@/lib/api/types';
import type { LiveChannel, LiveSnapshot } from '@/lib/liveSync';
import { saveLive, type AgendaSource, type WorkshopSource } from '@/lib/workshopServer';
import { computeLiveSchedule } from '@/lib/liveSchedule';
import { liveEventHint } from '@/lib/liveEventHint';
import { hashString } from '@/lib/hash';
import {
  applyLiveAction,
  createLiveId,
  implicitAutoRun,
  isRunExpired,
  liveDayPlan,
  parseLiveRun,
  runDayExists,
  scheduledWindowOf,
  type LiveAction,
  type LiveActionContext,
  type LiveDayPlan,
  type LiveRunState,
} from '@/lib/liveRun';
import { findDayIdOfItem, getDays, isMultiDay } from '@/lib/workshop-days';
import { LIVE_LEAD_MS, LIVE_SYNC_RETRIES, LIVE_UNDO_LIMIT, SERVER_PUT_RETRY_MS } from '@/lib/timing';

/** How runs are kept: on the server for everyone, or on this device. */
type LiveRunMode = 'shared' | 'local';

/** State of writing the shared run: `failed` while an action could not be saved yet. */
export type LiveSyncState = 'synced' | 'pending' | 'failed';

/** Where the run's plan comes from: a planner source or the Ablauf-Link (AgendaView). */
export type LiveRunSource = WorkshopSource | AgendaSource;

export interface UseLiveRunArgs {
  plan: WorkshopData;
  /** The day shown: a manual start runs it. */
  activeDayId: string;
  source: LiveRunSource;
  /** May change the shared run (owner or edit permission of a session). */
  canEdit: boolean;
  liveChannel: LiveChannel | null;
  /** Server clock in epoch ms, as of the last clock tick. */
  now: number;
  /** Auto-advance of runs started here. */
  autoAdvanceDefault: boolean;
}

export interface LiveRunControls {
  /** The run in effect (shared, local or implicit), never a stopped one; null when nothing runs. */
  run: LiveRunState | null;
  /** Its day (or, without a run, the day a start would run). */
  day: LiveDayPlan;
  /** The run in effect is the shared one of the session. */
  isShared: boolean;
  /** This person may change the run in effect (always for local runs). */
  canControl: boolean;
  /** Last person who changed the shared run (null on the public link or before anyone did). */
  controlledBy: UserRef | null;
  /** A shared run this person follows but cannot change. */
  isFollowing: boolean;
  /** The followed run is hidden on this device. */
  isHidden: boolean;
  setHidden: (hidden: boolean) => void;
  syncState: LiveSyncState;
  /** Applies an action now; returns whether it changed anything. */
  dispatch: (action: LiveAction) => boolean;
  undo: () => void;
  canUndo: boolean;
  /** Counts how often a shared run replaced a run started on this device during this visit. */
  localRunReplaced: number;
  /** Server clock offset in ms (server − local). */
  skewMs: number;
  /** Server clock now. */
  serverNow: () => number;
}

interface StoredLive {
  /** Run on this device (snapshots, followers without a shared run, servers without live support). */
  run: LiveRunState | null;
  /** The shared run hidden on this device. */
  hiddenRunId: string | null;
}

/** An action that is applied locally but not yet confirmed by the server. */
interface PendingAction {
  opId: string;
  at: number;
  action: LiveAction | { type: 'replace'; state: LiveRunState | null };
}

const STORAGE_PREFIX = 'sp:live:';

const storageKeyOf = (source: LiveRunSource): string => {
  if (source.kind === 'session') return `${STORAGE_PREFIX}s:${source.id}`;
  if (source.kind === 'public') return `${STORAGE_PREFIX}p:${source.token}`;
  // The Ablauf-Link's token is never stored as is.
  if (source.kind === 'agenda') return `${STORAGE_PREFIX}a:${hashString(source.token)}`;
  // A version preview never runs Live Mode (useLiveDay `enabled: false`); its key just stays apart.
  if (source.kind === 'version') return `${STORAGE_PREFIX}v:${source.sessionId}:${source.version.id}`;
  return `${STORAGE_PREFIX}snap:${hashString(JSON.stringify(source.data))}`;
};

const readStored = (key: string): StoredLive => {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<StoredLive> | null;
    return {
      run: parseLiveRun(raw?.run),
      hiddenRunId: typeof raw?.hiddenRunId === 'string' ? raw.hiddenRunId : null,
    };
  } catch {
    return { run: null, hiddenRunId: null };
  }
};

const writeStored = (key: string, value: StoredLive) => {
  try {
    if (!value.run && !value.hiddenRunId) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or unavailable: the run still works for this visit.
  }
};

/** Latest moment a run was changed at (anchor, pause or stop); its origin may lie ahead. */
const lastTouchOf = (run: LiveRunState | null): number =>
  run ? Math.max(run.anchor?.at ?? -Infinity, run.pausedAt ?? -Infinity, run.endedAt ?? -Infinity) : -Infinity;

const noSubscription = () => () => {};
const noSnapshot = () => null;

export function useLiveRun({
  plan,
  activeDayId,
  source,
  canEdit,
  liveChannel,
  now,
  autoAdvanceDefault,
}: UseLiveRunArgs): LiveRunControls {
  const [storageKey] = useState(() => storageKeyOf(source));
  const [stored, setStored] = useState<StoredLive>(() => readStored(storageKey));
  const [pending, setPending] = useState<PendingAction[]>([]);
  const [syncState, setSyncState] = useState<LiveSyncState>('synced');
  const undoStackRef = useRef<(LiveRunState | null)[]>([]);
  const [undoCount, setUndoCount] = useState(0);

  useEffect(() => writeStored(storageKey, stored), [storageKey, stored]);

  const snapshot: LiveSnapshot | null = useSyncExternalStore(
    liveChannel ? liveChannel.subscribe : noSubscription,
    liveChannel ? liveChannel.latest : noSnapshot,
  );
  const skewMs = liveChannel?.skewMs() ?? 0;
  const serverNow = useCallback(() => Date.now() + (liveChannel?.skewMs() ?? 0), [liveChannel]);

  // ── Days ───────────────────────────────────────────────────────────────────
  const multiDay = isMultiDay(plan);
  const dayPlans = useMemo(() => getDays(plan).map((day) => liveDayPlan(plan, day.id)), [plan]);
  const rootDayId = dayPlans[0].dayId;
  const dayPlanById = useCallback(
    (dayId: string) => dayPlans.find((day) => day.dayId === dayId) ?? dayPlans[0],
    [dayPlans],
  );
  /** A single-day plan has one day whatever a stored run calls it. */
  const normalize = useCallback(
    (run: LiveRunState | null): LiveRunState | null => {
      if (!run) return null;
      if (!runDayExists(plan, run.dayId)) return null;
      return !multiDay && run.dayId !== rootDayId ? { ...run, dayId: rootDayId } : run;
    },
    [plan, multiDay, rootDayId],
  );

  // ── Which run is stored where ──────────────────────────────────────────────
  const sharedSupported = liveChannel !== null && snapshot !== null;
  const sharedRun = useMemo(() => normalize(parseLiveRun(snapshot?.live.state)), [snapshot, normalize]);
  const mode: LiveRunMode = sharedSupported && source.kind === 'session' && canEdit ? 'shared' : 'local';

  const isLive = useCallback(
    (run: LiveRunState | null, at: number): run is LiveRunState =>
      run !== null && run.endedAt === null && !isRunExpired(run, at, dayPlanById(run.dayId).steps),
    [dayPlanById],
  );
  const sharedIsLive = sharedSupported && isLive(sharedRun, now);
  const localRun = useMemo(() => normalize(stored.run), [stored.run, normalize]);

  /** Runs whose stop keeps a scheduled window off. */
  const stoppedRuns = useMemo(() => [sharedRun, localRun], [sharedRun, localRun]);

  /** The run in effect at `at` given the stored (explicit) one: it, or else an implicit run. */
  const baseAt = useCallback(
    (explicit: LiveRunState | null, at: number): LiveRunState | null => {
      const normalized = normalize(explicit);
      if (isLive(normalized, at)) return normalized;
      for (const day of dayPlans) {
        const implicit = implicitAutoRun(day, at, [normalized, ...stoppedRuns]);
        if (implicit) return implicit;
      }
      return null;
    },
    [normalize, isLive, dayPlans, stoppedRuns],
  );

  const actionContext = useCallback(
    (at: number, opId: string): LiveActionContext => ({
      now: at,
      day: dayPlanById(activeDayId),
      getDay: (dayId) => (runDayExists(plan, dayId) ? { ...dayPlanById(dayId), dayId: multiDay ? dayId : rootDayId } : null),
      findDayOfItem: (itemId) => {
        const dayId = findDayIdOfItem(plan, itemId);
        return dayId ? dayPlanById(dayId) : null;
      },
      autoAdvance: autoAdvanceDefault,
      opId,
    }),
    [plan, multiDay, rootDayId, activeDayId, dayPlanById, autoAdvanceDefault],
  );

  /** Applies actions on top of a stored run; a change of nothing keeps the stored run. */
  const fold = useCallback(
    (start: LiveRunState | null, actions: PendingAction[]): LiveRunState | null =>
      actions.reduce<LiveRunState | null>((state, entry) => {
        if (entry.action.type === 'replace') return entry.action.state;
        const base = baseAt(state, entry.at);
        const next = applyLiveAction(base, entry.action, actionContext(entry.at, entry.opId));
        return next === base ? state : next;
      }, start),
    [baseAt, actionContext],
  );

  // The shared run as this person sees it: the server's plus own unconfirmed actions.
  const sharedExplicit = useMemo(
    () => (mode === 'shared' ? fold(sharedRun, pending) : sharedRun),
    [mode, fold, sharedRun, pending],
  );

  const followsShared = mode === 'local' && sharedIsLive;
  const explicit = mode === 'shared' ? sharedExplicit : followsShared ? sharedRun : localRun;
  const run = baseAt(explicit, now);
  // An implicit run is the same for everyone, but nobody controls it yet.
  const isShared = (mode === 'shared' && isLive(normalize(sharedExplicit), now)) || followsShared;
  const isHidden = followsShared && stored.hiddenRunId === sharedRun?.runId;
  const canControl = mode === 'shared' || !followsShared;

  // A shared run that starts replaces the local run of a follower. Worth a notice only for a
  // run started here during this visit (not when a shared run is simply found on loading).
  const ownRunIdsRef = useRef(new Set<string>());
  const [localRunReplaced, setLocalRunReplaced] = useState(0);
  useEffect(() => {
    if (followsShared && stored.run && stored.run.endedAt === null) {
      if (ownRunIdsRef.current.has(stored.run.runId)) setLocalRunReplaced((count) => count + 1);
      setStored((previous) => ({ ...previous, run: null }));
    }
  }, [followsShared, stored.run]);

  // ── Writing the shared run ─────────────────────────────────────────────────
  const writingRef = useRef(false);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const foldRef = useRef(fold);
  foldRef.current = fold;
  const dayPlanByIdRef = useRef(dayPlanById);
  dayPlanByIdRef.current = dayPlanById;
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);
  useEffect(() => () => {
    unmountedRef.current = true;
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
  }, []);

  const flush = useCallback(async () => {
    if (writingRef.current || source.kind !== 'session' || !liveChannel) return;
    writingRef.current = true;
    let conflicts = 0;
    try {
      while (pendingRef.current.length > 0 && !unmountedRef.current) {
        const sent = pendingRef.current;
        const latest = liveChannel.latest();
        const base = parseLiveRun(latest?.live.state);
        const target = foldRef.current(base, sent);
        const sentIds = new Set(sent.map((entry) => entry.opId));
        const settle = () => {
          pendingRef.current = pendingRef.current.filter((entry) => !sentIds.has(entry.opId));
          setPending(pendingRef.current);
        };
        if (target === base) {
          settle();
          continue;
        }
        setSyncState('pending');
        // One action at a time tells the activity log what was done (start/stop the server derives itself).
        const event = sent.length === 1
          ? liveEventHint(sent[0].action, target, target ? dayPlanByIdRef.current(target.dayId).steps : null, sent[0].at)
          : null;
        const result = await saveLive(source.id, target, latest?.live.version ?? 0, event);
        if (unmountedRef.current) return;
        if (result.status === 'saved') {
          liveChannel.publish(result.live);
          settle();
          conflicts = 0;
          continue;
        }
        if (result.status === 'conflict') {
          liveChannel.publish(result.live);
          conflicts += 1;
          if (conflicts <= LIVE_SYNC_RETRIES) {
            // Re-applied on top of the newer state: not before what it now builds on.
            const touched = lastTouchOf(parseLiveRun(result.live.live.state));
            pendingRef.current = pendingRef.current.map((entry) => ({ ...entry, at: Math.max(entry.at, touched) }));
            setPending(pendingRef.current);
            continue;
          }
          // Others keep writing: their state wins, ours is dropped.
          settle();
          break;
        }
        if (result.reason === 'server') {
          setSyncState('failed');
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            void flushRef.current();
          }, SERVER_PUT_RETRY_MS);
          return;
        }
        // Permission or session gone: nothing to retry.
        settle();
        break;
      }
      setSyncState('synced');
    } finally {
      writingRef.current = false;
    }
  }, [source, liveChannel]);
  const flushRef = useRef(flush);
  flushRef.current = flush;

  // ── Actions ────────────────────────────────────────────────────────────────
  const stateRef = useRef({ mode, explicit, followsShared, stored, sharedExplicit });
  stateRef.current = { mode, explicit, followsShared, stored, sharedExplicit };

  /** Applies an entry: queued for the server in shared mode, stored on this device otherwise. */
  const commit = useCallback((entry: PendingAction, next: LiveRunState | null) => {
    if (stateRef.current.mode === 'shared') {
      pendingRef.current = [...pendingRef.current, entry];
      setPending(pendingRef.current);
      void flushRef.current();
    } else {
      setStored((value) => ({ ...value, run: next }));
    }
  }, []);

  const dispatch = useCallback((action: LiveAction): boolean => {
    const current = stateRef.current;
    if (current.followsShared) return false;
    const entry: PendingAction = { opId: createLiveId(10), at: serverNow(), action };
    const previous = current.explicit;
    const next = foldRef.current(previous, [entry]);
    if (next === previous) return false;
    undoStackRef.current = [...undoStackRef.current, previous].slice(-LIVE_UNDO_LIMIT);
    setUndoCount(undoStackRef.current.length);
    if (current.mode === 'local' && next && next.endedAt === null) ownRunIdsRef.current.add(next.runId);
    commit(entry, next);
    return true;
  }, [serverNow, commit]);

  const undo = useCallback(() => {
    const current = stateRef.current;
    const stack = undoStackRef.current;
    if (current.followsShared || stack.length === 0) return;
    const previous = stack[stack.length - 1];
    undoStackRef.current = stack.slice(0, -1);
    setUndoCount(undoStackRef.current.length);
    commit({ opId: createLiveId(10), at: serverNow(), action: { type: 'replace', state: previous } }, previous);
  }, [commit, serverNow]);

  const setHidden = useCallback((hidden: boolean) => {
    setStored((value) => ({ ...value, hiddenRunId: hidden ? stateRef.current.sharedExplicit?.runId ?? null : null }));
  }, []);

  // ── Polling pace ───────────────────────────────────────────────────────────
  const aboutToStart = dayPlans.some((day) => {
    const window = scheduledWindowOf(day);
    return !!window && now >= window.startMs - LIVE_LEAD_MS && now < window.endMs + LIVE_LEAD_MS;
  });
  // A run whose last step is over waits for nothing: no fast polling (it expires soon after).
  const runOngoing = run !== null && !computeLiveSchedule(dayPlanById(run.dayId).steps, run, now).ended;
  const sharedOngoing = sharedIsLive && sharedRun !== null
    && !computeLiveSchedule(dayPlanById(sharedRun.dayId).steps, sharedRun, now).ended;
  const wantsFastPolling = !!liveChannel && (sharedOngoing || runOngoing || aboutToStart);
  useEffect(() => {
    liveChannel?.setFastPolling(wantsFastPolling);
  }, [liveChannel, wantsFastPolling]);
  useEffect(() => () => liveChannel?.setFastPolling(false), [liveChannel]);

  return {
    run,
    day: dayPlanById(run ? run.dayId : activeDayId),
    isShared,
    canControl,
    controlledBy: followsShared || isShared ? snapshot?.live.updatedBy ?? null : null,
    isFollowing: followsShared,
    isHidden,
    setHidden,
    syncState: mode === 'shared' ? syncState : 'synced',
    dispatch,
    undo,
    canUndo: canControl && undoCount > 0,
    localRunReplaced,
    skewMs,
    serverNow,
  };
}
