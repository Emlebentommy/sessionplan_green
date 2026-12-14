import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  apiFetch,
  ApiError,
  parseRetryAfterMs,
  setCsrfRejectedHandler,
  setCsrfToken,
  setUnauthenticatedHandler,
} from '@/lib/api/client';

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const stubFetch = (impl: (url: string, init: RequestInit) => Promise<Response>) => {
  const fetchMock = vi.fn(impl);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

const catchError = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
};

beforeEach(() => {
  setCsrfToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setUnauthenticatedHandler(null);
  setCsrfRejectedHandler(null);
});

describe('apiFetch request', () => {
  it('sends GET requests to /api with same-origin cookies and the X-Requested-With header, without CSRF token', async () => {
    setCsrfToken('csrf-1');
    const fetchMock = stubFetch(async () => jsonResponse(200, { sessions: [] }));

    await expect(apiFetch('/sessions')).resolves.toEqual({ sessions: [] });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/sessions');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Requested-With']).toBe('sessionplan');
    expect(headers['X-CSRF-Token']).toBeUndefined();
    expect(init.body).toBeUndefined();
  });

  it('adds the CSRF token and a JSON body to writing requests', async () => {
    setCsrfToken('csrf-2');
    const fetchMock = stubFetch(async () => jsonResponse(200, { ok: true }));

    await apiFetch('/sessions/abc/duplicate', { method: 'POST', body: { title: 'Kopie' } });

    const [, init] = fetchMock.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    expect(headers['X-CSRF-Token']).toBe('csrf-2');
    expect(headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body as string)).toEqual({ title: 'Kopie' });
  });

  it('returns undefined for an empty body', async () => {
    stubFetch(async () => new Response(null, { status: 204 }));
    await expect(apiFetch('/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });
});

describe('apiFetch error mapping', () => {
  it('keeps code, message and fields of a 422 answer', async () => {
    stubFetch(async () => jsonResponse(422, {
      error: 'validation',
      message: 'Bitte prüfe deine Eingaben.',
      fields: { email: 'Diese E-Mail-Adresse ist bereits registriert.' },
    }));

    const error = await catchError(apiFetch('/auth/register', { method: 'POST', body: {} }));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 422,
      code: 'validation',
      message: 'Bitte prüfe deine Eingaben.',
      fields: { email: 'Diese E-Mail-Adresse ist bereits registriert.' },
    });
  });

  it('exposes the whole error body, e.g. the session of a 409 conflict', async () => {
    stubFetch(async () => jsonResponse(409, { error: 'conflict', message: 'Geändert.', session: { id: 'abc', version: 4 } }));
    const error = (await catchError(apiFetch('/sessions/abc', { method: 'PUT', body: {} }))) as ApiError;
    expect(error.code).toBe('conflict');
    expect(error.body?.session).toEqual({ id: 'abc', version: 4 });
  });

  it('reads Retry-After of a 429 answer', async () => {
    stubFetch(async () => jsonResponse(429, { error: 'rate_limited', message: 'Zu viele Versuche.' }, { 'Retry-After': '120' }));
    const error = (await catchError(apiFetch('/auth/login', { method: 'POST', body: {} }))) as ApiError;
    expect(error).toMatchObject({ status: 429, code: 'rate_limited', retryAfterMs: 120_000 });
  });

  it('derives the code from the status when the body is not JSON', async () => {
    stubFetch(async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    const error = (await catchError(apiFetch('/sessions'))) as ApiError;
    expect(error).toMatchObject({ status: 502, code: 'server_error' });
  });

  it('rejects a successful answer that is not JSON', async () => {
    stubFetch(async () => new Response('<html></html>', { status: 200 }));
    await expect(apiFetch('/sessions')).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('maps a failed fetch to status 0 "network", or "offline" when the browser is offline', async () => {
    stubFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(apiFetch('/sessions')).rejects.toMatchObject({ status: 0, code: 'network', isNetworkError: true });

    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(apiFetch('/sessions')).rejects.toMatchObject({ status: 0, code: 'offline' });
    onLine.mockRestore();
  });

  it('gives up after the time limit with status 0 "timeout"', async () => {
    vi.useFakeTimers();
    stubFetch((_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));

    const result = catchError(apiFetch('/sessions', { timeoutMs: 1_000 }));
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await result).toMatchObject({ status: 0, code: 'timeout' });
  });

  it('rejects with the abort reason, not an ApiError, when the caller aborts', async () => {
    stubFetch((_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const controller = new AbortController();

    const result = catchError(apiFetch('/users?q=a', { signal: controller.signal }));
    controller.abort();
    const error = await result;

    expect(error).not.toBeInstanceOf(ApiError);
    expect((error as DOMException).name).toBe('AbortError');
  });

  it('retries GET requests on 503 when asked to, honouring Retry-After', async () => {
    vi.useFakeTimers();
    let calls = 0;
    stubFetch(async () => {
      calls += 1;
      return calls === 1
        ? jsonResponse(503, { error: 'server_error', message: 'Wartung' }, { 'Retry-After': '2' })
        : jsonResponse(200, { ok: true });
    });

    const result = apiFetch('/auth/state', { retries: 1 });
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(result).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it('never retries writing requests', async () => {
    const fetchMock = stubFetch(async () => jsonResponse(503, { error: 'server_error', message: 'Wartung' }));
    await expect(apiFetch('/sessions', { method: 'POST', body: {}, retries: 3 })).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('apiFetch auth callbacks', () => {
  it('calls the unauthenticated handler for a 401 outside /auth/', async () => {
    const handler = vi.fn();
    setUnauthenticatedHandler(handler);
    stubFetch(async () => jsonResponse(401, { error: 'unauthenticated', message: 'Bitte anmelden.' }));

    await expect(apiFetch('/sessions')).rejects.toMatchObject({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(1);

    await expect(apiFetch('/auth/login', { method: 'POST', body: {} })).rejects.toMatchObject({ status: 401 });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('calls the CSRF handler for a 403 "csrf" but not for other 403 answers', async () => {
    const handler = vi.fn();
    setCsrfRejectedHandler(handler);
    stubFetch(async (url) => (url.endsWith('/a')
      ? jsonResponse(403, { error: 'csrf', message: 'Sicherheitsprüfung fehlgeschlagen.' })
      : jsonResponse(403, { error: 'forbidden', message: 'Nur ansehen.' })));

    await expect(apiFetch('/a', { method: 'POST' })).rejects.toMatchObject({ code: 'csrf' });
    await expect(apiFetch('/b', { method: 'POST' })).rejects.toMatchObject({ code: 'forbidden' });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('unregistering only removes the own handler', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const unregisterFirst = setUnauthenticatedHandler(first);
    setUnauthenticatedHandler(second);
    unregisterFirst();
    stubFetch(async () => jsonResponse(401, { error: 'unauthenticated', message: '' }));

    await expect(apiFetch('/me')).rejects.toBeInstanceOf(ApiError);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('parseRetryAfterMs', () => {
  it('parses delta seconds and HTTP dates', () => {
    expect(parseRetryAfterMs('30')).toBe(30_000);
    expect(parseRetryAfterMs('Wed, 21 Oct 2026 07:28:30 GMT', Date.parse('Wed, 21 Oct 2026 07:28:00 GMT'))).toBe(30_000);
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs('soon')).toBeNull();
  });
});
