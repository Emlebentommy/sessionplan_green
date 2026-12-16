/**
 * Types of the JSON API (docs/API.md). Field names and nullability follow the
 * contract exactly; timestamps are ISO-8601 strings in UTC (`…Z`).
 */
import type { FieldVisibility, WorkshopData } from '@/types/workshop';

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
  /** See {@link AvatarUrl}; absent on older servers (= no picture). */
  avatarUrl?: AvatarUrl;
}

/** `GET /api/admin/users` entries additionally carry the number of owned sessions. */
export interface AdminUser extends User {
  sessionCount: number;
  /** Number of registered passkeys (absent on servers without passkey support). */
  passkeyCount?: number;
}

/** Minimal reference to a person (owner, last editor, invite creator). */
export interface UserRef {
  id: number;
  name: string;
  /** See {@link AvatarUrl}; absent on older servers (= no picture). */
  avatarUrl?: AvatarUrl;
}

/** Result row of the people search for sharing (`GET /api/users?q=`). */
export interface UserSearchResult {
  id: number;
  name: string;
  email: string;
  /** See {@link AvatarUrl}; absent on older servers (= no picture). */
  avatarUrl?: AvatarUrl;
}

// ── Profile pictures and fonts ───────────────────────────────────────────────

/**
 * Profile picture of a person: `/api/users/{id}/avatar?v=<version>` (only for
 * logged-in people; the version changes with the picture, so the URL can be
 * cached), or null when the person has none. Never part of public links.
 */
export type AvatarUrl = string | null;

/** Selectable app fonts (`prefs.design.fontFamily`, `branding.fontFamily`). */
export type FontFamilyName = 'archivo' | 'ptsans' | 'system';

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
  /** An Ablauf-Link (agenda-only read link) is active. Absent on older servers. */
  hasAgendaLink?: boolean;
  /** An edit-by-link token is active. */
  hasEditLink: boolean;
  /** Number of people the session is shared with. */
  shareCount: number;
  /** Marked as favourite by the current person (per person). Absent on older servers. */
  favorite?: boolean;
  /** When the current person archived it in their overview (per person); null = not archived. */
  archivedAt?: string | null;
}

/** `PATCH /api/sessions/{id}/prefs`: the current person's marks after the change. */
export interface SessionUserPrefs {
  favorite: boolean;
  archivedAt: string | null;
}

/** `GET /api/sessions/{id}`: the summary plus the plan itself. */
export interface SessionDetail extends SessionSummary {
  data: WorkshopData;
  /** Only for the owner, otherwise null. */
  publicToken: string | null;
  /** Ablauf-Link token; only for the owner, otherwise null. Absent on older servers. */
  agendaToken?: string | null;
  /** Only for the owner, otherwise null. */
  editToken: string | null;
  /**
   * Own fields this person may not read (`fields[].visibleTo`): left out of
   * `data`, but they count towards the limit of 20 fields. 0 for the owner;
   * absent on older servers.
   */
  hiddenFieldCount?: number;
  /**
   * For people with edit permission: who may read each field hidden from
   * them (person and team ids only, no names or values), so that the planner
   * can tell edits the server would refuse (403 visibility_owner_only) before
   * saving them. Empty for the owner and viewers; absent on older servers.
   */
  hiddenFieldAudiences?: FieldVisibility[];
  /**
   * `commitId` of the write that produced this version (API extension, see
   * FRONTEND_PLAN). Null when the last write sent none or the server does
   * not support it yet — callers must treat a missing value as null.
   */
  commitId: string | null;
  /** Shared Live Mode state (always sent by the current server; absent on older ones). */
  live?: LiveEnvelope;
  /** Server clock when answering, ISO with milliseconds; next to every `live`. */
  serverTime?: string;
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
  /** See {@link SessionDetail.live}. */
  live?: LiveEnvelope;
  serverTime?: string;
}

/**
 * Shared Live Mode state of a session (`session_live`): its own version,
 * separate from the plan's. `state` is a `LiveRunState` (src/lib/liveRun.ts)
 * that the server stores as opaque JSON; version 0 = never set.
 */
