/**
 * apiFetch — the one HTTP entry point for the JSON API under `/api`.
 *
 * - Same-origin cookies (`credentials: 'same-origin'`), JSON in and out.
 * - Always sends `X-Requested-With: sessionplan`; every non-GET/HEAD/OPTIONS
 *   request also carries `X-CSRF-Token` from the module-level token that the
 *   AuthProvider keeps current ({@link setCsrfToken}).
 * - Every failure becomes an {@link ApiError}: HTTP errors keep the server's
 *   `{ error, message, fields }`; network problems use status 0 with code
 *   `network`, `timeout` or `offline`.
 * - A 401 from any endpoint outside `/auth/` calls the registered
 *   unauthenticated handler (the AuthProvider then drops the user and
 *   RequireAuth redirects to the login page). A 403 `csrf` calls the CSRF
 *   handler (the AuthProvider re-reads the auth state to get a fresh token).
 */

export const API_BASE = '/api';

/** Default time limit of a request (ms). */
export const DEFAULT_TIMEOUT_MS = 15_000;

/** Error codes of docs/API.md plus the client-side ones (status 0 / bad body). */
export type ApiErrorCode =
  | 'bad_request'
  | 'unauthenticated'
  | 'forbidden'
  | 'csrf'
  | 'not_found'
  | 'method_not_allowed'
  | 'conflict'
  | 'setup_done'
  | 'payload_too_large'
  | 'validation'
  | 'rate_limited'
  | 'server_error'
  /** 409: e-mail sending is not ready (`problem` in the body names the cause). */
  | 'mail_unavailable'
  /** 409: SMTP settings come from the server environment or mail is switched off. */
  | 'mail_locked'
  /** 409: the SMTP password cannot be stored encrypted (no key available). */
  | 'mail_secret_unavailable'
  /**
   * 403 on saving a session: only the owner may change who reads a restricted
   * field (`fields[].visibleTo`, or persons/teams that would widen it).
   */
  | 'visibility_owner_only'
  /** 409 on capturing or keeping a version: 50 manual versions already exist. */
  | 'version_limit'
  /** 409 on capturing: the version does not fit into the session's version storage. */
  | 'version_quota'
  /** 409 on deleting an attachment that a saved version still holds. */
  | 'in_version'
  | 'network'
  | 'timeout'
  | 'offline'
  | 'invalid_response';

/** Shape of every error body the server sends. */
interface ErrorBody {
  error?: unknown;
  message?: unknown;
  fields?: unknown;
}

/** A failed API request. Thrown by {@link apiFetch} and every function in `src/lib/api`. */
export class ApiError extends Error {
  /** HTTP status; 0 when no response arrived (network, timeout, offline). */
  readonly status: number;
  readonly code: ApiErrorCode;
  /** Per-field validation messages (German, from the server) for 422 responses. */
  readonly fields?: Record<string, string>;
  /** `Retry-After` in milliseconds (429 and some 5xx), null if absent. */
  readonly retryAfterMs: number | null;
  /** The full parsed error body, e.g. `{ session }` of a 409 conflict. */
  readonly body: Record<string, unknown> | null;

  constructor(init: {
    status: number;
    code: ApiErrorCode;
    message: string;
    fields?: Record<string, string>;
    retryAfterMs?: number | null;
    body?: Record<string, unknown> | null;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.fields = init.fields;
    this.retryAfterMs = init.retryAfterMs ?? null;
    this.body = init.body ?? null;
  }

  /** True for status 0 errors (no response): worth retrying later. */
  get isNetworkError(): boolean {
    return this.status === 0 && (this.code === 'network' || this.code === 'timeout' || this.code === 'offline');
  }
}

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError;

// ── Auth plumbing (set by the AuthProvider) ──────────────────────────────────

let csrfToken: string | null = null;
let unauthenticatedHandler: (() => void) | null = null;
let csrfRejectedHandler: (() => void) | null = null;

/** Token of the current login; sent as `X-CSRF-Token` on every writing request. */
export const setCsrfToken = (token: string | null): void => {
  csrfToken = token;
};

export const getCsrfToken = (): string | null => csrfToken;

/**
 * Registers the callback for a 401 outside `/auth/` (login expired or ended
 * elsewhere). Returns an unregister function. Only one handler is active.
 */
export const setUnauthenticatedHandler = (handler: (() => void) | null): (() => void) => {
  unauthenticatedHandler = handler;
  return () => {
    if (unauthenticatedHandler === handler) unauthenticatedHandler = null;
  };
};

/** Registers the callback for a 403 `csrf` answer. Returns an unregister function. */
export const setCsrfRejectedHandler = (handler: (() => void) | null): (() => void) => {
  csrfRejectedHandler = handler;
  return () => {
    if (csrfRejectedHandler === handler) csrfRejectedHandler = null;
  };
};

// ── Helpers ───────────────────────────────────────────────────────────────────

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const isWriting = (method: string): boolean => !['GET', 'HEAD', 'OPTIONS'].includes(method);

/** Headers for an API request (also used by `fetch(…, { keepalive })` callers). */
export const buildApiHeaders = (method: HttpMethod, hasBody: boolean): Record<string, string> => {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'sessionplan',
  };
  if (hasBody) headers['Content-Type'] = 'application/json';
  if (isWriting(method) && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  return headers;
};

/** Retry-After as delta-seconds or HTTP date → milliseconds; null if absent/invalid. */
export const parseRetryAfterMs = (value: string | null, now = Date.now()): number | null => {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
};

const STATUS_CODES: Record<number, ApiErrorCode> = {
  400: 'bad_request',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  413: 'payload_too_large',
  422: 'validation',
  429: 'rate_limited',
};

const KNOWN_CODES = new Set<string>([
  'bad_request', 'unauthenticated', 'forbidden', 'csrf', 'not_found', 'method_not_allowed', 'conflict',
  'setup_done', 'payload_too_large', 'validation', 'rate_limited', 'server_error',
  'mail_unavailable', 'mail_locked', 'mail_secret_unavailable', 'visibility_owner_only',
  'version_limit', 'version_quota', 'in_version',
]);

const codeFor = (status: number, body: ErrorBody | null): ApiErrorCode => {
  const raw = body?.error;
  if (typeof raw === 'string' && KNOWN_CODES.has(raw)) return raw as ApiErrorCode;
  return STATUS_CODES[status] ?? (status >= 500 ? 'server_error' : 'bad_request');
};

const toFields = (value: unknown): Record<string, string> | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const fields: Record<string, string> = {};
  for (const [key, message] of Object.entries(value as Record<string, unknown>)) {
    if (typeof message === 'string') fields[key] = message;
  }
  return fields;
};

