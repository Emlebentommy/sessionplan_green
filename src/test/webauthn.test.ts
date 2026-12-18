import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  authenticationToJSON,
  base64urlToBuffer,
  bufferToBase64url,
  classifyWebAuthnError,
  conditionalMediationAvailable,
  passkeysSupported,
  registrationToJSON,
  signalAllAcceptedCredentials,
  signalCurrentUserDetails,
  signalUnknownCredential,
  toCreationOptions,
  toRequestOptions,
} from '@/lib/webauthn';

const bytes = (...values: number[]) => new Uint8Array(values).buffer;
const asArray = (buffer: unknown) => Array.from(new Uint8Array(buffer as ArrayBuffer));

/** Installs a fake WebAuthn environment (PublicKeyCredential + navigator.credentials). */
const installWebAuthn = (statics: Record<string, unknown> = {}) => {
  const PublicKeyCredential = Object.assign(function PublicKeyCredential() {}, statics);
  vi.stubGlobal('PublicKeyCredential', PublicKeyCredential);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { ...navigator, credentials: { get: vi.fn(), create: vi.fn() } });
  return PublicKeyCredential as unknown as Record<string, ReturnType<typeof vi.fn>>;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('base64url', () => {
  it('round-trips bytes without padding and with URL-safe characters', () => {
    const data = bytes(0xfb, 0xff, 0xbf, 0x00, 0x01);
    const encoded = bufferToBase64url(data);
    expect(encoded).toBe('-_-_AAE');
    expect(asArray(base64urlToBuffer(encoded))).toEqual([0xfb, 0xff, 0xbf, 0x00, 0x01]);
    expect(bufferToBase64url(new Uint8Array(0))).toBe('');
    expect(asArray(base64urlToBuffer(''))).toEqual([]);
  });

  it('encodes views at their offset and large buffers in chunks', () => {
    const backing = new Uint8Array([9, 1, 2, 3, 9]);
    expect(bufferToBase64url(backing.subarray(1, 4))).toBe(bufferToBase64url(bytes(1, 2, 3)));
    const large = new Uint8Array(200_000).map((_, i) => i % 251);
    expect(asArray(base64urlToBuffer(bufferToBase64url(large)))).toEqual(Array.from(large));
  });

  it('accepts optional padding and rejects invalid input', () => {
    expect(asArray(base64urlToBuffer('AQ=='))).toEqual([1]);
    expect(asArray(base64urlToBuffer('AQ'))).toEqual([1]);
    for (const invalid of ['A', 'a+b/', 'ab cd', 'AQ===', '*']) {
      expect(() => base64urlToBuffer(invalid), invalid).toThrow(TypeError);
    }
  });
});

