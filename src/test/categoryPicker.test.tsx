/**
 * R6 (wave 6): both category pickers show each category's colour as a left
 * stripe, like the block card, and offer „Keine Kategorie“ as the last
 * option:
 * - the card menu (BlockTypeSelector) is a single-choice radio menu, writes
 *   nothing for the same choice and names its trigger „Kategorie: …“;
 * - the details dialog/drawer (BlockCategorySelect inside BlockEditDialog)
 *   labels its combobox, shows the stripe in the trigger and can clear the
 *   category; a deleted (dangling) category counts as none in both;
 * - the primitives keep their defaults for every other menu and Select.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/primitives/select';
import { categoryIdOfOption, categoryOptionValue, NO_CATEGORY_OPTION } from '@/lib/categoryOptions';
import { BlockCategorySelect } from '@/modules/timeline/BlockCategorySelect';
import { BlockEditDialog } from '@/modules/timeline/BlockEditDialog';
import { BlockTypeSelector } from '@/modules/timeline/BlockTypeSelector';
import { PlannerReadOnlyContext } from '@/modules/planner/plannerReadOnly';
import type { BlockType, WorkshopItem } from '@/types/workshop';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key,
  }),
}));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => true }));

beforeAll(() => {
  // Radix Select needs these in jsdom.
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});

const types: BlockType[] = [
  { id: 'talk', name: 'Vortrag', color: '#123456', defaultDuration: 30 },
  { id: 'pause', name: 'Pause', color: '#654321', defaultDuration: 10 },
  // An id that looks like the "none" option value must still be a category.
  { id: 'none', name: 'Sonstiges', color: 'rgb(1, 2, 3)' },
];

const stripeOf = (element: Element) => element.querySelector<HTMLElement>('[data-category-stripe]');

describe('category option values', () => {
  it('keeps every category id apart from „Keine Kategorie“', () => {
    expect(categoryOptionValue(null)).toBe(NO_CATEGORY_OPTION);
    expect(categoryOptionValue({ id: 'none' })).not.toBe(NO_CATEGORY_OPTION);
    expect(categoryIdOfOption(categoryOptionValue({ id: 'none' }))).toBe('none');
    expect(categoryIdOfOption(categoryOptionValue({ id: 'category:x' }))).toBe('category:x');
    expect(categoryIdOfOption(NO_CATEGORY_OPTION)).toBeNull();
    expect(categoryIdOfOption('category:')).toBeNull();
    expect(categoryIdOfOption('talk')).toBeNull();
  });
});

describe('category menu on the card', () => {
  const openMenu = (trigger: RegExp | string = /block\.categoryTrigger|block\.typePlaceholder/) => {
    fireEvent.keyDown(screen.getByRole('button', { name: trigger }), { key: 'Enter' });
    return screen.getByRole('menu');
  };

  it('shows each category with its colour stripe in sidebar order, then „Keine Kategorie“ after a separator', () => {
    render(<BlockTypeSelector blockTypes={types} selectedId="talk" duration={30} onUpdate={vi.fn()} />);
    const menu = openMenu();
    const rows = [...menu.querySelectorAll('[role="menuitemradio"], [role="separator"]')];
    expect(rows.map((row) => row.getAttribute('role') === 'separator' ? '---' : row.textContent)).toEqual([
      'Vortrag', 'Pause', 'Sonstiges', '---', 'block.noCategory',
    ]);

    const options = within(menu).getAllByRole('menuitemradio');
    expect(options.map((option) => option.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false']);
    expect(screen.getByRole('menuitemradio', { name: 'Vortrag' })).toBe(options[0]);

    const stripes = options.slice(0, 3).map((option) => stripeOf(option)!);
    expect(stripes.map((stripe) => stripe.style.backgroundColor)).toEqual(['rgb(18, 52, 86)', 'rgb(101, 67, 33)', 'rgb(1, 2, 3)']);
    for (const stripe of stripes) {
      expect(stripe).toHaveAttribute('aria-hidden', 'true');
      expect(stripe).toHaveClass('category-stripe');
      expect(stripe.textContent).toBe('');
    }
    expect(options[0]).toHaveClass('category-option');
    expect(stripeOf(options[3])).toBeNull();
    expect(menu.querySelectorAll('[data-category-stripe]')).toHaveLength(3);
  });

  it('marks the chosen category with a check on the right', () => {
    render(<BlockTypeSelector blockTypes={types} selectedId="pause" duration={10} onUpdate={vi.fn()} />);
    openMenu();
    const pause = screen.getByRole('menuitemradio', { name: 'Pause' });
    expect(pause).toHaveAttribute('aria-checked', 'true');
    const indicator = pause.querySelector('span.absolute')!;
    expect(indicator).toHaveClass('right-2');
    expect(indicator.querySelector('svg.lucide-check')).not.toBeNull();
    expect(screen.getByRole('menuitemradio', { name: 'Vortrag' }).querySelector('svg')).toBeNull();
  });

  it.each([
    ['no category', null],
    ['a deleted category', 'gone'],
  ])('checks „Keine Kategorie“ for %s and shows the placeholder', (_label, selectedId) => {
    render(<BlockTypeSelector blockTypes={types} selectedId={selectedId} duration={15} onUpdate={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'block.typePlaceholder' });
    expect(trigger).not.toHaveAttribute('aria-label');
    openMenu('block.typePlaceholder');
    expect(screen.getByRole('menuitemradio', { name: 'block.noCategory' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getAllByRole('menuitemradio').filter((option) => option.getAttribute('aria-checked') === 'true')).toHaveLength(1);
  });

  it('names its trigger „Kategorie: …“ and keeps the visible name', () => {
    render(<BlockTypeSelector blockTypes={types} selectedId="talk" duration={30} onUpdate={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'block.categoryTrigger Vortrag' });
    expect(trigger).toHaveTextContent('Vortrag');
    // The card shows its own stripe right next to the chip: none on the trigger.
    expect(stripeOf(trigger)).toBeNull();
  });

  it('clears the category with „Keine Kategorie“; an untouched duration goes back to 15', () => {
    const onUpdate = vi.fn();
    const { unmount } = render(<BlockTypeSelector blockTypes={types} selectedId="talk" duration={30} onUpdate={onUpdate} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'block.noCategory' }));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith({ blockTypeId: null, duration: 15 });
    unmount();

    const onUpdate2 = vi.fn();
    render(<BlockTypeSelector blockTypes={types} selectedId="talk" duration={45} onUpdate={onUpdate2} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'block.noCategory' }));
    expect(onUpdate2).toHaveBeenCalledWith({ blockTypeId: null });
  });

  it('picks a category whose id is "none"', () => {
    const onUpdate = vi.fn();
    render(<BlockTypeSelector blockTypes={types} selectedId={null} duration={15} onUpdate={onUpdate} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Sonstiges' }));
    expect(onUpdate).toHaveBeenCalledWith({ blockTypeId: 'none' });
  });

  it.each([
    ['the checked category', 'talk', 'Vortrag'],
    ['„Keine Kategorie“ without a category', null, 'block.noCategory'],
    ['„Keine Kategorie“ with a deleted category', 'gone', 'block.noCategory'],
  ])('writes nothing when %s is picked again', (_label, selectedId, option) => {
    const onUpdate = vi.fn();
    render(<BlockTypeSelector blockTypes={types} selectedId={selectedId} duration={30} onUpdate={onUpdate} />);
    openMenu();
    fireEvent.click(screen.getByRole('menuitemradio', { name: option }));
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('offers only „Keine Kategorie“ when the plan has no categories', () => {
    render(<BlockTypeSelector blockTypes={[]} selectedId={null} duration={15} onUpdate={vi.fn()} />);
    const menu = openMenu('block.typePlaceholder');
    expect(within(menu).getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual(['block.noCategory']);
    expect(within(menu).getByRole('menuitemradio')).toHaveAttribute('aria-checked', 'true');
    expect(within(menu).queryByRole('separator')).toBeNull();
  });

  it('keeps long names inside the menu and the viewport', () => {
    render(<BlockTypeSelector blockTypes={types} selectedId="talk" duration={30} onUpdate={vi.fn()} />);
    const menu = openMenu();
    expect(menu.className).toContain('max-w-[min(24rem,var(--radix-dropdown-menu-content-available-width))]');
    expect(screen.getByText('Pause')).toHaveClass('min-w-0', '[overflow-wrap:anywhere]');
  });

  it('shows a plain chip without stripe or menu when read-only', () => {
    const { container } = render(
      <PlannerReadOnlyContext.Provider value>
        <BlockTypeSelector blockTypes={types} selectedId="talk" duration={30} onUpdate={vi.fn()} />
      </PlannerReadOnlyContext.Provider>,
    );
    expect(container).toHaveTextContent('Vortrag');
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelector('[data-category-stripe]')).toBeNull();
  });
});

describe('category field in the details dialog', () => {
  const block: WorkshopItem = { id: 'i', type: 'block', blockTypeId: 'talk', title: 'Vortrag', duration: 30, notes: '' } as WorkshopItem;

  const DialogHarness = ({ initial, onAutoSave }: { initial: WorkshopItem; onAutoSave: (updates: Partial<WorkshopItem>) => void }) => {
    const [current, setCurrent] = useState(initial);
    return (
      <BlockEditDialog
        item={current}
        blockTypes={types}
        persons={[]}
        onClose={() => {}}
        onSave={() => {}}
        onAutoSave={(updates) => {
          onAutoSave(updates);
          setCurrent((prev) => ({ ...prev, ...updates }));
        }}
      />
    );
  };

  const openSelect = () => {
    const combobox = screen.getByRole('combobox', { name: 'dialog.blockType' });
    fireEvent.keyDown(combobox, { key: 'Enter' });
    return screen.getByRole('listbox');
  };

  it('labels the combobox and shows the chosen category with its stripe', async () => {
    render(<DialogHarness initial={block} onAutoSave={vi.fn()} />);
    const combobox = await screen.findByRole('combobox', { name: 'dialog.blockType' });
    expect(combobox).toHaveTextContent('Vortrag');
    expect(stripeOf(combobox)!.style.backgroundColor).toBe('rgb(18, 52, 86)');
    expect(stripeOf(combobox)).toHaveAttribute('aria-hidden', 'true');
    expect(combobox).toHaveClass('relative', 'overflow-hidden', 'pl-4');
  });

  it('lists the categories with stripes and a check on the right, „Keine Kategorie“ last', async () => {
    render(<DialogHarness initial={block} onAutoSave={vi.fn()} />);
    await screen.findByRole('combobox', { name: 'dialog.blockType' });
    const listbox = openSelect();
    // The Select separator is a decorative div (aria-hidden), found by its class.
    const rows = [...listbox.querySelectorAll('[role="option"], .h-px')];
    expect(rows.map((row) => row.getAttribute('role') === 'option' ? row.textContent : '---')).toEqual([
      'Vortrag', 'Pause', 'Sonstiges', '---', 'block.noCategory',
    ]);
    const options = within(listbox).getAllByRole('option');
    expect(options.slice(0, 3).map((option) => stripeOf(option)!.style.backgroundColor)).toEqual(['rgb(18, 52, 86)', 'rgb(101, 67, 33)', 'rgb(1, 2, 3)']);
    expect(stripeOf(options[3])).toBeNull();

    const talk = screen.getByRole('option', { name: 'Vortrag' });
    // Radix sets aria-selected only on the focused option; data-state marks the chosen one.
    expect(talk).toHaveAttribute('data-state', 'checked');
    const indicator = talk.querySelector('span.absolute')!;
    expect(indicator).toHaveClass('right-2');
    expect(indicator.querySelector('svg.lucide-check')).not.toBeNull();
    // Long names wrap instead of running off a phone screen.
    expect(listbox.className).toContain('max-w-[var(--radix-select-content-available-width)]');
    expect(screen.getByText('Pause')).toHaveClass('min-w-0', '[overflow-wrap:anywhere]');
  });

  it('clears the category with „Keine Kategorie“ in one save', async () => {
    const onAutoSave = vi.fn();
    render(<DialogHarness initial={block} onAutoSave={onAutoSave} />);
    await screen.findByRole('combobox', { name: 'dialog.blockType' });
    openSelect();
    fireEvent.click(screen.getByRole('option', { name: 'block.noCategory' }));
    expect(onAutoSave).toHaveBeenCalledTimes(1);
    expect(onAutoSave).toHaveBeenLastCalledWith(expect.objectContaining({ blockTypeId: null, duration: 15 }));
    const combobox = screen.getByRole('combobox', { name: 'dialog.blockType' });
    expect(combobox).toHaveTextContent('dialog.selectType');
    expect(stripeOf(combobox)).toBeNull();
  });

  it('shows the placeholder, not an empty trigger, for a deleted category and can pick a real one', async () => {
    const onAutoSave = vi.fn();
    render(<DialogHarness initial={{ ...block, blockTypeId: 'gone', duration: 15 }} onAutoSave={onAutoSave} />);
    const combobox = await screen.findByRole('combobox', { name: 'dialog.blockType' });
    expect(combobox).toHaveTextContent('dialog.selectType');
    expect(stripeOf(combobox)).toBeNull();
    openSelect();
    expect(screen.getByRole('option', { name: 'block.noCategory' })).toHaveAttribute('data-state', 'checked');
    fireEvent.click(screen.getByRole('option', { name: 'Pause' }));
    expect(onAutoSave).toHaveBeenLastCalledWith(expect.objectContaining({ blockTypeId: 'pause', duration: 10 }));
    expect(stripeOf(screen.getByRole('combobox', { name: 'dialog.blockType' }))!.style.backgroundColor).toBe('rgb(101, 67, 33)');
  });

  it('writes nothing for „Keine Kategorie“ on a deleted category', () => {
    const onChange = vi.fn();
    render(<BlockCategorySelect blockTypes={types} blockTypeId="gone" duration={15} onChange={onChange} />);
    openSelect();
    fireEvent.click(screen.getByRole('option', { name: 'block.noCategory' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('offers only „Keine Kategorie“ when the plan has no categories', () => {
    render(<BlockCategorySelect blockTypes={[]} blockTypeId={null} duration={15} onChange={vi.fn()} />);
    const listbox = openSelect();
    expect(within(listbox).getAllByRole('option').map((option) => option.textContent)).toEqual(['block.noCategory']);
    expect(listbox.querySelectorAll('.h-px')).toHaveLength(0);
  });
});

describe('primitives keep their defaults for other menus', () => {
  it('SelectItem: indicator left, text padding left, no decoration', () => {
    render(
      <Select value="a" open>
        <SelectTrigger aria-label="t"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="a">A</SelectItem>
          <SelectItem value="b" indicatorPosition="right" leading={<span data-testid="lead" />}>B</SelectItem>
        </SelectContent>
      </Select>,
    );
    const a = screen.getByRole('option', { name: 'A' });
    expect(a).toHaveClass('pl-8', 'pr-2');
    expect(a.querySelector('span.absolute')).toHaveClass('left-2');
    const b = screen.getByRole('option', { name: 'B' });
    expect(b).toHaveClass('pl-2', 'pr-8');
    expect(b.querySelector('span.absolute')).toHaveClass('right-2');
    // The decoration sits outside the item text, so the trigger copy stays "B" only.
    expect(b.firstElementChild).toBe(screen.getByTestId('lead'));
  });

  it('DropdownMenuRadioItem: dot on the left unless asked otherwise', () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuRadioGroup value="a">
            <DropdownMenuRadioItem value="a">A</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="b" indicator="check" indicatorPosition="right">B</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const a = screen.getByRole('menuitemradio', { name: 'A' });
    expect(a).toHaveClass('pl-8', 'pr-2');
    expect(a.querySelector('span.absolute')).toHaveClass('left-2');
    expect(a.querySelector('svg.lucide-circle')).not.toBeNull();
    const b = screen.getByRole('menuitemradio', { name: 'B' });
    expect(b).toHaveClass('pl-2', 'pr-8');
    expect(b.querySelector('span.absolute')).toHaveClass('right-2');
  });
});
