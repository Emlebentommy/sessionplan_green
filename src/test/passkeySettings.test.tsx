import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { toast } from 'sonner';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import SettingsPage from '@/pages/SettingsPage';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { base64urlToBuffer } from '@/lib/webauthn';
import { createFakeApi, type FakeApi, type FakeUserSeed } from './fake-api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const EMPTY_LIBRARY = { v: 1, seededLocale: 'de', blocks: [], templates: [] };

let create: ReturnType<typeof vi.fn>;
let PKC: Record<string, ReturnType<typeof vi.fn>>;

/** A fake credential as `navigator.credentials.create()` returns it. */
const attestation = (credentialId: string) => ({
  id: credentialId,
  rawId: base64urlToBuffer(credentialId),
  type: 'public-key',
  authenticatorAttachment: 'platform',
  response: {
    clientDataJSON: new Uint8Array([1]).buffer,
    attestationObject: new Uint8Array([2]).buffer,
    getTransports: () => ['internal'],
  },
  getClientExtensionResults: () => ({ credProps: { rk: true } }),
});

const installBrowser = (supported = true) => {
  create = vi.fn(async () => attestation('bmV3'));
  PKC = {
    signalAllAcceptedCredentials: vi.fn(async () => undefined),
    signalCurrentUserDetails: vi.fn(async () => undefined),
  };
  if (supported) vi.stubGlobal('PublicKeyCredential', Object.assign(function PublicKeyCredential() {}, PKC));
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get: vi.fn(), create } });
};

const setup = (users: FakeUserSeed[] = [{ name: 'Alex', email: 'alex@example.org', password: 'richtiges-passwort' }], passkeysEnabled = true) => {
  const api = createFakeApi({ users: users.map((user) => ({ library: EMPTY_LIBRARY, ...user })), passkeysEnabled });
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
};

const passkeyCard = () => within(screen.getByRole('group', { name: 'passkeys.title' }));

beforeEach(() => {
  installBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: undefined });
  setCsrfToken(null);
  resetPrefs();
});

