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
  AdminUser,
  AuthState,
  Branding,
  Invite,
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
  User,
  UserPrefs,
} from '@/lib/api/types';
import { DEFAULT_BLOCK_TYPES, type AttachmentRef, type WorkshopData } from '@/types/workshop';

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
  editToken?: string | null;
  commitId?: string | null;
  updatedAt?: string;
  updatedBy?: number | null;
  /** `{ [userId]: 'view' | 'edit' }` */
  shares?: Record<number, SharePermission>;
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
  editToken: string | null;
  commitId: string | null;
  shares: Map<number, { permission: SharePermission; createdAt: string }>;
  /** Shared Live Mode state (`session_live`); version 0 = never written. */
  live: FakeLive;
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

export function createFakeApi(options: FakeApiOptions = {}): FakeApi {
  let clock = Date.parse(FIXED_NOW);
  const now = () => {
    clock += 1000;
    return new Date(clock).toISOString().replace(/\.\d{3}Z$/, 'Z');
  };
  let nextUserId = 1;
  let nextInviteId = 1;
  let nextSessionNumber = 1;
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
    hasEditLink: session.editToken !== null,
    shareCount: session.shares.size,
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

  const detailOf = (session: FakeSession, permission: SessionPermission): SessionDetail => ({
    ...summaryOf(session, permission),
    data: structuredClone(session.data),
    publicToken: permission === 'owner' ? session.publicToken : null,
    editToken: permission === 'owner' ? session.editToken : null,
    commitId: session.commitId,
    live: liveOf(session),
    serverTime: serverTime(),
  });

  const sharesOf = (session: FakeSession) => ({
    shares: [...session.shares.entries()]
      .map(([userId, share]) => {
        const user = api.users.get(userId)!;
        return { user: { id: user.id, name: user.name, email: user.email, ...avatarOf(user) }, permission: share.permission, createdAt: share.createdAt };
      })
      .sort((a, b) => a.user.name.localeCompare(b.user.name)),
    publicToken: session.publicToken,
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
    const data = b.data === undefined || b.data === null ? emptySessionData() : validData(b.data);
    const copies = b.attachmentsFrom === undefined ? [] : attachmentsToCopy(b.attachmentsFrom, data);
    const session = api.addSession({ ownerId: me(), data, updatedBy: me() });
    if (copies.length > 0) api.attachments.set(session.id, copies);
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
    session.data = data;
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
    const data = structuredClone(source.data);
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
    session.shares.delete(target.id);
    session.ownerId = target.id;
    session.shares.set(me(), { permission: 'edit', createdAt: now() });
    return { session: detailOf(session, 'edit') };
  });
  route('GET', '/sessions/{id}/shares', 'user', (_req, [id]) => sharesOf(requireSession(id, me(), 'owner')[0]));
  route('DELETE', '/sessions/{id}/shares/me', 'user', (_req, [id]) => {
    const [session, permission] = requireSession(id, me(), 'view');
    if (permission === 'owner') throw validation({}, 'Die Session gehört dir. Du kannst sie löschen oder übertragen.');
    session.shares.delete(me());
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
    session.shares.set(userId, { permission: permission as SharePermission, createdAt: now() });
    return sharesOf(session);
  });
  route('DELETE', '/sessions/{id}/shares/{userId}', 'user', (_req, [id, userIdRaw]) => {
    const [session] = requireSession(id, me(), 'owner');
    session.shares.delete(Number(userIdRaw));
    return sharesOf(session);
  });
  for (const [kind, column] of [['public-link', 'publicToken'], ['edit-link', 'editToken']] as const) {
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
  route('GET', '/public/{token}', 'public', (_req, [token]) => {
    const session = byPublicToken(token);
    return {
      session: {
        title: metaOf(session.data).title, data: structuredClone(session.data), version: session.version, updatedAt: session.updatedAt,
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
  route('POST', '/join/{token}', 'user', (_req, [token]) => {
    const session = [...api.sessions.values()].find((s) => s.editToken === token);
    if (!session) throw notFound('Dieser Link ist ungültig oder wurde deaktiviert.');
    if (session.ownerId !== me()) session.shares.set(me(), { permission: 'edit', createdAt: now() });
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
  /** The session's attachments; with `usedOnly` (view permission, public link) only those its plan refers to. */
  const visibleAttachments = (session: FakeSession, usedOnly: boolean): FakeAttachment[] => {
    const all = api.attachments.get(session.id) ?? [];
    if (!usedOnly) return all;
    const used = referencedIds(session.data);
    return all.filter((attachment) => used.has(attachment.attachmentId));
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
      files = visibleAttachments(source, true);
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
    const attachment = visibleAttachments(byPublicToken(token), true).find((a) => a.attachmentId === attachmentId);
    if (!attachment) throw notFound('Anhang nicht gefunden.');
    return fileResponse(attachment);
  });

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
    if (typeof b.isActive === 'boolean') user.isActive = b.isActive;
    return { user: adminUser(user) };
  });
  route('DELETE', '/admin/users/{id}', 'admin', (_req, [idRaw]) => {
    const user = adminTarget(idRaw);
    if (user.id === me()) throw validation({}, 'Du kannst dich nicht selbst löschen.');
    if (user.role === 'admin' && user.isActive && activeAdminsExcept(user.id) < 1) {
      throw validation({}, 'Es muss mindestens eine aktive Admin-Person geben.');
    }
    let transferredSessions = 0;
    for (const session of api.sessions.values()) {
      session.shares.delete(user.id);
      if (session.ownerId === user.id) {
        session.ownerId = me();
        session.shares.delete(me());
        transferredSessions += 1;
      }
    }
    api.users.delete(user.id);
    return { ok: true, transferredSessions };
  });
  route('POST', '/admin/users/{id}/reset-link', 'admin', (_req, [idRaw]) => {
    const user = adminTarget(idRaw);
    for (const [token, reset] of api.resetTokens) if (reset.userId === user.id && !reset.usedAt) api.resetTokens.delete(token);
    const token = randomToken();
    const expiresAt = new Date(clock + 7 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    api.resetTokens.set(token, { userId: user.id, expiresAt, usedAt: null });
    return { token, expiresAt };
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
    return { invite: inviteOut(invite), token: invite.token };
  }, 201);
  route('DELETE', '/admin/invites/{id}', 'admin', (_req, [idRaw]) => {
    const index = api.invites.findIndex((i) => i.id === Number(idRaw));
    if (index < 0) throw notFound('Einladung nicht gefunden.');
    api.invites.splice(index, 1);
    return { ok: true };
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
      editToken: seed.editToken ?? null,
      commitId: seed.commitId ?? null,
      shares: new Map(Object.entries(seed.shares ?? {}).map(([userId, permission]) => [Number(userId), { permission, createdAt }])),
      live: { version: 0, updatedAt: null, updatedBy: null, state: null },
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
    return detailOf(session, permission);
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
