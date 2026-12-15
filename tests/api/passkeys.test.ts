import { createHash } from "node:crypto";
import { request } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, startServer, type Json, type Res, type TestServer } from "./helpers";
import { Authenticator, FLAG_BE, FLAG_BS, FLAG_UP, FLAG_UV, b64url, fromB64url } from "./webauthn-sim";

/*
 * Passkeys (WebAuthn) end to end against the PHP API with a simulated
 * authenticator (tests/api/webauthn-sim.ts). The server runs with
 * SP_PUBLIC_URL=https://sessionplan.test, so the RP ID is "sessionplan.test"
 * and the only accepted origin is "https://sessionplan.test".
 * Tests in this file build on each other and run in order.
 */

const ORIGIN = "https://sessionplan.test";
const RP_ID = "sessionplan.test";
const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };

let server: TestServer;
let admin: Client;
let alice: Client;
let aliceId: number;
let bob: Client;
let bobId: number;

beforeAll(async () => {
  server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For", SP_PUBLIC_URL: `${ORIGIN}/` });
  admin = new Client(server);
  admin.adopt(await admin.post("/api/auth/setup", ADMIN));
  expect(admin.csrf).toBeTruthy();
  ({ client: alice, id: aliceId } = await createUser("alice"));
  ({ client: bob, id: bobId } = await createUser("bob"));
});

afterAll(async () => {
  await server?.stop();
});

async function createUser(key: string): Promise<{ client: Client; id: number }> {
  const res = await admin.post("/api/admin/users", { name: key, email: `${key}@example.org`, role: "user", password: PW });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const client = new Client(server);
  expect((await client.login(`${key}@example.org`, PW)).status).toBe(200);
  return { client, id: res.body.user.id };
}

function expectError(res: Res, status: number, code: string, passkey?: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
  expect(typeof res.body.message).toBe("string");
  if (passkey !== undefined) expect(res.body.passkey).toBe(passkey);
}

function loginHash(client: Client): string {
  const token = client.cookies.get("sp_session")!;
  return createHash("sha256").update(token).digest("hex");
}

/** Full registration: options → authenticator → POST me/passkeys. */
async function register(client: Client, auth: Authenticator, body: Record<string, unknown> = {}, createOpts = {}): Promise<Res> {
  const options = await client.post("/api/me/passkeys/options", {});
  expect(options.status, JSON.stringify(options.body)).toBe(200);
  return client.post("/api/me/passkeys", { credential: auth.create(options.body.publicKey, createOpts), ...body });
}

async function loginOptions(client: Client): Promise<Json> {
  const res = await client.post("/api/auth/passkey/options", {});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.publicKey;
}

/** Full login: options → authenticator → POST auth/passkey/login. */
async function passkeyLogin(client: Client, auth: Authenticator, getOpts = {}): Promise<Res> {
  const publicKey = await loginOptions(client);
  return client.adopt(await client.post("/api/auth/passkey/login", { credential: auth.get(publicKey, getOpts) }));
}

// ── Configuration ────────────────────────────────────────────────────────────

