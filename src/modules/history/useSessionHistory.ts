/**
 * useSessionHistory — the data of the history sheet: the activity log and
 * the saved versions of one session, with paging, the person filter, live
 * refresh and the version actions.
 *
 * Lives in the planner (not inside the sheet's content), so the loaded pages
 * survive closing and reopening the sheet. Requests run only while the sheet
 * is open; closing it aborts them. Responses of an older request (another
 * filter, a newer refresh) are ignored.
 *
 * Refreshing merges by id: entries that were merged on the server (same id,
 * new changes) are replaced in place, newer ones are prepended, older pages
 * that were loaded stay.
 *
 * Live refresh while open: whenever the synced plan version rises (own save,
 * someone else's change, a restore) – at most every 3 s for the activity
 * and every 10 s for the versions –, every 30 s (sharing and Live Mode do not
 * change the version), and when the tab becomes visible again.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isApiError } from '@/lib/api/client';
import {
  createVersion as createVersionRequest,
  deleteVersion as deleteVersionRequest,
  getActivity,
  listVersions,
  updateVersion,
} from '@/lib/api/history';
import type { ActivityActor, ActivityEntry, SavedVersion } from '@/lib/api/types';

export type HistoryTab = 'activity' | 'versions';

export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error' | 'forbidden';

export interface ActivityState {
  status: LoadStatus;
  entries: ActivityEntry[];
  hasMore: boolean;
  /** `?before=` of the next page. */
  nextBefore: number | null;
  loadingMore: boolean;
  /** Loading the next page failed (the button offers it again). */
  moreFailed: boolean;
  /** Everyone in the log (from the newest unfiltered or filtered first page). */
  actors: ActivityActor[];
  since: string | null;
  /** `ActivityActor.key` of the filter; null = everyone. */
  actor: string | null;
}

export interface VersionsState {
  status: LoadStatus;
  versions: SavedVersion[];
  hasMore: boolean;
  loadingMore: boolean;
  moreFailed: boolean;
}

export interface UseSessionHistoryArgs {
  sessionId: string;
  /** The sheet is open: load, refresh and keep up to date. */
  open: boolean;
  tab: HistoryTab;
  /** From the sync: called whenever the synced version rises. */
  subscribeServerVersion: (listener: (version: number) => void) => () => void;
  /** A history request answered 403 (the write permission is gone): the planner re-reads it. */
  onForbidden?: () => void;
}

const ACTIVITY_PAGE = 30;
const VERSION_PAGE = 50;
/** At most one activity refresh per this many ms after version changes. */
export const ACTIVITY_REFRESH_THROTTLE_MS = 3_000;
export const VERSIONS_REFRESH_THROTTLE_MS = 10_000;
/** Sharing and Live Mode events do not change the plan version: poll while open. */
export const HISTORY_POLL_MS = 30_000;

const INITIAL_ACTIVITY: ActivityState = {
  status: 'idle', entries: [], hasMore: false, nextBefore: null, loadingMore: false, moreFailed: false, actors: [], since: null, actor: null,
};
const INITIAL_VERSIONS: VersionsState = { status: 'idle', versions: [], hasMore: false, loadingMore: false, moreFailed: false };

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

/**
 * Merges a fresh first page (newest first) into loaded ones: same ids are
 * replaced, newer ids are prepended, ids in the fresh page's range that it no
 * longer has are dropped (merged away or no longer visible), older loaded
 * entries stay.
 */
export const mergeFirstPage = <T extends { id: number }>(loaded: T[], fresh: T[], freshHasMore: boolean): T[] => {
  if (loaded.length === 0) return fresh;
  const oldestFresh = fresh.length > 0 ? fresh[fresh.length - 1].id : Infinity;
  // Without more pages the fresh page is everything there is.
  const older = freshHasMore ? loaded.filter((entry) => entry.id < oldestFresh) : [];
  return [...fresh, ...older];
};

/** Adds or replaces versions by id, newest first. */
export const upsertVersions = (list: SavedVersion[], versions: SavedVersion[]): SavedVersion[] => {
  const byId = new Map(list.map((version) => [version.id, version]));
  for (const version of versions) byId.set(version.id, version);
  return [...byId.values()].sort((a, b) => b.id - a.id);
};

