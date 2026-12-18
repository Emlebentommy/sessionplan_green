/**
 * Package PPL in components (contexts instead of a whole planner):
 * - PersonAvatar shows the linked account's picture (own API URLs only, back
 *   to initials on an error);
 * - PersonAvatarList shows a whole team as a team pill (read-only: a button
 *   that lists the members), pictures only for current members;
 * - the details dialog offers the accounts with access, links and assigns
 *   them, shows a whole team as a bubble and lets the duration follow a
 *   category change;
 * - the sidebar's persons panel shows the link and its account actions.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { PersonsPanel } from '@/modules/sidebar/PersonsPanel';
import { BlockEditDialog } from '@/modules/timeline/BlockEditDialog';
import { PersonAvatarList } from '@/modules/timeline/atoms/PersonAvatarList';
import { BlockTypeSelector } from '@/modules/timeline/BlockTypeSelector';
import { PlanTeamsContext } from '@/modules/planner/planTeams';
import { PlanMembersContext, planMembersOf } from '@/modules/planner/planMembers';
import { PlannerReadOnlyContext } from '@/modules/planner/plannerReadOnly';
import type { SessionMember } from '@/lib/api/types';
import { avatarColor } from '@/lib/userAvatar';
import type { BlockType, Person, Team, WorkshopItem } from '@/types/workshop';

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

afterEach(() => vi.unstubAllGlobals());

const OWNER_PICTURE = '/api/users/1/avatar?v=3f9a0c1b2d4e5f60';

const teams: Team[] = [
  { id: 'tech', name: 'Technik', color: '#0891B2' },
  { id: 'mod', name: 'Moderation', color: '#C2410C' },
];

const members: SessionMember[] = [
  { id: 1, name: 'Olga Owner', avatarUrl: OWNER_PICTURE, permission: 'owner' },
  { id: 4, name: 'Alex', avatarUrl: null, permission: 'edit' },
  { id: 7, name: 'Bea', avatarUrl: null, permission: 'view' },
];

const persons: Person[] = [
  { id: 'o', name: 'Olga (Moderation)', color: '#111111', userId: 1, teamId: 'tech' },
  { id: 'b', name: 'Ben Cho', color: '#16A34A', teamId: 'tech' },
  { id: 'c', name: 'Cem Dal', color: '#3B82F6' },
  { id: 'x', name: 'Ehemals', color: '#000000', userId: 99 },
  { id: 'm1', name: 'Mia', color: '#222222', teamId: 'mod' },
  { id: 'm2', name: 'Max', color: '#333333', teamId: 'mod' },
  { id: 'm3', name: 'Mo', color: '#444444', teamId: 'mod' },
  { id: 'm4', name: 'Mila', color: '#555555', teamId: 'mod' },
  { id: 'm5', name: 'Mats', color: '#666666', teamId: 'mod' },
  { id: 'm6', name: 'Merle', color: '#777777', teamId: 'mod' },
];

const withPlan = (children: ReactNode, { readOnly = false, memberList = members, currentUserId = 1 }: { readOnly?: boolean; memberList?: SessionMember[] | null; currentUserId?: number | null } = {}) => (
  <PlannerReadOnlyContext.Provider value={readOnly}>
    <PlanTeamsContext.Provider value={teams}>
      <PlanMembersContext.Provider value={planMembersOf(memberList, currentUserId)}>{children}</PlanMembersContext.Provider>
    </PlanTeamsContext.Provider>
  </PlannerReadOnlyContext.Provider>
);

describe('PersonAvatar', () => {
  it('shows a picture of the own API over the initials', () => {
    const { container } = render(<PersonAvatar name="Olga Owner" color="#111111" imageUrl={OWNER_PICTURE} />);
    expect(container.firstElementChild).toHaveAttribute('data-avatar', 'image');
    expect(container.querySelector('img')).toHaveAttribute('src', OWNER_PICTURE);
    expect(container.firstElementChild).toHaveTextContent('OO');
  });

  it('ignores a foreign URL and falls back to the initials when the picture fails', () => {
    const { container, rerender } = render(<PersonAvatar name="Bea" color="#111111" imageUrl="https://evil.example/x.png" />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.firstElementChild).toHaveAttribute('data-avatar', 'initials');

    rerender(<PersonAvatar name="Bea" color="#111111" imageUrl={OWNER_PICTURE} />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.firstElementChild).toHaveAttribute('data-avatar', 'initials');
  });
});

describe('PersonAvatarList and team pills', () => {
  it('shows a whole team as one pill with the team name, at its first member, and everyone else as avatars', () => {
    const { container } = render(withPlan(<PersonAvatarList personIds={['c', 'b', 'o']} persons={persons} />));
    const list = container.querySelector('.person-avatar-list')!;
    expect([...list.children].map((child) => child.getAttribute('data-team-pill') ?? child.getAttribute('title'))).toEqual(['Cem Dal', 'tech']);
    const pill = container.querySelector('[data-team-pill="tech"]')!;
    expect(pill).toHaveTextContent('Technik');
    expect(pill).toHaveAttribute('role', 'group');
    expect(pill).toHaveAttribute('aria-label', 'people.teamPill Technik Olga (Moderation), Ben Cho');
    expect(pill.tagName).toBe('SPAN');
    // A linked member's picture inside the pill.
    expect(pill.querySelectorAll('[data-avatar="image"]')).toHaveLength(1);
  });

  it('renders "+n" counters for large teams and at most six avatars', () => {
    const { container } = render(withPlan(<PersonAvatarList personIds={['m1', 'm2', 'm3', 'm4', 'm5', 'm6']} persons={persons} />));
    const pill = container.querySelector('[data-team-pill="mod"]')!;
    expect(pill.querySelectorAll('.team-pill-avatar')).toHaveLength(6);
    expect(pill.querySelector('[data-limit="4"]')).toHaveTextContent('+2');
    expect(pill.querySelector('[data-limit="2"]')).toHaveTextContent('+4');
  });

  it('shows no pill for a partial team', () => {
    const { container } = render(withPlan(<PersonAvatarList personIds={['m1', 'm2']} persons={persons} />));
    expect(container.querySelector('[data-team-pill]')).toBeNull();
    expect(container.querySelectorAll('[data-avatar]')).toHaveLength(2);
  });

  it('marks the compact variant for read-only rooms', () => {
    const { container } = render(withPlan(<PersonAvatarList personIds={['b', 'o']} persons={persons} compact />));
    expect(container.querySelector('.person-avatar-list')).toHaveClass('is-compact');
  });

  it('lets a click on the pill reach the card in edit mode', () => {
    const onCard = vi.fn();
    const { container } = render(withPlan(<div onClick={onCard}><PersonAvatarList personIds={['b', 'o']} persons={persons} /></div>));
    fireEvent.click(container.querySelector('[data-team-pill="tech"]')!);
    expect(onCard).toHaveBeenCalledTimes(1);
  });

  it('is a button in a read-only planner that lists all members', async () => {
    render(withPlan(<PersonAvatarList personIds={['m1', 'm2', 'm3', 'm4', 'm5', 'm6']} persons={persons} />, { readOnly: true }));
    const pill = screen.getByRole('button', { name: 'people.showTeamMembers Moderation' });
    fireEvent.click(pill);
    const list = await screen.findByText('people.teamMembersTitle Moderation');
    // The popover is named by its title.
    expect(screen.getByRole('dialog', { name: 'people.teamMembersTitle Moderation' })).toBeInTheDocument();
    const members = list.parentElement!.querySelector('[data-team-pill-members="mod"]')!;
    expect([...members.querySelectorAll('li')].map((li) => li.textContent)).toEqual(
      ['MMia', 'MMax', 'MMo', 'MMila', 'MMats', 'MMerle'],
    );
  });

  it('shows the picture of a linked person only while the account has access, with the account name in the tooltip', () => {
    const renamed: Person[] = [{ id: 'a', name: 'Alex Meier', color: '#111111', userId: 4 }, ...persons];
    const { container, unmount } = render(withPlan(<PersonAvatarList personIds={['o', 'x', 'a']} persons={renamed} />));
    const avatars = [...container.querySelectorAll('[data-avatar]')];
    expect(avatars.map((avatar) => avatar.getAttribute('data-avatar'))).toEqual(['image', 'initials', 'initials']);
    expect(avatars.map((avatar) => avatar.getAttribute('title'))).toEqual([
      'people.accountSuffix Olga (Moderation) · Technik Olga Owner',
      // Wave 6: linked to an account without access – greyed out and named inactive.
      'people.inactiveSuffix Ehemals',
      'people.accountSuffix Alex Meier Alex',
    ]);
    expect(avatars.map((avatar) => avatar.hasAttribute('data-inactive'))).toEqual([false, true, false]);
    expect(avatars[1]).toHaveClass('person-avatar--inactive');
    expect(avatars[1]).toHaveTextContent('people.inactive');
    unmount();

    // Public and snapshot links have no members: initials only.
    const anonymous = render(withPlan(<PersonAvatarList personIds={['o']} persons={persons} />, { memberList: null, currentUserId: null }));
    expect(anonymous.container.querySelector('img')).toBeNull();
  });
});

describe('details dialog: accounts with access', () => {
  const item: WorkshopItem = {
    id: 'i', type: 'block', blockTypeId: null, title: 'Wahlgang', duration: 15, notes: '', personIds: [],
  };

  const Harness = ({
    start = item,
    blockTypes = [],
    memberList = members,
    onAutoSave = () => {},
    withAdd = true,
  }: {
    start?: WorkshopItem;
    blockTypes?: BlockType[];
    memberList?: SessionMember[];
    onAutoSave?: (updates: Partial<WorkshopItem>) => void;
    withAdd?: boolean;
  }) => {
    const [plan, setPlan] = useState<Person[]>([{ id: 'c', name: 'Cem Dal', color: '#3B82F6' }]);
    const [current, setCurrent] = useState(start);
    const onAddPerson = (person: Omit<Person, 'id'>) => {
      const id = `new-${plan.length}`;
      setPlan((prev) => [...prev, { ...person, id }]);
      return id;
    };
    return withPlan(
      <>
        <output data-testid="plan">{JSON.stringify(plan)}</output>
        <BlockEditDialog
          item={current}
          blockTypes={blockTypes}
          persons={plan}
          onClose={() => {}}
          onSave={() => {}}
          onAutoSave={(updates) => {
            onAutoSave(updates);
            setCurrent((prev) => ({ ...prev, ...updates }));
          }}
          onAddPerson={withAdd ? onAddPerson : undefined}
        />
      </>,
      { memberList },
    );
  };

  const group = () => screen.getByRole('group', { name: 'dialog.members' });
  const planPersons = () => JSON.parse(screen.getByTestId('plan').textContent!) as Person[];

  it('lists the members that no person stands for, the logged-in person as "(du)" and view-only ones marked', async () => {
    render(<Harness />);
    await screen.findByText('dialog.persons');
    expect(group()).toHaveAccessibleDescription('dialog.membersHint');
    const chips = within(group()).getAllByRole('button');
    expect(chips.map((chip) => chip.textContent)).toEqual(['OOdialog.memberYou Olga Owner', 'AAlex', 'BBeadialog.memberViewOnly']);
  });

  it('links and assigns a member on click; afterwards it is a normal person chip', async () => {
    const onAutoSave = vi.fn();
    render(<Harness onAutoSave={onAutoSave} />);
    await screen.findByText('dialog.persons');
    fireEvent.click(within(group()).getByRole('button', { name: /Alex/ }));

    expect(planPersons().at(-1)).toEqual({ id: 'new-1', name: 'Alex', color: avatarColor(4), userId: 4 });
    expect(onAutoSave).toHaveBeenLastCalledWith(expect.objectContaining({ personIds: ['new-1'] }));
    // Alex is no longer offered as an account, but as an assigned person.
    expect(within(group()).queryByRole('button', { name: /Alex/ })).toBeNull();
    expect(screen.getAllByRole('button', { pressed: true }).map((chip) => chip.textContent)).toEqual([expect.stringContaining('Alex')]);
  });

  it('reuses an existing linked person instead of adding another one', async () => {
    const Reuse = () => {
      const [current, setCurrent] = useState(item);
      const onAddPerson = vi.fn(() => 'never');
      const linked: Person[] = [{ id: 'p-alex', name: 'Alex M.', color: '#000000', userId: 4 }];
      return withPlan(
        <BlockEditDialog
          item={current}
          blockTypes={[]}
          persons={linked}
          onClose={() => {}}
          onSave={() => {}}
          onAutoSave={(updates) => setCurrent((prev) => ({ ...prev, ...updates }))}
          onAddPerson={onAddPerson}
        />,
      );
    };
    render(<Reuse />);
    await screen.findByText('dialog.persons');
    // Alex has a person: not offered as an account; the others are.
    expect(within(group()).getAllByRole('button').map((chip) => chip.textContent)).toEqual(['OOdialog.memberYou Olga Owner', 'BBeadialog.memberViewOnly']);
  });

  it('shows no account group without edit rights (no onAddPerson) or when every member is linked', async () => {
    render(<Harness withAdd={false} />);
    await screen.findByText('dialog.title');
    expect(screen.queryByRole('group', { name: 'dialog.members' })).toBeNull();
  });

  it('shows the first 12 accounts and the rest behind "Alle anzeigen"', async () => {
    const many: SessionMember[] = Array.from({ length: 15 }, (_, index) => ({ id: index + 10, name: `Person ${index + 10}`, avatarUrl: null, permission: 'edit' }));
    render(<Harness memberList={many} />);
    await screen.findByText('dialog.persons');
    expect(within(group()).getAllByRole('button')).toHaveLength(13);
    fireEvent.click(within(group()).getByRole('button', { name: 'dialog.membersShowAll 15' }));
    expect(within(group()).getAllByRole('button')).toHaveLength(15);
  });

  it('shows a whole team as a bubble in the team colour', async () => {
    const TeamHarness = () => {
      const [current, setCurrent] = useState(item);
      return withPlan(
        <BlockEditDialog
          item={current}
          blockTypes={[]}
          persons={persons.filter((person) => person.teamId === 'tech')}
          onClose={() => {}}
          onSave={() => {}}
          onAutoSave={(updates) => setCurrent((prev) => ({ ...prev, ...updates }))}
        />,
      );
    };
    render(<TeamHarness />);
    const whole = await screen.findByRole('button', { name: 'dialog.wholeTeamOf Technik' });
    const row = () => document.querySelector<HTMLElement>('[data-team-group="tech"]')!;
    expect(row()).not.toHaveAttribute('data-whole-team');
    fireEvent.click(whole);
    expect(row()).toHaveAttribute('data-whole-team');
    expect(row().style.borderColor).toBe('#0891b2');
    fireEvent.click(screen.getByRole('button', { name: 'dialog.wholeTeamOf Technik' }));
    expect(row()).not.toHaveAttribute('data-whole-team');
  });
});

describe('details dialog: category change and default duration', () => {
  const types: BlockType[] = [
    { id: 'talk', name: 'Vortrag', color: '#123456', defaultDuration: 30 },
    { id: 'pause', name: 'Pause', color: '#654321', defaultDuration: 10 },
  ];
  const block: WorkshopItem = { id: 'i', type: 'block', blockTypeId: 'talk', title: 'Vortrag', duration: 30, notes: '' };

  const Harness = ({ onAutoSave }: { onAutoSave: (updates: Partial<WorkshopItem>) => void }) => {
    const [current, setCurrent] = useState(block);
    return withPlan(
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
      />,
    );
  };

  const chooseCategory = (name: string) => {
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    fireEvent.click(screen.getByRole('option', { name }));
  };

  it('moves an untouched duration to the new default in one save', async () => {
    const onAutoSave = vi.fn();
    render(<Harness onAutoSave={onAutoSave} />);
    await screen.findByText('dialog.blockType');
    chooseCategory('Pause');
    expect(onAutoSave).toHaveBeenCalledTimes(1);
    expect(onAutoSave).toHaveBeenLastCalledWith(expect.objectContaining({ blockTypeId: 'pause', duration: 10 }));
    expect(screen.getByLabelText<HTMLInputElement>('dialog.duration').value).toBe('10');
  });

  it('keeps a duration typed first', async () => {
    const onAutoSave = vi.fn();
    render(<Harness onAutoSave={onAutoSave} />);
    const duration = await screen.findByLabelText<HTMLInputElement>('dialog.duration');
    fireEvent.change(duration, { target: { value: '40' } });
    chooseCategory('Pause');
    expect(onAutoSave).toHaveBeenLastCalledWith(expect.objectContaining({ blockTypeId: 'pause', duration: 40 }));
  });
});

describe('category selector on the card', () => {
  const types: BlockType[] = [
    { id: 'talk', name: 'Vortrag', color: '#123456', defaultDuration: 30 },
    { id: 'pause', name: 'Pause', color: '#654321', defaultDuration: 10 },
  ];
  const pick = (name: string) => {
    fireEvent.keyDown(screen.getByRole('button', { name: /Vortrag|block\.typePlaceholder/ }), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitemradio', { name }));
  };

  it('changes category and an untouched duration in one update', () => {
    const onUpdate = vi.fn();
    render(<BlockTypeSelector blockTypes={types} selectedId="talk" duration={30} onUpdate={onUpdate} />);
    pick('Pause');
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith({ blockTypeId: 'pause', duration: 10 });
  });

  it('keeps a duration set by hand', () => {
    const onUpdate = vi.fn();
    render(<BlockTypeSelector blockTypes={types} selectedId="talk" duration={45} onUpdate={onUpdate} />);
    pick('Pause');
    expect(onUpdate).toHaveBeenCalledWith({ blockTypeId: 'pause' });
  });
});

describe('persons panel: linked accounts', () => {
  const linked: Person[] = [
    { id: 'o', name: 'Olga (Moderation)', color: '#111111', userId: 1 },
    { id: 'x', name: 'Ehemals', color: '#000000', userId: 99 },
    { id: 'c', name: 'Cem Dal', color: '#3B82F6' },
  ];

  const renderPanel = ({ editingPersonId = null, memberList = members }: { editingPersonId?: string | null; memberList?: SessionMember[] | null } = {}) => {
    const onChangePersonAccount = vi.fn();
    render(withPlan(
      <PersonsPanel
        persons={linked}
        isOpen
        onToggle={vi.fn()}
        onAddPerson={vi.fn()}
        editingPersonId={editingPersonId}
        onStartEditPerson={vi.fn()}
        onUpdatePerson={vi.fn()}
        onDeletePerson={vi.fn()}
        onChangePersonAccount={onChangePersonAccount}
        showNewPersonForm={false}
        newPersonColor="#6B7280"
        onShowNewPersonForm={vi.fn()}
        onHideNewPersonForm={vi.fn()}
      />,
      { memberList },
    ));
    return { onChangePersonAccount };
  };

  it('marks linked persons and greys out those whose account has no access any more („Inaktiv“, wave 6)', () => {
    renderPanel();
    const badges = [...document.querySelectorAll('[data-account-badge]')].map((badge) => [badge.getAttribute('data-account-badge'), badge.getAttribute('title')]);
    expect(badges).toEqual([
      ['linked', 'sidebar.linkedAccount Olga Owner'],
      ['inactive', 'people.inactive'],
    ]);
    expect(screen.getAllByTitle('people.accountSuffix Olga (Moderation) Olga Owner')[0]).toHaveAttribute('data-avatar', 'image');
    // The inactive person: greyed avatar, muted name, the short badge visible and the full text read out.
    const inactiveAvatar = screen.getAllByTitle('people.inactiveSuffix Ehemals').find((node) => node.hasAttribute('data-avatar'))!;
    expect(inactiveAvatar).toHaveAttribute('data-inactive');
    expect(inactiveAvatar).toHaveClass('person-avatar--inactive');
    expect(screen.getByText('Ehemals')).toHaveClass('person-name--inactive');
    const badge = document.querySelector('[data-account-badge="inactive"]')!;
    expect(badge).toHaveTextContent('people.inactiveShort');
    expect(badge.querySelector('.sr-only')).toHaveTextContent('people.inactive');
    // Persons with access and persons without account are never greyed out.
    expect(screen.getByText('Cem Dal')).not.toHaveClass('person-name--inactive');
    expect(document.querySelectorAll('[data-avatar][data-inactive]')).toHaveLength(1);
  });

  it('keeps an inactive person deletable and offers „Mit Konto zusammenlegen …“ only for persons without account', () => {
    const onLinkAccount = vi.fn();
    const onDeletePerson = vi.fn();
    render(withPlan(
      <PersonsPanel
        persons={linked}
        isOpen
        onToggle={vi.fn()}
        onAddPerson={vi.fn()}
        editingPersonId={null}
        onStartEditPerson={vi.fn()}
        onUpdatePerson={vi.fn()}
        onDeletePerson={onDeletePerson}
        onChangePersonAccount={vi.fn()}
        onLinkAccount={onLinkAccount}
        showNewPersonForm={false}
        newPersonColor="#6B7280"
        onShowNewPersonForm={vi.fn()}
        onHideNewPersonForm={vi.fn()}
      />,
    ));
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.mergeWithAccountOf Cem Dal' }));
    expect(onLinkAccount).toHaveBeenCalledWith(linked[2]);
    // Linked persons (with or without access) are already linked: no merge entry.
    expect(screen.queryByRole('button', { name: 'sidebar.mergeWithAccountOf Olga (Moderation)' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'sidebar.mergeWithAccountOf Ehemals' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.deletePersonNamed Ehemals' }));
    expect(onDeletePerson).toHaveBeenCalledWith('x');
  });

  it('offers no merge entry without the merge action', () => {
    renderPanel();
    expect(screen.queryByRole('button', { name: 'sidebar.mergeWithAccountOf Cem Dal' })).toBeNull();
  });

  it('claims nothing about access before the members have loaded', () => {
    renderPanel({ memberList: null });
    expect(document.querySelector('[data-account-badge]')).toBeNull();
  });

  it('offers "Kontonamen übernehmen" when the names differ, and unlinking only without access', () => {
    const { onChangePersonAccount } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.useAccountNameOf Olga (Moderation) Olga Owner' }));
    expect(onChangePersonAccount).toHaveBeenCalledWith('o', { name: 'Olga Owner' });
    // Linked to an account WITH access: the link stays, nothing to unlink (Requirement 5).
    expect(screen.queryByRole('button', { name: 'sidebar.unlinkAccountOf Olga (Moderation)' })).toBeNull();
    // Linked to an account that has no access any more: unlinking cleans up.
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.unlinkAccountOf Ehemals' }));
    expect(onChangePersonAccount).toHaveBeenCalledWith('x', { userId: undefined });
    // Not linked: no account actions.
    expect(screen.queryByRole('button', { name: 'sidebar.unlinkAccountOf Cem Dal' })).toBeNull();
  });

  it('shows the account in the edit form, without „Verknüpfung lösen“ while it has access', () => {
    const { onChangePersonAccount } = renderPanel({ editingPersonId: 'o' });
    const footer = document.querySelector('[data-account-footer]')!;
    expect(footer).toHaveTextContent('sidebar.accountLabel Olga Owner');
    fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: 'sidebar.useAccountName' }));
    expect(onChangePersonAccount).toHaveBeenCalledWith('o', { name: 'Olga Owner' });
    expect(within(footer as HTMLElement).queryByRole('button', { name: 'sidebar.unlinkAccount' })).toBeNull();
    expect(onChangePersonAccount).toHaveBeenCalledTimes(1);
  });

  it('offers „Verknüpfung lösen“ in the edit form of a person whose account has no access any more', () => {
    const { onChangePersonAccount } = renderPanel({ editingPersonId: 'x' });
    const footer = document.querySelector('[data-account-footer]')!;
    expect(footer).toHaveTextContent('people.inactive');
    expect(footer).toHaveTextContent('sidebar.inactiveHint');
    expect(within(footer as HTMLElement).queryByRole('button', { name: 'sidebar.useAccountName' })).toBeNull();
    fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: 'sidebar.unlinkAccount' }));
    expect(onChangePersonAccount).toHaveBeenCalledWith('x', { userId: undefined });
  });

  it('offers no unlinking and no account footer before the members have loaded', () => {
    renderPanel({ memberList: null });
    expect(screen.queryByRole('button', { name: 'sidebar.unlinkAccountOf Ehemals' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'sidebar.unlinkAccountOf Olga (Moderation)' })).toBeNull();
    cleanup();
    renderPanel({ memberList: null, editingPersonId: 'x' });
    expect(document.querySelector('[data-account-footer]')).toBeNull();
  });

  it('counts a read-only share as access: no unlinking', () => {
    renderPanel({ memberList: [...members, { id: 99, name: 'Ehemals Konto', permission: 'view' } as SessionMember] });
    expect(screen.queryByRole('button', { name: 'sidebar.unlinkAccountOf Ehemals' })).toBeNull();
  });
});

describe('team pill avatars (src/index.css)', () => {
  it('overlap only slightly, so both initials of a 20px avatar stay readable', () => {
    const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf-8');
    const overlap = /\.team-pill-avatar \+ \.team-pill-avatar \{ margin-left: -([\d.]+)rem; \}/.exec(css);
    expect(overlap).not.toBeNull();
    // 0.125rem = 2px, plus the 2px ring: the right 4px of a 20px avatar, outside the initials.
    expect(Number(overlap![1])).toBeLessThanOrEqual(0.125);
  });
});
