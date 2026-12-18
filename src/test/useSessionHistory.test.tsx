/**
 * The data of the history sheet (useSessionHistory) against the fake API,
 * with fake timers: first page and paging, refresh merges by id (a merged
 * entry in place, new ones on top, older pages kept), the person filter,
 * stale answers ignored, aborting on close, 403, live refresh (throttled
 * after version changes, every 30 s, on becoming visible) and the version
 * actions.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCsrfToken } from '@/lib/api/client';
import type { ActivityEntry } from '@/lib/api/types';
import {
  ACTIVITY_REFRESH_THROTTLE_MS,
  HISTORY_POLL_MS,
  mergeFirstPage,
  useSessionHistory,
  type HistoryTab,
} from '@/modules/history/useSessionHistory';
import { createFakeApi, type FakeApi } from './fake-api';

const tick = (ms = 0) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0);
});

let api: FakeApi;
let sessionId: string;
let listeners: Set<(version: number) => void>;
const subscribe = (listener: (version: number) => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const bumpVersion = () => listeners.forEach((listener) => listener(2));
const activityGets = () => api.requestsTo('GET', `/sessions/${sessionId}/activity`);

const add = (name: string, actorId = 1, endedAt?: string) =>
  api.addActivity(sessionId, { actorId, changes: [{ type: 'category.added', name }], ...(endedAt && { endedAt }) });

const renderHistory = (props: { open?: boolean; tab?: HistoryTab; onForbidden?: () => void } = {}) =>
  renderHook(
    ({ open, tab }: { open: boolean; tab: HistoryTab }) =>
      useSessionHistory({ sessionId, open, tab, subscribeServerVersion: subscribe, onForbidden: props.onForbidden }),
    { initialProps: { open: props.open ?? true, tab: props.tab ?? 'activity' } },
  );
const names = (entries: ActivityEntry[]) => entries.map((entry) => (entry.changes[0] as { name: string }).name);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  api = createFakeApi({ users: [{ id: 1, name: 'Olga' }, { id: 2, name: 'Alex' }, { id: 3, name: 'Bea' }] });
  sessionId = api.addSession({ ownerId: 1, shares: { 2: 'edit', 3: 'view' } }).id;
  setCsrfToken(api.loginAs(1));
  api.install();
  listeners = new Set();
});

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  vi.useRealTimers();
});

describe('mergeFirstPage', () => {
  const e = (id: number, tag = '') => ({ id, tag });
  it('replaces by id, prepends newer, keeps older pages, drops what vanished in the fresh range', () => {
    const loaded = [e(9), e(8, 'old'), e(7), e(3), e(2)];
    const fresh = [e(10), e(8, 'merged'), e(7)];
    expect(mergeFirstPage(loaded, fresh, true)).toEqual([e(10), e(8, 'merged'), e(7), e(3), e(2)]);
    // Without more pages the fresh page is everything.
    expect(mergeFirstPage(loaded, fresh, false)).toEqual(fresh);
    expect(mergeFirstPage([], fresh, true)).toEqual(fresh);
  });
});

describe('activity', () => {
  it('loads the first page on open, pages with nextBefore, and merges a refresh', async () => {
    for (let i = 0; i < 35; i += 1) add(`K${i}`);
    const { result } = renderHistory();
    await tick();
    expect(result.current.activity.status).toBe('ready');
    expect(result.current.activity.entries).toHaveLength(30);
    expect(names(result.current.activity.entries)[0]).toBe('K34');
    expect(result.current.activity.hasMore).toBe(true);

    await act(async () => { await result.current.loadMoreActivity(); });
    expect(result.current.activity.entries).toHaveLength(35);
    expect(result.current.activity.hasMore).toBe(false);
    expect(activityGets().at(-1)!.query.get('before')).toBe(String(result.current.activity.entries[29].id));

    // The newest entry is merged on the server (same id), and a new one arrives.
    api.addActivity(sessionId, { actorId: 1, coalesce: true, changes: [{ type: 'category.added', name: 'K35' }] });
    add('K36', 2);
    act(() => result.current.refreshActivity());
    await tick();
    const entries = result.current.activity.entries;
    expect(names(entries).slice(0, 2)).toEqual(['K36', 'K34']);
    expect(entries[1].changes).toHaveLength(2);
    expect(entries).toHaveLength(36);
    expect(result.current.activity.actors.map((actor) => actor.key)).toEqual(['u:2', 'u:1']);
  });

  it('filters by person (a reset), and ignores the answer of the older request', async () => {
    add('von Olga', 1);
    add('von Alex', 2);
    const { result } = renderHistory();
    await tick();
    api.fail({ method: 'GET', path: `/sessions/${sessionId}/activity`, delayMs: 500 });
    act(() => result.current.refreshActivity());
    act(() => result.current.setActor('u:2'));
    await tick(600);
    expect(result.current.activity.actor).toBe('u:2');
    expect(names(result.current.activity.entries)).toEqual(['von Alex']);
    expect(activityGets().at(-1)!.query.get('actor')).toBe('u:2');
    act(() => result.current.setActor(null));
    await tick();
    expect(names(result.current.activity.entries)).toEqual(['von Alex', 'von Olga']);
  });

  it('closing aborts what runs; reopening loads again', async () => {
    add('A');
    const hook = renderHistory({ open: false });
    await tick();
    expect(activityGets()).toHaveLength(0);
    api.fail({ method: 'GET', path: `/sessions/${sessionId}/activity`, delayMs: 1000 });
    hook.rerender({ open: true, tab: 'activity' });
    await tick(10);
    hook.rerender({ open: false, tab: 'activity' });
    await tick(1000);
    expect(hook.result.current.activity.status).toBe('loading');
    hook.rerender({ open: true, tab: 'activity' });
    await tick();
    expect(hook.result.current.activity.status).toBe('ready');
  });

  it('403 is „forbidden“ and tells the planner; other errors can be retried', async () => {
    const onForbidden = vi.fn();
    api.fail({ method: 'GET', path: `/sessions/${sessionId}/activity`, status: 403 });
    const { result } = renderHistory({ onForbidden });
    await tick();
    expect(result.current.activity.status).toBe('forbidden');
    expect(onForbidden).toHaveBeenCalled();

    api.fail({ method: 'GET', path: `/sessions/${sessionId}/activity`, status: 500 });
    act(() => result.current.retryActivity());
    await tick();
    expect(result.current.activity.status).toBe('error');
    act(() => result.current.retryActivity());
    await tick();
    expect(result.current.activity.status).toBe('ready');
  });
});

describe('live refresh while open', () => {
  it('after version changes at most every 3 s, every 30 s, and when the tab shows again', async () => {
    const { result } = renderHistory();
    await tick();
    const start = activityGets().length;
    act(() => {
      bumpVersion();
      bumpVersion();
    });
    await tick(ACTIVITY_REFRESH_THROTTLE_MS);
    expect(activityGets().length).toBe(start + 1);
    act(() => bumpVersion());
    await tick(ACTIVITY_REFRESH_THROTTLE_MS);
    expect(activityGets().length).toBe(start + 2);

    await tick(HISTORY_POLL_MS);
    expect(activityGets().length).toBeGreaterThanOrEqual(start + 3);

    const beforeVisible = activityGets().length;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await tick();
    expect(activityGets().length).toBe(beforeVisible + 1);
    expect(result.current.activity.status).toBe('ready');
  });

  it('nothing while closed', async () => {
    renderHistory({ open: false });
    bumpVersion();
    await tick(HISTORY_POLL_MS * 2);
    expect(activityGets()).toHaveLength(0);
  });
});

describe('versions', () => {
  it('lists, captures (null for an empty name), renames, keeps and deletes', async () => {
    const auto = api.addVersion(sessionId, { kind: 'auto', createdBy: null });
    const { result } = renderHistory({ tab: 'versions' });
    await tick();
    expect(result.current.versions.versions.map((v) => v.kind)).toEqual(['auto']);

    let created: Awaited<ReturnType<typeof result.current.createVersion>> | undefined;
    await act(async () => { created = await result.current.createVersion('  '); });
    expect(api.requestsTo('POST', `/sessions/${sessionId}/versions`)[0].body).toEqual({ name: null });
    expect(result.current.versions.versions.map((v) => v.id)).toEqual([created!.id, auto.id]);

    await act(async () => { await result.current.renameVersion(created!, 'Benannt'); });
    expect(result.current.versions.versions[0].name).toBe('Benannt');
    await act(async () => { await result.current.keepVersion(result.current.versions.versions[1], null); });
    expect(result.current.versions.versions[1].kind).toBe('manual');
    await act(async () => { await result.current.deleteVersion(result.current.versions.versions[0]); });
    expect(result.current.versions.versions.map((v) => v.id)).toEqual([auto.id]);
    // Each action is in the log.
    await tick();
    expect(result.current.activity.entries.map((entry) => entry.changes[0].type)).toEqual([
      'version.deleted', 'version.kept', 'version.renamed', 'version.created',
    ]);
  });

  it('an editor cannot rename or delete someone else’s version (the server says so)', async () => {
    const owners = api.addVersion(sessionId, { name: 'Von Olga', createdBy: 1 });
    setCsrfToken(api.loginAs(2));
    const { result } = renderHistory({ tab: 'versions' });
    await tick();
    expect(result.current.versions.versions[0].can).toEqual({ restore: true, rename: false, keep: false, delete: false });
    await expect(act(async () => { await result.current.deleteVersion(result.current.versions.versions[0]); })).rejects.toMatchObject({ status: 403 });
    expect(api.versionsOf(sessionId).map((v) => v.id)).toEqual([owners.id]);
  });
});
