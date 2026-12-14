/**
 * @file workshopServer — Transport of the planner's server sync.
 *
 * Loads a plan by its source (a session by id, or the public read link),
 * polls its version cheaply and saves it with optimistic versioning. A thin
 * layer over `src/lib/api` that turns ApiErrors into the planner's vocabulary
 * (load errors and sync failure reasons) and repairs negative durations on
 * every load.
 */
import { isApiError } from '@/lib/api/client';
import { getSession, getSessionVersion, saveSession } from '@/lib/api/sessions';
import { getPublicSession, getPublicSessionVersion } from '@/lib/api/publicLinks';
import type { SessionDetail, SessionPermission, SessionStats, UserRef } from '@/lib/api/types';
import { getPlanStats } from '@/lib/workshop-days';
import { withoutNegativeDurations } from '@/lib/workshopUtils';
import type { WorkshopData } from '@/types/workshop';

/**
 * What the planner shows:
 * - `session`: a stored session (`/s/:id`), editable with `owner`/`edit` permission
 * - `public`: the public read link (`/p/:token`), read-only, follows changes
 * - `snapshot`: a plan carried in a snapshot link (`/snapshot#data=…`), read-only, no server
 */
export type WorkshopSource =
  | { kind: 'session'; id: string }
  | { kind: 'public'; token: string }
  | { kind: 'snapshot'; data: WorkshopData };

/** The sources that live on the server. */
export type ServerSource = Exclude<WorkshopSource, { kind: 'snapshot' }>;

/**
 * Why a plan could not be opened at all:
 * - `notFound`: no session with this id, or it is not shared with this person
 * - `linkNotFound`: the public link is invalid, disabled or was renewed
 * - `unauthenticated`: the login ended (the app redirects to the login page)
 * - `offline` / `network` / `timeout` / `server`: transient, worth retrying
 */
export type LoadErrorKind = 'notFound' | 'linkNotFound' | 'unauthenticated' | 'offline' | 'network' | 'server' | 'timeout';

/** Kinds of the full-page error a planner page shows; `unreadable` is a broken snapshot link. */
export type LinkErrorKind = LoadErrorKind | 'unreadable';

/** Load errors that may go away on their own: the error page offers a retry. */
export const isRetryableLoadError = (kind: LinkErrorKind): boolean =>
  kind === 'offline' || kind === 'network' || kind === 'server' || kind === 'timeout';

/**
 * Why saving failed:
 * - `forbidden`: the write permission was withdrawn (403), the planner turns read-only
 * - `deleted`: the session no longer exists (404)
 * - `rejected`: the server refuses this plan (400/413/422), retrying the same state cannot help
 * - `server`: transient (network, timeout, 429, 5xx, a CSRF token being renewed), retried
 * - `unauthenticated`: the login ended (401); the app redirects to the login page
 */
export type SyncFailureReason = 'forbidden' | 'deleted' | 'rejected' | 'server' | 'unauthenticated';

/** What the planner knows about a loaded plan besides its content. */
export interface SessionInfo {
  /** `view` for the public link. */
  permission: SessionPermission;
  title: string;
  updatedAt: string;
  /** Owner and last editor; null for the public link, which does not name people. */
  owner: UserRef | null;
  updatedBy: UserRef | null;
  isPublic: boolean;
  hasEditLink: boolean;
  shareCount: number;
}

export interface LoadedPlan {
  data: WorkshopData;
  version: number;
  /** `commitId` of the write that produced this version (null if unknown). */
  commitId: string | null;
  info: SessionInfo;
}

export type LoadPlanResult = { status: 'ok'; plan: LoadedPlan } | { status: 'error'; kind: LoadErrorKind };

export type PlanVersionResult =
  | { status: 'ok'; version: number; commitId: string | null }
  /** The session or link is gone (404). */
  | { status: 'gone' }
  | { status: 'unauthenticated' }
  /** Transient: try again with the next poll. */
  | { status: 'unavailable' };

export type SavePlanResult =
  | { status: 'saved'; version: number }
  | { status: 'conflict'; plan: LoadedPlan }
  | { status: 'failed'; reason: SyncFailureReason };

/** Maximum of every stats field the server accepts. */
const STATS_MAX = 1_000_000;

