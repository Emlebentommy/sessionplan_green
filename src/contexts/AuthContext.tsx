/**
 * AuthContext — who is logged in, plus the public start-up state (setup
 * flag, registration mode, branding).
 *
 * The AuthProvider loads `GET /api/auth/state` once and then keeps the
 * module-level pieces in step: the CSRF token of the API client, the
 * prefs store (`hydratePrefs`) and the app name used in page titles. It also
 * registers the API client's handlers: a 401 outside `/auth/` drops the user
 * (RequireAuth then redirects to the login page, which explains that the
 * login expired); a 403 `csrf` re-reads the state to pick up a fresh token.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as authApi from '@/lib/api/auth';
import * as passkeysApi from '@/lib/api/passkeys';
import { ApiError, setCsrfRejectedHandler, setCsrfToken, setUnauthenticatedHandler } from '@/lib/api/client';
import type { AuthSession, AuthState, Branding, McpAuthState, PasskeyAuthState, Registration, ServerFeatures, ServerLimits, User } from '@/lib/api/types';
import type { AuthenticationResponseJSON } from '@/lib/webauthn';
import { flushPrefs, hydratePrefs, resetPrefs } from '@/lib/userPrefsStore';
import { setAppName } from '@/lib/metaConfig';

export type AuthStatus = 'loading' | 'ready' | 'error';

/** Why the user is null after having been logged in during this page visit. */
export type SignOutReason = 'logout' | 'expired' | null;

export const DEFAULT_BRANDING: Branding = {
  appName: 'Sessionplan',
  logoDataUrl: null,
  accentColor: null,
  loginMessage: '',
  fontFamily: null,
};

export const DEFAULT_REGISTRATION: Registration = { mode: 'invite', allowedDomains: [] };

/** Limits until the server named its own (or when it is too old to name them): no uploads. */
export const DEFAULT_LIMITS: ServerLimits = { attachmentMaxBytes: 0 };

/** Passkeys until the server says otherwise (older servers: off). */
export const DEFAULT_PASSKEYS: PasskeyAuthState = { enabled: false };

/** AI connection (MCP) until the server says otherwise (older servers: off). */
export const DEFAULT_MCP: McpAuthState = { enabled: false };

/** Optional server features until the server names them (older servers: none). */
export const DEFAULT_FEATURES: ServerFeatures = {};

export interface AuthContextValue {
  /** `loading` until the first `/api/auth/state` answer; `error` if that failed (see {@link refresh}). */
  status: AuthStatus;
  /** The error of the failed start-up request while `status === 'error'`. */
  error: ApiError | null;
  user: User | null;
  branding: Branding;
  registration: Registration;
  /** No account exists yet: `/setup` creates the first admin. */
  setupRequired: boolean;
  /** Setup needs the server's `SP_SETUP_TOKEN`. */
  setupTokenRequired: boolean;
  /** Server limits (largest upload; 0 = uploads off). */
  limits: ServerLimits;
  /** Passkey login is available on this server. */
  passkeys: PasskeyAuthState;
  /** The AI connection (MCP, OAuth, personal tokens) is available on this server. */
  mcp: McpAuthState;
  /** Optional features of this server (e.g. `history`: activity log and saved versions). */
  features: ServerFeatures;
  /** `expired` after a 401 (login ended elsewhere or timed out), `logout` after {@link logout}. */
  signOutReason: SignOutReason;
  /** Logs in and loads the person's state. Rejects with the ApiError (401 wrong data, 429 …). */
  login(email: string, password: string): Promise<User>;
  /** Logs in with a passkey response (`navigator.credentials.get`). Rejects with the ApiError (401 + `body.passkey`). */
  loginWithPasskey(credential: AuthenticationResponseJSON): Promise<User>;
  /** Sends pending prefs, ends the login and forgets user and prefs. Rejects on network errors. */
  logout(): Promise<void>;
  /** Creates an account (invite or open registration) and logs it in. */
  register(input: authApi.RegisterInput): Promise<User>;
  /** Creates the first admin account and logs it in. */
  setup(input: authApi.SetupInput): Promise<User>;
  /** Sets a new password via reset link and logs the person in. */
  resetPassword(token: string, password: string): Promise<User>;
  /** Re-reads `/api/auth/state`. Rejects if that fails; the current state stays. */
  refresh(): Promise<void>;
  /** Replace the user after a profile change (`PATCH /api/me`). */
  setUser(user: User): void;
  /** Replace the branding after an admin change (also updates page titles). */
  setBranding(branding: Branding): void;
  /** Replace the registration settings after an admin change. */
  setRegistration(registration: Registration): void;
}

