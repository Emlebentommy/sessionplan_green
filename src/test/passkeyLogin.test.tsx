import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { AuthProvider } from '@/contexts/AuthContext';
import { RequireAuth } from '@/components/auth/RequireAuth';
import LoginPage from '@/pages/LoginPage';
import { setCsrfToken } from '@/lib/api/client';
import { resetPrefs } from '@/lib/userPrefsStore';
import { base64urlToBuffer } from '@/lib/webauthn';
import { AUTOFILL_MAX_ERROR_RESTARTS } from '@/hooks/usePasskeyAutofill';
import { createFakeApi, type FakeApi } from './fake-api';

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

interface PendingGet {
  options: CredentialRequestOptions;
  resolve(credential: unknown): void;
  reject(error: unknown): void;
}

let pending: PendingGet[] = [];
let credentials: { get: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };
let PKC: Record<string, ReturnType<typeof vi.fn>>;

/** A fake credential as `navigator.credentials.get()` returns it. */
const assertion = (credentialId: string, userHandle: string) => ({
  id: credentialId,
  rawId: base64urlToBuffer(credentialId),
  type: 'public-key',
  authenticatorAttachment: 'platform',
  response: {
    clientDataJSON: new Uint8Array([1]).buffer,
    authenticatorData: new Uint8Array([2]).buffer,
    signature: new Uint8Array([3]).buffer,
    userHandle: base64urlToBuffer(userHandle),
  },
  getClientExtensionResults: () => ({}),
});

const installBrowser = ({ conditional = true, supported = true } = {}) => {
  pending = [];
  credentials = {
    get: vi.fn((options: CredentialRequestOptions) => new Promise((resolve, reject) => {
      const entry = { options, resolve, reject };
      pending.push(entry);
      options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })),
    create: vi.fn(),
  };
  PKC = {
    isConditionalMediationAvailable: vi.fn(async () => conditional),
    signalUnknownCredential: vi.fn(async () => undefined),
    signalAllAcceptedCredentials: vi.fn(async () => undefined),
  };
  if (supported) vi.stubGlobal('PublicKeyCredential', Object.assign(function PublicKeyCredential() {}, PKC));
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: credentials });
};

const setup = (passkeysEnabled = true) => {
  const api = createFakeApi({ users: [{ name: 'Alex', email: 'alex@example.org', password: 'richtiges-passwort' }], passkeysEnabled });
  api.addPasskey(1, { credentialId: 'Y3JlZA', name: 'Laptop' });
  api.install();
  return api;
};

const renderLogin = (api: FakeApi) => {
  const router = createMemoryRouter([
    { path: '/login', element: <LoginPage /> },
    { element: <RequireAuth />, children: [{ path: '/', element: <Probe /> }] },
  ], { initialEntries: ['/login'] });
  return render(
    <AuthProvider initialState={api.authState()}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
};

const flush = () => act(async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
});

const conditionalRequests = () => pending.filter((entry) => entry.options.mediation === 'conditional');

beforeEach(() => {
  installBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: undefined });
  setCsrfToken(null);
  resetPrefs();
});

