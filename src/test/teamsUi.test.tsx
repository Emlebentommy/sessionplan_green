/**
 * Teams of persons ("Mitwirkende"): the sidebar panel groups persons by team
 * and manages teams, the details dialog assigns a whole team at once, and
 * avatars and the room picker name the team.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PersonsPanel } from '@/modules/sidebar/PersonsPanel';
import { BlockEditDialog } from '@/modules/timeline/BlockEditDialog';
import { LanePersonPicker } from '@/modules/timeline/atoms/LanePersonPicker';
import { PersonAvatarList } from '@/modules/timeline/atoms/PersonAvatarList';
import { PlanTeamsContext } from '@/modules/planner/planTeams';
import type { Person, Team, WorkshopItem } from '@/types/workshop';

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

const teams: Team[] = [
  { id: 'tech', name: 'Technik', color: '#0891B2' },
  { id: 'mod', name: 'Moderation', color: '#C2410C' },
  { id: 'press', name: 'Presse', color: '#6B7280' },
];

const persons: Person[] = [
  { id: 'a', name: 'Anna Berg', color: '#DC2626', teamId: 'mod' },
  { id: 'b', name: 'Ben Cho', color: '#16A34A', teamId: 'tech' },
  { id: 'c', name: 'Cem Dal', color: '#3B82F6' },
  { id: 'd', name: 'Dana Eck', color: '#000000', teamId: 'tech' },
];

const renderPanel = (props: Partial<Parameters<typeof PersonsPanel>[0]> = {}) => {
  const handlers = {
    onAddPerson: vi.fn(),
    onUpdatePerson: vi.fn(),
    onDeletePerson: vi.fn(),
    onAddTeam: vi.fn(),
    onUpdateTeam: vi.fn(),
    onDeleteTeam: vi.fn(),
    onStartEditPerson: vi.fn(),
  };
  const result = render(
    <PersonsPanel
      persons={persons}
      teams={teams}
      isOpen
      onToggle={vi.fn()}
      editingPersonId={null}
      showNewPersonForm={false}
      newPersonColor="#6B7280"
      onShowNewPersonForm={vi.fn()}
      onHideNewPersonForm={vi.fn()}
      {...handlers}
      {...props}
    />,
  );
  return { ...handlers, ...result };
};

/** Picks an option of the open-able Radix select with this accessible name. */
const chooseOption = (combobox: HTMLElement, option: string) => {
  fireEvent.keyDown(combobox, { key: 'Enter' });
  fireEvent.click(screen.getByRole('option', { name: option }));
};

describe('PersonsPanel', () => {
  it('lists persons flat without teams and offers to add a team', () => {
    const { container } = renderPanel({ teams: [] });
    expect(screen.queryByRole('group', { name: 'Technik' })).toBeNull();
    expect(screen.queryByText('sidebar.noTeam')).toBeNull();
    expect([...container.querySelectorAll('.sidebar-item-static')].map((row) => row.textContent)).toEqual(
      persons.map((person) => expect.stringContaining(person.name)),
    );
    expect(screen.getByRole('button', { name: 'sidebar.addTeam' })).toBeInTheDocument();
  });

  it('groups persons under their teams in plan order, then "Ohne Team"', () => {
    renderPanel();
    const tech = screen.getByRole('group', { name: 'Technik' });
    expect(within(tech).getByText('Ben Cho')).toBeInTheDocument();
    expect(within(tech).getByText('Dana Eck')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Moderation' })).getByText('Anna Berg')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Presse' })).getByText('sidebar.teamEmpty')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'sidebar.noTeam' })).getByText('Cem Dal')).toBeInTheDocument();
    const order = screen.getAllByRole('group').map((group) => group.getAttribute('aria-labelledby') && group.querySelector('[id]')?.textContent);
    expect(order).toEqual(['Technik', 'Moderation', 'Presse', 'sidebar.noTeam']);
  });

  it('adds a person directly into a team from its "+"', () => {
    const { onAddPerson } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.addPersonToTeam Presse' }));
    const form = screen.getByRole('group', { name: 'sidebar.addPersonToTeam Presse' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'sidebar.personNameLabel' }), { target: { value: 'Pia Quast' } });
    fireEvent.click(within(form).getByRole('button', { name: 'sidebar.addSubmit' }));
    expect(onAddPerson).toHaveBeenCalledWith('Pia Quast', '#6B7280', 'press');
  });

  it('enables saving when only the team changes, and passes the new team', () => {
    const { onUpdatePerson } = renderPanel({ editingPersonId: 'c' });
    const form = screen.getByRole('group', { name: 'sidebar.editPerson' });
    const save = within(form).getByRole('button', { name: 'dialog.save' });
    expect(save).toBeDisabled();

    chooseOption(within(form).getByRole('combobox', { name: 'sidebar.team' }), 'Moderation');
    expect(save).toBeEnabled();
    fireEvent.click(save);
    expect(onUpdatePerson).toHaveBeenCalledWith('c', 'Cem Dal', '#3B82F6', 'mod');
  });

  it('takes a person out of its team with "Ohne Team"', () => {
    const { onUpdatePerson } = renderPanel({ editingPersonId: 'b' });
    const form = screen.getByRole('group', { name: 'sidebar.editPerson' });
    chooseOption(within(form).getByRole('combobox', { name: 'sidebar.team' }), 'sidebar.noTeam');
    fireEvent.click(within(form).getByRole('button', { name: 'dialog.save' }));
    expect(onUpdatePerson).toHaveBeenCalledWith('b', 'Ben Cho', '#16A34A', null);
  });

  it('creates, renames and deletes teams', () => {
    const { onAddTeam, onUpdateTeam, onDeleteTeam } = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'sidebar.addTeam' }));
    const newTeam = screen.getByRole('group', { name: 'sidebar.addTeam' });
    // A visible label names the field; creating says "Hinzufügen" like the other add forms.
    fireEvent.change(within(newTeam).getByRole('textbox', { name: 'sidebar.teamNameLabel' }), { target: { value: 'Awareness' } });
    fireEvent.click(within(newTeam).getByRole('button', { name: 'sidebar.addSubmit' }));
    expect(onAddTeam).toHaveBeenCalledWith('Awareness', '#0891B2');

    const tech = screen.getByRole('group', { name: 'Technik' });
    fireEvent.click(within(tech).getByRole('button', { name: 'sidebar.editTeamNamed Technik' }));
    const edit = screen.getByRole('group', { name: 'sidebar.editTeam' });
    fireEvent.change(within(edit).getByPlaceholderText('sidebar.teamNamePlaceholder'), { target: { value: 'Ton & Licht' } });
    fireEvent.click(within(edit).getByRole('button', { name: 'dialog.save' }));
    expect(onUpdateTeam).toHaveBeenCalledWith('tech', 'Ton & Licht', '#0891B2');

    fireEvent.click(within(screen.getByRole('group', { name: 'Moderation' })).getByRole('button', { name: 'sidebar.deleteTeamNamed Moderation' }));
    expect(onDeleteTeam).toHaveBeenCalledWith('mod');
  });

  it('offers the team choice when adding a person from the bottom', () => {
    const { onAddPerson } = renderPanel({ showNewPersonForm: true });
    const form = screen.getByRole('group', { name: 'sidebar.addPerson' });
    fireEvent.change(within(form).getByPlaceholderText('sidebar.addPerson'), { target: { value: 'Ola' } });
    chooseOption(within(form).getByRole('combobox', { name: 'sidebar.team' }), 'Technik');
    fireEvent.click(within(form).getByRole('button', { name: 'sidebar.addSubmit' }));
    expect(onAddPerson).toHaveBeenCalledWith('Ola', '#6B7280', 'tech');
  });
});

