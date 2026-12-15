/**
 * "Mit KI verbinden (MCP)": the dialog (server address from the fake API,
 * instructions per app as keyboard-operable tabs, the ready prompt for the
 * open session, MCP off, load errors) and its entry point in the planner
 * sidebar, which only appears for a stored session while MCP is on. The
 * dashboard entry point is covered in dashboardPage.test.tsx. Texts are the
 * real German strings, so missing keys fail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import type { ReactNode } from 'react';
import deAi from '../../public/locales/de/ai.json';
import deCommon from '../../public/locales/de/common.json';
import deAccount from '../../public/locales/de/account.json';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import { AiConnectDialog } from '@/components/ai/AiConnectDialog';
import { claudeCodeCommand } from '@/components/ai/mcpConnect';
import { Sidebar } from '@/modules/sidebar/Sidebar';
import { setCsrfToken } from '@/lib/api/client';
import { absoluteUrl, sessionPath } from '@/lib/routes';
import { resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi } from './fake-api';
import { installClipboardMock } from './test-helpers';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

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
  resources: { de: { ai: deAi, common: deCommon, account: deAccount } },
  interpolation: { escapeValue: false },
});

const SERVER_URL = 'https://plan.example.org/api/mcp';

const setup = ({ mcpEnabled = true } = {}) => {
  const api = createFakeApi({ users: [{ id: 1, name: 'Alex', library: { v: 1, seededLocale: 'de', blocks: [], templates: [] } }], mcpEnabled });
  api.mcpServerUrl = SERVER_URL;
  setCsrfToken(api.loginAs(1));
  api.install();
  return api;
};

const renderWithApp = (api: FakeApi, ui: ReactNode) => {
  const router = createMemoryRouter(
    [
      { path: '/', element: ui },
      { path: '/settings/:tab?', element: <p>Einstellungen-Seite</p> },
    ],
    { initialEntries: ['/'] },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider initialState={api.authState()}>
        <LibraryProvider>
          <RouterProvider router={router} />
        </LibraryProvider>
      </AuthProvider>
    </I18nextProvider>,
  );
  return router;
};

const dialog = async () => within(await screen.findByRole('dialog', { name: 'Mit KI verbinden (MCP)' }));

beforeEach(() => {
  installClipboardMock();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('AiConnectDialog', () => {
  it('shows the server address with instructions per app and links to the settings', async () => {
    const api = setup();
    const router = renderWithApp(api, <AiConnectDialog open onOpenChange={() => {}} />);

    const view = await dialog();
    expect(await view.findByLabelText('Server-Adresse (MCP)')).toHaveValue(SERVER_URL);
    expect(view.getByText(/Vorstandsklausur/)).toBeInTheDocument();
    expect(api.requestsTo('GET', '/me/mcp')).toHaveLength(1);

    // Tabs: Claude first; arrow keys move between the apps.
    const claude = view.getByRole('tab', { name: 'Claude' });
    expect(claude).toHaveAttribute('aria-selected', 'true');
    expect(view.getByRole('tabpanel', { name: 'Claude' })).toHaveTextContent('Add custom connector');
    claude.focus();
    fireEvent.keyDown(claude, { key: 'ArrowRight' });
    const chatgpt = view.getByRole('tab', { name: 'ChatGPT' });
    expect(chatgpt).toHaveAttribute('aria-selected', 'true');
    expect(chatgpt).toHaveFocus();
    expect(view.getByRole('tabpanel', { name: 'ChatGPT' })).toHaveTextContent('Business');
    expect(view.getByRole('tabpanel', { name: 'ChatGPT' })).toHaveTextContent('OAuth');
    fireEvent.keyDown(chatgpt, { key: 'End' });
    expect(view.getByRole('tab', { name: 'Andere' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(view.getByRole('tab', { name: 'Andere' }), { key: 'ArrowRight' });
    expect(claude).toHaveAttribute('aria-selected', 'true');

    fireEvent.click(view.getByRole('tab', { name: 'Claude Code' }));
    const panel = within(view.getByRole('tabpanel', { name: 'Claude Code' }));
    expect(panel.getByLabelText('Befehl')).toHaveValue(`claude mcp add --transport http sessionplan ${SERVER_URL}`);
    expect(panel.getByLabelText('Befehl mit Token')).toHaveValue(
      `claude mcp add --transport http sessionplan ${SERVER_URL} --header "Authorization: Bearer DEIN_TOKEN"`,
    );
    expect(panel.getByText(/\.mcp\.json/)).toBeInTheDocument();

    fireEvent.click(view.getByRole('link', { name: 'Verbindungen & Tokens verwalten' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/ai'));
  });

  it('offers a ready prompt that names the open session by its link', async () => {
    const api = setup();
    const writeText = installClipboardMock();
    renderWithApp(api, <AiConnectDialog open onOpenChange={() => {}} session={{ id: 'abcdefghijkl', title: 'Vorstandsklausur' }} />);

    const view = await dialog();
    const prompt = view.getByLabelText('Prompt für diese Session');
    const expected = `Bearbeite in Sessionplan die Session „Vorstandsklausur“ (${absoluteUrl(sessionPath('abcdefghijkl'))}): [Beschreibe hier, was sich ändern soll.]`;
    expect(prompt).toHaveValue(expected);
    expect(view.queryByText(/Vorstandsklausur mit Kennenlernen/)).toBeNull();

    fireEvent.click(view.getAllByRole('button', { name: 'Kopieren' })[0]);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expected));
    expect(await view.findByLabelText('Server-Adresse (MCP)')).toHaveValue(SERVER_URL);
  });

  it('explains that MCP is off when the server answers 404', async () => {
    const api = setup({ mcpEnabled: false });
    renderWithApp(api, <AiConnectDialog open onOpenChange={() => {}} />);

    const view = await dialog();
    expect(await view.findByText('Auf diesem Server ist die Verbindung mit KI-Apps (MCP) nicht eingerichtet.')).toBeInTheDocument();
    expect(view.queryByLabelText('Server-Adresse (MCP)')).toBeNull();
    expect(view.queryByRole('link', { name: 'Verbindungen & Tokens verwalten' })).toBeNull();
  });

  it('offers another try when loading fails', async () => {
    const api = setup();
    api.fail({ method: 'GET', path: '/me/mcp', status: 500 });
    renderWithApp(api, <AiConnectDialog open onOpenChange={() => {}} />);

    const view = await dialog();
    expect(await view.findByText('Die Server-Adresse konnte nicht geladen werden.')).toBeInTheDocument();
    fireEvent.click(view.getByRole('button', { name: 'Erneut versuchen' }));
    expect(await view.findByLabelText('Server-Adresse (MCP)')).toHaveValue(SERVER_URL);
  });

  it('builds the Claude Code command with and without a token', () => {
    expect(claudeCodeCommand('https://x.example/api/mcp')).toBe('claude mcp add --transport http sessionplan https://x.example/api/mcp');
    expect(claudeCodeCommand('https://x.example/api/mcp', 'sp_pat_abc')).toBe(
      'claude mcp add --transport http sessionplan https://x.example/api/mcp --header "Authorization: Bearer sp_pat_abc"',
    );
  });
});

describe('Planner sidebar entry point', () => {
  const noop = () => {};
  const renderSidebar = (api: FakeApi, aiSession: { id: string; title: string } | null) =>
    renderWithApp(
      api,
      <Sidebar
        blockTypes={[]}
        persons={[]}
        onAddBlock={noop}
        onAddGroup={noop}
        onAddBreakout={noop}
        onAddFromLibrary={noop}
        onLoadTemplate={noop}
        onAddBlockType={noop}
        onUpdateBlockType={noop}
        onDeleteBlockType={noop}
        onAddPerson={noop}
        onUpdatePerson={noop}
        onDeletePerson={noop}
        onImport={async () => {}}
        aiSession={aiSession}
        isOpen
        onClose={noop}
        isCollapsed={false}
        onToggleCollapse={noop}
      />,
    );

  const openSettings = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Einstellungen' }));
  };

  it('opens the dialog with the prompt for the open session', async () => {
    const api = setup();
    renderSidebar(api, { id: 'abcdefghijkl', title: 'Sommerfest' });
    await openSettings();

    fireEvent.click(screen.getByRole('button', { name: 'Mit KI bearbeiten …' }));
    const view = await dialog();
    expect((view.getByLabelText('Prompt für diese Session') as HTMLTextAreaElement).value).toContain('„Sommerfest“ (');
    expect(await view.findByLabelText('Server-Adresse (MCP)')).toHaveValue(SERVER_URL);
    // The old copy-prompt/paste-JSON import is gone.
    expect(view.queryByText(/JSON/)).toBeNull();
  });

  it('offers no AI editing while MCP is off or without a stored session', async () => {
    const off = setup({ mcpEnabled: false });
    renderSidebar(off, { id: 'abcdefghijkl', title: 'Sommerfest' });
    await openSettings();
    expect(screen.getByText('JSON als neue Session importieren')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mit KI bearbeiten …' })).toBeNull();
    cleanup();
    vi.unstubAllGlobals();

    const on = setup();
    renderSidebar(on, null);
    await openSettings();
    expect(screen.queryByRole('button', { name: 'Mit KI bearbeiten …' })).toBeNull();
  });
});