describe('LoginPage with passkeys', () => {
  it('hides passkeys when the server or the browser does not support them', async () => {
    const off = setup(false);
    const { unmount } = renderLogin(off);
    await flush();
    expect(screen.queryByRole('button', { name: 'login.passkey.button' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('fields.email')).toHaveAttribute('autocomplete', 'email');
    expect(credentials.get).not.toHaveBeenCalled();
    unmount();

    vi.unstubAllGlobals();
    installBrowser({ supported: false });
    renderLogin(setup(true));
    await flush();
    expect(screen.queryByRole('button', { name: 'login.passkey.button' })).not.toBeInTheDocument();
  });

  it('logs in with the button (modal request) and redirects', async () => {
    installBrowser({ conditional: false });
    const api = setup();
    renderLogin(api);
    expect(screen.getByLabelText('fields.email')).toHaveAttribute('autocomplete', 'username webauthn');

    fireEvent.click(screen.getByRole('button', { name: 'login.passkey.button' }));
    await waitFor(() => expect(credentials.get).toHaveBeenCalledTimes(1));
    const [{ options }] = pending;
    expect(options.mediation).toBeUndefined();
    expect(options.publicKey?.rpId).toBe('localhost');
    expect(options.publicKey?.userVerification).toBe('required');
    expect(options.publicKey?.challenge).toBeInstanceOf(ArrayBuffer);
    // aria-disabled, not disabled: a disabled button would drop the keyboard focus to <body>.
    const busyButton = screen.getByRole('button', { name: 'login.passkey.busy' });
    expect(busyButton).toHaveAttribute('aria-disabled', 'true');
    expect(busyButton).toBeEnabled();
    fireEvent.click(busyButton);
    expect(credentials.get).toHaveBeenCalledTimes(1);

    await act(async () => pending[0].resolve(assertion('Y3JlZA', 'handle-1')));
    expect(await screen.findByText('AT /')).toBeInTheDocument();
    const body = api.requestsTo('POST', '/auth/passkey/login')[0].body as { credential: Record<string, unknown> };
    expect(body.credential).toMatchObject({
      id: 'Y3JlZA',
      rawId: 'Y3JlZA',
      type: 'public-key',
      response: { clientDataJSON: 'AQ', authenticatorData: 'Ag', signature: 'Aw', userHandle: 'handle-1' },
    });
    // The password manager gets the complete list after the login.
    await waitFor(() => expect(PKC.signalAllAcceptedCredentials).toHaveBeenCalledWith({
      rpId: 'localhost', userId: 'handle-1', allAcceptedCredentialIds: ['Y3JlZA'],
    }));
  });

  it('shows a quiet hint when the person cancels', async () => {
    installBrowser({ conditional: false });
    renderLogin(setup());
    fireEvent.click(screen.getByRole('button', { name: 'login.passkey.button' }));
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0].reject(new DOMException('cancelled', 'NotAllowedError')));
    expect(await screen.findByRole('status')).toHaveTextContent('login.passkey.cancelled');
    expect(screen.getByRole('button', { name: 'login.passkey.button' })).toBeEnabled();
  });

  it('keeps the keyboard focus on the passkey button while busy and after cancelling', async () => {
    installBrowser({ conditional: false });
    renderLogin(setup());
    const button = screen.getByRole('button', { name: 'login.passkey.button' });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'login.passkey.busy' })).toHaveFocus();
    // The browser's passkey dialog may take the focus away.
    button.blur();
    await act(async () => pending[0].reject(new DOMException('cancelled', 'NotAllowedError')));
    await waitFor(() => expect(screen.getByRole('button', { name: 'login.passkey.button' })).toHaveFocus());
    expect(screen.getByRole('button', { name: 'login.passkey.button' })).not.toHaveAttribute('aria-disabled');
  });

  it('reports unknown passkeys and tells the password manager', async () => {
    installBrowser({ conditional: false });
    const api = setup();
    renderLogin(api);
    fireEvent.click(screen.getByRole('button', { name: 'login.passkey.button' }));
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0].resolve(assertion('b3RoZXI', 'handle-1')));
    expect(await screen.findByRole('alert')).toHaveTextContent('login.passkey.unknown');
    expect(PKC.signalUnknownCredential).toHaveBeenCalledWith({ rpId: 'localhost', credentialId: 'b3RoZXI' });
    expect(api.currentUserId).toBeNull();
  });

  it('reports rejected passkeys (e.g. deactivated account)', async () => {
    installBrowser({ conditional: false });
    const api = setup();
    api.users.get(1)!.isActive = false;
    renderLogin(api);
    fireEvent.click(screen.getByRole('button', { name: 'login.passkey.button' }));
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0].resolve(assertion('Y3JlZA', 'handle-1')));
    expect(await screen.findByRole('alert')).toHaveTextContent('login.passkey.failed');
    expect(PKC.signalUnknownCredential).not.toHaveBeenCalled();
  });

  it('offers passkeys in the e-mail field (conditional mediation) and logs in', async () => {
    const api = setup();
    renderLogin(api);
    await waitFor(() => expect(conditionalRequests()).toHaveLength(1));
    expect(api.requestsTo('POST', '/auth/passkey/options')).toHaveLength(1);
    await act(async () => conditionalRequests()[0].resolve(assertion('Y3JlZA', 'handle-1')));
    expect(await screen.findByText('AT /')).toBeInTheDocument();
  });

  it('aborts the conditional request before the button request and restarts it after a failure', async () => {
    renderLogin(setup());
    await waitFor(() => expect(conditionalRequests()).toHaveLength(1));
    const first = conditionalRequests()[0];

    fireEvent.click(screen.getByRole('button', { name: 'login.passkey.button' }));
    await waitFor(() => expect(pending.filter((entry) => !entry.options.mediation)).toHaveLength(1));
    expect(first.options.signal?.aborted).toBe(true);
    const modal = pending.find((entry) => !entry.options.mediation)!;
    await act(async () => modal.reject(new DOMException('cancelled', 'NotAllowedError')));

    await waitFor(() => expect(conditionalRequests()).toHaveLength(2));
    expect(conditionalRequests()[1].options.signal?.aborted).toBe(false);
  });

  it('aborts the conditional request for the password login and on unmount', async () => {
    const api = setup();
    const { unmount } = renderLogin(api);
    await waitFor(() => expect(conditionalRequests()).toHaveLength(1));
    fireEvent.change(screen.getByLabelText('fields.email'), { target: { value: 'alex@example.org' } });
    fireEvent.change(screen.getByLabelText('fields.password'), { target: { value: 'falsches-passwort' } });
    fireEvent.click(screen.getByRole('button', { name: 'login.submit' }));
    expect(conditionalRequests()[0].options.signal?.aborted).toBe(true);
    expect(await screen.findByRole('alert')).toHaveTextContent('login.invalidCredentials');
    // A failed password login starts a new conditional request.
    await waitFor(() => expect(conditionalRequests()).toHaveLength(2));
    unmount();
    expect(conditionalRequests()[1].options.signal?.aborted).toBe(true);
  });

  it('shows an error after a rejected autofill login and retries a limited number of times', async () => {
    const api = setup();
    renderLogin(api);
    for (let i = 0; i <= AUTOFILL_MAX_ERROR_RESTARTS; i += 1) {
      await waitFor(() => expect(conditionalRequests()).toHaveLength(i + 1));
      await act(async () => conditionalRequests()[i].resolve(assertion('b3RoZXI', 'handle-1')));
      expect(await screen.findByRole('alert')).toHaveTextContent('login.passkey.unknown');
    }
    await flush();
    expect(conditionalRequests()).toHaveLength(AUTOFILL_MAX_ERROR_RESTARTS + 1);
  });

  it('stays quiet when the conditional request fails in the browser', async () => {
    renderLogin(setup());
    await waitFor(() => expect(conditionalRequests()).toHaveLength(1));
    await act(async () => conditionalRequests()[0].reject(new DOMException('nope', 'NotAllowedError')));
    await flush();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(conditionalRequests()).toHaveLength(1);
  });

  it('renews the conditional request before the challenge expires', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const api = setup();
      renderLogin(api);
      await waitFor(() => expect(conditionalRequests()).toHaveLength(1));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8 * 60_000 + 10);
      });
      await waitFor(() => expect(conditionalRequests()).toHaveLength(2));
      expect(conditionalRequests()[0].options.signal?.aborted).toBe(true);
      expect(api.requestsTo('POST', '/auth/passkey/options')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
