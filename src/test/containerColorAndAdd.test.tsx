/**
 * Groups and breakouts with an own colour, and adding a block into a group or
 * room from the hover edge, the inline buttons and the item menu.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { DndContext } from '@dnd-kit/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/contexts/LocaleContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { DragDropProvider } from '@/hooks/useDragDropContext';
import { GroupCard } from '@/modules/timeline/GroupCard';
import { BreakoutCard } from '@/modules/timeline/BreakoutCard';
import { ItemActionsMenu } from '@/modules/timeline/ItemActionsMenu';
import { PlannerReadOnlyContext } from '@/modules/planner/plannerReadOnly';
import type { WorkshopItem } from '@/types/workshop';
import { makeBlock, makeBreakout, makeGroup } from './test-helpers';

/** Pretends a desktop pointer (`lg` and hover), or a large touch screen without hover. */
const stubMedia = ({ lg, hover }: { lg: boolean; hover: boolean }) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: (lg && query === '(min-width: 1024px)') || (hover && query === '(hover: hover)'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));

afterEach(() => vi.unstubAllGlobals());

const Providers = ({ children, readOnly = false }: { children: ReactNode; readOnly?: boolean }) => (
  <MemoryRouter>
    <LocaleProvider>
      <LibraryProvider>
        <PlannerReadOnlyContext.Provider value={readOnly}>
          <DndContext>
            <DragDropProvider value={{ activeId: null, activeData: undefined, activeParentId: null, dropIndicator: null }}>
              {children}
            </DragDropProvider>
          </DndContext>
        </PlannerReadOnlyContext.Provider>
      </LibraryProvider>
    </LocaleProvider>
  </MemoryRouter>
);

const noop = () => {};

const renderGroup = (item: WorkshopItem, { readOnly = false } = {}) => {
  const onAddChild = vi.fn();
  const onUpdate = vi.fn();
  const utils = render(
    <Providers readOnly={readOnly}>
      <GroupCard
        item={item}
        blockTypes={[]}
        persons={[]}
        timeDisplay="09:00"
        onUpdate={onUpdate}
        onDelete={noop}
        onDuplicate={noop}
        onSaveToLibrary={noop}
        onEditDetails={noop}
        onAddChild={onAddChild}
        onAddToChild={noop}
      />
    </Providers>,
  );
  return { ...utils, onAddChild, onUpdate };
};

const groupRoot = () => document.querySelector('.group-container') as HTMLElement;
const addEdge = () => document.querySelector<HTMLElement>('[data-add-child-edge]');
const groupWithBlock = (overrides: Partial<WorkshopItem> = {}) =>
  makeGroup([makeBlock({ id: 'x', title: 'Einbringung' })], { id: 'g', title: 'TOP 1', ...overrides });

/** Opens the item menu (the first one inside `scope`). */
const openMenu = (scope: HTMLElement = document.body) => {
  fireEvent.keyDown(within(scope).getAllByRole('button', { name: 'actions.menu' })[0], { key: 'Enter' });
  return within(screen.getByRole('menu'));
};

describe('container colour', () => {
  it('puts the derived variables on the root of a coloured group', () => {
    renderGroup(groupWithBlock({ color: '#16A34A' }));
    const root = groupRoot();
    expect(root).toHaveAttribute('data-container-color', 'group');
    expect(root.style.getPropertyValue('--cc-l')).toMatch(/^[\d.]+ [\d.]+% [\d.]+%$/);
    expect(root.style.getPropertyValue('--cc-d-fg')).toMatch(/%$/);
  });

  it('leaves a group without (or with an invalid) colour on the theme default', () => {
    const { unmount } = renderGroup(groupWithBlock());
    expect(groupRoot()).not.toHaveAttribute('data-container-color');
    unmount();
    renderGroup(groupWithBlock({ color: 'red; background: url(x)' }));
    expect(groupRoot()).not.toHaveAttribute('data-container-color');
    expect(groupRoot().getAttribute('style')).not.toContain('url');
  });

  it('colours a breakout from its root, so the rooms follow', () => {
    render(
      <Providers>
        <BreakoutCard
          item={makeBreakout([], { id: 'r', color: '#C2410C' })}
          blockTypes={[]}
          persons={[]}
          timeDisplay={null}
          onUpdate={noop}
          onDelete={noop}
          onDuplicate={noop}
          onSaveToLibrary={noop}
          onEditDetails={noop}
        />
      </Providers>,
    );
    const root = document.querySelector('[data-container-color="breakout"]') as HTMLElement;
    expect(root).toBeTruthy();
    expect(root.querySelector(':scope > .breakout-card')).toBeTruthy();
  });

  it('picks a colour and "Standard" from the item menu', () => {
    const { onUpdate } = renderGroup(groupWithBlock({ color: '#16A34A' }));
    const menu = openMenu();
    fireEvent.click(menu.getByRole('menuitem', { name: 'actions.color' }));
    const colors = within(screen.getAllByRole('menu').at(-1)!);
    expect(colors.getByRole('menuitemradio', { name: 'colors.green' })).toHaveAttribute('aria-checked', 'true');
    expect(colors.getByRole('menuitemradio', { name: 'actions.defaultColor' })).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(colors.getByRole('menuitemradio', { name: 'colors.blue' }));
    expect(onUpdate).toHaveBeenLastCalledWith({ color: '#3B82F6' });
  });
});

