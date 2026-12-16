/**
 * Live Mode against the (fake) server: one shared run for owner and editors,
 * followers who cannot change it, optimistic writes that rebase on a 409, the
 * server clock offset, and the fast polling wish.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLiveDay } from '@/hooks/useLiveDay';
import { setCsrfToken } from '@/lib/api/client';
import { createLiveChannel, type LiveChannel } from '@/lib/liveSync';
import { fetchLive, type AgendaSource, type WorkshopSource } from '@/lib/workshopServer';
import { hashString } from '@/lib/hash';
import { parseLiveRun } from '@/lib/liveRun';
import { MINUTE_MS } from '@/lib/liveSchedule';
import { createEmptyWorkshop, type WorkshopData, type WorkshopItem } from '@/types/workshop';
import { toast } from 'sonner';
import { createFakeApi, type FakeApi } from './fake-api';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }) }));

const block = (id: string, duration = 10): WorkshopItem => ({
  id, type: 'block', blockTypeId: null, title: id.toUpperCase(), duration, notes: '', material: '',
});

const plan = (): WorkshopData => ({
  ...createEmptyWorkshop(),
  workshop: { title: 'Rehearsal', description: '', date: null, startTime: null },
  items: [block('a'), block('b'), block('c')],
});

let api: FakeApi;
let sessionId: string;

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

/** A channel primed like the planner's sync does after loading. */
const primedChannel = async (source: WorkshopSource): Promise<LiveChannel> => {
  const channel = createLiveChannel();
  const snapshot = await fetchLive(source as Exclude<WorkshopSource, { kind: 'snapshot' | 'version' }>);
  if (snapshot) channel.publish(snapshot);
  return channel;
};

const renderLive = (source: WorkshopSource, channel: LiveChannel, canEdit: boolean) =>
  renderHook(() => useLiveDay(plan(), 'day-1', { soundsEnabled: false, source, canEdit, liveChannel: channel }));

const serverRun = () => parseLiveRun(api.sessions.get(sessionId)!.live.state);

beforeEach(() => {
  vi.mocked(toast).mockClear();
  vi.mocked(toast.info).mockClear();
  vi.useFakeTimers({ now: new Date(2026, 9, 12, 14, 0) });
  localStorage.clear();
  api = createFakeApi({ users: [{ name: 'Olga' }, { name: 'Edda' }, { name: 'Vera' }] });
  sessionId = api.addSession({ ownerId: 1, data: plan(), publicToken: 'pub', shares: { 2: 'edit', 3: 'view' } }).id;
  api.install();
});

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  vi.useRealTimers();
});

