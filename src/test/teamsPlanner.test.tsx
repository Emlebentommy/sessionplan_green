/**
 * Teams in the real planner: „Mitwirkende“ shows the plan's teams, deleting a
 * team keeps its members (without team) and Undo in the toast brings it back;
 * the timeline names the team in avatar tooltips.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import type { WorkshopData } from '@/types/workshop';
import { openMenuOf, openTool } from './planner-tools';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { serveSession, stopServing } from './planner-session';

const plan = (): WorkshopData => makeWorkshop({
  teams: [{ id: 'tech', name: 'Technik', color: '#0891B2' }],
  persons: [
    { id: 'p1', name: 'Ada Lind', color: '#123456', teamId: 'tech' },
    { id: 'p2', name: 'Bo Kern', color: '#654321' },
  ],
  items: [makeBlock({ id: 'b', title: 'Wahlgang', personIds: ['p1'] })],
});

const renderPlanner = () => {
  const served = serveSession(plan());
  render(
    <AuthProvider initialState={served.api.authState()}>
      <MemoryRouter initialEntries={['/s']}>
        <Toaster />
        <Routes>
          <Route path="/s" element={<WorkshopPlanner source={served.source} />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
  return served;
};

describe('teams in the planner', () => {
  beforeEach(() => {
    clearAllStorage();
    window.history.replaceState(null, '', '/');
  });
  afterEach(stopServing);

  it('names the team in the avatar tooltip of the timeline', async () => {
    renderPlanner();
    expect(await screen.findByTitle('Ada Lind · Technik')).toBeInTheDocument();
  });

  it('deletes a team from „Mitwirkende“ and brings it back with Undo', async () => {
    renderPlanner();
    await screen.findByTitle('Ada Lind · Technik');
    const sidebar = openTool('people');

    const team = await within(sidebar).findByRole('group', { name: 'Technik' });
    expect(within(team).getByText('Ada Lind')).toBeInTheDocument();
    const menu = openMenuOf(team.querySelector<HTMLElement>('[data-team-id] [data-row-menu-trigger]')!);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'tools.people.deleteTeam' }));

    await waitFor(() => expect(within(sidebar).queryByRole('group', { name: 'Technik' })).toBeNull());
    // The member stays, now without a team.
    expect(within(sidebar).getByText('Ada Lind')).toBeInTheDocument();
    // The panel's avatar and the one on the block: neither names a team any more.
    expect(screen.queryByTitle('Ada Lind · Technik')).toBeNull();
    expect(screen.getAllByTitle('Ada Lind').length).toBeGreaterThan(0);

    expect(await screen.findByText('actions.deleted.team')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'actions.undo' }));
    expect(await within(sidebar).findByRole('group', { name: 'Technik' })).toBeInTheDocument();
    expect(await screen.findByTitle('Ada Lind · Technik')).toBeInTheDocument();
  });
});