describe('options mapping', () => {
  const creation: PublicKeyCredentialCreationOptionsJSON = {
    rp: { id: 'sessionplan.test', name: 'Sessionplan' },
    user: { id: 'AQID', name: 'alex@example.org', displayName: 'Alex' },
    challenge: 'BAUG',
    pubKeyCredParams: [{ type: 'public-key', alg: -8 }, { type: 'public-key', alg: -7 }],
    timeout: 300000,
    excludeCredentials: [{ type: 'public-key', id: 'BwgJ', transports: ['internal'] }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    attestation: 'none',
    extensions: { credProps: true },
  };
  const request: PublicKeyCredentialRequestOptionsJSON = {
    challenge: 'CgsM',
    rpId: 'sessionplan.test',
    timeout: 300000,
    userVerification: 'required',
    allowCredentials: [{ type: 'public-key', id: 'DQ4P' }],
  };

  it('converts creation options manually', () => {
    const options = toCreationOptions(creation, { forceManual: true });
    expect(asArray(options.challenge)).toEqual([4, 5, 6]);
    expect(asArray(options.user.id)).toEqual([1, 2, 3]);
    expect(options.user).toMatchObject({ name: 'alex@example.org', displayName: 'Alex' });
    expect(options.excludeCredentials).toHaveLength(1);
    expect(asArray(options.excludeCredentials![0].id)).toEqual([7, 8, 9]);
    expect(options.excludeCredentials![0]).toMatchObject({ type: 'public-key', transports: ['internal'] });
    expect(options).toMatchObject({
      rp: creation.rp,
      pubKeyCredParams: creation.pubKeyCredParams,
      timeout: 300000,
      authenticatorSelection: creation.authenticatorSelection,
      attestation: 'none',
      extensions: { credProps: true },
    });
  });

  it('converts request options manually', () => {
    const options = toRequestOptions(request, { forceManual: true });
    expect(asArray(options.challenge)).toEqual([10, 11, 12]);
    expect(asArray(options.allowCredentials![0].id)).toEqual([13, 14, 15]);
    expect(options).toMatchObject({ rpId: 'sessionplan.test', timeout: 300000, userVerification: 'required' });
    expect(toRequestOptions({ challenge: 'AA' }, { forceManual: true }).allowCredentials).toBeUndefined();
  });

  it('prefers the browser parser and falls back when it throws', () => {
    const native = { challenge: new ArrayBuffer(1) };
    const PKC = installWebAuthn({
      parseCreationOptionsFromJSON: vi.fn(() => native),
      parseRequestOptionsFromJSON: vi.fn(() => {
        throw new TypeError('unsupported value');
      }),
    });
    expect(toCreationOptions(creation)).toBe(native);
    expect(PKC.parseCreationOptionsFromJSON).toHaveBeenCalledWith(creation);
    expect(asArray(toRequestOptions(request).challenge)).toEqual([10, 11, 12]);
  });
});

describe('credential serialisation', () => {
  it('serialises a registration manually (incl. transports and extension results)', () => {
    const credential = {
      id: 'AQID',
      rawId: bytes(1, 2, 3),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      response: {
        clientDataJSON: bytes(4),
        attestationObject: bytes(5, 6),
        getTransports: () => ['internal', 'hybrid'],
      },
      getClientExtensionResults: () => ({ credProps: { rk: true } }),
    } as unknown as PublicKeyCredential;
    expect(registrationToJSON(credential)).toEqual({
      id: 'AQID',
      rawId: 'AQID',
      type: 'public-key',
      response: { clientDataJSON: 'BA', attestationObject: 'BQY', transports: ['internal', 'hybrid'] },
      authenticatorAttachment: 'platform',
      clientExtensionResults: { credProps: { rk: true } },
    });
  });

  it('copes with missing getTransports, attachment and failing extension results', () => {
    const credential = {
      id: 'AQ',
      rawId: bytes(1),
      type: 'public-key',
      response: { clientDataJSON: bytes(), attestationObject: bytes() },
      getClientExtensionResults: () => {
        throw new Error('nope');
      },
    } as unknown as PublicKeyCredential;
    const json = registrationToJSON(credential);
    expect(json.response.transports).toEqual([]);
    expect(json.authenticatorAttachment).toBeNull();
    expect(json.clientExtensionResults).toEqual({});
  });

  it('serialises an assertion; an empty userHandle becomes null', () => {
    const make = (userHandle: ArrayBuffer | null) => ({
      id: 'Bw',
      rawId: bytes(7),
      type: 'public-key',
      authenticatorAttachment: 'cross-platform',
      response: { clientDataJSON: bytes(1), authenticatorData: bytes(2), signature: bytes(3), userHandle },
      getClientExtensionResults: () => ({}),
    }) as unknown as PublicKeyCredential;
    expect(authenticationToJSON(make(bytes(9, 9)))).toEqual({
      id: 'Bw',
      rawId: 'Bw',
      type: 'public-key',
      response: { clientDataJSON: 'AQ', authenticatorData: 'Ag', signature: 'Aw', userHandle: 'CQk' },
      authenticatorAttachment: 'cross-platform',
      clientExtensionResults: {},
    });
    expect(authenticationToJSON(make(null)).response.userHandle).toBeNull();
    expect(authenticationToJSON(make(new ArrayBuffer(0))).response.userHandle).toBeNull();
  });
});

describe('errors', () => {
  it.each([
    ['NotAllowedError', 'cancelled'],
    ['AbortError', 'aborted'],
    ['InvalidStateError', 'exists'],
    ['SecurityError', 'insecure'],
    ['NotSupportedError', 'unsupported'],
    ['ConstraintError', 'constraint'],
    ['UnknownError', 'unknown'],
  ])('maps %s to %s', (name, kind) => {
    expect(classifyWebAuthnError(new DOMException('x', name))).toBe(kind);
  });

  it('maps non-DOM errors to unknown', () => {
    expect(classifyWebAuthnError(new Error('x'))).toBe('unknown');
    expect(classifyWebAuthnError(null)).toBe('unknown');
  });
});

describe('support detection', () => {
  it('is off without PublicKeyCredential or outside a secure context', async () => {
    vi.stubGlobal('PublicKeyCredential', undefined);
    expect(passkeysSupported()).toBe(false);
    expect(await conditionalMediationAvailable()).toBe(false);
    installWebAuthn({ isConditionalMediationAvailable: vi.fn(async () => true) });
    vi.stubGlobal('isSecureContext', false);
    expect(passkeysSupported()).toBe(false);
    expect(await conditionalMediationAvailable()).toBe(false);
  });

  it('prefers getClientCapabilities().conditionalGet', async () => {
    const PKC = installWebAuthn({
      getClientCapabilities: vi.fn(async () => ({ conditionalGet: false })),
      isConditionalMediationAvailable: vi.fn(async () => true),
    });
    expect(passkeysSupported()).toBe(true);
    expect(await conditionalMediationAvailable()).toBe(false);
    expect(PKC.isConditionalMediationAvailable).not.toHaveBeenCalled();
  });

  it('falls back to isConditionalMediationAvailable and treats errors as unavailable', async () => {
    installWebAuthn({ getClientCapabilities: vi.fn(async () => ({})), isConditionalMediationAvailable: vi.fn(async () => true) });
    expect(await conditionalMediationAvailable()).toBe(true);
    installWebAuthn({ isConditionalMediationAvailable: vi.fn(async () => Promise.reject(new Error('x'))) });
    expect(await conditionalMediationAvailable()).toBe(false);
    installWebAuthn({});
    expect(await conditionalMediationAvailable()).toBe(false);
  });
});

describe('Signal API', () => {
  it('calls the signals when supported and swallows their errors', async () => {
    const PKC = installWebAuthn({
      signalUnknownCredential: vi.fn(async () => undefined),
      signalAllAcceptedCredentials: vi.fn(async () => Promise.reject(new Error('denied'))),
      signalCurrentUserDetails: vi.fn(async () => undefined),
    });
    await signalUnknownCredential('rp.test', 'Bw');
    await signalAllAcceptedCredentials('rp.test', 'handle', ['a', 'b']);
    await signalCurrentUserDetails('rp.test', 'handle', 'alex@example.org', 'Alex');
    expect(PKC.signalUnknownCredential).toHaveBeenCalledWith({ rpId: 'rp.test', credentialId: 'Bw' });
    expect(PKC.signalAllAcceptedCredentials).toHaveBeenCalledWith({ rpId: 'rp.test', userId: 'handle', allAcceptedCredentialIds: ['a', 'b'] });
    expect(PKC.signalCurrentUserDetails).toHaveBeenCalledWith({ rpId: 'rp.test', userId: 'handle', name: 'alex@example.org', displayName: 'Alex' });
  });

  it('does nothing when unsupported', async () => {
    installWebAuthn({});
    await expect(signalUnknownCredential('rp.test', 'x')).resolves.toBeUndefined();
    vi.stubGlobal('PublicKeyCredential', undefined);
    await expect(signalAllAcceptedCredentials('rp.test', 'h', [])).resolves.toBeUndefined();
  });
});