describe('ItemActionsMenu', () => {
  const renderMenu = (props: Partial<Parameters<typeof ItemActionsMenu>[0]> = {}) => {
    render(
      <ItemActionsMenu onEditDetails={noop} onDuplicate={noop} onSaveToLibrary={noop} onDelete={noop} {...props} />,
    );
    return openMenu();
  };

  it('offers adding a block and a breakout, each once', () => {
    const onAddBlock = vi.fn();
    const onAddBreakout = vi.fn();
    const menu = renderMenu({ onAddBlock, onAddBreakout });
    fireEvent.click(menu.getByRole('menuitem', { name: 'block.addBlock' }));
    expect(onAddBlock).toHaveBeenCalledTimes(1);
    expect(onAddBreakout).not.toHaveBeenCalled();
  });

  it('has no add entries and no colour without the props', () => {
    const menu = renderMenu();
    expect(menu.queryByRole('menuitem', { name: 'block.addBlock' })).toBeNull();
    expect(menu.queryByRole('menuitem', { name: 'actions.color' })).toBeNull();
  });

  it('shows a custom colour as its own checked entry and resets to the default', () => {
    const onChange = vi.fn();
    const menu = renderMenu({ colorOptions: { kind: 'breakout', value: '#123456', onChange } });
    fireEvent.click(menu.getByRole('menuitem', { name: 'actions.color' }));
    const colors = within(screen.getAllByRole('menu').at(-1)!);
    expect(colors.getByRole('menuitemradio', { name: 'sidebar.customColor' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(colors.getByRole('menuitemradio', { name: 'actions.defaultColor' }));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });

  it('renders nothing in a read-only planner', () => {
    render(
      <PlannerReadOnlyContext.Provider value>
        <ItemActionsMenu onEditDetails={noop} onDuplicate={noop} onSaveToLibrary={noop} onDelete={noop} onAddBlock={noop} />
      </PlannerReadOnlyContext.Provider>,
    );
    expect(screen.queryByRole('button', { name: 'actions.menu' })).toBeNull();
  });
});

describe('adding a block into a group', () => {
  it('shows a "+ Block" edge on desktop with hover, instead of the buttons below the blocks', () => {
    stubMedia({ lg: true, hover: true });
    const { onAddChild } = renderGroup(groupWithBlock());
    const edge = addEdge()!;
    expect(edge).toBeTruthy();
    expect(edge).toHaveAccessibleName('block.addBlockToGroupNamed');
    expect(screen.queryByRole('button', { name: 'sidebar.addBreakout' })).toBeNull();

    fireEvent.click(edge);
    expect(onAddChild).toHaveBeenCalledWith('block');
  });

  it('keeps the edge reachable by keyboard (it only fades, it is not removed)', () => {
    stubMedia({ lg: true, hover: true });
    renderGroup(groupWithBlock());
    const edge = addEdge()!;
    edge.focus();
    expect(edge).toHaveFocus();
    expect(edge.className).toContain('focus-visible:opacity-100');
  });

  it('opens a collapsed group when adding from the edge', () => {
    stubMedia({ lg: true, hover: true });
    const { onAddChild } = renderGroup(groupWithBlock());
    fireEvent.click(screen.getAllByRole('button', { name: 'actions.collapse' })[0]);
    expect(screen.queryByDisplayValue('Einbringung')).toBeNull();

    fireEvent.click(addEdge()!);
    expect(onAddChild).toHaveBeenCalledWith('block');
    expect(screen.getByDisplayValue('Einbringung')).toBeInTheDocument();
  });

  it('shows the buttons below the blocks on a large touch screen without hover', () => {
    stubMedia({ lg: true, hover: false });
    const { onAddChild } = renderGroup(groupWithBlock());
    expect(addEdge()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'block.addBlock' }));
    expect(onAddChild).toHaveBeenCalledWith('block');
  });

  it('shows the buttons, not the edge, in an open empty group', () => {
    stubMedia({ lg: true, hover: true });
    renderGroup(makeGroup([], { id: 'g' }));
    expect(addEdge()).toBeNull();
    expect(screen.getByRole('button', { name: 'block.addBlock' })).toBeInTheDocument();
  });

  it('adds from the item menu and opens a collapsed group first', () => {
    const { onAddChild } = renderGroup(groupWithBlock());
    fireEvent.click(screen.getAllByRole('button', { name: 'actions.collapse' })[0]);

    const menu = openMenu();
    act(() => {
      fireEvent.click(menu.getByRole('menuitem', { name: 'sidebar.addBreakout' }));
    });
    expect(onAddChild).toHaveBeenCalledWith('breakout');
    expect(screen.getByDisplayValue('Einbringung')).toBeInTheDocument();
  });

  it('offers no way to add in a read-only planner', () => {
    stubMedia({ lg: true, hover: true });
    renderGroup(groupWithBlock(), { readOnly: true });
    expect(addEdge()).toBeNull();
    expect(screen.queryByRole('button', { name: 'block.addBlock' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'actions.menu' })).toBeNull();
  });
});

describe('adding a block into a breakout room', () => {
  const renderBreakout = (item: WorkshopItem, { readOnly = false } = {}) => {
    const onAddChild = vi.fn();
    render(
      <Providers readOnly={readOnly}>
        <BreakoutCard
          item={item}
          blockTypes={[]}
          persons={[]}
          timeDisplay={null}
          onUpdate={noop}
          onDelete={noop}
          onDuplicate={noop}
          onSaveToLibrary={noop}
          onEditDetails={noop}
          onAddChild={onAddChild}
        />
      </Providers>,
    );
    return onAddChild;
  };

  it('adds to the hovered room from its edge; an empty room keeps its button', () => {
    stubMedia({ lg: true, hover: true });
    const onAddChild = renderBreakout(makeBreakout([makeBlock({ id: 'a', laneIndex: 1 })], { id: 'r', lanes: 2 }));
    const edges = document.querySelectorAll<HTMLElement>('[data-add-child-edge]');
    expect(edges).toHaveLength(1);
    expect(edges[0]).toHaveAccessibleName('block.addBlockToRoom');
    fireEvent.click(edges[0]);
    expect(onAddChild).toHaveBeenCalledWith('block', 1);
    // Room 1 is empty: its own button stays.
    expect(screen.getAllByRole('button', { name: 'block.addBlock' })).toHaveLength(1);
  });

  it('uses the edge for the shared room of "same in all rooms"', () => {
    stubMedia({ lg: true, hover: true });
    const onAddChild = renderBreakout(
      makeBreakout([makeBlock({ id: 'a', laneIndex: 0 })], { id: 'r', lanes: 3, sameInAllBreakouts: true }),
    );
    fireEvent.click(addEdge()!);
    expect(onAddChild).toHaveBeenCalledWith('block', 0);
  });

  it('shows the room buttons on touch screens', () => {
    stubMedia({ lg: true, hover: false });
    renderBreakout(makeBreakout([makeBlock({ id: 'a', laneIndex: 0 })], { id: 'r', lanes: 2 }));
    expect(addEdge()).toBeNull();
    expect(screen.getAllByRole('button', { name: 'block.addBlock' })).toHaveLength(2);
  });

  it('offers nothing in a read-only planner', () => {
    stubMedia({ lg: true, hover: true });
    renderBreakout(makeBreakout([makeBlock({ id: 'a', laneIndex: 0 })], { id: 'r', lanes: 2 }), { readOnly: true });
    expect(addEdge()).toBeNull();
    expect(screen.queryByRole('button', { name: 'block.addBlock' })).toBeNull();
  });
});

describe('colour in the details dialog', () => {
  // Loaded lazily by the timeline; imported directly here.
  const renderDialog = async (item: WorkshopItem) => {
    const { BlockEditDialog } = await import('@/modules/timeline/BlockEditDialog');
    const onSave = vi.fn();
    render(
      <Providers>
        <BlockEditDialog item={item} blockTypes={[]} persons={[]} onClose={noop} onSave={onSave} />
      </Providers>,
    );
    const colors = within(await screen.findByRole('group', { name: 'dialog.color' }));
    return { colors, onSave };
  };

  it('stores a picked colour and "Standard" as no own colour', async () => {
    const { colors, onSave } = await renderDialog(groupWithBlock());
    expect(colors.getByRole('button', { name: 'actions.defaultColor' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(colors.getByRole('button', { name: 'colors.emerald' }));
    expect(colors.getByRole('button', { name: 'colors.emerald' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'dialog.save' }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ color: '#059669' }));

    fireEvent.click(colors.getByRole('button', { name: 'actions.defaultColor' }));
    fireEvent.click(screen.getByRole('button', { name: 'dialog.save' }));
    expect(onSave.mock.lastCall![0].color).toBeUndefined();
  });

  it('treats picking the default colour itself as "Standard"', async () => {
    const { colors, onSave } = await renderDialog(groupWithBlock({ color: '#16A34A' }));
    expect(colors.getByRole('button', { name: 'colors.green' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(colors.getByRole('button', { name: 'colors.violet' }));
    expect(colors.getByRole('button', { name: 'actions.defaultColor' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'dialog.save' }));
    expect(onSave.mock.lastCall![0].color).toBeUndefined();
  });

  it('has no colour field for blocks', async () => {
    const { BlockEditDialog } = await import('@/modules/timeline/BlockEditDialog');
    render(
      <Providers>
        <BlockEditDialog item={makeBlock({ id: 'b' })} blockTypes={[]} persons={[]} onClose={noop} onSave={noop} />
      </Providers>,
    );
    await screen.findByRole('dialog');
    expect(screen.queryByRole('group', { name: 'dialog.color' })).toBeNull();
  });
});
