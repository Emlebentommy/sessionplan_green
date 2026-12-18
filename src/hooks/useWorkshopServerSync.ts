/**
 * useWorkshopServerSync — Server side of the planner: loads the plan of its
 * source, saves the edits of a session and follows changes made elsewhere.
 *
 * Role: Companion to useWorkshop, which owns the plan data and hands it in.
 *       The source is read once: pages key the planner by it, so another
 *       session or link means a new mount.
 * Used by: useWorkshop
 *
 * Sync rules:
 *  - The server's version check is the only overwrite protection. A version
 *    only advances here when the local state contains that server state.
 *  - At most one PUT runs at a time and its response is always evaluated, so
 *    the client cannot lose track of a version it wrote itself.
 *  - A PUT always carries the latest state. Edits made meanwhile share one
 *    follow-up PUT.
 *  - Polling asks for the version only and loads the plan when it changed. It
 *    pauses while a PUT runs or is due, because that PUT performs the same
 *    check. Read-only views keep polling.
 *  - Commit IDs tell an own write whose response got lost from a foreign one.
 *  - A newer server state while local edits are unsynced (a PUT answered 409,
 *    a poll) is rebased where the two cannot collide (lib/planRebase): (a)
 *    the server only added or removed persons linked to accounts (it does
 *    that when accounts gain or lose access) – the same change is applied to
 *    the local state and the undo/redo states, with no undo step and no
 *    banner; (b) the local edits are only texts (item titles, notes, own
 *    text fields) the server did not change – they are laid over the server
 *    state (an undo step, as for an applied poll). The result is saved on top
 *    of the server state. The new version is adopted only once the rebased
 *    state is rendered, so no PUT can carry the new version with old data.
 *    Restores in between and unsaved dialog input never rebase.
 *  - Anything else is a conflict. It freezes syncing: local edits and the
 *    version stay untouched until the user decides.
 *  - Edits that cannot be saved before the planner closes (login ended,
 *    network gone while leaving, reload) are kept in this tab and restored on
 *    the next visit (see lib/unsavedSessionEdits).
 *  - Loads and polls also carry the shared Live Mode state: it is handed to
 *    `liveChannel` for Live Mode. While Live Mode asks for it, polling runs
 *    every few seconds, and when a plan poll is paused (PUT due, conflict)
 *    the live state is fetched on its own.
 *  - A write that replaces the plan on the server (restoring a saved version)
 *    first sends pending edits, then runs alone: no PUT and no plan poll until
 *    its answer is adopted as the synced state. A lost answer is settled by
 *    reloading and comparing the commitId. Other planners recognise a restore
 *    by `lastRestore` of the session (see `ExternalUpdate.restore`).
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import type { WorkshopData } from '@/types/workshop';
import type { LastRestore, SessionDetail, SessionPermission } from '@/lib/api/types';
import { isApiError } from '@/lib/api/client';
import { createCommitId } from '@/lib/api/sessions';
import {
  fetchLive,
  fetchPlanVersion,
  loadPlan,
  planOfSession,
  savePlan,
  savePlanBodySize,
  type LoadedPlan,
  type LoadErrorKind,
  type ServerSource,
  type SessionInfo,
  type SyncFailureDetail,
  type SyncFailureReason,
  type WorkshopSource,
} from '@/lib/workshopServer';
import { clearUnsavedEdits, readUnsavedEdits, stashUnsavedEdits } from '@/lib/unsavedSessionEdits';
import {
  applyPersonsDelta,
  canApplyPersonsDelta,
  mergeLocalTextEdits,
  serverPersonsDelta,
  type PersonsDelta,
} from '@/lib/planRebase';
import { createLiveChannel, toLiveSnapshot, type LiveChannel } from '@/lib/liveSync';
import { POLLING_INTERVALS, POLLING_AGE_THRESHOLDS, DEBOUNCE_TIMES, SERVER_PUT_RETRY_MS, SERVER_PUT_RETRY_MAX_MS } from '@/lib/timing';

/** Body size `fetch(…, { keepalive })` reliably carries (browsers allow 64 KB in total). */
const KEEPALIVE_BODY_LIMIT = 60_000;

/** How long {@link WorkshopServerSync.flushPendingSave} waits for pending edits to be saved. */
const FLUSH_TIMEOUT_MS = 15_000;

/** The local state a PUT carried, to tell whether edits followed it. */
interface SentState {
  data: WorkshopData;
  dirtyGeneration: number;
}

interface InFlightPut extends SentState {
  generation: number;
  /** Settles when the PUT's answer (or failure) arrived, whatever it was. */
  done: Promise<void>;
}

/** A PUT without a confirmed outcome: it may have reached the server. */
interface UnconfirmedPut extends SentState {
  commitId: string;
}

/** A rebase onto a newer server state, waiting until its local state is rendered. */
interface PendingRebase {
  incoming: IncomingUpdate;
  /** Load generation it belongs to (a new load or discarding voids it). */
  generation: number;
  /** The rebasing state update ran: the next rendered state contains it. */
  applied: boolean;
}

export interface IncomingUpdate {
  data: WorkshopData;
  version: number;
  /** A restore of a saved version lies between the local base and this state (editors only). */
  restore: LastRestore | null;
}

/** A foreign state is about to replace the local one (an applied poll or an accepted conflict). */
export interface ExternalUpdate {
  /** Synced version before. */
  fromVersion: number;
  toVersion: number;
  /** A restore of a saved version lies between the two (editors only): undo must not reach across it. */
  restore: LastRestore | null;
  /** That restore was made by this planner (its answer got lost). */
  ownRestore: boolean;
}

/**
 * Outcome of {@link WorkshopServerSync.flushPendingSave}: `clean` = everything
 * is saved; otherwise why not (`rejected` = the server refuses the local
 * state, `failing` = saving fails for now, `readOnly` = no write access).
 */
export type FlushResult = 'clean' | 'conflict' | 'rejected' | 'offline' | 'failing' | 'readOnly';

