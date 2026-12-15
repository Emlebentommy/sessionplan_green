/**
 * usePlannerShortcuts — Space and Live Mode: it starts Live Mode and stops a
 * run of this device, but never a shared run (a stray key on the page would
 * end it for everyone; the bar's stop button does that, with an undo toast).
 */
import { fireEvent, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { usePlannerShortcuts } from '@/hooks/usePlannerShortcuts';

const setup = (overrides: { isPlayModeActive: boolean; isPlayModeSharedControl?: boolean }) => {
  const activatePlayMode = vi.fn();
  const deactivatePlayMode = vi.fn();
  renderHook(() =>
    usePlannerShortcuts({
      blockTypes: [],
      dayIds: ['d1'],
      planHasItems: true,
      isAvailable: true,
      activatePlayMode,
      deactivatePlayMode,
      addItem: vi.fn(),
      addBlockOfType: vi.fn(),
      addDay: vi.fn(() => null),
      selectDay: vi.fn(),
      closeSession: vi.fn(),
      openStartTime: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      ...overrides,
    }),
  );
  const space = () => fireEvent.keyDown(window, { key: ' ', code: 'Space' });
  return { activatePlayMode, deactivatePlayMode, space };
};

describe('Space and Live Mode', () => {
  it('starts Live Mode', () => {
    const { activatePlayMode, space } = setup({ isPlayModeActive: false });
    expect(space()).toBe(false);
    expect(activatePlayMode).toHaveBeenCalledOnce();
  });

  it('stops a run of this device', () => {
    const { deactivatePlayMode, space } = setup({ isPlayModeActive: true });
    space();
    expect(deactivatePlayMode).toHaveBeenCalledOnce();
  });

  it('never stops a shared run, and leaves the key to scrolling', () => {
    const { deactivatePlayMode, space } = setup({ isPlayModeActive: true, isPlayModeSharedControl: true });
    expect(space()).toBe(true);
    expect(deactivatePlayMode).not.toHaveBeenCalled();
  });
});
