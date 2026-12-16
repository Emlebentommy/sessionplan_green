import { useEffect } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkshop } from '@/hooks/useWorkshop';
import type { WorkshopSource } from '@/lib/workshopServer';
import { getDays } from '@/lib/workshop-days';
import { clearAllStorage } from './test-helpers';
import { serveSession, stopServing } from './planner-session';
import { createEmptyWorkshop, WorkshopData } from '@/types/workshop';

type Hook = ReturnType<typeof useWorkshop>;

function Probe({ source, onReady }: { source: WorkshopSource; onReady: (hook: Hook) => void }) {
  const hook = useWorkshop(source);
  useEffect(() => onReady(hook), [hook, onReady]);
  return null;
}

const newBlock = (title: string) => ({
  type: 'block' as const,
  blockTypeId: null,
  title,
  duration: 20,
  notes: '',
  material: '',
});

const twoDayPlan = (): WorkshopData => ({
  ...createEmptyWorkshop(),
  workshop: { title: 'Retreat', description: '', date: '2026-10-12', startTime: '09:00' },
  items: [{ ...newBlock('First'), id: 'a' }],
  days: [{ id: 'day-1' }, { id: 'day-2', date: '2026-10-13', startTime: '10:00', items: [{ ...newBlock('Second'), id: 'b' }] }],
});

/** Renders the planner state for `source` and waits until its plan has loaded. */
const renderProbe = async (source: WorkshopSource) => {
  let hook!: Hook;
  render(
    <MemoryRouter>
      <Probe source={source} onReady={(next) => { hook = next; }} />
    </MemoryRouter>,
  );
  await waitFor(() => expect(hook.isLoading).toBe(false));
  return () => hook;
};

/** An own session: editable. */
const renderSession = (data: WorkshopData = createEmptyWorkshop()) => renderProbe(serveSession(data).source);

