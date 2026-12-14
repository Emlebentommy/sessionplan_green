/**
 * Link-token endpoints: the public read link (no login) and redeeming an
 * edit-by-link token (login required).
 */
import { apiFetch, type ApiFetchOptions } from './client';
import type { PublicSession, PublicSessionVersion } from './types';

type RequestOptions = Pick<ApiFetchOptions, 'signal' | 'timeoutMs' | 'retries'>;

const publicPath = (token: string) => `/public/${encodeURIComponent(token)}`;

/** `GET /api/public/{token}` – read-only session; 404 once the link was disabled or renewed. */
export const getPublicSession = async (token: string, options: RequestOptions = {}): Promise<PublicSession> =>
  (await apiFetch<{ session: PublicSession }>(publicPath(token), options)).session;

/** `GET /api/public/{token}/version` – cheap poll for the public view. */
export const getPublicSessionVersion = (token: string, options: RequestOptions = {}): Promise<PublicSessionVersion> =>
  apiFetch<PublicSessionVersion>(`${publicPath(token)}/version`, options);

/**
 * `POST /api/join/{token}` – redeems an edit link: grants the current person
 * `edit` (nothing changes for the owner) and returns the session id.
 */
export const joinSession = async (token: string): Promise<string> =>
  (await apiFetch<{ sessionId: string }>(`/join/${encodeURIComponent(token)}`, { method: 'POST' })).sessionId;
