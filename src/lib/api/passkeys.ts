/**
 * Passkey endpoints (docs/API.md "Passkeys"). Login lives under `/auth/`,
 * so a 401 there does not end the current login in the app (see client.ts).
 * Failed passkey requests carry `body.passkey` with a reason
 * ({@link passkeyErrorReason}).
 */
import { ApiError, apiFetch, type ApiFetchOptions } from './client';
import type { AuthSession, Passkey, PasskeyErrorReason, PasskeyList } from './types';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@/lib/webauthn';

type RequestOptions = Pick<ApiFetchOptions, 'signal'>;

export interface PasskeyRequestOptions {
  publicKey: PublicKeyCredentialRequestOptionsJSON;
  /** The challenge is valid until then (10 minutes). */
  expiresAt: string;
}

export interface PasskeyCreationOptions {
  publicKey: PublicKeyCredentialCreationOptionsJSON;
  expiresAt: string;
}

const REASONS: readonly PasskeyErrorReason[] = ['challenge_invalid', 'unknown_credential', 'duplicate', 'malformed', 'rejected'];

/** The `passkey` reason of a failed passkey request, or null. */
export const passkeyErrorReason = (error: unknown): PasskeyErrorReason | null => {
  if (!(error instanceof ApiError)) return null;
  const reason = error.body?.passkey;
  return typeof reason === 'string' && (REASONS as readonly string[]).includes(reason) ? (reason as PasskeyErrorReason) : null;
};

/** `POST /api/auth/passkey/options` – a login challenge (no e-mail needed). 404 when passkeys are off. */
export const getPasskeyLoginOptions = (options: RequestOptions = {}): Promise<PasskeyRequestOptions> =>
  apiFetch<PasskeyRequestOptions>('/auth/passkey/options', { method: 'POST', body: {}, signal: options.signal });

/** `POST /api/auth/passkey/login` – logs in like `/auth/login` (cookie + CSRF token). */
export const passkeyLogin = (credential: AuthenticationResponseJSON): Promise<AuthSession> =>
  apiFetch<AuthSession>('/auth/passkey/login', { method: 'POST', body: { credential } });

/** `GET /api/me/passkeys` – own passkeys plus what the settings need (RP ID, user handle, re-auth). */
export const listPasskeys = (options: RequestOptions = {}): Promise<PasskeyList> =>
  apiFetch<PasskeyList>('/me/passkeys', options);

/**
 * `POST /api/me/passkeys/options` – creation options. Needs a login younger
 * than 10 minutes or `currentPassword` (else 422 `fields.currentPassword`).
 */
export const getPasskeyCreationOptions = (input: { currentPassword?: string } = {}): Promise<PasskeyCreationOptions> =>
  apiFetch<PasskeyCreationOptions>('/me/passkeys/options', { method: 'POST', body: input });

/** `POST /api/me/passkeys` – stores a new passkey (name optional). */
export const createPasskey = async (credential: RegistrationResponseJSON, name?: string): Promise<Passkey> =>
  (await apiFetch<{ passkey: Passkey }>('/me/passkeys', {
    method: 'POST',
    body: name !== undefined && name.trim() !== '' ? { credential, name: name.trim() } : { credential },
  })).passkey;

/** `PATCH /api/me/passkeys/{id}` – renames a passkey. */
export const renamePasskey = async (id: number, name: string): Promise<Passkey> =>
  (await apiFetch<{ passkey: Passkey }>(`/me/passkeys/${id}`, { method: 'PATCH', body: { name } })).passkey;

/** `DELETE /api/me/passkeys/{id}`. */
export const deletePasskey = async (id: number): Promise<void> => {
  await apiFetch<{ ok: true }>(`/me/passkeys/${id}`, { method: 'DELETE' });
};

/** `DELETE /api/admin/users/{id}/passkeys` (admins) – removes all passkeys of a person; returns how many. */
export const deleteUserPasskeys = async (userId: number): Promise<number> =>
  (await apiFetch<{ ok: true; deleted: number }>(`/admin/users/${userId}/passkeys`, { method: 'DELETE' })).deleted;
