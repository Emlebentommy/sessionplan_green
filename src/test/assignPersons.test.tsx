/**
 * Package PLUS in components (contexts instead of a whole planner): the round
 * "+" on block, group and breakout cards (AssignPersonsButton) and its picker
 * (AssignPersonsPopover):
 * - rendered on every card variant at its fixed place (persons slot right of
 *   the category selector; in narrow rooms the time row before the menu);
 * - not rendered read-only, on phones or without assignment actions; kept but
 *   invisible in Live Mode; hidden while dragging, on paper and until hover or
 *   focus (always on touch screens);
 * - named and described for screen readers, opens a labelled dialog whose
 *   clicks never open the card's details;
 * - toggles persons and whole teams, links accounts and creates persons by
 *   name through the planPeople actions, with keyboard and pointer.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useMemo, useState, type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DndContext } from '@dnd-kit/core';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DragDropProvider } from '@/hooks/useDragDropContext';
import { BlockCard } from '@/modules/timeline/BlockCard';
import { GroupCard } from '@/modules/timeline/GroupCard';
import { BreakoutCard } from '@/modules/timeline/BreakoutCard';
import { ItemHeader } from '@/modules/timeline/atoms/ItemHeader';
import { PlanTeamsContext } from '@/modules/planner/planTeams';
import { PlanMembersContext, planMembersOf, type PlanMembers } from '@/modules/planner/planMembers';
import { PlanPeopleActionsContext, type PlanPeopleActions } from '@/modules/planner/planPeople';
import { PlannerReadOnlyContext } from '@/modules/planner/plannerReadOnly';
import { PlannerLiveContext, type PlannerLive } from '@/modules/planner/plannerLive';
import { assignPersonsUpdate, getTeamMemberIds, personForMember, unassignPersonsUpdate } from '@/lib/people';
import { avatarColor } from '@/lib/userAvatar';
import type { SessionMember } from '@/lib/api/types';
import type { BlockType, Person, Team, WorkshopItem } from '@/types/workshop';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key,
  }),
}));
const mobile = vi.hoisted(() => ({ value: false }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => mobile.value }));

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});

const originalMatchMedia = window.matchMedia;
beforeEach(() => {
  mobile.value = false;
});
afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

const teams: Team[] = [
  { id: 'tech', name: 'Technik', color: '#0891B2' },
  { id: 'mod', name: 'Moderation', color: '#C2410C' },
];
const persons: Person[] = [
  { id: 'a', name: 'Anna Berg', color: '#111111', teamId: 'tech' },
  { id: 'b', name: 'Ben Kurz', color: '#222222', teamId: 'tech' },
  { id: 'd', name: 'Dora Ernst', color: '#333333', teamId: 'mod' },
  { id: 'c', name: 'Carla Diaz', color: '#444444' },
  { id: 'x', name: 'Alex', color: '#555555', userId: 4 },
];
const members: SessionMember[] = [
  { id: 1, name: 'Olga Owner', avatarUrl: null, permission: 'owner' },
  { id: 4, name: 'Alex', avatarUrl: null, permission: 'edit' },
  { id: 7, name: 'Bea Berg', avatarUrl: null, permission: 'view' },
];
const blockTypes: BlockType[] = [{ id: 'talk', name: 'Vortrag', color: '#123456' }];

const block = (overrides: Partial<WorkshopItem> = {}): WorkshopItem => ({
  id: 'b1',
  type: 'block',
  blockTypeId: 'talk',
  title: 'Begrüßung',
  duration: 15,
  notes: '',
  ...overrides,
});

const INACTIVE_LIVE: PlannerLive = { active: false, canControl: false, items: new Map(), current: null, skewMs: 0, jumpTo: () => false };

interface Options {
  readOnly?: boolean;
  live?: boolean;
  members?: PlanMembers;
  actions?: PlanPeopleActions | null;
}

/** Actions that change `item` like useWorkshop does (the same pure helpers), as spies. */
const useLocalActions = (setItem: (update: (item: WorkshopItem) => WorkshopItem) => void) => useMemo(() => {
  const change = (build: (item: WorkshopItem) => Partial<WorkshopItem> | null): string | null => {
    let result: string | null = null;
    setItem((item) => {
      const update = build(item);
      result = update ? 'step' : null;
      return update ? { ...item, ...update } : item;
    });
    return result;
  };
  return {
    assignPersons: vi.fn((_id: string, ids: readonly string[]) => change((item) => assignPersonsUpdate(item, ids))),
    unassignPersons: vi.fn((_id: string, ids: readonly string[]) => change((item) => unassignPersonsUpdate(item, ids))),
    assignTeam: vi.fn((_id: string, teamId: string) => change((item) => assignPersonsUpdate(item, getTeamMemberIds(persons, teamId)))),
    createPersonOnItem: vi.fn((_id: string, person: Pick<Person, 'name' | 'color' | 'userId'>) => {
      const personId = person.userId ? `linked-${person.userId}` : `new-${person.name}`;
      change((item) => assignPersonsUpdate(item, [personId]));
      return { personId, stepKey: 'step' };
    }),
  };
}, [setItem]);

