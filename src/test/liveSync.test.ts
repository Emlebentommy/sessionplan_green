import { describe, expect, it, vi } from 'vitest';
import { createLiveChannel, toLiveSnapshot, type LiveSnapshot } from '@/lib/liveSync';

const snapshot = (version: number, offsetMs: number, state: unknown = { version }): LiveSnapshot => ({
  live: { version, updatedAt: null, updatedBy: null, state },
  serverMs: 1_000_000 + offsetMs,
  localMs: 1_000_000,
});

describe('createLiveChannel', () => {
  it('keeps the newest version and tells readers only about changes', () => {
    const channel = createLiveChannel();
    const listener = vi.fn();
    channel.subscribe(listener);
    const first = snapshot(2, 0);
    channel.publish(first);
    channel.publish(snapshot(1, 0));
    channel.publish(snapshot(2, 0));
    expect(channel.latest()).toBe(first);
    expect(listener).toHaveBeenCalledOnce();
    channel.publish(snapshot(3, 0));
    expect(channel.latest()?.live.version).toBe(3);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('measures the server clock offset as the median of the last answers', () => {
    const channel = createLiveChannel();
    expect(channel.skewMs()).toBe(0);
    [100, 120, 5_000, 110, 90].forEach((offset, index) => channel.publish(snapshot(index + 1, offset)));
    expect(channel.skewMs()).toBe(110);
  });

  it('reports a change of the polling wish once', () => {
    const channel = createLiveChannel();
    const listener = vi.fn();
    channel.onFastPollingChange(listener);
    channel.setFastPolling(true);
    channel.setFastPolling(true);
    expect(channel.wantsFastPolling()).toBe(true);
    channel.setFastPolling(false);
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('toLiveSnapshot', () => {
  it('reads an answer with live and serverTime, also the public one without updatedBy', () => {
    expect(toLiveSnapshot({ live: { version: 1, updatedAt: null, state: null }, serverTime: '2026-12-14T10:00:00.500Z' }, 0, 1_000))
      .toEqual({ live: { version: 1, updatedAt: null, updatedBy: null, state: null }, serverMs: Date.parse('2026-12-14T10:00:00.500Z'), localMs: 500 });
    expect(toLiveSnapshot({}, 0, 0)).toBeNull();
    expect(toLiveSnapshot({ live: { version: 1, updatedAt: null, updatedBy: null, state: null }, serverTime: 'later' }, 0, 0)).toBeNull();
  });
});
