/**
 * useSessionSharing and useUserSearch against the fake API: optimistic
 * changes that run one after another and undo only what failed, link
 * changes (public link, Ablauf-Link, edit link), reporting the sharing
 * state, and the debounced people search.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import type { TFunction } from 'i18next';
import {
  describeShareError,
  USER_SEARCH_DEBOUNCE_MS,
  useSessionSharing,
  useUserSearch,
  type UseSessionSharingOptions,
} from '@/hooks/useSessionSharing';
import { ApiError, setCsrfToken } from '@/lib/api/client';
import type { SharePermission } from '@/lib/api/types';
import { createFakeApi } from './fake-api';

const i18n = vi.hoisted(() => {
  const t = (key: string, options?: Record<string, unknown>) =>
    options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key;
  return { t, i18n: { language: 'de' } };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => i18n,
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const OLGA = 1;
const ALEX = 2;
const BEA = 3;

const setup = (shares: Record<number, SharePermission> = {}, publicToken: string | null = null) => {
  const api = createFakeApi({
    users: [{ id: OLGA, name: 'Olga' }, { id: ALEX, name: 'Alex' }, { id: BEA, name: 'Bea' }],
  });
  const session = api.addSession({ ownerId: OLGA, shares, publicToken });
  setCsrfToken(api.loginAs(OLGA));
  api.install();
  return { api, sessionId: session.id };
};

const renderSharing = (sessionId: string, options: Partial<UseSessionSharingOptions> = {}) =>
  renderHook((props: UseSessionSharingOptions) => useSessionSharing(sessionId, props), {
    initialProps: { enabled: true, ...options },
  });

const names = (shares: readonly { user: { name: string }; permission: string }[]) =>
  shares.map((share) => `${share.user.name}:${share.permission}`);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('useSessionSharing', () => {
  it('reports the share changes that can change the persons of the plan (wave 6), only once confirmed', async () => {
    const { api, sessionId } = setup({ [BEA]: 'view' });
    const onSessionDataChanged = vi.fn();
    const { result } = renderSharing(sessionId, { onSessionDataChanged });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    // A permission change adds or removes nobody.
    await act(async () => {
      await result.current.changePermission(BEA, 'edit');
    });
    expect(onSessionDataChanged).not.toHaveBeenCalled();

    // A new share: the server adds the account to the persons.
    await act(async () => {
      await result.current.addShare({ id: ALEX, name: 'Alex', email: 'alex@example.org' }, 'view');
    });
    expect(onSessionDataChanged).toHaveBeenCalledTimes(1);
    expect(api.sessions.get(sessionId)!.data.persons!.some((person) => person.userId === ALEX)).toBe(true);

    // A failed removal changes nothing; a confirmed one may take an unassigned person away.
    api.fail({ method: 'DELETE', path: `/sessions/${sessionId}/shares/${ALEX}`, status: 500, times: 1 });
    await act(async () => {
      await result.current.removeShare(ALEX);
    });
    expect(onSessionDataChanged).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.removeShare(ALEX);
    });
    expect(onSessionDataChanged).toHaveBeenCalledTimes(2);
    expect(api.sessions.get(sessionId)!.data.persons!.some((person) => person.userId === ALEX)).toBe(false);

    await act(async () => {
      await result.current.transfer({ id: BEA, name: 'Bea' });
    });
    expect(onSessionDataChanged).toHaveBeenCalledTimes(3);
  });

  it('loads only while enabled', async () => {
    const { api, sessionId } = setup({ [BEA]: 'view' });
    const { result, rerender } = renderSharing(sessionId, { enabled: false });
    expect(result.current.status).toBe('idle');
    expect(api.requests).toHaveLength(0);

    rerender({ enabled: true });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(names(result.current.shares)).toEqual(['Bea:view']);
  });

  it('sends changes one after another and undoes only the one that failed', async () => {
    const { api, sessionId } = setup({ [BEA]: 'edit' });
    const { result } = renderSharing(sessionId);
    await waitFor(() => expect(result.current.status).toBe('ready'));

    api.fail({ method: 'DELETE', path: `/sessions/${sessionId}/shares/${BEA}`, status: 500, delayMs: 200 });
    let removed: Promise<boolean>;
    let added: Promise<boolean>;
    act(() => {
      removed = result.current.removeShare(BEA);
    });
    act(() => {
      added = result.current.addShare({ id: ALEX, name: 'Alex', email: 'alex@example.org' }, 'view');
    });
    // Both show at once; the second request waits for the first answer.
    expect(names(result.current.shares)).toEqual(['Alex:view']);
    expect(result.current.isPending(ALEX)).toBe(true);
    await waitFor(() => expect(api.requestsTo('DELETE', /\/shares\//)).toHaveLength(1));
    expect(api.requestsTo('PUT', /\/shares\//)).toHaveLength(0);

    await act(async () => {
      expect(await removed!).toBe(false);
      expect(await added!).toBe(true);
    });
    expect(names(result.current.shares)).toEqual(['Alex:view', 'Bea:edit']);
    expect(result.current.isPending(ALEX)).toBe(false);
    expect(result.current.isPending(BEA)).toBe(false);
    expect([...api.sessions.get(sessionId)!.shares.keys()].sort()).toEqual([ALEX, BEA]);
    expect(toast.error).toHaveBeenCalledWith('people.removeFailed Bea', { description: 'errors.server' });
  });

  it('takes the server state after the last change', async () => {
    const { api, sessionId } = setup();
    const { result } = renderSharing(sessionId);
    await waitFor(() => expect(result.current.status).toBe('ready'));
    // Someone else added Bea meanwhile; the answer to our change brings her along.
    api.sessions.get(sessionId)!.shares.set(BEA, { permission: 'view', createdAt: '2026-12-14T10:00:00Z' });

    await act(() => result.current.addShare({ id: ALEX, name: 'Alex', email: 'alex@example.org' }, 'edit'));
    expect(names(result.current.shares)).toEqual(['Alex:edit', 'Bea:view']);
  });

  it('switches a link on, keeps the old link while a new one is made, and restores it on failure', async () => {
    const { api, sessionId } = setup({}, 'old-token');
    const { result } = renderSharing(sessionId);
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.publicLink).toEqual({ enabled: true, url: `${window.location.origin}/p/old-token`, pending: null });

    api.fail({ method: 'POST', path: `/sessions/${sessionId}/public-link`, status: 500, delayMs: 20 });
    let regenerated: Promise<boolean>;
    act(() => {
      regenerated = result.current.changeLink('public', 'regenerate');
    });
    expect(result.current.publicLink).toEqual({ enabled: true, url: `${window.location.origin}/p/old-token`, pending: 'regenerate' });
    await act(async () => {
      expect(await regenerated!).toBe(false);
    });
    expect(result.current.publicLink.pending).toBeNull();
    expect(result.current.publicLink.url).toBe(`${window.location.origin}/p/old-token`);

    act(() => {
      void result.current.changeLink('edit', 'enable');
    });
    expect(result.current.editLink).toEqual({ enabled: true, url: null, pending: 'enable' });
    await waitFor(() => expect(result.current.editLink.pending).toBeNull());
    expect(result.current.editLink.url).toBe(`${window.location.origin}/join/${api.sessions.get(sessionId)!.editToken}`);
  });

  it('turns the Ablauf-Link on, renews and turns it off on its own token, and keeps it when that fails', async () => {
    const { api, sessionId } = setup({}, 'public-token');
    const onSharingChanged = vi.fn();
    const { result } = renderSharing(sessionId, { onSharingChanged });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.agendaLink).toEqual({ enabled: false, url: null, pending: null });

    await act(() => result.current.changeLink('agenda', 'enable'));
    const first = api.sessions.get(sessionId)!.agendaToken!;
    expect(first).toEqual(expect.any(String));
    expect(result.current.agendaLink).toEqual({ enabled: true, url: `${window.location.origin}/a/${first}`, pending: null });
    // The other links stay as they were.
    expect(result.current.publicLink.url).toBe(`${window.location.origin}/p/public-token`);
    expect(api.requestsTo('POST', `/sessions/${sessionId}/agenda-link`).map((request) => request.body)).toEqual([{ enabled: true }]);
    expect(onSharingChanged).toHaveBeenLastCalledWith({ isPublic: true, hasAgendaLink: true, hasEditLink: false, shareCount: 0 });
    expect(toast.success).not.toHaveBeenCalled();

    await act(() => result.current.changeLink('agenda', 'regenerate'));
    const second = api.sessions.get(sessionId)!.agendaToken!;
    expect(second).not.toBe(first);
    expect(result.current.agendaLink.url).toBe(`${window.location.origin}/a/${second}`);
    expect(toast.success).toHaveBeenLastCalledWith('links.agenda.regenerateDone');

    api.fail({ method: 'POST', path: `/sessions/${sessionId}/agenda-link`, status: 500 });
    await act(async () => {
      expect(await result.current.changeLink('agenda', 'disable')).toBe(false);
    });
    expect(result.current.agendaLink).toEqual({ enabled: true, url: `${window.location.origin}/a/${second}`, pending: null });
    expect(toast.error).toHaveBeenCalledWith('links.agenda.disableFailed', { description: 'errors.server' });

    await act(() => result.current.changeLink('agenda', 'disable'));
    expect(api.sessions.get(sessionId)!.agendaToken).toBeNull();
    expect(result.current.agendaLink).toEqual({ enabled: false, url: null, pending: null });
    expect(onSharingChanged).toHaveBeenLastCalledWith({ isPublic: true, hasAgendaLink: false, hasEditLink: false, shareCount: 0 });
    // Reported once per change: on, off (renewing changes nothing for the summary).
    expect(onSharingChanged.mock.calls.map(([summary]) => summary.hasAgendaLink)).toEqual([false, true, false]);
  });

  it('reports the sharing state once per change', async () => {
    const { sessionId } = setup({ [BEA]: 'view' });
    const onSharingChanged = vi.fn();
    const { result, rerender } = renderSharing(sessionId, { onSharingChanged });
    await waitFor(() => expect(onSharingChanged).toHaveBeenCalledTimes(1));
    expect(onSharingChanged).toHaveBeenLastCalledWith({ isPublic: false, hasAgendaLink: false, hasEditLink: false, shareCount: 1 });

    // Opening the dialog again loads again; the same state is not reported twice.
    rerender({ enabled: false, onSharingChanged });
    rerender({ enabled: true, onSharingChanged });
    await act(() => result.current.changeLink('public', 'enable'));
    expect(onSharingChanged).toHaveBeenCalledTimes(2);
    expect(onSharingChanged).toHaveBeenLastCalledWith({ isPublic: true, hasAgendaLink: false, hasEditLink: false, shareCount: 1 });
  });

  it('transfers the ownership and leaves a shared session', async () => {
    const { api, sessionId } = setup();
    const onSharingChanged = vi.fn();
    const { result } = renderSharing(sessionId, { onSharingChanged });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    let session: Awaited<ReturnType<typeof result.current.transfer>> = null;
    await act(async () => {
      session = await result.current.transfer({ id: ALEX, name: 'Alex' });
    });
    expect(session).toMatchObject({ permission: 'edit', owner: { id: ALEX, name: 'Alex' } });
    expect(onSharingChanged).toHaveBeenLastCalledWith({ isPublic: false, hasAgendaLink: false, hasEditLink: false, shareCount: 1 });
    expect(result.current.status).toBe('idle');

    await act(async () => {
      expect(await result.current.leave()).toBe(true);
    });
    expect(api.requestsTo('DELETE', `/sessions/${sessionId}/shares/me`)).toHaveLength(1);
    expect(api.sessions.get(sessionId)!.shares.has(OLGA)).toBe(false);
  });
});

describe('useUserSearch', () => {
  it('searches once after typing stops and not for an empty query', async () => {
    vi.useFakeTimers();
    const { api } = setup();
    const { result, rerender } = renderHook(({ query }) => useUserSearch(query), { initialProps: { query: '' } });
    expect(result.current).toEqual({ users: [], isSearching: false, failed: false });

    rerender({ query: 'a' });
    rerender({ query: 'al' });
    rerender({ query: 'ale' });
    expect(result.current.isSearching).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(USER_SEARCH_DEBOUNCE_MS - 1));
    expect(api.requests).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(api.requestsTo('GET', '/users').map((request) => request.query.get('q'))).toEqual(['ale']);
    expect(result.current).toEqual({ users: [{ id: ALEX, name: 'Alex', email: 'person2@example.org' }], isSearching: false, failed: false });

    rerender({ query: '  ' });
    expect(result.current).toEqual({ users: [], isSearching: false, failed: false });
    await act(() => vi.advanceTimersByTimeAsync(USER_SEARCH_DEBOUNCE_MS));
    expect(api.requests).toHaveLength(1);
  });

  it('drops the answer of a search that was superseded, and reports failures', async () => {
    vi.useFakeTimers();
    const { api } = setup();
    api.fail({ method: 'GET', path: '/users', delayMs: 1000 });
    const { result, rerender } = renderHook(({ query }) => useUserSearch(query), { initialProps: { query: 'alex' } });
    await act(() => vi.advanceTimersByTimeAsync(USER_SEARCH_DEBOUNCE_MS));
    expect(api.requestsTo('GET', '/users')).toHaveLength(1);

    rerender({ query: 'bea' });
    await act(() => vi.advanceTimersByTimeAsync(USER_SEARCH_DEBOUNCE_MS));
    expect(result.current.users.map((user) => user.name)).toEqual(['Bea']);
    // The slow answer for "alex" would arrive now.
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(result.current.users.map((user) => user.name)).toEqual(['Bea']);

    api.fail({ method: 'GET', path: '/users', status: 500 });
    rerender({ query: 'bead' });
    await act(() => vi.advanceTimersByTimeAsync(USER_SEARCH_DEBOUNCE_MS));
    expect(result.current).toEqual({ users: [], isSearching: false, failed: true });
  });
});

describe('describeShareError', () => {
  const t = ((key: string) => key) as unknown as TFunction<'share'>;
  it('explains failures in the UI language and stays quiet for a lost login', () => {
    expect(describeShareError(new ApiError({ status: 0, code: 'offline', message: '' }), t)).toBe('errors.offline');
    expect(describeShareError(new ApiError({ status: 0, code: 'timeout', message: '' }), t)).toBe('errors.network');
    expect(describeShareError(new ApiError({ status: 401, code: 'unauthenticated', message: 'Bitte melde dich an.' }), t)).toBeNull();
    expect(describeShareError(new ApiError({ status: 422, code: 'validation', message: 'x', fields: { userId: 'inaktiv' } }), t))
      .toBe('errors.personUnavailable');
    expect(describeShareError(new ApiError({ status: 422, code: 'validation', message: 'x', fields: { permission: 'falsch' } }), t))
      .toBe('falsch');
    expect(describeShareError(new Error('boom'), t)).toBe('errors.unknown');
  });
});
