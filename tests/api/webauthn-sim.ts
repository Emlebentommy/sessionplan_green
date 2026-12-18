/**
 * Simulated WebAuthn authenticator + client for the API tests (node:crypto,
 * no dependencies). Produces the same JSON shapes as src/lib/webauthn.ts
 * (credentialToJSON): base64url fields, manual serialisation.
 *
 * Supports ES256 (P-256, DER signatures), EdDSA (Ed25519) and RS256
 * (PKCS#1 v1.5), "none" attestation, flags, counters and deliberate
 * manipulations for negative tests.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;
export const FLAG_BE = 0x08;
export const FLAG_BS = 0x10;
export const FLAG_AT = 0x40;

export type Alg = -7 | -8 | -257 | -35;

/* eslint-disable @typescript-eslint/no-explicit-any */

export function b64url(data: Uint8Array): string {
  return Buffer.from(data).toString("base64url");
}

export function fromB64url(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

function sha256(data: Uint8Array | string): Buffer {
  return createHash("sha256").update(data).digest();
}

// ── Minimal CBOR encoder ────────────────────────────────────────────────────

export class CborMap {
  constructor(public entries: Array<[number | string, unknown]>) {}
}

function head(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 0x100) return Buffer.from([(major << 5) | 24, value]);
  if (value < 0x10000) {
    const b = Buffer.alloc(3);
    b[0] = (major << 5) | 25;
    b.writeUInt16BE(value, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(value, 1);
  return b;
}

export function cbor(value: unknown): Buffer {
  if (typeof value === "number") {
    return value >= 0 ? head(0, value) : head(1, -1 - value);
  }
  if (value instanceof Uint8Array) {
    return Buffer.concat([head(2, value.length), Buffer.from(value)]);
  }
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (value instanceof CborMap) {
    return Buffer.concat([head(5, value.entries.length), ...value.entries.flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  }
  if (value === true) return Buffer.from([0xf5]);
  if (value === false) return Buffer.from([0xf4]);
  if (value === null) return Buffer.from([0xf6]);
  throw new Error("cbor: unsupported value");
}

// ── Keys ────────────────────────────────────────────────────────────────────

interface KeyPair {
  privateKey: KeyObject;
  cose: CborMap;
}

function keyPair(alg: Alg): KeyPair {
  if (alg === -7 || alg === -35) {
    const curve = alg === -7 ? "P-256" : "P-384";
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: curve });
    const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    return {
      privateKey,
      cose: new CborMap([
        [1, 2],
        [3, alg],
        [-1, alg === -7 ? 1 : 2],
        [-2, fromB64url(jwk.x)],
        [-3, fromB64url(jwk.y)],
      ]),
    };
  }
  if (alg === -8) {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const jwk = publicKey.export({ format: "jwk" }) as { x: string };
    return {
      privateKey,
      cose: new CborMap([
        [1, 1],
        [3, -8],
        [-1, 6],
        [-2, fromB64url(jwk.x)],
      ]),
    };
  }
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as { n: string; e: string };
  return {
    privateKey,
    cose: new CborMap([
      [1, 3],
      [3, -257],
      [-1, fromB64url(jwk.n)],
      [-2, fromB64url(jwk.e)],
    ]),
  };
}

function signWith(alg: Alg, key: KeyObject, data: Buffer): Buffer {
  if (alg === -8) return sign(null, data, key);
  if (alg === -7) return sign("sha256", data, { key, dsaEncoding: "der" });
  if (alg === -35) return sign("sha384", data, { key, dsaEncoding: "der" });
  return sign("sha256", data, key);
}

// ── Authenticator ───────────────────────────────────────────────────────────

export interface CeremonyOptions {
  origin?: string;
  /** Flags to set (default UP|UV, plus BE|BS for synced passkeys). */
  flags?: number;
  /** Overrides the RP ID hashed into authenticatorData. */
  rpId?: string;
  /** Overrides clientDataJSON entirely or partially. */
  clientData?: Record<string, unknown>;
  /** Overrides the challenge put into clientDataJSON (base64url). */
  challenge?: string;
}

export interface GetOptions extends CeremonyOptions {
  /** userHandle to return (default: the one stored at registration; null = omit). */
  userHandle?: string | null;
  /** Sign counter to report (default: own counter). */
  signCount?: number;
  /** Corrupt the signature. */
  badSignature?: boolean;
}

export interface CreateOptions extends CeremonyOptions {
  /** Credential ID put into authenticatorData (default: own ID). */
  authDataCredentialId?: Buffer;
  transports?: string[];
}

export class Authenticator {
  readonly credentialId: Buffer;
  readonly key: KeyPair;
  counter = 0;
  userHandle: string | null = null;
  rpId: string | null = null;

  constructor(
    public readonly alg: Alg = -7,
    /** true = counter increments (security key); false = always 0 (synced passkey). */
    public readonly counting = false,
    public readonly origin = "https://sessionplan.test",
  ) {
    this.credentialId = randomBytes(32);
    this.key = keyPair(alg);
  }

  private defaultFlags(): number {
    return FLAG_UP | FLAG_UV | (this.counting ? 0 : FLAG_BE | FLAG_BS);
  }

  private clientDataJSON(type: string, challenge: string, opts: CeremonyOptions): Buffer {
    const data = {
      type,
      challenge: opts.challenge ?? challenge,
      origin: opts.origin ?? this.origin,
      crossOrigin: false,
      ...opts.clientData,
    };
    return Buffer.from(JSON.stringify(data), "utf8");
  }

  private authData(rpId: string, flags: number, signCount: number, attested?: Buffer): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(signCount >>> 0, 0);
    const parts = [sha256(rpId), Buffer.from([flags]), counter];
    if (attested) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(attested.length, 0);
      parts.push(Buffer.alloc(16), len, attested, cbor(this.key.cose));
    }
    return Buffer.concat(parts);
  }

  /** navigator.credentials.create() + credentialToJSON() for the server's creation options. */
  create(publicKey: any, opts: CreateOptions = {}): any {
    const rpId: string = opts.rpId ?? publicKey.rp.id;
    const cdj = this.clientDataJSON("webauthn.create", publicKey.challenge, opts);
    if (this.counting) this.counter++;
    const authData = this.authData(rpId, (opts.flags ?? this.defaultFlags()) | FLAG_AT, this.counting ? this.counter : 0,
      opts.authDataCredentialId ?? this.credentialId);
    const attestationObject = cbor(new CborMap([
      ["fmt", "none"],
      ["attStmt", new CborMap([])],
      ["authData", authData],
    ]));
    this.userHandle = publicKey.user.id;
    this.rpId = rpId;
    return {
      id: b64url(this.credentialId),
      rawId: b64url(this.credentialId),
      type: "public-key",
      response: {
        clientDataJSON: b64url(cdj),
        attestationObject: b64url(attestationObject),
        transports: opts.transports ?? ["internal", "hybrid"],
      },
      authenticatorAttachment: "platform",
      clientExtensionResults: { credProps: { rk: true } },
    };
  }

  /** navigator.credentials.get() + credentialToJSON() for the server's request options. */
  get(publicKey: any, opts: GetOptions = {}): any {
    const rpId: string = opts.rpId ?? publicKey.rpId;
    const cdj = this.clientDataJSON("webauthn.get", publicKey.challenge, opts);
    if (this.counting) this.counter++;
    const signCount = opts.signCount ?? (this.counting ? this.counter : 0);
    const authData = this.authData(rpId, opts.flags ?? this.defaultFlags(), signCount);
    let signature = signWith(this.alg, this.key.privateKey, Buffer.concat([authData, sha256(cdj)]));
    if (opts.badSignature) {
      signature = Buffer.from(signature);
      signature[signature.length - 5] ^= 0x01;
    }
    const userHandle = opts.userHandle === undefined ? this.userHandle : opts.userHandle;
    return {
      id: b64url(this.credentialId),
      rawId: b64url(this.credentialId),
      type: "public-key",
      response: {
        clientDataJSON: b64url(cdj),
        authenticatorData: b64url(authData),
        signature: b64url(signature),
        userHandle,
      },
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
    };
  }
}
