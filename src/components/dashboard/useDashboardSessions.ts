/**
 * useDashboardSessions — the session list of the overview and its actions.
 *
 * - Loads `GET /api/sessions` on mount and again (quietly) when the tab
 *   becomes visible after a while, so changes by others show up.
 * - Rename, delete and "remove from my list" are optimistic: the list changes
 *   at once and is rolled back with an error toast if the request fails.
 *   Pending changes are kept as an overlay on top of the loaded list, so a
 *   reload that finishes in between cannot bring a removed entry back.
 * - Duplicating adds the copy at the top once the server made it.
 * - Favourite and archive marks (per person, `PATCH …/prefs`) are optimistic
 *   too. They do not change the session's version, so a list load that was
 *   already running when a mark changed is ignored (it could bring back the
 *   old mark). Requests for one session run one after another, so quick
 *   clicks end in the state of the last click.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { isApiError } from '@/lib/api/client';
import { deleteSession, duplicateSession, listSessions, renameSession, setSessionPrefs } from '@/lib/api/sessions';
import { leaveSession } from '@/lib/api/shares';
import type { SessionSummary } from '@/lib/api/types';
import { sessionPath } from '@/lib/routes';
import { toastSessionError } from './dashboardErrors';
import { clipTitle, toSummary } from './sessionListModel';

/** A visible tab reloads the list when the last load is older than this. */
export const DASHBOARD_REFRESH_AFTER_MS = 30_000;

export type DashboardStatus = 'loading' | 'ready' | 'error';

/** Sharing indicators of a list entry, as the share dialog reports them. */
export interface SharingState {
  isPublic: boolean;
  /** An Ablauf-Link is active. */
  hasAgendaLink?: boolean;
  hasEditLink: boolean;
  shareCount: number;
}

export interface DashboardSessionsOptions {
  /** Title as shown to the person (e.g. the translated default title); used in toasts and copy titles. */
  displayTitle?: (title: string) => string;
}

export interface DashboardSessions {
  /** `loading` until the first answer (and while retrying after an error); later reloads keep the list. */
  status: DashboardStatus;
  /** Own and shared sessions with pending changes applied, in server order. */
  sessions: SessionSummary[];
  /** The error of the failed load (`status === 'error'`). */
  loadError: unknown;
  /** Ids of entries with a request in flight (being duplicated). */
  busyIds: ReadonlySet<string>;
  /** Loads the list again; `quiet` keeps failures out of sight (the shown list stays). */
  reload(options?: { quiet?: boolean }): Promise<void>;
  /** Renames optimistically; resolves false (after an error toast) when it failed. */
  rename(id: string, title: string): Promise<boolean>;
  /** Copies the session (allowed with every permission); resolves with the copy, or null after an error toast. */
  duplicate(id: string): Promise<SessionSummary | null>;
  /** Deletes an own session for everybody; optimistic. */
  remove(id: string): Promise<boolean>;
  /** Removes a session shared with me from my list; optimistic. */
  leave(id: string): Promise<boolean>;
  /** Marks or unmarks a favourite (only for me); optimistic, resolves false after an error toast. */
  setFavorite(id: string, favorite: boolean): Promise<boolean>;
  /** Archives (hides from my overview) or restores; optimistic, with a toast that can undo or open it. */
  setArchived(id: string, archived: boolean): Promise<boolean>;
  /** Updates the sharing indicators of an entry. */
  updateSharing(id: string, sharing: SharingState): void;
  /** Drops an entry that is already gone for the person (e.g. left in the share dialog), without a request. */
  forget(id: string): void;
  /** Replaces an entry with a newer state from the server (e.g. after handing it over). */
  replace(entry: SessionSummary): void;
}

const withEntry = (list: SessionSummary[], entry: SessionSummary): SessionSummary[] =>
  list.map((session) => (session.id === entry.id ? entry : session));

/** A loaded list replaces the old one, except entries already known in a newer version. */
const mergeLoaded = (current: SessionSummary[], loaded: SessionSummary[]): SessionSummary[] => {
  const known = new Map(current.map((session) => [session.id, session]));
  return loaded.map((session) => {
    const mine = known.get(session.id);
    return mine && mine.version > session.version ? mine : session;
  });
};

const toggleIn = <T,>(setter: Dispatch<SetStateAction<ReadonlySet<T>>>, value: T, on: boolean) =>
  setter((current) => {
    const next = new Set(current);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  });

const identity = (title: string) => title;

