import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import i18next from 'i18next';
import { toast } from 'sonner';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import SettingsPage from '@/pages/SettingsPage';
import { setCsrfToken } from '@/lib/api/client';
import { getAppName, setAppName } from '@/lib/metaConfig';
import { getPrefs, resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi, type FakeUserSeed } from './fake-api';
import { makeBlock, makeWorkshop } from './test-helpers';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

// Radix radio groups and switches measure themselves; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const EMPTY_LIBRARY = { v: 1, seededLocale: 'de', blocks: [], templates: [] };

const setup = (users: FakeUserSeed[]) => {
  const api = createFakeApi({ users: users.map((user) => ({ library: EMPTY_LIBRARY, ...user })) });
  api.loginAs(1);
  api.install();
  return api;
};

const renderSettings = (api: FakeApi, entry = '/settings') => {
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
  const trigger = screen.getByRole('button', { name: label });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return within(screen.getByRole('menu'));
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  setCsrfToken(null);
  resetPrefs();
  setAppName(null);
});

describe('SettingsPage navigation', () => {
  it('shows the personal tabs to everyone and sends admin tabs back to the profile', async () => {
    const api = setup([{ name: 'Alex' }]);
    const router = renderSettings(api, '/settings/users');
    expect(await screen.findByRole('heading', { name: 'profile.title' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/settings/profile');
    const nav = within(screen.getByRole('navigation', { name: 'settings.navLabel' }));
    expect(nav.getByRole('link', { name: 'settings.tabs.design' })).toHaveAttribute('href', '/settings/design');
    expect(nav.queryByRole('link', { name: 'settings.tabs.users' })).toBeNull();
  });

  it('lists the administration for admins and marks the current tab', async () => {
    const api = setup([{ name: 'Ada', role: 'admin' }]);
    renderSettings(api, '/settings/planner');
    const nav = within(screen.getByRole('navigation', { name: 'settings.navLabel' }));
    for (const tab of ['users', 'invites', 'registration', 'branding', 'mail']) {
      expect(nav.getByRole('link', { name: `settings.tabs.${tab}` })).toBeInTheDocument();
    }
    expect(nav.getByRole('link', { name: 'settings.tabs.planner' })).toHaveAttribute('aria-current', 'page');
    await screen.findByRole('heading', { name: 'planner.title' });
  });

  it('scrolls the tab strip of a narrow screen so that the open tab is visible', async () => {
    const api = setup([{ name: 'Ada', role: 'admin' }]);
    // A 390px strip whose last tab (E-Mail-Versand) lies far to the right.
    const spies = [
      vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(1200),
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(390),
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.tagName === 'NAV') return { left: 0, right: 390, width: 390 } as DOMRect;
        if (this.getAttribute('aria-current') === 'page') return { left: 1000, right: 1140, width: 140 } as DOMRect;
        return { left: 0, right: 0, width: 0 } as DOMRect;
      }),
    ];
    renderSettings(api, '/settings/mail');
    const nav = screen.getByRole('navigation', { name: 'settings.navLabel' });
    expect(within(nav).getByRole('link', { name: 'settings.tabs.mail' })).toHaveAttribute('aria-current', 'page');
    // Centred: 1000 - 0 - (390 - 140) / 2.
    expect(nav.scrollLeft).toBe(875);
    spies.forEach((spy) => spy.mockRestore());
  });

  it('redirects unknown tabs to the profile', async () => {
    const api = setup([{ name: 'Alex' }]);
    const router = renderSettings(api, '/settings/nonsense');
    await screen.findByRole('heading', { name: 'profile.title' });
    expect(router.state.location.pathname).toBe('/settings/profile');
  });
});