export interface LiveEnvelope {
  version: number;
  updatedAt: string | null;
  /** Who wrote it last; null at version 0 or for a deleted person. */
  updatedBy: UserRef | null;
  state: unknown | null;
}

/** The public link's view of {@link LiveEnvelope}: it names no one. */
export type PublicLiveEnvelope = Omit<LiveEnvelope, 'updatedBy'>;

/** `GET/PUT /api/sessions/{id}/live`, `GET /api/public/{token}/live`. */
export interface LiveResponse<Envelope = LiveEnvelope> {
  live: Envelope;
  serverTime: string;
}

/** One person a session is shared with. */
export interface ShareEntry {
  user: UserSearchResult;
  permission: SharePermission;
  createdAt: string;
}

/**
 * An account with access to a session (`GET /api/sessions/{id}/members`): the
 * owner first, then the shares. Never an email. `permission` only for callers
 * who may edit (owner or edit share); people with view access get none.
 */
export interface SessionMember {
  id: number;
  name: string;
  /** See {@link AvatarUrl}; absent on older servers (= no picture). */
  avatarUrl?: AvatarUrl;
  permission?: SessionPermission;
}

/** `GET /api/sessions/{id}/shares` (also returned by share changes). */
export interface SharesState {
  shares: ShareEntry[];
  publicToken: string | null;
  /** Ablauf-Link token (absent on older servers). */
  agendaToken?: string | null;
  editToken: string | null;
}

/** `GET /api/public/{token}`: read-only view of a session via its public link. */
export interface PublicSession {
  title: string;
  data: WorkshopData;
  version: number;
  updatedAt: string;
  live?: PublicLiveEnvelope;
  serverTime?: string;
}

/** `GET /api/public/{token}/version`. */
export interface PublicSessionVersion {
  version: number;
  updatedAt: string;
  live?: PublicLiveEnvelope;
  serverTime?: string;
}

/**
 * `GET /api/agenda/{token}`: the Ablauf-Link. Same envelope as the public
 * link, but `data` holds only what the agenda shows (api/_lib/agenda.php):
 * block titles, durations, used categories, days, rooms and what the times
 * need. Notes and material are "", persons is [], group and breakout titles
 * are "", no fields, teams or descriptions.
 */
export type AgendaSession = PublicSession;

/** `GET /api/agenda/{token}/version`. */
export type AgendaSessionVersion = PublicSessionVersion;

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
  /** E-mail status from the mail log; null = never mailed. Absent on older servers. */
  mail?: InviteMailInfo | null;
}

// ── E-mail sending (admin, `/api/admin/mail`) ───────────────────────────────

export type SmtpEncryption = 'starttls' | 'tls' | 'none';

/** SMTP settings as the server shows them – never with the password. */
export interface SmtpSettings {
  enabled: boolean;
  host: string;
  port: number;
  encryption: SmtpEncryption;
  /** Empty = no login. */
  username: string;
  /** A password is stored (write-only: it is never returned). */
  passwordSet: boolean;
  fromAddress: string;
  /** Empty = the app name from the branding. */
  fromName: string;
  replyTo: string | null;
}

/** Changes for `PUT /api/admin/mail`: only changed fields; `password` only when typed (null/'' removes it). */
export type SmtpSettingsPatch = Partial<Omit<SmtpSettings, 'passwordSet'>> & { password?: string | null };

export type MailProblemCode =
  | 'disabled_by_server'
  | 'not_configured'
  | 'not_enabled'
  | 'incomplete'
  | 'password_missing'
  | 'password_unreadable'
  | 'secret_unavailable'
  | 'openssl_missing'
  | 'env_invalid'
  | 'public_url_missing';

export interface MailStatus {
  /** Mails can be sent (test mails). */
  ready: boolean;
  /** Links can be built (SP_PUBLIC_URL); invitations and password links need `ready && linksAvailable`. */
  linksAvailable: boolean;
  /** German server messages; translate by `code`. */
  problems: { code: MailProblemCode; message: string }[];
}