describe('a shared run', () => {
  it('is written for everyone and followed, not controlled, with view permission', async () => {
    setCsrfToken(api.loginAs(1));
    const source: WorkshopSource = { kind: 'session', id: sessionId };
    const ownerChannel = await primedChannel(source);
    const owner = renderLive(source, ownerChannel, true);
    act(() => owner.result.current.playMode.activate());
    await flush();
    expect(owner.result.current.playMode.isShared).toBe(true);
    expect(serverRun()?.endedAt).toBeNull();
    expect(api.sessions.get(sessionId)!.version).toBe(1);

    setCsrfToken(api.loginAs(3));
    const viewerChannel = await primedChannel(source);
    const viewer = renderLive(source, viewerChannel, false);
    expect(viewer.result.current.playMode.isFollowing).toBe(true);
    expect(viewer.result.current.playMode.canControl).toBe(false);
    expect(viewer.result.current.playMode.controlledBy).toEqual({ id: 1, name: 'Olga' });
    expect(viewer.result.current.playMode.current?.step.id).toBe('a');

    // Following: actions change nothing, stop only hides it on this device.
    act(() => viewer.result.current.playMode.next());
    expect(api.requestsTo('PUT', `/sessions/${sessionId}/live`)).toHaveLength(1);
    act(() => viewer.result.current.playMode.deactivate());
    expect(viewer.result.current.playMode.isActive).toBe(false);
    expect(viewer.result.current.playMode.isHidden).toBe(true);
    act(() => viewer.result.current.playMode.activate());
    expect(viewer.result.current.playMode.isActive).toBe(true);

    // The owner moves on; the next poll brings it.
    setCsrfToken(api.loginAs(1));
    act(() => owner.result.current.playMode.next());
    await flush();
    const polled = await fetchLive({ kind: 'public', token: 'pub' });
    act(() => viewerChannel.publish(polled!));
    expect(viewer.result.current.playMode.current?.step.id).toBe('b');
  });

  it('tells the activity log what each action did (event hint of PUT …/live)', async () => {
    setCsrfToken(api.loginAs(1));
    const source: WorkshopSource = { kind: 'session', id: sessionId };
    const owner = renderLive(source, await primedChannel(source), true);
    const events = () => api.requestsTo('PUT', `/sessions/${sessionId}/live`).map((put) => (put.body as { event?: unknown }).event ?? null);
    const run = async (action: () => void) => {
      act(action);
      await flush();
    };
    await run(() => owner.result.current.playMode.activate()); // start: derived by the server
    await run(() => owner.result.current.playMode.next());
    await run(() => owner.result.current.playMode.extend(2 * MINUTE_MS));
    await run(() => owner.result.current.playMode.togglePause());
    await run(() => owner.result.current.playMode.togglePause());
    await run(() => { owner.result.current.playMode.jumpTo('a'); });
    await run(() => owner.result.current.playMode.previousStep());
    await run(() => owner.result.current.playMode.setAutoAdvance(false));
    await run(() => owner.result.current.playMode.undo()); // a replace: no hint
    await run(() => owner.result.current.playMode.deactivate()); // stop: derived by the server
    expect(events()).toEqual([
      null,
      { type: 'next', itemId: 'b' },
      { type: 'extend', ms: 2 * MINUTE_MS },
      { type: 'pause' },
      { type: 'resume' },
      { type: 'jump', itemId: 'a' },
      { type: 'previous', itemId: 'a' }, // nothing before „A“: „A“ starts again
      { type: 'setAutoAdvance', value: false },
      null,
      null,
    ]);
  });

  it('rebases an action on a newer state after a conflict', async () => {
    setCsrfToken(api.loginAs(1));
    const source: WorkshopSource = { kind: 'session', id: sessionId };
    const channel = await primedChannel(source);
    const owner = renderLive(source, channel, true);
    act(() => owner.result.current.playMode.activate());
    await flush();

    // Edda extends meanwhile; the owner has not polled yet.
    const shared = serverRun()!;
    api.setLiveAs(sessionId, 2, { ...shared, extendMs: { a: 5 * MINUTE_MS }, ops: [...shared.ops, 'edda1'] });

    act(() => owner.result.current.playMode.extend(MINUTE_MS));
    await flush();
    await flush();

    const puts = api.requestsTo('PUT', `/sessions/${sessionId}/live`);
    expect(puts.map((put) => (put.body as { baseVersion: number }).baseVersion)).toEqual([0, 1, 2]);
    expect(serverRun()?.extendMs.a).toBe(6 * MINUTE_MS);
    expect(owner.result.current.playMode.syncState).toBe('synced');
    expect(owner.result.current.playMode.current!.endMs - owner.result.current.playMode.current!.startMs).toBe(16 * MINUTE_MS);
  });

  it('replaces a follower’s own run when a shared one starts', async () => {
    setCsrfToken(api.loginAs(3));
    const source: WorkshopSource = { kind: 'session', id: sessionId };
    const channel = await primedChannel(source);
    const viewer = renderLive(source, channel, false);
    act(() => viewer.result.current.playMode.activate());
    expect(viewer.result.current.playMode.isShared).toBe(false);
    expect(viewer.result.current.playMode.canControl).toBe(true);
    act(() => { vi.advanceTimersByTime(3 * MINUTE_MS); });

    const now = Date.now();
    api.setLiveAs(sessionId, 1, {
      v: 1, runId: 'shared1', dayId: 'day-1', origin: now - 15 * MINUTE_MS, anchor: null, extendMs: {},
      pausedAt: null, autoAdvance: true, endedAt: null, ops: [],
    });
    const polled = await fetchLive(source as Exclude<WorkshopSource, { kind: 'snapshot' | 'version' }>);
    act(() => channel.publish(polled!));
    expect(viewer.result.current.playMode.isFollowing).toBe(true);
    expect(viewer.result.current.playMode.current?.step.id).toBe('b');
    expect(toast.info).toHaveBeenCalledOnce();
    expect(toast.info).toHaveBeenCalledWith('toast.followingShared', { position: 'bottom-center' });
  });

  it('says nothing when a shared run is simply found on loading', async () => {
    setCsrfToken(api.loginAs(1));
    const source: WorkshopSource = { kind: 'session', id: sessionId };
    const owner = renderLive(source, await primedChannel(source), true);
    act(() => owner.result.current.playMode.activate());
    await flush();

    // The viewer's channel is empty at first, as in the planner before the first poll.
    setCsrfToken(api.loginAs(3));
    const channel = createLiveChannel();
    const viewer = renderLive(source, channel, false);
    expect(viewer.result.current.playMode.isFollowing).toBe(false);
    const polled = await fetchLive(source as Exclude<WorkshopSource, { kind: 'snapshot' | 'version' }>);
    act(() => channel.publish(polled!));
    expect(viewer.result.current.playMode.isFollowing).toBe(true);
    expect(toast.info).not.toHaveBeenCalled();
  });

  it('stops a shared run with an undo toast that brings it back for everyone', async () => {
    setCsrfToken(api.loginAs(1));
    const source: WorkshopSource = { kind: 'session', id: sessionId };
    const owner = renderLive(source, await primedChannel(source), true);
    act(() => owner.result.current.playMode.activate());
    await flush();
    act(() => owner.result.current.playMode.deactivate());
    await flush();
    expect(owner.result.current.playMode.isActive).toBe(false);
    expect(serverRun()?.endedAt).not.toBeNull();
    expect(toast).toHaveBeenCalledWith('toast.stoppedShared', expect.objectContaining({ position: 'bottom-center' }));
    const options = vi.mocked(toast).mock.calls.at(-1)![1] as unknown as { action: { onClick: () => void } };
    act(() => options.action.onClick());
    await flush();
    expect(owner.result.current.playMode.isActive).toBe(true);
    expect(serverRun()?.endedAt).toBeNull();
  });

  it('uses the server clock', async () => {
    setCsrfToken(api.loginAs(1));
    api.serverClockOffsetMs = 4 * MINUTE_MS;
    const source: WorkshopSource = { kind: 'session', id: sessionId };
    const channel = await primedChannel(source);
    const owner = renderLive(source, channel, true);
    expect(owner.result.current.playMode.skewMs).toBe(4 * MINUTE_MS);
    act(() => owner.result.current.playMode.activate());
    await flush();
    expect(serverRun()?.origin).toBe(Date.now() + 4 * MINUTE_MS);
  });

  it('asks for fast polling while a run is shared or running', async () => {
    setCsrfToken(api.loginAs(1));
    const source: WorkshopSource = { kind: 'session', id: sessionId };
    const channel = await primedChannel(source);
    const owner = renderLive(source, channel, true);
    expect(channel.wantsFastPolling()).toBe(false);
    act(() => owner.result.current.playMode.activate());
    await flush();
    expect(channel.wantsFastPolling()).toBe(true);
    act(() => owner.result.current.playMode.deactivate());
    await flush();
    expect(channel.wantsFastPolling()).toBe(false);
    expect(serverRun()?.endedAt).not.toBeNull();
  });

  it('stops fast polling once the last step is over, and the run soon after', async () => {
    setCsrfToken(api.loginAs(1));
    const source: WorkshopSource = { kind: 'session', id: sessionId };
    const channel = await primedChannel(source);
    const owner = renderLive(source, channel, true);
    act(() => owner.result.current.playMode.activate());
    await flush();
    expect(channel.wantsFastPolling()).toBe(true);
    // 3 × 10 minutes: over after 30 minutes.
    act(() => { vi.advanceTimersByTime(31 * MINUTE_MS); });
    expect(owner.result.current.playMode.schedule?.ended).toBe(true);
    expect(channel.wantsFastPolling()).toBe(false);
    act(() => { vi.advanceTimersByTime(31 * MINUTE_MS); });
    expect(owner.result.current.playMode.isActive).toBe(false);
  });

  it('is followed through the Ablauf-Link, whose own run is stored under a hash of its token', async () => {
    api.sessions.get(sessionId)!.agendaToken = 'agenda-token';
    const source: AgendaSource = { kind: 'agenda', token: 'agenda-token' };
    const channel = createLiveChannel();
    channel.publish((await fetchLive(source))!);
    const visitor = renderHook(() =>
      useLiveDay(plan(), 'day-1', { soundsEnabled: false, source, canEdit: false, liveChannel: channel }));
    act(() => visitor.result.current.playMode.activate());
    expect(visitor.result.current.playMode.isActive).toBe(true);
    expect(visitor.result.current.playMode.isShared).toBe(false);
    expect(api.requestsTo('PUT', /\/live$/)).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(`sp:live:a:${hashString('agenda-token')}`)!).run.runId).toBeTruthy();
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '');
    expect(keys.some((key) => key.includes('agenda-token'))).toBe(false);

    // The owner starts a shared run: the next poll of /api/agenda/{token}/live brings it.
    setCsrfToken(api.loginAs(1));
    const ownerSource: WorkshopSource = { kind: 'session', id: sessionId };
    const owner = renderLive(ownerSource, await primedChannel(ownerSource), true);
    act(() => owner.result.current.playMode.activate());
    await flush();
    act(() => owner.result.current.playMode.next());
    await flush();
    const polled = await fetchLive(source);
    act(() => channel.publish(polled!));
    expect(visitor.result.current.playMode.isFollowing).toBe(true);
    expect(visitor.result.current.playMode.current?.step.id).toBe('b');
    expect(api.requestsTo('GET', '/agenda/agenda-token/live').length).toBeGreaterThan(0);
  });

  it('stays on this device for the public link without a shared run', async () => {
    const source: WorkshopSource = { kind: 'public', token: 'pub' };
    const channel = await primedChannel(source);
    const visitor = renderLive(source, channel, false);
    act(() => visitor.result.current.playMode.activate());
    expect(visitor.result.current.playMode.isActive).toBe(true);
    expect(visitor.result.current.playMode.isShared).toBe(false);
    expect(api.requestsTo('PUT', /\/live$/)).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem('sp:live:p:pub')!).run.runId).toBeTruthy();
  });
});
