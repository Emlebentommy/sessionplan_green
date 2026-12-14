import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { AuthProvider } from '@/contexts/AuthContext';
import RegisterPage from '@/pages/RegisterPage';
import SetupPage from '@/pages/SetupPage';
import ResetPasswordPage from '@/pages/ResetPasswordPage';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi, type FakeApiOptions } from './fake-api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options && 'domains' in options ? `${key}:${options.domains}` : key),
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

const Probe = () => {
  const location = useLocation();
  return <p>{`AT ${location.pathname}`}</p>;
};

const setup = (options: FakeApiOptions = { users: [{ name: 'Admin', role: 'admin' }] }) => {
  const api = createFakeApi(options);
  api.install();
  return api;
};

const renderAt = (api: FakeApi, entry: string) => {
  const router = createMemoryRouter([
    { path: '/register', element: <RegisterPage /> },
    { path: '/setup', element: <SetupPage /> },
    { path: '/reset/:token', element: <ResetPasswordPage /> },
    { path: '/login', element: <Probe /> },
    { path: '/', element: <Probe /> },
  ], { initialEntries: [entry] });
  return render(
    <AuthProvider initialState={api.authState()}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
};

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const createInvite = (api: FakeApi, email: string | null) => {
  api.invites.push({
    id: api.invites.length + 1,
    token: `invite-${api.invites.length + 1}`,
    email,
    role: 'user',
    createdAt: '2026-12-14T10:00:00Z',
    expiresAt: '2099-01-01T00:00:00Z',
    usedAt: null,
    createdById: 1,
    usedById: null,
  });
  return `invite-${api.invites.length}`;
};

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('RegisterPage', () => {
  it('prefills the invited address, keeps it fixed and creates the account', async () => {
    const api = setup();
    const token = createInvite(api, 'neu@example.org');
    renderAt(api, `/register?invite=${token}`);

    const email = await screen.findByLabelText('fields.email');
    expect(email).toHaveValue('neu@example.org');
    expect(email).toHaveAttribute('readonly');
    expect(screen.getByText('register.invited')).toBeInTheDocument();

    type('fields.name', 'Neu');
    type('fields.password', 'passwort1234');
    fireEvent.click(screen.getByRole('button', { name: 'register.submit' }));

    expect(await screen.findByText('AT /')).toBeInTheDocument();
    expect(api.requestsTo('POST', '/auth/register')[0].body).toMatchObject({ inviteToken: token, email: 'neu@example.org' });
  });

  it('explains an invalid invitation', async () => {
    const api = setup();
    renderAt(api, '/register?invite=unknown');
    expect(await screen.findByRole('alert')).toHaveTextContent('register.inviteInvalid');
    expect(screen.queryByRole('button', { name: 'register.submit' })).not.toBeInTheDocument();
  });

  it('shows no form without invitation while registration is invite-only', () => {
    const api = setup();
    renderAt(api, '/register');
    expect(screen.getByText('register.inviteOnly')).toBeInTheDocument();
    expect(screen.queryByLabelText('fields.email')).not.toBeInTheDocument();
  });

  it('checks the allowed domains of open registration before sending', () => {
    const api = setup({ users: [{ name: 'Admin', role: 'admin' }], registration: { mode: 'open', allowedDomains: ['example.org'] } });
    renderAt(api, '/register');

    expect(screen.getByText('register.allowedDomains:example.org')).toBeInTheDocument();
    type('fields.name', 'Gast');
    type('fields.email', 'gast@anders.example');
    type('fields.password', 'passwort1234');
    fireEvent.click(screen.getByRole('button', { name: 'register.submit' }));

    expect(screen.getByText('register.domainNotAllowed:example.org')).toBeInTheDocument();
    expect(api.requestsTo('POST', '/auth/register')).toHaveLength(0);
  });

  it('shows a taken address at the e-mail field', async () => {
    const api = setup({ users: [{ name: 'Admin', role: 'admin', email: 'admin@example.org' }], registration: { mode: 'open' } });
    renderAt(api, '/register');
    type('fields.name', 'Zweite');
    type('fields.email', 'admin@example.org');
    type('fields.password', 'passwort1234');
    fireEvent.click(screen.getByRole('button', { name: 'register.submit' }));

    expect(await screen.findByText('Diese E-Mail-Adresse ist bereits registriert.')).toBeInTheDocument();
    expect(screen.getByLabelText('fields.email')).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('SetupPage', () => {
  it('asks for the setup token when the server requires one and reports a wrong token at that field', async () => {
    const api = setup({ setupToken: 'richtig' });
    renderAt(api, '/setup');

    type('fields.name', 'Erste');
    type('fields.email', 'erste@example.org');
    type('fields.password', 'passwort1234');
    type('setup.token', 'falsch');
    fireEvent.click(screen.getByRole('button', { name: 'setup.submit' }));

    expect(await screen.findByText('setup.tokenWrong')).toBeInTheDocument();

    type('setup.token', 'richtig');
    fireEvent.click(screen.getByRole('button', { name: 'setup.submit' }));
    expect(await screen.findByText('AT /')).toBeInTheDocument();
    expect(api.users.get(1)?.role).toBe('admin');
  });

  it('is not reachable once an account exists', () => {
    const api = setup();
    renderAt(api, '/setup');
    expect(screen.getByText('AT /login')).toBeInTheDocument();
  });
});

describe('ResetPasswordPage', () => {
  it('sets a new password and logs the person in', async () => {
    const api = setup({ users: [{ name: 'Bea', email: 'bea@example.org' }] });
    api.resetTokens.set('reset-1', { userId: 1, expiresAt: '2099-01-01T00:00:00Z', usedAt: null });
    renderAt(api, '/reset/reset-1');

    expect(await screen.findByText('reset.forAccount')).toBeInTheDocument();
    type('reset.newPassword', 'kurz');
    fireEvent.click(screen.getByRole('button', { name: 'reset.submit' }));
    expect(screen.getByText('validation.passwordTooShort')).toBeInTheDocument();

    type('reset.newPassword', 'neues-passwort-1');
    fireEvent.click(screen.getByRole('button', { name: 'reset.submit' }));
    expect(await screen.findByText('AT /')).toBeInTheDocument();
    expect(api.users.get(1)?.password).toBe('neues-passwort-1');
  });

  it('explains an invalid or used link', async () => {
    const api = setup();
    renderAt(api, '/reset/unknown');
    expect(await screen.findByRole('alert')).toHaveTextContent('reset.invalid');
  });
});
