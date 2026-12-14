/**
 * Bootstrap and authentication endpoints (`/api/auth/*`). These functions only
 * talk to the server; keeping the CSRF token, the user and the prefs store in
 * step is the AuthProvider's job (`src/contexts/AuthContext.tsx`), so UI code
 * should call `useAuth().login(…)` etc. instead of these directly.
 */
import { apiFetch, type ApiFetchOptions } from './client';
import type { AuthSession, AuthState, InviteInfo, ResetInfo } from './types';

type RequestOptions = Pick<ApiFetchOptions, 'signal' | 'retries'>;

export interface SetupInput {
  name: string;
  email: string;
  password: string;
  /** Required when `AuthState.setupTokenRequired` is true. */
  setupToken?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
  /** Token from `/register?invite=<token>`; without it only open registration works. */
  inviteToken?: string;
}

export interface ResetPasswordInput {
  token: string;
  password: string;
}

/** `GET /api/auth/state` – start-up state (setup flag, registration, branding, user, CSRF token, prefs). */
export const getAuthState = (options: RequestOptions = {}): Promise<AuthState> =>
  apiFetch<AuthState>('/auth/state', options);

/** `POST /api/auth/setup` – creates the first admin account and logs it in. 409 `setup_done` afterwards. */
export const setupFirstAdmin = (input: SetupInput): Promise<AuthSession> =>
  apiFetch<AuthSession>('/auth/setup', { method: 'POST', body: input });

/** `POST /api/auth/login` – wrong credentials give 401 `unauthenticated`, too many attempts 429. */
export const login = (input: LoginInput): Promise<AuthSession> =>
  apiFetch<AuthSession>('/auth/login', { method: 'POST', body: input });

/** `POST /api/auth/logout` – ends the current login. */
export const logout = async (): Promise<void> => {
  await apiFetch<{ ok: true }>('/auth/logout', { method: 'POST' });
};

/** `POST /api/auth/register` – creates an account (invite or open registration) and logs it in. */
export const register = (input: RegisterInput): Promise<AuthSession> =>
  apiFetch<AuthSession>('/auth/register', { method: 'POST', body: input });

/** `GET /api/auth/invite/{token}` – validity, required e-mail and role of an invitation. */
export const getInviteInfo = (token: string, options: RequestOptions = {}): Promise<InviteInfo> =>
  apiFetch<InviteInfo>(`/auth/invite/${encodeURIComponent(token)}`, options);

/** `GET /api/auth/reset/{token}` – validity and e-mail of a password-reset link. */
export const getResetInfo = (token: string, options: RequestOptions = {}): Promise<ResetInfo> =>
  apiFetch<ResetInfo>(`/auth/reset/${encodeURIComponent(token)}`, options);

/** `POST /api/auth/reset` – sets a new password via reset link and logs the person in. */
export const resetPassword = (input: ResetPasswordInput): Promise<AuthSession> =>
  apiFetch<AuthSession>('/auth/reset', { method: 'POST', body: input });