describe('useWorkshop with multiple days', () => {
  beforeEach(() => {
    clearAllStorage();
    window.history.replaceState(null, '', '/');
  });
  afterEach(stopServing);

  it('adds a day and routes new items and metadata to the active day', async () => {
    const hook = await renderSession();
    act(() => { hook().addItem(newBlock('Day one')); });
    act(() => { hook().addDay(); });

    expect(hook().days).toHaveLength(2);
    expect(hook().activeDayId).toBe(hook().days[1].id);
    expect(hook().dayWorkshop.items).toHaveLength(0);

    act(() => { hook().addItem(newBlock('Day two')); });
    act(() => { hook().updateMetadata({ startTime: '13:00', title: 'Retreat', description: 'Tag zwei' }); });

    const days = getDays(hook().workshop);
    expect(days[0].items.map((i) => i.title)).toEqual(['Day one']);
    expect(days[1].items.map((i) => i.title)).toEqual(['Day two']);
    expect(hook().workshop.workshop.startTime).toBeNull();
    expect(days[1].startTime).toBe('13:00');
    expect(days[1].description).toBe('Tag zwei');
    expect(hook().workshop.workshop.description).toBe('');
    expect(hook().dayWorkshop.workshop.description).toBe('Tag zwei');
    expect(hook().workshop.workshop.title).toBe('Retreat');
  });

  it('routes a block added in the same batch to the day just added', async () => {
    const hook = await renderSession();
    act(() => { hook().addItem(newBlock('Day one')); });
    act(() => {
      hook().addDay();
      hook().addItem(newBlock('Day two'));
    });

    const days = getDays(hook().workshop);
    expect(days[0].items.map((i) => i.title)).toEqual(['Day one']);
    expect(days[1].items.map((i) => i.title)).toEqual(['Day two']);
  });

  it('shows the affected day after undo', async () => {
    const hook = await renderSession();
    act(() => { hook().addItem(newBlock('Day one')); });
    act(() => { hook().addDay(); });
    act(() => { hook().addItem(newBlock('Day two')); });
    act(() => { hook().setActiveDay(hook().days[0].id); });

    act(() => { hook().undo(); });
    expect(hook().activeDayId).toBe(hook().days[1].id);
    expect(hook().dayWorkshop.items).toHaveLength(0);
  });

  it('opens the day requested by ?day= and mirrors the selection into the URL', async () => {
    window.history.replaceState(null, '', '/snapshot?day=2');
    const hook = await renderProbe({ kind: 'snapshot', data: twoDayPlan() });

    await waitFor(() => expect(hook().activeDayId).toBe('day-2'));
    expect(hook().dayWorkshop.items.map((i) => i.title)).toEqual(['Second']);
    expect(hook().dayWorkshop.workshop.startTime).toBe('10:00');

    act(() => { hook().setActiveDay('day-1'); });
    await waitFor(() => expect(window.location.search).toBe(''));
    act(() => { hook().setActiveDay('day-2'); });
    await waitFor(() => expect(window.location.search).toBe('?day=2'));
  });

  it('waits for a session to load before it opens the day requested by ?day=', async () => {
    window.history.replaceState(null, '', '/s/abc?day=2');
    const hook = await renderSession(twoDayPlan());

    await waitFor(() => expect(hook().activeDayId).toBe('day-2'));
    expect(window.location.search).toBe('?day=2');
  });

  it('never drops ?day= from the URL while opening a day', async () => {
    window.history.replaceState(null, '', '/snapshot?day=2');
    const replaceState = vi.spyOn(window.history, 'replaceState');
    const hook = await renderProbe({ kind: 'snapshot', data: twoDayPlan() });
    await waitFor(() => expect(hook().activeDayId).toBe('day-2'));

    const urls = replaceState.mock.calls.map(([, , url]) => url).filter(Boolean).map(String);
    replaceState.mockRestore();
    expect(urls.filter((url) => !url.includes('day=2'))).toEqual([]);
  });

  it('updates an item on another day without switching the view', async () => {
    const hook = await renderSession(twoDayPlan());

    act(() => { hook().updateItem('b', { duration: 25 }); });
    expect(hook().activeDayId).toBe('day-1');
    expect(getDays(hook().workshop)[1].items[0].duration).toBe(25);
  });

  it('applies function updates to the item as it is then (uploads finishing together keep both files)', async () => {
    const hook = await renderSession(twoDayPlan());
    act(() => {
      // Two late updates in one batch, each from the same (now stale) render.
      hook().updateItem('a', (item) => ({ fieldValues: { ...item.fieldValues, f1: 'eins' } }));
      hook().updateItem('a', (item) => ({ fieldValues: { ...item.fieldValues, f2: 'zwei' } }));
    });
    expect(getDays(hook().workshop)[0].items[0].fieldValues).toEqual({ f1: 'eins', f2: 'zwei' });
  });

  it('collapses back to a single-day plan when a day is removed', async () => {
    const hook = await renderSession(twoDayPlan());

    act(() => { hook().removeDay('day-2'); });
    expect(hook().workshop.days).toBeUndefined();
    expect(hook().workshop.items.map((i) => i.title)).toEqual(['First']);
  });
});

describe('useWorkshop redo state', () => {
  beforeEach(() => {
    clearAllStorage();
    window.history.replaceState(null, '', '/');
  });
  afterEach(stopServing);

  it('can redo after an undo, until a new change', async () => {
    const hook = await renderSession();
    expect(hook().canRedo).toBe(false);

    act(() => { hook().addItem(newBlock('One')); });
    expect(hook().canRedo).toBe(false);
    act(() => { hook().undo(); });
    expect(hook().canRedo).toBe(true);

    act(() => { hook().redo(); });
    expect(hook().canRedo).toBe(false);
    expect(hook().workshop.items.map((item) => item.title)).toEqual(['One']);

    act(() => { hook().undo(); });
    expect(hook().canRedo).toBe(true);
    act(() => { hook().addItem(newBlock('Two')); });
    expect(hook().canRedo).toBe(false);
  });
});
