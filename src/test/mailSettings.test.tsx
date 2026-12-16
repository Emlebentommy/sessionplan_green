/**
 * E-mail sending in the settings (docs/API.md "E-Mail-Versand (SMTP)"): the
 * admin tab "E-Mail-Versand", "per E-Mail senden" in the invitations and
 * "Passwort-Link per E-Mail senden" in the user list, against the fake API.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { toast } from 'sonner';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import SettingsPage from '@/pages/SettingsPage';
import { setCsrfToken } from '@/lib/api/client';
import { setAppName } from '@/lib/metaConfig';
import { resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi, type FakeUserSeed } from './fake-api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), loading: vi.fn(() => 'toast-id'), dismiss: vi.fn() }),
}));

// Radix radio groups and switches measure themselves; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const EMPTY_LIBRARY = { v: 1, seededLocale: 'de', blocks: [], templates: [] };
const ADMIN: FakeUserSeed = { name: 'Ada', email: 'ada@example.org', role: 'admin' };

const setup = (mail: 'off' | 'ready' | 'locked', users: FakeUserSeed[] = [ADMIN]) => {
  const api = createFakeApi({ users: users.map((user) => ({ library: EMPTY_LIBRARY, ...user })), mail });
  api.loginAs(1);
  api.install();
  return api;
};

const renderSettings = (api: FakeApi, entry: string) => {
  const router = createMemoryRouter([{ path: '/settings/:tab?', element: <SettingsPage /> }], { initialEntries: [entry] });
  render(
    <AuthProvider initialState={api.authState()}>
      <LibraryProvider>
        <RouterProvider router={router} />
      </LibraryProvider>
    </AuthProvider>,
  );
  return router;
};

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const lastBody = (api: FakeApi, method: string, path: string | RegExp) => api.requestsTo(method, path).at(-1)?.body;
const openMenu = (label: string) => {
  fireEvent.keyDown(screen.getByRole('button', { name: label }), { key: 'Enter' });
  return within(screen.getByRole('menu'));
};
const confirm = (label: string) => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: label }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.loading).mockClear();
  setCsrfToken(null);
  resetPrefs();
  setAppName(null);
});

describe('Mail tab (admin)', () => {
  it('is listed last among the admin tabs and only for admins', async () => {
    const api = setup('off', [ADMIN, { name: 'Bea', email: 'bea@example.org' }]);
    renderSettings(api, '/settings/mail');
    await screen.findByRole('heading', { name: 'mail.title' });
    const nav = within(screen.getByRole('navigation', { name: 'settings.navLabel' }));
    const links = nav.getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(links.at(-1)).toBe('/settings/mail');
    cleanup();
    api.loginAs(2);
    const router = renderSettings(api, '/settings/mail');
    await screen.findByRole('heading', { name: 'profile.title' });
    expect(router.state.location.pathname).toBe('/settings/profile');
  });

  it('sets up the server, sends the password once and keeps it write-only', async () => {
    const api = setup('off');
    renderSettings(api, '/settings/mail');
    expect(await screen.findByTestId('mail-status-badge')).toHaveTextContent('mail.status.notReady');
    expect(screen.getByText(/^mail\.problems\.not_configured/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'mail.test.send' })).toBeDisabled();
    expect(screen.getByText('mail.test.notReady')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled();

    fireEvent.click(screen.getByRole('switch', { name: 'mail.server.enabled' }));
    type('mail.server.host', 'SMTP.Example.org');
    type(/^mail\.server\.username/, 'u@example.org');
    type(/^mail\.server\.password/, 'geheim-123');
    type(/^mail\.sender\.fromAddress/, 'noreply@example.org');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(api.mail.settings.passwordSet).toBe(true));
    expect(lastBody(api, 'PUT', '/admin/mail')).toEqual({
      smtp: { enabled: true, host: 'smtp.example.org', username: 'u@example.org', fromAddress: 'noreply@example.org', password: 'geheim-123' },
    });
    expect(api.mail.lastPassword).toBe('geheim-123');
    expect(toast.success).toHaveBeenCalledWith('mail.saved');
    await waitFor(() => expect(screen.getByTestId('mail-status-badge')).toHaveTextContent('mail.status.ready'));
    const password = screen.getByLabelText(/^mail\.server\.password/) as HTMLInputElement;
    expect(password.value).toBe('');
    expect(password).toHaveAttribute('placeholder', 'mail.server.passwordSaved');
    expect(password).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByText(/^mail\.status\.updated Ada/)).toBeInTheDocument();
  });

  it('asks for the password again when server details change and moves the port with the encryption', async () => {
    const api = setup('ready');
    renderSettings(api, '/settings/mail');
    await screen.findByTestId('mail-status-badge');
    type('mail.server.host', 'other.example.org');
    expect(screen.getByText('mail.server.passwordReenter')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(await screen.findByText('mail.server.passwordRequired')).toBeInTheDocument();
    expect(api.requestsTo('PUT', '/admin/mail')).toHaveLength(0);
    expect(screen.getByLabelText(/^mail\.server\.password/)).toHaveFocus();

    fireEvent.click(screen.getByRole('radio', { name: /^mail\.server\.tls/ }));
    expect(screen.getByLabelText('mail.server.port')).toHaveValue('465');
    type('mail.server.port', '2525');
    fireEvent.click(screen.getByRole('radio', { name: /^mail\.server\.starttls/ }));
    expect(screen.getByLabelText('mail.server.port')).toHaveValue('2525');

    type(/^mail\.server\.password/, 'neu-123');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(api.requestsTo('PUT', '/admin/mail')).toHaveLength(1));
    expect(lastBody(api, 'PUT', '/admin/mail')).toEqual({ smtp: { host: 'other.example.org', port: 2525, password: 'neu-123' } });
    expect(api.mail.settings).toMatchObject({ host: 'other.example.org', port: 2525, passwordSet: true });
  });

  it('removes the stored password on request and shows server field errors at the fields', async () => {
    const api = setup('ready');
    renderSettings(api, '/settings/mail');
    await screen.findByTestId('mail-status-badge');
    fireEvent.click(screen.getByRole('button', { name: 'mail.server.passwordRemove' }));
    expect(screen.getByText('mail.server.passwordWillBeRemoved')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(api.mail.settings.passwordSet).toBe(false));
    expect(lastBody(api, 'PUT', '/admin/mail')).toEqual({ smtp: { password: null } });
    expect(await screen.findByText(/^mail\.problems\.password_missing/)).toBeInTheDocument();

    type('mail.server.host', 'https://smtp.example.org');
    type(/^mail\.server\.username/, '');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(screen.getByLabelText('mail.server.host')).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.getByText(/ohne https:\/\//)).toBeInTheDocument();
  });

  it('sends a test mail only with saved settings and shows success, failure and the log', async () => {
    const api = setup('ready');
    renderSettings(api, '/settings/mail');
    const send = await screen.findByRole('button', { name: 'mail.test.send' });
    expect(send).toBeEnabled();
    expect(screen.getByLabelText('mail.test.to')).toHaveValue('ada@example.org');

    type('mail.sender.fromName', 'Team');
    expect(send).toBeDisabled();
    expect(screen.getByText('mail.test.saveFirst')).toBeInTheDocument();
    type('mail.sender.fromName', '');
    expect(send).toBeEnabled();

    fireEvent.click(send);
    expect(await screen.findByText('mail.test.sent ada@example.org 2.0.0 Ok: queued')).toBeInTheDocument();
    expect(lastBody(api, 'POST', '/admin/mail/test')).toEqual({ to: 'ada@example.org' });
    const recent = await screen.findByRole('list', { name: 'mail.recent.title' });
    expect(within(recent).getByText('mail.recent.kind.test')).toBeInTheDocument();
    expect(screen.getByText(/^mail\.status\.lastTestOk/)).toBeInTheDocument();

    api.mail.failNext = 'auth_failed';
    type('mail.test.to', 'bea@example.org');
    fireEvent.click(screen.getByRole('button', { name: 'mail.test.send' }));
    expect(await screen.findByText('mail.test.failed')).toBeInTheDocument();
    expect(screen.getByText(/^mail\.errors\.auth_failed/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('mail.test.transcript'));
    expect(screen.getByTestId('mail-transcript')).toHaveTextContent('C: AUTH PLAIN ***');
    await waitFor(() => expect(screen.getByText(/^mail\.status\.lastTestFailed/)).toBeInTheDocument());
    expect(within(screen.getByRole('list', { name: 'mail.recent.title' })).getByText('mail.recent.failed')).toBeInTheDocument();
  });

  it('shows the server problem when the test mail is refused (e.g. key lost)', async () => {
    const api = setup('ready');
    api.mail.passwordUnreadable = true;
    renderSettings(api, '/settings/mail');
    expect(await screen.findByText(/^mail\.problems\.password_unreadable/)).toBeInTheDocument();
    expect(screen.getByTestId('mail-status-badge')).toHaveTextContent('mail.status.notReady');
    expect(screen.getByRole('button', { name: 'mail.test.send' })).toBeDisabled();
  });

  it('is read-only when configured by the server environment', async () => {
    const api = setup('locked');
    renderSettings(api, '/settings/mail');
    expect(await screen.findByText('mail.status.environment')).toBeInTheDocument();
    expect(screen.getByLabelText('mail.server.host')).toHaveAttribute('readonly');
    expect(screen.getByRole('switch', { name: 'mail.server.enabled' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /^mail\.server\.tls/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'common.save' })).toBeNull();
    expect(screen.queryByLabelText(/^mail\.server\.password/)).toBeNull();
    expect(screen.getByText('mail.server.passwordFromEnvSet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'mail.test.send' }));
    expect(await screen.findByText(/^mail\.test\.sent/)).toBeInTheDocument();
  });
});

describe('Invites tab with e-mail', () => {
  it('sends the invitation by e-mail by default when mail is ready', async () => {
    const api = setup('ready');
    renderSettings(api, '/settings/invites');
    await screen.findByText('invites.empty');
    const toggle = await screen.findByRole('switch', { name: 'invites.sendEmail' });
    expect(toggle).toBeDisabled();
    expect(screen.getByText('invites.sendEmailNeedsAddress')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'invites.create' })).toBeInTheDocument();

    type(/^invites\.email/, 'neu@example.org');
    expect(toggle).toBeEnabled();
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'invites.createAndSend' }));

    expect(await screen.findByText('invites.mailSent neu@example.org')).toBeInTheDocument();
    expect(lastBody(api, 'POST', '/admin/invites')).toEqual({ email: 'neu@example.org', role: 'user', expiresInDays: 14, sendEmail: true });
    const link = screen.getByLabelText('invites.linkFor neu@example.org') as HTMLInputElement;
    expect(link.value).toMatch(new RegExp(`/register\\?invite=${api.mail.sent[0].token}$`));
    expect(screen.getByText(/invites\.mailSentCopyHint/)).toBeInTheDocument();
    expect(screen.getByText(/^invites\.mailInfoSent 1/)).toBeInTheDocument();
  });

  it('does not offer sending for addresses with umlauts or when switched off', async () => {
    const api = setup('ready');
    renderSettings(api, '/settings/invites');
    const toggle = await screen.findByRole('switch', { name: 'invites.sendEmail' });
    type(/^invites\.email/, 'jürgen@example.org');
    expect(toggle).toBeDisabled();
    expect(screen.getByText('invites.sendEmailNoUmlauts')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'invites.create' }));
    await screen.findByLabelText('invites.linkFor jürgen@example.org');
    expect(lastBody(api, 'POST', '/admin/invites')).toEqual({ email: 'jürgen@example.org', role: 'user', expiresInDays: 14 });

    type(/^invites\.email/, 'bea@example.org');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'invites.create' }));
    await screen.findByLabelText('invites.linkFor bea@example.org');
    expect(lastBody(api, 'POST', '/admin/invites')).not.toHaveProperty('sendEmail');
    expect(api.mail.sent).toHaveLength(0);
  });

  it('keeps the invitation when the mail fails and resends with a new link', async () => {
    const api = setup('ready');
    api.mail.failNext = 'recipient_rejected';
    renderSettings(api, '/settings/invites');
    await screen.findByRole('switch', { name: 'invites.sendEmail' });
    type(/^invites\.email/, 'neu@example.org');
    fireEvent.click(screen.getByRole('button', { name: 'invites.createAndSend' }));
    expect(await screen.findByText(/^invites\.mailFailed mail\.errors\.recipient_rejected/)).toBeInTheDocument();
    const oldLink = (screen.getByLabelText('invites.linkFor neu@example.org') as HTMLInputElement).value;
    expect(screen.getByText(/^invites\.mailInfoFailed/)).toBeInTheDocument();

    const box = screen.getByLabelText('invites.linkFor neu@example.org').closest('[role="status"]') as HTMLElement;
    fireEvent.click(within(box).getByRole('button', { name: 'invites.resend' }));
    expect(within(screen.getByRole('alertdialog')).getByText('invites.resendDescription neu@example.org')).toBeInTheDocument();
    confirm('invites.resendConfirm');

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('invites.resent neu@example.org', { id: 'toast-id' }));
    const newLink = (await screen.findByLabelText('invites.newLinkFor neu@example.org')) as HTMLInputElement;
    expect(newLink.value).not.toBe(oldLink);
    expect(newLink.value).toMatch(new RegExp(`/register\\?invite=${api.invites[0].token}$`));
    expect(api.requestsTo('POST', `/admin/invites/${api.invites[0].id}/send`)).toHaveLength(1);
    expect(screen.getByText(/^invites\.mailInfoSent 1/)).toBeInTheDocument();

    // Resend from the list fails: the previous link stays valid.
    api.mail.failNext = 'timeout';
    const tokenBefore = api.invites[0].token;
    fireEvent.click(screen.getByRole('button', { name: 'invites.resendFor neu@example.org' }));
    confirm('invites.resendConfirm');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/^invites\.resendFailed mail\.errors\.timeout/), { id: 'toast-id' }));
    expect(api.invites[0].token).toBe(tokenBefore);
  });

  it('links to the mail tab when sending is not set up', async () => {
    const api = setup('off');
    renderSettings(api, '/settings/invites');
    const link = await screen.findByRole('link', { name: 'invites.mailSetupLink' });
    expect(link).toHaveAttribute('href', '/settings/mail');
    expect(screen.queryByRole('switch', { name: 'invites.sendEmail' })).toBeNull();
    expect(screen.queryByRole('button', { name: /invites\.resendFor/ })).toBeNull();
  });
});

describe('Users tab with e-mail', () => {
  const people: FakeUserSeed[] = [ADMIN, { name: 'Bea', email: 'bea@example.org' }, { name: 'Jürgen', email: 'jürgen@example.org' }];

  it('mails a password link after confirmation; a failed mail shows the link to copy', async () => {
    const api = setup('ready', people);
    renderSettings(api, '/settings/users');
    await screen.findByText('bea@example.org');
    fireEvent.click(openMenu('users.actions Bea').getByRole('menuitem', { name: 'users.resetMail' }));
    expect(within(screen.getByRole('alertdialog')).getByText('users.resetMailTitle Bea')).toBeInTheDocument();
    confirm('users.resetMailConfirm');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('users.resetMailSent bea@example.org', { id: 'toast-id' }));
    expect(lastBody(api, 'POST', '/admin/users/2/reset-link')).toEqual({ sendEmail: true });
    expect(api.mail.sent[0]).toMatchObject({ kind: 'reset', to: 'bea@example.org', status: 'sent' });

    api.mail.failNext = 'refused';
    fireEvent.click(openMenu('users.actions Bea').getByRole('menuitem', { name: 'users.resetMail' }));
    confirm('users.resetMailConfirm');
    expect(await screen.findByRole('alert')).toHaveTextContent('users.resetMailFailed mail.errors.refused');
    const link = screen.getByLabelText('users.resetLinkLabel') as HTMLInputElement;
    expect(link.value).toMatch(/\/reset\/[\w-]+$/);
    expect(api.resetTokens.has(link.value.split('/').at(-1)!)).toBe(true);
  });

  it('disables the mail action for inactive accounts and addresses with umlauts', async () => {
    const api = setup('ready', [...people, { name: 'Cem', email: 'cem@example.org', isActive: false }]);
    renderSettings(api, '/settings/users');
    await screen.findByText('cem@example.org');
    expect(openMenu('users.actions Cem').getByRole('menuitem', { name: 'users.resetMail' })).toHaveAttribute('data-disabled');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(openMenu('users.actions Jürgen').getByRole('menuitem', { name: 'users.resetMail' })).toHaveAttribute('data-disabled');
  });

  it('offers no mail action while sending is not set up', async () => {
    const api = setup('off', people);
    renderSettings(api, '/settings/users');
    await screen.findByText('bea@example.org');
    const menu = openMenu('users.actions Bea');
    expect(menu.getByRole('menuitem', { name: 'users.resetLink' })).toBeInTheDocument();
    expect(menu.queryByRole('menuitem', { name: 'users.resetMail' })).toBeNull();
  });
});