/** Plan statistics sent along with a save, in the shape and range the server accepts. */
export const planStats = (data: WorkshopData): SessionStats => {
  const { itemCount, totalDuration, dayCount } = getPlanStats(data);
  const clamp = (value: number) => Math.max(0, Math.min(STATS_MAX, Math.round(value)));
  return { itemCount: clamp(itemCount), totalDuration: clamp(totalDuration), dayCount: dayCount ?? null };
};

const infoOfSession = (session: SessionDetail): SessionInfo => ({
  permission: session.permission,
  title: session.title,
  updatedAt: session.updatedAt,
  owner: session.owner,
  updatedBy: session.updatedBy,
  isPublic: session.isPublic,
  hasEditLink: session.hasEditLink,
  shareCount: session.shareCount,
});

const planOfSession = (session: SessionDetail): LoadedPlan => ({
  data: withoutNegativeDurations(session.data),
  version: session.version,
  commitId: session.commitId,
  info: infoOfSession(session),
});

const loadErrorKind = (error: unknown, source: ServerSource): LoadErrorKind => {
  if (!isApiError(error)) return 'network';
  if (error.status === 404) return source.kind === 'public' ? 'linkNotFound' : 'notFound';
  if (error.status === 401) return 'unauthenticated';
  if (error.code === 'offline' || error.code === 'timeout' || error.code === 'network') return error.code;
  return 'server';
};

/** Loads the current state of a server source. */
export const loadPlan = async (source: ServerSource): Promise<LoadPlanResult> => {
  try {
    if (source.kind === 'session') {
      return { status: 'ok', plan: planOfSession(await getSession(source.id, { retries: 1 })) };
    }
    const session = await getPublicSession(source.token, { retries: 1 });
    return {
      status: 'ok',
      plan: {
        data: withoutNegativeDurations(session.data),
        version: session.version,
        commitId: null,
        info: {
          permission: 'view',
          title: session.title,
          updatedAt: session.updatedAt,
          owner: null,
          updatedBy: null,
          isPublic: true,
          hasEditLink: false,
          shareCount: 0,
        },
      },
    };
  } catch (error) {
    return { status: 'error', kind: loadErrorKind(error, source) };
  }
};

/** The current version of a server source, without its content (cheap polling). */
export const fetchPlanVersion = async (source: ServerSource): Promise<PlanVersionResult> => {
  try {
    if (source.kind === 'session') {
      const { version, commitId } = await getSessionVersion(source.id);
      return { status: 'ok', version, commitId };
    }
    const { version } = await getPublicSessionVersion(source.token);
    return { status: 'ok', version, commitId: null };
  } catch (error) {
    if (isApiError(error) && error.status === 404) return { status: 'gone' };
    if (isApiError(error) && error.status === 401) return { status: 'unauthenticated' };
    return { status: 'unavailable' };
  }
};

/** Maps a failed save to the reason the sync acts on. */
export const failureReasonForError = (error: unknown): SyncFailureReason => {
  if (!isApiError(error)) return 'server';
  if (error.status === 401) return 'unauthenticated';
  // A rejected CSRF token is renewed by the AuthProvider: the retry passes.
  if (error.status === 403) return error.code === 'csrf' ? 'server' : 'forbidden';
  if (error.status === 404) return 'deleted';
  if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) return 'rejected';
  return 'server';
};

export interface SavePlanOptions {
  /** Sent with `fetch(…, { keepalive: true })`, so it survives closing the page (body ≤ 64 KB). */
  keepalive?: boolean;
}

/**
 * Saves `data` on top of `baseVersion`. `commitId` identifies this write: the
 * server returns it with the version, so a write whose response got lost can
 * still be recognised as one's own.
 */
export const savePlan = async (
  sessionId: string,
  data: WorkshopData,
  baseVersion: number,
  commitId: string,
  { keepalive = false }: SavePlanOptions = {},
): Promise<SavePlanResult> => {
  try {
    const result = await saveSession(
      sessionId,
      { data, baseVersion, stats: planStats(data), commitId },
      keepalive ? { keepalive } : {},
    );
    if (result.status === 'conflict') return { status: 'conflict', plan: planOfSession(result.session) };
    return { status: 'saved', version: result.version };
  } catch (error) {
    return { status: 'failed', reason: failureReasonForError(error) };
  }
};

/** Byte size of the body {@link savePlan} sends, to decide whether `keepalive` may carry it. */
export const savePlanBodySize = (data: WorkshopData, baseVersion: number, commitId: string): number =>
  new TextEncoder().encode(JSON.stringify({ data, baseVersion, stats: planStats(data), commitId })).length;