describe('Profile → Passkeys', () => {
  it('lists passkeys with sync state and usage', async () => {
    const api = setup();
    api.addPasskey(1, { name: 'iCloud', synced: true, lastUsedAt: '2026-12-01T10:00:00Z' });
    api.addPasskey(1, { name: 'YubiKey', synced: false, backupEligible: false });
    renderSettings(api);
    const list = await screen.findByRole('list', { name: 'passkeys.listLabel' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('iCloud');
    expect(items[0]).toHaveTextContent('passkeys.synced');
    expect(items[0]).toHaveTextContent('passkeys.lastUsed');
    expect(items[1]).toHaveTextContent('YubiKey');
    expect(items[1]).toHaveTextContent('passkeys.deviceBound');
    expect(items[1]).toHaveTextContent('passkeys.neverUsed');
    expect(passkeyCard().getByRole('button', { name: 'passkeys.add' })).toBeEnabled();
  });

  it('shows the empty state', async () => {
    renderSettings(setup());
    expect(await screen.findByText('passkeys.empty')).toBeInTheDocument();
  });

  it('explains when the server or the browser does not support passkeys', async () => {
    const api = setup(undefined, false);
    api.addPasskey(1, { name: 'Alt' });
    renderSettings(api);
    expect(await screen.findByText('passkeys.disabled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'passkeys.add' })).not.toBeInTheDocument();
    // Existing passkeys can still be removed.
    expect(screen.getByRole('button', { name: 'passkeys.deleteLabel Alt' })).toBeEnabled();
  });

  it('explains when the browser does not support passkeys', async () => {
    vi.unstubAllGlobals();
    installBrowser(false);
    renderSettings(setup());
    expect(await screen.findByText('passkeys.unsupported')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'passkeys.add' })).not.toBeInTheDocument();
  });

  it('adds a passkey after a fresh login without asking for the password', async () => {
    const api = setup();
    renderSettings(api);
    fireEvent.click(await screen.findByRole('button', { name: 'passkeys.add' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('passkeys.addDialog.password')).not.toBeInTheDocument();
    fireEvent.change(dialog.getByLabelText('passkeys.addDialog.name'), { target: { value: '  Laptop ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'passkeys.addDialog.submit' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(create).toHaveBeenCalledTimes(1);
    const publicKey = create.mock.calls[0][0].publicKey as PublicKeyCredentialCreationOptions;
    expect(publicKey.rp.id).toBe('localhost');
    expect(publicKey.user.id).toBeInstanceOf(ArrayBuffer);
    expect(publicKey.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
    expect(api.requestsTo('POST', '/me/passkeys/options')[0].body).toEqual({});
    expect(api.requestsTo('POST', '/me/passkeys')[0].body).toMatchObject({
      name: 'Laptop',
      credential: { id: 'bmV3', rawId: 'bmV3', response: { attestationObject: 'Ag', transports: ['internal'] } },
    });
    expect(toast.success).toHaveBeenCalledWith('passkeys.added Laptop');
    expect(await screen.findByText('Laptop')).toBeInTheDocument();
  });

  it('asks for the password when the login is not recent', async () => {
    const api = setup();
    api.passkeyReauthRequired = true;
    renderSettings(api);
    fireEvent.click(await screen.findByRole('button', { name: 'passkeys.add' }));
    const dialog = within(await screen.findByRole('dialog'));
    const password = dialog.getByLabelText('passkeys.addDialog.password');

    fireEvent.click(dialog.getByRole('button', { name: 'passkeys.addDialog.submit' }));
    expect(password).toHaveAccessibleDescription(expect.stringContaining('passkeys.addDialog.passwordRequired'));
    expect(api.requestsTo('POST', '/me/passkeys/options')).toHaveLength(0);

    fireEvent.change(password, { target: { value: 'falsch-falsch' } });
    fireEvent.click(dialog.getByRole('button', { name: 'passkeys.addDialog.submit' }));
    await waitFor(() => expect(password).toHaveAccessibleDescription(expect.stringContaining('Das Passwort ist falsch.')));
    expect(create).not.toHaveBeenCalled();

    fireEvent.change(password, { target: { value: 'richtiges-passwort' } });
    fireEvent.click(dialog.getByRole('button', { name: 'passkeys.addDialog.submit' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.requestsTo('POST', '/me/passkeys/options').at(-1)?.body).toEqual({ currentPassword: 'richtiges-passwort' });
    expect(api.passkeys).toHaveLength(1);
  });

  it('shows the password field after a 422 currentPassword answer', async () => {
    const api = setup();
    renderSettings(api);
    api.passkeyReauthRequired = true; // the login aged while the page was open
    fireEvent.click(await screen.findByRole('button', { name: 'passkeys.add' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.queryByLabelText('passkeys.addDialog.password')).not.toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'passkeys.addDialog.submit' }));
    const password = await dialog.findByLabelText('passkeys.addDialog.password');
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toHaveAccessibleDescription(expect.stringContaining('Bitte bestätige dein Passwort.'));
  });

  it.each([
    [new DOMException('x', 'InvalidStateError'), 'alert', 'passkeys.errors.exists'],
    [new DOMException('x', 'NotAllowedError'), 'status', 'passkeys.errors.cancelled'],
    [new DOMException('x', 'SecurityError'), 'alert', 'passkeys.errors.insecure'],
  ])('maps browser errors: %s', async (error, role, message) => {
    create.mockRejectedValueOnce(error);
    renderSettings(setup());
    fireEvent.click(await screen.findByRole('button', { name: 'passkeys.add' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'passkeys.addDialog.submit' }));
    expect(await dialog.findByRole(role)).toHaveTextContent(message);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('reports a passkey that is already registered', async () => {
    const api = setup();
    api.addPasskey(1, { credentialId: 'bmV3', name: 'Alt' });
    renderSettings(api);
    fireEvent.click(await screen.findByRole('button', { name: 'passkeys.add' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: 'passkeys.addDialog.submit' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('passkeys.errors.duplicate');
    // The existing passkey is excluded in the options.
    const publicKey = create.mock.calls[0][0].publicKey as PublicKeyCredentialCreationOptions;
    expect(publicKey.excludeCredentials).toHaveLength(1);
  });

  it('renames a passkey', async () => {
    const api = setup();
    api.addPasskey(1, { name: 'Alt' });
    renderSettings(api);
    fireEvent.click(await screen.findByRole('button', { name: 'passkeys.renameLabel Alt' }));
    const dialog = within(await screen.findByRole('dialog'));
    const field = dialog.getByLabelText('passkeys.renameDialog.name');
    fireEvent.change(field, { target: { value: '  ' } });
    fireEvent.click(dialog.getByRole('button', { name: 'common.save' }));
    expect(field).toHaveAccessibleDescription('passkeys.renameDialog.nameRequired');
    fireEvent.change(field, { target: { value: 'Handy' } });
    fireEvent.click(dialog.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.passkeys[0].name).toBe('Handy');
    expect(screen.getByText('Handy')).toBeInTheDocument();
  });

  it('removes a passkey after confirmation and signals the remaining list', async () => {
    const api = setup();
    api.addPasskey(1, { name: 'Alt', credentialId: 'YWx0' });
    api.addPasskey(1, { name: 'Neu', credentialId: 'bmV1' });
    renderSettings(api);
    fireEvent.click(await screen.findByRole('button', { name: 'passkeys.deleteLabel Alt' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText('passkeys.deleteDialog.description')).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'passkeys.delete' }));
    await waitFor(() => expect(api.passkeys.map((p) => p.name)).toEqual(['Neu']));
    await waitFor(() => expect(screen.queryByText('Alt')).not.toBeInTheDocument());
    expect(PKC.signalAllAcceptedCredentials).toHaveBeenCalledWith({
      rpId: 'localhost', userId: 'handle-1', allAcceptedCredentialIds: ['bmV1'],
    });
  });

  it('updates name and e-mail in the password manager after a profile change', async () => {
    const api = setup();
    api.addPasskey(1, { name: 'Alt' });
    renderSettings(api);
    await screen.findByText('Alt');
    fireEvent.change(screen.getByLabelText('profile.account.name'), { target: { value: 'Alex Muster' } });
    fireEvent.click(screen.getByRole('button', { name: 'profile.account.save' }));
    await waitFor(() => expect(PKC.signalCurrentUserDetails).toHaveBeenCalledWith({
      rpId: 'localhost', userId: 'handle-1', name: 'alex@example.org', displayName: 'Alex Muster',
    }));
  });
});

describe('Users tab (admin) → passkeys', () => {
  it('shows the passkey count and removes all passkeys of a person', async () => {
    const api = setup([
      { name: 'Ada', role: 'admin', email: 'ada@example.org' },
      { name: 'Bea', email: 'bea@example.org' },
    ]);
    api.addPasskey(2, { name: 'A' });
    api.addPasskey(2, { name: 'B' });
    renderSettings(api, '/settings/users');
    const list = await screen.findByRole('list', { name: 'users.listLabel' });
    const bea = within(list).getAllByRole('listitem').find((item) => item.textContent?.includes('Bea'))!;
    expect(bea).toHaveTextContent('passkeys.admin.count 2');

    const trigger = within(bea).getByRole('button', { name: 'users.actions Bea' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'passkeys.admin.remove' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText('passkeys.admin.removeTitle Bea')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(confirm.getByRole('button', { name: 'passkeys.admin.remove' }));
    });
    await waitFor(() => expect(api.passkeys).toHaveLength(0));
    expect(toast.success).toHaveBeenCalledWith('passkeys.admin.removed Bea 2');
    await waitFor(() => expect(bea).toHaveTextContent('passkeys.admin.count 0'));

    // Without passkeys there is no removal action.
    fireEvent.keyDown(within(bea).getByRole('button', { name: 'users.actions Bea' }), { key: 'Enter' });
    expect(within(screen.getByRole('menu')).queryByRole('menuitem', { name: 'passkeys.admin.remove' })).toBeNull();
  });
});
