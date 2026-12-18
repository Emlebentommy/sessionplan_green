/**
 * Own account endpoints (`/api/me*`): profile, password, prefs, library.
 * Prefs are normally written through `src/lib/userPrefsStore.ts` (debounced),
 * not with {@link putPrefs} directly.
 */
import { apiFetch, type ApiFetchOptions } from './client';
import type { User, UserPrefs } from './types';

type RequestOptions = Pick<ApiFetchOptions, 'signal'>;

export interface MeResponse {
  user: User;
  /** Stored prefs, or null if never saved. */
  prefs: UserPrefs | null;
}

export interface ProfilePatch {
  name?: string;
  email?: string;
}

export interface PasswordChangeInput {
  currentPassword: string;
  newPassword: string;
}

/**
 * `GET /api/me/library`. `library` is the JSON object last stored with
 * {@link putLibrary}, or null if the person never saved one. Its shape is
 * defined by the library code (`src/lib/libraryApi.ts`).
 */
export interface LibraryResponse<T extends object> {
  library: T | null;
  updatedAt: string | null;
}

/** `GET /api/me` – the logged-in person and their stored prefs. */
export const getMe = (options: RequestOptions = {}): Promise<MeResponse> =>
  apiFetch<MeResponse>('/me', options);

/** `PATCH /api/me` – changes name and/or e-mail; a taken e-mail gives 422 `fields.email`. */
export const updateMe = async (patch: ProfilePatch): Promise<User> =>
  (await apiFetch<{ user: User }>('/me', { method: 'PATCH', body: patch })).user;

/** `POST /api/me/password` – changes the password and ends all other logins of the person. */
export const changePassword = async (input: PasswordChangeInput): Promise<void> => {
  await apiFetch<{ ok: true }>('/me/password', { method: 'POST', body: input });
};

/**
 * `PUT /api/me/prefs` – replaces the whole prefs object (≤ 64 KB) and returns
 * what was stored. `keepalive` lets the request outlive page unload.
 */
export const putPrefs = async (prefs: UserPrefs, options: Pick<ApiFetchOptions, 'signal' | 'keepalive'> = {}): Promise<UserPrefs> =>
  (await apiFetch<{ prefs: UserPrefs }>('/me/prefs', { method: 'PUT', body: prefs, ...options })).prefs;

/** `GET /api/me/library`. */
export const getLibrary = <T extends object = Record<string, unknown>>(options: RequestOptions = {}): Promise<LibraryResponse<T>> =>
  apiFetch<LibraryResponse<T>>('/me/library', options);

/** `PUT /api/me/library` – replaces the library (JSON object ≤ 1 MB, else 413). Returns the new `updatedAt`. */
export const putLibrary = async <T extends object>(library: T): Promise<string> =>
  (await apiFetch<{ updatedAt: string }>('/me/library', { method: 'PUT', body: { library } })).updatedAt;
