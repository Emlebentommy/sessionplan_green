import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { AuthProvider } from '@/contexts/AuthContext';
import { RequireAuth } from '@/components/auth/RequireAuth';
import LoginPage from '@/pages/LoginPage';
import { listSessions } from '@/lib/api/sessions';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi, type FakeApiOptions } from './fake-api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options && 'count' in options ? `${key}:${options.count}` : key),
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const Probe = () => {
  const location = useLocation();
  return <p>{`AT ${location.pathname}${location.search}`}</p>;
};

const ExpiringPage = () => {
  return <button type="button" onClick={() => void listSessions().catch(() => {})}>load</button>;
};

const setup = (options: FakeApiOptions = {}) => {
  const api = createFakeApi({ users: [{ name: 'Alex', email: 'alex@example.org', password: 'richtiges-passwort' }], ...options });
  api.install();
  return api;
};

const renderLogin = (api: FakeApi, entry = '/login') => {
  const router = createMemoryRouter([
    { path: '/login', element: <LoginPage /> },
    { path: '/register', element: <Probe /> },
    { path: '/setup', element: <Probe /> },
    {
      element: <RequireAuth />,
      children: [
        { path: '/', element: <Probe /> },
        { path: '/s/:id', element: <Probe /> },
        { path: '/expiring', element: <ExpiringPage /> },
      ],
    },
  ], { initialEntries: [entry] });
  return render(
    <AuthProvider initialState={api.authState()}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
};

const fill = (email: string, password: string) => {
  fireEvent.change(screen.getByLabelText('fields.email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('fields.password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'login.submit' }));
};

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('LoginPage', () => {
  it('checks the fields before sending anything', () => {
    const api = setup();
    renderLogin(api);

    fill('', '');

    const email = screen.getByLabelText('fields.email');
    expect(email).toHaveAttribute('aria-invalid', 'true');
    expect(email).toHaveAccessibleDescription('validation.emailRequired');
    expect(screen.getByLabelText('fields.password')).toHaveAccessibleDescription('validation.passwordRequired');
    expect(email).toHaveFocus();
    expect(api.requestsTo('POST', '/auth/login')).toHaveLength(0);
  });

  it('says that e-mail or password is wrong', async () => {
    const api = setup();
    renderLogin(api);

    fill('alex@example.org', 'falsches-passwort');

    expect(await screen.findByRole('alert')).toHaveTextContent('login.invalidCredentials');
    expect(screen.getByRole('button', { name: 'login.submit' })).toBeEnabled();
  });

  it('tells how long to wait after too many attempts', async () => {
    const api = setup();
    api.fail({ method: 'POST', path: '/auth/login', status: 429, retryAfterSeconds: 840 });
    renderLogin(api);

    fill('alex@example.org', 'richtiges-passwort');

    expect(await screen.findByRole('alert')).toHaveTextContent('errors.rateLimitedMinutes:14');
  });

  it('shows validation messages of the server at the field', async () => {
    const api = setup();
    api.fail({ method: 'POST', path: '/auth/login', status: 422, fields: { email: 'Bitte gib eine gültige E-Mail-Adresse an.' } });
    renderLogin(api);

    fill('alex@example.org', 'richtiges-passwort');

    const email = screen.getByLabelText('fields.email');
    expect(await screen.findByText('Bitte gib eine gültige E-Mail-Adresse an.')).toBeInTheDocument();
    expect(email).toHaveAttribute('aria-invalid', 'true');
  });

  it('logs in and continues to the internal next path', async () => {
    const api = setup();
    renderLogin(api, '/login?next=%2Fs%2Fabc%3Fday%3D2');

    fill('Alex@Example.org ', 'richtiges-passwort');

    expect(await screen.findByText('AT /s/abc?day=2')).toBeInTheDocument();
    expect(api.requestsTo('POST', '/auth/login')[0].body).toEqual({ email: 'Alex@Example.org', password: 'richtiges-passwort' });
  });

  it('ignores next paths that leave the app', async () => {
    const api = setup();
    renderLogin(api, '/login?next=%2F%2Fevil.example%2Fx');

    fill('alex@example.org', 'richtiges-passwort');

    expect(await screen.findByText('AT /')).toBeInTheDocument();
  });

  it('offers registration only when it is open', () => {
    const closed = setup();
    const { unmount } = renderLogin(closed);
    expect(screen.queryByRole('link', { name: 'login.toRegister' })).not.toBeInTheDocument();
    unmount();

    const open = setup({ registration: { mode: 'open' } });
    renderLogin(open);
    expect(screen.getByRole('link', { name: 'login.toRegister' })).toHaveAttribute('href', '/register');
  });

  it('shows the admin login message', () => {
    const api = setup({ branding: { appName: 'Planungsbüro', loginMessage: 'Zugang über die IT.' } });
    renderLogin(api);
    expect(screen.getByText('Planungsbüro')).toBeInTheDocument();
    expect(screen.getByText('Zugang über die IT.')).toBeInTheDocument();
  });

  it('explains an expired login after the redirect', async () => {
    const api = setup();
    setCsrfToken(api.loginAs(1));
    renderLogin(api, '/expiring');

    api.logout();
    fireEvent.click(await screen.findByRole('button', { name: 'load' }));

    const status = await screen.findByRole('status');
    expect(within(status).getByText('login.expired')).toBeInTheDocument();
  });

  it('redirects to the setup while no account exists', async () => {
    const api = setup({ users: [] });
    renderLogin(api);
    expect(await screen.findByText('AT /setup')).toBeInTheDocument();
  });
});
