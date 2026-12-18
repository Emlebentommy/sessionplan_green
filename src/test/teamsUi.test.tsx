/**
 * Teams of persons ("Mitwirkende"): the tool panel groups persons by team
 * and manages teams (views „Neue Person“, „Team bearbeiten“ …), the details dialog assigns a whole team at once, and
 * avatars and the room picker name the team.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PeoplePanelHarness } from './panel-harness';
import { openRowMenu, toolPanel } from './planner-tools';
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

const renderPanel = (props: Partial<Parameters<typeof PeoplePanelHarness>[0]> = {}) => {
  const handlers = {
    onAddPerson: vi.fn(() => 'new-person'),
    onUpdatePerson: vi.fn(),
    onDeletePerson: vi.fn(),
    onAddTeam: vi.fn(() => 'new-team'),
    onUpdateTeam: vi.fn(),
    onDeleteTeam: vi.fn(),
  };
  const result = render(<PeoplePanelHarness persons={persons} teams={teams} mergeEnv={null} {...handlers} {...props} />);
  return { ...handlers, ...result };
};

/** Picks an option of the open-able Radix select with this accessible name. */
const chooseOption = (combobox: HTMLElement, option: string) => {
  fireEvent.keyDown(combobox, { key: 'Enter' });
  fireEvent.click(screen.getByRole('option', { name: option }));
};

const viewForm = (name: string) => screen.getByRole('form', { name });
/** Opens a person's „Person bearbeiten“ by a click on its row. */
const editPerson = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^tools\\.people\\.rowEdit ${name}`) }));

describe('PeoplePanel („Mitwirkende“)', () => {
  it('lists persons flat without teams; the footer adds persons and teams', () => {
    const { container } = renderPanel({ teams: [] });
    expect(screen.queryByRole('group', { name: 'Technik' })).toBeNull();
    expect(screen.queryByText('tools.people.noTeam')).toBeNull();
    expect([...container.querySelectorAll('[data-person-id] [data-row-name]')].map((row) => row.textContent)).toEqual(
      persons.map((person) => person.name),
    );
    expect(screen.getByRole('button', { name: 'tools.people.addPersonAria' })).toHaveTextContent('tools.people.addPerson');
    expect(screen.getByRole('button', { name: 'tools.people.addTeamAria' })).toHaveTextContent('tools.people.addTeam');
  });

  it('groups persons under their teams in plan order, then "Ohne Team"', () => {
    renderPanel();
    const tech = screen.getByRole('group', { name: 'Technik' });
    expect(within(tech).getByText('Ben Cho')).toBeInTheDocument();
    expect(within(tech).getByText('Dana Eck')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Moderation' })).getByText('Anna Berg')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Presse' })).getByText('tools.people.teamEmpty')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'tools.people.noTeam' })).getByText('Cem Dal')).toBeInTheDocument();
    const order = screen.getAllByRole('group').map((group) => document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent);
    expect(order).toEqual(['Technik', 'Moderation', 'Presse', 'tools.people.noTeam']);
  });

  it('adds a person directly into a team from the team\'s „…“ (team and colour chosen to begin with)', () => {
    const { onAddPerson } = renderPanel();
    const menu = openRowMenu(toolPanel('people'), 'tools.rowActions Presse');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'tools.people.addToTeam' }));
    const form = viewForm('tools.view.personNew');
    fireEvent.change(within(form).getByRole('textbox', { name: 'tools.view.name' }), { target: { value: 'Pia Quast' } });
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.add' }));
    expect(onAddPerson).toHaveBeenCalledWith({ name: 'Pia Quast', color: '#6B7280', teamId: 'press' });
    // Back to the list.
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('saves when only the team changes, and passes the new team', () => {
    const { onUpdatePerson } = renderPanel();
    editPerson('Cem Dal');
    const form = viewForm('tools.view.personEdit');
    chooseOption(within(form).getByRole('combobox', { name: 'tools.view.team' }), 'Moderation');
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdatePerson).toHaveBeenCalledWith('c', { name: 'Cem Dal', color: '#3B82F6', teamId: 'mod' });
  });

  it('saving an unchanged person just goes back (no change)', () => {
    const { onUpdatePerson } = renderPanel();
    editPerson('Cem Dal');
    fireEvent.click(within(viewForm('tools.view.personEdit')).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdatePerson).not.toHaveBeenCalled();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('takes a person out of its team with "Ohne Team"', () => {
    const { onUpdatePerson } = renderPanel();
    editPerson('Ben Cho');
    const form = viewForm('tools.view.personEdit');
    chooseOption(within(form).getByRole('combobox', { name: 'tools.view.team' }), 'tools.view.noTeam');
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdatePerson).toHaveBeenCalledWith('b', { name: 'Ben Cho', color: '#16A34A', teamId: undefined });
  });

  it('creates, renames and deletes teams (deleting keeps the members)', () => {
    const { onAddTeam, onUpdateTeam, onDeleteTeam } = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'tools.people.addTeamAria' }));
    const newTeam = viewForm('tools.view.teamNew');
    fireEvent.change(within(newTeam).getByRole('textbox', { name: 'tools.view.name' }), { target: { value: 'Awareness' } });
    fireEvent.click(within(newTeam).getByRole('button', { name: 'tools.view.add' }));
    expect(onAddTeam).toHaveBeenCalledWith({ name: 'Awareness', color: '#0891B2' });

    // A click on the team row opens „Team bearbeiten“.
    fireEvent.click(within(screen.getByRole('group', { name: 'Technik' })).getByRole('button', { name: /^tools\.people\.rowEdit Technik/ }));
    const edit = viewForm('tools.view.teamEdit');
    fireEvent.change(within(edit).getByPlaceholderText('sidebar.teamNamePlaceholder'), { target: { value: 'Ton & Licht' } });
    fireEvent.click(within(edit).getByRole('button', { name: 'tools.view.save' }));
    expect(onUpdateTeam).toHaveBeenCalledWith('tech', { name: 'Ton & Licht', color: '#0891B2' });

    const menu = openRowMenu(toolPanel('people'), 'tools.rowActions Moderation');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'tools.people.deleteTeam Moderation' }));
    expect(onDeleteTeam).toHaveBeenCalledWith('mod');
  });

  it('offers the team choice in „Neue Person“ from the footer', () => {
    const { onAddPerson } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'tools.people.addPersonAria' }));
    const form = viewForm('tools.view.personNew');
    fireEvent.change(within(form).getByPlaceholderText('tools.view.personPlaceholder'), { target: { value: 'Ola' } });
    chooseOption(within(form).getByRole('combobox', { name: 'tools.view.team' }), 'Technik');
    fireEvent.click(within(form).getByRole('button', { name: 'tools.view.add' }));
    expect(onAddPerson).toHaveBeenCalledWith({ name: 'Ola', color: '#6B7280', teamId: 'tech' });
  });
});

describe('details dialog with teams', () => {
  const item: WorkshopItem = {
    id: 'i', type: 'block', blockTypeId: null, title: 'Wahlgang', duration: 20, notes: '', personIds: ['c'],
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
