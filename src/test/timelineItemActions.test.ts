import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTimelineItemActions } from '@/hooks/useTimelineItemActions';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

const titleInput = (id: string) => {
  const input = document.createElement('input');
  input.setAttribute('data-block-title-input', '');
  input.setAttribute('data-block-id', id);
  document.body.appendChild(input);
  return input;
};

describe('useTimelineItemActions: adding into a group or room', () => {
  it('adds the block at the end of the container and focuses its title', () => {
    vi.useFakeTimers();
    const onAddItem = vi.fn((_item: object, _parentId?: string) => 'new-id');
    const { result } = renderHook(() =>
      useTimelineItemActions({ items: [], onDeleteItem: vi.fn(), onAddItem, onInsertItemAfter: vi.fn() }));

    result.current.handleAddChildBlock('group-1');
    const input = titleInput('new-id');
    vi.runAllTimers();

    expect(onAddItem).toHaveBeenCalledWith(expect.objectContaining({ type: 'block', title: 'block.newBlock' }), 'group-1');
    expect(onAddItem.mock.calls[0][0]).not.toHaveProperty('laneIndex');
    expect(input).toHaveFocus();
  });

  it('puts a block for a room into that room', () => {
    vi.useFakeTimers();
    const onAddItem = vi.fn((_item: object, _parentId?: string) => 'room-block');
    const { result } = renderHook(() =>
      useTimelineItemActions({ items: [], onDeleteItem: vi.fn(), onAddItem, onInsertItemAfter: vi.fn() }));

    result.current.handleAddChildBlock('breakout-1', 2);
    const input = titleInput('room-block');
    vi.runAllTimers();

    expect(onAddItem).toHaveBeenCalledWith(expect.objectContaining({ laneIndex: 2 }), 'breakout-1');
    expect(input).toHaveFocus();
  });
});
