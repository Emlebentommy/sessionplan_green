/**
 * `/join/:token` against the fake API: redeeming an edit link opens the
 * session, an invalid link explains itself, connection trouble offers a
 * retry (offline: automatically once back online), a lost login goes to the
 * login page and back.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import JoinPage from '@/pages/JoinPage';
import { AuthProvider } from '@/contexts/AuthContext';
import { RequireAuth } from '@/components/auth/RequireAuth';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi } from './fake-api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const OLGA = 1;
const ALEX = 2;

const setup = () => {
  const api = createFakeApi({ users: [{ id: OLGA, name: 'Olga' }, { id: ALEX, name: 'Alex' }] });
  const session = api.addSession({ ownerId: OLGA, editToken: 'edit-token' });
  setCsrfToken(api.loginAs(ALEX));
  api.install();
  return { api, sessionId: session.id };
};

const renderJoin = (api: FakeApi, token = 'edit-token', auth = api.authState()) => {
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>overview</p> },
      { path: '/login', element: <p>login</p> },
      { path: '/s/:sessionId', element: <p>planner</p> },
      { element: <RequireAuth />, children: [{ path: '/join/:token', element: <JoinPage /> }] },
    ],
    { initialEntries: ['/', `/join/${token}`], initialIndex: 1 },
  );
  render(
    <AuthProvider initialState={auth}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return router;
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('JoinPage', () => {
  it('redeems the link and opens the session in its place', async () => {
    const { api, sessionId } = setup();
    const router = renderJoin(api);
    expect(screen.getByRole('status')).toHaveTextContent('join.joining');

    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${sessionId}`));
    expect(api.sessions.get(sessionId)!.shares.get(ALEX)?.permission).toBe('edit');
    expect(api.requestsTo('POST', '/join/edit-token')).toHaveLength(1);
    // Replaced: "back" skips the join link.
    expect(router.state.historyAction).toBe('REPLACE');
    expect(document.title).toContain('join.title');
  });

  it('explains a link that was turned off or replaced', async () => {
    const { api } = setup();
    renderJoin(api, 'old-token');

    const heading = await screen.findByRole('heading', { name: 'join.notFound.title' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText('join.notFound.description')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'join.toOverview' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: 'retry' })).toBeNull();
  });

  it('offers another try after connection trouble', async () => {
    const { api, sessionId } = setup();
    api.fail({ method: 'POST', path: '/join/edit-token', network: 'before' });
    const router = renderJoin(api);

    expect(await screen.findByRole('heading', { name: 'join.failed.title' })).toBeInTheDocument();
    expect(screen.getByText('errors.network')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'retry' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${sessionId}`));
  });

  it('tries again by itself once back online', async () => {
    const { api, sessionId } = setup();
    vi.stubGlobal('navigator', Object.create(navigator, { onLine: { value: false, configurable: true } }));
    api.fail({ method: 'POST', path: '/join/edit-token', network: 'before' });
    const router = renderJoin(api);

    expect(await screen.findByRole('heading', { name: 'join.offline.title' })).toBeInTheDocument();
    vi.unstubAllGlobals();
    api.install();
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${sessionId}`));
  });

  it('sends a person whose login ended to the login page and back here', async () => {
    const { api } = setup();
    const auth = api.authState();
    // The login ended elsewhere; this tab still thinks it is logged in.
    api.logout();
    const router = renderJoin(api, 'edit-token', auth);

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe(`?next=${encodeURIComponent('/join/edit-token')}`);
    expect(screen.queryByRole('heading')).toBeNull();
  });
});
