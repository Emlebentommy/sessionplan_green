/**
 * AI connection (MCP) endpoints for the logged-in person (docs/API.md
 * "KI-Verbindung (MCP)"): the server address, connected apps (OAuth grants),
 * personal access tokens, and the consent step of the OAuth flow
 * (`/oauth/authorize` page → `/api/oauth/consent`).
 *
 * All of them answer 404 when MCP is off on the server (no SP_PUBLIC_URL or
 * SP_MCP_ENABLED=0); the UI hides its entry points then (`auth/state.mcp`).
 */
import { ApiError, apiFetch, type ApiFetchOptions } from './client';
import type {
  McpOverview,
  McpTokenCreated,
  McpTokenInput,
  OAuthConsentInfo,
  OAuthConsentInput,
} from './types';

type RequestOptions = Pick<ApiFetchOptions, 'signal'>;

/** `GET /api/me/mcp` – server address, connected apps and own tokens. */
export const getMcpOverview = (options: RequestOptions = {}): Promise<McpOverview> =>
  apiFetch<McpOverview>('/me/mcp', options);

/** `DELETE /api/me/mcp/connections/{id}` – disconnects an app (its tokens stop working). */
export const revokeConnection = async (id: number): Promise<void> => {
  await apiFetch<{ ok: true }>(`/me/mcp/connections/${id}`, { method: 'DELETE' });
};

/** `POST /api/me/mcp/tokens` – creates a personal access token; the secret is returned only now. */
export const createToken = (input: McpTokenInput): Promise<McpTokenCreated> =>
  apiFetch<McpTokenCreated>('/me/mcp/tokens', { method: 'POST', body: input });

/** `DELETE /api/me/mcp/tokens/{id}` – revokes a personal access token. */
export const revokeToken = async (id: number): Promise<void> => {
  await apiFetch<{ ok: true }>(`/me/mcp/tokens/${id}`, { method: 'DELETE' });
};

/** The query of `/oauth/authorize` without the leading `?`, passed on exactly as received. */
export const authorizeQuery = (search: string): string => (search.startsWith('?') ? search.slice(1) : search);

/**
 * `GET /api/oauth/consent?<query>` – checks the app's authorization request
 * and returns what the consent page shows. The server reads the raw query
 * itself (duplicate parameters are refused), so it is passed on unchanged.
 */
export const getConsent = (query: string, options: RequestOptions = {}): Promise<OAuthConsentInfo> =>
  apiFetch<OAuthConsentInfo>(`/oauth/consent${query ? `?${query}` : ''}`, options);

/**
 * `POST /api/oauth/consent` – allow or deny. The server checks the request
 * again and answers with the address to send the browser back to the app
 * (with `code` or `error=access_denied`, plus `state` and `iss`).
 */
export const postConsent = async (input: OAuthConsentInput): Promise<string> =>
  (await apiFetch<{ redirectTo: string }>('/oauth/consent', { method: 'POST', body: input })).redirectTo;

/** Why the consent page cannot ask: what it shows instead. */
export type ConsentProblem =
  /** Unknown client or invalid client metadata: no way back to the app. */
  | { kind: 'invalidClient' }
  /** Redirect address not registered: never redirect. */
  | { kind: 'invalidRedirect' }
  /** Malformed or too long request (400 `invalid_request`): no way back. */
  | { kind: 'badRequest' }
  /** The app's request is faulty; the app gets an error via `redirectTo` ("Zurück zur App"). */
  | { kind: 'requestError'; oauthError: string; redirectTo: string | null }
  /** The app's metadata could not be fetched right now: try again. */
  | { kind: 'clientUnavailable' }
  /** MCP is off on this server. */
  | { kind: 'disabled' }
  /** Too many attempts; minutes to wait if known. */
  | { kind: 'rateLimited'; minutes: number | null }
  /** Offline, timeout, server trouble: try again. */
  | { kind: 'failed'; offline: boolean };

/**
 * Only `https:` addresses and `http:` to this device are followed; the
 * server builds `redirectTo` from a registered address, this is a second check.
 */
export const isSafeRedirect = (url: string | null | undefined): url is string => {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === 'https:') return true;
  return parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
};

/** Maps a failed consent request (GET or POST) to what the page shows. A 401 is handled by the app (login). */
export const consentProblemOf = (error: unknown): ConsentProblem => {
  if (!(error instanceof ApiError)) return { kind: 'failed', offline: false };
  const code = typeof error.body?.error === 'string' ? error.body.error : error.code;
  if (error.status === 404) return { kind: 'disabled' };
  if (error.status === 429) {
    return { kind: 'rateLimited', minutes: error.retryAfterMs ? Math.max(1, Math.ceil(error.retryAfterMs / 60_000)) : null };
  }
  if (code === 'invalid_client') return { kind: 'invalidClient' };
  if (code === 'invalid_redirect_uri') return { kind: 'invalidRedirect' };
  if (code === 'client_metadata_unavailable') return { kind: 'clientUnavailable' };
  if (code === 'oauth_request') {
    const oauthError = typeof error.body?.oauthError === 'string' ? error.body.oauthError : 'invalid_request';
    const redirectTo = typeof error.body?.redirectTo === 'string' && isSafeRedirect(error.body.redirectTo) ? error.body.redirectTo : null;
    return { kind: 'requestError', oauthError, redirectTo };
  }
  if (error.status === 400) return { kind: 'badRequest' };
  return { kind: 'failed', offline: error.code === 'offline' };
};
