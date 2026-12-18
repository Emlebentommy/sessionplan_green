/**
 * The planner's sync transport: API answers mapped to load errors, sync
 * failure reasons and plans (with commitId), save bodies and plan statistics.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, setCsrfToken } from '@/lib/api/client';
import { failureReasonForError, fetchLive, fetchPlanVersion, loadPlan, planStats, saveLive, savePlan } from '@/lib/workshopServer';
import { makeBlock, makeWorkshop } from './test-helpers';
import { createFakeApi, type FakeApi } from './fake-api';

const apiError = (status: number, code = 'bad_request') => new ApiError({ status, code: code as never, message: '' });

describe('failureReasonForError', () => {
  it.each([
    [apiError(401, 'unauthenticated'), 'unauthenticated'],
    [apiError(403, 'forbidden'), 'forbidden'],
    [apiError(403, 'csrf'), 'server'],
    [apiError(404, 'not_found'), 'deleted'],
    [apiError(413, 'payload_too_large'), 'rejected'],
    [apiError(422, 'validation'), 'rejected'],
    [apiError(429, 'rate_limited'), 'server'],
    [apiError(503, 'server_error'), 'server'],
    [apiError(0, 'network'), 'server'],
    [new TypeError('boom'), 'server'],
  ] as const)('maps %s to %s', (error, reason) => {
    expect(failureReasonForError(error)).toBe(reason);
  });
});

describe('planStats', () => {
  it('counts the top-level items of all days and leaves dayCount null for one day', () => {
    const plan = makeWorkshop({ items: [makeBlock({ duration: 20 }), makeBlock({ duration: 25 })] });
    expect(planStats(plan)).toEqual({ itemCount: 2, totalDuration: 45, dayCount: null });
    const twoDays = { ...plan, days: [{ id: 'd1' }, { id: 'd2', items: [makeBlock({ duration: 5 })] }] };
    expect(planStats(twoDays)).toEqual({ itemCount: 3, totalDuration: 50, dayCount: 2 });
  });

  it('stays in the range the server accepts', () => {
    expect(planStats(makeWorkshop({ items: [makeBlock({ duration: 5_000_000 })] })).totalDuration).toBe(1_000_000);
  });
});

describe('against the API', () => {
  let api: FakeApi;
  beforeEach(() => {
    api = createFakeApi({ users: [{ id: 1, name: 'Olga' }] });
    setCsrfToken(api.loginAs(1));
    api.install();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setCsrfToken(null);
  });

  it('loads a session with its permission, owner and commitId, repairing negative durations', async () => {
    const session = api.addSession({
      ownerId: 1,
      data: makeWorkshop({ items: [makeBlock({ id: 'neg', duration: -5 })] }),
      version: 4,
      commitId: 'abc',
    });
    const result = await loadPlan({ kind: 'session', id: session.id });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') return;
    expect(result.plan).toMatchObject({ version: 4, commitId: 'abc', info: { permission: 'owner', owner: { id: 1, name: 'Olga' } } });
    expect(result.plan.data.items[0].duration).toBe(0);
  });

  it('tells a missing session from a disabled public link', async () => {
    expect(await loadPlan({ kind: 'session', id: 'missing00000' })).toEqual({ status: 'error', kind: 'notFound' });
    expect(await loadPlan({ kind: 'public', token: 'old' })).toEqual({ status: 'error', kind: 'linkNotFound' });
    api.fail({ path: /^\/sessions\//, network: 'before', times: 2 });
    expect(await loadPlan({ kind: 'session', id: 'missing00000' })).toEqual({ status: 'error', kind: 'network' });
  });

  it('loads the public link as a view without people', async () => {
    api.addSession({ ownerId: 1, data: makeWorkshop(), publicToken: 'tok', version: 3 });
    const result = await loadPlan({ kind: 'public', token: 'tok' });
    expect(result).toMatchObject({ status: 'ok', plan: { version: 3, commitId: null, info: { permission: 'view', owner: null, isPublic: true } } });
    expect(await fetchPlanVersion({ kind: 'public', token: 'tok' })).toMatchObject({
      status: 'ok', version: 3, commitId: null, live: { live: { version: 0, updatedBy: null, state: null } },
    });
  });

  it('saves with baseVersion, stats and commitId, and returns a conflict with the server state', async () => {
    const session = api.addSession({ ownerId: 1, data: makeWorkshop(), version: 2 });
    const data = makeWorkshop({ items: [makeBlock({ duration: 15 })] });
    expect(await savePlan(session.id, data, 2, 'first')).toEqual({ status: 'saved', version: 3 });
    expect(api.requestsTo('PUT', `/sessions/${session.id}`)[0].body).toEqual({
      data: JSON.parse(JSON.stringify(data)),
      baseVersion: 2,
      stats: { itemCount: 1, totalDuration: 15, dayCount: null },
      commitId: 'first',
    });

    const conflict = await savePlan(session.id, makeWorkshop(), 2, 'second');
    expect(conflict).toMatchObject({ status: 'conflict', plan: { version: 3, commitId: 'first' } });
    expect(await fetchPlanVersion({ kind: 'session', id: session.id })).toMatchObject({ status: 'ok', version: 3, commitId: 'first' });
  });

  it('reports a gone session while polling', async () => {
    expect(await fetchPlanVersion({ kind: 'session', id: 'missing00000' })).toEqual({ status: 'gone' });
  });
});

describe('shared live state', () => {
  let api: FakeApi;

  beforeEach(() => {
    api = createFakeApi({ users: [{ name: 'Olga' }, { name: 'Vera' }] });
    api.loginAs(1);
    setCsrfToken(api.csrfToken);
    api.install();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setCsrfToken(null);
  });

  it('comes with loads and version polls, with the server clock', async () => {
    const session = api.addSession({ ownerId: 1, data: makeWorkshop(), publicToken: 'tok' });
    api.setLiveAs(session.id, 2, { hello: 1 });
    api.serverClockOffsetMs = 90_000;
    const loaded = await loadPlan({ kind: 'session', id: session.id });
    expect(loaded.status === 'ok' && loaded.plan.live).toMatchObject({ live: { version: 1, updatedBy: { id: 2, name: 'Vera' }, state: { hello: 1 } } });
    const snapshot = loaded.status === 'ok' ? loaded.plan.live! : null;
    expect(Math.abs(snapshot!.serverMs - snapshot!.localMs - 90_000)).toBeLessThan(1_000);
    const publicVersion = await fetchPlanVersion({ kind: 'public', token: 'tok' });
    expect(publicVersion).toMatchObject({ live: { live: { version: 1, updatedBy: null, state: { hello: 1 } } } });
    expect(await fetchLive({ kind: 'public', token: 'tok' })).toMatchObject({ live: { version: 1 } });
  });

  it('writes on top of a version and returns a conflict with the current state', async () => {
    const session = api.addSession({ ownerId: 1, data: makeWorkshop() });
    const saved = await saveLive(session.id, { a: 1 }, 0);
    expect(saved).toMatchObject({ status: 'saved', live: { live: { version: 1, state: { a: 1 }, updatedBy: { id: 1 } } } });
    expect(await saveLive(session.id, { a: 2 }, 0)).toMatchObject({ status: 'conflict', live: { live: { version: 1, state: { a: 1 } } } });
    // The plan's own version is untouched.
    expect(api.sessions.get(session.id)!.version).toBe(1);
  });

  it('refuses writes without edit permission', async () => {
    const session = api.addSession({ ownerId: 2, data: makeWorkshop(), shares: { 1: 'view' } });
    expect(await saveLive(session.id, { a: 1 }, 0)).toEqual({ status: 'failed', reason: 'forbidden' });
  });
});
