/**
 * Package PPL in the real planner (fake API):
 * - the accounts with access are loaded once per stored session (never for
 *   public links), offered in the details dialog and turned into linked
 *   persons whose card shows the account's picture;
 * - viewers see those pictures too, the public link shows initials only and
 *   never carries the account links;
 * - a category's default duration is used when a block is added from the
 *   „Hinzufügen“ (click and digit shortcut);
 * - a whole team shows as a team pill on the card (a button for viewers).
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { avatarColor } from '@/lib/userAvatar';
import type { WorkshopSource } from '@/lib/workshopServer';
import type { WorkshopData } from '@/types/workshop';
import { resetScreen, setScreen } from './planner-tools';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { createFakeApi, type FakeApi } from './fake-api';

const OWNER = 1;
const EDITOR = 2;
const VIEWER = 3;

const setup = (data: WorkshopData, as: number) => {
  const api = createFakeApi({ users: [{ id: OWNER, name: 'Olga' }, { id: EDITOR, name: 'Alex' }, { id: VIEWER, name: 'Bea' }] });
  const picture = api.setAvatar(OWNER)!;
  const session = api.addSession({ ownerId: OWNER, data, shares: { [EDITOR]: 'edit', [VIEWER]: 'view' }, publicToken: 'public-token' });
  setCsrfToken(api.loginAs(as));
  api.install();
  return { api, session, picture, source: { kind: 'session', id: session.id } as WorkshopSource };
};

const renderPlanner = (api: FakeApi, source: WorkshopSource) => {
  render(
    <AuthProvider initialState={api.authState()}>
      <LibraryProvider>
        <MemoryRouter initialEntries={['/s']}>
          <Routes>
            <Route path="/s" element={<WorkshopPlanner source={source} />} />
          </Routes>
        </MemoryRouter>
      </LibraryProvider>
    </AuthProvider>,
  );
};

const card = (id: string) => document.querySelector<HTMLElement>(`[data-item-id="${id}"]`)!;
const membersRequests = (api: FakeApi) => api.requests.filter((request) => request.method === 'GET' && /\/members$/.test(request.path));

beforeEach(() => clearAllStorage());
afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('accounts with access in the planner', () => {
  it('lets the owner pick an account in the details dialog: a linked person is added, assigned and saved, with the picture on the card', async () => {
    const { api, session, picture, source } = setup(makeWorkshop({ items: [makeBlock({ id: 'b1', title: 'Wahlgang' })] }), OWNER);
    renderPlanner(api, source);
    await screen.findByDisplayValue('Wahlgang');
    await waitFor(() => expect(membersRequests(api)).toHaveLength(1));

    fireEvent.click(card('b1').querySelector('.block-card')!);
    const dialog = await screen.findByRole('dialog');
    const group = within(dialog).getByRole('group', { name: 'dialog.members' });
    const chips = within(group).getAllByRole('button');
    expect(chips.map((chip) => chip.textContent)).toEqual(['Odialog.memberYou', 'AAlex', 'BBeadialog.memberViewOnly']);

    fireEvent.click(chips[0]);
    expect(within(dialog).queryByRole('group', { name: 'dialog.members' })).not.toBeNull();
    expect(within(within(dialog).getByRole('group', { name: 'dialog.members' })).getAllByRole('button')).toHaveLength(2);
    fireEvent.click(within(dialog).getByRole('button', { name: 'dialog.save' }));

    await waitFor(() => expect(api.sessions.get(session.id)!.data.items[0].personIds).toHaveLength(1), { timeout: 4000 });
    const stored = api.sessions.get(session.id)!.data;
    const person = stored.persons.find((entry) => entry.userId === OWNER)!;
    expect(person).toMatchObject({ name: 'Olga', color: avatarColor(OWNER), userId: OWNER });
    expect(stored.items[0].personIds).toEqual([person.id]);
    await waitFor(() => expect(card('b1').querySelector('img')).toHaveAttribute('src', picture));
  });

  it('shows viewers the picture of a linked person and a whole team as a pill button', async () => {
    const data = makeWorkshop({
      teams: [{ id: 'tech', name: 'Technik', color: '#0891B2' }],
      persons: [
        { id: 'p-olga', name: 'Olga', color: '#111111', userId: OWNER },
        { id: 't1', name: 'Tina', color: '#222222', teamId: 'tech' },
        { id: 't2', name: 'Tom', color: '#333333', teamId: 'tech' },
      ],
      items: [makeBlock({ id: 'b1', title: 'Wahlgang', personIds: ['p-olga', 't1', 't2'] })],
    });
    const { api, picture, source } = setup(data, VIEWER);
    renderPlanner(api, source);
    await screen.findByText('Wahlgang');
    await waitFor(() => expect(card('b1').querySelector('img')).toHaveAttribute('src', picture));
    const pill = within(card('b1')).getByRole('button', { name: 'people.showTeamMembers' });
    expect(pill).toHaveAttribute('data-team-pill', 'tech');
    expect(pill).toHaveTextContent('Technik');
  });

  it('never asks for members on the public link, and shows initials there', async () => {
    const data = makeWorkshop({
      persons: [{ id: 'p-olga', name: 'Olga', color: '#111111', userId: OWNER }],
      items: [makeBlock({ id: 'b1', title: 'Wahlgang', personIds: ['p-olga'] })],
    });
    const { api } = setup(data, VIEWER);
    renderPlanner(api, { kind: 'public', token: 'public-token' });
    await screen.findByText('Wahlgang');
    const publicRead = api.requests.find((request) => request.method === 'GET' && request.path === '/public/public-token');
    expect(publicRead).toBeDefined();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(membersRequests(api)).toHaveLength(0);
    expect(card('b1').querySelector('img')).toBeNull();
    expect(card('b1').querySelector('[data-avatar]')).toHaveAttribute('data-avatar', 'initials');
  });
});

describe('default duration of a category in the planner', () => {
  it('gives blocks added from „Hinzufügen“ (click and digit shortcut) the category default', async () => {
    const data = makeWorkshop({
      blockTypes: [
        { id: 'talk', name: 'Vortrag', color: '#123456', defaultDuration: 25 },
        { id: 'plain', name: 'Frei', color: '#654321' },
      ],
      items: [],
    });
    setScreen({ width: 1440 });
    const { api, session, source } = setup(data, OWNER);
    renderPlanner(api, source);
    // An empty session opens „Hinzufügen“ by itself (from md).
    const aside = await waitFor(() => {
      const element = document.getElementById('tool-panel-add');
      expect(element).not.toBeNull();
      expect(element).not.toHaveAttribute('hidden');
      return element!;
    });
    const row = await within(aside).findByText('Vortrag');
    expect(within(row.closest('[data-tool-row]') as HTMLElement).getByText('units.minutes')).toBeInTheDocument();

    fireEvent.click(row);
    fireEvent.click(within(aside).getByText('Frei'));
    await waitFor(() => expect(api.sessions.get(session.id)!.data.items).toHaveLength(2), { timeout: 4000 });
    expect(api.sessions.get(session.id)!.data.items.map((item) => [item.blockTypeId, item.duration])).toEqual([
      ['talk', 25],
      ['plain', 15],
    ]);

    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(window, { key: '1', code: 'Digit1' });
    await waitFor(() => expect(api.sessions.get(session.id)!.data.items).toHaveLength(3), { timeout: 4000 });
    expect(api.sessions.get(session.id)!.data.items[2]).toMatchObject({ blockTypeId: 'talk', duration: 25 });
    resetScreen();
  });
});

describe('whole teams in the presenter', () => {
  it('names a whole team once (with its members) and everyone else by name', async () => {
    const data = makeWorkshop({
      teams: [{ id: 'tech', name: 'Technik', color: '#0891B2' }],
      persons: [
        { id: 't1', name: 'Anna', color: '#222222', teamId: 'tech' },
        { id: 't2', name: 'Ben', color: '#333333', teamId: 'tech' },
        { id: 'c', name: 'Clara', color: '#444444' },
      ],
      items: [makeBlock({ id: 'intro', title: 'Intro', personIds: ['c', 't1', 't2'] })],
    });
    render(
      <MemoryRouter initialEntries={['/s']}>
        <Routes>
          <Route path="/s" element={<WorkshopPlanner source={{ kind: 'snapshot', data }} />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    await screen.findByRole('region', { name: 'bar.region' });
    act(() => { fireEvent.keyDown(document.body, { key: 'f', code: 'KeyF' }); });
    const presenter = await screen.findByRole('dialog');
    fireEvent.click(within(presenter).getByRole('radio', { name: 'presenter.moderation' }));
    // Without loaded translations the team reads as its key; the order follows the assignment.
    expect(await within(presenter).findByText('Clara, people.teamWithMembers')).toBeInTheDocument();
  });
});