/** Outcome of {@link WorkshopServerSync.replacePlanOnServer}. */
export type ReplaceOutcome =
  | { status: 'replaced'; plan: LoadedPlan }
  /** Nothing was sent: pending edits could not be saved first, or another replacement runs. */
  | { status: 'blocked'; reason: Exclude<FlushResult, 'clean'> | 'busy' }
  /** The server refused it (nothing changed there). */
  | { status: 'failed'; error: unknown }
  /** No answer arrived: the current state was reloaded; `replaced` = it carries this write's commitId. */
  | { status: 'uncertain'; replaced: boolean };

/** The latest restore when it lies after `fromVersion` and at or before `toVersion`. */
export const restoreBetween = (restore: LastRestore | null | undefined, fromVersion: number, toVersion: number): LastRestore | null =>
  restore && restore.sessionVersion > fromVersion && restore.sessionVersion <= toVersion ? restore : null;

/**
 * Unsaved edits from an earlier visit were found: `applied` as local changes
 * (they are saved next), or shown as a `conflict` because the session changed
 * in the meantime.
 */
export type RestoredEdits = 'applied' | 'conflict';

interface UseWorkshopServerSyncArgs {
  source: WorkshopSource;
  workshop: WorkshopData;
  setWorkshop: (updater: (prev: WorkshopData) => WorkshopData) => void;
  /** A foreign state is about to replace the local one (e.g. to record an undo step). */
  onExternalUpdate?: (update: ExternalUpdate) => void;
  /**
   * The server added or removed persons linked to accounts and the local
   * state takes that over (strategy a, no undo step): apply `delta` to the
   * undo/redo states with `applyPersonsDelta`, so undo never brings back a
   * removed person or takes away an added one.
   */
  onPersonsRebase?: (delta: PersonsDelta) => void;
  /** The logged-in person: unsaved edits are only restored for the one who made them. */
  userId: number | null;
}

export interface WorkshopServerSync {
  /** A server source has not answered yet. */
  isLoading: boolean;
  /** The plan could not be opened; the planner shows an error page instead. */
  loadError: LoadErrorKind | null;
  /** Loads the source again after a load error. */
  retryLoad: () => void;
  /** Permission, owner and sharing state of the loaded plan; null for snapshots and while loading. */
  sessionInfo: SessionInfo | null;
  /** Edits are possible and get saved: a session with `owner`/`edit` permission whose write access still holds. */
  canEdit: boolean;
  incomingUpdate: IncomingUpdate | null;
  hasUnsyncedChanges: boolean;
  /**
   * Cause of the current sync failure. `null` while the sync is healthy, while
   * loading, or during a single transient failure that is still being retried.
   */
  syncFailureReason: SyncFailureReason | null;
  /** Code and server message of a `rejected` save (e.g. only the owner may change field visibility). */
  syncFailureDetail: SyncFailureDetail | null;
  restoredEdits: RestoredEdits | null;
  pollNow: () => Promise<void>;
  /** Replaces the local state with the incoming one (the local one stays reachable by undo). */
  acceptIncomingUpdate: () => void;
  /** Gives up the local unsaved state of this session, e.g. once it was saved as a copy. */
  discardUnsavedChanges: () => void;
  /**
   * After a refused save: gives up the local state (and its stash) and shows
   * the current server state again. Kept in the history, the refused state
   * is not reached by undo/redo (useWorkshop checks it). Resolves with the
   * state it applied, or null (it could not be loaded; the load error shows).
   */
  reloadServerState: () => Promise<LoadedPlan | null>;
  /**
   * Sends pending edits now and waits until no PUT is due or running (at most
   * 15 s); resolves `clean` when the server has the local state.
   */
  flushPendingSave: () => Promise<FlushResult>;
  /**
   * Runs a server write that replaces the plan (restoring a version): saves
   * pending edits first (a refused local state is given up instead), pauses
   * PUTs and plan polls while it runs, and adopts the answer as the synced
   * state. `write` gets a fresh commitId and resolves with the session.
   */
  replacePlanOnServer: (write: (commitId: string) => Promise<SessionDetail>) => Promise<ReplaceOutcome>;
  /** A replacing write runs (restore): edits must wait. */
  isReplacing: boolean;
  /** The same, read at call time (for mutations created before it started). */
  isReplacingNow: () => boolean;
  /**
   * Called whenever the synced version rises (own save, applied change,
   * restore). Returns the unsubscribe function. Causes no renders.
   */
  subscribeServerVersion: (listener: (version: number) => void) => () => void;
  /** The last state known to be on the server (null after a conflict, before loading). */
  getLastSyncedData: () => WorkshopData | null;
  markDirty: () => void;
  /** Tell the sync about edits that live in an open form, not yet in the workshop. */
  setHasPendingFormEdits: (hasEdits: boolean) => void;
  /**
   * Read the current refs and return true when local edits would be lost by
   * closing now: a conflict is open, or unsaved edits cannot be saved.
   */
  getHasUnsavedCloseRisk: () => boolean;
  /** Shared Live Mode state of a server source (null for snapshots). Stable for the mount. */
  liveChannel: LiveChannel | null;
}

const isWritable = (permission: SessionPermission | null) => permission === 'owner' || permission === 'edit';