describe('Profile tab', () => {
  it('saves name and e-mail address', async () => {
    const api = setup([{ name: 'Alex', email: 'alex@example.org' }]);
    renderSettings(api, '/settings/profile');
    type('profile.account.name', 'Alex Muster');
    fireEvent.click(screen.getByRole('button', { name: 'profile.account.save' }));
    await waitFor(() => expect(api.users.get(1)!.name).toBe('Alex Muster'));
    expect(lastBody(api, 'PATCH', '/me')).toEqual({ name: 'Alex Muster' });
    expect(toast.success).toHaveBeenCalledWith('profile.saved');
  });

  it('shows the server message for an e-mail address that is taken', async () => {
    const api = setup([{ name: 'Alex' }, { name: 'Bea', email: 'bea@example.org' }]);
    renderSettings(api, '/settings/profile');
    type('profile.account.email', 'bea@example.org');
    fireEvent.click(screen.getByRole('button', { name: 'profile.account.save' }));
    expect(await screen.findByLabelText('profile.account.email')).toHaveAttribute('aria-invalid', 'true');
  });

  it('checks the new password, reports a wrong current one and changes it', async () => {
    const api = setup([{ name: 'Alex', password: 'altes-passwort' }]);
    renderSettings(api, '/settings/profile');
    const submit = () => fireEvent.click(screen.getByRole('button', { name: 'profile.password.submit' }));

    type('profile.password.current', 'altes-passwort');
    type('profile.password.new', 'neues-passwort-1');
    type('profile.password.repeat', 'neues-passwort-2');
    submit();
    expect(await screen.findByText('profile.password.mismatch')).toBeInTheDocument();
    expect(api.requestsTo('POST', '/me/password')).toHaveLength(0);

    type('profile.password.current', 'falsch-falsch');
    type('profile.password.repeat', 'neues-passwort-1');
    submit();
    expect(await screen.findByText('Das aktuelle Passwort ist falsch.')).toBeInTheDocument();

    type('profile.password.current', 'altes-passwort');
    submit();
    await waitFor(() => expect(api.users.get(1)!.password).toBe('neues-passwort-1'));
    expect(screen.getByLabelText('profile.password.new')).toHaveValue('');
  });

  it('stores the language as personal preference', async () => {
    const api = setup([{ name: 'Alex' }]);
    renderSettings(api, '/settings/profile');
    // Switching the language loads the other bundle asynchronously.
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'English' }));
    });
    expect(getPrefs().locale).toBe('en');
    await act(() => i18next.changeLanguage('de'));
  });
});

describe('Design tab', () => {
  it('writes every choice to the prefs and resets them', async () => {
    const api = setup([{ name: 'Alex' }]);
    renderSettings(api, '/settings/design');

    fireEvent.click(screen.getByRole('radio', { name: 'design.theme.dark' }));
    fireEvent.click(screen.getByRole('radio', { name: 'design.accent.colors.red' }));
    fireEvent.click(screen.getByRole('radio', { name: /design\.fontScale\.xl/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'design.density.compact' }));
    fireEvent.click(screen.getByRole('radio', { name: /design\.radius\.none/ }));
    fireEvent.click(screen.getByRole('radio', { name: /design\.fontFamily\.system/ }));
    expect(getPrefs().design).toEqual({
      theme: 'dark',
      accentColor: '#dc2626',
      fontScale: 'xl',
      density: 'compact',
      radius: 'none',
      fontFamily: 'system',
    });

    fireEvent.click(screen.getByRole('button', { name: 'design.reset' }));
    expect(getPrefs().design).toEqual({ theme: 'system' });
  });

  it('accepts a hex colour, rejects an invalid one and warns about strong adjustments', async () => {
    const api = setup([{ name: 'Alex' }]);
    renderSettings(api, '/settings/design');
    const hex = screen.getByLabelText('design.accent.hex');

    fireEvent.change(hex, { target: { value: 'blau' } });
    fireEvent.blur(hex);
    expect(screen.getByText('design.accent.invalid')).toBeInTheDocument();
    expect(getPrefs().design?.accentColor).toBeUndefined();

    fireEvent.change(hex, { target: { value: '#FFFF00' } });
    fireEvent.keyDown(hex, { key: 'Enter' });
    expect(getPrefs().design?.accentColor).toBe('#ffff00');
    expect(screen.getByRole('status')).toHaveTextContent('design.accent.adjusted');

    fireEvent.click(screen.getByRole('radio', { name: 'design.accent.default' }));
    expect(getPrefs().design?.accentColor).toBeUndefined();
  });
});

