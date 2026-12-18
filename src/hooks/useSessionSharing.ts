/**
 * useSessionSharing — Who can open a session, for the share dialog.
 *
 * For the owner it loads and changes the people the session is shared with,
 * the public read link (`/p/…`), the Ablauf-Link (`/a/…`, agenda only) and
 * the edit-by-link token (`/join/…`), and
 * transfers the ownership. For a person the session is shared with it offers
 * "remove from my list".
 *
 * Changes are optimistic: the result shows at once, the request runs, and a
 * failure undoes exactly that change (changes made meanwhile stay) and shows
 * a toast. Requests run one after another, so the server's answer to the last
 * one is the complete state and replaces the local one.
 *
 * Also exports {@link useUserSearch} (people search with debounce) and
 * {@link describeShareError}.
 * Used by: src/modules/planner/ShareDialog.tsx and src/components/share/*.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { toast } from 'sonner';
import { ApiError } from '@/lib/api/client';
import {
  getShares,
  leaveSession,
  removeShare as removeShareRequest,
  setAgendaLink,
  setEditLink,
  setPublicLink,
  setShare,
} from '@/lib/api/shares';
import { transferSession } from '@/lib/api/sessions';
import { searchUsers } from '@/lib/api/users';
import type {
  SessionDetail,
  ShareEntry,
  SharePermission,
  SharesState,
  UserRef,
  UserSearchResult,
} from '@/lib/api/types';
import { absoluteUrl, agendaSessionPath, joinPath, publicSessionPath } from '@/lib/routes';

/** What the planner header and the session list show about a session's sharing. */
export interface SharingSummary {
  isPublic: boolean;
  /** An Ablauf-Link is active. */
  hasAgendaLink: boolean;
  hasEditLink: boolean;
  shareCount: number;
}

export type SharingLinkKind = 'public' | 'agenda' | 'edit';
export type SharingLinkAction = 'enable' | 'disable' | 'regenerate';

export interface SharingLink {
  /** Position of the switch; already the target while a change runs. */
  enabled: boolean;
  /** Absolute URL to pass on; null while off or while a new link is being made. */
  url: string | null;
  /** The change in progress, if any. */
  pending: SharingLinkAction | null;
}

export type SharingStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface UseSessionSharingOptions {
  /**
   * Load the sharing settings (owner only), e.g. while the dialog is open.
   * They are loaded again each time this turns true.
   */
  enabled: boolean;
  /** Called whenever the shown sharing state changes (also after the first load). */
  onSharingChanged?(summary: SharingSummary): void;
  /**
   * The server may have changed the plan's persons (wave 6): after a new
   * share was confirmed (the account is added), a share was removed (an
   * unassigned person goes) and a transfer. E.g. the planner polls at once.
   */
  onSessionDataChanged?(): void;
}

export interface SessionSharing {
  status: SharingStatus;
  /** Why the last load failed (status `error`). */
  loadError: unknown;
  reload(): void;
  /** People the session is shared with, sorted by name. */
  shares: readonly ShareEntry[];
  /** A change of this person's access is not confirmed yet. */
  isPending(userId: number): boolean;
  publicLink: SharingLink;
  /** The Ablauf-Link: only blocks, times, duration and category. */
  agendaLink: SharingLink;
  editLink: SharingLink;
  /** All resolve to false (or null) on failure; the toast is already shown. */
  addShare(user: UserSearchResult, permission: SharePermission): Promise<boolean>;
  changePermission(userId: number, permission: SharePermission): Promise<boolean>;
  removeShare(userId: number): Promise<boolean>;
  changeLink(kind: SharingLinkKind, action: SharingLinkAction): Promise<boolean>;
  /** Makes `to` the owner; resolves to the session as the caller now sees it (`edit`). */
  transfer(to: UserRef): Promise<SessionDetail | null>;
  /** "Remove from my list" for a person the session is shared with. */
  leave(): Promise<boolean>;
}

/**
 * One sentence for a failed sharing request, in the UI language; null for a
 * lost login (the app sends the person to the login page instead).
 */
export const describeShareError = (error: unknown, t: TFunction<'share'>): string | null => {
  if (!(error instanceof ApiError)) return t('errors.unknown');
  switch (error.code) {
    case 'unauthenticated':
      return null;
    case 'offline':
      return t('errors.offline');
    case 'network':
    case 'timeout':
      return t('errors.network');
    case 'not_found':
      return t('errors.notFound');
    case 'forbidden':
      return t('errors.forbidden');
    case 'rate_limited':
      return t('errors.rateLimited');
    case 'server_error':
    case 'invalid_response':
      return t('errors.server');
    case 'validation':
      if (error.fields?.userId) return t('errors.personUnavailable');
      return Object.values(error.fields ?? {})[0] ?? (error.message || t('errors.unknown'));
    default:
      return error.message || t('errors.unknown');
  }
};