describe("configuration", () => {
  it("reports passkeys as enabled in auth/state", async () => {
    const res = await new Client(server).get("/api/auth/state");
    expect(res.body.passkeys).toEqual({ enabled: true });
  });

  it("is off without SP_PUBLIC_URL in production, with SP_PASSKEYS=0 and for IP hosts", async () => {
    const configs: Array<Record<string, string>> = [{ SP_ENV: "production" }, { SP_PASSKEYS: "0", SP_PUBLIC_URL: ORIGIN }, {}];
    for (const env of configs) {
      const other = await startServer(env);
      try {
        const anon = new Client(other);
        expect((await anon.get("/api/auth/state")).body.passkeys).toEqual({ enabled: false });
        expectError(await anon.post("/api/auth/passkey/options", {}), 404, "not_found");
        expectError(await anon.post("/api/auth/passkey/login", { credential: {} }), 404, "not_found");
        const first = new Client(other);
        first.adopt(await first.post("/api/auth/setup", ADMIN));
        const list = await first.get("/api/me/passkeys");
        expect(list.status).toBe(200);
        expect(list.body).toMatchObject({ passkeys: [], enabled: false, rpId: null, userHandle: null, max: 20 });
        expectError(await first.post("/api/me/passkeys/options", {}), 404, "not_found");
        expectError(await first.post("/api/me/passkeys", { credential: {} }), 404, "not_found");
      } finally {
        await other.stop();
      }
    }
  });

  it("derives the RP ID from the Host header in development", async () => {
    const other = await startServer({});
    try {
      // fetch() cannot override Host; use node:http.
      const body = await new Promise<string>((resolve, reject) => {
        const url = new URL(`${other.base}/api/auth/passkey/options`);
        const req = request(
          { host: url.hostname, port: url.port, path: url.pathname, method: "POST", headers: { Host: "localhost:5173", "X-Requested-With": "sessionplan" } },
          (res) => {
            let text = "";
            res.on("data", (chunk) => (text += chunk));
            res.on("end", () => resolve(text));
          },
        );
        req.on("error", reject);
        req.end();
      });
      expect(JSON.parse(body).publicKey.rpId).toBe("localhost");
    } finally {
      await other.stop();
    }
  });
});

// ── Registration ─────────────────────────────────────────────────────────────

