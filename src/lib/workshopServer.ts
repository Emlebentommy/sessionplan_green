/**
 * @file workshopServer — Transport of the planner's server sync.
 *
 * Loads a plan by its source (a session by id, the public read link or the
 * Ablauf-Link),
 * polls its version cheaply and saves it with optimistic versioning. A thin
 * layer over `src/lib/api` that turns ApiErrors into the planner's vocabulary
 * (load errors and sync failure reasons) and repairs negative durations on
 * every load.
 */
import { isApiError } from '@/lib/api/client';
import { getSession, getSessionVersion, saveSession } from '@/lib/api/sessions';
import { getAgendaSession, getAgendaSessionVersion, getPublicSession, getPublicSessionVersion } from '@/lib/api/publicLinks';
import { getAgendaLive, getPublicLive, getSessionLive, putSessionLive, type LiveEventHint } from '@/lib/api/live';
import type { LastRestore, SavedVersion, SessionDetail, SessionPermission, SessionStats, UserRef } from '@/lib/api/types';
import { toLiveSnapshot, type LiveSnapshot } from '@/lib/liveSync';
import { getPlanStats } from '@/lib/workshop-days';
import { normalizeFieldVisibility } from '@/lib/plan-fields';
import { normalizeInboundPlan } from '@/lib/workshopUtils';
import { MAX_FIELDS, type FieldVisibility, type WorkshopData } from '@/types/workshop';

/**
 * What the planner shows:
 * - `session`: a stored session (`/s/:id`), editable with `owner`/`edit` permission
 * - `public`: the public read link (`/p/:token`), read-only, follows changes
 * - `snapshot`: a plan carried in a snapshot link (`/snapshot#data=…`), read-only, no server
 * - `version`: the preview of a saved version (`/s/:id/versions/:vid`), read-only, loaded
 *   once by its page (as this person may read it), no polling and no Live Mode
 */
export type WorkshopSource =
  | { kind: 'session'; id: string }
  | { kind: 'public'; token: string }
  | { kind: 'snapshot'; data: WorkshopData }
  | VersionSource;

/** A saved version shown read-only (its preview page loaded it). */
export interface VersionSource {
  kind: 'version';
  sessionId: string;
  version: SavedVersion;
  data: WorkshopData;
  /** Field definitions left out for this person (hidden then or now). */
  hiddenFieldCount: number;
}

/**
 * The Ablauf-Link (`/a/:token`): only the agenda of a session, read-only,
 * follows changes. Shown by the compact AgendaView, never by the planner, so
 * it is not a {@link WorkshopSource}. Its token opens no other endpoint.
 */
export interface AgendaSource {
  kind: 'agenda';
  token: string;
}

/** The sources that live on the server. */
export type ServerSource = Exclude<WorkshopSource, { kind: 'snapshot' | 'version' }> | AgendaSource;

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
 * - `rejected`: the server refuses this plan (400/413/422, or 403
 *   `visibility_owner_only`: only the owner may change who reads a restricted
 *   field), retrying the same state cannot help; a changed state may pass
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
  /** An Ablauf-Link is active (true when loaded through one). */
  hasAgendaLink: boolean;
  hasEditLink: boolean;
  shareCount: number;
  /**
   * Own fields hidden from this person (restricted to others): they count
   * towards the field limit. 0 for the owner, links and older servers.
   */
  hiddenFieldCount: number;
  /**
   * Who may read each field hidden from this person (ids only; editors
   * only): with them the planner predicts saves the server would refuse.
   */
  hiddenFieldAudiences: FieldVisibility[];
}

export interface LoadedPlan {
  data: WorkshopData;
  version: number;
  /** `commitId` of the write that produced this version (null if unknown). */
  commitId: string | null;
  info: SessionInfo;
  /** Shared Live Mode state that came with it (null from servers without it). */
  live: LiveSnapshot | null;
  /** The latest restore of a saved version (editors only; null otherwise and from older servers). */
  lastRestore: LastRestore | null;
}

export type LoadPlanResult = { status: 'ok'; plan: LoadedPlan } | { status: 'error'; kind: LoadErrorKind };

export type PlanVersionResult =
  | { status: 'ok'; version: number; commitId: string | null; live: LiveSnapshot | null }
  /** The session or link is gone (404). */
  | { status: 'gone' }
  | { status: 'unauthenticated' }
  /** Transient: try again with the next poll. */
  | { status: 'unavailable' };

/** The server's error code and (German) message of a refused save, for the banner. */
export interface SyncFailureDetail {
  code: string;
  message: string;
}

export type SavePlanResult =
  | { status: 'saved'; version: number }
  | { status: 'conflict'; plan: LoadedPlan }
  | { status: 'failed'; reason: SyncFailureReason; detail?: SyncFailureDetail };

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
  hasAgendaLink: session.hasAgendaLink ?? false,
  hasEditLink: session.hasEditLink,
  shareCount: session.shareCount,
  hiddenFieldCount: typeof session.hiddenFieldCount === 'number' && session.hiddenFieldCount > 0 ? session.hiddenFieldCount : 0,
  hiddenFieldAudiences: Array.isArray(session.hiddenFieldAudiences)
    ? session.hiddenFieldAudiences.map((audience) => normalizeFieldVisibility(audience))
    : [],
});