// ── People search ────────────────────────────────────────────────────────────

/** Wait after the last keystroke before searching. */
export const USER_SEARCH_DEBOUNCE_MS = 250;

export interface UserSearch {
  /** Results for the current query (kept while the next search runs). */
  users: readonly UserSearchResult[];
  isSearching: boolean;
  failed: boolean;
}

const NO_SEARCH: UserSearch = { users: [], isSearching: false, failed: false };

/**
 * Active people whose name or e-mail contains `query` (`GET /api/users?q=`,
 * never the caller). Searches {@link USER_SEARCH_DEBOUNCE_MS} after the last
 * change and cancels superseded requests; an empty query searches nothing.
 */
export function useUserSearch(query: string): UserSearch {
  const trimmed = query.trim();
  const [search, setSearch] = useState<UserSearch>(NO_SEARCH);

  useEffect(() => {
    if (!trimmed) {
      setSearch(NO_SEARCH);
      return;
    }
    setSearch((current) => ({ ...current, isSearching: true, failed: false }));
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchUsers(trimmed, { signal: controller.signal }).then(
        (users) => setSearch({ users, isSearching: false, failed: false }),
        () => {
          if (!controller.signal.aborted) setSearch({ users: [], isSearching: false, failed: true });
        },
      );
    }, USER_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed]);

  return trimmed ? search : NO_SEARCH;
}

// ── Sharing state ────────────────────────────────────────────────────────────

interface SharingData {
  shares: ShareEntry[];
  tokens: Record<SharingLinkKind, string | null>;
}

interface SharingStore {
  sessionId: string;
  status: SharingStatus;
  loadError: unknown;
  data: SharingData;
  /** Unconfirmed changes per person (count). */
  pendingUsers: ReadonlyMap<number, number>;
  linkPending: Record<SharingLinkKind, SharingLinkAction | null>;
}

const emptyStore = (sessionId: string): SharingStore => ({
  sessionId,
  status: 'idle',
  loadError: null,
  data: { shares: [], tokens: { public: null, agenda: null, edit: null } },
  pendingUsers: new Map(),
  linkPending: { public: null, agenda: null, edit: null },
});

const byName = (a: ShareEntry, b: ShareEntry) => a.user.name.localeCompare(b.user.name);

const fromServer = (state: SharesState): SharingData => ({
  shares: [...state.shares].sort(byName),
  tokens: { public: state.publicToken, agenda: state.agendaToken ?? null, edit: state.editToken },
});

const withPending = (pending: ReadonlyMap<number, number>, userId: number, delta: 1 | -1) => {
  const next = new Map(pending);
  const count = (next.get(userId) ?? 0) + delta;
  if (count > 0) next.set(userId, count);
  else next.delete(userId);
  return next;
};

const LINK_PATHS: Record<SharingLinkKind, (token: string) => string> = {
  public: publicSessionPath,
  agenda: agendaSessionPath,
  edit: joinPath,
};

const linkUrl = (kind: SharingLinkKind, token: string) => absoluteUrl(LINK_PATHS[kind](token));

const LINK_REQUESTS: Record<SharingLinkKind, (sessionId: string, enabled: boolean) => Promise<string | null>> = {
  public: setPublicLink,
  agenda: setAgendaLink,
  edit: setEditLink,
};

interface ShareChange {
  userId: number;
  apply(shares: ShareEntry[]): ShareEntry[];
  /** Undoes only this change on whatever the list looks like when the request fails. */
  undo(shares: ShareEntry[]): ShareEntry[];
  request(sessionId: string): Promise<SharesState>;
  /** Toast after the server confirmed the change; none when the list says it all. */
  success?: string;
  failure: string;
  /** The change can change the plan's persons (see onSessionDataChanged). */
  changesPersons?: boolean;
}