let latestActions: ReturnType<typeof useLocalActions> | null = null;
let latestItem: WorkshopItem | null = null;

function Harness({ initial, options, children }: {
  initial: WorkshopItem;
  options: Options;
  children: (item: WorkshopItem) => ReactNode;
}) {
  const [item, setItemState] = useState(initial);
  const local = useLocalActions(setItemState);
  latestActions = local;
  latestItem = item;
  const actions = options.actions === null ? {} : options.actions ?? local;
  return (
    <PlannerReadOnlyContext.Provider value={!!options.readOnly}>
      <PlanTeamsContext.Provider value={teams}>
        <PlanMembersContext.Provider value={options.members ?? planMembersOf(members, 1)}>
          <PlanPeopleActionsContext.Provider value={actions}>
            <PlannerLiveContext.Provider value={options.live ? { ...INACTIVE_LIVE, active: true } : INACTIVE_LIVE}>
              {children(item)}
            </PlannerLiveContext.Provider>
          </PlanPeopleActionsContext.Provider>
        </PlanMembersContext.Provider>
      </PlanTeamsContext.Provider>
    </PlannerReadOnlyContext.Provider>
  );
}

const handlers = () => ({
  onUpdate: vi.fn(),
  onDelete: vi.fn(),
  onDuplicate: vi.fn(),
  onSaveToLibrary: vi.fn(),
  onEditDetails: vi.fn(),
});

const wrap = (node: ReactNode) => render(
  <MemoryRouter>
      <DndContext>
        <DragDropProvider value={{ activeId: null, activeData: undefined, activeParentId: null, dropIndicator: null }}>
          {node}
        </DragDropProvider>
      </DndContext>
  </MemoryRouter>,
);

const renderBlock = (initial: WorkshopItem = block(), options: Options = {}, extra: Partial<Parameters<typeof BlockCard>[0]> = {}) => {
  const spies = handlers();
  wrap(
    <Harness initial={initial} options={options}>
      {(item) => (
        <BlockCard item={item} blockType={blockTypes[0]} blockTypes={blockTypes} persons={persons} timeDisplay="10:00" {...spies} {...extra} />
      )}
    </Harness>,
  );
  return spies;
};

const plusButtons = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-person-add]'));
const plusOf = (itemId: string) => document.querySelector<HTMLButtonElement>(`[data-item-id="${itemId}"] [data-person-add], [data-live-anchor="${itemId}"] [data-person-add]`);
const openPicker = (button: HTMLElement = plusButtons()[0]) => {
  fireEvent.click(button);
  return screen.getByRole('dialog');
};
const option = (dialog: HTMLElement, name: string) => within(dialog).getByRole('option', { name });
const expectNames = (elements: HTMLElement[], names: string[]) => {
  expect(elements).toHaveLength(names.length);
  elements.forEach((element, index) => expect(element).toHaveAccessibleName(names[index]));
};