/** Optimistic favourite/archive marks of an entry until the server confirms them. */
type Marks = Partial<Pick<SessionSummary, 'favorite' | 'archivedAt'>>;

export function useDashboardSessions({ displayTitle = identity }: DashboardSessionsOptions = {}): DashboardSessions {
  const { t } = useTranslation('dashboard');
  const navigate = useNavigate();
  const [status, setStatus] = useState<DashboardStatus>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loaded, setLoaded] = useState<SessionSummary[]>([]);
  // Overlay of optimistic changes (see the module comment).
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [marks, setMarks] = useState<ReadonlyMap<string, Marks>>(() => new Map());
  // Per session: number of the latest mark change, and the queue of its requests.
  const markSeqRef = useRef(new Map<string, number>());
  const markQueueRef = useRef(new Map<string, Promise<unknown>>());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const requestRef = useRef(0);
  const loadedAtRef = useRef(0);
  const mountedRef = useRef(true);
  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reload = useCallback(async ({ quiet = false }: { quiet?: boolean } = {}) => {
    const request = ++requestRef.current;
    if (!quiet && statusRef.current === 'error') setStatus('loading');
    try {
      const list = await listSessions({ retries: 1 });
      if (!mountedRef.current || request !== requestRef.current) return;
      loadedAtRef.current = Date.now();
      setLoaded((current) => mergeLoaded(current, list));
      setLoadError(null);
      setStatus('ready');
    } catch (error) {
      if (!mountedRef.current || request !== requestRef.current || quiet) return;
      if (statusRef.current === 'ready') {
        // Keep the list that is shown.
        toastSessionError(error, 'load', t);
        return;
      }
      setLoadError(error);
      setStatus('error');
    }
  }, [t]);

  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useEffect(() => {
    void reloadRef.current();
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible' || statusRef.current !== 'ready') return;
      if (Date.now() - loadedAtRef.current < DASHBOARD_REFRESH_AFTER_MS) return;
      void reloadRef.current({ quiet: true });
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  const sessions = useMemo(
    () =>
      loaded
        .filter((session) => !hidden.has(session.id))
        .map((session) => {
          const title = titles.get(session.id);
          const mark = marks.get(session.id);
          if (title === undefined && mark === undefined) return session;
          return { ...session, ...(title === undefined ? {} : { title }), ...mark };
        }),
    [loaded, hidden, titles, marks],
  );

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const shownTitle = useCallback(
    (id: string) => displayTitle(sessionsRef.current.find((session) => session.id === id)?.title ?? ''),
    [displayTitle],
  );

  const rename = useCallback(async (id: string, title: string) => {
    setTitles((current) => new Map(current).set(id, title));
    const dropTitle = () =>
      setTitles((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
    try {
      const updated = toSummary(await renameSession(id, title));
      if (mountedRef.current) {
        setLoaded((current) => withEntry(current, updated));
        dropTitle();
      }
      return true;
    } catch (error) {
      if (mountedRef.current) {
        dropTitle();
        toastSessionError(error, 'rename', t);
      }
      return false;
    }
  }, [t]);

  const duplicate = useCallback(async (id: string) => {
    toggleIn(setBusyIds, id, true);
    try {
      const copy = toSummary(await duplicateSession(id, clipTitle(t('actions.copyTitle', { title: shownTitle(id) }))));
      if (mountedRef.current) {
        setLoaded((current) => [copy, ...current.filter((session) => session.id !== copy.id)]);
        toast.success(t('actions.duplicated', { title: copy.title }), {
          action: { label: t('actions.open'), onClick: () => navigate(sessionPath(copy.id)) },
        });
      }
      return copy;
    } catch (error) {
      if (mountedRef.current) toastSessionError(error, 'duplicate', t);
      return null;
    } finally {
      if (mountedRef.current) toggleIn(setBusyIds, id, false);
    }
  }, [navigate, shownTitle, t]);

  /** Hides the entry at once; keeps it hidden on success, shows it again on failure. */
  const removeOptimistically = useCallback(
    async (id: string, request: () => Promise<void>, action: 'delete' | 'leave') => {
      const title = shownTitle(id);
      toggleIn(setHidden, id, true);
      try {
        await request();
      } catch (error) {
        // Already gone on the server: that is what the person wanted.
        if (!(isApiError(error) && error.status === 404)) {
          if (mountedRef.current) {
            toggleIn(setHidden, id, false);
            toastSessionError(error, action, t);
          }
          return false;
        }
      }
      if (mountedRef.current) {
        // The id stays in `hidden`, so a list loaded before the removal cannot show it again.
        setLoaded((current) => current.filter((session) => session.id !== id));
        toast.success(t(action === 'delete' ? 'actions.deleted' : 'actions.left', { title }));
      }
      return true;
    },
    [shownTitle, t],
  );

  const remove = useCallback((id: string) => removeOptimistically(id, () => deleteSession(id), 'delete'), [removeOptimistically]);
  const leave = useCallback((id: string) => removeOptimistically(id, () => leaveSession(id), 'leave'), [removeOptimistically]);

  const setArchivedRef = useRef<(id: string, archived: boolean) => Promise<boolean>>(async () => false);

  /** Applies the marks at once, then asks the server (after earlier requests for the same session). */
  const changeMarks = useCallback(
    async (id: string, change: { favorite?: boolean; archived?: boolean }, action: 'favorite' | 'archive' | 'unarchive') => {
      const seq = (markSeqRef.current.get(id) ?? 0) + 1;
      markSeqRef.current.set(id, seq);
      const isLatest = () => markSeqRef.current.get(id) === seq;
      const entry = sessionsRef.current.find((session) => session.id === id);
      const title = displayTitle(entry?.title ?? '');
      const optimistic: Marks = {};
      if (change.favorite !== undefined) optimistic.favorite = change.favorite;
      if (change.archived !== undefined) {
        optimistic.archivedAt = change.archived ? entry?.archivedAt ?? new Date().toISOString() : null;
      }
      setMarks((current) => new Map(current).set(id, { ...current.get(id), ...optimistic }));
      // A list load already running answers with the old marks: ignore it.
      requestRef.current += 1;
      const dropMarks = () => {
        if (!isLatest()) return;
        setMarks((current) => {
          const next = new Map(current);
          next.delete(id);
          return next;
        });
      };

      const before = markQueueRef.current.get(id) ?? Promise.resolve();
      const request = before.catch(() => undefined).then(() => setSessionPrefs(id, change));
      markQueueRef.current.set(id, request);
      try {
        const prefs = await request;
        requestRef.current += 1;
        if (!mountedRef.current) return true;
        setLoaded((current) =>
          current.map((session) => (session.id === id ? { ...session, favorite: prefs.favorite, archivedAt: prefs.archivedAt } : session)),
        );
        dropMarks();
        if (!isLatest()) return true;
        if (action === 'archive') {
          toast.success(t('actions.archived', { title }), {
            action: { label: t('actions.undo'), onClick: () => void setArchivedRef.current(id, false) },
          });
        } else if (action === 'unarchive') {
          toast.success(t('actions.unarchived', { title }), {
            action: { label: t('actions.open'), onClick: () => navigate(sessionPath(id)) },
          });
        }
        return true;
      } catch (error) {
        requestRef.current += 1;
        if (!mountedRef.current) return false;
        dropMarks();
        if (isApiError(error) && error.status === 404) {
          // Gone (deleted, or my access ended): drop it from the list.
          toggleIn(setHidden, id, true);
          setLoaded((current) => current.filter((session) => session.id !== id));
        }
        if (isLatest()) toastSessionError(error, action, t);
        return false;
      } finally {
        if (markQueueRef.current.get(id) === request) markQueueRef.current.delete(id);
      }
    },
    [displayTitle, navigate, t],
  );

  const setFavorite = useCallback(
    (id: string, favorite: boolean) => changeMarks(id, { favorite }, 'favorite'),
    [changeMarks],
  );
  const setArchived = useCallback(
    (id: string, archived: boolean) => changeMarks(id, { archived }, archived ? 'archive' : 'unarchive'),
    [changeMarks],
  );
  setArchivedRef.current = setArchived;

  const updateSharing = useCallback((id: string, sharing: SharingState) => {
    setLoaded((current) => current.map((session) => (session.id === id ? { ...session, ...sharing } : session)));
  }, []);

  const forget = useCallback((id: string) => {
    // Hidden as well, so a list loaded before the change cannot show it again.
    toggleIn(setHidden, id, true);
    setLoaded((current) => current.filter((session) => session.id !== id));
  }, []);

  const replace = useCallback((entry: SessionSummary) => {
    setLoaded((current) => withEntry(current, entry));
  }, []);

  return {
    status,
    sessions,
    loadError,
    busyIds,
    reload,
    rename,
    duplicate,
    remove,
    leave,
    setFavorite,
    setArchived,
    updateSharing,
    forget,
    replace,
  };
}