describe("registration", () => {
  // Negative tests below would otherwise exhaust the per-person failure
  // bucket (10 per 15 minutes); that limit has its own test.
  beforeEach(() => {
    server.sql("DELETE FROM rate_limits WHERE bucket LIKE 'passkey-register:%'");
  });

  it("requires login and CSRF", async () => {
    expectError(await new Client(server).get("/api/me/passkeys"), 401, "unauthenticated");
    expectError(await alice.post("/api/me/passkeys/options", {}, { csrf: false }), 403, "csrf");
    expectError(await alice.post("/api/me/passkeys", {}, { csrf: false }), 403, "csrf");
  });

  it("lists no passkeys initially", async () => {
    const res = await alice.get("/api/me/passkeys");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ passkeys: [], enabled: true, rpId: RP_ID, userHandle: null, reauthRequired: false, max: 20 });
  });

  it("returns creation options for a fresh login without password", async () => {
    const res = await alice.post("/api/me/passkeys/options", {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const pk = res.body.publicKey;
    expect(pk.rp).toEqual({ id: RP_ID, name: "Sessionplan" });
    expect(pk.user.name).toBe("alice@example.org");
    expect(pk.user.displayName).toBe("alice");
    expect(fromB64url(pk.user.id)).toHaveLength(64);
    expect(fromB64url(pk.challenge)).toHaveLength(32);
    expect(pk.pubKeyCredParams).toEqual([
      { type: "public-key", alg: -8 },
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -257 },
    ]);
    expect(pk.authenticatorSelection).toEqual({ residentKey: "required", requireResidentKey: true, userVerification: "required" });
    expect(pk.attestation).toBe("none");
    expect(pk.timeout).toBe(300000);
    expect(pk.excludeCredentials).toEqual([]);
    expect(pk.extensions).toEqual({ credProps: true });
    expect(typeof res.body.expiresAt).toBe("string");
    // The user handle is stable and not derived from the numeric ID.
    const again = await alice.post("/api/me/passkeys/options", {});
    expect(again.body.publicKey.user.id).toBe(pk.user.id);
    expect(again.body.publicKey.challenge).not.toBe(pk.challenge);
    expect((await alice.get("/api/me/passkeys")).body.userHandle).toBe(pk.user.id);
    // Only the hash of the challenge is stored.
    const stored = server.sql("SELECT challenge_hash FROM webauthn_challenges WHERE user_id = ?", aliceId).rows.map((r: Json) => r.challenge_hash);
    expect(stored).not.toContain(pk.challenge);
  });

  it("keeps at most 5 pending registration challenges per person", async () => {
    for (let i = 0; i < 6; i++) await alice.post("/api/me/passkeys/options", {});
    const rows = server.sql("SELECT COUNT(*) AS n FROM webauthn_challenges WHERE user_id = ? AND purpose = 'register'", aliceId).rows;
    expect(Number(rows[0].n)).toBe(5);
  });

  it.each([
    ["ES256", -7 as const, false],
    ["Ed25519", -8 as const, true],
    ["RS256", -257 as const, true],
  ])("registers an %s passkey", async (_label, alg, counting) => {
    const auth = new Authenticator(alg, counting);
    const res = await register(alice, auth);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const pk = res.body.passkey;
    expect(pk).toMatchObject({
      name: "Passkey",
      credentialId: b64url(auth.credentialId),
      lastUsedAt: null,
      backupEligible: !counting,
      synced: !counting,
      transports: ["internal", "hybrid"],
      aaguid: null,
    });
    expect(typeof pk.id).toBe("number");
    const row = server.sql("SELECT alg, rp_id, uv_initialized FROM passkeys WHERE id = ?", pk.id).rows[0];
    expect(Number(row.alg)).toBe(alg);
    expect(row.rp_id).toBe(RP_ID);
    expect(Number(row.uv_initialized)).toBe(1);
  });

  it("stores a given name and filters unknown transports", async () => {
    const auth = new Authenticator(-7);
    const res = await register(alice, auth, { name: "  Laptop  " }, { transports: ["usb", "bogus", "usb", 5] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.passkey.name).toBe("Laptop");
    expect(res.body.passkey.transports).toEqual(["usb"]);
  });

  it("validates the name", async () => {
    const auth = new Authenticator(-7);
    for (const name of ["", "x".repeat(101), "a\u0007b", 5]) {
      const res = await register(alice, auth, { name });
      expectError(res, 422, "validation");
      expect(Object.keys(res.body.fields)).toEqual(["name"]);
    }
  });

  it("lists the passkeys and excludes them in new options", async () => {
    const list = await alice.get("/api/me/passkeys");
    expect(list.body.passkeys).toHaveLength(4);
    const options = await alice.post("/api/me/passkeys/options", {});
    const excluded = options.body.publicKey.excludeCredentials;
    expect(excluded).toHaveLength(4);
    expect(excluded[0]).toEqual({ type: "public-key", id: list.body.passkeys[0].credentialId, transports: ["internal", "hybrid"] });
  });

  it("rejects a credential that is already registered", async () => {
    const auth = new Authenticator(-7);
    expect((await register(bob, auth)).status).toBe(201);
    expectError(await register(bob, auth), 422, "validation", "duplicate");
    // Also across people: the credential ID is globally unique.
    expectError(await register(alice, auth), 422, "validation", "duplicate");
  });

  it("uses each challenge once and binds it to person and login", async () => {
    const auth = new Authenticator(-7);
    const options = await alice.post("/api/me/passkeys/options", {});
    const credential = auth.create(options.body.publicKey);
    // Another person cannot use Alice's challenge.
    expectError(await bob.post("/api/me/passkeys", { credential }), 422, "validation", "challenge_invalid");
    // Another login of the same person neither.
    const aliceTwo = new Client(server);
    await aliceTwo.login("alice@example.org", PW);
    expectError(await aliceTwo.post("/api/me/passkeys", { credential }), 422, "validation", "challenge_invalid");
    // The failed attempts burned the challenge (consumed before verification)? No:
    // a non-matching DELETE leaves it alone, so Alice can still use it once.
    expect((await alice.post("/api/me/passkeys", { credential })).status).toBe(201);
    expectError(await alice.post("/api/me/passkeys", { credential }), 422, "validation", "challenge_invalid");
  });

  it("rejects expired challenges and login challenges", async () => {
    const auth = new Authenticator(-7);
    const options = await alice.post("/api/me/passkeys/options", {});
    server.sql("UPDATE webauthn_challenges SET expires_at = ? WHERE user_id = ?", "2000-01-01T00:00:00Z", aliceId);
    expectError(await alice.post("/api/me/passkeys", { credential: auth.create(options.body.publicKey) }), 422, "validation", "challenge_invalid");
    const loginChallenge = await loginOptions(new Client(server));
    const credential = auth.create({ ...options.body.publicKey, challenge: loginChallenge.challenge });
    expectError(await alice.post("/api/me/passkeys", { credential }), 422, "validation", "challenge_invalid");
  });

  it.each([
    ["missing user verification", { flags: FLAG_UP }],
    ["missing user presence", { flags: FLAG_UV }],
    ["a foreign origin", { origin: "https://evil.example" }],
    ["an http origin of the same host", { origin: "http://sessionplan.test" }],
    ["a foreign RP ID", { rpId: "evil.example" }],
    ["crossOrigin true", { clientData: { crossOrigin: true } }],
    ["a get type", { clientData: { type: "webauthn.get" } }],
    ["a credential ID different from rawId", { authDataCredentialId: Buffer.alloc(32, 7) }],
  ])("rejects a registration with %s", async (_label, createOpts) => {
    const auth = new Authenticator(-7);
    expectError(await register(alice, auth, {}, createOpts), 422, "validation", "rejected");
  });

  it("rejects algorithms that were not offered (ES384)", async () => {
    expectError(await register(alice, new Authenticator(-35)), 422, "validation", "rejected");
  });

  it("rejects malformed credentials", async () => {
    const auth = new Authenticator(-7);
    const options = await alice.post("/api/me/passkeys/options", {});
    const good = auth.create(options.body.publicKey);
    const cases: Json[] = [
      undefined,
      "x",
      { ...good, type: "password" },
      { ...good, id: b64url(Buffer.alloc(32, 1)) },
      { ...good, rawId: "not base64url!" },
      { ...good, response: { ...good.response, clientDataJSON: 5 } },
      { ...good, response: { ...good.response, attestationObject: "" } },
      { ...good, response: { ...good.response, transports: "usb" } },
    ];
    for (const credential of cases) {
      const res = await alice.post("/api/me/passkeys", { credential });
      expectError(res, 422, "validation", "malformed");
      expect(Object.keys(res.body.fields)).toEqual(["credential"]);
    }
    expectError(await alice.post("/api/me/passkeys", undefined, { raw: "{" }), 400, "bad_request");
  });

  it("limits failed registrations per person", async () => {
    const auth = new Authenticator(-7);
    for (let i = 0; i < 10; i++) {
      expectError(await register(alice, auth, {}, { origin: "https://evil.example" }), 422, "validation", "rejected");
    }
    const res = await register(alice, auth);
    expectError(res, 429, "rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    // Other people are not affected.
    expect((await register(bob, new Authenticator(-7))).status).toBe(201);
  });

  it("asks for the password when the login is older than 10 minutes", async () => {
    const client = new Client(server);
    await client.login("bob@example.org", PW);
    server.sql("UPDATE logins SET created_at = ? WHERE token_hash = ?", "2000-01-01T00:00:00Z", loginHash(client));
    expect((await client.get("/api/me/passkeys")).body.reauthRequired).toBe(true);
    const missing = await client.post("/api/me/passkeys/options", {});
    expectError(missing, 422, "validation");
    expect(Object.keys(missing.body.fields)).toEqual(["currentPassword"]);
    const wrong = await client.post("/api/me/passkeys/options", { currentPassword: "wrong-password" });
    expectError(wrong, 422, "validation");
    expect(wrong.body.fields.currentPassword).toMatch(/falsch/);
    const right = await client.post("/api/me/passkeys/options", { currentPassword: PW });
    expect(right.status, JSON.stringify(right.body)).toBe(200);
    // Failures count in the person's password bucket (shared with /me/password).
    const bucket = server.sql("SELECT hits FROM rate_limits WHERE bucket LIKE 'password:user:%'").rows;
    expect(bucket.map((r: Json) => Number(r.hits))).toContain(2);
  });

  it("limits the number of passkeys to 20", async () => {
    const carol = await createUser("carol");
    const now = "2026-01-01T00:00:00Z";
    for (let i = 0; i < 20; i++) {
      server.sql(
        "INSERT INTO passkeys (user_id, credential_id, credential_hash, rp_id, public_key, alg, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        carol.id, `cred${i}`, `${i}`.padStart(64, "0"), RP_ID, "AA", -7, `Key ${i}`, now,
      );
    }
    const res = await carol.client.post("/api/me/passkeys/options", {});
    expectError(res, 422, "validation");
    expect(res.body.message).toMatch(/20/);
  });
});

// ── Login ────────────────────────────────────────────────────────────────────

describe("login", () => {
  let auth: Authenticator;
  let counter: Authenticator;

  beforeAll(async () => {
    auth = new Authenticator(-7);
    expect((await register(alice, auth)).status).toBe(201);
    counter = new Authenticator(-8, true);
    expect((await register(alice, counter)).status).toBe(201);
  });

  it("requires X-Requested-With", async () => {
    expectError(await new Client(server).post("/api/auth/passkey/options", {}, { xrw: false }), 403, "csrf");
    expectError(await new Client(server).post("/api/auth/passkey/login", {}, { xrw: false }), 403, "csrf");
  });

  it("returns request options without allowCredentials", async () => {
    const res = await new Client(server).post("/api/auth/passkey/options", {});
    expect(res.status).toBe(200);
    expect(res.body.publicKey).toMatchObject({ rpId: RP_ID, timeout: 300000, userVerification: "required", allowCredentials: [] });
    expect(fromB64url(res.body.publicKey.challenge)).toHaveLength(32);
    expect(typeof res.body.expiresAt).toBe("string");
  });

  it("logs in usernameless and creates a normal login", async () => {
    const client = new Client(server);
    const res = await passkeyLogin(client, auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.user).toMatchObject({ id: aliceId, email: "alice@example.org" });
    expect(typeof res.body.csrfToken).toBe("string");
    expect(res.setCookies.join(";")).toMatch(/sp_session=/);
    const me = await client.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(aliceId);
    // CSRF works with the new token.
    expect((await client.post("/api/me/passkeys/options", {})).status).toBe(200);
    const passkey = (await client.get("/api/me/passkeys")).body.passkeys.find((p: Json) => p.credentialId === b64url(auth.credentialId));
    expect(passkey.lastUsedAt).not.toBeNull();
  });

  it("keeps the counter increasing and rejects regressions", async () => {
    expect((await passkeyLogin(new Client(server), counter)).status).toBe(200);
    expect((await passkeyLogin(new Client(server), counter)).status).toBe(200);
    const stored = Number(server.sql("SELECT sign_count FROM passkeys WHERE credential_id = ?", b64url(counter.credentialId)).rows[0].sign_count);
    expect(stored).toBe(counter.counter);
    expectError(await passkeyLogin(new Client(server), counter, { signCount: stored }), 401, "unauthenticated", "rejected");
    expectError(await passkeyLogin(new Client(server), counter, { signCount: 0 }), 401, "unauthenticated", "rejected");
    // Synced passkeys (always 0) pass every time.
    expect((await passkeyLogin(new Client(server), auth)).status).toBe(200);
    expect((await passkeyLogin(new Client(server), auth)).status).toBe(200);
  });

  it("rejects replaying a login response", async () => {
    const client = new Client(server);
    const publicKey = await loginOptions(client);
    const credential = auth.get(publicKey);
    expect((await client.post("/api/auth/passkey/login", { credential })).status).toBe(200);
    expectError(await new Client(server).post("/api/auth/passkey/login", { credential }), 401, "unauthenticated", "challenge_invalid");
  });

  it("rejects expired and registration challenges", async () => {
    const client = new Client(server);
    const publicKey = await loginOptions(client);
    server.sql("UPDATE webauthn_challenges SET expires_at = ? WHERE purpose = 'login'", "2000-01-01T00:00:00Z");
    expectError(await client.post("/api/auth/passkey/login", { credential: auth.get(publicKey) }), 401, "unauthenticated", "challenge_invalid");
    const reg = await alice.post("/api/me/passkeys/options", {});
    const credential = auth.get({ rpId: RP_ID, challenge: reg.body.publicKey.challenge });
    expectError(await client.post("/api/auth/passkey/login", { credential }), 401, "unauthenticated", "challenge_invalid");
  });

  it("reports unknown credentials", async () => {
    expectError(await passkeyLogin(new Client(server), new Authenticator(-7)), 401, "unauthenticated", "unknown_credential");
  });

  it.each([
    ["a bad signature", { badSignature: true }],
    ["missing user verification", { flags: FLAG_UP | FLAG_BE | FLAG_BS }],
    ["missing user presence", { flags: FLAG_UV | FLAG_BE | FLAG_BS }],
    ["backup state without eligibility", { flags: FLAG_UP | FLAG_UV | FLAG_BS }],
    ["a foreign origin", { origin: "https://evil.example" }],
    ["a foreign RP ID", { rpId: "evil.example" }],
    ["crossOrigin true", { clientData: { crossOrigin: true } }],
    ["topOrigin", { clientData: { topOrigin: "https://evil.example" } }],
    ["a create type", { clientData: { type: "webauthn.create" } }],
    ["a missing userHandle", { userHandle: null }],
    ["a different userHandle", { userHandle: b64url(Buffer.alloc(64, 1)) }],
  ])("rejects a login with %s", async (_label, getOpts) => {
    expectError(await passkeyLogin(new Client(server), auth, getOpts), 401, "unauthenticated", "rejected");
  });

  it("rejects malformed login bodies", async () => {
    const client = new Client(server);
    const publicKey = await loginOptions(client);
    const good = auth.get(publicKey);
    for (const credential of [
      null,
      { ...good, id: b64url(Buffer.alloc(32)) },
      { ...good, response: { ...good.response, signature: "" } },
      { ...good, response: { ...good.response, authenticatorData: 7 } },
      { ...good, response: { ...good.response, userHandle: "!!" } },
    ]) {
      const res = await client.post("/api/auth/passkey/login", { credential });
      expectError(res, 422, "validation", "malformed");
    }
    expectError(await client.post("/api/auth/passkey/login", undefined, { raw: "[]" }), 400, "bad_request");
  });

  it("rejects passkeys bound to another RP ID (domain change)", async () => {
    const other = new Authenticator(-7);
    const res = await register(alice, other);
    server.sql("UPDATE passkeys SET rp_id = ? WHERE id = ?", "old.example", res.body.passkey.id);
    expectError(await passkeyLogin(new Client(server), other), 401, "unauthenticated", "rejected");
  });

  it("rejects deactivated people and works again after reactivation", async () => {
    const dave = await createUser("dave");
    const daveKey = new Authenticator(-7);
    expect((await register(dave.client, daveKey)).status).toBe(201);
    expect((await admin.patch(`/api/admin/users/${dave.id}`, { isActive: false })).status).toBe(200);
    expectError(await passkeyLogin(new Client(server), daveKey), 401, "unauthenticated", "rejected");
    expect((await admin.patch(`/api/admin/users/${dave.id}`, { isActive: true })).status).toBe(200);
    expect((await passkeyLogin(new Client(server), daveKey)).status).toBe(200);
  });

  it("works while the e-mail address is locked and clears that lock", async () => {
    for (let i = 0; i < 10; i++) {
      expect((await new Client(server).login("alice@example.org", "wrong-password")).status).toBe(401);
    }
    const locked = await new Client(server).login("alice@example.org", PW);
    expectError(locked, 429, "rate_limited");
    expect((await passkeyLogin(new Client(server), auth)).status).toBe(200);
    expect((await new Client(server).login("alice@example.org", PW)).status).toBe(200);
  });

  it("limits failed passkey logins per IP", async () => {
    const client = new Client(server);
    const stranger = new Authenticator(-7);
    for (let i = 0; i < 10; i++) {
      expectError(await passkeyLogin(client, stranger), 401, "unauthenticated", "unknown_credential");
    }
    const res = await passkeyLogin(client, auth);
    expectError(res, 429, "rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    // Other IPs are not affected.
    expect((await passkeyLogin(new Client(server), auth)).status).toBe(200);
  });

  it("limits login options per IP (every request counts)", async () => {
    const client = new Client(server);
    for (let i = 0; i < 60; i++) {
      expect((await client.post("/api/auth/passkey/options", {})).status).toBe(200);
    }
    const res = await client.post("/api/auth/passkey/options", {});
    expectError(res, 429, "rate_limited");
    expect(res.headers.get("retry-after")).toBeTruthy();
  });
});

// ── Management ───────────────────────────────────────────────────────────────

describe("rename and delete", () => {
  let auth: Authenticator;
  let id: number;

  beforeAll(async () => {
    auth = new Authenticator(-7);
    const res = await register(bob, auth);
    id = res.body.passkey.id;
  });

  it("renames own passkeys only", async () => {
    const res = await bob.patch(`/api/me/passkeys/${id}`, { name: " Handy " });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.passkey).toMatchObject({ id, name: "Handy" });
    expectError(await alice.patch(`/api/me/passkeys/${id}`, { name: "Mine" }), 404, "not_found");
    expectError(await bob.patch("/api/me/passkeys/abc", { name: "x" }), 400, "bad_request");
    expectError(await bob.patch(`/api/me/passkeys/${id}`, { name: "" }), 422, "validation");
    expectError(await bob.patch(`/api/me/passkeys/${id}`, { name: "x" }, { csrf: false }), 403, "csrf");
  });

  it("deletes own passkeys; a deleted passkey is unknown afterwards", async () => {
    expectError(await alice.del(`/api/me/passkeys/${id}`), 404, "not_found");
    expectError(await bob.del("/api/me/passkeys/0"), 400, "bad_request");
    expectError(await bob.del(`/api/me/passkeys/${id}`, undefined, { csrf: false }), 403, "csrf");
    expect((await bob.del(`/api/me/passkeys/${id}`)).body).toEqual({ ok: true });
    expectError(await bob.del(`/api/me/passkeys/${id}`), 404, "not_found");
    expectError(await passkeyLogin(new Client(server), auth), 401, "unauthenticated", "unknown_credential");
  });

  it("answers GET on the options path with 405", async () => {
    const res = await bob.get("/api/me/passkeys/options");
    expect(res.status).toBe(405);
  });
});

describe("admin", () => {
  it("shows passkeyCount in the user list", async () => {
    const res = await admin.get("/api/admin/users");
    const byEmail = Object.fromEntries(res.body.users.map((u: Json) => [u.email, u]));
    expect(byEmail["alice@example.org"].passkeyCount).toBeGreaterThan(3);
    expect(byEmail["ada@example.org"].passkeyCount).toBe(0);
  });

  it("deletes all passkeys of a person", async () => {
    const before = Number(server.sql("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?", bobId).rows[0].n);
    expect(before).toBeGreaterThan(0);
    expectError(await bob.del(`/api/admin/users/${bobId}/passkeys`), 403, "forbidden");
    expectError(await admin.del(`/api/admin/users/${bobId}/passkeys`, undefined, { csrf: false }), 403, "csrf");
    expectError(await admin.del("/api/admin/users/x/passkeys"), 400, "bad_request");
    expectError(await admin.del("/api/admin/users/999999/passkeys"), 404, "not_found");
    const res = await admin.del(`/api/admin/users/${bobId}/passkeys`);
    expect(res.body).toEqual({ ok: true, deleted: before });
    expect((await bob.get("/api/me/passkeys")).body.passkeys).toEqual([]);
    const users = (await admin.get("/api/admin/users")).body.users;
    expect(users.find((u: Json) => u.id === bobId).passkeyCount).toBe(0);
  });

  it("removes passkeys and challenges when a person is deleted", async () => {
    const erin = await createUser("erin");
    expect((await register(erin.client, new Authenticator(-7))).status).toBe(201);
    await erin.client.post("/api/me/passkeys/options", {});
    expect((await admin.del(`/api/admin/users/${erin.id}`)).status).toBe(200);
    expect(server.sql("SELECT id FROM passkeys WHERE user_id = ?", erin.id).rows).toEqual([]);
    expect(server.sql("SELECT challenge_hash FROM webauthn_challenges WHERE user_id = ?", erin.id).rows).toEqual([]);
  });

  it("drops registration challenges on logout", async () => {
    const client = new Client(server);
    await client.login("alice@example.org", PW);
    await client.post("/api/me/passkeys/options", {});
    const hash = loginHash(client);
    expect(server.sql("SELECT challenge_hash FROM webauthn_challenges WHERE login_hash = ?", hash).rows).toHaveLength(1);
    expect((await client.post("/api/auth/logout", {})).status).toBe(200);
    expect(server.sql("SELECT challenge_hash FROM webauthn_challenges WHERE login_hash = ?", hash).rows).toEqual([]);
  });
});
