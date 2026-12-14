/**
 * Types of the JSON API (docs/API.md). Field names and nullability follow the
 * contract exactly; timestamps are ISO-8601 strings in UTC (`…Z`).
 */
import type { WorkshopData } from '@/types/workshop';

/** Role of an account. Admins manage people, invites, registration and branding. */
export type Role = 'admin' | 'user';

/** An account as returned by auth, `/api/me` and the admin endpoints. */
export interface User {
  id: number;
  name: string;
  email: string;
  role: Role;
  isActive: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

/** `GET /api/admin/users` entries additionally carry the number of owned sessions. */
export interface AdminUser extends User {
  sessionCount: number;
}

/** Minimal reference to a person (owner, last editor, invite creator). */
export interface UserRef {
  id: number;
  name: string;
}

/** Result row of the people search for sharing (`GET /api/users?q=`). */
export interface UserSearchResult {
  id: number;
  name: string;
  email: string;
}

/** What the current person may do with a session. */
export type SessionPermission = 'owner' | 'edit' | 'view';

/** Permission that can be granted to another person (owners are not shares). */
export type SharePermission = Exclude<SessionPermission, 'owner'>;

/** List entry of `GET /api/sessions`. */
export interface SessionSummary {
  /** 12 characters, base62. */
  id: string;
  title: string;
  permission: SessionPermission;
  owner: UserRef;
  createdAt: string;
  updatedAt: string;
  /** Last editor; null if unknown (e.g. the account was deleted). */
  updatedBy: UserRef | null;
  version: number;
  /** `workshop.date` of the session (`YYYY-MM-DD`) or null. */
  date: string | null;
  itemCount: number;
  /** Minutes. */
  totalDuration: number;
  /** Null for single-day sessions, otherwise ≥ 2. */
  dayCount: number | null;
  /** A public read link is active. */
  isPublic: boolean;
  /** An edit-by-link token is active. */
  hasEditLink: boolean;
  /** Number of people the session is shared with. */
  shareCount: number;
}

/** `GET /api/sessions/{id}`: the summary plus the plan itself. */
export interface SessionDetail extends SessionSummary {
  data: WorkshopData;
  /** Only for the owner, otherwise null. */
  publicToken: string | null;
  /** Only for the owner, otherwise null. */
  editToken: string | null;
  /**
   * `commitId` of the write that produced this version (API extension, see
   * FRONTEND_PLAN). Null when the last write sent none or the server does
   * not support it yet — callers must treat a missing value as null.
   */
  commitId: string | null;
}

/** Plan statistics the client may send along with `data` (else the server derives them). */
export interface SessionStats {
  itemCount: number;
  totalDuration: number;
  /** Null for single-day plans, otherwise ≥ 2. */
  dayCount: number | null;
}

/** `GET /api/sessions/{id}/version` – cheap polling. */
export interface SessionVersion {
  version: number;
  updatedAt: string;
  updatedBy: UserRef | null;
  /** See {@link SessionDetail.commitId}. */
  commitId: string | null;
}

/** One person a session is shared with. */
export interface ShareEntry {
  user: UserSearchResult;
  permission: SharePermission;
  createdAt: string;
}

/** `GET /api/sessions/{id}/shares` (also returned by share changes). */
export interface SharesState {
  shares: ShareEntry[];
  publicToken: string | null;
  editToken: string | null;
}

/** `GET /api/public/{token}`: read-only view of a session via its public link. */
export interface PublicSession {
  title: string;
  data: WorkshopData;
  version: number;
  updatedAt: string;
}

/** `GET /api/public/{token}/version`. */
export interface PublicSessionVersion {
  version: number;
  updatedAt: string;
}

/** An invitation (admin list). The token itself is only returned once, on creation. */
export interface Invite {
  id: number;
  /** Required e-mail address of the invitee, or null for "anyone with the link". */
  email: string | null;
  role: Role;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  createdBy: UserRef | null;
  usedBy: UserRef | null;
}

/** `GET /api/auth/invite/{token}` – used to prefill the registration form. */
export interface InviteInfo {
  valid: boolean;
  email: string | null;
  role: Role | null;
}

/** `GET /api/auth/reset/{token}`. */
export interface ResetInfo {
  valid: boolean;
  email: string | null;
}

/** Who may create an account without an invitation. */
export interface Registration {
  mode: 'invite' | 'open';
  /** Lower-case domains; empty = any domain (only relevant for `open`). */
  allowedDomains: string[];
}

/** Admin branding, public (also shown on the login page). */
export interface Branding {
  /** 1–60 characters. */
  appName: string;
  /** `data:image/(png|jpeg|webp|svg+xml);base64,…` ≤ 256 KB, or null. Render only via `<img>`. */
  logoDataUrl: string | null;
  /** `#rrggbb` or null. */
  accentColor: string | null;
  /** ≤ 1000 characters, plain text; empty string = none. */
  loginMessage: string;
}

/** `GET/PUT /api/admin/settings`. */
export interface AppSettings {
  registration: Registration;
  branding: Branding;
}

/**
 * Per-person preferences stored as one JSON object via `PUT /api/me/prefs`.
 * Absent fields mean "use the default"; consumers apply their own defaults.
 */
export interface UserPrefs {
  v: 1;
  locale?: 'de' | 'en';
  planner?: {
    showFullPreviewText?: boolean;
    playModeSounds?: boolean;
    timeVisualizationStrip?: boolean;
    keyboardShortcutsEnabled?: boolean;
  };
  design?: {
    theme?: 'system' | 'light' | 'dark';
    /** `#rrggbb`; null/absent = branding accent, then built-in default. */
    accentColor?: string | null;
    fontScale?: 'sm' | 'md' | 'lg' | 'xl';
    density?: 'comfortable' | 'compact';
    radius?: 'none' | 'sm' | 'md' | 'lg';
    fontFamily?: 'archivo' | 'system';
  };
}

/** `GET /api/auth/state` – everything the app needs to start. */
export interface AuthState {
  setupRequired: boolean;
  /** The server has `SP_SETUP_TOKEN` set: setup needs the token. */
  setupTokenRequired: boolean;
  registration: Registration;
  branding: Branding;
  user: User | null;
  csrfToken: string | null;
  /** Stored prefs of the logged-in person; null if not logged in or never saved. */
  prefs: UserPrefs | null;
}

/** Response of login, registration, setup and password reset (the cookie is set too). */
export interface AuthSession {
  user: User;
  csrfToken: string;
}