export type MailErrorCode =
  | 'config'
  | 'invalid_recipient'
  | 'dns'
  | 'refused'
  | 'timeout'
  | 'unreachable'
  | 'tls_certificate'
  | 'tls_mismatch'
  | 'starttls_unsupported'
  | 'auth_failed'
  | 'auth_unsupported'
  | 'auth_plaintext'
  | 'sender_rejected'
  | 'recipient_rejected'
  | 'message_rejected'
  | 'temporary'
  | 'not_smtp'
  | 'protocol'
  | 'connection_lost';

/** Outcome of one mail. A failed mail is a successful API call (the invitation/link still exists). */
export type MailResult =
  | { status: 'sent'; to: string; at: string; messageId: string; reply: string }
  | {
      status: 'failed';
      to: string;
      at: string;
      error: { code: MailErrorCode; stage: string; message: string; smtpCode: number | null };
    };

export interface MailLogEntry {
  id: number;
  kind: 'invite' | 'reset' | 'test';
  recipient: string;
  status: 'sent' | 'failed';
  error: string | null;
  createdAt: string;
  createdBy: UserRef | null;
}

/** `GET`/`PUT /api/admin/mail`. */
export interface MailSettingsResponse {
  smtp: SmtpSettings;
  /** `environment`: configured by SP_SMTP_* – read-only in the UI. */
  source: 'settings' | 'environment';
  updatedAt: string | null;
  updatedBy: UserRef | null;
  status: MailStatus;
  lastTest: { at: string; ok: boolean; message: string } | null;
  /** The newest 20 mails. */
  recent: MailLogEntry[];
}

/** E-mail status of an invitation (from the mail log). */
export interface InviteMailInfo {
  sentAt: string | null;
  sentCount: number;
  lastStatus: 'sent' | 'failed';
  lastAttemptAt: string;
  lastError: string | null;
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
  /** Default font of the organisation; null = built-in (Archivo). Absent on older servers. */
  fontFamily?: FontFamilyName | null;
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
    fontFamily?: FontFamilyName;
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
  /** Server limits; absent on older servers (then treat uploads as off). */
  limits?: ServerLimits;
  /** Passkey login available on this server; absent on older servers (= off). */
  passkeys?: PasskeyAuthState;
  /** AI connection (MCP/OAuth) available on this server; absent on older servers (= off). */
  mcp?: McpAuthState;
}

/** `AuthState.limits`. */
export interface ServerLimits {
  /** Largest file an upload may have, in bytes; 0 = uploads are off on this server. */
  attachmentMaxBytes: number;
}

/** Response of login, registration, setup and password reset (the cookie is set too). */
export interface AuthSession {
  user: User;
  csrfToken: string;
}

// ── Passkeys (WebAuthn) ──────────────────────────────────────────────────────

/** `AuthState.passkeys`. */
export interface PasskeyAuthState {
  /** The server has a public URL (SP_PUBLIC_URL) and passkeys are not switched off. */
  enabled: boolean;
}

/** A registered passkey (`GET /api/me/passkeys`). */
export interface Passkey {
  id: number;
  /** 1–100 characters; defaults to the password manager's name or "Passkey". */
  name: string;
  /** base64url credential ID (for the WebAuthn Signal API). */
  credentialId: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** May be synced between devices (backup eligible). */
  backupEligible: boolean;
  /** Is currently synced (backed up), e.g. in iCloud Keychain or Google Password Manager. */
  synced: boolean;
  /** Transport hints like `internal`, `hybrid`, `usb`. */
  transports: string[];
  /** Authenticator model (hex) or null. */
  aaguid: string | null;
}

/** `GET /api/me/passkeys`. */
export interface PasskeyList {
  passkeys: Passkey[];
  /** Adding passkeys and passkey login are possible on this server. */
  enabled: boolean;
  /** WebAuthn RP ID (null when disabled). */
  rpId: string | null;
  /** base64url WebAuthn user handle of the person; null until the first passkey is set up. */
  userHandle: string | null;
  /** The login is older than 10 minutes: adding a passkey needs the current password. */
  reauthRequired: boolean;
  /** Maximum number of passkeys per person. */
  max: number;
}

/** Extra field `passkey` of 401/422 answers of the passkey endpoints. */
export type PasskeyErrorReason = 'challenge_invalid' | 'unknown_credential' | 'duplicate' | 'malformed' | 'rejected';

// ── AI connection (MCP / OAuth) ──────────────────────────────────────────────