describe('details dialog with teams', () => {
  const item: WorkshopItem = {
    id: 'i', type: 'block', blockTypeId: null, title: 'Wahlgang', duration: 20, notes: '', material: '', personIds: ['c'],
  };

  const Harness = ({ onAutoSave }: { onAutoSave: (updates: Partial<WorkshopItem>) => void }) => {
    const [current, setCurrent] = useState(item);
    return (
      <PlanTeamsContext.Provider value={teams}>
        <BlockEditDialog
          item={current}
          blockTypes={[]}
          persons={persons}
          onClose={() => {}}
          onSave={() => {}}
          onAutoSave={(updates) => {
            onAutoSave(updates);
            setCurrent((prev) => ({ ...prev, ...updates }));
          }}
        />
      </PlanTeamsContext.Provider>
    );
  };

  it('assigns and removes a whole team in one change each', async () => {
    const onAutoSave = vi.fn();
    render(<Harness onAutoSave={onAutoSave} />);
    const whole = await screen.findByRole('button', { name: 'dialog.wholeTeamOf Technik' });
    expect(whole).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(whole);
    expect(onAutoSave).toHaveBeenCalledTimes(1);
    expect(onAutoSave).toHaveBeenLastCalledWith(expect.objectContaining({ personIds: ['c', 'b', 'd'] }));
    expect(screen.getByRole('button', { name: 'dialog.wholeTeamOf Technik' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'dialog.wholeTeamOf Technik' }));
    expect(onAutoSave).toHaveBeenLastCalledWith(expect.objectContaining({ personIds: ['c'] }));
  });

  it('shows the persons team by team, then without team', async () => {
    render(<Harness onAutoSave={vi.fn()} />);
    await screen.findByRole('button', { name: 'dialog.wholeTeamOf Technik' });
    const groups = [...document.querySelectorAll('[data-team-group]')].map((group) => group.getAttribute('data-team-group'));
    expect(groups).toEqual(['tech', 'mod', '']);
    // A team without members has nothing to assign.
    expect(screen.queryByRole('button', { name: 'dialog.wholeTeamOf Presse' })).toBeNull();
  });
});

describe('avatars and room picker', () => {
  const withTeams = (children: ReactNode) => <PlanTeamsContext.Provider value={teams}>{children}</PlanTeamsContext.Provider>;

  it('names the team in the avatar tooltip', () => {
    render(withTeams(<PersonAvatarList personIds={['b', 'c']} persons={persons} />));
    expect(screen.getByTitle('Ben Cho · Technik')).toBeInTheDocument();
    expect(screen.getByTitle('Cem Dal')).toBeInTheDocument();
  });

  it('orders the room picker by team with dividers between the teams', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const onToggle = vi.fn();
    const { container } = render(<LanePersonPicker persons={persons} teams={teams} selectedIds={[]} onToggle={onToggle} />);
    const titles = [...container.querySelectorAll('[title]')].map((avatar) => avatar.getAttribute('title'));
    expect(titles).toEqual(['Ben Cho · Technik', 'Dana Eck · Technik', 'Anna Berg · Moderation', 'Cem Dal']);
    expect(container.querySelectorAll('[data-team-divider]')).toHaveLength(2);

    act(() => {
      fireEvent.click(screen.getByTitle('Dana Eck · Technik'));
    });
    expect(onToggle).toHaveBeenCalledWith('d');
  });

  it('keeps the picker ungrouped without teams', () => {
    const { container } = render(<LanePersonPicker persons={persons} selectedIds={[]} onToggle={vi.fn()} />);
    expect(container.querySelectorAll('[data-team-divider]')).toHaveLength(0);
    expect(screen.getByTitle('Anna Berg')).toBeInTheDocument();
  });
});
