/**
 * Settings tab "KI & MCP" (`/settings/ai`) against the fake API: server
 * address, connected apps (disconnect), personal access tokens (create –
 * secret shown once with the Claude Code command –, list, revoke, limit),
 * load errors, and the tab being hidden while MCP is off. Texts are the real
 * German strings, so missing keys fail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { toast } from 'sonner';
import deAi from '../../public/locales/de/ai.json';
import deAccount from '../../public/locales/de/account.json';
import deAuth from '../../public/locales/de/auth.json';
import deCommon from '../../public/locales/de/common.json';
import { AuthProvider } from '@/contexts/AuthContext';
import SettingsPage from '@/pages/SettingsPage';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi } from './fake-api';
import { installClipboardMock } from './test-helpers';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
// The profile tab (other packages) is not under test here: only that people land there.
vi.mock('@/components/settings/ProfileSettings', () => ({ ProfileSettings: () => <h2>Profil-Tab</h2> }));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const i18n = i18next.createInstance();
void i18n.use(initReactI18next).init({
  lng: 'de',
  fallbackLng: 'de',
  defaultNS: 'common',
  resources: { de: { ai: deAi, account: deAccount, auth: deAuth, common: deCommon } },
  interpolation: { escapeValue: false },
});

const SERVER_URL = 'https://plan.example.org/api/mcp';

const setup = ({ mcpEnabled = true } = {}) => {
  const api = createFakeApi({ users: [{ id: 1, name: 'Alex' }, { id: 2, name: 'Bea' }], mcpEnabled });
  api.mcpServerUrl = SERVER_URL;
  setCsrfToken(api.loginAs(1));
  api.install();
  return api;
};

const renderSettings = (api: FakeApi, entry = '/settings/ai') => {
  const router = createMemoryRouter([{ path: '/settings/:tab?', element: <SettingsPage /> }], { initialEntries: [entry] });
  render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider initialState={api.authState()}>
        <RouterProvider router={router} />
      </AuthProvider>
    </I18nextProvider>,
  );
  return router;
};

const group = (name: string) => within(screen.getByRole('group', { name }));

let writeText: ReturnType<typeof installClipboardMock>;

beforeEach(() => {
  writeText = installClipboardMock();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('AiSettings', () => {
  it('shows the server address with a copy button and the instructions', async () => {
    const api = setup();
    renderSettings(api);

    expect(await screen.findByRole('heading', { name: 'KI & MCP', level: 2 })).toBeInTheDocument();
    const nav = within(screen.getByRole('navigation', { name: deAccount.settings.navLabel }));
    expect(nav.getByRole('link', { name: 'KI & MCP' })).toHaveAttribute('aria-current', 'page');

    const field = await screen.findByLabelText('Server-Adresse (MCP)');
    expect(field).toHaveValue(SERVER_URL);
    fireEvent.click(group('Server-Adresse').getByRole('button', { name: 'Kopieren' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(SERVER_URL));

    const howTo = group('So verbindest du deine KI');
    expect(howTo.getByRole('tab', { name: 'Claude' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(howTo.getByRole('tab', { name: 'ChatGPT' }));
    expect(howTo.getByRole('tabpanel', { name: 'ChatGPT' })).toHaveTextContent('ChatGPT kann keine persönlichen Zugriffstoken verwenden');
    expect(group('Verbundene Apps').getByText('Noch keine App verbunden.')).toBeInTheDocument();
    expect(group('Persönliche Zugriffstoken').getByText('Noch keine Tokens erstellt.')).toBeInTheDocument();
  });

  it('lists connected apps and disconnects one after confirmation', async () => {
    const api = setup();
    api.addMcpConnection(1, { name: 'Claude (Anthropic)', clientHost: 'claude.ai', verified: true, lastUsedAt: '2026-12-14T11:00:00Z' });
    api.addMcpConnection(1, { name: 'Mein Skript', clientHost: '127.0.0.1', registration: 'dcr', verified: false, scopes: ['sessions:read'] });
    api.addMcpConnection(2, { name: 'Fremde App' });
    renderSettings(api);

    const list = within(await screen.findByRole('list', { name: 'Verbundene Apps' }));
    const rows = list.getAllByRole('listitem');
    expect(rows.map((row) => within(row).getByText(/Claude|Skript/).textContent)).toEqual(['Mein Skript', 'Claude (Anthropic)']);
    expect(within(rows[0]).getByText('Nicht verifiziert')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Lesen')).toBeInTheDocument();
    expect(within(rows[0]).getByText(/noch nicht genutzt/)).toBeInTheDocument();
    expect(within(rows[1]).getByText('Verifiziert')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Lesen & bearbeiten')).toBeInTheDocument();
    expect(within(rows[1]).getByText('claude.ai')).toBeInTheDocument();
    expect(within(rows[1]).getByText(/zuletzt genutzt am/)).toBeInTheDocument();
    expect(screen.queryByText('Fremde App')).toBeNull();

    fireEvent.click(list.getByRole('button', { name: '„Claude (Anthropic)“ trennen' }));
    const confirm = within(await screen.findByRole('alertdialog', { name: '„Claude (Anthropic)“ trennen?' }));
    expect(confirm.getByText(/fragt sie neu nach einer Freigabe/)).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'Trennen' }));

    await waitFor(() => expect(list.queryByText('Claude (Anthropic)')).toBeNull());
    expect(api.requestsTo('DELETE', /^\/me\/mcp\/connections\//)).toHaveLength(1);
    expect(api.mcpConnections.map((connection) => connection.name)).toEqual(['Mein Skript', 'Fremde App']);
    expect(toast.success).toHaveBeenCalledWith('„Claude (Anthropic)“ getrennt');
  });

  it('creates a token, shows the secret once with the Claude Code command, and lists it', async () => {
    const api = setup();
    renderSettings(api);

    // Opened with the keyboard: the button has the focus (fireEvent.click alone does not focus it).
    const opener = await screen.findByRole('button', { name: 'Token erstellen' });
    opener.focus();
    fireEvent.click(opener);
    let dialog = within(await screen.findByRole('dialog', { name: 'Persönliches Zugriffstoken erstellen' }));

    // Name is required.
    fireEvent.click(dialog.getByRole('button', { name: 'Token erstellen' }));
    const name = dialog.getByLabelText('Name');
    expect(name).toHaveAccessibleDescription(expect.stringContaining('Bitte gib dem Token einen Namen.'));
    expect(name).toHaveFocus();
    expect(api.requestsTo('POST', '/me/mcp/tokens')).toHaveLength(0);

    expect(dialog.getByRole('radio', { name: /^Lesen & bearbeiten/ })).toHaveAttribute('aria-checked', 'true');
    expect(dialog.getByRole('radio', { name: '90 Tage' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.change(name, { target: { value: '  Laptop – Claude Code  ' } });
    // Both options say whose sessions are affected (own and shared ones, "in deinem Namen").
    expect(dialog.getByRole('radio', { name: /^Lesen & bearbeiten/ })).toHaveAccessibleName(
      expect.stringContaining('alle Sessions, die du bearbeiten darfst, ändern oder komplett ersetzen – in deinem Namen'),
    );
    fireEvent.click(dialog.getByRole('radio', { name: /^Lesen Deine eigenen und mit dir geteilten Sessions ansehen$/ }));
    fireEvent.click(dialog.getByRole('radio', { name: '1 Jahr' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Token erstellen' }));

    dialog = within(await screen.findByRole('dialog', { name: 'Token erstellt' }));
    expect(api.requestsTo('POST', '/me/mcp/tokens')[0].body).toEqual({
      name: 'Laptop – Claude Code',
      scopes: ['sessions:read'],
      expiresInDays: 365,
    });
    const [stored] = api.mcpTokens;
    const secretField = dialog.getByLabelText('Dein Token');
    expect(secretField).toHaveValue(stored.secret);
    expect(secretField).toHaveFocus();
    expect(dialog.getByLabelText('Befehl für Claude Code')).toHaveValue(
      `claude mcp add --transport http sessionplan ${SERVER_URL} --header "Authorization: Bearer ${stored.secret}"`,
    );
    fireEvent.click(dialog.getAllByRole('button', { name: 'Kopieren' })[0]);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(stored.secret));

    // The secret is shown only once: Escape does not throw it away and there is no "×" – only "Fertig".
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Token erstellt' }), { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Token erstellt' })).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: deCommon.dialog.close })).toBeNull();

    fireEvent.click(dialog.getByRole('button', { name: 'Fertig' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByDisplayValue(stored.secret)).toBeNull();
    // The keyboard is back on the button that opened the dialog.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Token erstellen' })).toHaveFocus());

    const row = within(within(screen.getByRole('list', { name: 'Persönliche Zugriffstoken' })).getByRole('listitem'));
    expect(row.getByText('Laptop – Claude Code')).toBeInTheDocument();
    expect(row.getByText(`${stored.hint}…`)).toBeInTheDocument();
    expect(row.getByText('Lesen')).toBeInTheDocument();
    expect(row.getByText(/Läuft ab am/)).toBeInTheDocument();

    // Opening the dialog again starts empty: the secret is gone.
    fireEvent.click(screen.getByRole('button', { name: 'Token erstellen' }));
    dialog = within(await screen.findByRole('dialog', { name: 'Persönliches Zugriffstoken erstellen' }));
    expect(dialog.getByLabelText('Name')).toHaveValue('');
    expect(screen.queryByDisplayValue(stored.secret)).toBeNull();
  });

  it('shows the server message when creating fails', async () => {
    const api = setup();
    api.fail({ method: 'POST', path: '/me/mcp/tokens', status: 422, fields: { name: 'Der Name enthält ungültige Zeichen.' } });
    renderSettings(api);

    fireEvent.click(await screen.findByRole('button', { name: 'Token erstellen' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Persönliches Zugriffstoken erstellen' }));
    fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'Laptop' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Token erstellen' }));

    await waitFor(() => expect(dialog.getByLabelText('Name')).toHaveAccessibleDescription(expect.stringContaining('Der Name enthält ungültige Zeichen.')));
    expect(api.mcpTokens).toHaveLength(0);
  });

  it('revokes a token after confirmation', async () => {
    const api = setup();
    api.addMcpToken(1, { name: 'Alt', hint: 'sp_pat_Ab3x' });
    api.addMcpToken(1, { name: 'Laptop', hint: 'sp_pat_Zz9q', lastUsedAt: '2026-12-14T09:00:00Z' });
    renderSettings(api);

    const list = within(await screen.findByRole('list', { name: 'Persönliche Zugriffstoken' }));
    expect(list.getAllByRole('listitem').map((row) => row.querySelector('.font-medium')?.textContent)).toEqual(['Laptop', 'Alt']);
    fireEvent.click(list.getByRole('button', { name: 'Token „Alt“ widerrufen' }));
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Token „Alt“ widerrufen?' }));
    fireEvent.click(confirm.getByRole('button', { name: 'Widerrufen' }));

    await waitFor(() => expect(list.queryByText('Alt')).toBeNull());
    expect(api.mcpTokens.map((token) => token.name)).toEqual(['Laptop']);
    expect(toast.success).toHaveBeenCalledWith('Token „Alt“ widerrufen');
    // The row and its button are gone: the focus moves to "Token erstellen", not to <body>.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Token erstellen' })).toHaveFocus());
  });

  it('asks for the password when the login is older than 10 minutes', async () => {
    const api = setup();
    api.mcpReauthRequired = true;
    renderSettings(api);

    fireEvent.click(await screen.findByRole('button', { name: 'Token erstellen' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Persönliches Zugriffstoken erstellen' }));
    fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'Laptop' } });
    const password = dialog.getByLabelText('Aktuelles Passwort');
    expect(password).toHaveAccessibleDescription(expect.stringContaining('mehr als 10 Minuten'));
    fireEvent.click(dialog.getByRole('button', { name: 'Token erstellen' }));
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toHaveAccessibleDescription(expect.stringContaining('Bitte gib dein aktuelles Passwort ein.'));
    expect(api.requestsTo('POST', '/me/mcp/tokens')).toHaveLength(0);

    fireEvent.change(password, { target: { value: 'falsch' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Token erstellen' }));
    await waitFor(() => expect(password).toHaveAccessibleDescription(expect.stringContaining('Das Passwort ist falsch.')));
    expect(api.mcpTokens).toHaveLength(0);

    fireEvent.change(password, { target: { value: api.users.get(1)!.password } });
    fireEvent.click(dialog.getByRole('button', { name: 'Token erstellen' }));
    await screen.findByRole('dialog', { name: 'Token erstellt' });
    expect(api.requestsTo('POST', '/me/mcp/tokens').at(-1)!.body).toMatchObject({ name: 'Laptop', currentPassword: api.users.get(1)!.password });
  });

  it('shows the password field when the login got too old while the dialog was open', async () => {
    const api = setup();
    renderSettings(api);

    fireEvent.click(await screen.findByRole('button', { name: 'Token erstellen' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Persönliches Zugriffstoken erstellen' }));
    expect(dialog.queryByLabelText('Aktuelles Passwort')).toBeNull();
    api.mcpReauthRequired = true;
    fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'Laptop' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Token erstellen' }));
    const password = await dialog.findByLabelText('Aktuelles Passwort');
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toHaveAccessibleDescription(expect.stringContaining('Bitte bestätige dein Passwort.'));
  });

  it('moves the focus to the heading after disconnecting the last app', async () => {
    const api = setup();
    api.addMcpConnection(1, { name: 'Claude (Anthropic)' });
    renderSettings(api);

    const list = within(await screen.findByRole('list', { name: 'Verbundene Apps' }));
    fireEvent.click(list.getByRole('button', { name: '„Claude (Anthropic)“ trennen' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Trennen' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Verbundene Apps' })).toHaveFocus());
  });

  it('lists only tokens that have not expired, like the server', async () => {
    const api = setup();
    api.addMcpToken(1, { name: 'Abgelaufen', expiresAt: '2026-01-01T00:00:00Z' });
    for (let i = 0; i < 19; i += 1) api.addMcpToken(1, { name: `Token ${i}`, expiresAt: '2027-06-01T00:00:00Z' });
    renderSettings(api);

    const list = within(await screen.findByRole('list', { name: 'Persönliche Zugriffstoken' }));
    expect(list.getAllByRole('listitem')).toHaveLength(19);
    expect(list.queryByText('Abgelaufen')).toBeNull();
    // 19 active tokens: one more is allowed.
    expect(screen.getByRole('button', { name: 'Token erstellen' })).toBeEnabled();
  });

  it('builds the Claude Code commands with an optional --scope user and a login command', async () => {
    const api = setup();
    renderSettings(api);

    const tablist = await screen.findByRole('tablist', { name: 'Anleitung für' });
    const howTo = group('So verbindest du deine KI');
    // Two rows of tabs on narrow screens instead of a row that cuts the last tab off.
    expect(tablist).toHaveClass('grid', 'grid-cols-2', 'sm:flex');
    fireEvent.click(howTo.getByRole('tab', { name: 'Claude Code' }));
    const panel = within(howTo.getByRole('tabpanel', { name: 'Claude Code' }));
    expect(panel.getByLabelText('Befehl')).toHaveValue(`claude mcp add --transport http sessionplan ${SERVER_URL}`);
    expect(panel.getByLabelText('Befehl zum Anmelden')).toHaveValue('claude mcp login sessionplan');
    expect(panel.getByText('/mcp').tagName).toBe('CODE');
    expect(panel.getByText('.mcp.json').tagName).toBe('CODE');

    fireEvent.click(panel.getByRole('switch', { name: 'Für alle deine Projekte einrichten' }));
    expect(panel.getByLabelText('Befehl')).toHaveValue(`claude mcp add --transport http --scope user sessionplan ${SERVER_URL}`);
    expect(panel.getByLabelText('Befehl mit Token')).toHaveValue(
      `claude mcp add --transport http --scope user sessionplan ${SERVER_URL} --header "Authorization: Bearer DEIN_TOKEN"`,
    );

    fireEvent.click(howTo.getByRole('tab', { name: 'Claude' }));
    const link = within(howTo.getByRole('tabpanel', { name: 'Claude' })).getByRole('link', { name: 'claude.ai/customize/connectors' });
    expect(link).toHaveAttribute('href', 'https://claude.ai/customize/connectors');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    fireEvent.click(howTo.getByRole('tab', { name: 'ChatGPT' }));
    expect(within(howTo.getByRole('tabpanel', { name: 'ChatGPT' })).getByRole('link', { name: 'chatgpt.com/plugins' })).toHaveAttribute(
      'href',
      'https://chatgpt.com/plugins',
    );
  });

  it('asks to select the text by hand when copying a command fails', async () => {
    writeText = installClipboardMock(async () => {
      throw new Error('denied');
    });
    const api = setup();
    renderSettings(api);

    await screen.findByLabelText('Server-Adresse (MCP)');
    fireEvent.click(group('Server-Adresse').getByRole('button', { name: 'Kopieren' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Kopieren hat nicht geklappt. Bitte markiere den Text und kopiere ihn selbst.'));
  });

  it('keeps tokens beyond the limit from being created', async () => {
    const api = setup();
    for (let i = 0; i < 20; i += 1) api.addMcpToken(1, { name: `Token ${i}` });
    renderSettings(api);

    const button = await screen.findByRole('button', { name: 'Token erstellen' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(expect.stringContaining('Höchstzahl von 20 aktiven Tokens'));
  });

  it('offers another try when loading fails', async () => {
    const api = setup();
    api.fail({ method: 'GET', path: '/me/mcp', status: 500 });
    renderSettings(api);

    expect(await screen.findByText(deAccount.common.loadFailed)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: deAccount.common.retry }));
    expect(await screen.findByLabelText('Server-Adresse (MCP)')).toHaveValue(SERVER_URL);
  });

  it('hides the tab and sends /settings/ai to the profile while MCP is off', async () => {
    const api = setup({ mcpEnabled: false });
    const router = renderSettings(api);

    expect(await screen.findByRole('heading', { name: 'Profil-Tab' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/profile');
    const nav = within(screen.getByRole('navigation', { name: deAccount.settings.navLabel }));
    expect(nav.queryByRole('link', { name: 'KI & MCP' })).toBeNull();
    expect(api.requestsTo('GET', '/me/mcp')).toHaveLength(0);
  });
});
