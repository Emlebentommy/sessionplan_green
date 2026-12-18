/**
 * Undo grouping of typing (useWorkshop): the edits of one text field form one
 * undo step per burst – a pause of 1.5 s or 15 s of typing start a new one,
 * leaving the field ends it. Other changes keep the 500 ms window.
 */
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UNDO_TEXT_IDLE_MS, UNDO_TEXT_MAX_MS, useWorkshop } from '@/hooks/useWorkshop';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { serveSession, stopServing, type ServedSession } from './planner-session';

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

const tick = (ms = 0) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0);
});

describe('undo steps while typing', () => {
  let served: ServedSession;

  beforeEach(() => {
    clearAllStorage();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    served = serveSession(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Start', notes: '' }), makeBlock({ id: 'b2', title: 'Pause' })] }));
  });

  afterEach(() => {
    stopServing();
    vi.useRealTimers();
  });

  const open = async () => {
    const hook = renderHook(() => useWorkshop(served.source), { wrapper });
    await tick();
    expect(hook.result.current.isLoading).toBe(false);
    return hook;
  };
  type Hook = Awaited<ReturnType<typeof open>>;
  const notes = (hook: Hook) => hook.result.current.workshop.items[0].notes;
  /** Types `text` one character at a time, `gapMs` apart. */
  const type = async (hook: Hook, text: string, gapMs: number, from = notes(hook)) => {
    for (let i = 1; i <= text.length; i += 1) {
      act(() => hook.result.current.updateItem('b1', { notes: from + text.slice(0, i) }));
      await tick(gapMs);
    }
  };
  /** Number of undo steps until nothing is left. */
  const undoAll = (hook: Hook) => {
    let steps = 0;
    while (hook.result.current.canUndo) {
      act(() => { hook.result.current.undo(); });
      steps += 1;
    }
    return steps;
  };

  it('makes one step of a burst of typing', async () => {
    const hook = await open();
    act(() => hook.result.current.beginTextBurst('b1', 'notes'));
    await type(hook, 'Begrüßung und Vorstellungsrunde', 200);
    act(() => hook.result.current.endTextBurst());
    expect(notes(hook)).toBe('Begrüßung und Vorstellungsrunde');
    expect(hook.result.current.latestUndoKey).toMatch(/^text:b1:notes:\d+$/);
    expect(undoAll(hook)).toBe(1);
    expect(notes(hook)).toBe('');
    // Redo brings the whole burst back.
    act(() => { hook.result.current.redo(); });
    expect(notes(hook)).toBe('Begrüßung und Vorstellungsrunde');
  });

  it('starts a new step after a pause of 1.5 s', async () => {
    const hook = await open();
    act(() => hook.result.current.beginTextBurst('b1', 'notes'));
    await type(hook, 'Hallo', 200);
    await tick(UNDO_TEXT_IDLE_MS + 500);
    await type(hook, ' Welt', 200);
    act(() => hook.result.current.endTextBurst());
    act(() => { hook.result.current.undo(); });
    expect(notes(hook)).toBe('Hallo');
    act(() => { hook.result.current.undo(); });
    expect(notes(hook)).toBe('');
  });

  it('starts a new step when the field was left, even right away', async () => {
    const hook = await open();
    act(() => hook.result.current.beginTextBurst('b1', 'notes'));
    await type(hook, 'Eins', 100);
    act(() => hook.result.current.endTextBurst());
    act(() => hook.result.current.beginTextBurst('b1', 'notes'));
    await type(hook, ' Zwei', 100);
    act(() => hook.result.current.endTextBurst());
    expect(undoAll(hook)).toBe(2);
  });

  it('never makes one step of more than 15 s of typing', async () => {
    const hook = await open();
    act(() => hook.result.current.beginTextBurst('b1', 'notes'));
    // 80 characters, one every 200 ms: 16 s.
    await type(hook, 'x'.repeat(80), 200);
    act(() => hook.result.current.endTextBurst());
    expect(80 * 200).toBeGreaterThan(UNDO_TEXT_MAX_MS);
    expect(undoAll(hook)).toBe(2);
  });

  it('keeps bursts of different fields and items apart', async () => {
    const hook = await open();
    act(() => hook.result.current.beginTextBurst('b1', 'notes'));
    await type(hook, 'Notiz', 100);
    act(() => hook.result.current.endTextBurst());
    act(() => hook.result.current.beginTextBurst('b1', 'title'));
    act(() => hook.result.current.updateItem('b1', { title: 'Start!' }));
    act(() => hook.result.current.endTextBurst());
    // Another item while a burst runs: its own key.
    act(() => hook.result.current.beginTextBurst('b1', 'notes'));
    act(() => hook.result.current.updateItem('b2', { duration: 30 }));
    expect(hook.result.current.latestUndoKey).toBe('item:b2');
    act(() => hook.result.current.endTextBurst());
    expect(undoAll(hook)).toBe(3);
  });

  it('keeps the 500 ms window for other changes of an item', async () => {
    const hook = await open();
    act(() => hook.result.current.updateItem('b1', { duration: 20 }));
    await tick(200);
    act(() => hook.result.current.updateItem('b1', { duration: 25 }));
    await tick(400);
    // 600 ms after the first change: a new step (the window does not slide).
    act(() => hook.result.current.updateItem('b1', { duration: 30 }));
    expect(undoAll(hook)).toBe(2);
    expect(hook.result.current.workshop.items[0].duration).toBe(15);
  });
});
