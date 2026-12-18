/**
 * Session endpoints (`/api/sessions*`): list, create, read, poll, save with
 * optimistic versioning, rename, delete, duplicate, transfer, and the
 * current person's favourite/archive marks.
 *
 * `commitId` (API extension in FRONTEND_PLAN): a save may carry a client-made
 * id; the server stores it and returns it with the session, its version and
 * a 409 conflict, so a client can recognise its own write whose response got
 * lost. Until the server supports it, `commitId` reads as null.
 */
import { apiFetch, ApiError, type ApiFetchOptions } from './client';
import type { SessionDetail, SessionStats, SessionSummary, SessionUserPrefs, SessionVersion } from './types';
import type { WorkshopData } from '@/types/workshop';

type RequestOptions = Pick<ApiFetchOptions, 'signal' | 'timeoutMs' | 'retries'>;

const sessionPath = (id: string) => `/sessions/${encodeURIComponent(id)}`;

const withCommitId = (session: SessionDetail): SessionDetail => ({ ...session, commitId: session.commitId ?? null });

/** Allowed `commitId` format: 1–64 characters of `[A-Za-z0-9_-]`. */
export const COMMIT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** A fresh random `commitId` (22 characters base64url, 128 bits). Works without a secure context. */
export const createCommitId = (): string => {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export interface CreateSessionInput {
  /** Plan to start with; omitted = the server creates an empty session ("Neue Session"). */
  data?: WorkshopData;
  stats?: SessionStats;
  /**
   * "Als Kopie speichern": copy the attachments `data` refers to from this
   * session (at least view permission) or public link. Invalid source or a
   * quota exceeded → 422 `fields.attachmentsFrom`, nothing is created.
   */
  attachmentsFrom?: { sessionId: string } | { publicToken: string };
  /**
   * How the session came about, for the activity log („Session angelegt“, „… aus einer Datei
   * angelegt“, „… als Kopie angelegt“). Omitted: `copy` with `attachmentsFrom`, otherwise `new`.
   */
  origin?: SessionOrigin;
}

/** `origin` of `POST /api/sessions` (docs/API.md „Sessions“). */
export type SessionOrigin = 'new' | 'import' | 'copy';

export interface SaveSessionInput {
  data: WorkshopData;
  /** The version this change is based on. */
  baseVersion: number;
  stats?: SessionStats;
  /** See the module comment; must match {@link COMMIT_ID_PATTERN}. */
  commitId?: string;
}

/**
 * Result of {@link saveSession}. A version conflict is an expected outcome
 * and therefore returned, not thrown: `session` is the current server state
 * including `data` and `commitId`.
 */
export type SaveSessionResult =
  | { status: 'saved'; version: number; updatedAt: string }
  | { status: 'conflict'; session: SessionDetail };

/** `GET /api/sessions` – own and shared sessions, most recently changed first. */
export const listSessions = async (options: RequestOptions = {}): Promise<SessionSummary[]> =>
  (await apiFetch<{ sessions: SessionSummary[] }>('/sessions', options)).sessions;

/** `POST /api/sessions` – creates a session owned by the current person. */
export const createSession = async (input: CreateSessionInput = {}): Promise<SessionDetail> =>
  withCommitId((await apiFetch<{ session: SessionDetail }>('/sessions', { method: 'POST', body: input })).session);

/** `GET /api/sessions/{id}` – 404 if it does not exist or is not visible to this person. */
export const getSession = async (id: string, options: RequestOptions = {}): Promise<SessionDetail> =>
  withCommitId((await apiFetch<{ session: SessionDetail }>(sessionPath(id), options)).session);

/** `GET /api/sessions/{id}/version` – cheap poll; load the detail only when `version` changed. */
export const getSessionVersion = async (id: string, options: RequestOptions = {}): Promise<SessionVersion> => {
  const raw = await apiFetch<Omit<SessionVersion, 'commitId'> & { commitId?: string | null }>(
    `${sessionPath(id)}/version`,
    options,
  );
  return { ...raw, commitId: raw.commitId ?? null };
};

/**
 * `PUT /api/sessions/{id}` – saves `data` on top of `baseVersion`.
 * Returns the new version, or the current server state on a 409 conflict.
 *
 * @throws {ApiError} for everything else (403 view-only, 404 deleted, 413, 422, network …).
 */
export const saveSession = async (
  id: string,
  input: SaveSessionInput,
  options: Pick<ApiFetchOptions, 'signal' | 'timeoutMs' | 'keepalive'> = {},
): Promise<SaveSessionResult> => {
  try {
    const result = await apiFetch<{ version: number; updatedAt: string }>(sessionPath(id), {
      method: 'PUT',
      body: input,
      ...options,
    });
    return { status: 'saved', version: result.version, updatedAt: result.updatedAt };
  } catch (error) {
    const session = error instanceof ApiError && error.status === 409 ? error.body?.session : undefined;
    if (session && typeof session === 'object') {
      return { status: 'conflict', session: withCommitId(session as SessionDetail) };
    }
    throw error;
  }
};

/** `PATCH /api/sessions/{id}` – renames (sets `data.workshop.title`, bumps the version). */
export const renameSession = async (id: string, title: string): Promise<SessionDetail> =>
  withCommitId((await apiFetch<{ session: SessionDetail }>(sessionPath(id), { method: 'PATCH', body: { title } })).session);

/** `DELETE /api/sessions/{id}` – owner only, permanent. */
export const deleteSession = async (id: string): Promise<void> => {
  await apiFetch<{ ok: true }>(sessionPath(id), { method: 'DELETE' });
};

/** `POST /api/sessions/{id}/duplicate` – copy owned by the current person; default title "<title> (Kopie)". */
export const duplicateSession = async (id: string, title?: string): Promise<SessionDetail> =>
  withCommitId((await apiFetch<{ session: SessionDetail }>(`${sessionPath(id)}/duplicate`, {
    method: 'POST',
    body: title === undefined ? {} : { title },
  })).session);

/**
 * `PATCH /api/sessions/{id}/prefs` – the current person's favourite and archive
 * marks (view and up). Changes nothing for anyone else and never the session's version.
 */
export const setSessionPrefs = (id: string, prefs: { favorite?: boolean; archived?: boolean }): Promise<SessionUserPrefs> =>
  apiFetch<SessionUserPrefs>(`${sessionPath(id)}/prefs`, { method: 'PATCH', body: prefs });

/** `POST /api/sessions/{id}/transfer` – owner only: `userId` becomes owner, the old owner keeps `edit`. */
export const transferSession = async (id: string, userId: number): Promise<SessionDetail> =>
  withCommitId((await apiFetch<{ session: SessionDetail }>(`${sessionPath(id)}/transfer`, {
    method: 'POST',
    body: { userId },
  })).session);

/** Body of {@link linkSessionPerson} (`POST /api/sessions/{id}/persons/link`). */
export interface LinkSessionPersonInput {
  /** An account with access (owner or active share). */
  userId: number;
  /**
   * The person (without account, or already linked to `userId`) that will
   * stand for the account; every other person linked to it is merged into it.
   * Omitted: the account gets a person if none is linked yet („Hinzufügen“).
   */
  personId?: string;
  /** Rename the person to the account's name (only with `personId`). */
  useAccountName?: boolean;
  /** See the module comment; lets a planner recognise its own write. */
  commitId?: string;
}

/** Answer of {@link linkSessionPerson}. */
export interface LinkSessionPersonResult {
  /** The session for the caller's role (redacted for editors). */
  session: SessionDetail;
  /** The person that stands for the account now. */
  person: { id: string; name: string; userId: number };
  /** Persons that were merged into it (removed). */
  mergedPersonIds: string[];
  /** False: nothing was written (the version stays). */
  changed: boolean;
}

/**
 * `POST /api/sessions/{id}/persons/link` – edit permission. Makes a person
 * stand for an account with access („Zusammenlegen“) or adds one for it.
 *
 * @throws {ApiError} 403 `visibility_owner_only` (an editor's merge would change
 *   who reads a restricted field; the message is ready to show), 422 with
 *   `fields.userId` / `fields.personId` (German messages), 404, 413 …
 */
export const linkSessionPerson = async (id: string, input: LinkSessionPersonInput): Promise<LinkSessionPersonResult> => {
  const result = await apiFetch<LinkSessionPersonResult>(`${sessionPath(id)}/persons/link`, { method: 'POST', body: input });
  return { ...result, session: withCommitId(result.session) };
};