describe('where the "+" is', () => {
  it('sits in the persons slot of a top-level block, right after the category selector and before the avatars', () => {
    renderBlock(block({ personIds: ['c'] }));
    const plus = plusOf('b1')!;
    expect(plus).not.toBeNull();
    const slot = plus.closest('.item-header-persons')!;
    expect(slot).not.toBeNull();
    // The slot before it holds the category selector.
    expect(slot.previousElementSibling).toHaveClass('item-header-extra');
    const row = plus.parentElement!;
    expect(row.firstElementChild).toBe(plus);
    expect(row.querySelector('.person-avatar-list')).not.toBeNull();
    expect(plus.compareDocumentPosition(row.querySelector('.person-avatar-list')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is in the title row before the avatars on cards in separate rooms (the time row keeps its room), as in "Alle Räume gleich"', () => {
    const spies = handlers();
    wrap(
      <Harness initial={{ ...block({ id: 'br', type: 'breakout', blockTypeId: null, title: 'Foren', lanes: 2, children: [block({ id: 'r1', laneIndex: 0, title: 'Raum-Block', personIds: ['a'] })] }) }} options={{}}>
        {(item) => <BreakoutCard item={item} blockTypes={blockTypes} persons={persons} timeDisplay="10:00" {...spies} />}
      </Harness>,
    );
    const room = plusOf('r1')!;
    const slot = room.closest('.item-header-persons')!;
    expect(slot).not.toBeNull();
    const roomHeader = slot.closest('.item-header')!;
    expect(roomHeader).toHaveClass('item-header--stacked');
    // The menu's slot holds only the menu (a wider actions track squeezed the time row and the title).
    const actions = roomHeader.querySelector('.item-header-actions')!;
    expect(within(actions as HTMLElement).queryAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['actions.menu']);
    expect(room.compareDocumentPosition(slot.querySelector('.person-avatar-list')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The breakout header has one too, and puts its room controls on a row of their own below lg.
    const header = plusOf('br')!;
    expect(header.closest('.item-header-persons')).not.toBeNull();
    expect(header.closest('.item-header')).toHaveClass('item-header--extra-row');
    // From lg the card's width decides (an open side panel makes cards narrow at 1024–1279 px).
    expect(header.closest('.item-header-container')).not.toBeNull();
    const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toMatch(/\.item-header-container \{ container: item-card \/ inline-size; \}/);
    expect(css).toMatch(/@container item-card \(max-width: 699\.98px\) \{\s*\.item-header--extra-row:not\(\.item-header--stacked\) \{/);
  });

  it('is on blocks in "Alle Räume gleich" (no category selector there), on group title cards and on nested blocks', () => {
    const spies = handlers();
    wrap(
      <>
        <Harness initial={block({ id: 'same', type: 'breakout', blockTypeId: null, title: 'Alle gleich', lanes: 2, sameInAllBreakouts: true, children: [block({ id: 's1', title: 'Gleich' })] })} options={{}}>
          {(item) => <BreakoutCard item={item} blockTypes={blockTypes} persons={persons} timeDisplay="10:00" {...spies} />}
        </Harness>
        <Harness initial={block({ id: 'g1', type: 'group', blockTypeId: null, title: 'Gruppe', children: [block({ id: 'n1', title: 'Innen' })] })} options={{}}>
          {(item) => <GroupCard item={item} blockTypes={blockTypes} persons={persons} timeDisplay="10:00" {...spies} />}
        </Harness>
      </>,
    );
    for (const id of ['s1', 'g1', 'n1']) {
      const plus = plusOf(id);
      expect(plus, id).not.toBeNull();
      expect(plus!.closest('.item-header-persons'), id).not.toBeNull();
    }
    expect(plusOf('s1')!.closest('.item-header')!.querySelector('.item-header-extra')).toBeNull();
    expect(plusOf('g1')!.closest('.item-header-persons')!.previousElementSibling).toHaveClass('item-header-extra');
  });

  it('leaves the header exactly as before when there is no "+"', () => {
    const header = (assign?: ReactNode) => render(
      <ItemHeader title="T" extra={<span>E</span>} persons={<span className="person-avatar-list">P</span>} actions={<span>M</span>} assign={assign} />,
    );
    const { container: without } = header();
    expect(without.querySelector('.item-header-persons')!.innerHTML).toBe('<span class="person-avatar-list">P</span>');
    expect(without.querySelector('.item-header')).not.toHaveClass('item-header--extra-row');
    const { container: stacked } = render(<ItemHeader stacked title="T" actions={<span>M</span>} assign={false} />);
    expect(stacked.querySelector('.item-header-actions')!.innerHTML).toBe('<span>M</span>');
  });
});

describe('when the "+" is offered', () => {
  it('is not rendered read-only (viewers, public and snapshot links)', () => {
    renderBlock(block(), { readOnly: true });
    expect(plusButtons()).toHaveLength(0);
  });

  it('is not rendered on phones (the details drawer is the way there)', () => {
    mobile.value = true;
    renderBlock();
    expect(plusButtons()).toHaveLength(0);
  });

  it('is not rendered outside a planner that can assign', () => {
    renderBlock(block(), { actions: null });
    expect(plusButtons()).toHaveLength(0);
  });

  it('keeps its place but is invisible and unreachable in Live Mode', () => {
    renderBlock(block(), { live: true });
    const [plus] = plusButtons();
    expect(plus).toHaveClass('invisible');
    expect(plus).toHaveAttribute('tabindex', '-1');
    expect(plus).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(plus);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('fades in on hover or focus, shows on touch screens, hides on paper, on phones and while dragging', () => {
    renderBlock();
    const [plus] = plusButtons();
    for (const name of [
      'opacity-0', 'group-hover/item:opacity-100', 'group-focus-within/item:opacity-100', 'focus-visible:opacity-100',
      '[@media(hover:none)]:opacity-100', '[@media(hover:hover)]:pointer-events-none', 'group-hover/item:pointer-events-auto',
      'print:hidden', 'max-md:hidden', 'h-6', 'w-6', 'rounded-full',
    ]) {
      expect(plus.classList.contains(name), name).toBe(true);
    }
    expect(plus).not.toHaveClass('invisible');
    // The hover scope is the card.
    expect(plus.closest('.group\\/item')).not.toBeNull();
    const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');
    expect(css).toMatch(/\[data-dnd-active\] \.item-person-add \{\s*opacity: 0 !important;\s*pointer-events: none !important;/);
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*\.item-person-add::before \{ content: ''; position: absolute; inset: -0\.625rem -0\.5rem; \}/);
    expect(css).toMatch(/\.item-header--extra-row:not\(\.item-header--stacked\) \{/);
  });
});

describe('the "+" for screen readers', () => {
  it('is named after the item and describes who is assigned (known persons, assignment order)', () => {
    renderBlock(block({ personIds: ['c', 'ghost', 'a'] }));
    const plus = screen.getByRole('button', { name: 'people.assign.buttonNamed Begrüßung' });
    expect(plus).toHaveAttribute('aria-haspopup', 'dialog');
    expect(plus).toHaveAttribute('aria-expanded', 'false');
    expect(plus).toHaveAccessibleDescription('people.assign.assigned Carla Diaz, Anna Berg');
    fireEvent.click(plus);
    expect(plus).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: 'people.assign.heading Begrüßung' })).toBeInTheDocument();
  });

  it('has a plain name without a title and says when nobody is assigned', () => {
    renderBlock(block({ title: '  ' }));
    const plus = screen.getByRole('button', { name: 'people.assign.button' });
    expect(plus).toHaveAccessibleDescription('people.assign.noneAssigned');
    fireEvent.click(plus);
    expect(screen.getByRole('dialog', { name: 'people.assign.headingUntitled' })).toBeInTheDocument();
  });
});

describe('the picker', () => {
  it('never opens the card details: neither the "+" nor clicks inside the picker', () => {
    const spies = renderBlock();
    const dialog = openPicker();
    expect(spies.onEditDetails).not.toHaveBeenCalled();
    fireEvent.click(option(dialog, 'Anna Berg'));
    fireEvent.click(dialog);
    fireEvent.pointerDown(dialog);
    expect(spies.onEditDetails).not.toHaveBeenCalled();
  });

  it('offers teams with „Ganzes Team“, „Ohne Team“ and the accounts with access, as a labelled multi-select listbox', () => {
    renderBlock();
    const dialog = openPicker();
    const listbox = within(dialog).getByRole('listbox', { name: 'people.assign.heading Begrüßung' });
    expect(listbox).toHaveAttribute('aria-multiselectable', 'true');
    const groups = within(listbox).getAllByRole('group');
    expect(groups.map((group) => group.getAttribute('aria-labelledby') && document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent))
      .toEqual(['Technik', 'Moderation', 'sidebar.noTeam', 'dialog.members']);
    expectNames(within(groups[0]).getAllByRole('option'), ['dialog.wholeTeamOf Technik', 'Anna Berg', 'Ben Kurz']);
    expectNames(within(groups[2]).getAllByRole('option'), ['Carla Diaz', 'Alex']);
    // 44 px tall options on touch screens.
    for (const opt of within(listbox).getAllByRole('option')) expect(opt).toHaveClass('[@media(pointer:coarse)]:min-h-11');
    // Accounts that no person stands for yet: the owner (you) and a viewer; Alex is linked already.
    expectNames(within(groups[3]).getAllByRole('option'), ['dialog.memberYou Olga Owner', 'Bea Berg dialog.memberViewOnly']);
    expect(groups[3]).toHaveAccessibleDescription('dialog.membersHint');
    const search = within(dialog).getByRole('combobox', { name: 'people.assign.search' });
    expect(search).toHaveAttribute('aria-controls', listbox.id);
    expect(search).toHaveAttribute('maxlength', '100');
    expect(document.activeElement).toBe(search);
  });

  it('toggles persons and stays open; each pick is announced', () => {
    renderBlock(block({ personIds: ['c'] }));
    const plus = plusButtons()[0];
    const dialog = openPicker(plus);
    expect(option(dialog, 'Carla Diaz')).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(option(dialog, 'Anna Berg'));
    expect(latestActions!.assignPersons).toHaveBeenCalledWith('b1', ['a']);
    expect(latestItem!.personIds).toEqual(['c', 'a']);
    expect(option(dialog, 'Anna Berg')).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByRole('status')).toHaveTextContent('people.assign.added Anna Berg');
    fireEvent.click(option(dialog, 'Carla Diaz'));
    expect(latestActions!.unassignPersons).toHaveBeenCalledWith('b1', ['c']);
    expect(latestItem!.personIds).toEqual(['a']);
    expect(within(dialog).getByRole('status')).toHaveTextContent('people.assign.removed Carla Diaz');
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(plus).toHaveAttribute('data-state', 'open');
  });

  it('assigns and removes a whole team', () => {
    renderBlock(block({ personIds: ['a'] }));
    const dialog = openPicker();
    const whole = option(dialog, 'dialog.wholeTeamOf Technik');
    expect(whole).toHaveAttribute('aria-selected', 'false');
    fireEvent.click(whole);
    expect(latestActions!.assignTeam).toHaveBeenCalledWith('b1', 'tech');
    expect(latestItem!.personIds).toEqual(['a', 'b']);
    expect(option(dialog, 'dialog.wholeTeamOf Technik')).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByRole('status')).toHaveTextContent('people.assign.teamAdded Technik');
    fireEvent.click(option(dialog, 'dialog.wholeTeamOf Technik'));
    expect(latestActions!.unassignPersons).toHaveBeenCalledWith('b1', ['a', 'b']);
    expect(latestItem!.personIds).toEqual([]);
    expect(within(dialog).getByRole('status')).toHaveTextContent('people.assign.teamRemoved Technik');
  });

  it('works with the keyboard: arrows and Enter toggle, Escape clears the search, then closes and returns focus', async () => {
    renderBlock();
    const plus = plusButtons()[0];
    const dialog = openPicker(plus);
    const search = within(dialog).getByRole('combobox');
    expect(search).not.toHaveAttribute('aria-activedescendant');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    const active = document.getElementById(search.getAttribute('aria-activedescendant')!)!;
    expect(active).toHaveAccessibleName('Anna Berg');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(latestItem!.personIds).toEqual(['a']);
    // Up from the first entry wraps to the last one.
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    expect(document.getElementById(search.getAttribute('aria-activedescendant')!)).toHaveAccessibleName('Bea Berg dialog.memberViewOnly');
    fireEvent.change(search, { target: { value: 'ben' } });
    // Typing makes the first match active.
    expect(document.getElementById(search.getAttribute('aria-activedescendant')!)).toHaveAccessibleName('Ben Kurz');
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
    expect(screen.getByRole('dialog')).toBe(dialog);
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(plus));
  });

  it('creates a person from the typed name with Enter, clears the search and announces it', () => {
    renderBlock();
    const dialog = openPicker();
    const search = within(dialog).getByRole('combobox');
    fireEvent.change(search, { target: { value: '  Karl ' } });
    expect(option(dialog, 'people.assign.createLong Karl')).toHaveTextContent('people.assign.create Karl');
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(latestActions!.createPersonOnItem).toHaveBeenCalledWith('b1', { name: 'Karl', color: avatarColor('Karl') });
    expect(search).toHaveValue('');
    expect(within(dialog).getByRole('status')).toHaveTextContent('people.assign.created Karl');
  });

  it('offers no create entry for a name that exists (case and accents ignored), and says when nothing matches', () => {
    renderBlock();
    const dialog = openPicker();
    const search = within(dialog).getByRole('combobox');
    fireEvent.change(search, { target: { value: 'anna berg' } });
    expect(within(dialog).queryByRole('option', { name: /createLong/ })).toBeNull();
    expectNames(within(dialog).getAllByRole('option'), ['Anna Berg']);
    fireEvent.change(search, { target: { value: 'BÉA BERG' } });
    expectNames(within(dialog).getAllByRole('option'), ['Bea Berg dialog.memberViewOnly']);
    // A name nobody has: only the create entry; without the create action nothing matches.
    fireEvent.change(search, { target: { value: 'Zora' } });
    expectNames(within(dialog).getAllByRole('option'), ['people.assign.createLong Zora']);
  });

  it('links an account: a person for it is created and assigned', () => {
    renderBlock();
    const dialog = openPicker();
    fireEvent.click(option(dialog, 'Bea Berg dialog.memberViewOnly'));
    expect(latestActions!.createPersonOnItem).toHaveBeenCalledWith('b1', personForMember(members[2]));
    expect(within(dialog).getByRole('status')).toHaveTextContent('people.assign.added Bea Berg');
  });

  it('offers accounts only once they are loaded', () => {
    renderBlock(block(), { members: planMembersOf(null, 1) });
    const dialog = openPicker();
    expect(within(dialog).queryByText('dialog.members')).toBeNull();
    expect(within(dialog).queryAllByRole('option').some((entry) => entry.textContent?.includes('Olga Owner'))).toBe(false);
  });

  it('shows a hint in a plan without anyone to pick', () => {
    const spies = handlers();
    wrap(
      <Harness initial={block()} options={{ members: planMembersOf([], 1) }}>
        {(item) => <BlockCard item={item} blockType={undefined} blockTypes={blockTypes} persons={[]} timeDisplay={null} {...spies} />}
      </Harness>,
    );
    const dialog = openPicker();
    expect(within(dialog).getByText('people.assign.empty')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: '   ' } });
    expect(within(dialog).getByText('people.assign.empty')).toBeInTheDocument();
  });

  it('says when nothing matches where nobody can be created', () => {
    const assignOnly: PlanPeopleActions = { assignPersons: vi.fn(() => 'step'), unassignPersons: vi.fn(() => 'step'), assignTeam: vi.fn(() => 'step') };
    renderBlock(block(), { actions: assignOnly });
    const dialog = openPicker();
    // Without a create action no accounts are offered either.
    expect(within(dialog).queryByText('dialog.members')).toBeNull();
    fireEvent.change(within(dialog).getByRole('combobox'), { target: { value: 'Zora' } });
    expect(within(dialog).queryAllByRole('option')).toHaveLength(0);
    expect(within(dialog).getByText('people.assign.noMatches')).toBeInTheDocument();
  });

  it('does not focus the search on touch screens (no keyboard popping up just to tick someone)', () => {
    window.matchMedia = ((query: string) => ({
      ...originalMatchMedia(query),
      matches: query === '(pointer: coarse)',
    })) as typeof window.matchMedia;
    renderBlock();
    const dialog = openPicker();
    expect(document.activeElement).toBe(dialog);
    expect(document.activeElement).not.toBe(within(dialog).getByRole('combobox'));
  });

  it('closes when Live Mode starts', () => {
    const spies = handlers();
    const view = wrap(
      <Harness initial={block()} options={{}}>
        {(item) => <BlockCard item={item} blockType={blockTypes[0]} blockTypes={blockTypes} persons={persons} timeDisplay={null} {...spies} />}
      </Harness>,
    );
    openPicker();
    act(() => {
      view.rerender(
        <MemoryRouter>
            <DndContext>
              <DragDropProvider value={{ activeId: null, activeData: undefined, activeParentId: null, dropIndicator: null }}>
                <Harness initial={block()} options={{ live: true }}>
                  {(item) => <BlockCard item={item} blockType={blockTypes[0]} blockTypes={blockTypes} persons={persons} timeDisplay={null} {...spies} />}
                </Harness>
              </DragDropProvider>
            </DndContext>
        </MemoryRouter>,
      );
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(plusButtons()[0]).toHaveClass('invisible');
  });
});
