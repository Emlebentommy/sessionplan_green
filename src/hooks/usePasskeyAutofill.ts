/**
 * Passkey login helpers for the login page:
 *
 * - {@link runPasskeyLogin}: one ceremony – challenge from the server,
 *   `navigator.credentials.get()` (modal or conditional), login.
 * - {@link usePasskeyAutofill}: keeps a conditional request ("autofill":
 *   the browser offers passkeys in the e-mail field with
 *   `autocomplete="username webauthn"`) pending while the login form is
 *   shown. Restarted every 8 minutes (challenges live 10) and after a failed
 *   passkey login; paused for the password login and the "Mit Passkey
 *   anmelden" button (two pending requests at once are not allowed).
 */
import { useCallback, useEffect, useRef } from 'react';
import type { TFunction } from 'i18next';
import { describeAuthError } from '@/components/auth/authFormUtils';
import { getPasskeyLoginOptions, listPasskeys, passkeyErrorReason } from '@/lib/api/passkeys';
import type { PasskeyList } from '@/lib/api/types';
import {
  classifyWebAuthnError,
  conditionalMediationAvailable,
  isWebAuthnDomError,
  getPasskeyCredential,
  signalAllAcceptedCredentials,
  signalUnknownCredential,
  type AuthenticationResponseJSON,
} from '@/lib/webauthn';

/** A conditional request is renewed after this time (the challenge is valid for 10 minutes). */
export const AUTOFILL_RESTART_MS = 8 * 60_000;
/** Automatic restarts after failed passkey logins per page visit (guards against loops). */
export const AUTOFILL_MAX_ERROR_RESTARTS = 3;

export type PasskeyLoginFn = (credential: AuthenticationResponseJSON) => Promise<unknown>;

/**
 * Sends a chosen passkey to the server. After `unknown_credential` the
 * password manager is told to forget the passkey; after a successful login
 * it gets the complete list of the person's passkeys.
 */
async function completePasskeyLogin(
  login: PasskeyLoginFn,
  publicKey: PublicKeyCredentialRequestOptionsJSON,
  credential: AuthenticationResponseJSON,
): Promise<void> {
  try {
    await login(credential);
  } catch (error) {
    if (passkeyErrorReason(error) === 'unknown_credential' && publicKey.rpId) {
      void signalUnknownCredential(publicKey.rpId, credential.id);
    }
    throw error;
  }
  void signalAcceptedPasskeys();
}

/**
 * Runs one passkey login. Rejects with the browser's DOMException (cancelled,
 * aborted …) or the ApiError of the server (`passkeyErrorReason()`).
 */
