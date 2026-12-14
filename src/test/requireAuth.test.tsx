import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { RequireAdmin, RequireAuth } from '@/components/auth/RequireAuth';
import { listSessions } from '@/lib/api/sessions';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi } from './fake-api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const LocationProbe = ({ label }: { label: string }) => {
  const location = useLocation();
  return <p>{`${label} ${location.pathname}${location.search}`}</p>;
};

const ProtectedPage = () => {
  const { logout } = useAuth();
  return (
    <div>
      <p>SECRET</p>
      <button type="button" onClick={() => void listSessions().catch(() => {})}>load</button>
      <button type="button" onClick={() => void logout()}>logout</button>
    </div>
  );
};

const renderApp = (api: FakeApi, entry: string, { withInitialState = true } = {}) => {
  const router = createMemoryRouter([
    { path: '/login', element: <LocationProbe label="LOGIN" /> },
    { path: '/setup', element: <LocationProbe label="SETUP" /> },
    {
      element: <RequireAuth />,
      children: [
        { path: '/s/:id', element: <ProtectedPage /> },
        { path: '/', element: <LocationProbe label="HOME" /> },
        { path: '/admin', element: <RequireAdmin fallback={<p>NO ADMIN</p>}><p>ADMIN AREA</p></RequireAdmin> },
      ],
    },
  ], { initialEntries: [entry] });
  return render(
    <AuthProvider initialState={withInitialState ? api.authState() : undefined}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
};

const setup = (options: Parameters<typeof createFakeApi>[0] = { users: [{ name: 'Alex' }] }) => {
  const api = createFakeApi(options);
  api.install();
  return api;
};

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('RequireAuth', () => {
  it('shows the loading screen until the state is known, then the page', async () => {
    const api = setup();
    api.loginAs(1);
    renderApp(api, '/s/abc', { withInitialState: false });

    expect(screen.getByRole('status')).toHaveTextContent('loading');
    expect(await screen.findByText('SECRET')).toBeInTheDocument();
  });

  it('sends people without login to the login page and remembers path and query', async () => {
    const api = setup();
    renderApp(api, '/s/abc?day=2');
    expect(await screen.findByText('LOGIN /login?next=%2Fs%2Fabc%3Fday%3D2')).toBeInTheDocument();
  });

  it('does not add next for the overview itself', async () => {
    const api = setup();
    renderApp(api, '/');
    expect(await screen.findByText('LOGIN /login')).toBeInTheDocument();
  });

  it('sends everyone to the setup while no account exists', async () => {
    const api = setup({});
    renderApp(api, '/s/abc');
    expect(await screen.findByText('SETUP /setup')).toBeInTheDocument();
  });

  it('shows a retry page when the server cannot be reached and recovers on retry', async () => {
    const api = setup();
    api.loginAs(1);
    api.fail({ path: '/auth/state', network: 'before', times: 3 });
    renderApp(api, '/s/abc', { withInitialState: false });

    expect(await screen.findByText('errors.unavailable', {}, { timeout: 4_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'errors.retry' }));
    expect(await screen.findByText('SECRET')).toBeInTheDocument();
  });

  it('redirects to the login page with next when the login expires (401)', async () => {
    const api = setup();
    setCsrfToken(api.loginAs(1));
    renderApp(api, '/s/abc');
    expect(await screen.findByText('SECRET')).toBeInTheDocument();

    api.logout();
    fireEvent.click(screen.getByRole('button', { name: 'load' }));

    expect(await screen.findByText('LOGIN /login?next=%2Fs%2Fabc')).toBeInTheDocument();
  });

  it('goes to the plain login page after an explicit logout', async () => {
    const api = setup();
    api.loginAs(1);
    renderApp(api, '/s/abc');

    fireEvent.click(await screen.findByRole('button', { name: 'logout' }));

    expect(await screen.findByText('LOGIN /login')).toBeInTheDocument();
    expect(api.requestsTo('POST', '/auth/logout')).toHaveLength(1);
    expect(api.currentUserId).toBeNull();
  });
});

describe('RequireAdmin', () => {
  it('shows admin content only to admins', async () => {
    const api = setup({ users: [{ name: 'Admin', role: 'admin' }, { name: 'Bea' }] });
    api.loginAs(2);
    const { unmount } = renderApp(api, '/admin');
    expect(await screen.findByText('NO ADMIN')).toBeInTheDocument();
    unmount();

    api.loginAs(1);
    renderApp(api, '/admin');
    expect(await screen.findByText('ADMIN AREA')).toBeInTheDocument();
  });
});
