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
  /**
   * The latest restore of a saved version (`edit`/`owner` only; null for
   * `view`, absent on older servers): lets other planners tell a restore
   * from an ordinary change. See "Verlauf und Versionen" in docs/API.md.
   */
  lastRestore?: LastRestore | null;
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
 * owner first, then the shares. `email` only for the owner (who sees the
 * addresses under „Freigaben“ anyway). `permission` only for callers who may
 * edit (owner or edit share); people with view access get none.
 */
export interface SessionMember {
  id: number;
  name: string;
  /** See {@link AvatarUrl}; absent on older servers (= no picture). */
  avatarUrl?: AvatarUrl;
  permission?: SessionPermission;
  /** Only for the owner: tells accounts with the same name apart. */
  email?: string;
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
 * need. Notes are "", persons is [], group and breakout titles are "", no
 * fields (also no „Material“), teams or descriptions.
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
  /** Optional server features; absent on older servers (= none). */
  features?: ServerFeatures;
}

/** `AuthState.features`. */
export interface ServerFeatures {
  /** Activity log and saved versions per session ("Verlauf und Versionen"). */
  history?: boolean;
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

// ── Activity log and saved versions ("Verlauf und Versionen") ────────────────

/** How a change was made: in the app, through an AI connection (MCP) or by the server itself. */
export type HistoryVia = 'web' | 'mcp' | 'system';

/**
 * The AI app of an MCP change: an OAuth app with its name, or a personal
 * access token. Only the token's owner sees its name; everyone else gets
 * `name: null` ("über ein Zugriffstoken").
 */
export type HistoryApp = { kind: 'oauth' | 'token'; name: string | null } | null;

/** Who made the changes of an activity entry. */
export interface ActivityActor {
  /** Filter key and `?actor=` value: `u:<id>` (app), `u:<id>:g:<n>` (per AI app) or `deleted`. */
  key: string;
  /** Null: the account was deleted. */
  user: UserRef | null;
  via: HistoryVia;
  app: HistoryApp;
}

export type ActivityKind = 'edit' | 'live' | 'share' | 'version' | 'session';

/** Item kinds named by item changes. */
export type ActivityItemType = 'block' | 'group' | 'breakout';

/** A day named by a change; present only when the plan had several days at the time. */
export interface ActivityDayRef {
  id: string;
  /** 1-based position at the time. */
  index: number;
  title: string | null;
}

/** A version named by a change, a restore or a before-restore version. */
export interface VersionRef {
  id: number;
  name: string | null;
  kind: VersionKind;
  createdAt: string;
}

type ItemChange<Type extends string, Extra = object> = { type: Type; itemId: string; title: string } & Extra;

/**
 * One change of an activity entry or a compare (docs/API.md, "Änderungen").
 * The server records structure, never free text and never values of notes,
 * descriptions or own fields; titles and names are clipped snapshots.
 * `item.material`, `builtin.material`, `builtin.width` with `field: 'material'`
 * and `field.type` to `'text'` occur only in entries from before wave 6 (the
 * built-in „Material“ and the field type „Text (einzeilig)“ are gone); they
 * keep rendering. `builtin.converted` is the system entry of migration 14.
 */
export type KnownActivityChange =
  | { type: 'item.added' | 'item.removed'; itemId: string; itemType: ActivityItemType; title: string; parentTitle?: string | null; day?: ActivityDayRef | null }
  | ItemChange<'item.moved', { fromParentTitle: string | null; toParentTitle: string | null; toDay?: ActivityDayRef | null; toRoom?: number | null }>
  | ItemChange<'item.reordered'>
  | { type: 'item.title'; itemId: string; from: string; to: string }
  | ItemChange<'item.duration' | 'item.rooms', { from: number | null; to: number | null }>
  | ItemChange<'item.category' | 'item.startTime', { from: string | null; to: string | null }>
  | ItemChange<'item.notes' | 'item.material' | 'item.color' | 'item.roomNames' | 'item.roomPersons' | 'item.other'>
  | ItemChange<'item.persons', { added: string[]; removed: string[] }>
  | ItemChange<'item.sameInAllRooms' | 'item.durationLocked', { to: boolean }>
  | ItemChange<'item.type', { to: ActivityItemType }>
  | ItemChange<'item.field', { field: string; change: 'set' | 'changed' | 'cleared' }>
  | { type: 'session.title'; from: string; to: string }
  | { type: 'session.description'; day?: ActivityDayRef | null }
  | { type: 'session.date' | 'session.startTime'; from: string | null; to: string | null; day?: ActivityDayRef | null }
  | { type: 'session.targetDuration'; from: number | null; to: number | null; day?: ActivityDayRef | null }
  | { type: 'session.other' | 'session.created' | 'session.imported' | 'session.copied' }
  | { type: 'day.added' | 'day.removed' | 'day.moved'; day: ActivityDayRef | null }
  | { type: 'day.renamed'; from: string | null; to: string | null }
  | { type: 'category.added' | 'category.removed' | 'category.color'; name: string }
  | { type: 'category.renamed' | 'person.renamed' | 'team.renamed' | 'field.renamed'; from: string; to: string }
  | { type: 'category.defaultDuration'; name: string; from: number | null; to: number | null }
  /** `auto`: the server added or removed the person because its account gained or lost access (wave 6). */
  | { type: 'person.added' | 'person.removed'; name: string; auto?: boolean }
  | { type: 'person.color' | 'person.unlinked'; name: string }
  | { type: 'person.team'; name: string; from: string | null; to: string | null }
  | { type: 'person.linked'; name: string; account: string | null }
  /** A person without account was merged with an account (`POST …/persons/link`); `from`: names of the absorbed persons. */
  | { type: 'person.merged'; name: string; account: string | null; from: string[] }
  | { type: 'team.added' | 'team.removed' | 'team.color'; name: string }
  | { type: 'field.added' | 'field.removed' | 'field.width' | 'field.visibility' | 'field.moved'; name: string }
  | { type: 'field.type'; name: string; to: 'text' | 'longtext' | 'link' | 'file' }
  | { type: 'builtin.material'; to: boolean }
  | { type: 'builtin.width'; field: 'notes' | 'material' }
  | { type: 'builtin.converted'; field: 'material'; to: 'field' | 'notes'; name: string }
  | { type: 'layout.wide'; to: boolean }
  | { type: 'edit.bulk'; itemsFrom: number; itemsTo: number }
  | { type: 'share.added'; name: string | null; permission: SharePermission }
  | { type: 'share.changed'; name: string | null; from: SharePermission; to: SharePermission }
  | { type: 'share.removed'; name: string | null }
  | { type: 'owner.transferred'; name: string | null; reason?: 'user_deleted' }
  | { type: 'share.joined' | 'share.left' }
  | { type: 'link.public' | 'link.agenda' | 'link.edit'; action: 'enabled' | 'disabled' | 'renewed' }
  | { type: 'live.started' | 'live.stopped'; day?: ActivityDayRef | null }
  | { type: 'live.step'; how: 'jump' | 'next' | 'previous'; itemId: string | null; title: string | null }
  | { type: 'live.paused' | 'live.resumed' }
  | { type: 'live.extended'; ms: number }
  | { type: 'live.autoAdvance'; to: boolean }
  | { type: 'version.created' | 'version.restored' | 'version.deleted' | 'version.kept'; version: VersionRef }
  | { type: 'version.renamed'; version: VersionRef; from: string | null; to: string | null };

/** Change types of the vocabulary; clients show any other `type` as "Etwas geändert". */
export type ActivityChangeType = KnownActivityChange['type'];

/** A change as received: one of the known ones, or one a newer server added. */
export type ActivityChange = KnownActivityChange | { type: string; [key: string]: unknown };

/** One entry of the activity log: changes of one person (and app) of one kind, merged over a few minutes. */
export interface ActivityEntry {
  /** Rising per session; a merged entry keeps its id (and its place in the list). */
  id: number;
  kind: ActivityKind;
  actor: ActivityActor;
  /** First change of the entry. */
  startedAt: string;
  /** Latest change of the entry. */
  endedAt: string;
  /** At most 50, only those the reader may see. */
  changes: ActivityChange[];
  /** All visible changes (≥ changes.length). */
  changeCount: number;
}

/** `GET /api/sessions/{id}/activity`. */
export interface ActivityPage {
  /** Newest first (by id). */
  entries: ActivityEntry[];
  hasMore: boolean;
  /** `?before=` for the next page (also skips entries dropped by redaction); null at the end. */
  nextBefore: number | null;
  /** The oldest stored entry ("Aufgezeichnet seit …"); null when there is none. */
  since: string | null;
  /** Everyone in the log, for the filter (only without `?before=`). */
  actors?: ActivityActor[];
}

export type VersionKind = 'manual' | 'auto' | 'before_restore' | 'before_ai';

/** A saved state of a session (`GET /api/sessions/{id}/versions`). */
export interface SavedVersion extends VersionRef {
  /** When this state was saved (auto versions are made later, on the next day's first change). */
  contentAt: string;
  /** Null for automatic versions and deleted accounts. */
  createdBy: UserRef | null;
  via: HistoryVia;
  app: HistoryApp;
  /** `Session.version` of this state. */
  sessionVersion: number;
  title: string;
  date: string | null;
  stats: SessionStats;
  /** Uncompressed size; null for non-owners when restricted fields are involved (it would tell their length). */
  sizeBytes: number | null;
  /** `before_restore`: the version whose restore made this one (null when deleted since). */
  restoredFrom: VersionRef | null;
  /** The content equals the current state; absent when unknown (not told to non-owners of restricted sessions). */
  isCurrent?: boolean;
  /** What the caller may do with it (the server decides). */
  can: { restore: boolean; rename: boolean; keep: boolean; delete: boolean };
}

/** `GET /api/sessions/{id}/versions`. */
export interface VersionList {
  /** Newest first. */
  versions: SavedVersion[];
  hasMore: boolean;
}

/** `GET /api/sessions/{id}/versions/{vid}`: the version as this person may read it. */
export interface VersionDetail {
  version: SavedVersion;
  data: WorkshopData;
  /** Field definitions left out for this person (hidden then or now). */
  hiddenFieldCount: number;
}

/** `GET /api/sessions/{id}/versions/{vid}/compare`: what restoring would change (current → version). */
export interface VersionCompare {
  /** At most 200. */
  changes: ActivityChange[];
  changeCount: number;
  restore: { allowed: boolean; reason: 'visibility_owner_only' | null };
}

/** `POST /api/sessions/{id}/versions/{vid}/restore`. */
export interface RestoreResult {
  /** The session after the restore, as `GET /api/sessions/{id}`. */
  session: SessionDetail;
  /** The state before the restore (new, or the newest version when equal); the version itself when unchanged. */
  beforeRestore: SavedVersion;
  restored: SavedVersion;
  /** The content was the same already: nothing was written. */
  unchanged: boolean;
  /** Non-owners: restricted fields of the version that no longer exist (left out). */
  skippedFields: number;
}

/** `Session.lastRestore`: the latest restore, so that other planners recognise it. */
export interface LastRestore {
  /** The session version the restore produced. */
  sessionVersion: number;
  at: string;
  by: UserRef | null;
  via: HistoryVia;
  app: HistoryApp;
  /** Null when the version was deleted since. */
  version: VersionRef | null;
  /** The restore's commitId (an own restore whose response got lost). */
  commitId: string | null;
}