export async function runPasskeyLogin(
  login: PasskeyLoginFn,
  { conditional = false, signal }: { conditional?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  const { publicKey } = await getPasskeyLoginOptions({ signal });
  const credential = await getPasskeyCredential(publicKey, { conditional, signal });
  await completePasskeyLogin(login, publicKey, credential);
}

const signalSupported = (): boolean =>
  typeof window !== 'undefined'
  && typeof (window.PublicKeyCredential as unknown as { signalAllAcceptedCredentials?: unknown } | undefined)
    ?.signalAllAcceptedCredentials === 'function';

/**
 * Sends the complete list of the person's passkeys to the password manager
 * (it may then hide passkeys deleted elsewhere). Best effort; only when the
 * browser supports the Signal API. Pass the list if it is already loaded.
 */
export async function signalAcceptedPasskeys(list?: PasskeyList): Promise<void> {
  if (!signalSupported()) return;
  try {
    const data = list ?? (await listPasskeys());
    if (data.rpId && data.userHandle) {
      await signalAllAcceptedCredentials(data.rpId, data.userHandle, data.passkeys.map((passkey) => passkey.credentialId));
    }
  } catch {
    // Best effort.
  }
}

export interface PasskeyAutofillOptions {
  /** Start the conditional request (passkeys enabled on the server, login form shown). */
  enabled: boolean;
  /** Completes the login with the chosen passkey (e.g. `useAuth().loginWithPasskey`). */
  login: PasskeyLoginFn;
  /** A chosen passkey was not accepted (ApiError with `passkey` reason) or the login failed otherwise. */
  onError(error: unknown): void;
}

export interface PasskeyAutofillControls {
  /** Cancels the pending request (before a password login or the passkey button). */
  pause(): void;
  /** Starts a new request (after a failed password or button login). */
  resume(): void;
}

export function usePasskeyAutofill({ enabled, login, onError }: PasskeyAutofillOptions): PasskeyAutofillControls {
  const controllerRef = useRef<AbortController | null>(null);
  const availableRef = useRef(false);
  const errorRestartsRef = useRef(0);
  const loginRef = useRef(login);
  const onErrorRef = useRef(onError);
  loginRef.current = login;
  onErrorRef.current = onError;

  const pause = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  const start = useCallback(() => {
    pause();
    if (!availableRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const timer = setTimeout(() => {
      if (controllerRef.current === controller) start();
    }, AUTOFILL_RESTART_MS);
    controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });

    void (async () => {
      let publicKey: PublicKeyCredentialRequestOptionsJSON;
      let credential: AuthenticationResponseJSON;
      try {
        ({ publicKey } = await getPasskeyLoginOptions({ signal: controller.signal }));
        credential = await getPasskeyCredential(publicKey, { conditional: true, signal: controller.signal });
      } catch {
        // No challenge (passkeys off, rate limit, offline) or the browser
        // ended the request: autofill stays off quietly – the person did not
        // ask for anything, and restarting could loop.
        clearTimeout(timer);
        if (controllerRef.current === controller) controllerRef.current = null;
        return;
      }
      clearTimeout(timer);
      if (controller.signal.aborted || controllerRef.current !== controller) return;
      controllerRef.current = null;
      try {
        await completePasskeyLogin((chosen) => loginRef.current(chosen), publicKey, credential);
      } catch (error) {
        onErrorRef.current(error);
        if (passkeyErrorReason(error) !== null && errorRestartsRef.current < AUTOFILL_MAX_ERROR_RESTARTS) {
          errorRestartsRef.current += 1;
          start();
        }
      }
    })();
  }, [pause]);

  const resume = useCallback(() => {
    errorRestartsRef.current = 0;
    start();
  }, [start]);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    void conditionalMediationAvailable().then((available) => {
      if (cancelled || !available) return;
      availableRef.current = true;
      start();
    });
    return () => {
      cancelled = true;
      availableRef.current = false;
      pause();
    };
  }, [enabled, start, pause]);

  return { pause, resume };
}

export interface PasskeyMessage {
  text: string;
  tone: 'error' | 'info';
}

/**
 * Message for a failed passkey login, or null when nothing should be shown
 * (our own abort). Browser errors come from `navigator.credentials.get()`,
 * API errors carry a `passkey` reason.
 */
export function describePasskeyLoginError(error: unknown, t: TFunction<'auth'>): PasskeyMessage | null {
  if (isWebAuthnDomError(error)) {
    switch (classifyWebAuthnError(error)) {
      case 'aborted':
        return null;
      case 'cancelled':
        return { text: t('login.passkey.cancelled'), tone: 'info' };
      case 'insecure':
        return { text: t('login.passkey.insecure'), tone: 'error' };
      case 'unsupported':
        return { text: t('login.passkey.unsupported'), tone: 'error' };
      case 'constraint':
        return { text: t('login.passkey.constraint'), tone: 'error' };
      default:
        return { text: t('login.passkey.failed'), tone: 'error' };
    }
  }
  switch (passkeyErrorReason(error)) {
    case 'challenge_invalid':
      return { text: t('login.passkey.expired'), tone: 'error' };
    case 'unknown_credential':
      return { text: t('login.passkey.unknown'), tone: 'error' };
    case 'rejected':
    case 'malformed':
      return { text: t('login.passkey.failed'), tone: 'error' };
    default: {
      const described = describeAuthError(error, t, { unauthenticatedMessage: t('login.passkey.failed') });
      return { text: described.message ?? t('errors.unknown'), tone: 'error' };
    }
  }
}
