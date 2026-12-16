import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLiveDay, type UseLiveDayOptions } from '@/hooks/useLiveDay';
import { removeDay } from '@/lib/workshop-days';
import { MINUTE_MS } from '@/lib/liveSchedule';
import { PLAY_MODE_TICK_MS } from '@/lib/timing';
import { createEmptyWorkshop, WorkshopData, WorkshopItem } from '@/types/workshop';

const block = (id: string, duration = 60): WorkshopItem => ({
  id,
  type: 'block',
  blockTypeId: null,
  title: id,
  duration,
  notes: '',
  material: '',
});

const plan = (): WorkshopData => ({
  ...createEmptyWorkshop(),
  workshop: { title: 'Retreat', description: '', date: '2026-10-12', startTime: '09:00' },
  items: [block('a')],
  days: [
    { id: 'day-1' },
    { id: 'day-2', date: '2026-10-13', startTime: '09:00', items: [block('b')] },
    { id: 'day-3', date: null, startTime: null, items: [block('c', 10), block('d', 10)] },
  ],
});

const tick = (ms = PLAY_MODE_TICK_MS) => act(() => { vi.advanceTimersByTime(ms); });

const SNAPSHOT_SOURCE = { kind: 'snapshot' as const, data: plan() };

const renderLive = (initial: WorkshopData, activeDayId = 'day-1', options: Partial<UseLiveDayOptions> = {}) =>
  renderHook(
    (props: { data: WorkshopData; activeDayId: string }) =>
      useLiveDay(props.data, props.activeDayId, { soundsEnabled: false, source: SNAPSHOT_SOURCE, ...options }),
    { initialProps: { data: initial, activeDayId } },
  );

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 9, 12, 8, 0) });
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('useLiveDay', () => {
  it('runs the manually started day, whichever day is visible afterwards', () => {
    const { result, rerender } = renderLive(plan(), 'day-3');

    act(() => result.current.playMode.activate());
    expect(result.current.liveDayId).toBe('day-3');
    expect(result.current.playMode.current?.step.id).toBe('c');

    rerender({ data: plan(), activeDayId: 'day-1' });
    expect(result.current.liveDayId).toBe('day-3');
    expect(result.current.playMode.isActive).toBe(true);
  });

  it('switches steps exactly at the boundary, not up to a tick later', () => {
    const { result } = renderLive(plan(), 'day-3');
    act(() => result.current.playMode.activate());
    act(() => { vi.advanceTimersByTime(10 * MINUTE_MS - PLAY_MODE_TICK_MS + 100); });
    expect(result.current.playMode.current?.step.id).toBe('c');
    act(() => { vi.advanceTimersByTime(PLAY_MODE_TICK_MS - 50); });
    expect(result.current.playMode.current?.step.id).toBe('d');
  });

  it('ends the run when its day is deleted', () => {
    const data = plan();
    const { result, rerender } = renderLive(data, 'day-3');
    act(() => result.current.playMode.activate());

    rerender({ data: removeDay(data, 'day-3'), activeDayId: 'day-1' });

    expect(result.current.playMode.isActive).toBe(false);
    expect(result.current.liveDayId).toBe('day-1');
  });

  it('keeps running when the other days are deleted and one day remains', () => {
    const data: WorkshopData = {
      ...plan(),
      days: [{ id: 'first' }, { id: 'second', items: [block('b')] }],
    };
    const { result, rerender } = renderLive(data, 'first');
    act(() => result.current.playMode.activate());

    rerender({ data: removeDay(data, 'second'), activeDayId: 'day-1' });

    expect(result.current.playMode.isActive).toBe(true);
  });

  it('follows the scheduled day without a manual start', () => {
    vi.setSystemTime(new Date(2026, 9, 13, 9, 30));
    const { result } = renderLive(plan());

    expect(result.current.liveDayId).toBe('day-2');
    expect(result.current.playMode.isActive).toBe(true);
    expect(result.current.playMode.current?.step.id).toBe('b');
  });

  it('without Live Mode (a version preview): no implicit run inside the window, and starting does nothing', () => {
    vi.setSystemTime(new Date(2026, 9, 13, 9, 30));
    const { result } = renderLive(plan(), 'day-1', { enabled: false });

    expect(result.current.playMode.isActive).toBe(false);
    expect(result.current.playMode.current).toBeNull();
    expect(result.current.liveDayId).toBe('day-1');
    act(() => result.current.playMode.activate());
    expect(result.current.playMode.isActive).toBe(false);
    expect(result.current.playMode.jumpTo('b')).toBe(false);
  });

  it('a stop keeps its day off, the next scheduled day starts again', () => {
    vi.setSystemTime(new Date(2026, 9, 12, 9, 30));
    const { result } = renderLive(plan());
    expect(result.current.playMode.isActive).toBe(true);

    act(() => result.current.playMode.deactivate());
    tick();
    expect(result.current.playMode.isActive).toBe(false);

    act(() => { vi.setSystemTime(new Date(2026, 9, 13, 9, 30)); });
    tick();
    expect(result.current.liveDayId).toBe('day-2');
    expect(result.current.playMode.isActive).toBe(true);
  });

  it('a stop outside the scheduled window does not block that window', () => {
    const { result } = renderLive(plan());

    act(() => result.current.playMode.activate());
    act(() => result.current.playMode.deactivate());
    expect(result.current.playMode.isActive).toBe(false);

    act(() => { vi.setSystemTime(new Date(2026, 9, 12, 9, 30)); });
    tick();
    expect(result.current.playMode.isActive).toBe(true);
  });

  it('keeps a run of this device across a reload', () => {
    const first = renderLive(plan(), 'day-3');
    act(() => first.result.current.playMode.activate());
    act(() => first.result.current.playMode.next());
    expect(first.result.current.playMode.current?.step.id).toBe('d');
    first.unmount();

    const second = renderLive(plan(), 'day-1');
    expect(second.result.current.playMode.isActive).toBe(true);
    expect(second.result.current.liveDayId).toBe('day-3');
    expect(second.result.current.playMode.current?.step.id).toBe('d');
  });

  it('extends, pauses and jumps without changing the plan', () => {
    const data = plan();
    const { result } = renderLive(data, 'day-3');
    act(() => result.current.playMode.activate());
    act(() => result.current.playMode.extend(5 * MINUTE_MS));
    expect(result.current.playMode.current!.endMs - result.current.playMode.current!.startMs).toBe(15 * MINUTE_MS);
    act(() => result.current.playMode.togglePause());
    expect(result.current.playMode.schedule?.paused).toBe(true);
    act(() => result.current.playMode.togglePause());
    expect(result.current.playMode.schedule?.paused).toBe(false);
    act(() => { result.current.playMode.jumpTo('d'); });
    expect(result.current.playMode.current?.step.id).toBe('d');
    act(() => result.current.playMode.undo());
    expect(result.current.playMode.current?.step.id).toBe('c');
    expect(data.days![2].items![0].duration).toBe(10);
  });

  it('jumps to an item of another day by starting a run there', () => {
    vi.setSystemTime(new Date(2026, 9, 12, 9, 10));
    const { result } = renderLive(plan());
    expect(result.current.liveDayId).toBe('day-1');
    act(() => { result.current.playMode.jumpTo('d'); });
    expect(result.current.liveDayId).toBe('day-3');
    expect(result.current.playMode.current?.step.id).toBe('d');
  });
});
