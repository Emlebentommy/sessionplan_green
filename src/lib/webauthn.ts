/**
 * Browser side of passkeys (WebAuthn Level 3): converts the server's JSON
 * options for `navigator.credentials`, serialises the resulting credential
 * back to JSON, detects support and maps DOMExceptions to stable kinds.
 *
 * - Options: native `PublicKeyCredential.parse*FromJSON` when available
 *   (Chrome 129, Firefox 119, Safari 18.4), else a manual conversion.
 * - Credentials are always serialised manually (no reliance on `toJSON()`,
 *   which some password-manager extensions do not provide).
 * - Signal API calls (`signalUnknownCredential` …) are best effort and only
 *   made where the browser supports them.
 */

/** `AuthenticatorAttestationResponse` as JSON (`POST /api/me/passkeys`). */
export interface RegistrationResponseJSON {
  id: string;
  rawId: string;
  type: string;
  response: {
    clientDataJSON: string;
    attestationObject: string;
    transports: string[];
  };
  authenticatorAttachment: string | null;
  clientExtensionResults: Record<string, unknown>;
}

/** `AuthenticatorAssertionResponse` as JSON (`POST /api/auth/passkey/login`). */
export interface AuthenticationResponseJSON {
  id: string;
  rawId: string;
  type: string;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle: string | null;
  };
  authenticatorAttachment: string | null;
  clientExtensionResults: Record<string, unknown>;
}

// ── base64url ────────────────────────────────────────────────────────────────