interface AuthData {
  status: AuthStatus;
  error: ApiError | null;
  user: User | null;
  branding: Branding;
  registration: Registration;
  setupRequired: boolean;
  setupTokenRequired: boolean;
  limits: ServerLimits;
  passkeys: PasskeyAuthState;
  mcp: McpAuthState;
  features: ServerFeatures;
  signOutReason: SignOutReason;
}

const LOADING: AuthData = {
  status: 'loading',
  error: null,
  user: null,
  branding: DEFAULT_BRANDING,
  registration: DEFAULT_REGISTRATION,
  setupRequired: false,
  setupTokenRequired: false,
  limits: DEFAULT_LIMITS,
  passkeys: DEFAULT_PASSKEYS,
  mcp: DEFAULT_MCP,
  features: DEFAULT_FEATURES,
  signOutReason: null,
};

const AuthContext = createContext<AuthContextValue | null>(null);

/** Pushes a server state into the module-level stores (CSRF token, prefs, app name). */
const applyToModules = (state: AuthState): void => {
  setCsrfToken(state.user ? state.csrfToken : null);
  hydratePrefs(state.user ? (state.prefs ?? { v: 1 }) : null);
  setAppName(state.branding.appName);
};

const toData = (state: AuthState, signOutReason: SignOutReason): AuthData => ({
  status: 'ready',
  error: null,
  user: state.user,
  branding: state.branding,
  registration: state.registration,
  setupRequired: state.setupRequired,
  setupTokenRequired: state.setupTokenRequired,
  limits: state.limits ?? DEFAULT_LIMITS,
  passkeys: state.passkeys ?? DEFAULT_PASSKEYS,
  mcp: state.mcp ?? DEFAULT_MCP,
  features: state.features ?? DEFAULT_FEATURES,
  signOutReason,
});

const asApiError = (error: unknown): ApiError =>
  error instanceof ApiError
    ? error
    : new ApiError({ status: 0, code: 'network', message: error instanceof Error ? error.message : String(error) });

export interface AuthProviderProps {
  children: ReactNode;
  /**
   * Skip the initial request and start from this state (tests, or a state
   * that is already known). The module stores are updated before the first
   * render of the children.
   */
  initialState?: AuthState;
}

