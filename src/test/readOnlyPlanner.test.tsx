/**
 * The planner without edit permission — a snapshot link, the public link and a
 * `view` share — is really read-only: no sidebar, drag handles, inline fields,
 * item menus, add buttons or editing shortcuts. Live Mode, export and the way
 * to an own copy stay. Taking over a copy creates a new session.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/contexts/AuthContext';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import type { WorkshopSource } from '@/lib/workshopServer';
import { clearAllStorage, makeBlock, makeBreakout, makeGroup, makeWorkshop } from './test-helpers';
import { createFakeApi, type FakeApi } from './fake-api';
import { GUEST_ID, serveSession } from './planner-session';

const plan = () => makeWorkshop({
  workshop: { ...makeWorkshop().workshop, title: 'Klausur', description: 'Zwei Tage' },
  items: [
    makeBlock({ id: 'intro', title: 'Intro', notes: 'Begrüßung' }),
    makeGroup([makeBlock({ id: 'inner', title: 'Inside' })], { id: 'group', title: 'Phase' }),
    makeBreakout([makeBlock({ id: 'room', title: 'Room work', laneIndex: 1 })], { id: 'breakout', lanes: 2 }),
  ],
});

const Where = () => {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}</output>;
};

const renderPlanner = (source: WorkshopSource, api: FakeApi | null, path = '/view') => {
  const tree: ReactNode = (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={path} element={<WorkshopPlanner source={source} />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
  render(api ? <AuthProvider initialState={api.authState()}>{tree}</AuthProvider> : tree);
};

const expectReadOnlyTimeline = () => {
  expect(document.querySelector('[data-drag-handle]')).toBeNull();
  expect(document.querySelector('input[data-block-title-input]')).toBeNull();
  expect(document.querySelector('input[data-session-title-input]')).toBeNull();
  expect(document.querySelector('button[aria-label="actions.menu"]')).toBeNull();
  expect(document.querySelector('aside')).toBeNull();
  expect(screen.queryByRole('button', { name: 'planner.menu' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'planner.undo' })).toBeNull();
  expect(screen.queryByText('block.newBlock')).toBeNull();
  expect(screen.queryByText('block.addBlock')).toBeNull();
  expect(screen.getByText('Intro')).toBeInTheDocument();
  expect(screen.getByText('Room work')).toBeInTheDocument();
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Klausur');
  expect(screen.getByText('planner.readOnlyChip')).toBeInTheDocument();
};

beforeEach(() => {
  clearAllStorage();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('a snapshot link', () => {
  it('shows the plan read-only, with Live Mode and export', async () => {
    renderPlanner({ kind: 'snapshot', data: plan() }, null);
    expectReadOnlyTimeline();

    fireEvent.click(screen.getByRole('button', { name: 'planner.startLiveMode' }));
    expect(screen.getByRole('button', { name: 'planner.stopLiveMode' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'planner.exportMenu' }));
    expect(await screen.findByRole('button', { name: /planner\.exportJson/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /planner\.exportCsv/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'planner.reset' })).toBeNull();
  });

  it('opens no edit dialog and ignores editing shortcuts', () => {
    renderPlanner({ kind: 'snapshot', data: plan() }, null);
    fireEvent.click(screen.getByText('Intro'));
    expect(screen.queryByRole('dialog')).toBeNull();

    const blocksBefore = document.querySelectorAll('[data-item-id]').length;
    act(() => {
      fireEvent.keyDown(document.body, { key: 'n', code: 'KeyN' });
      fireEvent.keyDown(document.body, { key: 'Enter', code: 'Enter' });
    });
    expect(document.querySelectorAll('[data-item-id]')).toHaveLength(blocksBefore);
  });

  it('asks to log in before taking it over, and keeps it for after the login', async () => {
    const api = createFakeApi();
    renderPlanner({ kind: 'snapshot', data: plan() }, api);
    expect(screen.getByText('planner.readOnlyView.snapshotTitle')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'planner.loginToTakeOver' }));
    expect(screen.getByTestId('where').textContent).toBe('/login');
    expect(JSON.parse(sessionStorage.getItem('sp:pending-snapshot-import') ?? 'null')).toMatchObject({ day: null });
  });

  it('takes it over as a new session when logged in', async () => {
    const api = createFakeApi({ users: [{ id: 1 }] });
    setCsrfToken(api.loginAs(1));
    api.install();
    renderPlanner({ kind: 'snapshot', data: plan() }, api);

    fireEvent.click(screen.getByRole('button', { name: 'planner.takeOverSnapshot' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/s\//));
    const [created] = [...api.sessions.values()];
    expect(created.ownerId).toBe(1);
    expect(created.data.workshop.title).toBe('Klausur');
    expect(created.data.items.map((item) => item.id)).toEqual(['intro', 'group', 'breakout']);
    expect(screen.getByTestId('where').textContent).toBe(`/s/${created.id}`);
  });
});

describe('the public link', () => {
  const servePublic = () => {
    const api = createFakeApi({ users: [{ id: 1, name: 'Olga' }, { id: 2 }] });
    const session = api.addSession({ ownerId: 1, data: plan(), publicToken: 'public-token' });
    api.install();
    return { api, session };
  };

  it('shows the current state read-only without login', async () => {
    const { api } = servePublic();
    renderPlanner({ kind: 'public', token: 'public-token' }, api);
    await screen.findByText('Intro');
    expectReadOnlyTimeline();
    expect(screen.getByText('planner.readOnlyView.publicTitle')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'planner.loginToCopy' })).toBeInTheDocument();
  });

  it('saves a copy for a logged-in person', async () => {
    const { api, session } = servePublic();
    setCsrfToken(api.loginAs(2));
    renderPlanner({ kind: 'public', token: 'public-token' }, api);
    fireEvent.click(await screen.findByRole('button', { name: 'planner.saveAsCopy' }));

    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/s\//));
    const copy = [...api.sessions.values()].find((s) => s.id !== session.id)!;
    expect(copy.ownerId).toBe(2);
    expect(copy.data.items).toHaveLength(3);
    expect(api.sessions.get(session.id)!.version).toBe(1);
  });

  it('shows an error page for a disabled link', async () => {
    const { api } = servePublic();
    renderPlanner({ kind: 'public', token: 'old-token' }, api);
    expect(await screen.findByText('errors.link.linkNotFound.title')).toBeInTheDocument();
  });
});

describe('a session shared for viewing', () => {
  it('is read-only and names its owner', async () => {
    const { api, source } = serveSession(plan(), { as: 'view' });
    renderPlanner(source, api);
    await screen.findByText('Intro');
    expectReadOnlyTimeline();
    expect(screen.getByText('planner.readOnlyView.sharedTitle')).toBeInTheDocument();
    // The share dialog (snapshot and exports) stays available, closing leads to the overview.
    // The session is shared (with this person), which the button says.
    expect(screen.getByRole('button', { name: 'planner.shareShared' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'planner.reset' }));
    expect(screen.getByTestId('where').textContent).toBe('/');
  });

  it('turns an editable session read-only once the write permission is gone', async () => {
    const { api, source, sessionId } = serveSession(plan(), { as: 'edit' });
    renderPlanner(source, api);
    const title = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>('input[data-session-title-input]');
      if (!input) throw new Error('not editable yet');
      return input;
    });
    api.sessions.get(sessionId)!.shares.set(GUEST_ID, { permission: 'view', createdAt: '' });
    fireEvent.change(title, { target: { value: 'Mine' } });

    expect(await screen.findByText('planner.writeAccessLostBanner', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(document.querySelector('input[data-session-title-input]')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Mine');
    expect(api.sessions.get(sessionId)!.data.workshop.title).toBe('Klausur');
  });
});
