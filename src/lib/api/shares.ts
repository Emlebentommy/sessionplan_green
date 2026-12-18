/**
 * Sharing endpoints of a session: people (owner only), public read link,
 * Ablauf-Link (agenda only), edit-by-link, "remove from my list" for people it is shared with, and the
 * members (everyone with access, for person pictures and the person picker).
 * Absolute URLs for the links are built with the helpers in `src/lib/routes.ts`.
 */
import { apiFetch } from './client';
import type { SessionMember, SharePermission, SharesState } from './types';

const sharesPath = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`;

/** `GET /api/sessions/{id}/shares` – owner only. */
export const getShares = (sessionId: string, options: { signal?: AbortSignal } = {}): Promise<SharesState> =>
  apiFetch<SharesState>(`${sharesPath(sessionId)}/shares`, options);

/**
 * `GET /api/sessions/{id}/members` – everyone with access (view and up): the
 * owner first, then the shares by name; active accounts only, never emails.
 */
export const getSessionMembers = async (sessionId: string, options: { signal?: AbortSignal } = {}): Promise<SessionMember[]> =>
  (await apiFetch<{ members: SessionMember[] }>(`${sharesPath(sessionId)}/members`, options)).members;

/**
 * `PUT /api/sessions/{id}/shares/{userId}` – adds a person or changes their
 * permission. Sharing with oneself, the owner or an inactive person gives 422.
 */
export const setShare = (sessionId: string, userId: number, permission: SharePermission): Promise<SharesState> =>
  apiFetch<SharesState>(`${sharesPath(sessionId)}/shares/${userId}`, { method: 'PUT', body: { permission } });

/** `DELETE /api/sessions/{id}/shares/{userId}` – revokes a person's access. */
export const removeShare = (sessionId: string, userId: number): Promise<SharesState> =>
  apiFetch<SharesState>(`${sharesPath(sessionId)}/shares/${userId}`, { method: 'DELETE' });

/** `DELETE /api/sessions/{id}/shares/me` – a person the session is shared with removes it from their list. */
export const leaveSession = async (sessionId: string): Promise<void> => {
  await apiFetch<{ ok: true }>(`${sharesPath(sessionId)}/shares/me`, { method: 'DELETE' });
};

/**
 * `POST /api/sessions/{id}/public-link` – `true` always creates a NEW token
 * (the old link stops working), `false` disables it. Returns the token or null.
 */
export const setPublicLink = async (sessionId: string, enabled: boolean): Promise<string | null> =>
  (await apiFetch<{ publicToken: string | null }>(`${sharesPath(sessionId)}/public-link`, {
    method: 'POST',
    body: { enabled },
  })).publicToken;

/**
 * `POST /api/sessions/{id}/agenda-link` – same semantics as {@link setPublicLink}
 * for the Ablauf-Link (its own token; shows only blocks, times, duration and category).
 */
export const setAgendaLink = async (sessionId: string, enabled: boolean): Promise<string | null> =>
  (await apiFetch<{ agendaToken: string | null }>(`${sharesPath(sessionId)}/agenda-link`, {
    method: 'POST',
    body: { enabled },
  })).agendaToken;

/** `POST /api/sessions/{id}/edit-link` – same semantics as {@link setPublicLink} for edit-by-link. */
export const setEditLink = async (sessionId: string, enabled: boolean): Promise<string | null> =>
  (await apiFetch<{ editToken: string | null }>(`${sharesPath(sessionId)}/edit-link`, {
    method: 'POST',
    body: { enabled },
  })).editToken;
