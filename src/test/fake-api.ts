/**
 * createFakeApi — an in-memory stand-in for the PHP API (docs/API.md) for
 * component and hook tests. It answers `fetch('/api/…')` with real `Response`
 * objects, checks the CSRF / X-Requested-With headers, uses the documented
 * error shape `{ error, message, fields? }` and keeps state for people,
 * sessions (versions, 409 conflicts, commitId), shares, link tokens, prefs,
 * library, invites, reset links and the admin settings.
 *
 * Usage:
 *   const api = createFakeApi({ users: [{ name: 'Alex', password: 'geheim-passwort' }] });
 *   api.loginAs(1);                    // logged in from the start
 *   api.install();                     // vi.stubGlobal('fetch', …); undo with vi.unstubAllGlobals()
 *   render(<AuthProvider initialState={api.authState()}>…</AuthProvider>);
 *   api.fail({ method: 'PUT', path: /^\/sessions\//, status: 500 });   // inject faults
 *   expect(api.requests.at(-1)?.body).toEqual(…);
 *
 * Fake timers: answers are delivered in a microtask (or after `delayMs`
 * through `setTimeout`), so `vi.useFakeTimers()` works as long as promises
 * are flushed (e.g. `await vi.advanceTimersByTimeAsync(0)`).
 */
import { vi } from 'vitest';
import type {
  ActivityActor,
  ActivityChange,
  ActivityEntry,
  ActivityKind,
  ActivityPage,
  AdminUser,
  AuthState,
  HistoryApp,
  HistoryVia,
  LastRestore,
  SavedVersion,
  VersionKind,
  VersionRef,
  Branding,
  Invite,
  MailErrorCode,
  MailLogEntry,
  MailProblemCode,
  MailResult,
  MailSettingsResponse,
  McpConnection,
  McpScope,
  McpToken,
  OAuthClientRegistration,
  Passkey,
  Registration,
  Role,
  SessionDetail,
  SessionPermission,
  SessionSummary,
  SharePermission,
  SmtpSettings,
  User,
  UserPrefs,
} from '@/lib/api/types';
import {
  DEFAULT_BLOCK_TYPES,
  DEFAULT_BUILTIN_FIELDS,
  DEFAULT_TEXT_FIELD,
  MAX_FIELDS,
  type AttachmentRef,
  type FieldValue,
  type WorkshopData,
  type WorkshopItem,
} from '@/types/workshop';
import { upgradePlanData } from '@/lib/plan-upgrade';
import {
  PUBLIC_AUDIENCE,
  audienceForUser,
  countHiddenFields,
  getPlanFields,
  hasRestrictedFields,
  isFieldVisibleTo,
  mapPlanItems,
  normalizeFieldVisibility,
  redactPlanFields,
  visibilityViolation,
} from '@/lib/plan-fields';
import {
  PersonLinkError,
  addMemberPersons,
  withoutForeignMemberPersons,
  linkPersonToAccount,
  personAccount,
  pruneMemberPersons,
  readersChanged,
  withoutUnassignedAccountPersons,
} from '@/lib/personAccounts';

// ── Public types ─────────────────────────────────────────────────────────────

export interface FakeUserSeed {
  id?: number;
  name?: string;
  email?: string;
  role?: Role;
  isActive?: boolean;
  /** Default `passwort1234`. */
  password?: string;
  prefs?: UserPrefs | null;
  library?: Record<string, unknown> | null;
  /** Profile picture URL (`/api/users/{id}/avatar?v=…`); default none. */
  avatarUrl?: string | null;
}

export interface FakeUser extends User {
  password: string;
  prefs: UserPrefs | null;
  library: Record<string, unknown> | null;
  libraryUpdatedAt: string | null;
}

export interface FakeSessionSeed {
  id?: string;
  ownerId: number;
  /** Default: an empty plan titled "Neue Session". */
  data?: WorkshopData;
  version?: number;
  publicToken?: string | null;
  /** Ablauf-Link token (`/a/:token`). */
  agendaToken?: string | null;
  editToken?: string | null;
  commitId?: string | null;
  updatedAt?: string;
  updatedBy?: number | null;
  /** `{ [userId]: 'view' | 'edit' }` */
  shares?: Record<number, SharePermission>;
  /** Favourite/archive marks per person (`session_user_prefs`): `{ [userId]: { favoriteAt?, archivedAt? } }`. */
  prefs?: Record<number, { favoriteAt?: string | null; archivedAt?: string | null }>;
}

export interface FakeSession {
  id: string;
  ownerId: number;
  data: WorkshopData;
  version: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: number | null;
  publicToken: string | null;
  agendaToken: string | null;
  editToken: string | null;
  commitId: string | null;
  shares: Map<number, { permission: SharePermission; createdAt: string }>;
  /** Favourite/archive marks per person; an entry exists only while one of them is set. */
  prefs: Map<number, { favoriteAt: string | null; archivedAt: string | null }>;
  /** Shared Live Mode state (`session_live`); version 0 = never written. */
  live: FakeLive;
  /**
   * `sessions.removed_hidden_values`: restricted values (and values without a
   * field) of items a save removed, by item id, so that undo gets them back.
   */
  removedHidden: Map<string, Record<string, FieldValue>>;
  /** Saved versions (`session_versions`), oldest first. */
  versions: FakeVersion[];
  /** Activity log (`session_activity`), oldest first. */
  activity: FakeActivity[];
  /** `sessions.last_restore`; `SessionDetail.lastRestore` for editors. */
  lastRestore: { sessionVersion: number; at: string; by: number; versionId: number; commitId: string | null } | null;
}

/** The AI app of an MCP change as stored (the token name is hidden from others when read). */
export interface FakeHistoryApp {
  kind: 'oauth' | 'token';
  name: string | null;
}

/** A saved version of a fake session (full, unredacted data). */
export interface FakeVersion {
  id: number;
  kind: VersionKind;
  name: string | null;
  data: WorkshopData;
  createdAt: string;
  contentAt: string;
  /** Null for automatic versions. */
  createdBy: number | null;
  via: HistoryVia;
  app: FakeHistoryApp | null;
  sessionVersion: number;
  restoredFrom: number | null;
}

/** A change as stored: `_fieldId`/`_restricted` let reads drop changes of fields the reader cannot see. */
export type FakeActivityChange = ActivityChange & { _fieldId?: string; _restricted?: boolean };

/** An activity entry of a fake session. */
export interface FakeActivity {
  id: number;
  kind: ActivityKind;
  /** Null: deleted account. */
  actorId: number | null;
  actorKey: string;
  via: HistoryVia;
  app: FakeHistoryApp | null;
  startedAt: string;
  endedAt: string;
  changes: FakeActivityChange[];
  /** Further changes counted but not listed (`changeCount` beyond `changes`). */
  extraCount?: number;
}

/** Seed of {@link FakeApi.addActivity}. */
export interface FakeActivitySeed {
  /** Default the owner; null = a deleted account. */
  actorId?: number | null;
  actorKey?: string;
  kind?: ActivityKind;
  via?: HistoryVia;
  app?: FakeHistoryApp | null;
  startedAt?: string;
  endedAt?: string;
  changes: FakeActivityChange[];
  extraCount?: number;
  /** Merge into the newest entry of the same person and kind (like the server's merge window). */
  coalesce?: boolean;
}

/** `session_live` of a fake session. */
export interface FakeLive {
  version: number;
  updatedAt: string | null;
  updatedBy: number | null;
  state: unknown | null;
}

export interface FakeInvite extends Omit<Invite, 'createdBy' | 'usedBy'> {
  token: string;
  createdById: number;
  usedById: number | null;
}

/** One mail the fake API "sent" (or failed to send). */
export interface FakeSentMail {
  kind: 'invite' | 'reset' | 'test';
  to: string;
  status: 'sent' | 'failed';
  /** Invitation or reset token in the mailed link. */
  token?: string;
}

/** E-mail sending state of the fake API (`/admin/mail`, docs/API.md "E-Mail-Versand (SMTP)"). */
export interface FakeMailState {
  settings: SmtpSettings;
  /** `environment` = SP_SMTP_* (read-only, PUT answers 409 mail_locked). */
  source: 'settings' | 'environment';
  /** SP_MAIL_ENABLED=0. */
  disabledByServer: boolean;
  /** Links possible (SP_PUBLIC_URL). */
  linksAvailable: boolean;
  /** The stored password is unreadable (key lost). */
  passwordUnreadable: boolean;
  /** Last password received by PUT (to check write-only handling). */
  lastPassword: string | null;
  updatedAt: string | null;
  updatedById: number | null;
  /** The next mail fails with this code (then reset). */
  failNext: MailErrorCode | null;
  sent: FakeSentMail[];
  log: MailLogEntry[];
}

export interface FakeApiOptions {
  users?: FakeUserSeed[];
  sessions?: FakeSessionSeed[];
  registration?: Partial<Registration>;
  branding?: Partial<Branding>;
  /** Value of `SP_SETUP_TOKEN`; null/omitted = no token needed. */
  setupToken?: string | null;
  /** Failed login attempts before 429 (default 10, like the server). */
  loginAttemptLimit?: number;
  /** `limits.attachmentMaxBytes` of the auth state and the upload check (default 10 MiB, 0 = uploads off). */
  attachmentMaxBytes?: number;
  /** `passkeys.enabled` of the auth state (default false, like a server without SP_PUBLIC_URL). */
  passkeysEnabled?: boolean;
  /** `mcp.enabled` of the auth state (default false, like a server without SP_PUBLIC_URL); MCP routes 404 when off. */
  mcpEnabled?: boolean;
  /**
   * E-mail sending: `off` = not configured (default), `ready` = configured
   * and ready, `locked` = configured by the server environment (read-only).
   */
  mail?: 'off' | 'ready' | 'locked';
}

/** A stored passkey of the fake API (`Passkey` plus owner and user handle). */
export interface FakePasskey extends Passkey {
  userId: number;
}

/** A stored attachment of a fake session (`content` is what a download returns). */
/** A connected AI app (OAuth grant) of the fake API. */
export interface FakeMcpConnection extends McpConnection {
  userId: number;
}

/** A personal access token of the fake API, with the secret it was created with. */
export interface FakeMcpToken extends McpToken {
  userId: number;
  secret: string;
}

/** An OAuth client the consent route knows (CIMD document or DCR registration). */
export interface FakeOAuthClient {
  clientId: string;
  /** Name the app gave itself. */
  name: string;
  registration: OAuthClientRegistration;
  /** Checked name (e.g. "Claude (Anthropic)") or null for unverified apps. */
  verifiedLabel: string | null;
  /** Registered redirect addresses; loopback ones match any port. */
  redirectUris: string[];
  /** The metadata document cannot be fetched right now (503 `client_metadata_unavailable`). Mutable. */
  unavailable: boolean;
}

/** An authorization code issued by `POST /oauth/consent`. */
export interface FakeOAuthCode {
  code: string;
  clientId: string;
  userId: number;
  scopes: McpScope[];
  redirectUri: string;
}

export interface FakeAttachment extends AttachmentRef {
  createdAt: string;
  createdBy: number | null;
  content: string;
}

export interface RecordedRequest {
  method: string;
  /** Path after `/api`, without the query string, e.g. `/sessions/abc`. */
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: unknown;
}

export interface FaultSpec {
  method?: string;
  /** Exact path after `/api` or a RegExp tested against it. */
  path: string | RegExp;
  /** How many matching requests are affected (default 1). */
  times?: number;
  /** Answer with this HTTP error instead of handling the request. */
  status?: number;
  /** Error code (default derived from `status`). */
  code?: string;
  message?: string;
  fields?: Record<string, string>;
  /** Sets `Retry-After` (seconds). */
  retryAfterSeconds?: number;
  /**
   * Network failure: `'before'` = the request never reaches the server;
   * `'after'` = the server applies it but the response is lost.
   */
  network?: 'before' | 'after';
  /** Delay the answer (real or error) by this many ms. */
  delayMs?: number;
}

export type FakeRouteHandler = (request: RecordedRequest, params: Record<string, string>) => Response | Promise<Response>;

export interface FakeApi {
  /** The fetch implementation; {@link install} stubs it globally. */
  fetch: typeof fetch;
  /** `vi.stubGlobal('fetch', api.fetch)`; restore with `vi.unstubAllGlobals()`. */
  install(): void;
  /** Every `/api` request in order. */
  requests: RecordedRequest[];
  /** Requests matching method and path (exact string or RegExp). */
  requestsTo(method: string, path: string | RegExp): RecordedRequest[];
  users: Map<number, FakeUser>;
  sessions: Map<string, FakeSession>;
  invites: FakeInvite[];
  /** E-mail settings, sent mails and the mail log. */
  mail: FakeMailState;
  /** Reset tokens → user id. */
  resetTokens: Map<string, { userId: number; expiresAt: string; usedAt: string | null }>;
  registration: Registration;
  branding: Branding;
  setupToken: string | null;
  /** Logged-in person (cookie), or null. */
  currentUserId: number | null;
  /** CSRF token of the current login. */
  csrfToken: string | null;
  addUser(seed?: FakeUserSeed): FakeUser;
  /** Sets a person's profile picture (a new versioned URL when omitted, null removes it); returns it. */
  setAvatar(userId: number, avatarUrl?: string | null): string | null;
  addSession(seed: FakeSessionSeed): FakeSession;
  /** Starts a login (as if the cookie were set) and returns the CSRF token. */
  loginAs(userId: number): string;
  /** Ends the current login (as if the cookie expired). */
  logout(): void;
  /** The `GET /api/auth/state` answer for the current state (e.g. for `AuthProvider initialState`). */
  authState(): AuthState;
  /** Session detail as the given person would see it. */
  sessionDetail(id: string, userId: number): SessionDetail;
  /** Change a session as another person would (bumps the version). */
  editSessionAs(id: string, userId: number, data: WorkshopData, commitId?: string | null): FakeSession;
  /** Write the shared live state as another person would (bumps the live version only). */
  setLiveAs(id: string, userId: number | null, state: unknown | null): FakeLive;
  /** `auth/state.features.history`; the history routes answer 404 when false (older server). Mutable, default true. */
  historyEnabled: boolean;
  /** Stores a version of a session (default: a manual one of its current data by the owner). */
  addVersion(sessionId: string, seed?: Partial<Omit<FakeVersion, 'id'>>): FakeVersion;
  /** Stores an activity entry (`changes` may carry `_fieldId`/`_restricted` for redaction). */
  addActivity(sessionId: string, seed: FakeActivitySeed): FakeActivity;
  /** Restores a version as another person would (same rules as the route); returns the session. */
  restoreAs(sessionId: string, userId: number, versionId: number, commitId?: string | null): FakeSession;
  /** The versions of a session, oldest first. */
  versionsOf(sessionId: string): FakeVersion[];
  /** Server clock minus `Date.now()` in ms, for `serverTime` (default 0). Mutable. */
  serverClockOffsetMs: number;
  /** Queue a fault for matching requests. */
  fail(spec: FaultSpec): void;
  /** Override or add a route; checked before the built-in ones. */
  on(method: string, pattern: RegExp, handler: FakeRouteHandler): void;
  /** Attachments per session ID. */
  attachments: Map<string, FakeAttachment[]>;
  /** Largest upload in bytes (`limits.attachmentMaxBytes`); 0 = uploads off. Mutable. */
  attachmentMaxBytes: number;
  /** Stores an attachment for a session as if it had been uploaded; returns its reference. */
  addAttachment(sessionId: string, seed: { name: string; size?: number; mime?: string; attachmentId?: string; content?: string }): AttachmentRef;
  /** Passkey login/registration available (`auth/state.passkeys.enabled`). Mutable. */
  passkeysEnabled: boolean;
  /** Stored passkeys of all people. */
  passkeys: FakePasskey[];
  /** `reauthRequired` of `GET /me/passkeys`: adding needs the current password. Mutable. */
  passkeyReauthRequired: boolean;
  /** Stores a passkey for a person as if it had been registered. */
  addPasskey(userId: number, seed?: Partial<Passkey>): FakePasskey;
  /** AI connection available (`auth/state.mcp.enabled`); the MCP routes answer 404 when false. Mutable. */
  mcpEnabled: boolean;
  /** `serverUrl` of `GET /me/mcp` (default `http://localhost/api/mcp`); its origin is the issuer (`iss`). Mutable. */
  mcpServerUrl: string;
  /**
   * The login is older than 10 minutes (`reauthRequired` of `GET /me/mcp` and
   * `GET /oauth/consent`): creating a token and allowing an app need the current password. Mutable.
   */
  mcpReauthRequired: boolean;
  /** Connected apps (OAuth grants) of all people, oldest first. */
  mcpConnections: FakeMcpConnection[];
  /** Personal access tokens of all people, oldest first. */
  mcpTokens: FakeMcpToken[];
  /** OAuth clients known to the consent route, by client ID. */
  oauthClients: Map<string, FakeOAuthClient>;
  /** Codes issued by `POST /oauth/consent` (allow). */
  oauthCodes: FakeOAuthCode[];
  /** Stores a connected app for a person as if it had completed the OAuth flow. */
  addMcpConnection(userId: number, seed?: Partial<McpConnection>): FakeMcpConnection;
  /** Stores a personal access token for a person as if it had been created. */
  addMcpToken(userId: number, seed?: Partial<McpToken> & { secret?: string }): FakeMcpToken;
  /** Registers an OAuth client for the consent route (defaults: unverified DCR client). */
  addOAuthClient(seed: Partial<FakeOAuthClient> & Pick<FakeOAuthClient, 'clientId' | 'redirectUris'>): FakeOAuthClient;
}

// ── Fixtures ─────────────────────────────────────────────────────────────────

const FIXED_NOW = '2026-12-14T10:00:00Z';
let userCounter = 0;
let sessionCounter = 0;

/** A `User` as the API returns it. */
export const makeUser = (overrides: Partial<User> = {}): User => {
  userCounter += 1;
  return {
    id: userCounter,
    name: `Person ${userCounter}`,
    email: `person${userCounter}@example.org`,
    role: 'user',
    isActive: true,
    createdAt: FIXED_NOW,
    lastLoginAt: null,
    ...overrides,
  };
};

/** A `SessionSummary` as `GET /api/sessions` returns it. */
export const makeSessionSummary = (overrides: Partial<SessionSummary> = {}): SessionSummary => {
  sessionCounter += 1;
  return {
    id: `sess${String(sessionCounter).padStart(8, '0')}`,
    title: `Session ${sessionCounter}`,
    permission: 'owner',
    owner: { id: 1, name: 'Person 1' },
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    updatedBy: { id: 1, name: 'Person 1' },
    version: 1,
    date: null,
    itemCount: 0,
    totalDuration: 0,
    dayCount: null,
    isPublic: false,
    hasEditLink: false,
    shareCount: 0,
    ...overrides,
  };
};

/** The plan the server stores for a session created without `data` (the default categories, like `empty_session_data()`). */
export const emptySessionData = (title = 'Neue Session'): WorkshopData => ({
  version: '1.0',
  workshop: { title, description: '', date: null, startTime: null, lastModified: FIXED_NOW },
  blockTypes: DEFAULT_BLOCK_TYPES.map((type) => ({ ...type })),
  persons: [],
  items: [],
} as unknown as WorkshopData);