export function useSessionHistory({ sessionId, open, tab, subscribeServerVersion, onForbidden }: UseSessionHistoryArgs) {
  const [activity, setActivity] = useState<ActivityState>(INITIAL_ACTIVITY);
  const [versions, setVersions] = useState<VersionsState>(INITIAL_VERSIONS);
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const versionsRef = useRef(versions);
  versionsRef.current = versions;
  const onForbiddenRef = useRef(onForbidden);
  onForbiddenRef.current = onForbidden;

  // One controller and generation per list: a newer request makes older answers void.
  const activityRequest = useRef<{ controller: AbortController; generation: number } | null>(null);
  const activityGeneration = useRef(0);
  const versionsRequest = useRef<{ controller: AbortController; generation: number } | null>(null);
  const versionsGeneration = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activityRequest.current?.controller.abort();
      versionsRequest.current?.controller.abort();
    };
  }, []);

  const failStatus = useCallback((error: unknown): LoadStatus => {
    if (isApiError(error) && error.status === 403) {
      onForbiddenRef.current?.();
      return 'forbidden';
    }
    return 'error';
  }, []);

  /** First page of the activity log; `reset` drops what was loaded (new filter, retry). */
  const loadActivity = useCallback(async (actor: string | null, reset: boolean) => {
    activityRequest.current?.controller.abort();
    const controller = new AbortController();
    const generation = ++activityGeneration.current;
    activityRequest.current = { controller, generation };
    if (reset) setActivity((state) => ({ ...INITIAL_ACTIVITY, status: 'loading', actors: state.actors, actor }));
    else setActivity((state) => (state.status === 'idle' || state.status === 'error' ? { ...state, status: 'loading' } : state));
    try {
      const page = await getActivity(sessionId, { limit: ACTIVITY_PAGE, actor, signal: controller.signal });
      if (!mountedRef.current || activityGeneration.current !== generation) return;
      setActivity((state) => {
        const sameFilter = state.actor === actor && !reset;
        const entries = sameFilter ? mergeFirstPage(state.entries, page.entries, page.hasMore) : page.entries;
        // A refresh keeps the older pages: their continuation stays where it was.
        const keepsOlder = sameFilter && page.hasMore && entries.length > page.entries.length;
        return {
          ...state,
          status: 'ready',
          entries,
          hasMore: keepsOlder ? state.hasMore : page.hasMore,
          nextBefore: keepsOlder ? state.nextBefore : page.nextBefore,
          actors: page.actors ?? state.actors,
          since: page.since,
          actor,
          moreFailed: keepsOlder ? state.moreFailed : false,
        };
      });
    } catch (error) {
      if (isAbort(error) || !mountedRef.current || activityGeneration.current !== generation) return;
      const status = failStatus(error);
      // A failed refresh keeps what is shown; only a first load shows the error.
      setActivity((state) => (state.status === 'ready' && status !== 'forbidden' ? state : { ...state, status }));
    } finally {
      if (activityRequest.current?.generation === generation) activityRequest.current = null;
    }
  }, [sessionId, failStatus]);

  const loadMoreActivity = useCallback(async () => {
    const state = activityRef.current;
    if (state.status !== 'ready' || !state.hasMore || state.loadingMore || state.nextBefore === null) return;
    const generation = activityGeneration.current;
    setActivity((current) => ({ ...current, loadingMore: true, moreFailed: false }));
    try {
      const page = await getActivity(sessionId, { limit: ACTIVITY_PAGE, before: state.nextBefore, actor: state.actor });
      if (!mountedRef.current || activityGeneration.current !== generation) return;
      setActivity((current) => {
        const known = new Set(current.entries.map((entry) => entry.id));
        return {
          ...current,
          entries: [...current.entries, ...page.entries.filter((entry) => !known.has(entry.id))],
          hasMore: page.hasMore,
          nextBefore: page.nextBefore,
          loadingMore: false,
        };
      });
    } catch (error) {
      if (!mountedRef.current || activityGeneration.current !== generation) return;
      if (isApiError(error) && error.status === 403) onForbiddenRef.current?.();
      setActivity((current) => ({ ...current, loadingMore: false, moreFailed: true }));
    }
  }, [sessionId]);

  const loadVersions = useCallback(async (reset: boolean) => {
    versionsRequest.current?.controller.abort();
    const controller = new AbortController();
    const generation = ++versionsGeneration.current;
    versionsRequest.current = { controller, generation };
    if (reset) setVersions({ ...INITIAL_VERSIONS, status: 'loading' });
    else setVersions((state) => (state.status === 'idle' || state.status === 'error' ? { ...state, status: 'loading' } : state));
    try {
      const list = await listVersions(sessionId, { limit: VERSION_PAGE, signal: controller.signal });
      if (!mountedRef.current || versionsGeneration.current !== generation) return;
      setVersions((state) => {
        const merged = reset ? list.versions : mergeFirstPage(state.versions, list.versions, list.hasMore);
        const keepsOlder = !reset && list.hasMore && merged.length > list.versions.length;
        return {
          ...state,
          status: 'ready',
          versions: merged,
          hasMore: keepsOlder ? state.hasMore : list.hasMore,
          moreFailed: keepsOlder ? state.moreFailed : false,
        };
      });
    } catch (error) {
      if (isAbort(error) || !mountedRef.current || versionsGeneration.current !== generation) return;
      const status = failStatus(error);
      setVersions((state) => (state.status === 'ready' && status !== 'forbidden' ? state : { ...state, status }));
    } finally {
      if (versionsRequest.current?.generation === generation) versionsRequest.current = null;
    }
  }, [sessionId, failStatus]);

  const loadMoreVersions = useCallback(async () => {
    const state = versionsRef.current;
    const last = state.versions.at(-1);
    if (state.status !== 'ready' || !state.hasMore || state.loadingMore || !last) return;
    const generation = versionsGeneration.current;
    setVersions((current) => ({ ...current, loadingMore: true, moreFailed: false }));
    try {
      const list = await listVersions(sessionId, { limit: VERSION_PAGE, before: last.id });
      if (!mountedRef.current || versionsGeneration.current !== generation) return;
      setVersions((current) => ({
        ...current,
        versions: upsertVersions(current.versions, list.versions),
        hasMore: list.hasMore,
        loadingMore: false,
      }));
    } catch (error) {
      if (!mountedRef.current || versionsGeneration.current !== generation) return;
      if (isApiError(error) && error.status === 403) onForbiddenRef.current?.();
      setVersions((current) => ({ ...current, loadingMore: false, moreFailed: true }));
    }
  }, [sessionId]);

  const refreshActivity = useCallback(() => {
    void loadActivity(activityRef.current.actor, false);
  }, [loadActivity]);
  const refreshVersions = useCallback(() => {
    void loadVersions(false);
  }, [loadVersions]);
  const retryActivity = useCallback(() => {
    void loadActivity(activityRef.current.actor, true);
  }, [loadActivity]);
  const retryVersions = useCallback(() => {
    void loadVersions(true);
  }, [loadVersions]);
  const setActor = useCallback((actor: string | null) => {
    void loadActivity(actor, true);
  }, [loadActivity]);

  // Opening loads (or refreshes) both lists; closing aborts what is running.
  useEffect(() => {
    if (!open) {
      activityRequest.current?.controller.abort();
      versionsRequest.current?.controller.abort();
      setActivity((state) => (state.loadingMore ? { ...state, loadingMore: false } : state));
      return;
    }
    void loadActivity(activityRef.current.actor, false);
    void loadVersions(false);
  }, [open, loadActivity, loadVersions]);

  // Live refresh while open.
  const tabRef = useRef(tab);
  tabRef.current = tab;
  useEffect(() => {
    if (!open) return;
    let lastActivity = Date.now();
    let lastVersions = Date.now();
    let activityTimer: ReturnType<typeof setTimeout> | null = null;
    let versionsTimer: ReturnType<typeof setTimeout> | null = null;
    const throttled = (
      last: () => number,
      setLast: (at: number) => void,
      timer: () => ReturnType<typeof setTimeout> | null,
      setTimer: (value: ReturnType<typeof setTimeout> | null) => void,
      wait: number,
      run: () => void,
    ) => {
      if (timer()) return;
      const delay = Math.max(0, last() + wait - Date.now());
      setTimer(setTimeout(() => {
        setTimer(null);
        setLast(Date.now());
        run();
      }, delay));
    };
    const onVersion = () => {
      throttled(() => lastActivity, (at) => { lastActivity = at; }, () => activityTimer, (value) => { activityTimer = value; },
        ACTIVITY_REFRESH_THROTTLE_MS, () => void loadActivity(activityRef.current.actor, false));
      throttled(() => lastVersions, (at) => { lastVersions = at; }, () => versionsTimer, (value) => { versionsTimer = value; },
        VERSIONS_REFRESH_THROTTLE_MS, () => void loadVersions(false));
    };
    const unsubscribe = subscribeServerVersion(onVersion);
    const interval = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      lastActivity = Date.now();
      void loadActivity(activityRef.current.actor, false);
      if (tabRef.current === 'versions') {
        lastVersions = Date.now();
        void loadVersions(false);
      }
    }, HISTORY_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      lastActivity = Date.now();
      void loadActivity(activityRef.current.actor, false);
      void loadVersions(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubscribe();
      clearInterval(interval);
      if (activityTimer) clearTimeout(activityTimer);
      if (versionsTimer) clearTimeout(versionsTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [open, subscribeServerVersion, loadActivity, loadVersions]);

  // ── Version actions (they throw the ApiError for the caller to show) ──

  const createVersion = useCallback(async (name: string | null): Promise<SavedVersion> => {
    const version = await createVersionRequest(sessionId, name);
    if (mountedRef.current) {
      setVersions((state) => ({ ...state, status: state.status === 'idle' ? 'ready' : state.status, versions: upsertVersions(state.versions, [version]) }));
      refreshActivity();
    }
    return version;
  }, [sessionId, refreshActivity]);

  const renameVersion = useCallback(async (version: SavedVersion, name: string | null): Promise<SavedVersion> => {
    const updated = await updateVersion(sessionId, version.id, { name });
    if (mountedRef.current) {
      setVersions((state) => ({ ...state, versions: upsertVersions(state.versions, [updated]) }));
      refreshActivity();
    }
    return updated;
  }, [sessionId, refreshActivity]);

  const keepVersion = useCallback(async (version: SavedVersion, name: string | null): Promise<SavedVersion> => {
    const updated = await updateVersion(sessionId, version.id, name ? { keep: true, name } : { keep: true });
    if (mountedRef.current) {
      setVersions((state) => ({ ...state, versions: upsertVersions(state.versions, [updated]) }));
      refreshActivity();
    }
    return updated;
  }, [sessionId, refreshActivity]);

  const deleteVersion = useCallback(async (version: SavedVersion): Promise<void> => {
    await deleteVersionRequest(sessionId, version.id);
    if (mountedRef.current) {
      setVersions((state) => ({ ...state, versions: state.versions.filter((entry) => entry.id !== version.id) }));
      refreshActivity();
    }
  }, [sessionId, refreshActivity]);

  /** Forgets a version that the server no longer has (404). */
  const forgetVersion = useCallback((versionId: number) => {
    setVersions((state) => ({ ...state, versions: state.versions.filter((entry) => entry.id !== versionId) }));
  }, []);

  /** Takes versions the server returned elsewhere (a restore's before-restore version). */
  const addVersions = useCallback((list: SavedVersion[]) => {
    setVersions((state) => ({ ...state, versions: upsertVersions(state.versions, list) }));
  }, []);

  /** After a restore: both lists change. */
  const refreshAll = useCallback(() => {
    void loadActivity(activityRef.current.actor, false);
    void loadVersions(false);
  }, [loadActivity, loadVersions]);

  return {
    activity,
    versions,
    loadMoreActivity,
    refreshActivity,
    retryActivity,
    setActor,
    loadMoreVersions,
    refreshVersions,
    retryVersions,
    createVersion,
    renameVersion,
    keepVersion,
    deleteVersion,
    forgetVersion,
    addVersions,
    refreshAll,
  };
}

export type SessionHistory = ReturnType<typeof useSessionHistory>;
