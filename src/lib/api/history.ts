/**
 * Activity log and saved versions of a session ("Verlauf und Versionen",
 * docs/API.md): read the activity log, list, capture, read, compare, rename,
 * keep, delete and restore versions. Editors and the owner only (`view` →
 * 403, no access → 404); public, agenda and snapshot links have no route.
 *
 * Fields a newer or older server may leave out get their documented default
 * here, so callers can rely on the types.
 */
import { API_BASE, apiFetch, type ApiFetchOptions } from './client';
import type {
  ActivityPage,
  RestoreResult,
  SavedVersion,
  SessionDetail,
  VersionCompare,
  VersionDetail,
  VersionList,
} from './types';

type RequestOptions = Pick<ApiFetchOptions, 'signal' | 'timeoutMs'>;

const sessionPath = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`;
const versionPath = (sessionId: string, versionId: number) =>
  `${sessionPath(sessionId)}/versions/${encodeURIComponent(String(versionId))}`;

const query = (params: Record<string, string | number | null | undefined>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
};

const withCommitId = (session: SessionDetail): SessionDetail => ({ ...session, commitId: session.commitId ?? null });

export interface ActivityQuery extends RequestOptions {
  /** Entry id to continue below (`ActivityPage.nextBefore`). */
  before?: number | null;
  /** 1–100, default 30. */
  limit?: number;
  /** `ActivityActor.key`: only this person's (and app's) entries. */
  actor?: string | null;
}

/** `GET /api/sessions/{id}/activity` – newest first. */
export const getActivity = async (sessionId: string, { before, limit, actor, ...options }: ActivityQuery = {}): Promise<ActivityPage> => {
  const page = await apiFetch<Partial<ActivityPage> & { entries: ActivityPage['entries'] }>(
    `${sessionPath(sessionId)}/activity${query({ limit, before, actor })}`,
    options,
  );
  return {
    entries: Array.isArray(page.entries) ? page.entries : [],
    hasMore: page.hasMore === true,
    nextBefore: typeof page.nextBefore === 'number' ? page.nextBefore : null,
    since: typeof page.since === 'string' ? page.since : null,
    ...(Array.isArray(page.actors) ? { actors: page.actors } : {}),
  };
};

export interface VersionListQuery extends RequestOptions {
  /** Version id to continue below. */
  before?: number | null;
  /** 1–200, default 50. */
  limit?: number;
}

/** `GET /api/sessions/{id}/versions` – newest first. */
export const listVersions = async (sessionId: string, { before, limit, ...options }: VersionListQuery = {}): Promise<VersionList> => {
  const list = await apiFetch<Partial<VersionList>>(`${sessionPath(sessionId)}/versions${query({ limit, before })}`, options);
  return { versions: Array.isArray(list.versions) ? list.versions : [], hasMore: list.hasMore === true };
};

/**
 * `POST /api/sessions/{id}/versions` – "Version festhalten": keeps the stored
 * state (save pending edits first). `name` null/empty = unnamed ("Version vom …").
 * 409 `version_limit`/`version_quota` when there is no room; 422 `fields.name`.
 */
export const createVersion = async (sessionId: string, name: string | null): Promise<SavedVersion> =>
  (await apiFetch<{ version: SavedVersion }>(`${sessionPath(sessionId)}/versions`, {
    method: 'POST',
    body: { name: name && name.trim() !== '' ? name.trim() : null },
  })).version;

/** `GET /api/sessions/{id}/versions/{vid}` – the version's plan as this person may read it (preview). */
export const getVersionDetail = async (sessionId: string, versionId: number, options: RequestOptions = {}): Promise<VersionDetail> => {
  const detail = await apiFetch<VersionDetail>(versionPath(sessionId, versionId), options);
  return { ...detail, hiddenFieldCount: typeof detail.hiddenFieldCount === 'number' ? detail.hiddenFieldCount : 0 };
};

/** `GET /api/sessions/{id}/versions/{vid}/compare` – what restoring it would change. */
export const compareVersion = (sessionId: string, versionId: number, options: RequestOptions = {}): Promise<VersionCompare> =>
  apiFetch<VersionCompare>(`${versionPath(sessionId, versionId)}/compare`, options);

/**
 * `PATCH /api/sessions/{id}/versions/{vid}` – renames a manual version
 * (`name`, null removes it) and/or keeps an automatic one for good (`keep`,
 * it becomes manual).
 */
export const updateVersion = async (
  sessionId: string,
  versionId: number,
  changes: { name?: string | null; keep?: true },
): Promise<SavedVersion> => {
  const body: Record<string, unknown> = {};
  if ('name' in changes) body.name = changes.name && changes.name.trim() !== '' ? changes.name.trim() : null;
  if (changes.keep) body.keep = true;
  return (await apiFetch<{ version: SavedVersion }>(versionPath(sessionId, versionId), { method: 'PATCH', body })).version;
};

/** `DELETE /api/sessions/{id}/versions/{vid}`. */
export const deleteVersion = async (sessionId: string, versionId: number): Promise<void> => {
  await apiFetch<{ ok: true }>(versionPath(sessionId, versionId), { method: 'DELETE' });
};

/**
 * `POST /api/sessions/{id}/versions/{vid}/restore` – the current state is kept
 * as a "Vor Wiederherstellung" version first, then the version is written
 * like a save (`commitId` is stored with it, so a lost response can be told
 * apart). 403 `visibility_owner_only` when only the owner may restore it.
 */
export const restoreSessionVersion = async (sessionId: string, versionId: number, commitId: string): Promise<RestoreResult> => {
  const result = await apiFetch<RestoreResult>(`${versionPath(sessionId, versionId)}/restore`, {
    method: 'POST',
    body: { commitId },
  });
  return {
    ...result,
    session: withCommitId(result.session),
    unchanged: result.unchanged === true,
    skippedFields: typeof result.skippedFields === 'number' ? result.skippedFields : 0,
  };
};

/** Download URL of a file that a version refers to (for its preview). */
export const versionAttachmentUrl = (sessionId: string, versionId: number, attachmentId: string): string =>
  `${API_BASE}${versionPath(sessionId, versionId)}/attachments/${encodeURIComponent(attachmentId)}`;