export const useWorkshopServerSync = ({
  source,
  workshop,
  setWorkshop,
  onExternalUpdate,
  onPersonsRebase,
  userId,
}: UseWorkshopServerSyncArgs): WorkshopServerSync => {
  const [initialSource] = useState(source);
  // Snapshots and version previews carry their plan: no server, no polling, no Live Mode channel.
  const serverSource: ServerSource | null = initialSource.kind === 'snapshot' || initialSource.kind === 'version' ? null : initialSource;
  const [liveChannel] = useState<LiveChannel | null>(() => (serverSource === null ? null : createLiveChannel()));
  const sessionId = initialSource.kind === 'session' ? initialSource.id : null;

  const [isLoading, setIsLoading] = useState(serverSource !== null);
  const [loadError, setLoadError] = useState<LoadErrorKind | null>(null);
  const [sessionInfo, setSessionInfo] = useState<SessionInfo | null>(null);
  const [incomingUpdate, setIncomingUpdate] = useState<IncomingUpdate | null>(null);
  const [hasUnsyncedChanges, setHasUnsyncedChanges] = useState(false);
  const [syncFailureReason, setSyncFailureReason] = useState<SyncFailureReason | null>(null);
  const [syncFailureDetail, setSyncFailureDetail] = useState<SyncFailureDetail | null>(null);
  const [restoredEdits, setRestoredEdits] = useState<RestoredEdits | null>(null);
  const [isReplacing, setIsReplacing] = useState(false);

  // The last known person: a 401 clears the login before the planner unmounts.
  const userIdRef = useRef(userId);
  if (userId !== null) userIdRef.current = userId;
  const permissionRef = useRef<SessionPermission | null>(null);
  const isLoadingRef = useRef(isLoading);
  const loadErrorRef = useRef(loadError);
  loadErrorRef.current = loadError;
  // Written synchronously: a poll or timer running before the next render must already see it.
  const serverVersionRef = useRef(0);
  const incomingUpdateRef = useRef(incomingUpdate);
  const activityTimestampRef = useRef(0);
  const isDirtyRef = useRef(false);
  const isConflictedRef = useRef(false);
  const syncFailureReasonRef = useRef<SyncFailureReason | null>(null);

  const workshopRef = useRef(workshop);
  workshopRef.current = workshop;
  // Bumped on every local mutation. An identical workshop object alone does
  // not prove "no edits" while a state update still waits for its render.
  const dirtyGenerationRef = useRef(0);
  const committedDirtyGenerationRef = useRef(0);
  // Bumped by a new load and by discarding: late responses of before are void.
  const generationRef = useRef(0);
  const inFlightPutRef = useRef<InFlightPut | null>(null);
  const unconfirmedPutsRef = useRef<UnconfirmedPut[]>([]);
  const lastSyncedDataRef = useRef<WorkshopData | null>(null);
  const putDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const putRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const putDueRef = useRef(false);
  const putPendingSinceRef = useRef<number | null>(null);
  const waitingForOnlineRef = useRef(false);
  const failedPutAttemptsRef = useRef(0);
  const pollInFlightRef = useRef(false);
  const hasPendingFormEditsRef = useRef(false);
  const isUnmountedRef = useRef(false);
  const sendPutRef = useRef<((options?: { keepalive?: boolean }) => void) | null>(null);
  // A write that replaces the plan (restore) runs: no PUT, no plan poll.
  const writeInFlightRef = useRef(false);
  // commitIds of replacing writes of this planner (a lost answer, then seen by a poll).
  const ownReplaceCommitIdsRef = useRef(new Set<string>());
  const versionListenersRef = useRef(new Set<(version: number) => void>());
  // A rebase whose state is not rendered yet: no PUT and no plan poll until it is adopted.
  const pendingRebaseRef = useRef<PendingRebase | null>(null);

  /** Tells the subscribers when the synced version rose. */
  const notifyVersion = useCallback((previous: number, version: number) => {
    if (version <= previous) return;
    for (const listener of [...versionListenersRef.current]) {
      try {
        listener(version);
      } catch (error) {
        console.error('Version listener failed:', error);
      }
    }
  }, []);

  /** Edits are allowed and saved: read at call time, so timers never act on a stale permission. */
  const canEditNow = useCallback(
    () => sessionId !== null && isWritable(permissionRef.current) && syncFailureReasonRef.current !== 'forbidden',
    [sessionId],
  );

  const updateUnsyncedState = useCallback(() => {
    setHasUnsyncedChanges(sessionId !== null && (isDirtyRef.current || incomingUpdateRef.current !== null));
  }, [sessionId]);

  /** The local state now equals this server state: nothing is left to sync. */
  const applySyncedVersion = useCallback((version: number, data: WorkshopData) => {
    const previous = serverVersionRef.current;
    serverVersionRef.current = version;
    lastSyncedDataRef.current = data;
    isDirtyRef.current = false;
    updateUnsyncedState();
    notifyVersion(previous, version);
  }, [updateUnsyncedState, notifyVersion]);

  const clearPutTimers = useCallback(() => {
    if (putDebounceTimerRef.current) clearTimeout(putDebounceTimerRef.current);
    if (putRetryTimerRef.current) clearTimeout(putRetryTimerRef.current);
    putDebounceTimerRef.current = null;
    putRetryTimerRef.current = null;
    putDueRef.current = false;
    putPendingSinceRef.current = null;
    waitingForOnlineRef.current = false;
  }, []);

  const clearSyncFailure = useCallback(() => {
    failedPutAttemptsRef.current = 0;
    syncFailureReasonRef.current = null;
    setSyncFailureReason(null);
    setSyncFailureDetail(null);
  }, []);

  const showSyncFailure = useCallback((reason: SyncFailureReason, detail: SyncFailureDetail | null = null) => {
    syncFailureReasonRef.current = reason;
    setSyncFailureReason(reason);
    setSyncFailureDetail(detail);
  }, []);

  const setIncoming = useCallback((incoming: IncomingUpdate | null) => {
    incomingUpdateRef.current = incoming;
    setIncomingUpdate(incoming);
  }, []);

  /** Keeps edits that may not reach the server in this tab, for the next visit. */
  const stashIfUnsaved = useCallback(() => {
    if (!sessionId || !canEditNow()) return;
    if (!isDirtyRef.current && !isConflictedRef.current) return;
    const data = workshopRef.current;
    const lastPut = unconfirmedPutsRef.current.at(-1);
    stashUnsavedEdits(sessionId, {
      userId: userIdRef.current,
      data,
      baseVersion: serverVersionRef.current,
      commitId: lastPut?.data === data ? lastPut.commitId : null,
    });
  }, [sessionId, canEditNow]);

  /**
   * The server holds a state the local one was not based on. Local edits and
   * the version stay as they are, so nothing can overwrite either side before
   * the user decides.
   */
  const raiseConflict = useCallback((incoming: IncomingUpdate) => {
    isConflictedRef.current = true;
    pendingRebaseRef.current = null;
    setIncoming(incoming);
    clearPutTimers();
    clearSyncFailure();
    updateUnsyncedState();
  }, [clearPutTimers, clearSyncFailure, setIncoming, updateUnsyncedState]);

  /**
   * A newer server state arrived while local edits are unsynced (a PUT
   * answered 409, a poll): rebases them onto it where the two cannot collide
   * (lib/planRebase; (a) persons-only server change, then (b) text-only local
   * edits). The rebased state replaces the local one; the server version is
   * adopted once it is rendered (see the save effect), and a PUT on top of it
   * follows. False: nothing changed, the conflict flow decides.
   */
  const rebaseOnto = useCallback((incoming: IncomingUpdate): boolean => {
    const base = lastSyncedDataRef.current;
    // Never across a restore, and never under input that lives in an open form only.
    if (!base || incoming.restore || hasPendingFormEditsRef.current || pendingRebaseRef.current) return false;
    const local = workshopRef.current;
    const pending: PendingRebase = { incoming, generation: generationRef.current, applied: false };

    // The base is the last synced state – or an own save whose answer got lost (newest first):
    // then the server state is that save plus persons, and the local state (that save and the
    // edits after it) only takes the persons. Only for (a): that the server state equals the
    // save apart from persons proves the save arrived; (b) cannot tell a lost save from one
    // that never arrived and would drop its edits.
    let delta = serverPersonsDelta(base, incoming.data);
    for (let i = unconfirmedPutsRef.current.length - 1; !delta && i >= 0; i--) {
      delta = serverPersonsDelta(unconfirmedPutsRef.current[i].data, incoming.data);
    }
    if (delta && canApplyPersonsDelta(local, delta)) {
      // (a) No undo step: the history takes the same change.
      onPersonsRebase?.(delta);
      pendingRebaseRef.current = pending;
      setWorkshop((current) => {
        pending.applied = true;
        const next = applyPersonsDelta(current, delta);
        // Always a new object: its render adopts the version (see the save effect).
        return next === current ? { ...current } : next;
      });
      return true;
    }

    const merge = mergeLocalTextEdits(base, local, incoming.data);
    if (merge.kind !== 'merged') return false;
    // (b) Like an applied poll: the server's changes are one undo step.
    onExternalUpdate?.({ fromVersion: serverVersionRef.current, toVersion: incoming.version, restore: null, ownRestore: false });
    pendingRebaseRef.current = pending;
    setWorkshop((current) => {
      if (current === local) {
        pending.applied = true;
        return merge.data;
      }
      // An edit came in before this update: lay the texts over the server state again.
      const again = mergeLocalTextEdits(base, current, incoming.data);
      if (again.kind === 'merged') {
        pending.applied = true;
        return again.data;
      }
      // It is not a text edit (or clashes): the person decides, nothing is overwritten.
      if (pendingRebaseRef.current === pending) {
        pendingRebaseRef.current = null;
        queueMicrotask(() => raiseConflict(incoming));
      }
      return current;
    });
    return true;
  }, [setWorkshop, onExternalUpdate, onPersonsRebase, raiseConflict]);

  /** The rebased state is rendered: it is the local state on top of `incoming`, saved next. */
  const adoptRebase = useCallback((incoming: IncomingUpdate) => {
    const previous = serverVersionRef.current;
    serverVersionRef.current = incoming.version;
    lastSyncedDataRef.current = incoming.data;
    // The PUTs before were refused (409) or are contained in this state.
    unconfirmedPutsRef.current = [];
    dirtyGenerationRef.current += 1;
    isDirtyRef.current = true;
    updateUnsyncedState();
    notifyVersion(previous, incoming.version);
  }, [updateUnsyncedState, notifyVersion]);

  const load = useCallback(async () => {
    if (!serverSource) return;
    const generation = ++generationRef.current;
    isLoadingRef.current = true;
    setIsLoading(true);
    setLoadError(null);
    const result = await loadPlan(serverSource);
    if (generationRef.current !== generation || isUnmountedRef.current) return;
    isLoadingRef.current = false;
    if (result.status === 'error') {
      setLoadError(result.kind);
      setIsLoading(false);
      return;
    }

    const { plan } = result;
    if (plan.live) liveChannel?.publish(plan.live);
    permissionRef.current = plan.info.permission;
    setSessionInfo(plan.info);
    const stash = sessionId && isWritable(plan.info.permission) ? readUnsavedEdits(sessionId, userIdRef.current) : null;
    const stashIsSaved = !!stash && (
      (stash.commitId !== null && stash.commitId === plan.commitId)
      || JSON.stringify(stash.data) === JSON.stringify(plan.data)
    );
    if (stash && !stashIsSaved) {
      setWorkshop(() => stash.data);
      dirtyGenerationRef.current += 1;
      isDirtyRef.current = true;
      if (stash.baseVersion === plan.version) {
        // Nobody changed the session since: the edits continue where they stopped.
        serverVersionRef.current = plan.version;
        lastSyncedDataRef.current = plan.data;
        updateUnsyncedState();
        setRestoredEdits('applied');
      } else {
        serverVersionRef.current = stash.baseVersion;
        lastSyncedDataRef.current = null;
        raiseConflict({ data: plan.data, version: plan.version, restore: restoreBetween(plan.lastRestore, stash.baseVersion, plan.version) });
        setRestoredEdits('conflict');
      }
    } else {
      if (stash && sessionId) clearUnsavedEdits(sessionId);
      setWorkshop(() => plan.data);
      applySyncedVersion(plan.version, plan.data);
    }
    setIsLoading(false);
  }, [serverSource, sessionId, liveChannel, setWorkshop, applySyncedVersion, raiseConflict, updateUnsyncedState]);

  // The source is read once per mount.
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const retryLoad = useCallback(() => {
    void load();
  }, [load]);

  /** Sync bookkeeping once `sent` is known to be the server state at `version`. */
  const confirmSentState = useCallback((sent: SentState, version: number) => {
    const previous = serverVersionRef.current;
    serverVersionRef.current = version;
    lastSyncedDataRef.current = sent.data;
    unconfirmedPutsRef.current = [];
    clearSyncFailure();
    const editedSinceSend = workshopRef.current !== sent.data
      || dirtyGenerationRef.current !== sent.dirtyGeneration;
    if (!editedSinceSend) {
      clearPutTimers();
      isDirtyRef.current = false;
      updateUnsyncedState();
      if (sessionId) clearUnsavedEdits(sessionId);
    } else if (putDueRef.current || !putDebounceTimerRef.current) {
      sendPutRef.current?.();
    }
    notifyVersion(previous, version);
  }, [sessionId, clearPutTimers, clearSyncFailure, updateUnsyncedState, notifyVersion]);

  /**
   * Wrap up a failed PUT: retry transient errors, stop on permanent ones. A
   * `rejected` save keeps the local state and the write access (e.g. 403
   * visibility_owner_only); the next edit is tried again.
   */
  const handlePutFailure = useCallback((reason: SyncFailureReason, detail: SyncFailureDetail | null = null) => {
    if (reason !== 'server') {
      failedPutAttemptsRef.current = 0;
      if (reason !== 'rejected') clearPutTimers();
      if (reason === 'forbidden') {
        // The write permission is gone for good (until reloaded): view only from now on.
        permissionRef.current = 'view';
        setSessionInfo((info) => info && { ...info, permission: 'view' });
      }
      showSyncFailure(reason, detail);
      // The app redirects to the login page next; the edits wait in this tab.
      if (reason === 'unauthenticated') stashIfUnsaved();
      // A newer state may pass where the refused one did not.
      if (reason === 'rejected' && putDueRef.current) sendPutRef.current?.();
      return;
    }
    // After leaving the planner nobody would see a retry: keep the edits for the next visit.
    if (isUnmountedRef.current) {
      stashIfUnsaved();
      return;
    }
    failedPutAttemptsRef.current += 1;
    const isOffline = navigator.onLine === false;
    // A single failure that the retry resolves is not worth a warning.
    if (isOffline || failedPutAttemptsRef.current > 1) showSyncFailure('server');
    if (isOffline) {
      waitingForOnlineRef.current = true;
      return;
    }
    if (putDebounceTimerRef.current) return;
    const delay = Math.min(
      SERVER_PUT_RETRY_MS * 2 ** (failedPutAttemptsRef.current - 1),
      SERVER_PUT_RETRY_MAX_MS,
    );
    putRetryTimerRef.current = setTimeout(() => {
      putRetryTimerRef.current = null;
      sendPutRef.current?.();
    }, delay);
  }, [clearPutTimers, showSyncFailure, stashIfUnsaved]);

  /**
   * Sends the current state. `keepalive` is for a page that is going away: the
   * request survives it, but only for small plans, the rest stays stashed.
   */
  const sendPut = useCallback(({ keepalive = false }: { keepalive?: boolean } = {}) => {
    if (!sessionId || !canEditNow() || inFlightPutRef.current || isConflictedRef.current || writeInFlightRef.current) return;
    // A rebased state is not rendered yet: its render schedules the PUT (with the new version).
    if (pendingRebaseRef.current) return;
    const failure = syncFailureReasonRef.current;
    if (failure === 'deleted' || failure === 'unauthenticated') return;
    if (!isDirtyRef.current) {
      clearPutTimers();
      return;
    }

    const data = workshopRef.current;
    const dirtyGeneration = dirtyGenerationRef.current;
    if (data === lastSyncedDataRef.current) {
      clearPutTimers();
      // E.g. undo back to the synced state. The workshop object is only final
      // once no generation is waiting for its render; the effect covers that.
      if (committedDirtyGenerationRef.current === dirtyGeneration) {
        isDirtyRef.current = false;
        clearSyncFailure();
        updateUnsyncedState();
      }
      return;
    }
    const leaving = keepalive || isUnmountedRef.current;
    if (navigator.onLine === false) {
      if (!leaving) {
        clearPutTimers();
        waitingForOnlineRef.current = true;
        showSyncFailure('server');
      }
      return;
    }

    const commitId = createCommitId();
    const baseVersion = serverVersionRef.current;
    if (keepalive && savePlanBodySize(data, baseVersion, commitId) > KEEPALIVE_BODY_LIMIT) return;
    clearPutTimers();
    const generation = generationRef.current;
    let settle: () => void = () => {};
    const done = new Promise<void>((resolve) => { settle = resolve; });
    const flight: InFlightPut = { data, dirtyGeneration, generation, done };
    inFlightPutRef.current = flight;
    // Registered before sending: the request may reach the server even if its response does not.
    unconfirmedPutsRef.current.push({ commitId, data, dirtyGeneration });
    if (leaving) stashIfUnsaved();
    void savePlan(sessionId, data, baseVersion, commitId, { keepalive }).then((result) => {
      // Waiters (flushPendingSave) continue once this handler is done.
      settle();
      if (generationRef.current !== generation) return;
      inFlightPutRef.current = null;
      if (result.status === 'conflict') {
        const ownPut = unconfirmedPutsRef.current.find((put) => put.commitId === result.plan.commitId);
        if (ownPut) confirmSentState(ownPut, result.plan.version);
        else {
          const incoming: IncomingUpdate = {
            data: result.plan.data,
            version: result.plan.version,
            restore: restoreBetween(result.plan.lastRestore, serverVersionRef.current, result.plan.version),
          };
          if (!rebaseOnto(incoming)) raiseConflict(incoming);
        }
      } else if (result.status === 'failed') {
        handlePutFailure(result.reason, result.detail ?? null);
      } else {
        confirmSentState(flight, result.version);
      }
    });
  }, [
    sessionId,
    canEditNow,
    clearPutTimers,
    clearSyncFailure,
    confirmSentState,
    handlePutFailure,
    raiseConflict,
    rebaseOnto,
    showSyncFailure,
    stashIfUnsaved,
    updateUnsyncedState,
  ]);
  sendPutRef.current = sendPut;

  const schedulePut = useCallback(() => {
    if (putDebounceTimerRef.current) clearTimeout(putDebounceTimerRef.current);
    const now = Date.now();
    putPendingSinceRef.current ??= now;
    const maxWaitLeft = DEBOUNCE_TIMES.SERVER_PUT_MAX_WAIT - (now - putPendingSinceRef.current);
    putDebounceTimerRef.current = setTimeout(() => {
      putDebounceTimerRef.current = null;
      if (inFlightPutRef.current) putDueRef.current = true;
      else sendPut();
    }, Math.max(0, Math.min(DEBOUNCE_TIMES.SERVER_PUT, maxWaitLeft)));
  }, [sendPut]);

  const canEdit = sessionId !== null && isWritable(sessionInfo?.permission ?? null) && syncFailureReason !== 'forbidden';

  // Save edits. A failed PUT (network/server error, not a conflict) is retried
  // with a growing delay until it succeeds or a conflict occurs. Permanent
  // failures (permission withdrawn, session deleted, login ended) stop it.
  useEffect(() => {
    // A rebased state is rendered now: from here on it is based on the server state it came from.
    const pending = pendingRebaseRef.current;
    if (pending?.applied) {
      pendingRebaseRef.current = null;
      if (pending.generation === generationRef.current && !isConflictedRef.current) adoptRebase(pending.incoming);
    }
    committedDirtyGenerationRef.current = dirtyGenerationRef.current;
    if (isLoading || !canEdit) return;
    if (!isDirtyRef.current || isConflictedRef.current) return;
    const failure = syncFailureReasonRef.current;
    if (failure === 'deleted' || failure === 'unauthenticated') return;
    schedulePut();
  }, [workshop, isLoading, canEdit, schedulePut, adoptRebase]);

  // In-app navigation away from the planner fires no beforeunload warning, so
  // a pending edit is sent right away instead of being dropped with the timer.
  useEffect(() => {
    isUnmountedRef.current = false;
    return () => {
      isUnmountedRef.current = true;
      const hasPendingPut = putDebounceTimerRef.current !== null
        || putRetryTimerRef.current !== null
        || putDueRef.current
        || waitingForOnlineRef.current;
      if (hasPendingPut) {
        clearPutTimers();
        // A running PUT sends the rest when it returns.
        putDueRef.current = true;
        sendPutRef.current?.();
      }
      stashIfUnsaved();
    };
  }, [clearPutTimers, stashIfUnsaved]);

  // Leaving the page: the browser asks first while edits are not saved yet.
  // If the person leaves anyway, a small pending save still goes out and the
  // state is kept in this tab for a reload.
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (canEditNow() && (isDirtyRef.current || incomingUpdateRef.current)) {
        event.preventDefault();
        event.returnValue = ''; // legacy Chrome/Edge requirement
      }
    };
    const handlePageHide = () => {
      if (putDebounceTimerRef.current || putRetryTimerRef.current || putDueRef.current) {
        sendPutRef.current?.({ keepalive: true });
      }
      stashIfUnsaved();
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [canEditNow, stashIfUnsaved]);

  // Track local activity: polling is faster while someone works on the plan.
  useEffect(() => {
    activityTimestampRef.current = Date.now();
  }, [workshop]);

  /** Only the live state, while the plan poll pauses but Live Mode wants to stay current. */
  const pollLiveOnly = useCallback(async () => {
    if (!serverSource || !liveChannel?.wantsFastPolling()) return;
    pollInFlightRef.current = true;
    try {
      const live = await fetchLive(serverSource);
      if (live) liveChannel.publish(live);
    } finally {
      pollInFlightRef.current = false;
    }
  }, [serverSource, liveChannel]);

  const pollOnce = useCallback(async () => {
    if (!serverSource || isLoadingRef.current || loadErrorRef.current) return;
    if (pollInFlightRef.current) return;
    const failure = syncFailureReasonRef.current;
    if (failure === 'deleted' || failure === 'unauthenticated' || navigator.onLine === false) return;
    // A dirty writer has a PUT due, which runs the same check on the server.
    const putDue = isDirtyRef.current && canEditNow() && (failure === null || failure === 'server');
    if (isConflictedRef.current || inFlightPutRef.current || putDue || writeInFlightRef.current || pendingRebaseRef.current) {
      await pollLiveOnly();
      return;
    }

    const generation = generationRef.current;
    pollInFlightRef.current = true;
    try {
      const version = await fetchPlanVersion(serverSource);
      if (generationRef.current !== generation) return;
      if (version.status === 'ok' && version.live) liveChannel?.publish(version.live);
      if (version.status === 'gone') {
        clearPutTimers();
        showSyncFailure('deleted');
        return;
      }
      if (version.status === 'unauthenticated') {
        showSyncFailure('unauthenticated');
        stashIfUnsaved();
        return;
      }
      if (version.status !== 'ok') return;
      // A PUT (or a restore) started meanwhile: its response decides, and this version may be its own.
      if (inFlightPutRef.current || writeInFlightRef.current || version.version <= serverVersionRef.current) return;
      if (isConflictedRef.current) {
        if (version.version <= (incomingUpdateRef.current?.version ?? 0)) return;
      } else {
        // An own write whose response got lost: the version alone confirms it.
        const ownPut = unconfirmedPutsRef.current.find((put) => put.commitId === version.commitId);
        if (ownPut) {
          confirmSentState(ownPut, version.version);
          return;
        }
      }

      const loaded = await loadPlan(serverSource);
      if (generationRef.current !== generation) return;
      if (loaded.status === 'error') {
        if (loaded.kind === 'notFound' || loaded.kind === 'linkNotFound') {
          clearPutTimers();
          showSyncFailure('deleted');
        }
        return;
      }
      const { plan } = loaded;
      if (plan.live) liveChannel?.publish(plan.live);
      if (writeInFlightRef.current) return;
      permissionRef.current = plan.info.permission;
      setSessionInfo(plan.info);
      if (inFlightPutRef.current || pendingRebaseRef.current || plan.version <= serverVersionRef.current) return;

      const restore = restoreBetween(plan.lastRestore, serverVersionRef.current, plan.version);
      if (isConflictedRef.current) {
        const current = incomingUpdateRef.current;
        if (!current || plan.version > current.version) {
          setIncoming({ data: plan.data, version: plan.version, restore: restore ?? current?.restore ?? null });
        }
        return;
      }
      const ownPut = unconfirmedPutsRef.current.find((put) => put.commitId === plan.commitId);
      const base = lastSyncedDataRef.current;
      // Only persons linked to accounts changed (access granted or withdrawn): taken over
      // without an undo step, the undo/redo states take the same change.
      const personsDelta = !restore && base ? serverPersonsDelta(base, plan.data) : null;
      if (ownPut) {
        confirmSentState(ownPut, plan.version);
      } else if (isDirtyRef.current || hasPendingFormEditsRef.current) {
        const incoming: IncomingUpdate = { data: plan.data, version: plan.version, restore };
        if (!rebaseOnto(incoming)) raiseConflict(incoming);
      } else if (personsDelta) {
        const local = workshopRef.current;
        onPersonsRebase?.(personsDelta);
        // An edit that has not rendered yet keeps its place (and is saved on top of this version).
        setWorkshop((current) => (current === local ? plan.data : applyPersonsDelta(current, personsDelta)));
        applySyncedVersion(plan.version, plan.data);
      } else {
        onExternalUpdate?.({
          fromVersion: serverVersionRef.current,
          toVersion: plan.version,
          restore,
          ownRestore: !!restore?.commitId && ownReplaceCommitIdsRef.current.has(restore.commitId),
        });
        setWorkshop(() => plan.data);
        applySyncedVersion(plan.version, plan.data);
      }
    } finally {
      pollInFlightRef.current = false;
    }
  }, [
    serverSource,
    liveChannel,
    canEditNow,
    pollLiveOnly,
    applySyncedVersion,
    clearPutTimers,
    confirmSentState,
    onExternalUpdate,
    onPersonsRebase,
    raiseConflict,
    rebaseOnto,
    setIncoming,
    setWorkshop,
    showSyncFailure,
    stashIfUnsaved,
  ]);

  useEffect(() => {
    if (!serverSource || isLoading || loadError) return;

    let timeoutId: ReturnType<typeof setTimeout>;
    let cancelled = false;

    const getInterval = (): number => {
      if (liveChannel?.wantsFastPolling()) return POLLING_INTERVALS.LIVE;
      const age = Date.now() - activityTimestampRef.current;
      if (age < POLLING_AGE_THRESHOLDS.ACTIVE_MS) return POLLING_INTERVALS.ACTIVE;
      if (age < POLLING_AGE_THRESHOLDS.COOLING_MS) return POLLING_INTERVALS.COOLING;
      return POLLING_INTERVALS.IDLE;
    };

    let polling = false;
    const poll = async () => {
      if (cancelled || document.visibilityState === 'hidden') return;

      polling = true;
      try {
        await pollOnce();
      } catch (error) {
        console.error('Polling failed:', error);
      } finally {
        polling = false;
      }

      if (!cancelled) {
        timeoutId = setTimeout(poll, getInterval());
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timeoutId);
        poll();
      }
    };

    const handleFocus = () => {
      clearTimeout(timeoutId);
      poll();
    };

    const handleOnline = () => {
      clearTimeout(timeoutId);
      if (waitingForOnlineRef.current || putRetryTimerRef.current) sendPut();
      poll();
    };

    // Live Mode just asked for (or gave up) fast polling: ask now, then at the new pace.
    // A running poll picks the new pace itself when it schedules the next one.
    const handleFastPollingChange = () => {
      if (polling) return;
      clearTimeout(timeoutId);
      timeoutId = setTimeout(poll, liveChannel?.wantsFastPolling() ? 0 : getInterval());
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    const stopFastPollingListener = liveChannel?.onFastPollingChange(handleFastPollingChange);
    timeoutId = setTimeout(poll, getInterval());

    return () => {
      cancelled = true;
      stopFastPollingListener?.();
      clearTimeout(timeoutId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
    };
  }, [serverSource, liveChannel, isLoading, loadError, pollOnce, sendPut]);

  const acceptIncomingUpdate = useCallback(() => {
    const current = incomingUpdateRef.current;
    if (!current) return;
    setIncoming(null);
    onExternalUpdate?.({
      fromVersion: serverVersionRef.current,
      toVersion: current.version,
      restore: current.restore,
      ownRestore: !!current.restore?.commitId && ownReplaceCommitIdsRef.current.has(current.restore.commitId),
    });
    setWorkshop(() => current.data);
    applySyncedVersion(current.version, current.data);
    // Accepting discards all local unsynced changes, so any pending
    // sync-error state is resolved with it.
    clearPutTimers();
    clearSyncFailure();
    unconfirmedPutsRef.current = [];
    isConflictedRef.current = false;
    if (sessionId) clearUnsavedEdits(sessionId);
    // Polling paused during the conflict, so the server may be further ahead.
    pollOnce().catch((error) => console.error('Polling failed:', error));
  }, [sessionId, applySyncedVersion, clearPutTimers, clearSyncFailure, onExternalUpdate, pollOnce, setIncoming, setWorkshop]);

  const discardUnsavedChanges = useCallback(() => {
    generationRef.current += 1;
    clearPutTimers();
    pendingRebaseRef.current = null;
    inFlightPutRef.current = null;
    unconfirmedPutsRef.current = [];
    isDirtyRef.current = false;
    isConflictedRef.current = false;
    setIncoming(null);
    if (sessionId) clearUnsavedEdits(sessionId);
    updateUnsyncedState();
  }, [sessionId, clearPutTimers, setIncoming, updateUnsyncedState]);

  const reloadServerState = useCallback(async (): Promise<LoadedPlan | null> => {
    if (!serverSource) return null;
    discardUnsavedChanges();
    clearSyncFailure();
    const generation = generationRef.current;
    const loaded = await loadPlan(serverSource);
    if (generationRef.current !== generation || isUnmountedRef.current) return null;
    if (loaded.status === 'error') {
      // E.g. offline: the regular load shows why and offers a retry.
      void load();
      return null;
    }
    const { plan } = loaded;
    if (plan.live) liveChannel?.publish(plan.live);
    permissionRef.current = plan.info.permission;
    setSessionInfo(plan.info);
    setWorkshop(() => plan.data);
    applySyncedVersion(plan.version, plan.data);
    return plan;
  }, [serverSource, discardUnsavedChanges, clearSyncFailure, load, liveChannel, setWorkshop, applySyncedVersion]);

  const flushPendingSave = useCallback(async (): Promise<FlushResult> => {
    if (!sessionId) return 'readOnly';
    const deadline = Date.now() + FLUSH_TIMEOUT_MS;
    // Edits made while a PUT runs share a follow-up PUT: a few rounds settle them.
    for (let round = 0; round < 10; round += 1) {
      if (isConflictedRef.current) return 'conflict';
      if (!canEditNow()) return 'readOnly';
      const failure = syncFailureReasonRef.current;
      if (failure === 'rejected') return 'rejected';
      if (failure === 'deleted' || failure === 'unauthenticated') return 'failing';
      const flight = inFlightPutRef.current;
      if (flight) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([flight.done, new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); })]);
        clearTimeout(timer);
        if (Date.now() >= deadline) break;
        // A failed PUT is retried later; for now the state is not saved.
        if (failedPutAttemptsRef.current > 0 && isDirtyRef.current) return navigator.onLine === false ? 'offline' : 'failing';
        continue;
      }
      if (!isDirtyRef.current) return 'clean';
      if (navigator.onLine === false) return 'offline';
      // Send now instead of after the debounce (or the retry delay).
      if (putDebounceTimerRef.current) clearTimeout(putDebounceTimerRef.current);
      if (putRetryTimerRef.current) clearTimeout(putRetryTimerRef.current);
      putDebounceTimerRef.current = null;
      putRetryTimerRef.current = null;
      sendPutRef.current?.();
      // Nothing went out (e.g. undo back to the saved state, confirmed with the next render).
      if (!inFlightPutRef.current) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    if (isConflictedRef.current) return 'conflict';
    return isDirtyRef.current ? 'failing' : 'clean';
  }, [sessionId, canEditNow]);

  /**
   * Takes a server state as the synced one (a restore's answer): local edits,
   * timers, a conflict and a refused state are given up, the permission and
   * field info follow the state. Ignored when the synced version is newer.
   */
  const adoptServerState = useCallback((plan: LoadedPlan): boolean => {
    if (plan.version < serverVersionRef.current) return false;
    discardUnsavedChanges();
    clearSyncFailure();
    if (plan.live) liveChannel?.publish(plan.live);
    permissionRef.current = plan.info.permission;
    setSessionInfo(plan.info);
    setWorkshop(() => plan.data);
    applySyncedVersion(plan.version, plan.data);
    return true;
  }, [discardUnsavedChanges, clearSyncFailure, liveChannel, setWorkshop, applySyncedVersion]);

  const replacePlanOnServer = useCallback(async (
    write: (commitId: string) => Promise<SessionDetail>,
  ): Promise<ReplaceOutcome> => {
    if (!sessionId || !serverSource) return { status: 'blocked', reason: 'readOnly' };
    if (writeInFlightRef.current) return { status: 'blocked', reason: 'busy' };
    const flushed = await flushPendingSave();
    // A refused local state cannot be saved: restoring is a way out of it (it is given up).
    if (flushed !== 'clean' && flushed !== 'rejected') return { status: 'blocked', reason: flushed };
    if (navigator.onLine === false) return { status: 'blocked', reason: 'offline' };
    if (writeInFlightRef.current) return { status: 'blocked', reason: 'busy' };

    writeInFlightRef.current = true;
    setIsReplacing(true);
    clearPutTimers();
    const commitId = createCommitId();
    ownReplaceCommitIdsRef.current.add(commitId);
    const startedAt = Date.now();
    try {
      const session = await write(commitId);
      writeInFlightRef.current = false;
      const plan = planOfSession(session, toLiveSnapshot(session, startedAt, Date.now()));
      if (!isUnmountedRef.current) adoptServerState(plan);
      return { status: 'replaced', plan };
    } catch (error) {
      writeInFlightRef.current = false;
      if (isApiError(error) && error.isNetworkError) {
        // It may have reached the server: the current state tells, by its commitId.
        const plan = isUnmountedRef.current ? null : await reloadServerState();
        return { status: 'uncertain', replaced: plan !== null && plan.commitId === commitId };
      }
      return { status: 'failed', error };
    } finally {
      writeInFlightRef.current = false;
      if (!isUnmountedRef.current) setIsReplacing(false);
    }
  }, [sessionId, serverSource, flushPendingSave, clearPutTimers, adoptServerState, reloadServerState]);

  const isReplacingNow = useCallback(() => writeInFlightRef.current, []);

  const subscribeServerVersion = useCallback((listener: (version: number) => void) => {
    versionListenersRef.current.add(listener);
    return () => {
      versionListenersRef.current.delete(listener);
    };
  }, []);

  const getLastSyncedData = useCallback(() => lastSyncedDataRef.current, []);

  const markDirty = useCallback(() => {
    dirtyGenerationRef.current += 1;
    isDirtyRef.current = true;
    updateUnsyncedState();
  }, [updateUnsyncedState]);

  const setHasPendingFormEdits = useCallback((hasEdits: boolean) => {
    hasPendingFormEditsRef.current = hasEdits;
  }, []);

  const getHasUnsavedCloseRisk = useCallback((): boolean => (
    sessionId !== null && (
      incomingUpdateRef.current !== null
      || (isDirtyRef.current && syncFailureReasonRef.current !== null)
    )
  ), [sessionId]);

  return {
    isLoading,
    loadError,
    retryLoad,
    sessionInfo,
    canEdit,
    incomingUpdate,
    hasUnsyncedChanges,
    syncFailureReason,
    syncFailureDetail,
    restoredEdits,
    pollNow: pollOnce,
    acceptIncomingUpdate,
    discardUnsavedChanges,
    reloadServerState,
    flushPendingSave,
    replacePlanOnServer,
    isReplacing,
    isReplacingNow,
    subscribeServerVersion,
    getLastSyncedData,
    markDirty,
    setHasPendingFormEdits,
    getHasUnsavedCloseRisk,
    liveChannel,
  };
};
