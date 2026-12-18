/**
 * Two small shared pieces of the history sheet: the accessible Tabs
 * primitive (extracted from the MCP instructions) and „Im Plan zeigen“
 * (lib/itemReveal): containers around an item expand, the card flashes for a
 * moment and its title gets the focus.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Tabs } from '@/components/primitives/tabs';
import { findAncestorIds, REVEAL_FLASH_CLASS, REVEAL_FLASH_MS, revealItemInDom, useRevealExpand } from '@/lib/itemReveal';
import { makeBlock, makeGroup } from './test-helpers';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const TabsHarness = ({ keepMounted = false }: { keepMounted?: boolean }) => {
  const [value, setValue] = useState<'a' | 'b' | 'c'>('a');
  return (
    <Tabs<'a' | 'b' | 'c'>
      items={[{ value: 'a', label: 'Eins' }, { value: 'b', label: 'Zwei' }, { value: 'c', label: 'Drei' }]}
      value={value}
      onValueChange={setValue}
      label="Beispiel"
      keepMounted={keepMounted}
      renderPanel={(tab) => <input aria-label={`Feld ${tab}`} />}
    />
  );
};

describe('Tabs', () => {
  it('a tablist with roving focus: arrows wrap, Home and End, panels labelled by their tab', () => {
    render(<TabsHarness />);
    const [one, two, three] = screen.getAllByRole('tab');
    expect(screen.getByRole('tablist', { name: 'Beispiel' })).toHaveAttribute('aria-orientation', 'horizontal');
    expect(one).toHaveAttribute('tabindex', '0');
    expect(two).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel', { name: 'Eins' })).toHaveAttribute('id', one.getAttribute('aria-controls'));

    fireEvent.keyDown(one, { key: 'ArrowLeft' });
    expect(three).toHaveAttribute('aria-selected', 'true');
    expect(three).toHaveFocus();
    fireEvent.keyDown(three, { key: 'ArrowRight' });
    expect(one).toHaveFocus();
    fireEvent.keyDown(one, { key: 'End' });
    expect(three).toHaveFocus();
    fireEvent.keyDown(three, { key: 'Home' });
    expect(one).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(two);
    expect(screen.getByRole('tabpanel', { name: 'Zwei' })).toBeInTheDocument();
    // Hidden panels render nothing by default.
    expect(screen.queryByLabelText('Feld a')).toBeNull();
  });

  it('tabs are 44 px tall on touch screens (as the other controls of the history sheet)', () => {
    render(<TabsHarness />);
    for (const tab of screen.getAllByRole('tab')) expect(tab).toHaveClass('[@media(pointer:coarse)]:min-h-11');
  });

  it('keeps hidden panels mounted on request', () => {
    render(<TabsHarness keepMounted />);
    fireEvent.change(screen.getByLabelText('Feld a'), { target: { value: 'bleibt' } });
    fireEvent.click(screen.getAllByRole('tab')[1]);
    expect(screen.getByLabelText('Feld a', { selector: 'input' })).toHaveValue('bleibt');
    expect(screen.getByLabelText('Feld a').closest('[role="tabpanel"]')).toHaveAttribute('hidden');
  });
});

/** A group that renders its children only while expanded, like GroupCard. */
const Group = ({ id, children }: { id: string; children: React.ReactNode }) => {
  const [expanded, setExpanded] = useState(false);
  useRevealExpand(id, setExpanded);
  return <div data-item-id={id}>{expanded && children}</div>;
};

describe('„Im Plan zeigen“', () => {
  it('finds the containers around an item', () => {
    const inner = makeBlock({ id: 'inner' });
    const items = [makeBlock({ id: 'top' }), makeGroup([makeGroup([inner], { id: 'g2' })], { id: 'g1' })];
    expect(findAncestorIds(items, 'inner')).toEqual(['g1', 'g2']);
    expect(findAncestorIds(items, 'top')).toEqual([]);
    expect(findAncestorIds(items, 'missing')).toBeNull();
  });

  it('expands the group, flashes the card for a moment and focuses its title without selecting it', async () => {
    render(
      <Group id="g1">
        <div data-item-id="b1">
          <input data-block-title-input="" data-block-id="b1" defaultValue="Antrag" aria-label="Titel" />
        </div>
      </Group>,
    );
    expect(document.querySelector('[data-item-id="b1"]')).toBeNull();
    // Render as a browser does (not batched into act), so the expanded group appears between frames.
    const actEnvironment = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
    let shown: HTMLElement | null = null;
    try {
      shown = await revealItemInDom('b1', ['g1']);
    } finally {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
    const card = document.querySelector('[data-item-id="b1"]');
    expect(shown).toBe(card);
    expect(card).toHaveClass(REVEAL_FLASH_CLASS);
    const title = screen.getByLabelText('Titel') as HTMLInputElement;
    expect(title).toHaveFocus();
    expect(title.selectionStart).toBe(title.selectionEnd);
  });

  it('the outline goes after a moment', async () => {
    render(<div data-item-id="b1" />);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => {
      await revealItemInDom('b1');
    });
    const card = document.querySelector('[data-item-id="b1"]')!;
    expect(card).toHaveClass(REVEAL_FLASH_CLASS);
    // Without a title input the card itself takes the focus.
    expect(card).toHaveFocus();
    vi.advanceTimersByTime(REVEAL_FLASH_MS + 10);
    expect(card).not.toHaveClass(REVEAL_FLASH_CLASS);
  });

  it('falls back to the nearest shown container', async () => {
    render(<div data-item-id="g9" />);
    let shown: HTMLElement | null = null;
    await act(async () => {
      shown = await revealItemInDom('never-rendered', ['g9']);
    });
    expect(shown).toBe(document.querySelector('[data-item-id="g9"]'));
  });
});
