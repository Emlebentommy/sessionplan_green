import { renderHook, waitFor, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCsrfToken } from '@/lib/api/client';
import { MEMBERS_VISIBILITY_REFRESH_MS, useSessionMembers } from '@/hooks/useSessionMembers';
import { createFakeApi, type FakeApi } from './fake-api';

let api: FakeApi;
let sessionId: string;

const memberRequests = () => api.requestsTo('GET', `/sessions/${sessionId}/members`);

beforeEach(() => {
  api = createFakeApi({ users: [{ id: 1, name: 'Olga' }, { id: 2, name: 'Alex' }, { id: 3, name: 'Bea' }] });
  sessionId = api.addSession({ ownerId: 1, shares: { 2: 'edit' } }).id;
  setCsrfToken(api.loginAs(1));
  api.install();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setCsrfToken(null);
});

describe('useSessionMembers', () => {
  it('returns null until loaded, then the members; loads only once enabled', async () => {
    const { result, rerender } = renderHook(({ enabled }) => useSessionMembers(sessionId, { enabled }), { initialProps: { enabled: false } });
    expect(result.current).toBeNull();
    expect(memberRequests()).toHaveLength(0);

    rerender({ enabled: true });
    await waitFor(() => expect(result.current?.map((member) => member.name)).toEqual(['Olga', 'Alex']));
    expect(memberRequests()).toHaveLength(1);
  });

  it('makes no request without a stored session (public and snapshot links)', async () => {
    const { result } = renderHook(() => useSessionMembers(null, { enabled: true }));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(result.current).toBeNull();
    expect(api.requests.some((request) => request.path.endsWith('/members'))).toBe(false);
  });

  it('reloads when the refresh key changes, e.g. after a share was removed', async () => {
    const { result, rerender } = renderHook(({ key }) => useSessionMembers(sessionId, { enabled: true, refreshKey: key }), { initialProps: { key: 'a' } });
    await waitFor(() => expect(result.current).toHaveLength(2));
    api.sessions.get(sessionId)!.shares.delete(2);
    rerender({ key: 'b' });
    await waitFor(() => expect(result.current?.map((member) => member.id)).toEqual([1]));
    expect(memberRequests()).toHaveLength(2);
  });

  it('keeps the previous list when a reload fails', async () => {
    const { result, rerender } = renderHook(({ key }) => useSessionMembers(sessionId, { enabled: true, refreshKey: key }), { initialProps: { key: 'a' } });
    await waitFor(() => expect(result.current).toHaveLength(2));
    api.fail({ method: 'GET', path: /\/members$/, status: 500 });
    rerender({ key: 'b' });
    await waitFor(() => expect(memberRequests()).toHaveLength(2));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(result.current).toHaveLength(2);
  });

  it('reloads when the tab becomes visible again, at most once a minute', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { result } = renderHook(() => useSessionMembers(sessionId, { enabled: true }));
    await waitFor(() => expect(result.current).toHaveLength(2));

    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(memberRequests()).toHaveLength(1);

    now += MEMBERS_VISIBILITY_REFRESH_MS + 1;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(memberRequests()).toHaveLength(2));
  });
});