/** `AuthState.mcp`. */
export interface McpAuthState {
  /** The server has a public URL (SP_PUBLIC_URL) and MCP is not switched off (SP_MCP_ENABLED=0). */
  enabled: boolean;
}

/** What an AI app may do: read sessions, or read and create/edit them (write includes read). */
export type McpScope = 'sessions:read' | 'sessions:write';

/** How an OAuth client identified itself: metadata document URL (CIMD) or dynamic registration (DCR). */
export type OAuthClientRegistration = 'cimd' | 'dcr';

/** A connected AI app (OAuth grant) in `GET /api/me/mcp`. */
export interface McpConnection {
  id: number;
  /** Verified label (e.g. "Claude (Anthropic)") or the name the app gave itself. */
  name: string;
  /** Host of the client ID (CIMD) or of the redirect address (DCR); may be empty. */
  clientHost: string;
  registration: OAuthClientRegistration;
  /** The app is one of the known clients (Claude, ChatGPT …). */
  verified: boolean;
  scopes: McpScope[];
  createdAt: string;
  lastUsedAt: string | null;
}

/** A personal access token (PAT) in `GET /api/me/mcp`. The secret is only returned once, on creation. */
export interface McpToken {
  id: number;
  name: string;
  /** Start of the token, e.g. `sp_pat_Ab3x`, to recognise it. */
  hint: string;
  scopes: McpScope[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

/** Limits of `GET /api/me/mcp` (absent on servers that do not send them). */
export interface McpLimits {
  /** Active tokens per person. */
  maxTokens: number;
  /** Allowed `expiresInDays` values. */
  expiresInDays: number[];
  defaultExpiresInDays: number;
}

/** `GET /api/me/mcp`. */
export interface McpOverview {
  enabled: boolean;
  /** The MCP endpoint to enter in the AI app, e.g. `https://sessionplan.example.org/api/mcp`. */
  serverUrl: string;
  scopes: McpScope[];
  connections: McpConnection[];
  tokens: McpToken[];
  limits?: McpLimits;
  /** The login is older than 10 minutes: creating a token needs `currentPassword`. */
  reauthRequired?: boolean;
}

/** `POST /api/me/mcp/tokens` input. */
export interface McpTokenInput {
  /** 1–100 characters. */
  name: string;
  scopes: McpScope[];
  /** One of {@link McpLimits.expiresInDays} (30, 90, 180, 365). */
  expiresInDays: number;
  /** Needed when the login is older than 10 minutes ({@link McpOverview.reauthRequired}). */
  currentPassword?: string;
}

/** `POST /api/me/mcp/tokens` (201). */
export interface McpTokenCreated {
  token: McpToken;
  /** `sp_pat_…` – shown once, never retrievable again. */
  secret: string;
}

/** `GET /api/oauth/consent?<authorization request>` – what the consent page shows. */
export interface OAuthConsentInfo {
  client: {
    /** CIMD URL or `dcr_…`. */
    clientId: string;
    /** Name the app gave itself (not verified). */
    name: string;
    host: string;
    registration: OAuthClientRegistration;
    verified: boolean;
    /** Checked name of a known app (e.g. "Claude (Anthropic)"), else null. */
    verifiedLabel: string | null;
  };
  redirect: {
    uri: string;
    host: string;
    /** Goes to a program on this device (localhost, 127.0.0.1, [::1]). */
    loopback: boolean;
  };
  /** All scopes in fixed order; `requested` = the app asked for it (only those can be granted). */
  scopes: { scope: McpScope; requested: boolean }[];
  resource: string;
  user: { id: number; name: string; email: string };
  /** The login is older than 10 minutes: allowing needs `currentPassword`. */
  reauthRequired?: boolean;
}

/** `POST /api/oauth/consent` input. */
export interface OAuthConsentInput {
  /** Raw query string of `/oauth/authorize` (without `?`). */
  query: string;
  decision: 'allow' | 'deny';
  /** Granted scopes (only for `allow`). */
  scopes?: McpScope[];
  /** Needed for `allow` when the login is older than 10 minutes ({@link OAuthConsentInfo.reauthRequired}). */
  currentPassword?: string;
}