export function useSessionSharing(
  sessionId: string,
  { enabled, onSharingChanged, onSessionDataChanged }: UseSessionSharingOptions,
): SessionSharing {
  const { t } = useTranslation('share');
  const [store, setStore] = useState<SharingStore>(() => emptyStore(sessionId));
  const [attempt, setAttempt] = useState(0);
  const lastReportedRef = useRef<string | null>(null);
  // Another session (the dialog was reused): start over.
  const current = store.sessionId === sessionId ? store : emptyStore(sessionId);
  if (store.sessionId !== sessionId) {
    lastReportedRef.current = null;
    setStore(current);
  }

  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const onSharingChangedRef = useRef(onSharingChanged);
  onSharingChangedRef.current = onSharingChanged;
  const onSessionDataChangedRef = useRef(onSessionDataChanged);
  onSessionDataChangedRef.current = onSessionDataChanged;

  // Requests run one after another; `queued` counts those not finished yet.
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const queuedRef = useRef(0);
  const enqueue = useCallback(<T,>(request: () => Promise<T>): Promise<T> => {
    queuedRef.current += 1;
    const run = queueRef.current.then(() => request());
    queueRef.current = run.catch(() => undefined);
    return run.finally(() => {
      queuedRef.current -= 1;
    });
  }, []);

  /** Updates the store only while it still belongs to `id`. */
  const update = useCallback((id: string, change: (store: SharingStore) => SharingStore) => {
    setStore((previous) => (previous.sessionId === id ? change(previous) : previous));
  }, []);

  const reportFailure = useCallback((title: string, error: unknown) => {
    const reason = describeShareError(error, t);
    if (reason !== null) toast.error(title, { description: reason });
  }, [t]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    update(sessionId, (s) => (s.status === 'ready' ? s : { ...s, status: 'loading', loadError: null }));
    getShares(sessionId, { signal: controller.signal }).then(
      (state) => {
        // A change on its way would be overwritten by the older state.
        if (queuedRef.current > 0) return;
        update(sessionId, (s) => ({ ...s, status: 'ready', loadError: null, data: fromServer(state) }));
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // A failed refresh keeps showing what was loaded before.
        update(sessionId, (s) => (s.status === 'ready' ? s : { ...s, status: 'error', loadError: error }));
      },
    );
    return () => controller.abort();
  }, [enabled, sessionId, attempt, update]);

  const runShareChange = useCallback(async (change: ShareChange): Promise<boolean> => {
    const id = sessionIdRef.current;
    update(id, (s) => ({
      ...s,
      data: { ...s.data, shares: [...change.apply(s.data.shares)].sort(byName) },
      pendingUsers: withPending(s.pendingUsers, change.userId, 1),
    }));
    try {
      const state = await enqueue(() => change.request(id));
      const isLast = queuedRef.current === 0;
      update(id, (s) => ({
        ...s,
        data: isLast ? fromServer(state) : s.data,
        pendingUsers: withPending(s.pendingUsers, change.userId, -1),
      }));
      if (change.success) toast.success(change.success);
      if (change.changesPersons) onSessionDataChangedRef.current?.();
      return true;
    } catch (error) {
      update(id, (s) => ({
        ...s,
        data: { ...s.data, shares: [...change.undo(s.data.shares)].sort(byName) },
        pendingUsers: withPending(s.pendingUsers, change.userId, -1),
      }));
      reportFailure(change.failure, error);
      return false;
    }
  }, [enqueue, reportFailure, update]);

  const addShare = useCallback((user: UserSearchResult, permission: SharePermission) => {
    const entry: ShareEntry = { user, permission, createdAt: new Date().toISOString() };
    return runShareChange({
      userId: user.id,
      apply: (shares) => [...shares.filter((share) => share.user.id !== user.id), entry],
      undo: (shares) => shares.filter((share) => share !== entry),
      request: (id) => setShare(id, user.id, permission),
      success: t('people.added', { name: user.name }),
      failure: t('people.addFailed', { name: user.name }),
      // A new share adds the account to the persons (server, member_persons.php).
      changesPersons: true,
    });
  }, [runShareChange, t]);

  const changePermission = useCallback((userId: number, permission: SharePermission) => {
    const previous = current.data.shares.find((share) => share.user.id === userId);
    if (!previous || previous.permission === permission) return Promise.resolve(true);
    const name = previous.user.name;
    const setTo = (shares: ShareEntry[], value: SharePermission) =>
      shares.map((share) => (share.user.id === userId ? { ...share, permission: value } : share));
    return runShareChange({
      userId,
      apply: (shares) => setTo(shares, permission),
      undo: (shares) => setTo(shares, previous.permission),
      request: (id) => setShare(id, userId, permission),
      failure: t('people.changeFailed', { name }),
    });
  }, [current.data.shares, runShareChange, t]);

  const removeShare = useCallback((userId: number) => {
    const removed = current.data.shares.find((share) => share.user.id === userId);
    if (!removed) return Promise.resolve(true);
    const name = removed.user.name;
    const editLinkActive = current.data.tokens.edit !== null || current.linkPending.edit === 'enable';
    return runShareChange({
      userId,
      apply: (shares) => shares.filter((share) => share.user.id !== userId),
      undo: (shares) => (shares.some((share) => share.user.id === userId) ? shares : [...shares, removed]),
      request: (id) => removeShareRequest(id, userId),
      success: editLinkActive ? t('people.removedRejoinHint', { name }) : t('people.removed', { name }),
      failure: t('people.removeFailed', { name }),
      // Its person goes when nothing refers to it (server, member_persons.php).
      changesPersons: true,
    });
  }, [current.data.shares, current.data.tokens.edit, current.linkPending.edit, runShareChange, t]);

  const changeLink = useCallback(async (kind: SharingLinkKind, action: SharingLinkAction): Promise<boolean> => {
    if (current.linkPending[kind]) return false;
    const id = sessionIdRef.current;
    const previous = current.data.tokens[kind];
    const setToken = (s: SharingStore, token: string | null, pending: SharingLinkAction | null): SharingStore => ({
      ...s,
      data: { ...s.data, tokens: { ...s.data.tokens, [kind]: token } },
      linkPending: { ...s.linkPending, [kind]: pending },
    });
    // Switching off hides the link at once; a new link only exists once the server made it.
    update(id, (s) => setToken(s, action === 'disable' ? null : s.data.tokens[kind], action));
    try {
      const token = await enqueue(() => LINK_REQUESTS[kind](id, action !== 'disable'));
      update(id, (s) => setToken(s, token, null));
      // A new link shows up in the dialog; the other outcomes deserve a word.
      if (action !== 'enable') toast.success(t(`links.${kind}.${action}Done`));
      return true;
    } catch (error) {
      update(id, (s) => setToken(s, previous, null));
      reportFailure(t(`links.${kind}.${action}Failed`), error);
      return false;
    }
  }, [current.data.tokens, current.linkPending, enqueue, reportFailure, t, update]);

  const report = useCallback((summary: SharingSummary) => {
    const key = `${summary.isPublic}|${summary.hasAgendaLink}|${summary.hasEditLink}|${summary.shareCount}`;
    if (key === lastReportedRef.current) return;
    lastReportedRef.current = key;
    onSharingChangedRef.current?.(summary);
  }, []);

  const transfer = useCallback(async (to: UserRef): Promise<SessionDetail | null> => {
    const id = sessionIdRef.current;
    try {
      const session = await enqueue(() => transferSession(id, to.id));
      // The owner's view of the sharing settings is no longer ours.
      update(id, () => emptyStore(id));
      report({
        isPublic: session.isPublic,
        hasAgendaLink: session.hasAgendaLink ?? false,
        hasEditLink: session.hasEditLink,
        shareCount: session.shareCount,
      });
      toast.success(t('transfer.done', { name: to.name }));
      onSessionDataChangedRef.current?.();
      return session;
    } catch (error) {
      reportFailure(t('transfer.failed', { name: to.name }), error);
      return null;
    }
  }, [enqueue, report, reportFailure, t, update]);

  const leave = useCallback(async (): Promise<boolean> => {
    try {
      await enqueue(() => leaveSession(sessionIdRef.current));
      toast.success(t('shared.left'));
      return true;
    } catch (error) {
      reportFailure(t('shared.leaveFailed'), error);
      return false;
    }
  }, [enqueue, reportFailure, t]);

  const linkOf = (kind: SharingLinkKind): SharingLink => {
    const token = current.data.tokens[kind];
    const pending = current.linkPending[kind];
    return {
      enabled: pending === 'enable' || (pending !== 'disable' && token !== null),
      url: token ? linkUrl(kind, token) : null,
      pending,
    };
  };
  const publicLink = linkOf('public');
  const agendaLink = linkOf('agenda');
  const editLink = linkOf('edit');
  const shareCount = current.data.shares.length;

  useEffect(() => {
    if (current.status !== 'ready') return;
    report({ isPublic: publicLink.enabled, hasAgendaLink: agendaLink.enabled, hasEditLink: editLink.enabled, shareCount });
  }, [current.status, publicLink.enabled, agendaLink.enabled, editLink.enabled, shareCount, report]);

  const pendingUsers = current.pendingUsers;
  const isPending = useCallback((userId: number) => pendingUsers.has(userId), [pendingUsers]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);

  return {
    status: current.status,
    loadError: current.loadError,
    reload,
    shares: current.data.shares,
    isPending,
    publicLink,
    agendaLink,
    editLink,
    addShare,
    changePermission,
    removeShare,
    changeLink,
    transfer,
    leave,
  };
}
