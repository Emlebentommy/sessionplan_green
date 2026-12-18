/**
 * App routes and link builders. Route patterns live in `src/App.tsx`; build
 * paths with these helpers instead of string literals so every package
 * links the same way.
 */

/** Fixed paths. */
export const ROUTES = {
  dashboard: '/',
  login: '/login',
  register: '/register',
  setup: '/setup',
  snapshot: '/snapshot',
  settings: '/settings',
  /** OAuth consent page of the AI connection (authorization endpoint, see docs/API.md). */
  oauthAuthorize: '/oauth/authorize',
} as const;

/** Tabs of `/settings/:tab?`; the last five are admin-only. `ai` only exists while MCP is on (`auth/state.mcp`). */
export type SettingsTab =
  | 'profile'
  | 'design'
  | 'planner'
  | 'library'
  | 'ai'
  | 'users'
  | 'invites'
  | 'registration'
  | 'branding'
  | 'mail';

export const ADMIN_SETTINGS_TABS: readonly SettingsTab[] = ['users', 'invites', 'registration', 'branding', 'mail'];

/** `/s/:sessionId` – the planner. */
export const sessionPath = (sessionId: string): string => `/s/${encodeURIComponent(sessionId)}`;

/** `/s/:sessionId/versions/:versionId` – read-only preview of a saved version (editors). */
export const versionPreviewPath = (sessionId: string, versionId: number): string =>
  `${sessionPath(sessionId)}/versions/${encodeURIComponent(String(versionId))}`;

/** `/settings` or `/settings/:tab`. */
export const settingsPath = (tab?: SettingsTab): string => (tab ? `${ROUTES.settings}/${tab}` : ROUTES.settings);

/** `/p/:token` – public read link (no login). */
export const publicSessionPath = (token: string): string => `/p/${encodeURIComponent(token)}`;

/** `/a/:token` – Ablauf-Link: only blocks, times, duration and category (no login). */
export const agendaSessionPath = (token: string): string => `/a/${encodeURIComponent(token)}`;

/** `/join/:token` – edit-by-link for logged-in people. */
export const joinPath = (token: string): string => `/join/${encodeURIComponent(token)}`;

/** `/reset/:token` – set a new password via an admin-made reset link. */
export const resetPath = (token: string): string => `/reset/${encodeURIComponent(token)}`;

/** `/register` or `/register?invite=<token>`. */
export const registerPath = (inviteToken?: string): string =>
  inviteToken ? `${ROUTES.register}?invite=${encodeURIComponent(inviteToken)}` : ROUTES.register;

/** `/login`, optionally with `?next=` (only kept if {@link safeNextPath} accepts it). */
export const loginPath = (next?: string | null): string => {
  const safe = safeNextPath(next);
  return safe && safe !== ROUTES.dashboard ? `${ROUTES.login}?next=${encodeURIComponent(safe)}` : ROUTES.login;
};

/** Absolute URL on this origin, for links people copy and share. */
export const absoluteUrl = (path: string): string => `${window.location.origin}${path}`;

/**
 * Validates a post-login redirect target: only same-origin relative paths
 * (`/…`, not `//host` or `/\host`) and never back to an auth page.
 * Returns null for anything else.
 */
export const safeNextPath = (raw: string | null | undefined): string | null => {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null;
  // Parsing against a dummy origin normalises the path and strips tabs and
  // newlines, so tricks like "/\t/evil.example" end up as another origin.
  let parsed: URL;
  try {
    parsed = new URL(raw, 'http://sessionplan.invalid');
  } catch {
    return null;
  }
  if (parsed.origin !== 'http://sessionplan.invalid') return null;
  const authPages = [ROUTES.login, ROUTES.register, ROUTES.setup];
  if (authPages.includes(parsed.pathname as (typeof authPages)[number]) || parsed.pathname.startsWith('/reset/')) return null;
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
};