/**
 * The planner's view of a session detail (load, poll, conflict, restore
 * answer), in today's format (plan-upgrade.ts; normally already so on the
 * server). Fields hidden from the reader count towards the limit of 20.
 */
export const planOfSession = (session: SessionDetail, live: LiveSnapshot | null = null): LoadedPlan => ({
  data: normalizeInboundPlan(session.data, { maxFields: MAX_FIELDS - infoOfSession(session).hiddenFieldCount }),
  version: session.version,
  commitId: session.commitId,
  info: infoOfSession(session),
  live,
  lastRestore: session.lastRestore ?? null,
});

const loadErrorKind = (error: unknown, source: ServerSource): LoadErrorKind => {
  if (!isApiError(error)) return 'network';
  if (error.status === 404) return source.kind === 'session' ? 'notFound' : 'linkNotFound';
  if (error.status === 401) return 'unauthenticated';
  if (error.code === 'offline' || error.code === 'timeout' || error.code === 'network') return error.code;
  return 'server';
};

/** Loads the current state of a server source. */
export const loadPlan = async (source: ServerSource): Promise<LoadPlanResult> => {
  const startedAt = Date.now();
  try {
    if (source.kind === 'session') {
      const session = await getSession(source.id, { retries: 1 });
      return { status: 'ok', plan: planOfSession(session, toLiveSnapshot(session, startedAt, Date.now())) };
    }
    const isAgenda = source.kind === 'agenda';
    const session = isAgenda
      ? await getAgendaSession(source.token, { retries: 1 })
      : await getPublicSession(source.token, { retries: 1 });
    const live = toLiveSnapshot(session, startedAt, Date.now());
    return {
      status: 'ok',
      plan: {
        data: normalizeInboundPlan(session.data),
        version: session.version,
        commitId: null,
        info: {
          permission: 'view',
          title: session.title,
          updatedAt: session.updatedAt,
          owner: null,
          updatedBy: null,
          isPublic: !isAgenda,
          hasAgendaLink: isAgenda,
          hasEditLink: false,
          shareCount: 0,
          hiddenFieldCount: 0,
          hiddenFieldAudiences: [],
        },
        live,
        lastRestore: null,
      },
    };
  } catch (error) {
    return { status: 'error', kind: loadErrorKind(error, source) };
  }
};

/** The current version of a server source, without its content (cheap polling). */
export const fetchPlanVersion = async (source: ServerSource): Promise<PlanVersionResult> => {
  const startedAt = Date.now();
  try {
    if (source.kind === 'session') {
      const answer = await getSessionVersion(source.id);
      return { status: 'ok', version: answer.version, commitId: answer.commitId, live: toLiveSnapshot(answer, startedAt, Date.now()) };
    }
    const answer = source.kind === 'agenda'
      ? await getAgendaSessionVersion(source.token)
      : await getPublicSessionVersion(source.token);
    return { status: 'ok', version: answer.version, commitId: null, live: toLiveSnapshot(answer, startedAt, Date.now()) };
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
  if (error.status === 403 && error.code === 'csrf') return 'server';
  // The write access holds: only this change touches who reads a restricted field.
  if (error.status === 403 && error.code === 'visibility_owner_only') return 'rejected';
  if (error.status === 403) return 'forbidden';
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
    const reason = failureReasonForError(error);
    // A refused plan: the banner names why (e.g. the field limit, visibility).
    return reason === 'rejected' && isApiError(error)
      ? { status: 'failed', reason, detail: { code: error.code, message: error.fields?.fields ?? error.message } }
      : { status: 'failed', reason };
  }
};

/** Byte size of the body {@link savePlan} sends, to decide whether `keepalive` may carry it. */
export const savePlanBodySize = (data: WorkshopData, baseVersion: number, commitId: string): number =>
  new TextEncoder().encode(JSON.stringify({ data, baseVersion, stats: planStats(data), commitId })).length;

/** The shared Live Mode state alone (between plan polls); null when it cannot be read now. */
export const fetchLive = async (source: ServerSource): Promise<LiveSnapshot | null> => {
  const startedAt = Date.now();
  try {
    const answer = source.kind === 'session'
      ? await getSessionLive(source.id)
      : source.kind === 'agenda'
        ? await getAgendaLive(source.token)
        : await getPublicLive(source.token);
    return toLiveSnapshot(answer, startedAt, Date.now());
  } catch {
    return null;
  }
};

export type SaveLiveResult =
  | { status: 'saved'; live: LiveSnapshot }
  /** Someone else wrote first: `live` is the current state to rebase on. */
  | { status: 'conflict'; live: LiveSnapshot }
  | { status: 'failed'; reason: SyncFailureReason };

/**
 * Writes the shared Live Mode state on top of `baseVersion` (edit permission);
 * `event` says what was done, for the activity log.
 */
export const saveLive = async (
  sessionId: string,
  state: object | null,
  baseVersion: number,
  event: LiveEventHint | null = null,
): Promise<SaveLiveResult> => {
  const startedAt = Date.now();
  try {
    const result = await putSessionLive(sessionId, state, baseVersion, { event });
    const live = toLiveSnapshot(result.response, startedAt, Date.now());
    if (!live) return { status: 'failed', reason: 'server' };
    return { status: result.status, live };
  } catch (error) {
    return { status: 'failed', reason: failureReasonForError(error) };
  }
};
