/**
 * `/oauth/authorize` – the consent page of the AI connection – against the
 * fake API: what it shows for verified, unverified and loopback clients, the
 * scope choice, Allow / Deny with the redirect back to the app (code or
 * error, `state`, `iss`), the error states (unknown app, unregistered
 * redirect, faulty request with "Zurück zu <host>", app metadata unavailable,
 * MCP off, no request) and the round trip through the login page that keeps
 * the full query. Texts are the real German strings, so missing keys fail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import deAi from '../../public/locales/de/ai.json';
import deApp from '../../public/locales/de/app.json';
import deAuth from '../../public/locales/de/auth.json';
import deAccount from '../../public/locales/de/account.json';
import { AuthProvider } from '@/contexts/AuthContext';
import { RequireAuth } from '@/components/auth/RequireAuth';
import LoginPage from '@/pages/LoginPage';
import OAuthAuthorizePage from '@/pages/OAuthAuthorizePage';
import { ApiError, setCsrfToken } from '@/lib/api/client';
import { consentProblemOf, isSafeRedirect } from '@/lib/api/mcp';
import { navigateToExternalUrl } from '@/lib/externalNavigation';
import { resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi } from './fake-api';

vi.mock('@/lib/externalNavigation', () => ({ navigateToExternalUrl: vi.fn() }));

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
  resources: { de: { ai: deAi, app: deApp, auth: deAuth, account: deAccount } },
  interpolation: { escapeValue: false },
});

const ISSUER = 'https://plan.example.org';
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

const authorizeQuery = (overrides: Record<string, string | null> = {}): string => {
  const params: Record<string, string | null> = {
    response_type: 'code',
    client_id: CLAUDE,
    redirect_uri: CLAUDE_CALLBACK,
    state: 'st-123',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    scope: 'sessions:read sessions:write',
    resource: `${ISSUER}/api/mcp`,
    ...overrides,
  };
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== null) search.append(key, value);
  return search.toString();
};

const setup = ({ loggedIn = true, mcpEnabled = true } = {}) => {
  const api = createFakeApi({
    users: [{ id: 1, name: 'Tom', email: 'tom@example.org', password: 'richtiges-passwort' }],
    mcpEnabled,
  });
  api.mcpServerUrl = `${ISSUER}/api/mcp`;
  api.addOAuthClient({ clientId: CLAUDE, name: 'Claude', registration: 'cimd', verifiedLabel: 'Claude (Anthropic)', redirectUris: [CLAUDE_CALLBACK] });
  api.addOAuthClient({ clientId: 'dcr_abcdefghijklmnopqrstuvwx', name: 'Mein Skript', registration: 'dcr', redirectUris: ['http://127.0.0.1/callback'] });
  if (loggedIn) setCsrfToken(api.loginAs(1));
  // Keep the raw URLs the page requests (the server parses the query itself).
  const fetchSpy = vi.fn(api.fetch);
  vi.stubGlobal('fetch', fetchSpy);
  return { api, fetchSpy };
};

function Probe() {
  const location = useLocation();
  return <p>{`AT ${location.pathname}${location.search}`}</p>;
}

const renderAuthorize = (api: FakeApi, query: string) => {
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '/', element: <Probe /> },
      { path: '/settings/:tab?', element: <Probe /> },
      { element: <RequireAuth />, children: [{ path: '/oauth/authorize', element: <OAuthAuthorizePage /> }] },
    ],
    { initialEntries: [`/oauth/authorize${query ? `?${query}` : ''}`] },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider initialState={api.authState()}>
        <RouterProvider router={router} />
      </AuthProvider>
    </I18nextProvider>,
  );
  return router;
};

const navigate = vi.mocked(navigateToExternalUrl);
const redirectedTo = () => new URL(navigate.mock.calls.at(-1)![0]);

beforeEach(() => {
  navigate.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

describe('OAuthAuthorizePage consent', () => {
  it('shows a verified app and sends the browser back with a code after "Erlauben"', async () => {
    const { api, fetchSpy } = setup();
    const query = authorizeQuery();
    renderAuthorize(api, query);

    expect(await screen.findByRole('heading', { name: 'Zugriff auf Sessionplan erlauben?' })).toBeInTheDocument();
    expect(await screen.findByText('Claude (Anthropic)')).toBeInTheDocument();
    expect(screen.getByText(/möchte auf dein Sessionplan-Konto zugreifen/)).toBeInTheDocument();
    expect(screen.getByText('Verifiziert')).toBeInTheDocument();
    expect(screen.getAllByText('claude.ai').length).toBeGreaterThan(0);
    expect(screen.getByText('Angemeldet als Tom (tom@example.org)')).toBeInTheDocument();
    expect(screen.getByText(CLAUDE_CALLBACK)).toBeInTheDocument();
    expect(screen.queryByText(/kennt diese App nicht/)).toBeNull();
    expect(screen.queryByText(/Programm auf deinem Gerät/)).toBeNull();
    // The raw query goes to the server unchanged.
    expect(fetchSpy.mock.calls[0][0]).toBe(`/api/oauth/consent?${query}`);

    const write = screen.getByRole('radio', { name: /^Sessions lesen, anlegen und bearbeiten/ });
    expect(write).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(api.requestsTo('POST', '/oauth/consent')[0].body).toEqual({
      query,
      decision: 'allow',
      scopes: ['sessions:read', 'sessions:write'],
    });
    const target = redirectedTo();
    expect(`${target.origin}${target.pathname}`).toBe(CLAUDE_CALLBACK);
    expect(target.searchParams.get('code')).toBe(api.oauthCodes[0].code);
    expect(target.searchParams.get('state')).toBe('st-123');
    expect(target.searchParams.get('iss')).toBe(ISSUER);
    expect(api.oauthCodes[0].scopes).toEqual(['sessions:read', 'sessions:write']);
    expect(screen.getByRole('status')).toHaveTextContent('Du wirst zu claude.ai weitergeleitet …');
    expect(screen.getByRole('button', { name: 'Erlauben' })).toBeDisabled();
  });

  it('grants only reading when the person narrows the access', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery());

    fireEvent.click(await screen.findByRole('radio', { name: /^Sessions lesen Deine eigenen/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));

    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(api.requestsTo('POST', '/oauth/consent')[0].body).toMatchObject({ scopes: ['sessions:read'] });
    expect(api.oauthCodes[0].scopes).toEqual(['sessions:read']);
  });

  it('offers no choice when the app only asks to read', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery({ scope: 'sessions:read' }));

    expect(await screen.findByText('Sessions lesen')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(api.oauthCodes[0].scopes).toEqual(['sessions:read']);
  });

  it('sends access_denied back to the app after "Abbrechen"', async () => {
    const { api } = setup();
    const query = authorizeQuery();
    renderAuthorize(api, query);

    fireEvent.click(await screen.findByRole('button', { name: 'Abbrechen' }));

    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(api.requestsTo('POST', '/oauth/consent')[0].body).toEqual({ query, decision: 'deny' });
    const target = redirectedTo();
    expect(target.searchParams.get('error')).toBe('access_denied');
    expect(target.searchParams.get('state')).toBe('st-123');
    expect(target.searchParams.get('iss')).toBe(ISSUER);
    expect(target.searchParams.get('code')).toBeNull();
    expect(api.oauthCodes).toHaveLength(0);
  });

  it('warns about an unverified app that redirects to this device (any port)', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery({ client_id: 'dcr_abcdefghijklmnopqrstuvwx', redirect_uri: 'http://127.0.0.1:53682/callback' }));

    expect(await screen.findByText('Mein Skript')).toBeInTheDocument();
    expect(screen.getByText('Nicht verifiziert')).toBeInTheDocument();
    expect(screen.getByText(/Sessionplan kennt diese App nicht\. Den Namen „Mein Skript“ hat sie selbst angegeben/)).toBeInTheDocument();
    expect(screen.getByText(/Die Weiterleitung geht an ein Programm auf deinem Gerät \(127\.0\.0\.1\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(redirectedTo().host).toBe('127.0.0.1:53682');
  });

  it('says whose sessions an app with write access may change, and in whose name', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery());

    const write = await screen.findByRole('radio', { name: /^Sessions lesen, anlegen und bearbeiten/ });
    expect(write).toHaveAccessibleName(
      expect.stringContaining('deine eigenen und alle Sessions, die du bearbeiten darfst, ändern oder komplett ersetzen – in deinem Namen'),
    );
    expect(write).toHaveAccessibleName(expect.stringContaining('Kein Löschen, kein Teilen.'));
    expect(screen.getByRole('radio', { name: /^Sessions lesen Deine eigenen und mit dir geteilten Sessions ansehen$/ })).toBeInTheDocument();
  });

  it('asks for the password when the login is older than 10 minutes', async () => {
    const { api } = setup();
    api.mcpReauthRequired = true;
    const query = authorizeQuery();
    renderAuthorize(api, query);

    const password = await screen.findByLabelText('Aktuelles Passwort');
    expect(password).toHaveAttribute('autocomplete', 'current-password');
    expect(password).toHaveAccessibleDescription(expect.stringContaining('mehr als 10 Minuten'));

    // Empty: nothing is sent, the field explains and gets the focus.
    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toHaveAccessibleDescription(expect.stringContaining('Bitte gib dein aktuelles Passwort ein.'));
    expect(api.requestsTo('POST', '/oauth/consent')).toHaveLength(0);

    // Wrong: the server's message at the field, no code.
    fireEvent.change(password, { target: { value: 'falsch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));
    await waitFor(() => expect(password).toHaveAccessibleDescription(expect.stringContaining('Das Passwort ist falsch.')));
    expect(api.oauthCodes).toHaveLength(0);
    expect(navigate).not.toHaveBeenCalled();

    // Right (Enter in the field submits "Erlauben").
    fireEvent.change(password, { target: { value: 'richtiges-passwort' } });
    fireEvent.submit(password.closest('form')!);
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(api.requestsTo('POST', '/oauth/consent').at(-1)!.body).toEqual({
      query,
      decision: 'allow',
      scopes: ['sessions:read', 'sessions:write'],
      currentPassword: 'richtiges-passwort',
    });
    expect(redirectedTo().searchParams.get('code')).toBe(api.oauthCodes[0].code);
  });

  it('denies without the password even when the login is old', async () => {
    const { api } = setup();
    api.mcpReauthRequired = true;
    renderAuthorize(api, authorizeQuery());

    await screen.findByLabelText('Aktuelles Passwort');
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    expect(api.requestsTo('POST', '/oauth/consent')[0].body).not.toHaveProperty('currentPassword');
    expect(redirectedTo().searchParams.get('error')).toBe('access_denied');
  });

  it('shows the password field when the login got too old while the page was open', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery());
    await screen.findByText('Claude (Anthropic)');
    expect(screen.queryByLabelText('Aktuelles Passwort')).toBeNull();

    api.mcpReauthRequired = true;
    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));
    const password = await screen.findByLabelText('Aktuelles Passwort');
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toHaveAccessibleDescription(expect.stringContaining('Bitte bestätige dein Passwort.'));
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the page and explains when sending the decision fails', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery());
    await screen.findByText('Claude (Anthropic)');

    api.fail({ method: 'POST', path: '/oauth/consent', network: 'before' });
    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Das hat nicht geklappt. Bitte versuche es noch einmal.');
    expect(navigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
  });
});

describe('OAuthAuthorizePage error states', () => {
  it('switches to the error view when the request turns out to be faulty on sending', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery());
    await screen.findByText('Claude (Anthropic)');

    const back = `${CLAUDE_CALLBACK}?error=invalid_request&state=st-123&iss=${encodeURIComponent(ISSUER)}`;
    api.on('POST', /^\/oauth\/consent$/, () => new Response(
      JSON.stringify({ error: 'oauth_request', message: 'Fehlerhaft.', oauthError: 'invalid_request', redirectTo: back }),
      { status: 422, headers: { 'Content-Type': 'application/json' } },
    ));
    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));

    expect(await screen.findByRole('heading', { name: 'Die Anfrage der App ist fehlerhaft' })).toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zu claude.ai' }));
    expect(navigate).toHaveBeenCalledWith(back);
  });

  it('never redirects for an unknown app', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery({ client_id: 'https://evil.example/client.json' }));

    expect(await screen.findByRole('heading', { name: 'Unbekannte App' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Zurück zu/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Erlauben' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Zur Übersicht' })).toHaveAttribute('href', '/');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('never redirects to an address the app did not register', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery({ redirect_uri: 'https://evil.example/callback' }));

    expect(await screen.findByRole('heading', { name: 'Weiterleitung nicht erlaubt' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Zurück zu/ })).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('lets the person report a faulty request back to the app', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery({ code_challenge_method: 'plain' }));

    expect(await screen.findByRole('heading', { name: 'Die Anfrage der App ist fehlerhaft' })).toBeInTheDocument();
    expect(screen.getByText('Die App hat eine unvollständige oder unsichere Anfrage geschickt.')).toBeInTheDocument();
    // Where the button goes is named, as on the consent page.
    expect(screen.getByText('Über „Zurück zu claude.ai“ erfährt die App, dass ihre Anfrage fehlerhaft war.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Zurück zu claude.ai' }));

    const target = redirectedTo();
    expect(`${target.origin}${target.pathname}`).toBe(CLAUDE_CALLBACK);
    expect(target.searchParams.get('error')).toBe('invalid_request');
    expect(target.searchParams.get('state')).toBe('st-123');
    expect(target.searchParams.get('iss')).toBe(ISSUER);
  });

  it('explains a request for another server', async () => {
    const { api } = setup();
    renderAuthorize(api, authorizeQuery({ resource: 'https://other.example/api/mcp' }));

    expect(await screen.findByText('Die App möchte auf eine andere Adresse zugreifen als auf diesen Sessionplan-Server.')).toBeInTheDocument();
  });

  it('offers another try while the app details cannot be fetched', async () => {
    const { api } = setup();
    api.oauthClients.get(CLAUDE)!.unavailable = true;
    renderAuthorize(api, authorizeQuery());

    expect(await screen.findByRole('heading', { name: 'App gerade nicht erreichbar' })).toBeInTheDocument();
    api.oauthClients.get(CLAUDE)!.unavailable = false;
    fireEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
    expect(await screen.findByText('Claude (Anthropic)')).toBeInTheDocument();
  });

  it('explains that MCP is off without asking the server', async () => {
    const { api } = setup({ mcpEnabled: false });
    renderAuthorize(api, authorizeQuery());

    expect(await screen.findByRole('heading', { name: 'KI-Verbindung nicht verfügbar' })).toBeInTheDocument();
    expect(api.requestsTo('GET', '/oauth/consent')).toHaveLength(0);
  });

  it('explains the page when it is opened without a request', async () => {
    const { api } = setup();
    renderAuthorize(api, '');

    expect(await screen.findByRole('heading', { name: 'Keine Anfrage vorhanden' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Zu den Einstellungen' })).toHaveAttribute('href', '/settings/ai');
    expect(api.requestsTo('GET', '/oauth/consent')).toHaveLength(0);
  });

  it('shows a rate limit with the waiting time', async () => {
    const { api } = setup();
    api.fail({ method: 'GET', path: '/oauth/consent', status: 429, retryAfterSeconds: 120 });
    renderAuthorize(api, authorizeQuery());

    expect(await screen.findByRole('heading', { name: 'Zu viele Versuche' })).toBeInTheDocument();
    expect(screen.getByText('Bitte warte 2 Minuten und versuche es dann noch einmal.')).toBeInTheDocument();
  });
});

describe('OAuthAuthorizePage login round trip', () => {
  it('sends a logged-out person to the login page and back with the full query', async () => {
    const { api, fetchSpy } = setup({ loggedIn: false });
    const query = authorizeQuery();
    const router = renderAuthorize(api, query);

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(new URLSearchParams(router.state.location.search).get('next')).toBe(`/oauth/authorize?${query}`);
    expect(api.requestsTo('GET', '/oauth/consent')).toHaveLength(0);

    fireEvent.change(await screen.findByLabelText(deAuth.fields.email), { target: { value: 'tom@example.org' } });
    fireEvent.change(screen.getByLabelText(deAuth.fields.password), { target: { value: 'richtiges-passwort' } });
    fireEvent.click(screen.getByRole('button', { name: deAuth.login.submit }));

    expect(await screen.findByText('Claude (Anthropic)')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/oauth/authorize');
    expect(router.state.location.search).toBe(`?${query}`);
    const consentCall = fetchSpy.mock.calls.find(([url]) => String(url).startsWith('/api/oauth/consent'));
    expect(consentCall?.[0]).toBe(`/api/oauth/consent?${query}`);

    fireEvent.click(screen.getByRole('button', { name: 'Erlauben' }));
    await waitFor(() => expect(navigate).toHaveBeenCalled());
    expect(api.requestsTo('POST', '/oauth/consent')[0].body).toMatchObject({ query });
  });
});

describe('consent helpers', () => {
  it('only follows https addresses and http to this device', () => {
    expect(isSafeRedirect('https://claude.ai/api/mcp/auth_callback?code=x')).toBe(true);
    expect(isSafeRedirect('http://127.0.0.1:4711/callback')).toBe(true);
    expect(isSafeRedirect('http://localhost/callback')).toBe(true);
    expect(isSafeRedirect('http://[::1]:9/cb')).toBe(true);
    expect(isSafeRedirect('http://example.org/cb')).toBe(false);
    expect(isSafeRedirect('javascript:alert(1)')).toBe(false);
    expect(isSafeRedirect('cursor://callback')).toBe(false);
    expect(isSafeRedirect('/relative')).toBe(false);
    expect(isSafeRedirect(null)).toBe(false);
  });

  it('maps server answers to what the page shows', () => {
    const error = (status: number, body: Record<string, unknown>) =>
      new ApiError({ status, code: 'bad_request', message: 'x', body });
    expect(consentProblemOf(error(400, { error: 'invalid_client' }))).toEqual({ kind: 'invalidClient' });
    expect(consentProblemOf(error(400, { error: 'invalid_redirect_uri' }))).toEqual({ kind: 'invalidRedirect' });
    expect(consentProblemOf(error(400, { error: 'invalid_request' }))).toEqual({ kind: 'badRequest' });
    expect(consentProblemOf(error(503, { error: 'client_metadata_unavailable' }))).toEqual({ kind: 'clientUnavailable' });
    expect(consentProblemOf(error(404, { error: 'not_found' }))).toEqual({ kind: 'disabled' });
    expect(consentProblemOf(error(422, { error: 'oauth_request', oauthError: 'invalid_target', redirectTo: 'javascript:alert(1)' })))
      .toEqual({ kind: 'requestError', oauthError: 'invalid_target', redirectTo: null });
    expect(consentProblemOf(new ApiError({ status: 0, code: 'offline', message: 'x' }))).toEqual({ kind: 'failed', offline: true });
    expect(consentProblemOf(new Error('boom'))).toEqual({ kind: 'failed', offline: false });
  });
});

describe('OAuthAuthorizePage inside a frame', () => {
  it('does not show the consent form when the page is framed', async () => {
    const { api } = setup();
    const top = vi.spyOn(window, 'top', 'get').mockReturnValue({} as Window);
    try {
      renderAuthorize(api, authorizeQuery());
      expect(await screen.findByText(/darf aus Sicherheitsgründen nicht eingebettet/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Erlauben' })).toBeNull();
      expect(api.requestsTo('GET', '/oauth/consent')).toHaveLength(0);
    } finally {
      top.mockRestore();
    }
  });
});