/**
 * What `POST /api/sessions` without `data` stores (`new_session_data()`): the
 * empty plan plus the default text fields of a new session („Notizen“ and
 * „Regie“, each half width; the server always uses the German name).
 */
export const newSessionData = (title = 'Neue Session'): WorkshopData => ({
  ...emptySessionData(title),
  fields: [{ ...DEFAULT_TEXT_FIELD }],
  builtinFields: structuredClone(DEFAULT_BUILTIN_FIELDS),
});

/** A `SessionDetail` (summary + data + tokens + commitId). */
export const makeSessionDetail = (overrides: Partial<SessionDetail> = {}): SessionDetail => {
  const summary = makeSessionSummary(overrides);
  return {
    ...summary,
    data: emptySessionData(summary.title),
    publicToken: null,
    editToken: null,
    commitId: null,
    ...overrides,
  };
};

/**
 * What `GET /api/agenda/{token}` serves: a mirror of the allowlist
 * session_agenda_data() in api/_lib/agenda.php (test-only; the PHP is the
 * contract). Block titles, durations, used categories, days, rooms and what
 * the times need; notes "", persons [], no fields, teams or
 * descriptions; group and breakout titles "" and without colour.
 */
export const toAgendaData = (data: WorkshopData): WorkshopData => {
  const used = new Set<string>();
  const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);
  const item = (raw: unknown, depth: number): Record<string, unknown> | null => {
    if (!isPlainObject(raw) || depth >= 32) return null;
    const type = raw.type === 'group' || raw.type === 'breakout' ? raw.type : 'block';
    const container = type !== 'block';
    const blockTypeId = !container && typeof raw.blockTypeId === 'string' ? raw.blockTypeId : null;
    if (blockTypeId !== null) used.add(blockTypeId);
    const out: Record<string, unknown> = {
      id: str(raw.id),
      type,
      title: container ? '' : str(raw.title),
      blockTypeId,
      duration: typeof raw.duration === 'number' && Number.isFinite(raw.duration) ? raw.duration : 0,
      notes: '',
    };
    for (const key of ['durationLocked', 'parallel', 'sameInAllBreakouts']) if (typeof raw[key] === 'boolean') out[key] = raw[key];
    for (const key of ['lanes', 'laneIndex']) if (Number.isInteger(raw[key])) out[key] = raw[key];
    if (typeof raw.fixedStartTime === 'string') out.fixedStartTime = raw.fixedStartTime;
    if (type === 'breakout' && isPlainObject(raw.laneNames)) {
      const names = Object.fromEntries(Object.entries(raw.laneNames).filter(([key, name]) => /^(0|[1-9][0-9]?)$/.test(key) && typeof name === 'string'));
      if (Object.keys(names).length > 0) out.laneNames = names;
    }
    if (Array.isArray(raw.children)) out.children = items(raw.children, depth + 1);
    return out;
  };
  const items = (list: unknown, depth = 0) =>
    (Array.isArray(list) ? list : []).map((entry) => item(entry, depth)).filter((entry): entry is Record<string, unknown> => entry !== null);

  const source = data as unknown as Record<string, unknown>;
  const workshop = isPlainObject(source.workshop) ? source.workshop : {};
  const out: Record<string, unknown> = {
    version: str(source.version, '1.0'),
    workshop: {
      title: str(workshop.title),
      description: '',
      date: typeof workshop.date === 'string' ? workshop.date : null,
      startTime: typeof workshop.startTime === 'string' ? workshop.startTime : null,
    },
    blockTypes: [],
    persons: [],
    items: items(source.items),
  };
  if (Array.isArray(source.days) && source.days.length > 1) {
    out.days = source.days.flatMap((day: unknown, index: number) => {
      const valid = isPlainObject(day) && typeof day.id === 'string';
      if (index === 0) return [{ id: valid ? day.id : 'day-1', ...(valid && typeof day.title === 'string' ? { title: day.title } : {}) }];
      if (!valid) return [];
      return [{
        id: day.id,
        ...(typeof day.title === 'string' ? { title: day.title } : {}),
        ...('date' in day ? { date: typeof day.date === 'string' ? day.date : null } : {}),
        ...('startTime' in day ? { startTime: typeof day.startTime === 'string' ? day.startTime : null } : {}),
        items: items(day.items),
      }];
    });
  }
  const seen = new Set<string>();
  out.blockTypes = (Array.isArray(source.blockTypes) ? source.blockTypes : []).flatMap((type: unknown) => {
    if (!isPlainObject(type) || typeof type.id !== 'string' || !used.has(type.id) || seen.has(type.id)) return [];
    seen.add(type.id);
    return [{ id: type.id, name: str(type.name), color: str(type.color, '#6B7280') }];
  });
  return out as unknown as WorkshopData;
};

// ── Implementation ───────────────────────────────────────────────────────────

const DEFAULT_BRANDING: Branding = { appName: 'Sessionplan', logoDataUrl: null, accentColor: null, loginMessage: '' };
const STATUS_CODES: Record<number, string> = {
  400: 'bad_request', 401: 'unauthenticated', 403: 'forbidden', 404: 'not_found', 405: 'method_not_allowed',
  409: 'conflict', 413: 'payload_too_large', 422: 'validation', 429: 'rate_limited', 500: 'server_error',
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
    readonly extra: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });

const errorResponse = (error: HttpError): Response =>
  json(
    error.status,
    { error: error.code, message: error.message, ...(error.fields ? { fields: error.fields } : {}), ...error.extra },
    error.headers,
  );

const validation = (fields: Record<string, string>, message = 'Bitte prüfe deine Eingaben.') =>
  new HttpError(422, 'validation', message, fields);
const notFound = (message = 'Nicht gefunden.') => new HttpError(404, 'not_found', message);
const forbidden = (message = 'Dafür fehlt dir die Berechtigung.') => new HttpError(403, 'forbidden', message);

const randomToken = () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let token = '';
  for (let i = 0; i < 43; i += 1) token += alphabet[Math.floor(Math.random() * alphabet.length)];
  return token;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const RANK: Record<SessionPermission | 'none', number> = { none: 0, view: 1, edit: 2, owner: 3 };

interface Route {
  method: string;
  pattern: RegExp;
  access: 'public' | 'user' | 'admin';
  handler: (request: RecordedRequest, params: string[]) => unknown | Promise<unknown>;
  status?: number;
}

const UNCONFIGURED_SMTP: SmtpSettings = {
  enabled: false, host: '', port: 587, encryption: 'starttls', username: '', passwordSet: false,
  fromAddress: '', fromName: '', replyTo: null,
};
const READY_SMTP: SmtpSettings = {
  enabled: true, host: 'smtp.example.org', port: 587, encryption: 'starttls', username: 'noreply@example.org',
  passwordSet: true, fromAddress: 'noreply@example.org', fromName: '', replyTo: null,
};

function fakeMailState(mode: 'off' | 'ready' | 'locked'): FakeMailState {
  return {
    settings: { ...(mode === 'off' ? UNCONFIGURED_SMTP : READY_SMTP) },
    source: mode === 'locked' ? 'environment' : 'settings',
    disabledByServer: false,
    linksAvailable: true,
    passwordUnreadable: false,
    lastPassword: null,
    updatedAt: mode === 'ready' ? FIXED_NOW : null,
    updatedById: null,
    failNext: null,
    sent: [],
    log: [],
  };
}

/** German texts of the fake mail errors (like api/_lib/smtp.php, shortened). */
const FAKE_MAIL_ERRORS: Partial<Record<MailErrorCode, string>> = {
  auth_failed: 'Anmeldung am Mailserver fehlgeschlagen: Benutzername oder Passwort falsch. Antwort: 535 5.7.8 bad credentials',
  recipient_rejected: 'Der Mailserver lehnt die Empfängeradresse ab. Antwort: 550 5.1.1 User unknown',
  timeout: 'Keine Verbindung zu smtp.example.org:587 (Zeitüberschreitung).',
  refused: 'Verbindung zu smtp.example.org:587 abgelehnt. Stimmen Host und Port?',
};

