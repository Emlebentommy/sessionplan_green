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
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { isApiError } from '@/lib/api/client';
import { deleteSession, duplicateSession, listSessions, renameSession } from '@/lib/api/sessions';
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

export function useDashboardSessions({ displayTitle = identity }: DashboardSessionsOptions = {}): DashboardSessions {
  const { t } = useTranslation('dashboard');
  const navigate = useNavigate();
  const [status, setStatus] = useState<DashboardStatus>('loading');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loaded, setLoaded] = useState<SessionSummary[]>([]);
  // Overlay of optimistic changes (see the module comment).
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(() => new Map());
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
          return title === undefined ? session : { ...session, title };
        }),
    [loaded, hidden, titles],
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

  return { status, sessions, loadError, busyIds, reload, rename, duplicate, remove, leave, updateSharing, forget, replace };
}