export function AuthProvider({ children, initialState }: AuthProviderProps) {
  const [data, setData] = useState<AuthData>(() => {
    if (!initialState) return LOADING;
    applyToModules(initialState);
    return toData(initialState, null);
  });
  const dataRef = useRef(data);
  dataRef.current = data;

  const applyState = useCallback((state: AuthState, signOutReason: SignOutReason = null) => {
    applyToModules(state);
    setData(toData(state, signOutReason));
  }, []);

  const refresh = useCallback(async () => {
    const state = await authApi.getAuthState({ retries: 1 });
    applyState(state, state.user ? null : dataRef.current.signOutReason);
  }, [applyState]);

  const loadInitial = useCallback(async (isCancelled: () => boolean = () => false) => {
    try {
      const state = await authApi.getAuthState({ retries: 2 });
      if (!isCancelled()) applyState(state);
    } catch (error) {
      if (isCancelled()) return;
      hydratePrefs(null);
      setData((current) => ({ ...current, status: 'error', error: asApiError(error) }));
    }
  }, [applyState]);

  // `initialState` is only read on mount.
  const startedWithStateRef = useRef(initialState !== undefined);
  useEffect(() => {
    if (startedWithStateRef.current) return;
    let cancelled = false;
    void loadInitial(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadInitial]);

  // A failed start retries by itself once the browser is back online.
  useEffect(() => {
    if (data.status !== 'error') return;
    const retry = () => void loadInitial();
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [data.status, loadInitial]);

  useEffect(() => {
    const unregisterUnauthenticated = setUnauthenticatedHandler(() => {
      if (!dataRef.current.user) return;
      setCsrfToken(null);
      hydratePrefs(null);
      setData((current) => ({ ...current, user: null, signOutReason: 'expired' }));
    });
    const unregisterCsrf = setCsrfRejectedHandler(() => {
      refresh().catch(() => {
        // Still unreachable: the caller's own error handling applies.
      });
    });
    return () => {
      unregisterUnauthenticated();
      unregisterCsrf();
    };
  }, [refresh]);

  /** After login/registration/setup/reset: adopt the token, then load the full state (incl. prefs). */
  const completeLogin = useCallback(async (session: AuthSession): Promise<User> => {
    setCsrfToken(session.csrfToken);
    try {
      const state = await authApi.getAuthState({ retries: 1 });
      if (state.user) {
        applyState(state);
        return state.user;
      }
    } catch {
      // Logged in, but the state could not be read: continue without server prefs.
    }
    hydratePrefs(null);
    setData((current) => ({
      ...current,
      status: 'ready',
      error: null,
      user: session.user,
      setupRequired: false,
      signOutReason: null,
    }));
    return session.user;
  }, [applyState]);

  const login = useCallback(
    async (email: string, password: string) => completeLogin(await authApi.login({ email, password })),
    [completeLogin],
  );
  const loginWithPasskey = useCallback(
    async (credential: AuthenticationResponseJSON) => completeLogin(await passkeysApi.passkeyLogin(credential)),
    [completeLogin],
  );
  const register = useCallback(
    async (input: authApi.RegisterInput) => completeLogin(await authApi.register(input)),
    [completeLogin],
  );
  const setup = useCallback(
    async (input: authApi.SetupInput) => completeLogin(await authApi.setupFirstAdmin(input)),
    [completeLogin],
  );
  const resetPassword = useCallback(
    async (token: string, password: string) => completeLogin(await authApi.resetPassword({ token, password })),
    [completeLogin],
  );

  const logout = useCallback(async () => {
    await flushPrefs().catch(() => {
      // Unsaved prefs are not worth blocking the logout.
    });
    try {
      await authApi.logout();
    } catch (error) {
      // 401: the login had already ended – that is the goal anyway.
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    setCsrfToken(null);
    resetPrefs();
    setData((current) => ({ ...current, user: null, signOutReason: 'logout' }));
  }, []);

  const setUser = useCallback((user: User) => {
    setData((current) => ({ ...current, user }));
  }, []);

  const setBranding = useCallback((branding: Branding) => {
    setAppName(branding.appName);
    setData((current) => ({ ...current, branding }));
  }, []);

  const setRegistration = useCallback((registration: Registration) => {
    setData((current) => ({ ...current, registration }));
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    ...data,
    login,
    loginWithPasskey,
    logout,
    register,
    setup,
    resetPassword,
    refresh,
    setUser,
    setBranding,
    setRegistration,
  }), [data, login, loginWithPasskey, logout, register, setup, resetPassword, refresh, setUser, setBranding, setRegistration]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** The auth state and actions. Throws outside an {@link AuthProvider}. */
export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}

/** Like {@link useAuth}, but null outside an AuthProvider (components that also render standalone). */
export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}

/** Admin branding; the defaults outside an AuthProvider or before the state has loaded. */
export function useBranding(): Branding {
  return useContext(AuthContext)?.branding ?? DEFAULT_BRANDING;
}