export function createFakeApi(options: FakeApiOptions = {}): FakeApi {
  let clock = Date.parse(FIXED_NOW);
  const now = () => {
    clock += 1000;
    return new Date(clock).toISOString().replace(/\.\d{3}Z$/, 'Z');
  };
  let nextUserId = 1;
  let nextInviteId = 1;
  let nextSessionNumber = 1;
  let nextVersionId = 1;
  let nextActivityId = 1;
  let failedLogins = 0;
  const loginAttemptLimit = options.loginAttemptLimit ?? 10;
  const faults: (FaultSpec & { remaining: number })[] = [];
  const customRoutes: { method: string; pattern: RegExp; handler: FakeRouteHandler }[] = [];

  const api = {
    requests: [] as RecordedRequest[],
    users: new Map<number, FakeUser>(),
    sessions: new Map<string, FakeSession>(),
    invites: [] as FakeInvite[],
    resetTokens: new Map<string, { userId: number; expiresAt: string; usedAt: string | null }>(),
    registration: { mode: 'invite', allowedDomains: [], ...options.registration } as Registration,
    branding: { ...DEFAULT_BRANDING, ...options.branding } as Branding,
    setupToken: options.setupToken ?? null,
    currentUserId: null as number | null,
    csrfToken: null as string | null,
    attachments: new Map<string, FakeAttachment[]>(),
    attachmentMaxBytes: options.attachmentMaxBytes ?? 10 * 1024 * 1024,
    passkeysEnabled: options.passkeysEnabled ?? false,
    passkeys: [] as FakePasskey[],
    passkeyReauthRequired: false,
    mcpEnabled: options.mcpEnabled ?? false,
    mcpServerUrl: 'http://localhost/api/mcp',
    mcpReauthRequired: false,
    mcpConnections: [] as FakeMcpConnection[],
    mcpTokens: [] as FakeMcpToken[],
    oauthClients: new Map<string, FakeOAuthClient>(),
    oauthCodes: [] as FakeOAuthCode[],
    mail: fakeMailState(options.mail ?? 'off'),
    historyEnabled: true,
  } as FakeApi;

  // ── State helpers ──────────────────────────────────────────────────────────

  // `avatarUrl` only when set, so tests that compare whole objects stay valid
  // (the real server always sends it, null without a picture).
  const avatarOf = (user: FakeUser) => (user.avatarUrl ? { avatarUrl: user.avatarUrl } : {});

  const publicUser = (user: FakeUser): User => ({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    ...avatarOf(user),
  });

  const adminUser = (user: FakeUser): AdminUser => ({
    ...publicUser(user),
    sessionCount: [...api.sessions.values()].filter((s) => s.ownerId === user.id).length,
    passkeyCount: api.passkeys.filter((p) => p.userId === user.id).length,
  });

  const ref = (userId: number | null) => {
    const user = userId !== null ? api.users.get(userId) : undefined;
    return user ? { id: user.id, name: user.name, ...avatarOf(user) } : null;
  };

  const permissionOf = (session: FakeSession, userId: number | null): SessionPermission | 'none' => {
    if (userId === null) return 'none';
    if (session.ownerId === userId) return 'owner';
    return session.shares.get(userId)?.permission ?? 'none';
  };

  const statsOf = (data: WorkshopData) => {
    const record = data as unknown as { items?: { duration?: number }[]; days?: { items?: { duration?: number }[] }[] };
    const lists = [record.items ?? [], ...(record.days ?? []).slice(1).map((day) => day.items ?? [])];
    const items = lists.flat();
    const days = record.days ?? [];
    return {
      itemCount: items.length,
      totalDuration: items.reduce((sum, item) => sum + (typeof item.duration === 'number' && item.duration > 0 ? item.duration : 0), 0),
      dayCount: days.length >= 2 ? days.length : null,
    };
  };

  const metaOf = (data: WorkshopData) => {
    const workshop = (data as unknown as { workshop?: { title?: unknown; date?: unknown } }).workshop;
    const title = typeof workshop?.title === 'string' && workshop.title.trim() !== '' ? workshop.title.trim().slice(0, 500) : 'Neue Session';
    const date = typeof workshop?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(workshop.date) ? workshop.date : null;
    return { title, date };
  };

  const summaryOf = (session: FakeSession, permission: SessionPermission): SessionSummary => ({
    id: session.id,
    title: metaOf(session.data).title,
    permission,
    owner: ref(session.ownerId)!,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    updatedBy: ref(session.updatedBy),
    version: session.version,
    date: metaOf(session.data).date,
    ...statsOf(session.data),
    isPublic: session.publicToken !== null,
    hasAgendaLink: session.agendaToken !== null,
    hasEditLink: session.editToken !== null,
    shareCount: session.shares.size,
    // Per person, like the server: the caller's own marks.
    favorite: (api.currentUserId !== null ? session.prefs.get(api.currentUserId)?.favoriteAt ?? null : null) !== null,
    archivedAt: api.currentUserId !== null ? session.prefs.get(api.currentUserId)?.archivedAt ?? null : null,
  });

  /** `serverTime`: the real (possibly fake-timer) clock plus the configured offset, with milliseconds. */
  const serverTime = () => new Date(Date.now() + api.serverClockOffsetMs).toISOString();
  const liveOf = (session: FakeSession) => ({
    version: session.live.version,
    updatedAt: session.live.updatedAt,
    updatedBy: ref(session.live.updatedBy),
    state: structuredClone(session.live.state),
  });
  const publicLiveOf = (session: FakeSession) => {
    const { updatedBy: _updatedBy, ...live } = liveOf(session);
    return live;
  };

  // ── Field visibility, like api/_lib/field_visibility.php ──
  /**
   * The plan as `readerId` may read it: the owner everything, everyone else without the fields hidden
   * from them. Like session_data_for_reader(), a stored plan in the old format is upgraded first.
   */
  const readableData = (session: FakeSession, readerId: number | null): WorkshopData =>
    readerId !== null && readerId === session.ownerId
      ? structuredClone(upgradePlanData(session.data))
      : redactPlanFields(structuredClone(upgradePlanData(session.data)), audienceForUser(session.data, readerId));
  const hiddenFieldCountFor = (session: FakeSession, readerId: number | null): number =>
    readerId !== null && readerId === session.ownerId ? 0 : countHiddenFields(session.data, audienceForUser(session.data, readerId));
  /** Who reads each field hidden from `readerId` (ids only), like hiddenFieldAudiences in session_detail_out(). */
  const hiddenAudiencesFor = (session: FakeSession, readerId: number | null) => {
    const audience = audienceForUser(session.data, readerId);
    return getPlanFields(session.data)
      .filter((field) => field.visibleTo !== undefined && !isFieldVisibleTo(field, audience))
      .map((field) => normalizeFieldVisibility(field.visibleTo));
  };
  /**
   * Merge-back for a writer who is not the owner (session_merge_hidden_fields):
   * hidden field definitions go back to their stored positions, hidden values
   * (and values without a field) back onto the items that still exist.
   */
  const mergeHiddenFields = (
    stored: WorkshopData,
    incoming: WorkshopData,
    userId: number,
    removed: Map<string, Record<string, FieldValue>> = new Map(),
  ): WorkshopData => {
    const audience = audienceForUser(stored, userId);
    const storedFields = getPlanFields(stored);
    const hiddenIds = new Set(storedFields.filter((field) => !isFieldVisibleTo(field, audience)).map((field) => field.id));
    const fields = getPlanFields(incoming).filter((field) => !hiddenIds.has(field.id));
    storedFields.forEach((field, index) => {
      if (hiddenIds.has(field.id)) fields.splice(Math.min(index, fields.length), 0, structuredClone(field));
    });
    const visibleIds = new Set(storedFields.map((field) => field.id).filter((id) => !hiddenIds.has(id)));
    const definedNow = new Set(fields.map((field) => field.id));
    const storedValues = new Map<string, Record<string, FieldValue>[]>();
    mapPlanItems(stored, (item) => {
      const restore = Object.fromEntries(Object.entries(item.fieldValues ?? {}).filter(([key]) => !visibleIds.has(key)));
      storedValues.set(item.id, [...(storedValues.get(item.id) ?? []), restore]);
      return item;
    });
    const seen = new Map<string, number>();
    const { fields: _fields, ...rest } = incoming;
    return mapPlanItems({ ...rest, ...(fields.length > 0 && { fields }) } as WorkshopData, (item: WorkshopItem) => {
      const values: Record<string, FieldValue> = Object.fromEntries(
        Object.entries(item.fieldValues ?? {}).filter(([key]) => !hiddenIds.has(key)),
      );
      const occurrence = (seen.get(item.id) ?? -1) + 1;
      seen.set(item.id, occurrence);
      // An item that a save removed and that comes back (undo) gets its remembered values.
      const restore = storedValues.has(item.id)
        ? storedValues.get(item.id)?.[occurrence] ?? {}
        : (occurrence === 0 && removed.get(item.id)) || {};
      for (const [key, value] of Object.entries(restore)) {
        if (!hiddenIds.has(key) && (definedNow.has(key) || key in values)) continue;
        values[key] = value;
      }
      const { fieldValues: _values, ...withoutValues } = item;
      return Object.keys(values).length > 0 ? { ...withoutValues, fieldValues: values } : withoutValues;
    });
  };

  /**
   * After a save (owner or not), like removed_hidden_values_after_write():
   * forget items that are back, remember the restricted values (and values
   * without a field) of removed items; nothing while nothing is restricted.
   */
  const rememberRemovedHidden = (session: FakeSession, stored: WorkshopData, result: WorkshopData) => {
    if (!hasRestrictedFields(result)) {
      session.removedHidden.clear();
      return;
    }
    const present = new Set<string>();
    mapPlanItems(result, (item) => {
      present.add(item.id);
      return item;
    });
    for (const id of [...session.removedHidden.keys()]) if (present.has(id)) session.removedHidden.delete(id);
    const fields = getPlanFields(stored);
    const restricted = new Set(fields.filter((field) => field.visibleTo !== undefined).map((field) => field.id));
    const open = new Set(fields.map((field) => field.id).filter((id) => !restricted.has(id)));
    const seen = new Set<string>();
    mapPlanItems(stored, (item) => {
      if (present.has(item.id) || seen.has(item.id)) return item;
      seen.add(item.id);
      const kept = Object.fromEntries(Object.entries(item.fieldValues ?? {}).filter(([key]) => !open.has(key)));
      if (Object.keys(kept).length > 0) session.removedHidden.set(item.id, structuredClone(kept));
      return item;
    });
  };

  const detailOf = (session: FakeSession, permission: SessionPermission, readerId: number | null = api.currentUserId): SessionDetail => ({
    ...summaryOf(session, permission),
    data: readableData(session, readerId),
    hiddenFieldCount: hiddenFieldCountFor(session, readerId),
    // Editors only: they may make changes the server would refuse for these fields.
    hiddenFieldAudiences: permission === 'edit' ? hiddenAudiencesFor(session, readerId) : [],
    publicToken: permission === 'owner' ? session.publicToken : null,
    agendaToken: permission === 'owner' ? session.agendaToken : null,
    editToken: permission === 'owner' ? session.editToken : null,
    commitId: session.commitId,
    live: liveOf(session),
    serverTime: serverTime(),
    // Editors only (session_last_restore_out), so that other planners recognise a restore.
    lastRestore: permission !== 'view' ? lastRestoreOut(session) : null,
  });

  // ── Persons for accounts with access (api/_lib/member_persons.php) ──
  let nextPersonNumber = 1;
  /** A new person id in the client's format (`<ms>-<9 chars>`), never one that is taken or referenced. */
  const newPersonId = (taken: ReadonlySet<string>): string => {
    let id: string;
    do id = `${Date.parse(FIXED_NOW)}-${(nextPersonNumber++).toString(36).padStart(9, '0')}`; while (taken.has(id));
    return id;
  };
  /** Active accounts with access (owner and shares): id → name, like session_access_accounts(). */
  const accessAccounts = (session: FakeSession): Map<number, string> => {
    const accounts = new Map<number, string>();
    for (const userId of [session.ownerId, ...session.shares.keys()]) {
      const user = api.users.get(userId);
      if (user?.isActive) accounts.set(user.id, user.name);
    }
    return accounts;
  };
  /**
   * Like member_persons_sync(): a person for every account of `gained` that
   * has access (unless one is linked to it), and without the unreferenced
   * persons of accounts of `lost` that have no access. Only `persons` changes;
   * version + 1, commitId null, `updatedAt`/`updatedBy` stay. Returns the
   * activity records (`auto: true`).
   */
  const syncMemberPersons = (session: FakeSession, gained: number[], lost: number[]): FakeActivityChange[] => {
    const access = accessAccounts(session);
    const ensure = gained.filter((userId) => access.has(userId)).map((userId) => ({ id: userId, name: access.get(userId)! }));
    const prune = lost.filter((userId) => !access.has(userId));
    if (ensure.length === 0 && prune.length === 0) return [];
    const pruned = pruneMemberPersons(upgraded(structuredClone(session.data)), prune);
    const { data, added } = addMemberPersons(pruned.data, ensure, newPersonId);
    if (pruned.removed.length === 0 && added.length === 0) return [];
    session.data = data;
    session.version += 1;
    session.commitId = null;
    return [
      ...pruned.removed.map((person): FakeActivityChange => ({ type: 'person.removed', name: person.name, auto: true })),
      ...added.map((person): FakeActivityChange => ({ type: 'person.added', name: person.name, auto: true })),
    ];
  };
  /** An entry of kind `share` (never merged), like activity_record(…, 'share', …) for access events. */
  const recordShareEntry = (session: FakeSession, actorId: number, changes: FakeActivityChange[], via: HistoryVia = 'web') => {
    const at = now();
    session.activity.push({
      id: nextActivityId++, kind: 'share', actorId, actorKey: `u:${actorId}`, via, app: null, startedAt: at, endedAt: at, changes,
    });
  };
  /**
   * A new session's data with its owner among the persons and without other accounts' unassigned
   * persons (session_data_with_owner_person()).
   */
  const withOwnerPerson = (data: WorkshopData, userId: number): WorkshopData => {
    const user = api.users.get(userId);
    const own = withoutForeignMemberPersons(data, userId);
    return user ? addMemberPersons(own, [{ id: user.id, name: user.name }], newPersonId).data : own;
  };

  const lastRestoreOut = (session: FakeSession): LastRestore | null => {
    const restore = session.lastRestore;
    if (!restore) return null;
    const version = session.versions.find((v) => v.id === restore.versionId);
    return {
      sessionVersion: restore.sessionVersion,
      at: restore.at,
      by: ref(restore.by),
      via: 'web',
      app: null,
      version: version ? { id: version.id, name: version.name, kind: version.kind, createdAt: version.createdAt } : null,
      commitId: restore.commitId,
    };
  };

  const sharesOf = (session: FakeSession) => ({
    shares: [...session.shares.entries()]
      .map(([userId, share]) => {
        const user = api.users.get(userId)!;
        return { user: { id: user.id, name: user.name, email: user.email, ...avatarOf(user) }, permission: share.permission, createdAt: share.createdAt };
      })
      .sort((a, b) => a.user.name.localeCompare(b.user.name)),
    publicToken: session.publicToken,
    agendaToken: session.agendaToken,
    editToken: session.editToken,
  });

  const requireSession = (id: string, userId: number, minimum: SessionPermission): [FakeSession, SessionPermission] => {
    const session = api.sessions.get(id);
    const permission = session ? permissionOf(session, userId) : 'none';
    if (!session || permission === 'none') throw notFound('Session nicht gefunden.');
    if (RANK[permission] < RANK[minimum]) {
      throw forbidden(minimum === 'owner' ? 'Das darf nur die Person, der die Session gehört.' : 'Du darfst diese Session nur ansehen.');
    }
    return [session, permission];
  };

  const validData = (value: unknown): WorkshopData => {
    if (!isPlainObject(value) || !Array.isArray(value.items)) {
      throw validation({ data: 'data muss ein Objekt mit einem Array items sein.' });
    }
    return structuredClone(value) as unknown as WorkshopData;
  };
  /** Like the server (plan_upgrade.php): old-format data (material, field type "text") is stored upgraded. */
  const upgraded = (data: WorkshopData, maxFields = MAX_FIELDS): WorkshopData => upgradePlanData(data, { maxFields });

  const validateAccount = (body: Record<string, unknown>, fields: ('name' | 'email' | 'password')[], exceptUserId?: number) => {
    const errors: Record<string, string> = {};
    if (fields.includes('name') && (typeof body.name !== 'string' || body.name.trim() === '')) errors.name = 'Bitte gib einen Namen an.';
    if (fields.includes('email')) {
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Bitte gib eine gültige E-Mail-Adresse an.';
      else if ([...api.users.values()].some((u) => u.email === email && u.id !== exceptUserId)) {
        errors.email = 'Diese E-Mail-Adresse ist bereits registriert.';
      }
    }
    if (fields.includes('password')) {
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 10 || password.length > 200) errors.password = 'Das Passwort muss 10 bis 200 Zeichen lang sein.';
    }
    if (Object.keys(errors).length > 0) throw validation(errors);
  };

  const startLogin = (userId: number) => {
    const user = api.users.get(userId)!;
    user.lastLoginAt = now();
    api.currentUserId = userId;
    api.csrfToken = randomToken();
    return { user: publicUser(user), csrfToken: api.csrfToken };
  };

  const authState = (): AuthState => {
    const user = api.currentUserId !== null ? api.users.get(api.currentUserId) ?? null : null;
    return {
      setupRequired: api.users.size === 0,
      setupTokenRequired: api.setupToken !== null,
      registration: structuredClone(api.registration),
      branding: structuredClone(api.branding),
      user: user ? publicUser(user) : null,
      csrfToken: user ? api.csrfToken : null,
      prefs: user?.prefs ? structuredClone(user.prefs) : null,
      limits: { attachmentMaxBytes: api.attachmentMaxBytes },
      passkeys: { enabled: api.passkeysEnabled },
      mcp: { enabled: api.mcpEnabled },
      features: { history: api.historyEnabled },
    };
  };

  const body = (request: RecordedRequest): Record<string, unknown> => (isPlainObject(request.body) ? request.body : {});
  const me = () => api.currentUserId!;

  // ── Routes ─────────────────────────────────────────────────────────────────

  const routes: Route[] = [];
  const route = (method: string, path: string, access: Route['access'], handler: Route['handler'], status?: number) => {
    const pattern = new RegExp(`^${path.replace(/\{[a-zA-Z]+\}/g, '([^/]+)')}$`);
    routes.push({ method, pattern, access, handler, status });
  };

  route('GET', '/auth/state', 'public', () => authState());
  route('POST', '/auth/setup', 'public', (req) => {
    if (api.users.size > 0) throw new HttpError(409, 'setup_done', 'Die Ersteinrichtung ist bereits abgeschlossen.');
    const b = body(req);
    if (api.setupToken !== null && b.setupToken !== api.setupToken) throw forbidden('Das Setup-Token ist falsch.');
    validateAccount(b, ['name', 'email', 'password']);
    const user = api.addUser({ name: String(b.name).trim(), email: String(b.email), password: String(b.password), role: 'admin' });
    return startLogin(user.id);
  });
  route('POST', '/auth/login', 'public', (req) => {
    const b = body(req);
    if (failedLogins >= loginAttemptLimit) {
      throw new HttpError(429, 'rate_limited', 'Zu viele Versuche. Bitte warte etwas.', undefined, {}, { 'Retry-After': '900' });
    }
    const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    const user = [...api.users.values()].find((u) => u.email === email);
    if (!user || !user.isActive || user.password !== b.password) {
      failedLogins += 1;
      throw new HttpError(401, 'unauthenticated', 'E-Mail oder Passwort ist falsch.');
    }
    failedLogins = 0;
    return startLogin(user.id);
  });
  route('POST', '/auth/logout', 'user', () => {
    api.logout();
    return { ok: true };
  });
  route('POST', '/auth/register', 'public', (req) => {
    const b = body(req);
    const token = typeof b.inviteToken === 'string' ? b.inviteToken : null;
    const invite = token ? api.invites.find((i) => i.token === token && !i.usedAt && i.expiresAt > now()) : undefined;
    if (token && !invite) throw validation({ inviteToken: 'Die Einladung ist ungültig oder abgelaufen.' });
    validateAccount(b, ['name', 'email', 'password']);
    const email = String(b.email).trim().toLowerCase();
    if (invite) {
      if (invite.email && invite.email !== email) throw validation({ email: 'Die Einladung gilt für eine andere E-Mail-Adresse.' });
    } else {
      if (api.registration.mode !== 'open') throw forbidden('Registrierung nur mit Einladung.');
      const domain = email.split('@')[1];
      if (api.registration.allowedDomains.length > 0 && !api.registration.allowedDomains.includes(domain)) {
        throw validation({ email: 'Diese E-Mail-Domain ist nicht zugelassen.' });
      }
    }
    const user = api.addUser({ name: String(b.name).trim(), email, password: String(b.password), role: invite?.role ?? 'user' });
    if (invite) {
      invite.usedAt = now();
      invite.usedById = user.id;
    }
    return startLogin(user.id);
  });
  route('GET', '/auth/invite/{token}', 'public', (_req, [token]) => {
    const invite = api.invites.find((i) => i.token === token && !i.usedAt && i.expiresAt > now());
    return { valid: !!invite, email: invite?.email ?? null, role: invite?.role ?? null };
  });
  route('GET', '/auth/reset/{token}', 'public', (_req, [token]) => {
    const reset = api.resetTokens.get(token);
    const valid = !!reset && !reset.usedAt && reset.expiresAt > now() && !!api.users.get(reset.userId)?.isActive;
    return { valid, email: valid ? api.users.get(reset!.userId)!.email : null };
  });
  route('POST', '/auth/reset', 'public', (req) => {
    const b = body(req);
    const reset = typeof b.token === 'string' ? api.resetTokens.get(b.token) : undefined;
    const errors: Record<string, string> = {};
    if (!reset || reset.usedAt || reset.expiresAt <= now()) errors.token = 'Der Link ist ungültig, abgelaufen oder wurde bereits verwendet.';
    const password = typeof b.password === 'string' ? b.password : '';
    if (password.length < 10 || password.length > 200) errors.password = 'Das Passwort muss 10 bis 200 Zeichen lang sein.';
    if (Object.keys(errors).length > 0) throw validation(errors);
    reset!.usedAt = now();
    api.users.get(reset!.userId)!.password = password;
    return startLogin(reset!.userId);
  });

  route('GET', '/me', 'user', () => {
    const user = api.users.get(me())!;
    return { user: publicUser(user), prefs: user.prefs };
  });
  route('PATCH', '/me', 'user', (req) => {
    const b = body(req);
    const user = api.users.get(me())!;
    validateAccount(b, [...(b.name !== undefined ? ['name' as const] : []), ...(b.email !== undefined ? ['email' as const] : [])], user.id);
    if (typeof b.name === 'string') user.name = b.name.trim();
    if (typeof b.email === 'string') user.email = b.email.trim().toLowerCase();
    return { user: publicUser(user) };
  });
  route('POST', '/me/password', 'user', (req) => {
    const b = body(req);
    const user = api.users.get(me())!;
    const errors: Record<string, string> = {};
    if (b.currentPassword !== user.password) errors.currentPassword = 'Das aktuelle Passwort ist falsch.';
    const next = typeof b.newPassword === 'string' ? b.newPassword : '';
    if (next.length < 10 || next.length > 200) errors.newPassword = 'Das Passwort muss 10 bis 200 Zeichen lang sein.';
    if (Object.keys(errors).length > 0) throw validation(errors);
    user.password = next;
    // Like the server: AI connections and access tokens of the person are revoked.
    api.mcpConnections = api.mcpConnections.filter((c) => c.userId !== user.id);
    api.mcpTokens = api.mcpTokens.filter((t) => t.userId !== user.id);
    return { ok: true };
  });
  route('PUT', '/me/prefs', 'user', (req) => {
    if (!isPlainObject(req.body)) throw new HttpError(400, 'bad_request', 'Der Body muss ein JSON-Objekt sein.');
    api.users.get(me())!.prefs = structuredClone(req.body) as unknown as UserPrefs;
    return { prefs: req.body };
  });
  route('GET', '/me/library', 'user', () => {
    const user = api.users.get(me())!;
    return { library: user.library, updatedAt: user.libraryUpdatedAt };
  });
  route('PUT', '/me/library', 'user', (req) => {
    const library = body(req).library;
    if (!isPlainObject(library)) throw validation({ library: 'library muss ein JSON-Objekt sein.' });
    const user = api.users.get(me())!;
    user.library = structuredClone(library);
    user.libraryUpdatedAt = now();
    return { updatedAt: user.libraryUpdatedAt };
  });
  route('GET', '/users', 'user', (req) => {
    const q = (req.query.get('q') ?? '').trim().toLowerCase();
    const users = [...api.users.values()]
      .filter((u) => u.isActive && u.id !== me() && (!q || u.name.toLowerCase().includes(q) || u.email.includes(q)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 20)
      .map((u) => ({ id: u.id, name: u.name, email: u.email, ...avatarOf(u) }));
    return { users };
  });

  route('GET', '/sessions', 'user', () => ({
    sessions: [...api.sessions.values()]
      .filter((s) => permissionOf(s, me()) !== 'none')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((s) => summaryOf(s, permissionOf(s, me()) as SessionPermission)),
  }));
  route('POST', '/sessions', 'user', (req) => {
    const b = body(req);
    if (b.origin !== undefined && b.origin !== null && !['new', 'import', 'copy'].includes(b.origin as string)) {
      throw validation({ origin: 'origin muss "new", "import" oder "copy" sein.' });
    }
    // Like the server: the owner stands among the persons from the start (member_persons.php).
    const data = withOwnerPerson(b.data === undefined || b.data === null ? newSessionData() : upgraded(validData(b.data)), me());
    const copies = b.attachmentsFrom === undefined ? [] : attachmentsToCopy(b.attachmentsFrom, data);
    const session = api.addSession({ ownerId: me(), data, updatedBy: me() });
    if (copies.length > 0) api.attachments.set(session.id, copies);
    // Like the server: the activity log starts with session.created / .imported / .copied.
    const origin = typeof b.origin === 'string' ? b.origin : b.attachmentsFrom !== undefined ? 'copy' : 'new';
    const at = now();
    session.activity.push({
      id: nextActivityId++, kind: 'session', actorId: me(), actorKey: `u:${me()}`, via: 'web', app: null,
      startedAt: at, endedAt: at, changes: [{ type: { new: 'session.created', import: 'session.imported', copy: 'session.copied' }[origin as 'new' | 'import' | 'copy'] }],
    });
    return { session: detailOf(session, 'owner') };
  }, 201);
  route('GET', '/sessions/{id}', 'user', (_req, [id]) => {
    const [session, permission] = requireSession(id, me(), 'view');
    return { session: detailOf(session, permission) };
  });
  route('GET', '/sessions/{id}/version', 'user', (_req, [id]) => {
    const [session] = requireSession(id, me(), 'view');
    return {
      version: session.version, updatedAt: session.updatedAt, updatedBy: ref(session.updatedBy), commitId: session.commitId,
      live: liveOf(session), serverTime: serverTime(),
    };
  });
  route('GET', '/sessions/{id}/live', 'user', (_req, [id]) => {
    const [session] = requireSession(id, me(), 'view');
    return { live: liveOf(session), serverTime: serverTime() };
  });
  route('PUT', '/sessions/{id}/live', 'user', (req, [id]) => {
    const [session] = requireSession(id, me(), 'edit');
    const b = body(req);
    if (!('state' in b) || (b.state !== null && !isPlainObject(b.state))) {
      throw validation({ state: 'state muss ein Objekt oder null sein.' });
    }
    if (typeof b.baseVersion !== 'number' || !Number.isInteger(b.baseVersion) || b.baseVersion < 0) {
      throw validation({ baseVersion: 'baseVersion muss eine ganze Zahl ≥ 0 sein.' });
    }
    if (JSON.stringify(b.state).length > 8192) throw new HttpError(413, 'payload_too_large', 'Der Live-Zustand ist zu groß.');
    // Optional hint for the activity log (live_event_from_body); this fake does not log live actions.
    if (b.event !== undefined && b.event !== null) {
      const event = b.event as Record<string, unknown>;
      const valid = isPlainObject(event)
        && Object.keys(event).every((key) => ['type', 'itemId', 'ms', 'value'].includes(key))
        && ['jump', 'next', 'previous', 'pause', 'resume', 'extend', 'setAutoAdvance'].includes(event.type as string)
        && (event.itemId === undefined || event.itemId === null || (typeof event.itemId === 'string' && event.itemId !== '' && event.itemId.length <= 64))
        && (event.ms === undefined || event.ms === null || (Number.isInteger(event.ms) && Math.abs(event.ms as number) <= 86_400_000))
        && (event.value === undefined || event.value === null || typeof event.value === 'boolean');
      if (!valid) throw validation({ event: 'event ist ungültig.' });
    }
    if (b.baseVersion !== session.live.version) {
      throw new HttpError(409, 'conflict', 'Der Live-Zustand wurde inzwischen geändert.', undefined, {
        live: liveOf(session),
        serverTime: serverTime(),
      });
    }
    session.live = { version: session.live.version + 1, updatedAt: now(), updatedBy: me(), state: structuredClone(b.state) };
    return { live: liveOf(session), serverTime: serverTime() };
  });
  route('PUT', '/sessions/{id}', 'user', (req, [id]) => {
    const [session] = requireSession(id, me(), 'edit');
    const b = body(req);
    const data = validData(b.data);
    if (typeof b.baseVersion !== 'number' || !Number.isInteger(b.baseVersion) || b.baseVersion < 1) {
      throw validation({ baseVersion: 'baseVersion muss eine positive ganze Zahl sein.' });
    }
    if (b.commitId !== undefined && (typeof b.commitId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(b.commitId))) {
      throw validation({ commitId: 'commitId ist ungültig.' });
    }
    if (b.baseVersion !== session.version) {
      throw new HttpError(409, 'conflict', 'Die Session wurde inzwischen geändert. Bitte lade den aktuellen Stand.', undefined, {
        session: detailOf(session, permissionOf(session, me()) as SessionPermission),
      });
    }
    let saved = data;
    if (me() !== session.ownerId && (hasRestrictedFields(session.data) || hasRestrictedFields(data))) {
      // Like session_prepare_write(): hidden fields come back, then the limit and the access rule.
      saved = mergeHiddenFields(session.data, data, me(), session.removedHidden);
      const count = getPlanFields(saved).length;
      if (count > MAX_FIELDS && count > getPlanFields(session.data).length) {
        const message = `Eine Session kann höchstens ${MAX_FIELDS} eigene Felder haben – mitgezählt die, die du nicht sehen kannst.`;
        throw new HttpError(422, 'validation', message, { fields: message }, { reason: 'field_limit' });
      }
      const violation = visibilityViolation(session.data, saved, session.ownerId);
      if (violation) {
        throw new HttpError(403, 'visibility_owner_only', 'Nur die Eigentümer*in kann ändern, wer eingeschränkte Felder sieht.', undefined, { reason: violation });
      }
    }
    // After the hidden fields came back (20-field limit), like session_store_versioned().
    saved = upgraded(saved);
    if (hasRestrictedFields(session.data)) rememberRemovedHidden(session, session.data, saved);
    else session.removedHidden.clear();
    session.data = saved;
    session.version += 1;
    session.updatedAt = now();
    session.updatedBy = me();
    session.commitId = typeof b.commitId === 'string' ? b.commitId : null;
    return { version: session.version, updatedAt: session.updatedAt };
  });
  route('PATCH', '/sessions/{id}', 'user', (req, [id]) => {
    const [session, permission] = requireSession(id, me(), 'edit');
    const title = body(req).title;
    if (typeof title !== 'string' || title.trim() === '') throw validation({ title: 'Bitte gib einen Titel an.' });
    session.data = { ...session.data, workshop: { ...session.data.workshop, title: title.trim() } };
    session.version += 1;
    session.updatedAt = now();
    session.updatedBy = me();
    session.commitId = null;
    return { session: detailOf(session, permission) };
  });
  route('DELETE', '/sessions/{id}', 'user', (_req, [id]) => {
    requireSession(id, me(), 'owner');
    api.sessions.delete(id);
    api.attachments.delete(id);
    return { ok: true };
  });
  route('POST', '/sessions/{id}/duplicate', 'user', (req, [id]) => {
    const [source, permission] = requireSession(id, me(), 'view');
    const requested = body(req).title;
    const title = typeof requested === 'string' && requested.trim() ? requested.trim() : `${metaOf(source.data).title} (Kopie)`;
    // Only what this person may read (no fields hidden from them, no files of those fields).
    // The copying person stands among the persons of the copy (session_data_with_owner_person()).
    const data = withOwnerPerson(readableData(source, me()), me());
    data.workshop = { ...data.workshop, title };
    const referenced = referencedIds(data);
    const files = visibleAttachments(source, permission === 'view').filter((a) => referenced.has(a.attachmentId));
    const copy = api.addSession({ ownerId: me(), data, updatedBy: me() });
    if (files.length > 0) api.attachments.set(copy.id, files.map((file) => ({ ...file, createdAt: now(), createdBy: me() })));
    return { session: detailOf(copy, 'owner') };
  }, 201);
  route('POST', '/sessions/{id}/transfer', 'user', (req, [id]) => {
    const [session] = requireSession(id, me(), 'owner');
    const targetId = body(req).userId;
    const target = typeof targetId === 'number' ? api.users.get(targetId) : undefined;
    if (!target || !target.isActive) throw validation({ userId: 'Diese Person gibt es nicht oder sie ist deaktiviert.' });
    if (target.id === me()) throw validation({ userId: 'Die Session gehört dir bereits.' });
    const wasMember = session.shares.delete(target.id);
    session.ownerId = target.id;
    session.shares.set(me(), { permission: 'edit', createdAt: now() });
    // Like session_owner_change_bump(): open planners reload the state of their new role.
    if (hasRestrictedFields(session.data)) {
      session.version += 1;
      session.commitId = null;
    }
    // Without access before, the new owner gets a person (the old owner keeps access as an editor).
    recordShareEntry(session, me(), [
      { type: 'owner.transferred', name: target.name },
      ...(wasMember ? [] : syncMemberPersons(session, [target.id], [])),
    ]);
    return { session: detailOf(session, 'edit') };
  });
  route('GET', '/sessions/{id}/shares', 'user', (_req, [id]) => sharesOf(requireSession(id, me(), 'owner')[0]));
  // Like the server: owner first, then the shares by name; active accounts only; emails only
  // for the owner; `permission` only for callers who may edit.
  route('GET', '/sessions/{id}/members', 'user', (_req, [id]) => {
    const [session, permission] = requireSession(id, me(), 'view');
    const withPermission = permission !== 'view';
    const member = (user: FakeUser, memberPermission: SessionPermission) => ({
      id: user.id,
      name: user.name,
      avatarUrl: user.avatarUrl ?? null,
      ...(withPermission ? { permission: memberPermission } : {}),
      ...(permission === 'owner' ? { email: user.email } : {}),
    });
    const owner = api.users.get(session.ownerId);
    const shares = [...session.shares.entries()]
      .map(([userId, share]) => ({ user: api.users.get(userId), permission: share.permission }))
      .filter((entry): entry is { user: FakeUser; permission: SharePermission } => !!entry.user?.isActive && entry.user.id !== session.ownerId)
      .sort((a, b) => a.user.name.toLowerCase().localeCompare(b.user.name.toLowerCase()) || a.user.id - b.user.id);
    return {
      members: [
        ...(owner?.isActive ? [member(owner, 'owner')] : []),
        ...shares.map((entry) => member(entry.user, entry.permission)),
      ],
    };
  });
  // „Zusammenlegen“ (docs/API.md „Mitwirkende für Konten mit Zugriff“): edit and up; the
  // operation itself is src/lib/personAccounts.ts (the mirror of member_persons.php).
  route('POST', '/sessions/{id}/persons/link', 'user', (req, [id]) => {
    const [session, permission] = requireSession(id, me(), 'edit');
    const b = body(req);
    const errors: Record<string, string> = {};
    const userId = b.userId;
    if (typeof userId !== 'number' || !Number.isInteger(userId) || userId < 1 || userId > 2147483647) {
      errors.userId = 'userId muss die ID eines Kontos sein (ganze Zahl ab 1).';
    }
    const personId = b.personId ?? null;
    if (personId !== null && (typeof personId !== 'string' || personId === '' || [...personId].length > 200)) {
      errors.personId = 'personId muss ein Text mit 1 bis 200 Zeichen sein.';
    }
    const useAccountName = b.useAccountName ?? false;
    if (typeof useAccountName !== 'boolean') errors.useAccountName = 'useAccountName muss true oder false sein.';
    const commitId = b.commitId ?? null;
    if (commitId !== null && (typeof commitId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(commitId))) {
      errors.commitId = 'commitId muss aus 1 bis 64 Zeichen A–Z, a–z, 0–9, _ oder - bestehen.';
    }
    if (Object.keys(errors).length > 0) throw validation(errors);
    const account = userId as number;
    const access = accessAccounts(session);
    const accountName = access.get(account);
    if (accountName === undefined) {
      const message = 'Dieses Konto hat keinen Zugriff auf diese Session.';
      throw validation({ userId: message }, message);
    }
    const malformed = 'Die Mitwirkenden dieser Session lassen sich nicht ändern.';
    const before = upgraded(structuredClone(session.data));
    let after: WorkshopData;
    let person: { id: string; name: string; userId: number };
    let merged: string[] = [];
    let changed: boolean;
    const records: FakeActivityChange[] = [];
    if (personId === null) {
      const rawPersons = (before as { persons?: unknown }).persons;
      if (rawPersons !== undefined && rawPersons !== null && !Array.isArray(rawPersons)) throw validation({ personId: malformed }, malformed);
      const result = addMemberPersons(before, [{ id: account, name: accountName }], newPersonId);
      after = result.data;
      const linked = (after.persons ?? []).find((candidate) => personAccount(candidate) === account);
      person = { id: linked?.id ?? '', name: linked?.name ?? '', userId: account };
      changed = result.added.length > 0;
      for (const added of result.added) records.push({ type: 'person.added', name: added.name });
    } else {
      try {
        const result = linkPersonToAccount(before, { personId: personId as string, userId: account, accountName, useAccountName: useAccountName as boolean });
        after = result.data;
        const { result: link } = result;
        person = { id: link.personId, name: link.name, userId: account };
        merged = link.absorbed.map((entry) => entry.id);
        changed = link.changed;
        if (link.absorbed.length > 0) {
          records.push({ type: 'person.merged', name: link.name, account: accountName, from: link.absorbed.map((entry) => entry.name) });
        } else if (link.linked) {
          records.push({ type: 'person.linked', name: link.name, account: accountName });
        }
        if (link.renamed) records.push({ type: 'person.renamed', from: link.renamed.from, to: link.name });
        if (link.team) {
          const team = (after.teams ?? []).find((candidate) => candidate.id === link.team!.to);
          records.push({ type: 'person.team', name: link.name, from: null, to: team?.name ?? null });
        }
      } catch (error) {
        if (!(error instanceof PersonLinkError)) throw error;
        const message = {
          unknown_person: 'Diese Person gibt es in der Session nicht (mehr).',
          linked_elsewhere: 'Diese Person ist schon mit einem anderen Konto verknüpft.',
          malformed_persons: malformed,
        }[error.code];
        throw validation({ personId: message }, message);
      }
    }
    const out = { person, mergedPersonIds: merged, changed };
    if (!changed) return { session: detailOf(session, permission), ...out };
    // Someone other than the owner may not change who reads restricted fields – also the ones they cannot see.
    if (me() !== session.ownerId && readersChanged(before, after, session.ownerId)) {
      throw new HttpError(403, 'visibility_owner_only',
        'Diese Person ist für eingeschränkte Felder freigegeben. Zusammenlegen kann hier nur die Eigentümer*in.', undefined, { reason: 'merge' });
    }
    session.data = after;
    session.version += 1;
    session.updatedAt = now();
    session.updatedBy = me();
    session.commitId = commitId as string | null;
    const at = now();
    session.activity.push({
      id: nextActivityId++, kind: 'edit', actorId: me(), actorKey: `u:${me()}`, via: 'web', app: null, startedAt: at, endedAt: at, changes: records,
    });
    return { session: detailOf(session, permission), ...out };
  });
  route('DELETE', '/sessions/{id}/shares/me', 'user', (_req, [id]) => {
    const [session, permission] = requireSession(id, me(), 'view');
    if (permission === 'owner') throw validation({}, 'Die Session gehört dir. Du kannst sie löschen oder übertragen.');
    if (session.shares.delete(me())) {
      // No access any more: the person nobody refers to goes (member_persons.php).
      recordShareEntry(session, me(), [{ type: 'share.left' }, ...syncMemberPersons(session, [], [me()])]);
    }
    session.prefs.delete(me());
    return { ok: true };
  });
  route('PUT', '/sessions/{id}/shares/{userId}', 'user', (req, [id, userIdRaw]) => {
    const [session] = requireSession(id, me(), 'owner');
    const userId = Number(userIdRaw);
    const permission = body(req).permission;
    const errors: Record<string, string> = {};
    if (permission !== 'view' && permission !== 'edit') errors.permission = 'permission muss "view" oder "edit" sein.';
    if (userId === session.ownerId) errors.userId = 'Die Session gehört dieser Person bereits.';
    else if (!api.users.get(userId)?.isActive) errors.userId = 'Diese Person gibt es nicht oder sie ist deaktiviert.';
    if (Object.keys(errors).length > 0) throw validation(errors);
    const previous = session.shares.get(userId);
    session.shares.set(userId, { permission: permission as SharePermission, createdAt: previous?.createdAt ?? now() });
    const name = api.users.get(userId)?.name ?? null;
    if (!previous) {
      // A new share adds the account to the persons, in the same entry (member_persons.php).
      recordShareEntry(session, me(), [
        { type: 'share.added', name, permission: permission as SharePermission },
        ...syncMemberPersons(session, [userId], []),
      ]);
    } else if (previous.permission !== permission) {
      recordShareEntry(session, me(), [{ type: 'share.changed', name, from: previous.permission, to: permission as SharePermission }]);
    }
    return sharesOf(session);
  });
  route('DELETE', '/sessions/{id}/shares/{userId}', 'user', (_req, [id, userIdRaw]) => {
    const [session] = requireSession(id, me(), 'owner');
    const userId = Number(userIdRaw);
    if (session.shares.delete(userId)) {
      // No access any more: the person nobody refers to goes (member_persons.php).
      recordShareEntry(session, me(), [
        { type: 'share.removed', name: api.users.get(userId)?.name ?? null },
        ...syncMemberPersons(session, [], [userId]),
      ]);
    }
    session.prefs.delete(userId);
    return sharesOf(session);
  });
  // Favourite and archive of the caller (view and up); never touches the session itself.
  route('PATCH', '/sessions/{id}/prefs', 'user', (req, [id]) => {
    const [session] = requireSession(id, me(), 'view');
    const b = body(req);
    const errors: Record<string, string> = {};
    if (!('favorite' in b) && !('archived' in b)) errors.favorite = 'Gib favorite und/oder archived an.';
    if ('favorite' in b && typeof b.favorite !== 'boolean') errors.favorite = 'favorite muss true oder false sein.';
    if ('archived' in b && typeof b.archived !== 'boolean') errors.archived = 'archived muss true oder false sein.';
    if (Object.keys(errors).length > 0) throw validation(errors);
    const current = session.prefs.get(me()) ?? { favoriteAt: null, archivedAt: null };
    const next = {
      favoriteAt: typeof b.favorite === 'boolean' ? (b.favorite ? current.favoriteAt ?? now() : null) : current.favoriteAt,
      archivedAt: typeof b.archived === 'boolean' ? (b.archived ? current.archivedAt ?? now() : null) : current.archivedAt,
    };
    if (next.favoriteAt === null && next.archivedAt === null) session.prefs.delete(me());
    else session.prefs.set(me(), next);
    return { favorite: next.favoriteAt !== null, archivedAt: next.archivedAt };
  });
  for (const [kind, column] of [['public-link', 'publicToken'], ['agenda-link', 'agendaToken'], ['edit-link', 'editToken']] as const) {
    route('POST', `/sessions/{id}/${kind}`, 'user', (req, [id]) => {
      const [session] = requireSession(id, me(), 'owner');
      const enabled = body(req).enabled;
      if (typeof enabled !== 'boolean') throw validation({ enabled: 'enabled muss true oder false sein.' });
      session[column] = enabled ? randomToken() : null;
      return { [column]: session[column] };
    });
  }

  const byPublicToken = (token: string) => {
    const session = [...api.sessions.values()].find((s) => s.publicToken === token);
    if (!session) throw notFound('Dieser Link ist ungültig oder wurde deaktiviert.');
    return session;
  };
  /** Like the server: public data never names accounts (`persons[].userId`). */
  const withoutAccountLinks = (data: WorkshopData): WorkshopData => {
    const copy = structuredClone(data);
    if (Array.isArray(copy.persons)) {
      for (const person of copy.persons as unknown as Array<Record<string, unknown>>) {
        if (person && typeof person === 'object') delete person.userId;
      }
    }
    return copy;
  };
  route('GET', '/public/{token}', 'public', (_req, [token]) => {
    const session = byPublicToken(token);
    return {
      session: {
        // Like session_public_data(): no restricted fields, no unassigned persons with an account, no account links.
        title: metaOf(session.data).title,
        data: withoutAccountLinks(withoutUnassignedAccountPersons(redactPlanFields(session.data, PUBLIC_AUDIENCE))),
        version: session.version, updatedAt: session.updatedAt,
        live: publicLiveOf(session), serverTime: serverTime(),
      },
    };
  });
  route('GET', '/public/{token}/version', 'public', (_req, [token]) => {
    const session = byPublicToken(token);
    return { version: session.version, updatedAt: session.updatedAt, live: publicLiveOf(session), serverTime: serverTime() };
  });
  route('GET', '/public/{token}/live', 'public', (_req, [token]) => {
    const session = byPublicToken(token);
    return { live: publicLiveOf(session), serverTime: serverTime() };
  });
  // ── Ablauf-Link (/agenda/{token}*): its own token, the allowlist of api/_lib/agenda.php ──
  const byAgendaToken = (token: string) => {
    const session = [...api.sessions.values()].find((s) => s.agendaToken === token);
    if (!session) throw notFound('Dieser Link ist ungültig oder wurde deaktiviert.');
    return session;
  };
  route('GET', '/agenda/{token}', 'public', (_req, [token]) => {
    const session = byAgendaToken(token);
    return {
      session: {
        title: metaOf(session.data).title, data: toAgendaData(session.data), version: session.version, updatedAt: session.updatedAt,
        live: publicLiveOf(session), serverTime: serverTime(),
      },
    };
  });
  route('GET', '/agenda/{token}/version', 'public', (_req, [token]) => {
    const session = byAgendaToken(token);
    return { version: session.version, updatedAt: session.updatedAt, live: publicLiveOf(session), serverTime: serverTime() };
  });
  route('GET', '/agenda/{token}/live', 'public', (_req, [token]) => {
    const session = byAgendaToken(token);
    return { live: publicLiveOf(session), serverTime: serverTime() };
  });
  route('POST', '/join/{token}', 'user', (_req, [token]) => {
    const session = [...api.sessions.values()].find((s) => s.editToken === token);
    if (!session) throw notFound('Dieser Link ist ungültig oder wurde deaktiviert.');
    if (session.ownerId !== me()) {
      const previous = session.shares.get(me());
      session.shares.set(me(), { permission: 'edit', createdAt: previous?.createdAt ?? now() });
      // Without a share before, the joiner stands among the persons afterwards (member_persons.php).
      if (previous?.permission !== 'edit') {
        recordShareEntry(session, me(), [{ type: 'share.joined' }, ...(previous ? [] : syncMemberPersons(session, [me()], []))]);
      }
    }
    return { sessionId: session.id };
  });

  // ── Attachments ──────────────────────────────────────────────────────────

  const ATTACHMENT_TYPES: Record<string, string> = {
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', txt: 'text/plain', csv: 'text/plain', md: 'text/plain',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
    odp: 'application/vnd.oasis.opendocument.presentation', doc: 'application/msword',
    xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint', zip: 'application/zip',
  };
  const extensionOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');
  const newAttachmentId = () => randomToken().replace(/[-_]/g, 'x').slice(0, 16);

  /** Every `"attachmentId": "<16 chars>"` anywhere in `data`, like the server's reference sync. */
  const referencedIds = (data: unknown): Set<string> => {
    const ids = new Set<string>();
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (isPlainObject(value)) {
        for (const [key, entry] of Object.entries(value)) {
          if (key === 'attachmentId' && typeof entry === 'string' && /^[A-Za-z0-9]{16}$/.test(entry)) ids.add(entry);
          else walk(entry);
        }
      }
    };
    walk(data);
    return ids;
  };
  /**
   * The session's attachments; with `usedOnly` (view permission, public link)
   * only those its plan refers to. `readerId` (null = public link), like
   * attachment_access_filter(): the owner gets all; everybody else no files
   * that only fields hidden from them mention, and unreferenced files only
   * when they uploaded them (also without restricted fields).
   */
  const visibleAttachments = (session: FakeSession, usedOnly: boolean, readerId: number | null = api.currentUserId): FakeAttachment[] => {
    let all = api.attachments.get(session.id) ?? [];
    if (usedOnly) {
      const used = referencedIds(session.data);
      all = all.filter((attachment) => used.has(attachment.attachmentId));
    }
    if (readerId === session.ownerId) return all;
    const referenced = referencedIds(session.data);
    const readable = hasRestrictedFields(session.data) ? referencedIds(readableData(session, readerId)) : referenced;
    return all.filter((attachment) => readable.has(attachment.attachmentId)
      || (!referenced.has(attachment.attachmentId) && readerId !== null && attachment.createdBy === readerId));
  };
  const refOf = ({ attachmentId, name, size, mime }: FakeAttachment): AttachmentRef => ({ attachmentId, name, size, mime });
  const attachmentsToCopy = (from: unknown, data: WorkshopData): FakeAttachment[] => {
    const invalid = () => validation({ attachmentsFrom: 'Die Quelle der Anhänge ist ungültig.' });
    if (!isPlainObject(from)) throw invalid();
    let files: FakeAttachment[];
    if (typeof from.sessionId === 'string') {
      const source = api.sessions.get(from.sessionId);
      const permission = source ? permissionOf(source, me()) : 'none';
      if (!source || permission === 'none') throw invalid();
      files = visibleAttachments(source, permission === 'view');
    } else if (typeof from.publicToken === 'string') {
      const source = [...api.sessions.values()].find((s) => s.publicToken === from.publicToken);
      if (!source) throw invalid();
      files = visibleAttachments(source, true, null);
    } else {
      throw invalid();
    }
    const wanted = referencedIds(data);
    return files.filter((file) => wanted.has(file.attachmentId)).map((file) => ({ ...file, createdAt: now(), createdBy: me() }));
  };
  // jsdom's File has no text(): read it like a browser without it would.
  const readText = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file);
    });
  const fileResponse = (attachment: FakeAttachment): Response =>
    new Response(attachment.content, {
      status: 200,
      headers: {
        'Content-Type': attachment.mime,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
        'X-Content-Type-Options': 'nosniff',
      },
    });

  route('GET', '/sessions/{id}/attachments', 'user', (_req, [id]) => {
    const [session, permission] = requireSession(id, me(), 'view');
    const used = referencedIds(session.data);
    const all = api.attachments.get(id) ?? [];
    const attachments = visibleAttachments(session, permission === 'view').map((attachment) => ({
      ...refOf(attachment),
      createdAt: attachment.createdAt,
      createdBy: ref(attachment.createdBy),
      referenced: used.has(attachment.attachmentId),
      inVersions: session.versions.some((version) => referencedIds(version.data).has(attachment.attachmentId)),
    }));
    return {
      attachments,
      usage: {
        sessionBytes: all.reduce((sum, attachment) => sum + attachment.size, 0),
        ownerBytes: permission === 'owner' ? all.reduce((sum, attachment) => sum + attachment.size, 0) : null,
      },
      limits: {
        attachmentMaxBytes: api.attachmentMaxBytes,
        sessionQuotaBytes: 100 * 1024 * 1024,
        ownerQuotaBytes: 500 * 1024 * 1024,
        maxAttachmentsPerSession: 500,
        maxAttachmentsPerOwner: 10000,
      },
    };
  });
  route('POST', '/sessions/{id}/attachments', 'user', async (req, [id]) => {
    requireSession(id, me(), 'edit');
    const file = req.body instanceof FormData ? req.body.get('file') : null;
    if (!(file instanceof File)) throw validation({ file: 'Bitte wähle eine Datei aus.' }, 'Bitte wähle eine Datei aus.');
    if (api.attachmentMaxBytes === 0) {
      throw validation({ file: 'Uploads sind auf diesem Server ausgeschaltet.' }, 'Uploads sind auf diesem Server ausgeschaltet.');
    }
    if (file.size > api.attachmentMaxBytes) {
      throw new HttpError(413, 'payload_too_large', 'Die Datei ist zu groß.', { file: 'Die Datei ist zu groß.' });
    }
    const mime = ATTACHMENT_TYPES[extensionOf(file.name)];
    if (!mime) throw validation({ file: 'Dieser Dateityp ist nicht erlaubt.' }, 'Dieser Dateityp ist nicht erlaubt.');
    if (file.size === 0) throw validation({ file: 'Die Datei ist leer.' }, 'Die Datei ist leer.');
    const attachment: FakeAttachment = {
      attachmentId: newAttachmentId(),
      name: file.name,
      size: file.size,
      mime,
      createdAt: now(),
      createdBy: me(),
      content: await readText(file),
    };
    api.attachments.set(id, [...(api.attachments.get(id) ?? []), attachment]);
    return { attachment: refOf(attachment) };
  }, 201);
  route('GET', '/sessions/{id}/attachments/{attachmentId}', 'user', (_req, [id, attachmentId]) => {
    const [session, permission] = requireSession(id, me(), 'view');
    const attachment = visibleAttachments(session, permission === 'view').find((a) => a.attachmentId === attachmentId);
    if (!attachment) throw notFound('Anhang nicht gefunden.');
    return fileResponse(attachment);
  });
  route('GET', '/public/{token}/attachments/{attachmentId}', 'public', (_req, [token, attachmentId]) => {
    const attachment = visibleAttachments(byPublicToken(token), true, null).find((a) => a.attachmentId === attachmentId);
    if (!attachment) throw notFound('Anhang nicht gefunden.');
    return fileResponse(attachment);
  });

  // ── Verlauf und Versionen (docs/API.md "Verlauf und Versionen") ────────────
  // Editors and the owner only (`view` → 403, no access → 404); 404 everywhere when
  // `historyEnabled` is off (an older server). Saves are not diffed: tests seed the
  // activity log with `api.addActivity`; version events are recorded like the server.

  const VERSION_NOT_FOUND = 'Version nicht gefunden.';
  const VERSION_LIMIT_MESSAGE = 'Diese Session hat bereits 50 festgehaltene Versionen. Lösche ältere, um eine neue festzuhalten.';
  const requireHistory = (id: string): [FakeSession, SessionPermission] => {
    if (!api.historyEnabled) throw notFound('Nicht gefunden.');
    return requireSession(id, me(), 'edit');
  };
  const queryInt = (req: RecordedRequest, name: string, min: number, max: number): number | null => {
    const raw = req.query.get(name);
    if (raw === null || raw === '') return null;
    const value = /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new HttpError(400, 'bad_request', `${name} muss eine ganze Zahl von ${min} bis ${max} sein.`);
    }
    return value;
  };
  /** Content without `workshop.lastModified`, like history_content_hash(). */
  const contentKey = (data: WorkshopData): string => {
    const { lastModified: _lastModified, ...workshop } = (data.workshop ?? {}) as WorkshopData['workshop'] & { lastModified?: string };
    return JSON.stringify({ ...data, workshop });
  };
  const versionRefOf = (version: FakeVersion): VersionRef => ({ id: version.id, name: version.name, kind: version.kind, createdAt: version.createdAt });
  const historyAppOut = (via: HistoryVia, app: FakeHistoryApp | null, actorId: number | null, viewerId: number): HistoryApp =>
    via !== 'mcp' || !app ? null : { kind: app.kind, name: app.kind === 'token' && actorId !== viewerId ? null : app.name };
  /** version_captured_by(): captured by hand in the app by `userId` (kept automatic versions do not count). */
  const capturedBy = (version: FakeVersion, userId: number): boolean =>
    version.kind === 'manual' && version.createdBy !== null && version.createdBy === userId && version.via === 'web' && version.restoredFrom === null;
  const versionOut = (session: FakeSession, version: FakeVersion, viewerId: number): SavedVersion => {
    const isOwner = session.ownerId === viewerId;
    const restoredFrom = version.restoredFrom !== null ? session.versions.find((v) => v.id === version.restoredFrom) : undefined;
    const mayKnowCurrent = isOwner || !hasRestrictedFields(session.data);
    // version_size_hidden(): sizes would tell non-owners the length of restricted values.
    const sizeHidden = !isOwner && (hasRestrictedFields(session.data) || hasRestrictedFields(version.data));
    return {
      ...versionRefOf(version),
      contentAt: version.contentAt,
      createdBy: version.kind === 'auto' ? null : ref(version.createdBy),
      via: version.via,
      app: historyAppOut(version.via, version.app, version.createdBy, viewerId),
      sessionVersion: version.sessionVersion,
      title: metaOf(version.data).title,
      date: metaOf(version.data).date,
      stats: statsOf(version.data),
      sizeBytes: sizeHidden ? null : JSON.stringify(version.data).length,
      restoredFrom: restoredFrom ? versionRefOf(restoredFrom) : null,
      ...(mayKnowCurrent ? { isCurrent: contentKey(version.data) === contentKey(session.data) } : {}),
      can: {
        restore: true,
        rename: version.kind === 'manual' && (isOwner || (version.createdBy !== null && version.createdBy === viewerId)),
        keep: version.kind !== 'manual',
        delete: isOwner || capturedBy(version, viewerId),
      },
    };
  };
  /**
   * A version as `readerId` may read it (version_data_for_reader): without the
   * fields hidden from them in the version or now, and without restricted
   * fields of the version that no longer exist.
   */
  const versionReadable = (session: FakeSession, stored: WorkshopData, readerId: number): { data: WorkshopData; hiddenFieldCount: number; hiddenIds: Set<string> } => {
    // Versions are never rewritten; they are upgraded when read (version_data_for_reader()).
    const data = upgradePlanData(stored);
    if (readerId === session.ownerId) return { data: structuredClone(data), hiddenFieldCount: 0, hiddenIds: new Set() };
    const thenAudience = audienceForUser(data, readerId);
    const nowAudience = audienceForUser(session.data, readerId);
    const nowFields = new Map(getPlanFields(session.data).map((field) => [field.id, field]));
    const hiddenIds = new Set<string>();
    for (const field of getPlanFields(data)) {
      const current = nowFields.get(field.id);
      if (!isFieldVisibleTo(field, thenAudience) || (current && !isFieldVisibleTo(current, nowAudience)) || (!current && field.visibleTo !== undefined)) {
        hiddenIds.add(field.id);
      }
    }
    for (const field of nowFields.values()) if (!isFieldVisibleTo(field, nowAudience)) hiddenIds.add(field.id);
    const fields = getPlanFields(data);
    const kept = fields.filter((field) => !hiddenIds.has(field.id));
    const known = new Set(kept.map((field) => field.id));
    const { fields: _fields, ...rest } = structuredClone(data);
    const redacted = mapPlanItems({ ...rest, ...(kept.length > 0 && { fields: kept }) } as WorkshopData, (item) => {
      if (item.fieldValues === undefined) return item;
      const values = Object.fromEntries(Object.entries(item.fieldValues).filter(([key]) => known.has(key)));
      const { fieldValues: _values, ...without } = item;
      return Object.keys(values).length > 0 ? { ...without, fieldValues: values } : without;
    });
    return { data: redacted, hiddenFieldCount: fields.length - kept.length, hiddenIds };
  };
  const findVersion = (session: FakeSession, raw: string): FakeVersion => {
    const version = /^\d+$/.test(raw) ? session.versions.find((v) => v.id === Number(raw)) : undefined;
    if (!version) throw notFound(VERSION_NOT_FOUND);
    return version;
  };
  const versionName = (value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw validation({ name: 'name muss ein Text oder null sein.' });
    const name = value.trim();
    if (name === '') return null;
    if ([...name].length > 100) throw validation({ name: 'Der Name darf höchstens 100 Zeichen lang sein.' });
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(name)) throw validation({ name: 'Der Name enthält unzulässige Zeichen.' });
    return name;
  };
  /** Version events close all open entries and are their own entries (activity_record(..., false)). */
  const recordVersionEvent = (session: FakeSession, actorId: number, change: ActivityChange) => {
    const at = now();
    session.activity.push({ id: nextActivityId++, kind: 'version', actorId, actorKey: `u:${actorId}`, via: 'web', app: null, startedAt: at, endedAt: at, changes: [change] });
  };
  const insertVersion = (session: FakeSession, seed: Partial<Omit<FakeVersion, 'id'>> & { kind: VersionKind }): FakeVersion => {
    const at = now();
    const version: FakeVersion = {
      id: nextVersionId++,
      kind: seed.kind,
      name: seed.name ?? null,
      data: structuredClone(seed.data ?? session.data),
      createdAt: seed.createdAt ?? at,
      contentAt: seed.contentAt ?? session.updatedAt,
      createdBy: seed.createdBy === undefined ? null : seed.createdBy,
      via: seed.via ?? (seed.kind === 'auto' ? 'system' : 'web'),
      app: seed.app ?? null,
      sessionVersion: seed.sessionVersion ?? session.version,
      restoredFrom: seed.restoredFrom ?? null,
    };
    session.versions.push(version);
    return version;
  };
  /** A small compare (current → version): top-level items added, removed or renamed, and the session title. */
  const compareChanges = (current: WorkshopData, then: WorkshopData): ActivityChange[] => {
    const changes: ActivityChange[] = [];
    const titleNow = metaOf(current).title;
    const titleThen = metaOf(then).title;
    if (titleNow !== titleThen) changes.push({ type: 'session.title', from: titleNow, to: titleThen });
    const nowItems = new Map((current.items ?? []).map((item) => [item.id, item]));
    const thenItems = new Map((then.items ?? []).map((item) => [item.id, item]));
    for (const [id, item] of nowItems) {
      if (!thenItems.has(id)) changes.push({ type: 'item.removed', itemId: id, itemType: item.type, title: item.title });
    }
    for (const [id, item] of thenItems) {
      const before = nowItems.get(id);
      if (!before) changes.push({ type: 'item.added', itemId: id, itemType: item.type, title: item.title });
      else if (before.title !== item.title) changes.push({ type: 'item.title', itemId: id, from: before.title, to: item.title });
    }
    return changes;
  };
  /** The incoming data of a restore by `userId` (version_restore_incoming + session_prepare_write's merge-back). */
  const restoreIncoming = (session: FakeSession, version: FakeVersion, userId: number): WorkshopData => {
    if (userId === session.ownerId) return structuredClone(upgradePlanData(version.data));
    const { data } = versionReadable(session, version.data, userId);
    // Restricted fields the person may still read keep today's audience (only the owner changes it).
    const nowFields = new Map(getPlanFields(session.data).map((field) => [field.id, field]));
    const fields = getPlanFields(data).map((field) => {
      const current = nowFields.get(field.id);
      if (!current) return field;
      const { visibleTo: _visibleTo, ...rest } = field;
      return current.visibleTo !== undefined ? { ...rest, visibleTo: structuredClone(current.visibleTo) } : rest;
    });
    const { fields: _fields, ...rest } = data;
    const incoming = { ...rest, ...(fields.length > 0 && { fields }) } as WorkshopData;
    return hasRestrictedFields(session.data) || hasRestrictedFields(incoming)
      ? mergeHiddenFields(session.data, incoming, userId, session.removedHidden)
      : incoming;
  };
  const restoreAllowed = (session: FakeSession, version: FakeVersion, userId: number): boolean =>
    userId === session.ownerId || visibilityViolation(session.data, restoreIncoming(session, version, userId), session.ownerId) === null;
  /** version_restore(): before_restore version, write like a PUT, lastRestore, activity. */
  const restoreCore = (session: FakeSession, version: FakeVersion, userId: number, commitId: string | null): { unchanged: boolean; before: FakeVersion } => {
    const incoming = restoreIncoming(session, version, userId);
    if (userId !== session.ownerId) {
      const violation = visibilityViolation(session.data, incoming, session.ownerId);
      if (violation) {
        throw new HttpError(403, 'visibility_owner_only',
          'Diese Version kann nur die Eigentümer*in wiederherstellen: Sie würde ändern, wer eingeschränkte Felder sieht.', undefined, { reason: violation });
      }
    }
    if (contentKey(incoming) === contentKey(session.data)) return { unchanged: true, before: version };
    const latest = session.versions.at(-1);
    // Only an automatic newest version is reused (a manual one could be deleted by its creator).
    const before = latest && latest.kind !== 'manual' && contentKey(latest.data) === contentKey(session.data)
      ? latest
      : insertVersion(session, { kind: 'before_restore', createdBy: userId, restoredFrom: version.id });
    if (hasRestrictedFields(session.data)) rememberRemovedHidden(session, session.data, incoming);
    session.data = incoming;
    session.version += 1;
    session.updatedAt = now();
    session.updatedBy = userId;
    session.commitId = commitId;
    session.lastRestore = { sessionVersion: session.version, at: session.updatedAt, by: userId, versionId: version.id, commitId };
    recordVersionEvent(session, userId, { type: 'version.restored', version: versionRefOf(version) });
    return { unchanged: false, before };
  };
  /** Field ids a change names (for redaction at read time). */
  const activityOut = (session: FakeSession, entry: FakeActivity, viewerId: number): ActivityEntry | null => {
    const isOwner = session.ownerId === viewerId;
    const audience = audienceForUser(session.data, viewerId);
    const fields = new Map(getPlanFields(session.data).map((field) => [field.id, field]));
    const changes = entry.changes.filter((change) => {
      if (isOwner || change._fieldId === undefined) return true;
      const field = fields.get(change._fieldId);
      if (!field) return !change._restricted;
      return isFieldVisibleTo(field, audience);
    }).map(({ _fieldId: _f, _restricted: _r, ...change }) => change as ActivityChange);
    if (changes.length === 0) return null;
    return {
      id: entry.id,
      kind: entry.kind,
      actor: {
        key: entry.actorId === null ? 'deleted' : entry.actorKey,
        user: ref(entry.actorId),
        via: entry.via,
        app: historyAppOut(entry.via, entry.app, entry.actorId, viewerId),
      },
      startedAt: entry.startedAt,
      endedAt: entry.endedAt,
      changes,
      changeCount: changes.length + (entry.extraCount ?? 0),
    };
  };

  route('GET', '/sessions/{id}/activity', 'user', (req, [id]) => {
    const [session] = requireHistory(id);
    const limit = queryInt(req, 'limit', 1, 100) ?? 30;
    const before = queryInt(req, 'before', 1, 2147483647);
    const actor = req.query.get('actor') || null;
    if (actor !== null && !/^(?:u:[1-9]\d{0,9}(?::g:[1-9]\d{0,9})?|deleted)$/.test(actor)) {
      throw new HttpError(400, 'bad_request', 'actor ist ungültig.');
    }
    const keyOf = (entry: FakeActivity) => (entry.actorId === null ? 'deleted' : entry.actorKey);
    const candidates = [...session.activity]
      .sort((a, b) => b.id - a.id)
      .filter((entry) => (before === null || entry.id < before) && (actor === null || keyOf(entry) === actor));
    const entries: ActivityEntry[] = [];
    let lastScanned: number | null = null;
    let exhausted = true;
    for (const entry of candidates) {
      if (entries.length === limit) {
        exhausted = false;
        break;
      }
      lastScanned = entry.id;
      const out = activityOut(session, entry, me());
      if (out) entries.push(out);
    }
    const hasMore = !exhausted;
    const since = session.activity.reduce<string | null>((oldest, entry) => (oldest === null || entry.startedAt < oldest ? entry.startedAt : oldest), null);
    const page: ActivityPage = {
      entries,
      hasMore,
      nextBefore: hasMore ? entries.at(-1)?.id ?? lastScanned : null,
      since,
    };
    if (before === null) {
      const actors = new Map<string, ActivityActor>();
      for (const entry of [...session.activity].sort((a, b) => b.id - a.id)) {
        const key = keyOf(entry);
        if (!actors.has(key)) {
          actors.set(key, { key, user: ref(entry.actorId), via: entry.via, app: historyAppOut(entry.via, entry.app, entry.actorId, me()) });
        }
      }
      page.actors = [...actors.values()];
    }
    return page;
  });
  route('GET', '/sessions/{id}/versions', 'user', (req, [id]) => {
    const [session] = requireHistory(id);
    const limit = queryInt(req, 'limit', 1, 200) ?? 50;
    const before = queryInt(req, 'before', 1, 2147483647);
    const all = [...session.versions].sort((a, b) => b.id - a.id).filter((v) => before === null || v.id < before);
    const bytesHidden = session.ownerId !== me()
      && (hasRestrictedFields(session.data) || session.versions.some((v) => hasRestrictedFields(v.data)));
    return {
      versions: all.slice(0, limit).map((version) => versionOut(session, version, me())),
      hasMore: all.length > limit,
      limits: { maxVersions: 200, maxManual: 50, quotaBytes: 25 * 1024 * 1024 },
      usage: { versions: session.versions.length, manual: session.versions.filter((v) => v.kind === 'manual').length, storedBytes: bytesHidden ? null : 0 },
    };
  });
  route('POST', '/sessions/{id}/versions', 'user', (req, [id]) => {
    const [session] = requireHistory(id);
    const b = body(req);
    const name = versionName(b.name);
    if (b.baseVersion !== undefined && b.baseVersion !== null && b.baseVersion !== session.version) {
      throw new HttpError(409, 'conflict', 'Die Session wurde inzwischen geändert. Bitte lade den aktuellen Stand.', undefined, {
        session: detailOf(session, permissionOf(session, me()) as SessionPermission),
      });
    }
    if (session.versions.filter((v) => v.kind === 'manual').length >= 50) throw new HttpError(409, 'version_limit', VERSION_LIMIT_MESSAGE);
    const version = insertVersion(session, { kind: 'manual', name, createdBy: me() });
    recordVersionEvent(session, me(), { type: 'version.created', version: versionRefOf(version) });
    return { version: versionOut(session, version, me()) };
  }, 201);
  route('GET', '/sessions/{id}/versions/{versionId}', 'user', (_req, [id, versionId]) => {
    const [session] = requireHistory(id);
    const version = findVersion(session, versionId);
    const { data, hiddenFieldCount } = versionReadable(session, version.data, me());
    return { version: versionOut(session, version, me()), data, hiddenFieldCount };
  });
  route('GET', '/sessions/{id}/versions/{versionId}/compare', 'user', (_req, [id, versionId]) => {
    const [session] = requireHistory(id);
    const version = findVersion(session, versionId);
    const allowed = restoreAllowed(session, version, me());
    const changes = compareChanges(readableData(session, me()), versionReadable(session, version.data, me()).data);
    return { changes, changeCount: changes.length, restore: { allowed, reason: allowed ? null : 'visibility_owner_only' } };
  });
  route('PATCH', '/sessions/{id}/versions/{versionId}', 'user', (req, [id, versionId]) => {
    const [session] = requireHistory(id);
    const version = findVersion(session, versionId);
    const b = body(req);
    const hasName = 'name' in b;
    if (b.keep !== undefined && b.keep !== true) throw validation({ keep: 'keep muss true sein.' });
    if (!hasName && b.keep !== true) throw validation({ name: 'Gib name und/oder keep an.' });
    const name = hasName ? versionName(b.name) : null;
    const isOwner = session.ownerId === me();
    if (b.keep === true && version.kind !== 'manual') {
      if (session.versions.filter((v) => v.kind === 'manual').length >= 50) throw new HttpError(409, 'version_limit', VERSION_LIMIT_MESSAGE);
      recordVersionEvent(session, me(), { type: 'version.kept', version: versionRefOf({ ...version, kind: 'manual' }) });
      version.kind = 'manual'; // the keeper does not become the creator (no right to delete)
      if (hasName) version.name = name;
    } else if (hasName) {
      if (version.kind !== 'manual') {
        throw validation({ name: 'Nur festgehaltene Versionen haben einen Namen. Behalte die Version dauerhaft, um ihr einen Namen zu geben.' });
      }
      if (!isOwner && version.createdBy !== me()) throw forbidden('Umbenennen darf nur, wer die Version festgehalten hat, und die Eigentümer*in.');
      if (version.name !== name) {
        recordVersionEvent(session, me(), { type: 'version.renamed', version: versionRefOf(version), from: version.name, to: name });
        version.name = name;
      }
    }
    return { version: versionOut(session, version, me()) };
  });
  route('DELETE', '/sessions/{id}/versions/{versionId}', 'user', (_req, [id, versionId]) => {
    const [session] = requireHistory(id);
    const version = findVersion(session, versionId);
    const isOwner = session.ownerId === me();
    if (!isOwner && !capturedBy(version, me())) {
      throw forbidden(version.kind === 'manual' && version.via === 'web' && version.restoredFrom === null && version.createdBy !== null
        ? 'Löschen darf nur, wer die Version festgehalten hat, und die Eigentümer*in.'
        : 'Automatische Versionen kann nur die Eigentümer*in löschen.');
    }
    session.versions = session.versions.filter((v) => v.id !== version.id);
    recordVersionEvent(session, me(), { type: 'version.deleted', version: versionRefOf(version) });
    return { ok: true };
  });
  route('POST', '/sessions/{id}/versions/{versionId}/restore', 'user', (req, [id, versionId]) => {
    const [session] = requireHistory(id);
    const version = findVersion(session, versionId);
    const commitId = body(req).commitId;
    if (commitId !== undefined && commitId !== null && (typeof commitId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(commitId))) {
      throw validation({ commitId: 'commitId muss aus 1 bis 64 Zeichen A–Z, a–z, 0–9, _ oder - bestehen.' });
    }
    const { unchanged, before } = restoreCore(session, version, me(), typeof commitId === 'string' ? commitId : null);
    return {
      session: detailOf(session, permissionOf(session, me()) as SessionPermission),
      beforeRestore: versionOut(session, before, me()),
      restored: versionOut(session, version, me()),
      unchanged,
      skippedFields: 0,
    };
  });
  route('GET', '/sessions/{id}/versions/{versionId}/attachments/{attachmentId}', 'user', (_req, [id, versionId, attachmentId]) => {
    const [session] = requireHistory(id);
    const version = findVersion(session, versionId);
    const mentioned = referencedIds(versionReadable(session, version.data, me()).data);
    const attachment = (api.attachments.get(session.id) ?? []).find((a) => a.attachmentId === attachmentId);
    if (!attachment || !mentioned.has(attachmentId)) throw notFound('Anhang nicht gefunden.');
    return fileResponse(attachment);
  });

  api.addVersion = (sessionId, seed = {}) => {
    const session = api.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown session ${sessionId}`);
    return insertVersion(session, { ...seed, kind: seed.kind ?? 'manual', createdBy: seed.createdBy === undefined ? session.ownerId : seed.createdBy });
  };
  api.addActivity = (sessionId, seed) => {
    const session = api.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown session ${sessionId}`);
    const actorId = seed.actorId === undefined ? session.ownerId : seed.actorId;
    const at = seed.endedAt ?? now();
    if (seed.coalesce) {
      const open = [...session.activity].reverse().find((entry) => entry.actorId === actorId && entry.kind === (seed.kind ?? 'edit'));
      if (open) {
        open.changes = [...open.changes, ...seed.changes];
        open.endedAt = at;
        return open;
      }
    }
    const entry: FakeActivity = {
      id: nextActivityId++,
      kind: seed.kind ?? 'edit',
      actorId,
      actorKey: seed.actorKey ?? (actorId === null ? 'deleted' : `u:${actorId}`),
      via: seed.via ?? 'web',
      app: seed.app ?? null,
      startedAt: seed.startedAt ?? at,
      endedAt: at,
      changes: seed.changes,
      extraCount: seed.extraCount,
    };
    session.activity.push(entry);
    return entry;
  };
  api.restoreAs = (sessionId, userId, versionId, commitId = null) => {
    const session = api.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown session ${sessionId}`);
    const version = session.versions.find((v) => v.id === versionId);
    if (!version) throw new Error(`Unknown version ${versionId}`);
    restoreCore(session, version, userId, commitId);
    return session;
  };
  api.versionsOf = (sessionId) => api.sessions.get(sessionId)?.versions ?? [];

  const adminTarget = (raw: string) => {
    const user = api.users.get(Number(raw));
    if (!user) throw notFound('Person nicht gefunden.');
    return user;
  };
  const activeAdminsExcept = (userId: number) =>
    [...api.users.values()].filter((u) => u.role === 'admin' && u.isActive && u.id !== userId).length;

  // ── Passkeys (docs/API.md "Passkeys"; no real WebAuthn checks) ───────────
  let nextPasskeyId = 1;
  const PASSKEY_RP_ID = 'localhost';
  const userHandleOf = (userId: number) => `handle-${userId}`;
  const passkeyOut = ({ userId: _userId, ...passkey }: FakePasskey): Passkey => structuredClone(passkey);
  const passkeyError = (status: 401 | 422, reason: string, message: string) =>
    new HttpError(status, status === 401 ? 'unauthenticated' : 'validation', message,
      status === 422 ? { credential: message } : undefined, { passkey: reason });
  const requirePasskeysEnabled = () => {
    if (!api.passkeysEnabled) throw notFound('Passkeys sind auf diesem Server nicht eingerichtet.');
  };
  const credentialOf = (req: RecordedRequest) => {
    const credential = body(req).credential;
    if (!isPlainObject(credential) || typeof credential.id !== 'string' || !isPlainObject(credential.response)) {
      throw passkeyError(422, 'malformed', 'Die Antwort des Passkeys ist ungültig.');
    }
    return credential as { id: string; response: Record<string, unknown> };
  };
  const challenge = () => randomToken();
  const ownPasskey = (raw: string) => {
    const passkey = api.passkeys.find((p) => p.id === Number(raw) && p.userId === me());
    if (!passkey) throw notFound('Passkey nicht gefunden.');
    return passkey;
  };

  route('POST', '/auth/passkey/options', 'public', () => {
    requirePasskeysEnabled();
    return {
      publicKey: { challenge: challenge(), rpId: PASSKEY_RP_ID, timeout: 300000, userVerification: 'required', allowCredentials: [] },
      expiresAt: new Date(clock + 600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    };
  });
  route('POST', '/auth/passkey/login', 'public', (req) => {
    requirePasskeysEnabled();
    const credential = credentialOf(req);
    const passkey = api.passkeys.find((p) => p.credentialId === credential.id);
    if (!passkey) throw passkeyError(401, 'unknown_credential', 'Dieser Passkey ist hier nicht (mehr) hinterlegt.');
    const user = api.users.get(passkey.userId);
    if (!user?.isActive || credential.response.userHandle !== userHandleOf(passkey.userId)) {
      throw passkeyError(401, 'rejected', 'Die Anmeldung mit dem Passkey ist fehlgeschlagen.');
    }
    passkey.lastUsedAt = now();
    return startLogin(passkey.userId);
  });
  route('GET', '/me/passkeys', 'user', () => {
    const own = api.passkeys.filter((p) => p.userId === me());
    return {
      passkeys: own.map(passkeyOut),
      enabled: api.passkeysEnabled,
      rpId: api.passkeysEnabled ? PASSKEY_RP_ID : null,
      userHandle: own.length > 0 ? userHandleOf(me()) : null,
      reauthRequired: api.passkeyReauthRequired,
      max: 20,
    };
  });
  route('POST', '/me/passkeys/options', 'user', (req) => {
    requirePasskeysEnabled();
    const user = api.users.get(me())!;
    if (api.passkeyReauthRequired) {
      const password = body(req).currentPassword;
      if (typeof password !== 'string' || password === '') throw validation({ currentPassword: 'Bitte bestätige dein Passwort.' }, 'Bitte bestätige dein Passwort.');
      if (password !== user.password) throw validation({ currentPassword: 'Das Passwort ist falsch.' }, 'Das Passwort ist falsch.');
    }
    const own = api.passkeys.filter((p) => p.userId === user.id);
    if (own.length >= 20) throw validation({}, 'Du kannst höchstens 20 Passkeys hinterlegen. Bitte entferne zuerst einen.');
    return {
      publicKey: {
        rp: { id: PASSKEY_RP_ID, name: api.branding.appName },
        user: { id: userHandleOf(user.id), name: user.email, displayName: user.name },
        challenge: challenge(),
        pubKeyCredParams: [-8, -7, -257].map((alg) => ({ type: 'public-key', alg })),
        timeout: 300000,
        excludeCredentials: own.map((p) => ({ type: 'public-key', id: p.credentialId, transports: p.transports })),
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        attestation: 'none',
        extensions: { credProps: true },
      },
      expiresAt: new Date(clock + 600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    };
  });
  route('POST', '/me/passkeys', 'user', (req) => {
    requirePasskeysEnabled();
    const credential = credentialOf(req);
    const name = body(req).name;
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '' || name.trim().length > 100)) {
      throw validation({ name: 'Bitte gib einen Namen für den Passkey an.' });
    }
    if (api.passkeys.some((p) => p.credentialId === credential.id)) {
      throw passkeyError(422, 'duplicate', 'Dieser Passkey ist bereits registriert.');
    }
    const transports = Array.isArray(credential.response.transports)
      ? credential.response.transports.filter((t): t is string => typeof t === 'string')
      : [];
    const passkey = api.addPasskey(me(), {
      credentialId: credential.id,
      name: typeof name === 'string' ? name.trim() : 'Passkey',
      transports,
    });
    return { passkey: passkeyOut(passkey) };
  }, 201);
  route('PATCH', '/me/passkeys/{id}', 'user', (req, [idRaw]) => {
    const passkey = ownPasskey(idRaw);
    const name = body(req).name;
    if (typeof name !== 'string' || name.trim() === '' || name.trim().length > 100) {
      throw validation({ name: 'Bitte gib einen Namen für den Passkey an.' });
    }
    passkey.name = name.trim();
    return { passkey: passkeyOut(passkey) };
  });
  route('DELETE', '/me/passkeys/{id}', 'user', (_req, [idRaw]) => {
    const passkey = ownPasskey(idRaw);
    api.passkeys = api.passkeys.filter((p) => p !== passkey);
    return { ok: true };
  });
  route('DELETE', '/admin/users/{id}/passkeys', 'admin', (_req, [idRaw]) => {
    const user = adminTarget(idRaw);
    const deleted = api.passkeys.filter((p) => p.userId === user.id).length;
    api.passkeys = api.passkeys.filter((p) => p.userId !== user.id);
    return { ok: true, deleted };
  });
  api.addPasskey = (userId, seed = {}) => {
    const id = seed.id ?? nextPasskeyId;
    nextPasskeyId = Math.max(nextPasskeyId, id + 1);
    const passkey: FakePasskey = {
      id,
      userId,
      name: seed.name ?? 'Passkey',
      credentialId: seed.credentialId ?? `cred-${id}`,
      createdAt: seed.createdAt ?? now(),
      lastUsedAt: seed.lastUsedAt ?? null,
      backupEligible: seed.backupEligible ?? true,
      synced: seed.synced ?? true,
      transports: seed.transports ?? ['internal', 'hybrid'],
      aaguid: seed.aaguid ?? null,
    };
    api.passkeys.push(passkey);
    return passkey;
  };

  // ── Profile pictures (docs/API.md "Profilbilder") ──────────────────────────
  let avatarVersion = 0;
  const avatarUrlFor = (userId: number) => {
    avatarVersion += 1;
    return `/api/users/${userId}/avatar?v=${avatarVersion.toString(16).padStart(16, '0')}`;
  };
  route('POST', '/me/avatar', 'user', (req) => {
    const file = req.body instanceof FormData ? req.body.get('file') : null;
    if (!(file instanceof Blob)) throw validation({ file: 'Bitte wähle eine Datei aus.' }, 'Bitte wähle eine Datei aus.');
    if (file.size > 512 * 1024) {
      throw new HttpError(413, 'payload_too_large', 'Die Datei ist zu groß (maximal 512 KB).', { file: 'Die Datei ist zu groß (maximal 512 KB).' });
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      throw validation({ file: 'Erlaubt sind nur PNG-, JPEG- und WebP-Bilder.' }, 'Erlaubt sind nur PNG-, JPEG- und WebP-Bilder.');
    }
    const user = api.users.get(me())!;
    user.avatarUrl = avatarUrlFor(user.id);
    return { user: publicUser(user) };
  });
  route('DELETE', '/me/avatar', 'user', () => {
    const user = api.users.get(me())!;
    user.avatarUrl = null;
    return { user: publicUser(user) };
  });
  route('DELETE', '/admin/users/{id}/avatar', 'admin', (_req, [idRaw]) => {
    const user = adminTarget(idRaw);
    user.avatarUrl = null;
    return { user: adminUser(user) };
  });
  api.setAvatar = (userId, avatarUrl) => {
    const user = api.users.get(userId);
    if (!user) throw new Error(`fake-api: unknown user ${userId}`);
    user.avatarUrl = avatarUrl === undefined ? avatarUrlFor(userId) : avatarUrl;
    return user.avatarUrl;
  };

  route('GET', '/admin/users', 'admin', () => ({ users: [...api.users.values()].map(adminUser) }));
  route('POST', '/admin/users', 'admin', (req) => {
    const b = body(req);
    validateAccount(b, ['name', 'email', 'password']);
    const role = b.role === 'admin' ? 'admin' : 'user';
    return { user: adminUser(api.addUser({ name: String(b.name).trim(), email: String(b.email), password: String(b.password), role })) };
  }, 201);
  route('PATCH', '/admin/users/{id}', 'admin', (req, [idRaw]) => {
    const user = adminTarget(idRaw);
    const b = body(req);
    validateAccount(b, [...(b.name !== undefined ? ['name' as const] : []), ...(b.email !== undefined ? ['email' as const] : [])], user.id);
    const demotes = (b.role !== undefined && b.role !== 'admin') || b.isActive === false;
    if (demotes && user.id === me()) {
      throw validation(b.isActive === false
        ? { isActive: 'Du kannst dich nicht selbst deaktivieren.' }
        : { role: 'Du kannst dir die Admin-Rolle nicht selbst entziehen.' });
    }
    if (demotes && user.role === 'admin' && activeAdminsExcept(user.id) < 1) {
      throw validation({}, 'Es muss mindestens eine aktive Admin-Person geben.');
    }
    if (typeof b.name === 'string') user.name = b.name.trim();
    if (typeof b.email === 'string') user.email = b.email.trim().toLowerCase();
    if (b.role === 'admin' || b.role === 'user') user.role = b.role;
    const accessChanged = typeof b.isActive === 'boolean' && b.isActive !== user.isActive;
    if (typeof b.isActive === 'boolean') user.isActive = b.isActive;
    if (accessChanged) {
      // Reactivated: a person in every session with access; deactivated: unreferenced persons go.
      for (const session of api.sessions.values()) {
        if (session.ownerId !== user.id && !session.shares.has(user.id)) continue;
        const records = user.isActive ? syncMemberPersons(session, [user.id], []) : syncMemberPersons(session, [], [user.id]);
        if (records.length > 0) recordShareEntry(session, me(), records, 'system');
      }
    }
    return { user: adminUser(user) };
  });
  route('DELETE', '/admin/users/{id}', 'admin', (_req, [idRaw]) => {
    const user = adminTarget(idRaw);
    if (user.id === me()) throw validation({}, 'Du kannst dich nicht selbst löschen.');
    if (user.role === 'admin' && user.isActive && activeAdminsExcept(user.id) < 1) {
      throw validation({}, 'Es muss mindestens eine aktive Admin-Person geben.');
    }
    let transferredSessions = 0;
    const affected: FakeSession[] = [];
    for (const session of api.sessions.values()) {
      if (session.ownerId === user.id || session.shares.has(user.id)) affected.push(session);
      session.shares.delete(user.id);
      if (session.ownerId === user.id) {
        session.ownerId = me();
        session.shares.delete(me());
        transferredSessions += 1;
      }
    }
    api.users.delete(user.id);
    // Persons of the deleted account nobody refers to go; the admin gets no person for inherited sessions.
    for (const session of affected) {
      const records = syncMemberPersons(session, [], [user.id]);
      if (records.length > 0) recordShareEntry(session, me(), records, 'system');
    }
    return { ok: true, transferredSessions };
  });
  // ── E-mail sending (docs/API.md "E-Mail-Versand (SMTP)") ─────────────────
  const isSendableAddress = (email: string) => /^[\x21-\x7e]+@[\x21-\x7e]+\.[\x21-\x7e]+$/.test(email);
  const mailProblems = (): { code: MailProblemCode; message: string }[] => {
    const mail = api.mail;
    const settings = mail.settings;
    const problems: { code: MailProblemCode; message: string }[] = [];
    if (mail.disabledByServer) {
      problems.push({ code: 'disabled_by_server', message: 'Der E-Mail-Versand ist auf diesem Server abgeschaltet (SP_MAIL_ENABLED=0).' });
    } else {
      if (mail.source === 'settings' && !settings.host && !settings.fromAddress) {
        problems.push({ code: 'not_configured', message: 'Es ist noch kein Mailserver eingerichtet.' });
      } else if (mail.source === 'settings' && !settings.enabled) {
        problems.push({ code: 'not_enabled', message: 'Der E-Mail-Versand ist ausgeschaltet.' });
      }
      if (settings.username && !settings.passwordSet) {
        problems.push({ code: 'password_missing', message: 'Für den Benutzernamen ist kein Passwort gespeichert. Bitte gib das Passwort ein.' });
      }
      if (settings.passwordSet && mail.passwordUnreadable) {
        problems.push({ code: 'password_unreadable', message: 'Das gespeicherte SMTP-Passwort lässt sich nicht mehr entschlüsseln (Schlüssel geändert oder secret.key fehlt). Bitte gib es neu ein.' });
      }
    }
    if (!mail.linksAvailable) {
      problems.push({ code: 'public_url_missing', message: 'Für Links in E-Mails muss SP_PUBLIC_URL gesetzt sein. Testmails funktionieren trotzdem.' });
    }
    return problems;
  };
  const mailStatus = () => {
    const problems = mailProblems();
    return { ready: problems.every((p) => p.code === 'public_url_missing'), linksAvailable: api.mail.linksAvailable, problems };
  };
  const mailResponse = (): MailSettingsResponse => {
    const lastTest = [...api.mail.log].reverse().find((entry) => entry.kind === 'test');
    return {
      smtp: { ...api.mail.settings },
      source: api.mail.source,
      updatedAt: api.mail.updatedAt,
      updatedBy: ref(api.mail.updatedById),
      status: mailStatus(),
      lastTest: lastTest
        ? { at: lastTest.createdAt, ok: lastTest.status === 'sent', message: lastTest.status === 'sent' ? `An ${lastTest.recipient} gesendet.` : lastTest.error ?? '' }
        : null,
      recent: [...api.mail.log].reverse().slice(0, 20),
    };
  };
  const requireMailReady = (needLinks: boolean) => {
    const blocking = mailProblems().find((p) => p.code !== 'public_url_missing' || needLinks);
    if (blocking) throw new HttpError(409, 'mail_unavailable', blocking.message, undefined, { problem: blocking.code });
  };
  const sendFakeMail = (kind: FakeSentMail['kind'], to: string, token?: string): MailResult => {
    const at = now();
    const code = api.mail.failNext;
    api.mail.failNext = null;
    const result: MailResult = code
      ? {
          status: 'failed',
          to,
          at,
          error: {
            code,
            stage: code === 'recipient_rejected' ? 'rcpt_to' : code === 'auth_failed' ? 'auth' : 'connect',
            message: FAKE_MAIL_ERRORS[code] ?? 'Der Mailserver hat einen Fehler gemeldet.',
            smtpCode: code === 'recipient_rejected' ? 550 : code === 'auth_failed' ? 535 : null,
          },
        }
      : { status: 'sent', to, at, messageId: `<${api.mail.sent.length + 1}@example.org>`, reply: '2.0.0 Ok: queued' };
    api.mail.sent.push({ kind, to, status: result.status, ...(token ? { token } : {}) });
    api.mail.log.push({
      id: api.mail.log.length + 1,
      kind,
      recipient: to,
      status: result.status,
      error: result.status === 'failed' ? result.error.message : null,
      createdAt: at,
      createdBy: ref(me()),
    });
    return result;
  };
  const noteInviteMail = (invite: FakeInvite, result: MailResult) => {
    const previous = invite.mail ?? null;
    const sent = result.status === 'sent';
    invite.mail = {
      sentAt: sent ? result.at : previous?.sentAt ?? null,
      sentCount: (previous?.sentCount ?? 0) + (sent ? 1 : 0),
      lastStatus: result.status,
      lastAttemptAt: result.at,
      lastError: result.status === 'failed' ? result.error.message : null,
    };
  };
  const sendEmailFlag = (b: Record<string, unknown>): boolean => {
    if (b.sendEmail !== undefined && typeof b.sendEmail !== 'boolean') throw validation({ sendEmail: 'sendEmail muss true oder false sein.' });
    return b.sendEmail === true;
  };
  const UNSENDABLE = 'An diese Adresse kann nicht gesendet werden (Sonderzeichen werden nicht unterstützt).';

  route('GET', '/admin/mail', 'admin', () => mailResponse());
  route('PUT', '/admin/mail', 'admin', (req) => {
    const mail = api.mail;
    if (mail.disabledByServer) throw new HttpError(409, 'mail_locked', 'Der E-Mail-Versand ist auf diesem Server abgeschaltet (SP_MAIL_ENABLED=0).');
    if (mail.source === 'environment') {
      throw new HttpError(409, 'mail_locked', 'Die E-Mail-Einstellungen stammen aus der Server-Konfiguration (SP_SMTP_…) und lassen sich hier nicht ändern.');
    }
    const patch = body(req).smtp;
    if (!isPlainObject(patch)) throw validation({ smtp: 'smtp muss ein Objekt sein.' });
    const current = mail.settings;
    const next: SmtpSettings = { ...current };
    const errors: Record<string, string> = {};
    if ('enabled' in patch) next.enabled = patch.enabled === true;
    if ('host' in patch) {
      const host = String(patch.host ?? '').trim().toLowerCase();
      if (/[:/\s]/.test(host)) errors['smtp.host'] = 'Bitte gib nur den Servernamen an, z. B. smtp.example.org (ohne https:// und ohne Port).';
      else next.host = host;
    }
    if ('port' in patch) {
      if (typeof patch.port !== 'number' || !Number.isInteger(patch.port) || patch.port < 1 || patch.port > 65535) {
        errors['smtp.port'] = 'Der Port muss eine Zahl von 1 bis 65535 sein.';
      } else next.port = patch.port;
    }
    if ('encryption' in patch) {
      if (patch.encryption !== 'starttls' && patch.encryption !== 'tls' && patch.encryption !== 'none') {
        errors['smtp.encryption'] = 'Verschlüsselung muss starttls, tls oder none sein.';
      } else next.encryption = patch.encryption;
    }
    if ('username' in patch) next.username = String(patch.username ?? '').trim();
    if ('fromAddress' in patch) {
      const from = String(patch.fromAddress ?? '').trim();
      if (from && !isSendableAddress(from)) errors['smtp.fromAddress'] = 'Bitte gib eine gültige Absenderadresse ohne Umlaute an.';
      else next.fromAddress = from;
    }
    if ('fromName' in patch) next.fromName = String(patch.fromName ?? '').trim();
    if ('replyTo' in patch) {
      const replyTo = String(patch.replyTo ?? '').trim();
      if (replyTo && !isSendableAddress(replyTo)) errors['smtp.replyTo'] = 'Bitte gib eine gültige Antwortadresse ohne Umlaute an.';
      else next.replyTo = replyTo || null;
    }
    if (next.enabled && (!next.host || !next.fromAddress) && !errors['smtp.host'] && !errors['smtp.fromAddress']) {
      errors['smtp.enabled'] = 'Zum Aktivieren brauchst du Server und Absenderadresse.';
    }
    if (next.encryption === 'none' && next.username && !['localhost', '127.0.0.1', '::1'].includes(next.host)) {
      errors['smtp.encryption'] = 'Ohne Verschlüsselung ist keine Anmeldung möglich – bitte STARTTLS oder SSL/TLS wählen.';
    }
    if (Object.keys(errors).length > 0) throw validation(errors);
    const rebound = next.host !== current.host || next.port !== current.port
      || next.encryption !== current.encryption || next.username !== current.username;
    if ('password' in patch) {
      const password = patch.password;
      if (password === null || password === '') {
        next.passwordSet = false;
        mail.lastPassword = null;
      } else {
        next.passwordSet = true;
        mail.lastPassword = String(password);
        mail.passwordUnreadable = false;
      }
    } else if (rebound) {
      next.passwordSet = false;
    }
    mail.settings = next;
    mail.updatedAt = now();
    mail.updatedById = me();
    return mailResponse();
  });
  route('POST', '/admin/mail/test', 'admin', (req) => {
    const b = body(req);
    const raw = typeof b.to === 'string' ? b.to.trim().toLowerCase() : '';
    const to = raw || api.users.get(me())!.email;
    if (!isSendableAddress(to)) throw validation({ to: UNSENDABLE });
    requireMailReady(false);
    const { host, port, encryption } = api.mail.settings;
    const result = sendFakeMail('test', to);
    const transcript = [
      `… Verbindung zu ${encryption === 'tls' ? 'tls' : 'tcp'}://${host}:${port}`,
      'S: 220 smtp.example.org ESMTP',
      'C: EHLO localhost',
      'S: 250 smtp.example.org',
      ...(result.status === 'sent'
        ? [`C: MAIL FROM:<${api.mail.settings.fromAddress}>`, 'S: 250 2.1.0 Ok', `C: RCPT TO:<${to}>`, 'S: 250 2.1.5 Ok', 'C: DATA', 'S: 354 Go ahead', 'C: [Nachricht, 1234 Byte]', 'S: 250 2.0.0 Ok: queued', 'C: QUIT']
        : ['C: AUTH PLAIN ***', 'S: 535 5.7.8 bad credentials']),
    ];
    return { result, transcript };
  });

  route('POST', '/admin/users/{id}/reset-link', 'admin', (req, [idRaw]) => {
    const user = adminTarget(idRaw);
    const sendEmail = sendEmailFlag(body(req));
    if (sendEmail) {
      if (!user.isActive) throw new HttpError(409, 'conflict', 'Das Konto ist deaktiviert.');
      if (!isSendableAddress(user.email)) throw validation({ email: UNSENDABLE }, UNSENDABLE);
      requireMailReady(true);
    }
    for (const [token, reset] of api.resetTokens) if (reset.userId === user.id && !reset.usedAt) api.resetTokens.delete(token);
    const token = randomToken();
    const expiresAt = new Date(clock + 7 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    api.resetTokens.set(token, { userId: user.id, expiresAt, usedAt: null });
    return sendEmail ? { token, expiresAt, mail: sendFakeMail('reset', user.email, token) } : { token, expiresAt };
  });
  const inviteOut = (invite: FakeInvite): Invite => ({
    id: invite.id,
    email: invite.email,
    role: invite.role,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
    usedAt: invite.usedAt,
    createdBy: ref(invite.createdById),
    usedBy: ref(invite.usedById),
    // Only when mailed, so tests that compare whole objects stay valid (the server sends null).
    ...(invite.mail ? { mail: invite.mail } : {}),
  });
  route('GET', '/admin/invites', 'admin', () => ({ invites: [...api.invites].reverse().map(inviteOut) }));
  route('POST', '/admin/invites', 'admin', (req) => {
    const b = body(req);
    const days = b.expiresInDays === undefined ? 14 : b.expiresInDays;
    if (typeof days !== 'number' || days < 1 || days > 90) throw validation({ expiresInDays: 'expiresInDays muss zwischen 1 und 90 liegen.' });
    if (b.role !== 'admin' && b.role !== 'user') throw validation({ role: 'role muss "admin" oder "user" sein.' });
    const inviteEmail = typeof b.email === 'string' && b.email.trim() ? b.email.trim().toLowerCase() : null;
    if (inviteEmail && [...api.users.values()].some((u) => u.email === inviteEmail)) {
      throw validation({ email: 'Diese E-Mail-Adresse ist bereits registriert.' });
    }
    const sendEmail = sendEmailFlag(b);
    if (sendEmail) {
      if (!inviteEmail) throw validation({ email: 'Zum Senden per E-Mail brauchst du eine E-Mail-Adresse.' });
      if (!isSendableAddress(inviteEmail)) throw validation({ email: UNSENDABLE });
      requireMailReady(true);
    }
    const invite: FakeInvite = {
      id: nextInviteId++,
      token: randomToken(),
      email: inviteEmail,
      role: b.role,
      createdAt: now(),
      expiresAt: new Date(clock + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      usedAt: null,
      createdById: me(),
      usedById: null,
    };
    api.invites.push(invite);
    if (!sendEmail) return { invite: inviteOut(invite), token: invite.token };
    const mail = sendFakeMail('invite', inviteEmail!, invite.token);
    noteInviteMail(invite, mail);
    return { invite: inviteOut(invite), token: invite.token, mail };
  }, 201);
  route('DELETE', '/admin/invites/{id}', 'admin', (_req, [idRaw]) => {
    const index = api.invites.findIndex((i) => i.id === Number(idRaw));
    if (index < 0) throw notFound('Einladung nicht gefunden.');
    api.invites.splice(index, 1);
    return { ok: true };
  });
  route('POST', '/admin/invites/{id}/send', 'admin', (_req, [idRaw]) => {
    const invite = api.invites.find((i) => i.id === Number(idRaw));
    if (!invite) throw notFound('Einladung nicht gefunden.');
    if (invite.usedAt || invite.expiresAt <= new Date(clock).toISOString()) {
      throw new HttpError(409, 'conflict', 'Die Einladung ist nicht mehr offen.');
    }
    if (!invite.email) throw validation({ email: 'Die Einladung hat keine E-Mail-Adresse.' }, 'Die Einladung hat keine E-Mail-Adresse.');
    if ([...api.users.values()].some((u) => u.email === invite.email)) {
      throw new HttpError(409, 'conflict', 'Für diese E-Mail-Adresse gibt es inzwischen ein Konto.');
    }
    requireMailReady(true);
    const token = randomToken();
    const mail = sendFakeMail('invite', invite.email, token);
    if (mail.status === 'sent') invite.token = token;
    noteInviteMail(invite, mail);
    return { invite: inviteOut(invite), token: mail.status === 'sent' ? token : null, mail };
  });
  route('GET', '/admin/settings', 'admin', () => ({ registration: api.registration, branding: api.branding }));
  route('PUT', '/admin/settings', 'admin', (req) => {
    const b = body(req);
    if (isPlainObject(b.registration)) api.registration = { ...api.registration, ...(b.registration as Partial<Registration>) };
    if (isPlainObject(b.branding)) api.branding = { ...api.branding, ...(b.branding as Partial<Branding>) };
    return { registration: api.registration, branding: api.branding };
  });

  // ── AI connection (docs/API.md "KI-Verbindung (MCP)"; no real OAuth) ─────
  let nextMcpId = 1;
  const MCP_SCOPES: McpScope[] = ['sessions:read', 'sessions:write'];
  const MCP_EXPIRY_DAYS = [30, 90, 180, 365];
  const MCP_MAX_TOKENS = 20;
  const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
  const isoIn = (ms: number) => new Date(clock + ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  /** Known scopes in fixed order; write includes read. */
  const normalizeScopes = (scopes: unknown[]): McpScope[] => {
    const set = new Set(scopes.filter((scope): scope is string => typeof scope === 'string'));
    if (set.has('sessions:write')) set.add('sessions:read');
    return MCP_SCOPES.filter((scope) => set.has(scope));
  };
  const requireMcpEnabled = () => {
    if (!api.mcpEnabled) throw notFound('Die KI-Verbindung (MCP) ist auf diesem Server nicht aktiviert.');
  };
  const connectionOut = ({ userId: _userId, ...connection }: FakeMcpConnection): McpConnection => structuredClone(connection);
  const tokenOut = ({ userId: _userId, secret: _secret, ...token }: FakeMcpToken): McpToken => structuredClone(token);
  /** Like the server: only tokens that have not expired yet are listed and counted. */
  const activeTokens = () => api.mcpTokens.filter((t) => t.userId === me() && Date.parse(t.expiresAt) > clock);
  /** Like reauth_require() on the server (login older than 10 minutes). */
  const requireRecentLoginOrPassword = (password: unknown) => {
    if (!api.mcpReauthRequired) return;
    if (typeof password !== 'string' || password === '') throw validation({ currentPassword: 'Bitte bestätige dein Passwort.' }, 'Bitte bestätige dein Passwort.');
    if (password !== api.users.get(me())!.password) throw validation({ currentPassword: 'Das Passwort ist falsch.' }, 'Das Passwort ist falsch.');
  };
  const ownMcpEntry = <T extends { id: number; userId: number }>(list: T[], raw: string, message: string): T => {
    if (!/^[1-9]\d*$/.test(raw)) throw new HttpError(400, 'bad_request', 'Ungültige ID.');
    const entry = list.find((item) => item.id === Number(raw) && item.userId === me());
    if (!entry) throw notFound(message);
    return entry;
  };

  route('GET', '/me/mcp', 'user', () => {
    requireMcpEnabled();
    return {
      enabled: true,
      serverUrl: api.mcpServerUrl,
      scopes: [...MCP_SCOPES],
      connections: api.mcpConnections.filter((c) => c.userId === me()).reverse().map(connectionOut),
      tokens: activeTokens().reverse().map(tokenOut),
      limits: { maxTokens: MCP_MAX_TOKENS, expiresInDays: [...MCP_EXPIRY_DAYS], defaultExpiresInDays: 90 },
      reauthRequired: api.mcpReauthRequired,
    };
  });
  route('DELETE', '/me/mcp/connections/{id}', 'user', (_req, [idRaw]) => {
    requireMcpEnabled();
    const connection = ownMcpEntry(api.mcpConnections, idRaw, 'Diese Verbindung gibt es nicht (mehr).');
    api.mcpConnections = api.mcpConnections.filter((c) => c !== connection);
    return { ok: true };
  });
  route('POST', '/me/mcp/tokens', 'user', (req) => {
    requireMcpEnabled();
    const b = body(req);
    const errors: Record<string, string> = {};
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (name === '') errors.name = 'Bitte gib dem Token einen Namen, z. B. „Laptop – Claude Code“.';
    else if (name.length > 100) errors.name = 'Der Name darf höchstens 100 Zeichen lang sein.';
    const scopes = Array.isArray(b.scopes) && b.scopes.every((scope) => (MCP_SCOPES as unknown[]).includes(scope))
      ? normalizeScopes(b.scopes)
      : [];
    if (scopes.length === 0) errors.scopes = 'Bitte wähle die Berechtigungen: ["sessions:read"] oder ["sessions:read", "sessions:write"].';
    const days = b.expiresInDays === undefined ? 90 : b.expiresInDays;
    if (typeof days !== 'number' || !MCP_EXPIRY_DAYS.includes(days)) errors.expiresInDays = 'Die Gültigkeit muss 30, 90, 180 oder 365 Tage betragen.';
    if (Object.keys(errors).length > 0) throw validation(errors);
    requireRecentLoginOrPassword(b.currentPassword);
    if (activeTokens().length >= MCP_MAX_TOKENS) {
      throw validation({}, `Du hast bereits ${MCP_MAX_TOKENS} aktive Zugriffstoken. Widerrufe zuerst nicht mehr benötigte Token.`);
    }
    const token = api.addMcpToken(me(), { name, scopes, expiresAt: isoIn(Number(days) * 86_400_000) });
    return { token: tokenOut(token), secret: token.secret };
  }, 201);
  route('DELETE', '/me/mcp/tokens/{id}', 'user', (_req, [idRaw]) => {
    requireMcpEnabled();
    const token = ownMcpEntry(api.mcpTokens, idRaw, 'Dieses Token gibt es nicht (mehr).');
    api.mcpTokens = api.mcpTokens.filter((t) => t !== token);
    return { ok: true };
  });

  /** Registered redirect matches exactly; loopback addresses match with any port (RFC 8252). */
  const redirectMatches = (registered: string, actual: string) => {
    if (registered === actual) return true;
    try {
      const a = new URL(registered);
      const b = new URL(actual);
      return LOOPBACK_HOSTS.includes(a.hostname) && a.protocol === 'http:' && b.protocol === 'http:'
        && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
    } catch {
      return false;
    }
  };
  /** The server's checks of an authorization request, in its order (oauth_authorize_request). */
  const consentRequest = (params: URLSearchParams) => {
    requireMcpEnabled();
    const duplicate = [...new Set(params.keys())].find((key) => params.getAll(key).length > 1) ?? null;
    if (duplicate === 'client_id') throw new HttpError(400, 'invalid_client', 'Die Anfrage der App enthält client_id mehrfach.');
    if (duplicate === 'redirect_uri') throw new HttpError(400, 'invalid_redirect_uri', 'Die Anfrage der App enthält redirect_uri mehrfach.');
    const clientId = params.get('client_id') ?? '';
    const client = api.oauthClients.get(clientId);
    if (client?.unavailable) {
      throw new HttpError(503, 'client_metadata_unavailable', 'Die Angaben der App konnten gerade nicht abgerufen werden. Bitte versuche es gleich noch einmal.');
    }
    if (!client) throw new HttpError(400, 'invalid_client', 'Diese App ist unbekannt oder ihre Angaben sind ungültig. Bitte verbinde sie neu.');
    const redirectUri = params.get('redirect_uri') ?? '';
    if (!client.redirectUris.some((registered) => redirectMatches(registered, redirectUri))) {
      throw new HttpError(400, 'invalid_redirect_uri', 'Die Weiterleitungsadresse der App ist nicht registriert. Aus Sicherheitsgründen wird nicht weitergeleitet.');
    }
    const state = duplicate === 'state' ? null : params.get('state');
    const redirectWith = (extra: Record<string, string | null>) => {
      const url = new URL(redirectUri);
      for (const [key, value] of Object.entries(extra)) if (value !== null) url.searchParams.append(key, value);
      url.searchParams.append('iss', new URL(api.mcpServerUrl).origin);
      return url.href;
    };
    const requestError = (oauthError: string, message: string) =>
      new HttpError(422, 'oauth_request', message, undefined, { oauthError, redirectTo: redirectWith({ error: oauthError, state }) });
    if (duplicate !== null) throw requestError('invalid_request', `Die Anfrage der App enthält den Parameter „${duplicate}“ mehrfach.`);
    if (params.get('response_type') !== 'code') {
      throw requestError('unsupported_response_type', 'Die App fordert eine nicht unterstützte Antwortart an (nur „code“).');
    }
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(params.get('code_challenge') ?? '') || params.get('code_challenge_method') !== 'S256') {
      throw requestError('invalid_request', 'Die App nutzt kein sicheres PKCE-Verfahren (S256 ist Pflicht).');
    }
    const requestedScopes = normalizeScopes((params.get('scope') ?? '').split(' '));
    const requested = requestedScopes.length > 0 ? requestedScopes : [...MCP_SCOPES];
    const resource = params.get('resource');
    if (resource !== null) {
      const normalized = resource.replace(/\/$/, '');
      if (normalized !== api.mcpServerUrl && normalized !== new URL(api.mcpServerUrl).origin) {
        throw requestError('invalid_target', 'Die App fordert Zugriff auf eine andere Adresse als diesen Sessionplan-Server.');
      }
    }
    return { client, redirectUri, state, requested, redirectWith };
  };
  route('GET', '/oauth/consent', 'user', (req) => {
    const request = consentRequest(req.query);
    const user = api.users.get(me())!;
    const redirect = new URL(request.redirectUri);
    const client = request.client;
    return {
      client: {
        clientId: client.clientId,
        name: client.name,
        host: client.registration === 'cimd' ? new URL(client.clientId).hostname : redirect.hostname,
        registration: client.registration,
        verified: client.verifiedLabel !== null,
        verifiedLabel: client.verifiedLabel,
      },
      redirect: { uri: request.redirectUri, host: redirect.hostname, loopback: LOOPBACK_HOSTS.includes(redirect.hostname) },
      scopes: MCP_SCOPES.map((scope) => ({ scope, requested: request.requested.includes(scope) })),
      resource: api.mcpServerUrl,
      user: { id: user.id, name: user.name, email: user.email },
      reauthRequired: api.mcpReauthRequired,
    };
  });
  route('POST', '/oauth/consent', 'user', (req) => {
    const b = body(req);
    if (typeof b.query !== 'string') throw validation({ query: 'query muss die Anfrage der App (Query-String) enthalten.' });
    if (b.decision !== 'allow' && b.decision !== 'deny') throw validation({ decision: 'decision muss "allow" oder "deny" sein.' });
    const request = consentRequest(new URLSearchParams(b.query.replace(/^\?/, '')));
    if (b.decision === 'deny') return { redirectTo: request.redirectWith({ error: 'access_denied', state: request.state }) };
    const given = Array.isArray(b.scopes) ? normalizeScopes(b.scopes) : [];
    const granted = normalizeScopes(given.filter((scope) => request.requested.includes(scope)));
    if (granted.length === 0) throw validation({ scopes: 'Bitte wähle mindestens eine Berechtigung aus.' });
    requireRecentLoginOrPassword(b.currentPassword);
    const code = `sp_ac_${randomToken()}`;
    api.oauthCodes.push({ code, clientId: request.client.clientId, userId: me(), scopes: granted, redirectUri: request.redirectUri });
    return { redirectTo: request.redirectWith({ code, state: request.state }) };
  });

  api.addMcpConnection = (userId, seed = {}) => {
    const id = seed.id ?? nextMcpId;
    nextMcpId = Math.max(nextMcpId, id + 1);
    const connection: FakeMcpConnection = {
      id,
      userId,
      name: seed.name ?? 'Claude (Anthropic)',
      clientHost: seed.clientHost ?? 'claude.ai',
      registration: seed.registration ?? 'cimd',
      verified: seed.verified ?? true,
      scopes: seed.scopes ?? [...MCP_SCOPES],
      createdAt: seed.createdAt ?? now(),
      lastUsedAt: seed.lastUsedAt ?? null,
    };
    api.mcpConnections.push(connection);
    return connection;
  };
  api.addMcpToken = (userId, seed = {}) => {
    const id = seed.id ?? nextMcpId;
    nextMcpId = Math.max(nextMcpId, id + 1);
    const secret = seed.secret ?? `sp_pat_${randomToken()}`;
    const token: FakeMcpToken = {
      id,
      userId,
      secret,
      name: seed.name ?? 'Token',
      hint: seed.hint ?? secret.slice(0, 11),
      scopes: seed.scopes ?? [...MCP_SCOPES],
      createdAt: seed.createdAt ?? now(),
      expiresAt: seed.expiresAt ?? isoIn(90 * 86_400_000),
      lastUsedAt: seed.lastUsedAt ?? null,
    };
    api.mcpTokens.push(token);
    return token;
  };
  api.addOAuthClient = (seed) => {
    const client: FakeOAuthClient = {
      name: 'App',
      registration: 'dcr',
      verifiedLabel: null,
      unavailable: false,
      ...seed,
    };
    api.oauthClients.set(client.clientId, client);
    return client;
  };

  // ── Dispatch ───────────────────────────────────────────────────────────────

  const matchesPath = (spec: string | RegExp, path: string) => (typeof spec === 'string' ? spec === path : spec.test(path));

  const takeFault = (request: RecordedRequest) => {
    const fault = faults.find((f) => f.remaining > 0 && (!f.method || f.method === request.method) && matchesPath(f.path, request.path));
    if (fault) fault.remaining -= 1;
    return fault;
  };

  const handle = async (request: RecordedRequest): Promise<Response> => {
    for (const custom of customRoutes) {
      const match = custom.method === request.method ? custom.pattern.exec(request.path) : null;
      if (match) return custom.handler(request, { ...match.groups, ...Object.fromEntries(match.slice(1).map((v, i) => [i, v])) });
    }
    const candidates = routes.filter((r) => r.pattern.test(request.path));
    // HEAD is answered like GET (the router does the same; downloads check files with it).
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const matched = candidates.find((r) => r.method === method);
    if (!matched) {
      return errorResponse(candidates.length > 0
        ? new HttpError(405, 'method_not_allowed', 'Methode nicht erlaubt.')
        : notFound('Unbekannter Pfad.'));
    }
    try {
      const writing = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
      if (matched.access === 'public') {
        if (writing && request.headers.get('X-Requested-With') !== 'sessionplan') {
          throw new HttpError(403, 'csrf', 'Sicherheitsprüfung fehlgeschlagen. Bitte lade die Seite neu.');
        }
      } else {
        const user = api.currentUserId !== null ? api.users.get(api.currentUserId) : undefined;
        if (!user || !user.isActive) throw new HttpError(401, 'unauthenticated', 'Bitte melde dich an.');
        if (writing && (!api.csrfToken || request.headers.get('X-CSRF-Token') !== api.csrfToken)) {
          throw new HttpError(403, 'csrf', 'Sicherheitsprüfung fehlgeschlagen. Bitte lade die Seite neu.');
        }
        if (matched.access === 'admin' && user.role !== 'admin') throw forbidden();
      }
      const result = await matched.handler(request, matched.pattern.exec(request.path)!.slice(1).map(decodeURIComponent));
      // Downloads answer with a file, not JSON.
      return result instanceof Response ? result : json(matched.status ?? 200, result);
    } catch (error) {
      if (error instanceof HttpError) return errorResponse(error);
      throw error;
    }
  };

  const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
    let parsedBody: unknown = undefined;
    // Uploads: the FormData itself (its `file` entry is read by the route).
    if (typeof FormData !== 'undefined' && init.body instanceof FormData) parsedBody = init.body;
    else if (typeof init.body === 'string' && init.body !== '') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    const request: RecordedRequest = {
      method: (init.method ?? 'GET').toUpperCase(),
      path: url.pathname.slice('/api'.length),
      query: url.searchParams,
      headers: new Headers(init.headers),
      body: parsedBody,
    };
    api.requests.push(request);

    const fault = takeFault(request);
    const deliver = async (produce: () => Promise<Response>): Promise<Response> => {
      if (fault?.delayMs) await new Promise((resolve) => setTimeout(resolve, fault.delayMs));
      if (init.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      return produce();
    };
    if (fault?.network === 'before') {
      return deliver(async () => {
        throw new TypeError('Failed to fetch');
      });
    }
    if (fault?.status) {
      const code = fault.code ?? STATUS_CODES[fault.status] ?? (fault.status >= 500 ? 'server_error' : 'bad_request');
      const headers = fault.retryAfterSeconds !== undefined ? { 'Retry-After': String(fault.retryAfterSeconds) } : {};
      return deliver(async () => errorResponse(new HttpError(fault.status!, code, fault.message ?? `Fehler ${fault.status}`, fault.fields, {}, headers)));
    }
    const response = await handle(request);
    if (fault?.network === 'after') {
      return deliver(async () => {
        throw new TypeError('Failed to fetch');
      });
    }
    return deliver(async () => response);
  }) as typeof fetch;

  // ── Public helpers ─────────────────────────────────────────────────────────

  api.fetch = fakeFetch;
  api.install = () => {
    vi.stubGlobal('fetch', fakeFetch);
  };
  api.requestsTo = (method, path) => api.requests.filter((r) => r.method === method && matchesPath(path, r.path));
  api.addUser = (seed = {}) => {
    const id = seed.id ?? nextUserId;
    nextUserId = Math.max(nextUserId, id + 1);
    const user: FakeUser = {
      id,
      name: seed.name ?? `Person ${id}`,
      email: (seed.email ?? `person${id}@example.org`).toLowerCase(),
      role: seed.role ?? 'user',
      isActive: seed.isActive ?? true,
      createdAt: now(),
      lastLoginAt: null,
      password: seed.password ?? 'passwort1234',
      prefs: seed.prefs ?? null,
      library: seed.library ?? null,
      libraryUpdatedAt: seed.library ? now() : null,
      avatarUrl: seed.avatarUrl ?? null,
    };
    api.users.set(id, user);
    return user;
  };
  api.addSession = (seed) => {
    const id = seed.id ?? `fake${String(nextSessionNumber++).padStart(8, '0')}`;
    const createdAt = now();
    const session: FakeSession = {
      id,
      ownerId: seed.ownerId,
      data: structuredClone(seed.data ?? emptySessionData()),
      version: seed.version ?? 1,
      createdAt,
      updatedAt: seed.updatedAt ?? createdAt,
      updatedBy: seed.updatedBy === undefined ? seed.ownerId : seed.updatedBy,
      publicToken: seed.publicToken ?? null,
      agendaToken: seed.agendaToken ?? null,
      editToken: seed.editToken ?? null,
      commitId: seed.commitId ?? null,
      shares: new Map(Object.entries(seed.shares ?? {}).map(([userId, permission]) => [Number(userId), { permission, createdAt }])),
      prefs: new Map(Object.entries(seed.prefs ?? {}).map(([userId, marks]) => [
        Number(userId),
        { favoriteAt: marks.favoriteAt ?? null, archivedAt: marks.archivedAt ?? null },
      ])),
      live: { version: 0, updatedAt: null, updatedBy: null, state: null },
      removedHidden: new Map(),
      versions: [],
      activity: [],
      lastRestore: null,
    };
    api.sessions.set(id, session);
    return session;
  };
  api.loginAs = (userId) => startLogin(userId).csrfToken;
  api.logout = () => {
    api.currentUserId = null;
    api.csrfToken = null;
  };
  api.authState = authState;
  api.sessionDetail = (id, userId) => {
    const [session, permission] = requireSession(id, userId, 'view');
    return detailOf(session, permission, userId);
  };
  api.serverClockOffsetMs = 0;
  api.setLiveAs = (id, userId, state) => {
    const session = api.sessions.get(id);
    if (!session) throw new Error(`Unknown session ${id}`);
    session.live = { version: session.live.version + 1, updatedAt: now(), updatedBy: userId, state: structuredClone(state) };
    return session.live;
  };
  api.editSessionAs = (id, userId, data, commitId = null) => {
    const session = api.sessions.get(id);
    if (!session) throw new Error(`Unknown session ${id}`);
    session.data = structuredClone(data);
    session.version += 1;
    session.updatedAt = now();
    session.updatedBy = userId;
    session.commitId = commitId;
    return session;
  };
  api.addAttachment = (sessionId, seed) => {
    const attachment: FakeAttachment = {
      attachmentId: seed.attachmentId ?? newAttachmentId(),
      name: seed.name,
      size: seed.size ?? (seed.content ?? 'x').length,
      mime: seed.mime ?? ATTACHMENT_TYPES[extensionOf(seed.name)] ?? 'application/octet-stream',
      createdAt: now(),
      createdBy: api.sessions.get(sessionId)?.ownerId ?? null,
      content: seed.content ?? 'x',
    };
    api.attachments.set(sessionId, [...(api.attachments.get(sessionId) ?? []), attachment]);
    return refOf(attachment);
  };
  api.fail = (spec) => {
    faults.push({ ...spec, remaining: spec.times ?? 1 });
  };
  api.on = (method, pattern, handler) => {
    customRoutes.push({ method: method.toUpperCase(), pattern, handler });
  };

  for (const seed of options.users ?? []) api.addUser(seed);
  for (const seed of options.sessions ?? []) api.addSession(seed);
  return api;
}