describe('Planner tab', () => {
  it('switches the planner preferences', async () => {
    const api = setup([{ name: 'Alex' }]);
    renderSettings(api, '/settings/planner');
    fireEvent.click(screen.getByRole('switch', { name: 'planner.sounds.label' }));
    fireEvent.click(screen.getByRole('switch', { name: 'planner.truncate.label' }));
    fireEvent.click(screen.getByRole('switch', { name: 'planner.shortcuts.label' }));
    expect(getPrefs().planner).toEqual({ playModeSounds: true, showFullPreviewText: false, keyboardShortcutsEnabled: false });

    // The card „Dieses Gerät“ is gone: the open tool panel and the collapsed tool bar are remembered by
    // themselves; resetting forgets them too.
    expect(screen.queryByRole('switch', { name: 'planner.device.sidebarCollapsed' })).toBeNull();
    localStorage.setItem('sp:prefs', JSON.stringify({ plannerPanel: 'people', plannerToolsCollapsed: true }));

    fireEvent.click(screen.getByRole('button', { name: 'planner.reset' }));
    expect(getPrefs().planner).toEqual({});
    expect(JSON.parse(localStorage.getItem('sp:prefs')!)).toEqual({ plannerPanel: null, plannerToolsCollapsed: false });
  });
});

describe('Library tab', () => {
  const library = {
    v: 1,
    seededLocale: 'de',
    blocks: [{ id: 'b1', name: 'Check-in', createdAt: '2026-01-01T00:00:00Z', item: makeBlock() }],
    templates: [{ id: 't1', name: 'Retro', createdAt: '2026-01-01T00:00:00Z', data: makeWorkshop() }],
  };
  const stored = (api: FakeApi) => api.users.get(1)!.library as typeof library;

  it('renames and deletes entries, with undo', async () => {
    const api = setup([{ name: 'Alex', library }]);
    renderSettings(api, '/settings/library');
    await screen.findByText('Check-in');

    fireEvent.click(screen.getByRole('button', { name: 'library.rename Retro' }));
    const input = screen.getByRole('textbox', { name: 'library.renameLabel Retro' });
    fireEvent.change(input, { target: { value: 'Sprint-Retro' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(stored(api).templates[0].name).toBe('Sprint-Retro'));

    fireEvent.click(screen.getByRole('button', { name: 'library.delete Check-in' }));
    await waitFor(() => expect(stored(api).blocks).toEqual([]));
    const [, options] = vi.mocked(toast.success).mock.calls.at(-1)!;
    act(() => (options as unknown as { action: { onClick(): void } }).action.onClick());
    await waitFor(() => expect(stored(api).blocks.map((b) => b.id)).toEqual(['b1']));
  });

  it('offers to take over the library an earlier version kept on this device', async () => {
    localStorage.setItem('sp:lib:de', JSON.stringify([
      { id: 'b1', name: 'Check-in', item: makeBlock() },
      { id: 'old', name: 'Alter Block', item: makeBlock() },
    ]));
    const api = setup([{ name: 'Alex', library }]);
    renderSettings(api, '/settings/library');

    fireEvent.click(await screen.findByRole('button', { name: 'library.legacy.import' }));
    await waitFor(() => expect(stored(api).blocks.map((b) => b.id)).toEqual(['b1', 'old']));
    expect(toast.success).toHaveBeenCalledWith('library.legacy.imported 1');
    expect(localStorage.getItem('sp:lib:de')).toBeNull();
    expect(screen.queryByRole('button', { name: 'library.legacy.import' })).toBeNull();
  });

  it('resets to the built-in library after confirmation', async () => {
    const api = setup([{ name: 'Alex', library }]);
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith('/data/defaultLibrary')
        ? Promise.resolve(new Response(JSON.stringify({ blocks: [{ id: 'default-block-1', name: 'Standard', item: makeBlock() }], templates: [] })))
        : realFetch(input, init));
    renderSettings(api, '/settings/library');
    await screen.findByText('Check-in');

    fireEvent.click(screen.getByRole('button', { name: 'library.reset' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'library.resetConfirm' }));
    await waitFor(() => expect(stored(api).blocks.map((b) => b.id)).toEqual(['default-block-1']));
    expect(stored(api).templates).toEqual([]);
  });
});

describe('Users tab (admin)', () => {
  const people: FakeUserSeed[] = [
    { name: 'Ada', role: 'admin', email: 'ada@example.org' },
    { name: 'Bea', email: 'bea@example.org' },
  ];

  it('lists accounts and asks for a password before creating one', async () => {
    const api = setup(people);
    renderSettings(api, '/settings/users');
    expect(await screen.findByText('bea@example.org')).toBeInTheDocument();
    expect(screen.getAllByText('users.sessionCount 0', { exact: false })).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'users.create' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('users.name'), { target: { value: 'Cem' } });
    fireEvent.change(dialog.getByLabelText('users.email'), { target: { value: 'cem@example.org' } });
    fireEvent.click(dialog.getByRole('button', { name: 'users.create' }));
    expect(await dialog.findByText('validation.passwordTooShort 10')).toBeInTheDocument();
    expect(api.requestsTo('POST', '/admin/users')).toHaveLength(0);
  });

  it('creates an account with a password', async () => {
    const api = setup(people);
    renderSettings(api, '/settings/users');
    await screen.findByText('bea@example.org');
    fireEvent.click(screen.getByRole('button', { name: 'users.create' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('users.name'), { target: { value: 'Cem' } });
    fireEvent.change(dialog.getByLabelText('users.email'), { target: { value: 'cem@example.org' } });
    fireEvent.click(dialog.getByRole('radio', { name: 'roles.admin' }));
    fireEvent.change(dialog.getByLabelText('users.password'), { target: { value: 'startpasswort' } });
    fireEvent.click(dialog.getByRole('button', { name: 'users.create' }));
    await screen.findByText('cem@example.org');
    expect(lastBody(api, 'POST', '/admin/users')).toEqual({ name: 'Cem', email: 'cem@example.org', role: 'admin', password: 'startpasswort' });
    expect(api.users.get(3)).toMatchObject({ name: 'Cem', role: 'admin' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('deactivates, creates a reset link and deletes after confirmation', async () => {
    const api = setup(people);
    renderSettings(api, '/settings/users');
    await screen.findByText('bea@example.org');

    fireEvent.click(openMenu('users.actions Bea').getByRole('menuitem', { name: 'users.deactivate' }));
    await waitFor(() => expect(api.users.get(2)!.isActive).toBe(false));
    expect(await screen.findByText('users.inactive')).toBeInTheDocument();

    fireEvent.click(openMenu('users.actions Bea').getByRole('menuitem', { name: 'users.activate' }));
    await waitFor(() => expect(api.users.get(2)!.isActive).toBe(true));

    fireEvent.click(openMenu('users.actions Bea').getByRole('menuitem', { name: 'users.resetLink' }));
    const link = await screen.findByLabelText('users.resetLinkLabel');
    expect((link as HTMLInputElement).value).toMatch(/^http:\/\/localhost(:\d+)?\/reset\/[\w-]+$/);
    fireEvent.click(screen.getByRole('button', { name: 'common.close' }));

    fireEvent.click(openMenu('users.actions Bea').getByRole('menuitem', { name: 'users.delete' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'users.delete' }));
    await waitFor(() => expect(api.users.has(2)).toBe(false));
    expect(screen.queryByText('bea@example.org')).toBeNull();
  });

  it('protects the own account in the menu', async () => {
    const api = setup(people);
    renderSettings(api, '/settings/users');
    await screen.findByText('ada@example.org');
    const menu = openMenu('users.actions Ada');
    expect(menu.getByRole('menuitem', { name: 'users.delete' })).toHaveAttribute('data-disabled');
    expect(menu.getByRole('menuitem', { name: 'users.deactivate' })).toHaveAttribute('data-disabled');
  });
});

describe('Invites tab (admin)', () => {
  it('creates an invitation, shows the link once and revokes it', async () => {
    const api = setup([{ name: 'Ada', role: 'admin' }]);
    renderSettings(api, '/settings/invites');
    expect(await screen.findByText('invites.empty')).toBeInTheDocument();

    type(/^invites\.email/, 'neu@example.org');
    type(/^invites\.expiry/, '7');
    fireEvent.click(screen.getByRole('button', { name: 'invites.create' }));

    const link = await screen.findByLabelText('invites.linkFor neu@example.org');
    expect((link as HTMLInputElement).value).toMatch(/\/register\?invite=[\w-]+$/);
    expect(lastBody(api, 'POST', '/admin/invites')).toEqual({ email: 'neu@example.org', role: 'user', expiresInDays: 7 });
    expect(screen.getByText('invites.status.open')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'invites.revokeFor neu@example.org' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'invites.revoke' }));
    await waitFor(() => expect(api.invites).toHaveLength(0));
    expect(screen.queryByLabelText('invites.linkFor neu@example.org')).toBeNull();
  });

  it('checks the expiry before sending', async () => {
    const api = setup([{ name: 'Ada', role: 'admin' }]);
    renderSettings(api, '/settings/invites');
    await screen.findByText('invites.empty');
    type(/^invites\.expiry/, '120');
    fireEvent.click(screen.getByRole('button', { name: 'invites.create' }));
    expect(await screen.findByText('invites.expiryInvalid 90')).toBeInTheDocument();
    expect(api.requestsTo('POST', '/admin/invites')).toHaveLength(0);
  });
});

describe('Registration tab (admin)', () => {
  it('opens the registration for selected domains', async () => {
    const api = setup([{ name: 'Ada', role: 'admin' }]);
    renderSettings(api, '/settings/registration');
    fireEvent.click(await screen.findByRole('radio', { name: /registration\.mode\.open/ }));

    type('registration.domains.add', 'kein domain');
    fireEvent.click(screen.getByRole('button', { name: 'registration.domains.addButton' }));
    expect(screen.getByText('registration.domainInvalid')).toBeInTheDocument();

    type('registration.domains.add', '@Example.ORG');
    fireEvent.keyDown(screen.getByLabelText('registration.domains.add'), { key: 'Enter' });
    expect(screen.getByRole('list', { name: 'registration.domains.listLabel' })).toHaveTextContent('example.org');

    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(api.registration).toEqual({ mode: 'open', allowedDomains: ['example.org'] }));

    fireEvent.click(screen.getByRole('button', { name: 'registration.domains.remove example.org' }));
    expect(screen.getByText('registration.domains.none')).toBeInTheDocument();
  });
});

describe('Branding tab (admin)', () => {
  const pick = (file: File) => {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [file] } });
  };

  it('checks the logo, previews it and saves the branding', async () => {
    const api = setup([{ name: 'Ada', role: 'admin' }]);
    renderSettings(api, '/settings/branding');
    await screen.findByLabelText('branding.appName');
    type('branding.appName', 'Werkstatt');

    pick(new File(['GIF89a'], 'logo.gif', { type: 'image/gif' }));
    expect(await screen.findByText('branding.logo.wrongType')).toBeInTheDocument();

    pick(new File([new Uint8Array(300 * 1024)], 'huge.png', { type: 'image/png' }));
    expect(await screen.findByText('branding.logo.tooLarge 256')).toBeInTheDocument();

    pick(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' }));
    await waitFor(() => expect(screen.getByAltText('branding.logo.current').getAttribute('src')).toMatch(/^data:image\/png;base64,/));

    fireEvent.click(screen.getByRole('radio', { name: 'design.accent.colors.teal' }));
    type('branding.loginMessage.label', 'Bitte mit der Dienstadresse anmelden.');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() => expect(api.branding.appName).toBe('Werkstatt'));
    expect(api.branding).toMatchObject({
      accentColor: '#0d9488',
      loginMessage: 'Bitte mit der Dienstadresse anmelden.',
      logoDataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    });
    expect(getAppName()).toBe('Werkstatt');
  });

  it('requires an app name and discards changes on request', async () => {
    const api = setup([{ name: 'Ada', role: 'admin' }]);
    renderSettings(api, '/settings/branding');
    await screen.findByLabelText('branding.appName');
    type('branding.appName', '   ');
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    expect(await screen.findByText('branding.appNameRequired')).toBeInTheDocument();
    expect(api.requestsTo('PUT', '/admin/settings')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'branding.discard' }));
    expect(screen.getByLabelText('branding.appName')).toHaveValue('Sessionplan');
  });
});
