/**
 * Link-token endpoints: the public read link and the Ablauf-Link (no login)
 * and redeeming an edit-by-link token (login required).
 */
import { apiFetch, type ApiFetchOptions } from './client';
import type { AgendaSession, AgendaSessionVersion, PublicSession, PublicSessionVersion } from './types';

type RequestOptions = Pick<ApiFetchOptions, 'signal' | 'timeoutMs' | 'retries'>;

const publicPath = (token: string) => `/public/${encodeURIComponent(token)}`;

/** `GET /api/public/{token}` – read-only session; 404 once the link was disabled or renewed. */
export const getPublicSession = async (token: string, options: RequestOptions = {}): Promise<PublicSession> =>
  (await apiFetch<{ session: PublicSession }>(publicPath(token), options)).session;

/** `GET /api/public/{token}/version` – cheap poll for the public view. */
export const getPublicSessionVersion = (token: string, options: RequestOptions = {}): Promise<PublicSessionVersion> =>
  apiFetch<PublicSessionVersion>(`${publicPath(token)}/version`, options);

const agendaPath = (token: string) => `/agenda/${encodeURIComponent(token)}`;

/**
 * `GET /api/agenda/{token}` – the Ablauf-Link: only what the agenda shows (see
 * {@link AgendaSession}); 404 once the link was disabled or renewed.
 */
export const getAgendaSession = async (token: string, options: RequestOptions = {}): Promise<AgendaSession> =>
  (await apiFetch<{ session: AgendaSession }>(agendaPath(token), options)).session;

/** `GET /api/agenda/{token}/version` – cheap poll for the Ablauf view (with the live state). */
export const getAgendaSessionVersion = (token: string, options: RequestOptions = {}): Promise<AgendaSessionVersion> =>
  apiFetch<AgendaSessionVersion>(`${agendaPath(token)}/version`, options);

/**
 * `POST /api/join/{token}` – redeems an edit link: grants the current person
 * `edit` (nothing changes for the owner) and returns the session id.
 */
export const joinSession = async (token: string): Promise<string> =>
  (await apiFetch<{ sessionId: string }>(`/join/${encodeURIComponent(token)}`, { method: 'POST' })).sessionId;
