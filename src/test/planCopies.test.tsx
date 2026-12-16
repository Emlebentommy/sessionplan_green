/**
 * Plans that come from elsewhere — a JSON file, a template, a
 * snapshot link — always become a new own session and open it; they never
 * overwrite the open one. Saving to the library uses the library context.
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { AuthProvider } from '@/contexts/AuthContext';
import { usePlannerDataActions } from '@/hooks/usePlannerDataActions';
import { setCsrfToken } from '@/lib/api/client';
import { savePendingSnapshotImport } from '@/lib/pendingSnapshotImport';
import { resetPrefs } from '@/lib/userPrefsStore';
import { encodeWorkshopToUrl } from '@/lib/workshopUrl';
import SnapshotPage from '@/pages/SnapshotPage';
import type { WorkshopData } from '@/types/workshop';
import { clearAllStorage, makeBlock, makeWorkshop } from './test-helpers';
import { createFakeApi, type FakeApi } from './fake-api';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
const library = vi.hoisted(() => ({ saveBlock: vi.fn(async () => {}), saveTemplate: vi.fn(async () => {}) }));
vi.mock('@/contexts/LibraryContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/contexts/LibraryContext')>()),
  useLibrary: () => library,
}));

const named = (title: string, blocks = 1): WorkshopData => makeWorkshop({
  workshop: { ...makeWorkshop().workshop, title },
  items: Array.from({ length: blocks }, (_, index) => makeBlock({ title: `${title} ${index + 1}` })),
});

const Where = () => {
  const location = useLocation();
  return <output data-testid="where">{`${location.pathname}${location.search}${location.hash}`}</output>;
};

type Actions = ReturnType<typeof usePlannerDataActions>;

let api: FakeApi;
beforeEach(() => {
  clearAllStorage();
  vi.clearAllMocks();
  api = createFakeApi({ users: [{ id: 1 }] });
  setCsrfToken(api.loginAs(1));
  api.install();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('importing in the planner', () => {
  const renderActions = (plan: WorkshopData) => {
    const ref: { current: Actions | null } = { current: null };
    const Probe = () => {
      const actions = usePlannerDataActions({ plan });
      useEffect(() => { ref.current = actions; });
      return null;
    };
    render(
      <MemoryRouter initialEntries={['/s/open']}>
        <Routes>
          <Route path="/s/open" element={<Probe />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
    return () => ref.current!;
  };
  const jsonFile = (content: unknown) => new File([JSON.stringify(content)], 'plan.json', { type: 'application/json' });

  it('turns an imported file into a new session and opens it', async () => {
    const actions = renderActions(named('Open'));
    await act(() => actions().handleImport(jsonFile(named('Imported', 2))));

    const [created] = [...api.sessions.values()];
    expect(created.data.workshop.title).toBe('Imported');
    expect(created.data.items).toHaveLength(2);
    expect(api.requestsTo('POST', '/sessions')[0].body).toMatchObject({ stats: { itemCount: 2, totalDuration: 30, dayCount: null } });
    expect(screen.getByTestId('where').textContent).toBe(`/s/${created.id}`);
    expect(toast.success).toHaveBeenCalledWith('planner.importSuccess');
    // The activity log says where the session came from.
    expect(api.requestsTo('POST', '/sessions')[0].body).toMatchObject({ origin: 'import' });
    expect(created.activity.map((entry) => entry.changes)).toEqual([[{ type: 'session.imported' }]]);
  });

  it('refuses an invalid file without creating anything', async () => {
    const actions = renderActions(named('Open'));
    await act(() => actions().handleImport(jsonFile({ items: 'none' })));
    expect(api.sessions.size).toBe(0);
    expect(toast.error).toHaveBeenCalledWith('planner.importFailed');
  });

  it('starts a new session from a template', async () => {
    const actions = renderActions(named('Open'));
    act(() => actions().handleLoadTemplate({ id: 't', name: 'Tagesworkshop', createdAt: '', data: named('Template', 3) }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/s\//));
    expect([...api.sessions.values()][0].data.items).toHaveLength(3);
    // A template starts a new session (no origin: `new`).
    expect(api.requestsTo('POST', '/sessions')[0].body).not.toHaveProperty('origin');
    expect([...api.sessions.values()][0].activity[0].changes).toEqual([{ type: 'session.created' }]);
  });

  it('says so when the plan is too large for a session', async () => {
    api.fail({ method: 'POST', path: '/sessions', status: 413 });
    const actions = renderActions(named('Open'));
    await act(() => actions().handleImport(jsonFile(named('Huge'))));
    expect(toast.error).toHaveBeenCalledWith('planner.createSession.tooLarge');
    expect(screen.queryByTestId('where')).toBeNull();
  });

  it('saves blocks and templates to the library', async () => {
    const plan = named('Open');
    const actions = renderActions(plan);
    await act(() => actions().handleSaveToLibrary(plan.items[0]));
    expect(library.saveBlock).toHaveBeenCalledWith('Open 1', plan.items[0]);

    act(() => actions().setTemplateName('  Grundgerüst  '));
    await act(() => actions().handleSaveAsTemplate());
    expect(library.saveTemplate).toHaveBeenCalledWith('Grundgerüst', plan);
  });
});

describe('the snapshot page', () => {
  const renderSnapshotPage = (entry: string, loggedIn: boolean) => {
    if (!loggedIn) api.logout();
    render(
      <AuthProvider initialState={api.authState()}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/snapshot" element={<><SnapshotPage /><Where /></>} />
            <Route path="*" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );
  };

  it('explains a link that was cut off while copying', () => {
    const encoded = encodeWorkshopToUrl(named('Retreat'));
    renderSnapshotPage(`/snapshot#data=${encoded.slice(0, encoded.length / 2)}`, true);
    expect(screen.getByText('errors.link.unreadable.title')).toBeInTheDocument();
  });

  it('finishes a take-over started before the login, replacing the page', async () => {
    savePendingSnapshotImport({ encoded: encodeWorkshopToUrl(named('Retreat', 2)), day: null });
    renderSnapshotPage('/snapshot', true);

    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/s\//));
    const [created] = [...api.sessions.values()];
    expect(created.data.workshop.title).toBe('Retreat');
    expect(sessionStorage.getItem('sp:pending-snapshot-import')).toBeNull();
    expect(api.requestsTo('POST', '/sessions')[0].body).toMatchObject({ origin: 'copy' });
  });

  it('shows a waiting snapshot again when still logged out', async () => {
    const encoded = encodeWorkshopToUrl(named('Retreat'));
    savePendingSnapshotImport({ encoded, day: '2' });
    renderSnapshotPage('/snapshot', false);

    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(`/snapshot?day=2#data=${encoded}`));
    expect(await screen.findByText('Retreat 1')).toBeInTheDocument();
    expect(api.sessions.size).toBe(0);
  });
});