/** Bytes → base64url without padding. Chunked, so large buffers do not overflow the call stack. */
export function bufferToBase64url(buffer: ArrayBuffer | ArrayBufferView): string {
  const bytes = buffer instanceof ArrayBuffer
    ? new Uint8Array(buffer)
    : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** base64url (padding optional) → bytes. Throws a TypeError for invalid input. */
export function base64urlToBuffer(value: string): ArrayBuffer {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(value) || value.replace(/=+$/, '').length % 4 === 1) {
    throw new TypeError('Invalid base64url string');
  }
  const unpadded = value.replace(/=+$/, '');
  const base64 = unpadded.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((unpadded.length + 3) % 4);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// ── Options ──────────────────────────────────────────────────────────────────

type ParseCapable = typeof PublicKeyCredential & {
  parseCreationOptionsFromJSON?: (options: PublicKeyCredentialCreationOptionsJSON) => PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON?: (options: PublicKeyCredentialRequestOptionsJSON) => PublicKeyCredentialRequestOptions;
};

const pkc = (): ParseCapable | undefined =>
  typeof window !== 'undefined' && typeof window.PublicKeyCredential === 'function'
    ? (window.PublicKeyCredential as ParseCapable)
    : undefined;

const descriptors = (list: PublicKeyCredentialDescriptorJSON[] | undefined): PublicKeyCredentialDescriptor[] | undefined =>
  list?.map((descriptor) => ({
    type: descriptor.type as PublicKeyCredentialType,
    id: base64urlToBuffer(descriptor.id),
    ...(descriptor.transports ? { transports: descriptor.transports as AuthenticatorTransport[] } : {}),
  }));

/** Server JSON → `PublicKeyCredentialCreationOptions` (`navigator.credentials.create`). */
export function toCreationOptions(
  json: PublicKeyCredentialCreationOptionsJSON,
  { forceManual = false }: { forceManual?: boolean } = {},
): PublicKeyCredentialCreationOptions {
  const native = pkc()?.parseCreationOptionsFromJSON;
  if (!forceManual && typeof native === 'function') {
    try {
      return native.call(pkc(), json);
    } catch {
      // Fall back to the manual conversion (e.g. an unknown option value).
    }
  }
  const { challenge, user, excludeCredentials, ...rest } = json;
  return {
    // Only JSON-safe extensions are used (credProps), so the remaining fields carry over unchanged.
    ...(rest as unknown as Omit<PublicKeyCredentialCreationOptions, 'challenge' | 'user' | 'excludeCredentials'>),
    challenge: base64urlToBuffer(challenge),
    user: { ...user, id: base64urlToBuffer(user.id) },
    ...(excludeCredentials ? { excludeCredentials: descriptors(excludeCredentials) } : {}),
  };
}

/** Server JSON → `PublicKeyCredentialRequestOptions` (`navigator.credentials.get`). */
export function toRequestOptions(
  json: PublicKeyCredentialRequestOptionsJSON,
  { forceManual = false }: { forceManual?: boolean } = {},
): PublicKeyCredentialRequestOptions {
  const native = pkc()?.parseRequestOptionsFromJSON;
  if (!forceManual && typeof native === 'function') {
    try {
      return native.call(pkc(), json);
    } catch {
      // Fall back to the manual conversion.
    }
  }
  const { challenge, allowCredentials, userVerification, ...rest } = json;
  return {
    ...(rest as unknown as Omit<PublicKeyCredentialRequestOptions, 'challenge' | 'allowCredentials' | 'userVerification'>),
    challenge: base64urlToBuffer(challenge),
    ...(allowCredentials ? { allowCredentials: descriptors(allowCredentials) } : {}),
    ...(userVerification ? { userVerification: userVerification as UserVerificationRequirement } : {}),
  };
}

// ── Credentials → JSON ───────────────────────────────────────────────────────

const extensionResults = (credential: PublicKeyCredential): Record<string, unknown> => {
  try {
    const results = credential.getClientExtensionResults?.();
    return results && typeof results === 'object' ? { ...results } : {};
  } catch {
    return {};
  }
};

/** Result of `navigator.credentials.create()` → JSON for `POST /api/me/passkeys`. */
export function registrationToJSON(credential: PublicKeyCredential): RegistrationResponseJSON {
  const response = credential.response as AuthenticatorAttestationResponse;
  let transports: string[] = [];
  try {
    transports = typeof response.getTransports === 'function' ? response.getTransports() : [];
  } catch {
    transports = [];
  }
  return {
    id: credential.id,
    rawId: bufferToBase64url(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: bufferToBase64url(response.clientDataJSON),
      attestationObject: bufferToBase64url(response.attestationObject),
      transports,
    },
    authenticatorAttachment: credential.authenticatorAttachment ?? null,
    clientExtensionResults: extensionResults(credential),
  };
}

/** Result of `navigator.credentials.get()` → JSON for `POST /api/auth/passkey/login`. */
export function authenticationToJSON(credential: PublicKeyCredential): AuthenticationResponseJSON {
  const response = credential.response as AuthenticatorAssertionResponse;
  return {
    id: credential.id,
    rawId: bufferToBase64url(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: bufferToBase64url(response.clientDataJSON),
      authenticatorData: bufferToBase64url(response.authenticatorData),
      signature: bufferToBase64url(response.signature),
      userHandle: response.userHandle && response.userHandle.byteLength > 0 ? bufferToBase64url(response.userHandle) : null,
    },
    authenticatorAttachment: credential.authenticatorAttachment ?? null,
    clientExtensionResults: extensionResults(credential),
  };
}

// ── Support ──────────────────────────────────────────────────────────────────

/** WebAuthn is available: secure context, `PublicKeyCredential` and `navigator.credentials`. */
export function passkeysSupported(): boolean {
  return typeof window !== 'undefined'
    && window.isSecureContext !== false
    && pkc() !== undefined
    && typeof navigator !== 'undefined'
    && typeof navigator.credentials?.get === 'function'
    && typeof navigator.credentials?.create === 'function';
}

/** Passkey autofill (conditional mediation) is available in this browser. */
export async function conditionalMediationAvailable(): Promise<boolean> {
  if (!passkeysSupported()) return false;
  const PKC = pkc() as ParseCapable & {
    getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>;
    isConditionalMediationAvailable?: () => Promise<boolean>;
  };
  try {
    if (typeof PKC.getClientCapabilities === 'function') {
      const capabilities = await PKC.getClientCapabilities();
      if (typeof capabilities?.conditionalGet === 'boolean') return capabilities.conditionalGet;
    }
    if (typeof PKC.isConditionalMediationAvailable === 'function') {
      return (await PKC.isConditionalMediationAvailable()) === true;
    }
  } catch {
    // Treat errors as "not available".
  }
  return false;
}

// ── Ceremonies ───────────────────────────────────────────────────────────────

/** Creates a passkey for the given server options; rejects with the browser's DOMException. */
export async function createPasskeyCredential(
  publicKey: PublicKeyCredentialCreationOptionsJSON,
  signal?: AbortSignal,
): Promise<RegistrationResponseJSON> {
  const credential = await navigator.credentials.create({ publicKey: toCreationOptions(publicKey), signal });
  if (!credential || credential.type !== 'public-key') throw new DOMException('No credential was created.', 'NotAllowedError');
  return registrationToJSON(credential as PublicKeyCredential);
}

/**
 * Asks for a passkey (`mediation: 'conditional'` = autofill in the e-mail
 * field, otherwise the browser's dialog); rejects with the DOMException.
 */
export async function getPasskeyCredential(
  publicKey: PublicKeyCredentialRequestOptionsJSON,
  { signal, conditional = false }: { signal?: AbortSignal; conditional?: boolean } = {},
): Promise<AuthenticationResponseJSON> {
  const credential = await navigator.credentials.get({
    publicKey: toRequestOptions(publicKey),
    signal,
    ...(conditional ? { mediation: 'conditional' as CredentialMediationRequirement } : {}),
  });
  if (!credential || credential.type !== 'public-key') throw new DOMException('No credential was selected.', 'NotAllowedError');
  return authenticationToJSON(credential as PublicKeyCredential);
}

// ── Errors ───────────────────────────────────────────────────────────────────

/**
 * What went wrong in the browser:
 * - `cancelled`: dismissed or timed out (NotAllowedError) – show a quiet hint
 * - `aborted`: our own AbortController (AbortError) – show nothing
 * - `exists`: this authenticator already holds a passkey for the account (InvalidStateError on create)
 * - `insecure`: wrong address / RP ID (SecurityError)
 * - `unsupported`: no suitable algorithm or authenticator (NotSupportedError)
 * - `constraint`: the device cannot verify the user (ConstraintError)
 * - `unknown`: anything else
 */
export type WebAuthnErrorKind = 'cancelled' | 'aborted' | 'exists' | 'insecure' | 'unsupported' | 'constraint' | 'unknown';

export function classifyWebAuthnError(error: unknown): WebAuthnErrorKind {
  const name = error && typeof error === 'object' && 'name' in error ? String((error as { name: unknown }).name) : '';
  switch (name) {
    case 'NotAllowedError':
      return 'cancelled';
    case 'AbortError':
      return 'aborted';
    case 'InvalidStateError':
      return 'exists';
    case 'SecurityError':
      return 'insecure';
    case 'NotSupportedError':
      return 'unsupported';
    case 'ConstraintError':
      return 'constraint';
    default:
      return 'unknown';
  }
}

/** True for errors thrown by the browser's WebAuthn call (as opposed to API errors). */
export function isWebAuthnDomError(error: unknown): boolean {
  return typeof DOMException !== 'undefined' && error instanceof DOMException;
}

// ── Signal API (best effort) ─────────────────────────────────────────────────

type SignalCapable = {
  signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>;
  signalAllAcceptedCredentials?: (options: { rpId: string; userId: string; allAcceptedCredentialIds: string[] }) => Promise<void>;
  signalCurrentUserDetails?: (options: { rpId: string; userId: string; name: string; displayName: string }) => Promise<void>;
};

const signals = (): SignalCapable | undefined => pkc() as SignalCapable | undefined;

/** Tells the password manager that a passkey is no longer known here (it may hide or delete it). */
export async function signalUnknownCredential(rpId: string, credentialId: string): Promise<void> {
  try {
    await signals()?.signalUnknownCredential?.({ rpId, credentialId });
  } catch {
    // Best effort.
  }
}

/** Sends the complete list of valid passkeys of a person (after deleting one or after login). */
export async function signalAllAcceptedCredentials(rpId: string, userId: string, credentialIds: string[]): Promise<void> {
  try {
    await signals()?.signalAllAcceptedCredentials?.({ rpId, userId, allAcceptedCredentialIds: credentialIds });
  } catch {
    // Best effort.
  }
}

/** Updates name and e-mail shown for the person's passkeys in the password manager. */
export async function signalCurrentUserDetails(rpId: string, userId: string, name: string, displayName: string): Promise<void> {
  try {
    await signals()?.signalCurrentUserDetails?.({ rpId, userId, name, displayName });
  } catch {
    // Best effort.
  }
}