const networkError = (code: 'network' | 'timeout' | 'offline'): ApiError =>
  new ApiError({
    status: 0,
    code,
    message: code === 'timeout'
      ? 'Der Server hat nicht rechtzeitig geantwortet.'
      : code === 'offline'
        ? 'Keine Internetverbindung.'
        : 'Der Server ist nicht erreichbar.',
  });

/** A fetch that produced no response: offline if the browser says so, else a network failure. */
const classifyFetchError = (): ApiError =>
  networkError(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'network');

const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');

const isAuthPath = (path: string): boolean => path === '/auth' || path.startsWith('/auth/');

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const RETRYABLE_STATUSES = new Set([502, 503, 504]);

export interface ApiFetchOptions {
  method?: HttpMethod;
  /**
   * Serialised as JSON. A `FormData` body (file uploads) is sent as is: the
   * browser sets the multipart Content-Type. Omit for requests without a body.
   */
  body?: unknown;
  /** Aborting rejects with the abort reason (a DOMException), not with an ApiError. */
  signal?: AbortSignal;
  /** Time limit in ms (default {@link DEFAULT_TIMEOUT_MS}); exceeding it gives ApiError `timeout`. */
  timeoutMs?: number;
  /** `fetch(…, { keepalive: true })` so the request survives page unload (body ≤ 64 KB). */
  keepalive?: boolean;
  /**
   * Extra attempts for GET requests after a network error, timeout or
   * 502/503/504 (default 0). Waits `Retry-After` or 500 ms · 2^attempt.
   */
  retries?: number;
}

/**
 * Sends a request to `${API_BASE}${path}` and returns the parsed JSON body
 * (`undefined` for empty responses). `path` starts with `/`, e.g. `/sessions`;
 * callers encode path segments with `encodeURIComponent`.
 *
 * @throws {ApiError} for every HTTP error and network failure.
 */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { method = 'GET', retries = 0 } = options;
  const maxAttempts = method === 'GET' ? retries + 1 : 1;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestOnce<T>(path, options);
    } catch (error) {
      const retryable = error instanceof ApiError && (error.isNetworkError || RETRYABLE_STATUSES.has(error.status));
      if (!retryable || attempt + 1 >= maxAttempts || options.signal?.aborted) throw error;
      await wait((error as ApiError).retryAfterMs ?? 500 * 2 ** attempt);
    }
  }
}

async function requestOnce<T>(
  path: string,
  { method = 'GET', body, signal, timeoutMs = DEFAULT_TIMEOUT_MS, keepalive }: ApiFetchOptions,
): Promise<T> {
  if (signal?.aborted) throw abortReason(signal);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort, { once: true });

  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      // No JSON Content-Type for FormData: the browser adds the multipart boundary.
      headers: buildApiHeaders(method, body !== undefined && !isFormData),
      body: isFormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
      keepalive,
    });
  } catch {
    if (signal?.aborted) throw abortReason(signal);
    if (timedOut) throw networkError('timeout');
    throw classifyFetchError();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }

  let text: string;
  try {
    text = await response.text();
  } catch {
    if (signal?.aborted) throw abortReason(signal);
    throw timedOut ? networkError('timeout') : classifyFetchError();
  }
  let parsed: unknown = undefined;
  let parseFailed = false;
  if (text !== '') {
    try {
      parsed = JSON.parse(text);
    } catch {
      parseFailed = true;
    }
  }

  if (!response.ok) {
    const errorBody = !parseFailed && parsed && typeof parsed === 'object' ? (parsed as ErrorBody & Record<string, unknown>) : null;
    const error = new ApiError({
      status: response.status,
      code: codeFor(response.status, errorBody),
      message: typeof errorBody?.message === 'string' ? errorBody.message : `HTTP ${response.status}`,
      fields: toFields(errorBody?.fields),
      retryAfterMs: parseRetryAfterMs(response.headers.get('Retry-After')),
      body: errorBody,
    });
    if (error.status === 401 && !isAuthPath(path)) unauthenticatedHandler?.();
    if (error.status === 403 && error.code === 'csrf') csrfRejectedHandler?.();
    throw error;
  }

  if (parseFailed) {
    throw new ApiError({ status: response.status, code: 'invalid_response', message: 'Die Antwort des Servers ist kein gültiges JSON.' });
  }
  return parsed as T;
}
