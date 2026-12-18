import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, withOwnerPerson, workshop, type Json, type TestServer } from "./helpers";

/*
 * Integration tests for the Sessionplan API (docs/API.md).
 *
 * The main server trusts X-Forwarded-For (SP_TRUSTED_PROXY_HEADER) so every
 * simulated client gets its own IP and rate limits do not leak between tests.
 * Tests in this file build on each other and run in order.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };

let server: TestServer;
let admin: Client;
const users: Record<string, { id: number; email: string; client: Client }> = {};

beforeAll(async () => {
  server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
});

afterAll(async () => {
  await server?.stop();
});

function anon() {
  return new Client(server);
}

async function createUser(key: string, role: "user" | "admin" = "user") {
  const email = `${key}@example.org`;
  const res = await admin.post("/api/admin/users", { name: key[0].toUpperCase() + key.slice(1), email, role, password: PW });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const client = new Client(server);
  expect((await client.login(email, PW)).status).toBe(200);
  users[key] = { id: res.body.user.id, email, client };
  return users[key];
}

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
  expect(typeof res.body.message).toBe("string");
}

// ── Bootstrap & setup ────────────────────────────────────────────────────────

describe("bootstrap and setup", () => {
  it("reports the initial state with the required headers", async () => {
    const res = await anon().get("/api/auth/state");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(res.body).toEqual({
      setupRequired: true,
      setupTokenRequired: false,
      registration: { mode: "invite", allowedDomains: [] },
      branding: { appName: "Sessionplan", logoDataUrl: null, accentColor: null, loginMessage: "", fontFamily: null },
      user: null,
      csrfToken: null,
      prefs: null,
      limits: { attachmentMaxBytes: 10 * 1024 * 1024 },
      passkeys: { enabled: false },
      mcp: { enabled: true },
      features: { history: true },
    });
  });

  it("requires X-Requested-With on setup", async () => {
    const res = await anon().post("/api/auth/setup", ADMIN, { xrw: false });
    expectError(res, 403, "csrf");
  });

  it("validates setup input", async () => {
    const res = await anon().post("/api/auth/setup", { ...ADMIN, password: "short", email: "nope" });
    expectError(res, 422, "validation");
    expect(Object.keys(res.body.fields).sort()).toEqual(["email", "password"]);
  });

  it("creates the first admin and logs in", async () => {
    admin = new Client(server);
    const res = admin.adopt(await admin.post("/api/auth/setup", { ...ADMIN, email: " Ada@Example.org " }));
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ name: "Ada Admin", email: "ada@example.org", role: "admin", isActive: true });
    expect(res.body.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const cookie = res.setCookies.find((c) => c.startsWith("sp_session="));
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/path=\//i);
    expect(cookie).toMatch(/Max-Age=2592000/);
    expect(cookie).not.toMatch(/Secure/i);
  });

  it("reports the logged-in state", async () => {
    const res = await admin.get("/api/auth/state");
    expect(res.body.setupRequired).toBe(false);
    expect(res.body.user.email).toBe("ada@example.org");
    expect(res.body.csrfToken).toBe(admin.csrf);
    expect(res.body.prefs).toBeNull();
  });

  it("refuses a second setup", async () => {
    const res = await anon().post("/api/auth/setup", { ...ADMIN, email: "other@example.org" });
    expectError(res, 409, "setup_done");
  });
});

describe("setup with SP_SETUP_TOKEN", () => {
  let tokenServer: TestServer;
  beforeAll(async () => {
    tokenServer = await startServer({ SP_SETUP_TOKEN: "correct-horse-battery-staple" });
  });
  afterAll(async () => {
    await tokenServer?.stop();
  });

  it("requires the token", async () => {
    const c = new Client(tokenServer);
    expect((await c.get("/api/auth/state")).body.setupTokenRequired).toBe(true);
    expectError(await c.post("/api/auth/setup", ADMIN), 403, "forbidden");
    expectError(await c.post("/api/auth/setup", { ...ADMIN, setupToken: "wrong" }), 403, "forbidden");
    expectError(await c.post("/api/auth/setup", { ...ADMIN, setupToken: 42 }), 403, "forbidden");
    const ok = c.adopt(await c.post("/api/auth/setup", { ...ADMIN, setupToken: "correct-horse-battery-staple" }));
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe("admin");
    expectError(await c.post("/api/auth/setup", { ...ADMIN, setupToken: "correct-horse-battery-staple" }), 409, "setup_done");
    expect((await c.get("/api/auth/state")).body.setupRequired).toBe(false);
  });
});

// ── Login, logout, CSRF, rate limits ─────────────────────────────────────────

describe("login and logout", () => {
  it("logs out and invalidates the cookie", async () => {
    const c = new Client(server);
    expect((await c.login(ADMIN.email, ADMIN.password)).status).toBe(200);
    const oldCookie = c.cookies.get("sp_session")!;
    expectError(await c.post("/api/auth/logout", undefined, { csrf: false }), 403, "csrf");
    expectError(await c.post("/api/auth/logout", undefined, { csrf: "x".repeat(43) }), 403, "csrf");
    const out = await c.post("/api/auth/logout");
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true });
    expect(c.cookies.has("sp_session")).toBe(false);
    expectError(await c.get("/api/me"), 401, "unauthenticated");
    // The old cookie value is dead on the server, too.
    c.cookies.set("sp_session", oldCookie);
    expectError(await c.get("/api/me"), 401, "unauthenticated");
    const state = await c.get("/api/auth/state");
    expect(state.body.user).toBeNull();
    expect(state.body.csrfToken).toBeNull();
  });

  it("rejects wrong credentials with one generic message", async () => {
    const c = new Client(server);
    const wrong = await c.login(ADMIN.email, "wrong-password");
    expectError(wrong, 401, "unauthenticated");
    expect(wrong.body.message).toBe("E-Mail oder Passwort ist falsch.");
    const unknown = await c.login("nobody@example.org", "wrong-password");
    expectError(unknown, 401, "unauthenticated");
    expect(unknown.body.message).toBe(wrong.body.message);
    expectError(await c.post("/api/auth/login", { email: "", password: "" }), 422, "validation");
    // NUL bytes: same answer for known and unknown emails (password_hash() would throw).
    expectError(await c.login(ADMIN.email, "a\u0000b"), 401, "unauthenticated");
    expectError(await c.login("nobody@example.org", "a\u0000b"), 401, "unauthenticated");
  });

  it("requires X-Requested-With on login", async () => {
    expectError(await anon().post("/api/auth/login", { email: ADMIN.email, password: ADMIN.password }, { xrw: false }), 403, "csrf");
  });

  it("issues a new token on every login (no fixation)", async () => {
    const c = new Client(server);
    await c.login(ADMIN.email, ADMIN.password);
    const first = c.cookies.get("sp_session")!;
    const firstCsrf = c.csrf;
    await c.login(ADMIN.email, ADMIN.password);
    const second = c.cookies.get("sp_session")!;
    expect(second).not.toBe(first);
    expect(c.csrf).not.toBe(firstCsrf);
    expect((await c.get("/api/me")).status).toBe(200);
    const stale = new Client(server);
    stale.cookies.set("sp_session", first);
    expectError(await stale.get("/api/me"), 401, "unauthenticated");
  });

  it("ignores garbage cookies", async () => {
    const c = new Client(server);
    c.cookies.set("sp_session", "not-a-token");
    expectError(await c.get("/api/me"), 401, "unauthenticated");
  });
});

describe("rate limits", () => {
  it("blocks after 10 failed logins per email and per IP", async () => {
    const attacker = new Client(server, "10.250.0.1");
    for (let i = 0; i < 10; i++) {
      expectError(await attacker.login("victim@example.org", `wrong-${i}`), 401, "unauthenticated");
    }
    const blocked = await attacker.login("victim@example.org", "wrong");
    expectError(blocked, 429, "rate_limited");
    const retry = Number(blocked.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(900);
    // Same IP, other email → IP bucket.
    expectError(await attacker.login("someone@example.org", "wrong"), 429, "rate_limited");
    // Other IP, same email → email bucket.
    expectError(await new Client(server, "10.250.0.2").login("victim@example.org", "wrong"), 429, "rate_limited");
    // Other IP, other email → not limited.
    expectError(await new Client(server, "10.250.0.3").login("someone@example.org", "wrong"), 401, "unauthenticated");
  });

  it("uses REMOTE_ADDR when no proxy header is configured", async () => {
    const plain = await startServer();
    try {
      for (let i = 0; i < 10; i++) {
        const c = new Client(plain, `192.0.2.${i + 1}`); // spoofed header is ignored
        expectError(await c.login(`user${i}@example.org`, "wrong-password"), 401, "unauthenticated");
      }
      expectError(await new Client(plain, "192.0.2.99").login("fresh@example.org", "wrong-password"), 429, "rate_limited");
      // Looks like a reverse proxy without SP_TRUSTED_PROXY_HEADER: the server logs a hint.
      expect(plain.output()).toMatch(/SP_TRUSTED_PROXY_HEADER/);
    } finally {
      await plain.stop();
    }
  });
});

describe("client IP behind a proxy", () => {
  const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
  const loginIp = async (xff: string) => {
    const c = new Client(server, xff);
    expect((await c.login(ADMIN.email, ADMIN.password)).status).toBe(200);
    return server.sql("SELECT ip FROM logins WHERE token_hash = ?", hashOf(c.cookies.get("sp_session")!)).rows[0].ip;
  };

  it("uses the entry the proxy appended, not the client-supplied ones", async () => {
    // nginx $proxy_add_x_forwarded_for, Traefik, Caddy: "<client header>, <real address>".
    expect(await loginIp("1.2.3.4, 203.0.113.50")).toBe("203.0.113.50");
    expect(await loginIp(" 9.9.9.9 ,, 203.0.113.51 ")).toBe("203.0.113.51");
    expect(await loginIp("203.0.113.52:4711")).toBe("203.0.113.52");
    expect(await loginIp("[2001:db8::7]:443")).toBe("2001:db8::7");
  });

  it("cannot be spoofed to escape the IP rate limit", async () => {
    for (let i = 0; i < 10; i++) {
      const c = new Client(server, `198.18.${i}.1, 203.0.113.60`);
      expectError(await c.login(`spoof${i}@example.org`, "wrong-password"), 401, "unauthenticated");
    }
    expectError(await new Client(server, "198.18.99.1, 203.0.113.60").login("spoof-x@example.org", "wrong-password"), 429, "rate_limited");
    expectError(await new Client(server, "203.0.113.60").login("spoof-y@example.org", "wrong-password"), 429, "rate_limited");
  });

  it("limits IPv6 clients per /64 prefix", async () => {
    for (let i = 1; i <= 10; i++) {
      const c = new Client(server, `2001:db8:1:2::${i.toString(16)}`);
      expectError(await c.login(`v6-${i}@example.org`, "wrong-password"), 401, "unauthenticated");
    }
    expectError(await new Client(server, "2001:db8:1:2:ffff:ffff:ffff:ffff").login("v6-x@example.org", "wrong-password"), 429, "rate_limited");
    expectError(await new Client(server, "2001:db8:1:3::1").login("v6-y@example.org", "wrong-password"), 401, "unauthenticated");
  });

  it("does not count successful logins against the IP", async () => {
    const ip = "203.0.113.70";
    for (let i = 0; i < 12; i++) {
      expect((await new Client(server, ip).login(ADMIN.email, ADMIN.password)).status).toBe(200);
    }
    for (let i = 0; i < 10; i++) {
      expectError(await new Client(server, ip).login(`succ${i}@example.org`, "wrong-password"), 401, "unauthenticated");
    }
    expectError(await new Client(server, ip).login(ADMIN.email, ADMIN.password), 429, "rate_limited");
  });

  it("counts invalid registration bodies as failed attempts", async () => {
    const c = new Client(server, "203.0.113.80");
    for (let i = 0; i < 10; i++) {
      expectError(await c.post("/api/auth/register", undefined, { raw: "{broken" }), 400, "bad_request");
    }
    expectError(await c.post("/api/auth/register", undefined, { raw: "{broken" }), 429, "rate_limited");
  });
});

describe("rate limits under concurrency", () => {
  let busy: TestServer;
  const parallel = <T,>(n: number, fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
  const statuses = (results: Array<{ status: number }>) =>
    results.reduce<Record<number, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});

  beforeAll(async () => {
    busy = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For", PHP_CLI_SERVER_WORKERS: "16" });
    const c = new Client(busy);
    expect(c.adopt(await c.post("/api/auth/setup", ADMIN)).status).toBe(200);
  });
  afterAll(async () => {
    await busy?.stop();
  });

  it("checks at most 10 passwords per email, however many requests run in parallel", async () => {
    const results = await parallel(30, (i) => new Client(busy, `10.200.${i}.1`).login(ADMIN.email, `wrong-${i}`));
    expect(statuses(results)).toEqual({ 401: 10, 429: 20 });
    expectError(await new Client(busy, "10.201.0.1").login(ADMIN.email, ADMIN.password), 429, "rate_limited");
  });

  it("checks at most 10 attempts per IP in parallel", async () => {
    const results = await parallel(30, (i) => new Client(busy, "10.202.0.1").login(`p${i}@example.org`, "wrong-password"));
    expect(statuses(results)).toEqual({ 401: 10, 429: 20 });
  });

  it("applies the same to guarded endpoints (registration)", async () => {
    const results = await parallel(25, (i) =>
      new Client(busy, "10.203.0.1").post("/api/auth/register", { name: "X", email: `r${i}@example.org`, password: PW }),
    );
    // Invite mode without invitation → 403, which counts as a failed attempt.
    expect(statuses(results)).toEqual({ 403: 10, 429: 15 });
  });
});

describe("CSRF on authenticated endpoints", () => {
  it("requires the login's CSRF token for unsafe methods", async () => {
    expectError(await admin.post("/api/sessions", {}, { csrf: false }), 403, "csrf");
    expectError(await admin.post("/api/sessions", {}, { csrf: "A".repeat(43) }), 403, "csrf");
    expectError(await admin.put("/api/me/prefs", {}, { csrf: false }), 403, "csrf");
    // Another login's token does not work either.
    const other = new Client(server);
    await other.login(ADMIN.email, ADMIN.password);
    expectError(await admin.post("/api/sessions", {}, { csrf: other.csrf! }), 403, "csrf");
    // GET needs no token.
    expect((await admin.get("/api/sessions", { csrf: false })).status).toBe(200);
  });

  it("answers 401 before CSRF when not logged in", async () => {
    expectError(await anon().post("/api/sessions", {}), 401, "unauthenticated");
  });
});

// ── Users & registration ─────────────────────────────────────────────────────

describe("admin creates users", () => {
  it("creates users", async () => {
    await createUser("alice");
    await createUser("bob");
    await createUser("carol");
    await createUser("dave");
    expect(users.alice.id).toBeGreaterThan(1);
  });

  it("validates user creation", async () => {
    expectError(await admin.post("/api/admin/users", { name: "X", email: "alice@example.org", role: "user", password: PW }), 422, "validation");
    const res = await admin.post("/api/admin/users", { name: "", email: "x@example.org", role: "boss", password: "short" });
    expectError(res, 422, "validation");
    expect(Object.keys(res.body.fields).sort()).toEqual(["name", "password", "role"]);
  });

  it("is admin-only", async () => {
    expectError(await users.alice.client.get("/api/admin/users"), 403, "forbidden");
    expectError(await users.alice.client.post("/api/admin/invites", { role: "admin" }), 403, "forbidden");
    expectError(await anon().get("/api/admin/users"), 401, "unauthenticated");
  });
});

describe("login lifetime", () => {
  const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

  it("extends the login at most once per hour (sliding)", async () => {
    const c = new Client(server);
    await c.login("alice@example.org", PW);
    const hash = hashOf(c.cookies.get("sp_session")!);
    // Fresh login: no refresh, no new cookie.
    expect((await c.get("/api/me")).setCookies).toEqual([]);
    server.sql("UPDATE logins SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?", "2000-01-01T00:00:00Z", "2099-01-01T00:00:00Z", hash);
    const res = await c.get("/api/me");
    expect(res.status).toBe(200);
    expect(res.setCookies.some((s) => s.startsWith("sp_session=") && /Max-Age=2592000/.test(s))).toBe(true);
    const row = server.sql("SELECT last_seen_at, expires_at FROM logins WHERE token_hash = ?", hash).rows[0];
    const days = (Date.parse(row.expires_at) - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
    expect(row.last_seen_at).not.toBe("2000-01-01T00:00:00Z");
  });

  it("rejects and clears expired logins", async () => {
    const c = new Client(server);
    await c.login("alice@example.org", PW);
    const hash = hashOf(c.cookies.get("sp_session")!);
    server.sql("UPDATE logins SET expires_at = ? WHERE token_hash = ?", "2000-01-01T00:00:00Z", hash);
    expectError(await c.get("/api/me"), 401, "unauthenticated");
    expect(c.cookies.has("sp_session")).toBe(false);
    expect(server.sql("SELECT token_hash FROM logins WHERE token_hash = ?", hash).rows).toEqual([]);
  });

  it("stores only token hashes and rehashes outdated password hashes", async () => {
    const c = new Client(server);
    await c.login("bob@example.org", PW);
    const token = c.cookies.get("sp_session")!;
    expect(server.sql("SELECT token_hash FROM logins WHERE token_hash = ?", token).rows).toEqual([]);
    expect(server.sql("SELECT token_hash FROM logins WHERE token_hash = ?", hashOf(token)).rows).toHaveLength(1);

    const weak = "$2y$04$oA.Y2Ib.4euB1Xmumzl7Yeh0DrfM0cqVIUDziROGf6wTA3OI8RXo.";
    server.sql("UPDATE users SET password_hash = ? WHERE email = ?", weak, "bob@example.org");
    expect((await new Client(server).login("bob@example.org", PW)).status).toBe(200);
    const stored = server.sql("SELECT password_hash FROM users WHERE email = ?", "bob@example.org").rows[0].password_hash;
    expect(stored).not.toBe(weak);
    expect(stored).toMatch(/^\$2y\$1\d\$/);
  });

  it("uses __Host- cookies in secure mode and ignores the plain name there", async () => {
    const secure = await startServer({ SP_FORCE_SECURE_COOKIE: "1" });
    try {
      const c = new Client(secure);
      const res = c.adopt(await c.post("/api/auth/setup", ADMIN));
      expect(res.status).toBe(200);
      const cookie = res.setCookies.find((s) => s.startsWith("__Host-sp_session="));
      expect(cookie).toMatch(/;\s*secure/i);
      expect(cookie).toMatch(/path=\//i);
      expect(cookie).not.toMatch(/domain=/i);
      expect((await c.get("/api/me")).status).toBe(200);
      const tossed = new Client(secure);
      tossed.cookies.set("sp_session", c.cookies.get("__Host-sp_session")!);
      expectError(await tossed.get("/api/me"), 401, "unauthenticated");
    } finally {
      await secure.stop();
    }
  });
});

describe("registration", () => {
  it("is closed without invitation in invite mode", async () => {
    const res = await anon().post("/api/auth/register", { name: "Eve", email: "eve@example.org", password: PW });
    expectError(res, 403, "forbidden");
  });

  it("requires X-Requested-With", async () => {
    expectError(await anon().post("/api/auth/register", { name: "Eve", email: "eve@example.org", password: PW }, { xrw: false }), 403, "csrf");
  });

  it("registers with an email-bound invitation exactly once", async () => {
    const created = await admin.post("/api/admin/invites", { email: "Eve@Example.org", role: "user" });
    expect(created.status).toBe(201);
    expect(created.body.invite).toMatchObject({ email: "eve@example.org", role: "user", usedAt: null, usedBy: null });
    expect(created.body.invite.createdBy).toEqual({ id: admin.user.id, name: "Ada Admin", avatarUrl: null });
    const token = created.body.token as string;
    const days = (Date.parse(created.body.invite.expiresAt) - Date.parse(created.body.invite.createdAt)) / 86400000;
    expect(days).toBe(14);

    expect((await anon().get(`/api/auth/invite/${token}`)).body).toEqual({ valid: true, email: "eve@example.org", role: "user" });

    const mismatch = await anon().post("/api/auth/register", { name: "Eve", email: "mallory@example.org", password: PW, inviteToken: token });
    expectError(mismatch, 422, "validation");
    expect(mismatch.body.fields.email).toBeDefined();

    const eve = new Client(server);
    const ok = eve.adopt(await eve.post("/api/auth/register", { name: "Eve", email: "eve@example.org", password: PW, inviteToken: token }));
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ email: "eve@example.org", role: "user" });
    expect((await eve.get("/api/me")).status).toBe(200);

    const again = await anon().post("/api/auth/register", { name: "Eve2", email: "eve@example.org", password: PW, inviteToken: token });
    expectError(again, 422, "validation");
    expect(again.body.fields.inviteToken).toBeDefined();
    expect((await anon().get(`/api/auth/invite/${token}`)).body).toEqual({ valid: false, email: null, role: null });

    const list = await admin.get("/api/admin/invites");
    const used = list.body.invites.find((i: Json) => i.email === "eve@example.org");
    expect(used.usedAt).not.toBeNull();
    expect(used.usedBy).toEqual({ id: ok.body.user.id, name: "Eve", avatarUrl: null });
  });

  it("uses the invitation role for open invitations", async () => {
    const created = await admin.post("/api/admin/invites", { role: "admin", expiresInDays: 1 });
    expect(created.status).toBe(201);
    expect(created.body.invite.email).toBeNull();
    const c = new Client(server);
    const res = c.adopt(await c.post("/api/auth/register", { name: "Fiona", email: "fiona@elsewhere.net", password: PW, inviteToken: created.body.token }));
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe("admin");
  });

  it("rejects expired, revoked and malformed invitations", async () => {
    const created = await admin.post("/api/admin/invites", { role: "user" });
    server.sql("UPDATE invites SET expires_at = ? WHERE id = ?", "2000-01-01T00:00:00Z", created.body.invite.id);
    expect((await anon().get(`/api/auth/invite/${created.body.token}`)).body.valid).toBe(false);
    const expired = await anon().post("/api/auth/register", { name: "Old", email: "old@example.org", password: PW, inviteToken: created.body.token });
    expectError(expired, 422, "validation");
    expect(expired.body.fields.inviteToken).toBeDefined();

    const revoke = await admin.post("/api/admin/invites", { role: "user" });
    expect((await admin.del(`/api/admin/invites/${revoke.body.invite.id}`)).body).toEqual({ ok: true });
    expectError(await admin.del(`/api/admin/invites/${revoke.body.invite.id}`), 404, "not_found");
    expect((await anon().get(`/api/auth/invite/${revoke.body.token}`)).body.valid).toBe(false);

    expect((await anon().get("/api/auth/invite/not-a-token")).body).toEqual({ valid: false, email: null, role: null });
  });

  it("validates invitation input", async () => {
    const res = await admin.post("/api/admin/invites", { email: "alice@example.org", role: "owner", expiresInDays: 91 });
    expectError(res, 422, "validation");
    expect(Object.keys(res.body.fields).sort()).toEqual(["email", "expiresInDays", "role"]);
  });

  it("supports open registration with a domain allow-list", async () => {
    const put = await admin.put("/api/admin/settings", { registration: { mode: "open", allowedDomains: ["Example.ORG", "@team.example"] } });
    expect(put.status).toBe(200);
    expect(put.body.registration).toEqual({ mode: "open", allowedDomains: ["example.org", "team.example"] });
    expect((await anon().get("/api/auth/state")).body.registration).toEqual({ mode: "open", allowedDomains: ["example.org", "team.example"] });

    const wrongDomain = await anon().post("/api/auth/register", { name: "Gus", email: "gus@other.org", password: PW });
    expectError(wrongDomain, 422, "validation");
    expect(wrongDomain.body.fields.email).toBeDefined();
    const sub = await anon().post("/api/auth/register", { name: "Gus", email: "gus@sub.example.org", password: PW });
    expectError(sub, 422, "validation");

    const gus = new Client(server);
    const ok = gus.adopt(await gus.post("/api/auth/register", { name: "Gus", email: "gus@team.example", password: PW }));
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe("user");

    const dup = await anon().post("/api/auth/register", { name: "Gus", email: "GUS@team.example", password: PW });
    expectError(dup, 422, "validation");
    expect(dup.body.fields.email).toBeDefined();

    await admin.put("/api/admin/settings", { registration: { allowedDomains: [] } });
    const any = await anon().post("/api/auth/register", { name: "Hank", email: "hank@anywhere.io", password: PW });
    expect(any.status).toBe(200);

    const back = await admin.put("/api/admin/settings", { registration: { mode: "invite" } });
    expect(back.body.registration).toEqual({ mode: "invite", allowedDomains: [] });
    expectError(await anon().post("/api/auth/register", { name: "Ivy", email: "ivy@example.org", password: PW }), 403, "forbidden");
  });
});

// ── Own account ──────────────────────────────────────────────────────────────

describe("me, prefs and library", () => {
  it("returns and updates the own account", async () => {
    const alice = users.alice.client;
    const me = await alice.get("/api/me");
    expect(me.body).toEqual({ user: expect.objectContaining({ id: users.alice.id, email: "alice@example.org", role: "user" }), prefs: null });
    expect(me.body.user.password_hash).toBeUndefined();

    const renamed = await alice.patch("/api/me", { name: "  Alice A.  " });
    expect(renamed.body.user.name).toBe("Alice A.");
    expectError(await alice.patch("/api/me", { email: "bob@example.org" }), 422, "validation");
    expectError(await alice.patch("/api/me", { email: "not-an-email" }), 422, "validation");
    expectError(await alice.patch("/api/me", { name: "" }), 422, "validation");
    const email = await alice.patch("/api/me", { email: "Alice@Example.org" });
    expect(email.body.user.email).toBe("alice@example.org");
    expect((await alice.patch("/api/me", { name: "Alice" })).body.user.name).toBe("Alice");
  });

  it("round-trips prefs (empty objects stay objects)", async () => {
    const alice = users.alice.client;
    const prefs = { theme: "dark", nested: {}, list: [], n: 1.5, flag: true };
    const put = await alice.put("/api/me/prefs", prefs);
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ prefs });
    expect((await alice.get("/api/me")).body.prefs).toEqual(prefs);
    const state = await alice.get("/api/auth/state");
    expect(state.body.prefs).toEqual(prefs);
    expect(JSON.stringify(state.body.prefs.nested)).toBe("{}");

    expectError(await alice.put("/api/me/prefs", [1, 2]), 400, "bad_request");
    expectError(await alice.put("/api/me/prefs", undefined, { raw: "{broken" }), 400, "bad_request");
    expectError(await alice.put("/api/me/prefs", { big: "x".repeat(70 * 1024) }), 413, "payload_too_large");
  });

  it("round-trips the library", async () => {
    const alice = users.alice.client;
    expect((await alice.get("/api/me/library")).body).toEqual({ library: null, updatedAt: null });
    const library = { blocks: [{ id: "b1", title: "Check-in", duration: 15 }], meta: {} };
    const put = await alice.put("/api/me/library", { library });
    expect(put.status).toBe(200);
    expect(put.body.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const got = await alice.get("/api/me/library");
    expect(got.body).toEqual({ library, updatedAt: put.body.updatedAt });
    expect(JSON.stringify(got.body.library.meta)).toBe("{}");
    expectError(await alice.put("/api/me/library", { library: [1] }), 422, "validation");
    expectError(await alice.put("/api/me/library", { library: "x" }), 422, "validation");
    expectError(await alice.put("/api/me/library", { library: { big: "x".repeat(1024 * 1024 + 10) } }), 413, "payload_too_large");
    // Bob does not see Alice's library.
    expect((await users.bob.client.get("/api/me/library")).body.library).toBeNull();
  });

  it("rejects numbers outside the double range instead of failing with 500", async () => {
    const alice = users.alice.client;
    expectError(await alice.put("/api/me/prefs", undefined, { raw: '{"a":1e999}' }), 400, "bad_request");
    expectError(await alice.put("/api/me/library", undefined, { raw: '{"library":{"x":-1e400}}' }), 400, "bad_request");
    // Large but finite numbers keep their value (as JSON.parse reads them).
    const put = await alice.put("/api/me/prefs", undefined, { raw: '{"big":12345678901234567890,"small":1e-300,"n":1e2}' });
    expect(put.status).toBe(200);
    expect(put.body.prefs).toEqual({ big: JSON.parse("12345678901234567890"), small: 1e-300, n: 100 });
    expect((await alice.put("/api/me/prefs", { theme: "dark", nested: {}, list: [], n: 1.5, flag: true })).status).toBe(200);
  });

  it("changes the password and ends other logins", async () => {
    const second = new Client(server);
    await second.login("dave@example.org", PW);
    const dave = users.dave.client;
    const wrong = await dave.post("/api/me/password", { currentPassword: "nope-nope-nope", newPassword: "another-password-1" });
    expectError(wrong, 422, "validation");
    expect(wrong.body.fields.currentPassword).toBeDefined();
    expectError(await dave.post("/api/me/password", { currentPassword: PW, newPassword: "short" }), 422, "validation");
    const ok = await dave.post("/api/me/password", { currentPassword: PW, newPassword: "another-password-1" });
    expect(ok.body).toEqual({ ok: true });
    expect((await dave.get("/api/me")).status).toBe(200);
    expectError(await second.get("/api/me"), 401, "unauthenticated");
    expectError(await new Client(server).login("dave@example.org", PW), 401, "unauthenticated");
    expect((await new Client(server).login("dave@example.org", "another-password-1")).status).toBe(200);
    const back = await dave.post("/api/me/password", { currentPassword: "another-password-1", newPassword: PW });
    expect(back.status).toBe(200);
  });
});

describe("user directory", () => {
  it("searches active users by name and email, excluding oneself", async () => {
    const alice = users.alice.client;
    const res = await alice.get("/api/users?q=BO");
    expect(res.body.users).toEqual([{ id: users.bob.id, name: "Bob", email: "bob@example.org", avatarUrl: null }]);
    const byEmail = await alice.get("/api/users?q=carol@");
    expect(byEmail.body.users.map((u: Json) => u.id)).toEqual([users.carol.id]);
    const self = await alice.get("/api/users?q=alice");
    expect(self.body.users).toEqual([]);
    const all = await alice.get("/api/users");
    expect(all.body.users.length).toBeGreaterThanOrEqual(5);
    expect(all.body.users.length).toBeLessThanOrEqual(20);
    expect(Object.keys(all.body.users[0]).sort()).toEqual(["avatarUrl", "email", "id", "name"]);
    // LIKE wildcards are escaped.
    expect((await alice.get("/api/users?q=%25")).body.users).toEqual([]);
    expect((await alice.get("/api/users?q=_")).body.users).toEqual([]);
  });

  it("excludes deactivated users", async () => {
    const hank = (await admin.get("/api/admin/users")).body.users.find((u: Json) => u.email === "hank@anywhere.io");
    expect((await admin.patch(`/api/admin/users/${hank.id}`, { isActive: false })).body.user.isActive).toBe(false);
    expect((await users.alice.client.get("/api/users?q=hank")).body.users).toEqual([]);
  });

  it("matches umlauts without regard to case (also on SQLite)", async () => {
    const res = await admin.post("/api/admin/users", { name: "Ärger Öztürk", email: "oe@example.org", role: "user", password: PW });
    expect(res.status).toBe(201);
    const id = res.body.user.id;
    for (const q of ["Özt", "özt", "ÖZTÜRK", "ärger", "Ärger", "ÄRGER Ö"]) {
      const found = await users.alice.client.get(`/api/users?q=${encodeURIComponent(q)}`);
      expect(found.body.users.map((u: Json) => u.id), q).toEqual([id]);
    }
  });
});

// ── Sessions ─────────────────────────────────────────────────────────────────

let sessionId: string;

describe("sessions CRUD", () => {
  it("creates an empty session", async () => {
    const res = await users.alice.client.post("/api/sessions", {});
    expect(res.status).toBe(201);
    const s = res.body.session;
    expect(s.id).toMatch(/^[A-Za-z0-9]{12}$/);
    expect(s).toMatchObject({
      title: "Neue Session",
      permission: "owner",
      owner: { id: users.alice.id, name: "Alice" },
      updatedBy: { id: users.alice.id, name: "Alice" },
      version: 1,
      date: null,
      itemCount: 0,
      totalDuration: 0,
      dayCount: null,
      isPublic: false,
      hasEditLink: false,
      shareCount: 0,
      publicToken: null,
      editToken: null,
    });
    expect(s.data.items).toEqual([]);
    expect(s.data.workshop.title).toBe("Neue Session");
    // The default categories (same as DEFAULT_BLOCK_TYPES in src/types/workshop.ts).
    expect(s.data.blockTypes).toEqual([
      { id: "motion", name: "Antrag", color: "#3B82F6" },
      { id: "election", name: "Wahl", color: "#C026D3" },
      { id: "vote", name: "Abstimmung", color: "#059669" },
      { id: "introduction", name: "Einbringung", color: "#0891B2" },
      { id: "counter-speech", name: "Gegenrede", color: "#E11D48" },
      { id: "break", name: "Pause", color: "#6B7280" },
      { id: "staging", name: "Inszenierung", color: "#D97706" },
      { id: "instruction", name: "Anweisung", color: "#C2410C" },
    ]);
    // No live state yet; serverTime with milliseconds for clock sync.
    expect(s.live).toEqual({ version: 0, updatedAt: null, updatedBy: null, state: null });
    expect(s.serverTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("creates a session from data and stats", async () => {
    const data = workshop("  Klausurtagung  ", {
      workshop: { title: "  Klausurtagung  ", description: "", date: "2027-01-20", startTime: "09:00" },
      items: [{ id: "1", type: "block", title: "Start", duration: 30, lanePersons: {} }],
    });
    const res = await users.alice.client.post("/api/sessions", { data, stats: { itemCount: 12, totalDuration: 360, dayCount: 2 } });
    expect(res.status).toBe(201);
    const s = res.body.session;
    expect(s).toMatchObject({ title: "Klausurtagung", date: "2027-01-20", itemCount: 12, totalDuration: 360, dayCount: 2 });
    // Unchanged, except that the owner is listed among the persons (wave 6, member_persons.php).
    expect(s.data).toEqual(withOwnerPerson(data, { id: users.alice.id, name: "Alice" }));
    expect(JSON.stringify(s.data.items[0].lanePersons)).toBe("{}");
    sessionId = s.id;
  });

  it("derives stats when none are sent and ignores invalid dates", async () => {
    const data = workshop("Ohne Stats", {
      workshop: { title: "Ohne Stats", description: "", date: "2027-02-30", startTime: null },
      items: [{ id: "a", duration: 20 }, { id: "b", duration: 25 }],
      days: [{ id: "d1" }, { id: "d2", items: [{ id: "c", duration: 5 }] }],
    });
    const res = await users.alice.client.post("/api/sessions", { data });
    expect(res.body.session).toMatchObject({ date: null, itemCount: 3, totalDuration: 50, dayCount: 2 });
    expect((await users.alice.client.del(`/api/sessions/${res.body.session.id}`)).status).toBe(200);
  });

  it("validates session input", async () => {
    const alice = users.alice.client;
    const noItems = await alice.post("/api/sessions", { data: { workshop: {} } });
    expectError(noItems, 422, "validation");
    expect(noItems.body.fields.data).toBeDefined();
    const badStats = await alice.post("/api/sessions", { data: workshop("x"), stats: { itemCount: 1, totalDuration: 1, dayCount: 1 } });
    expectError(badStats, 422, "validation");
    expect(badStats.body.fields.stats).toBeDefined();
    expectError(await alice.post("/api/sessions", { data: workshop("x"), stats: { itemCount: -1, totalDuration: 0 } }), 422, "validation");
    expectError(await alice.post("/api/sessions", { data: workshop("x"), stats: { itemCount: 1_000_001, totalDuration: 0 } }), 422, "validation");
    expectError(await alice.get("/api/sessions/short"), 400, "bad_request");
    expectError(await alice.get("/api/sessions/aaaaaaaaaaaa"), 404, "not_found");
  });

  it("lists own sessions newest first", async () => {
    const res = await users.alice.client.get("/api/sessions");
    expect(res.status).toBe(200);
    expect(res.body.sessions.length).toBe(2);
    expect(res.body.sessions.map((s: Json) => s.id)).toContain(sessionId);
    const times = res.body.sessions.map((s: Json) => s.updatedAt);
    expect([...times].sort().reverse()).toEqual(times);
    expect(res.body.sessions[0].data).toBeUndefined();
    expect(res.body.sessions[0].publicToken).toBeUndefined();
    expect(res.body.sessions.every((s: Json) => s.permission === "owner")).toBe(true);
  });

  it("saves with optimistic versioning and returns 409 with the current session", async () => {
    const alice = users.alice.client;
    const data = workshop("Klausurtagung v2", { items: [{ id: "1" }] });
    const saved = await alice.put(`/api/sessions/${sessionId}`, { data, baseVersion: 1, stats: { itemCount: 1, totalDuration: 0, dayCount: null } });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ version: 2, updatedAt: expect.stringMatching(/Z$/) });

    const stale = await alice.put(`/api/sessions/${sessionId}`, { data: workshop("lost update"), baseVersion: 1 });
    expectError(stale, 409, "conflict");
    expect(stale.body.session.version).toBe(2);
    expect(stale.body.session.title).toBe("Klausurtagung v2");
    expect(stale.body.session.data).toEqual(data);
    expect(stale.body.session.permission).toBe("owner");

    expectError(await alice.put(`/api/sessions/${sessionId}`, { data, baseVersion: 0 }), 422, "validation");
    expectError(await alice.put(`/api/sessions/${sessionId}`, { data: { items: "nope" }, baseVersion: 2 }), 422, "validation");
    const detail = await alice.get(`/api/sessions/${sessionId}`);
    expect(detail.body.session).toMatchObject({ version: 2, title: "Klausurtagung v2", itemCount: 1, dayCount: null, date: null });
  });

  it("lets exactly one of several concurrent saves win", async () => {
    const alice = users.alice.client;
    const base = (await alice.get(`/api/sessions/${sessionId}/version`)).body.version as number;
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => alice.put(`/api/sessions/${sessionId}`, { data: workshop(`parallel ${i}`), baseVersion: base })),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(5);
    const winner = results.find((r) => r.status === 200)!;
    expect(winner.body.version).toBe(base + 1);
    const after = await alice.get(`/api/sessions/${sessionId}`);
    expect(after.body.session.version).toBe(base + 1);
    // Restore a meaningful title for later tests.
    const restored = await alice.put(`/api/sessions/${sessionId}`, { data: workshop("Klausurtagung"), baseVersion: base + 1 });
    expect(restored.status).toBe(200);
  });

  it("serves a cheap version endpoint", async () => {
    const res = await users.alice.client.get(`/api/sessions/${sessionId}/version`);
    expect(Object.keys(res.body).sort()).toEqual(["commitId", "live", "serverTime", "updatedAt", "updatedBy", "version"]);
    expect(res.body.updatedBy).toEqual({ id: users.alice.id, name: "Alice", avatarUrl: null });
  });

  it("stores the commitId of the last save and returns it everywhere", async () => {
    const alice = users.alice.client;
    const base = (await alice.get(`/api/sessions/${sessionId}/version`)).body.version as number;
    const data = workshop("Klausurtagung", { items: [{ id: "c1" }] });

    const saved = await alice.put(`/api/sessions/${sessionId}`, { data, baseVersion: base, commitId: "c-1_A" });
    expect(saved.status).toBe(200);
    expect((await alice.get(`/api/sessions/${sessionId}/version`)).body).toMatchObject({ version: base + 1, commitId: "c-1_A" });
    expect((await alice.get(`/api/sessions/${sessionId}`)).body.session.commitId).toBe("c-1_A");

    // A lost response: the client retries with the old base version and recognises its own commit in the 409.
    const retry = await alice.put(`/api/sessions/${sessionId}`, { data, baseVersion: base, commitId: "c-1_A" });
    expectError(retry, 409, "conflict");
    expect(retry.body.session.commitId).toBe("c-1_A");

    // Saves without commitId clear it, so an old id can never match a newer state.
    expect((await alice.put(`/api/sessions/${sessionId}`, { data, baseVersion: base + 1 })).status).toBe(200);
    expect((await alice.get(`/api/sessions/${sessionId}/version`)).body.commitId).toBeNull();

    for (const bad of ["", "x".repeat(65), "with space", 42, { a: 1 }]) {
      const res = await alice.put(`/api/sessions/${sessionId}`, { data, baseVersion: base + 2, commitId: bad });
      expectError(res, 422, "validation");
      expect(res.body.fields.commitId).toBeDefined();
    }
    expect((await alice.get(`/api/sessions/${sessionId}/version`)).body.version).toBe(base + 2);
  });

  it("renames with PATCH", async () => {
    const alice = users.alice.client;
    const before = (await alice.get(`/api/sessions/${sessionId}/version`)).body.version;
    const res = await alice.patch(`/api/sessions/${sessionId}`, { title: "  Klausur 2027 " });
    expect(res.status).toBe(200);
    expect(res.body.session.title).toBe("Klausur 2027");
    expect(res.body.session.data.workshop.title).toBe("Klausur 2027");
    expect(res.body.session.version).toBe(before + 1);
    expect(res.body.session.commitId).toBeNull();
    expectError(await alice.patch(`/api/sessions/${sessionId}`, { title: "   " }), 422, "validation");
    expectError(await alice.patch(`/api/sessions/${sessionId}`, { title: "x".repeat(501) }), 422, "validation");
  });

  it("duplicates into a new own session", async () => {
    const alice = users.alice.client;
    const res = await alice.post(`/api/sessions/${sessionId}/duplicate`);
    expect(res.status).toBe(201);
    expect(res.body.session.id).not.toBe(sessionId);
    expect(res.body.session).toMatchObject({ title: "Klausur 2027 (Kopie)", version: 1, permission: "owner", shareCount: 0 });
    expect(res.body.session.data.workshop.title).toBe("Klausur 2027 (Kopie)");
    const named = await alice.post(`/api/sessions/${sessionId}/duplicate`, { title: "Variante B" });
    expect(named.body.session.title).toBe("Variante B");
    expect((await alice.del(`/api/sessions/${named.body.session.id}`)).body).toEqual({ ok: true });
    expect((await alice.del(`/api/sessions/${res.body.session.id}`)).status).toBe(200);
    expectError(await alice.get(`/api/sessions/${res.body.session.id}`), 404, "not_found");
  });

  it("rejects session data above 2 MB", async () => {
    const big = workshop("big", { items: [{ id: "1", notes: "x".repeat(2 * 1024 * 1024 + 100) }] });
    expectError(await users.alice.client.post("/api/sessions", { data: big }), 413, "payload_too_large");
    expectError(await users.alice.client.put(`/api/sessions/${sessionId}`, { data: big, baseVersion: 1 }), 413, "payload_too_large");
    const huge = "x".repeat(2 * 1024 * 1024 + 70 * 1024);
    expectError(await users.alice.client.post("/api/sessions", undefined, { raw: JSON.stringify({ data: { items: [], huge } }) }), 413, "payload_too_large");
  });

  it("rejects bodies with too many objects/arrays before decoding them (memory)", async () => {
    const mia = await createUser("mia");
    // 1.2 MB of "[0]," decodes to ~60 MB in PHP; twice that exhausted memory_limit (500).
    const bomb = (n: number) => `{"data":{"items":[${Array(n).fill("[0]").join(",")}]}}`;
    expectError(await mia.client.post("/api/sessions", undefined, { raw: bomb(300_000) }), 413, "payload_too_large");
    const created = await mia.client.post("/api/sessions", {});
    const id = created.body.session.id;
    expectError(await mia.client.put(`/api/sessions/${id}`, undefined, { raw: bomb(300_000).replace(/}}$/, '},"baseVersion":1}') }), 413, "payload_too_large");
    expectError(await mia.client.put("/api/me/library", undefined, { raw: `{"library":{"x":[${Array(250_000).fill("{}").join(",")}]}}` }), 413, "payload_too_large");

    // Just below the limit everything keeps working: save, conflict, rename, duplicate, read.
    const saved = await mia.client.put(`/api/sessions/${id}`, undefined, { raw: bomb(99_000).replace(/}}$/, '},"baseVersion":1}') });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const conflict = await mia.client.put(`/api/sessions/${id}`, undefined, { raw: bomb(99_000).replace(/}}$/, '},"baseVersion":1}') });
    expectError(conflict, 409, "conflict");
    expect(conflict.body.session.data.items).toHaveLength(99_000);
    expect((await mia.client.patch(`/api/sessions/${id}`, { title: "Groß" })).status).toBe(200);
    const copy = await mia.client.post(`/api/sessions/${id}/duplicate`);
    expect(copy.status, JSON.stringify(copy.body)).toBe(201);
    expect(copy.body.session.data.items).toHaveLength(99_000);
    expect((await mia.client.get(`/api/sessions/${id}`)).body.session.data.items).toHaveLength(99_000);
  });

  it("does not count brackets inside strings", async () => {
    const mia = users.mia.client;
    // 600 000 brackets and escaped quotes inside a string are text, not structure.
    const data = workshop("Text", { items: [{ id: "1", notes: '"[{'.repeat(200_000) + "\\" }] });
    const res = await mia.post("/api/sessions", { data });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(201);
    expect(res.body.session.data).toEqual(withOwnerPerson(data, { id: users.mia.id, name: "Mia" }));
  });

  it("rejects numbers outside the double range in session data", async () => {
    const alice = users.alice.client;
    expectError(await alice.post("/api/sessions", undefined, { raw: '{"data":{"items":[],"x":1e400}}' }), 400, "bad_request");
    const version = (await alice.get(`/api/sessions/${sessionId}/version`)).body.version;
    expectError(await alice.put(`/api/sessions/${sessionId}`, undefined, { raw: `{"data":{"items":[],"x":1e400},"baseVersion":${version}}` }), 400, "bad_request");
    expect((await alice.get(`/api/sessions/${sessionId}/version`)).body.version).toBe(version);
  });
});

describe("sharing and permissions", () => {
  it("validates shares", async () => {
    const alice = users.alice.client;
    expectError(await alice.put(`/api/sessions/${sessionId}/shares/${users.alice.id}`, { permission: "view" }), 422, "validation");
    expectError(await alice.put(`/api/sessions/${sessionId}/shares/999999`, { permission: "view" }), 422, "validation");
    expectError(await alice.put(`/api/sessions/${sessionId}/shares/${users.bob.id}`, { permission: "owner" }), 422, "validation");
    expectError(await alice.put(`/api/sessions/${sessionId}/shares/abc`, { permission: "view" }), 400, "bad_request");
    const hank = (await admin.get("/api/admin/users")).body.users.find((u: Json) => u.email === "hank@anywhere.io");
    expectError(await alice.put(`/api/sessions/${sessionId}/shares/${hank.id}`, { permission: "view" }), 422, "validation");
  });

  it("shares with view and edit", async () => {
    const alice = users.alice.client;
    const bob = await alice.put(`/api/sessions/${sessionId}/shares/${users.bob.id}`, { permission: "edit" });
    expect(bob.status).toBe(200);
    const downgrade = await alice.put(`/api/sessions/${sessionId}/shares/${users.bob.id}`, { permission: "view" });
    expect(downgrade.body.shares).toEqual([
      { user: { id: users.bob.id, name: "Bob", email: "bob@example.org", avatarUrl: null }, permission: "view", createdAt: expect.any(String) },
    ]);
    const carol = await alice.put(`/api/sessions/${sessionId}/shares/${users.carol.id}`, { permission: "edit" });
    expect(carol.body.shares.map((s: Json) => [s.user.id, s.permission])).toEqual([
      [users.bob.id, "view"],
      [users.carol.id, "edit"],
    ]);
    expect(carol.body.publicToken).toBeNull();
    expect(carol.body.editToken).toBeNull();
    const list = await alice.get(`/api/sessions/${sessionId}/shares`);
    expect(list.body.shares).toHaveLength(2);
    const summary = (await alice.get("/api/sessions")).body.sessions.find((s: Json) => s.id === sessionId);
    expect(summary.shareCount).toBe(2);
  });

  it("view: read only", async () => {
    const bob = users.bob.client;
    const get = await bob.get(`/api/sessions/${sessionId}`);
    expect(get.status).toBe(200);
    expect(get.body.session.permission).toBe("view");
    expect(get.body.session.publicToken).toBeNull();
    expect(get.body.session.editToken).toBeNull();
    expect((await bob.get(`/api/sessions/${sessionId}/version`)).status).toBe(200);
    expectError(await bob.put(`/api/sessions/${sessionId}`, { data: workshop("bob"), baseVersion: get.body.session.version }), 403, "forbidden");
    expectError(await bob.patch(`/api/sessions/${sessionId}`, { title: "bob" }), 403, "forbidden");
    expectError(await bob.del(`/api/sessions/${sessionId}`), 403, "forbidden");
    expectError(await bob.get(`/api/sessions/${sessionId}/shares`), 403, "forbidden");
    expectError(await bob.put(`/api/sessions/${sessionId}/shares/${users.dave.id}`, { permission: "view" }), 403, "forbidden");
    expectError(await bob.post(`/api/sessions/${sessionId}/public-link`, { enabled: true }), 403, "forbidden");
    expectError(await bob.post(`/api/sessions/${sessionId}/transfer`, { userId: users.bob.id }), 403, "forbidden");
    const copy = await bob.post(`/api/sessions/${sessionId}/duplicate`);
    expect(copy.status).toBe(201);
    expect(copy.body.session.owner.id).toBe(users.bob.id);
    await bob.del(`/api/sessions/${copy.body.session.id}`);
  });

  it("edit: can save and rename, cannot delete or share", async () => {
    const carol = users.carol.client;
    const get = await carol.get(`/api/sessions/${sessionId}`);
    expect(get.body.session.permission).toBe("edit");
    const put = await carol.put(`/api/sessions/${sessionId}`, { data: workshop("Klausur 2027"), baseVersion: get.body.session.version });
    expect(put.status).toBe(200);
    expect((await carol.get(`/api/sessions/${sessionId}/version`)).body.updatedBy).toEqual({ id: users.carol.id, name: "Carol", avatarUrl: null });
    expect((await carol.patch(`/api/sessions/${sessionId}`, { title: "Klausur 2027" })).status).toBe(200);
    expectError(await carol.del(`/api/sessions/${sessionId}`), 403, "forbidden");
    expectError(await carol.put(`/api/sessions/${sessionId}/shares/${users.dave.id}`, { permission: "view" }), 403, "forbidden");
    expectError(await carol.del(`/api/sessions/${sessionId}/shares/${users.bob.id}`), 403, "forbidden");
    expectError(await carol.post(`/api/sessions/${sessionId}/edit-link`, { enabled: true }), 403, "forbidden");
    expectError(await carol.post(`/api/sessions/${sessionId}/transfer`, { userId: users.carol.id }), 403, "forbidden");
  });

  it("none: everything is 404, admins included", async () => {
    for (const c of [users.dave.client, admin]) {
      expectError(await c.get(`/api/sessions/${sessionId}`), 404, "not_found");
      expectError(await c.get(`/api/sessions/${sessionId}/version`), 404, "not_found");
      expectError(await c.put(`/api/sessions/${sessionId}`, { data: workshop("x"), baseVersion: 1 }), 404, "not_found");
      expectError(await c.patch(`/api/sessions/${sessionId}`, { title: "x" }), 404, "not_found");
      expectError(await c.del(`/api/sessions/${sessionId}`), 404, "not_found");
      expectError(await c.post(`/api/sessions/${sessionId}/duplicate`), 404, "not_found");
      expectError(await c.get(`/api/sessions/${sessionId}/shares`), 404, "not_found");
      expectError(await c.del(`/api/sessions/${sessionId}/shares/me`), 404, "not_found");
      expectError(await c.post(`/api/sessions/${sessionId}/public-link`, { enabled: true }), 404, "not_found");
      expect((await c.get("/api/sessions")).body.sessions.find((s: Json) => s.id === sessionId)).toBeUndefined();
    }
  });

  it("lists shared sessions with the caller's permission", async () => {
    const bobList = (await users.bob.client.get("/api/sessions")).body.sessions;
    expect(bobList.find((s: Json) => s.id === sessionId)).toMatchObject({
      permission: "view",
      owner: { id: users.alice.id, name: "Alice" },
      shareCount: 2,
    });
    const carolList = (await users.carol.client.get("/api/sessions")).body.sessions;
    expect(carolList.find((s: Json) => s.id === sessionId).permission).toBe("edit");
  });

  it("lets a shared person leave, but not the owner", async () => {
    const bob = users.bob.client;
    expect((await bob.del(`/api/sessions/${sessionId}/shares/me`)).body).toEqual({ ok: true });
    expectError(await bob.get(`/api/sessions/${sessionId}`), 404, "not_found");
    expect((await bob.get("/api/sessions")).body.sessions.find((s: Json) => s.id === sessionId)).toBeUndefined();
    expectError(await users.alice.client.del(`/api/sessions/${sessionId}/shares/me`), 422, "validation");
    const shares = (await users.alice.client.get(`/api/sessions/${sessionId}/shares`)).body.shares;
    expect(shares.map((s: Json) => s.user.id)).toEqual([users.carol.id]);
  });

  it("owner removes a share", async () => {
    const res = await users.alice.client.del(`/api/sessions/${sessionId}/shares/${users.carol.id}`);
    expect(res.status).toBe(200);
    expect(res.body.shares).toEqual([]);
    expectError(await users.carol.client.get(`/api/sessions/${sessionId}`), 404, "not_found");
  });
});

describe("public link", () => {
  it("enables, serves, regenerates and disables the read link", async () => {
    const alice = users.alice.client;
    expectError(await alice.post(`/api/sessions/${sessionId}/public-link`, { enabled: "yes" }), 422, "validation");
    const on = await alice.post(`/api/sessions/${sessionId}/public-link`, { enabled: true });
    const token = on.body.publicToken as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const detail = (await alice.get(`/api/sessions/${sessionId}`)).body.session;
    expect(detail.publicToken).toBe(token);
    expect(detail.isPublic).toBe(true);

    const pub = await anon().get(`/api/public/${token}`);
    expect(pub.status).toBe(200);
    expect(Object.keys(pub.body.session).sort()).toEqual(["data", "live", "serverTime", "title", "updatedAt", "version"]);
    expect(pub.body.session.title).toBe("Klausur 2027");
    expect(pub.body.session.version).toBe(detail.version);
    expect((await anon().get(`/api/public/${token}/version`)).body).toEqual({
      version: detail.version,
      updatedAt: detail.updatedAt,
      live: { version: 0, updatedAt: null, state: null },
      serverTime: expect.stringMatching(/Z$/),
    });

    const regen = await alice.post(`/api/sessions/${sessionId}/public-link`, { enabled: true });
    expect(regen.body.publicToken).not.toBe(token);
    expectError(await anon().get(`/api/public/${token}`), 404, "not_found");
    expect((await anon().get(`/api/public/${regen.body.publicToken}`)).status).toBe(200);

    const off = await alice.post(`/api/sessions/${sessionId}/public-link`, { enabled: false });
    expect(off.body).toEqual({ publicToken: null });
    expectError(await anon().get(`/api/public/${regen.body.publicToken}`), 404, "not_found");
    expectError(await anon().get(`/api/public/${regen.body.publicToken}/version`), 404, "not_found");
    expectError(await anon().get("/api/public/abc"), 404, "not_found");
    expect((await alice.get(`/api/sessions/${sessionId}`)).body.session.isPublic).toBe(false);
  });
});

describe("edit link", () => {
  it("joins via edit link and regenerating invalidates the old one", async () => {
    const alice = users.alice.client;
    const on = await alice.post(`/api/sessions/${sessionId}/edit-link`, { enabled: true });
    const token = on.body.editToken as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await alice.get(`/api/sessions/${sessionId}/shares`)).body.editToken).toBe(token);

    expectError(await anon().post(`/api/join/${token}`), 401, "unauthenticated");
    expectError(await users.dave.client.post(`/api/join/${token}`, undefined, { csrf: false }), 403, "csrf");

    const joined = await users.dave.client.post(`/api/join/${token}`);
    expect(joined.body).toEqual({ sessionId });
    expect((await users.dave.client.get(`/api/sessions/${sessionId}`)).body.session.permission).toBe("edit");

    // Owner joining: nothing changes.
    expect((await alice.post(`/api/join/${token}`)).body).toEqual({ sessionId });
    expect((await alice.get(`/api/sessions/${sessionId}`)).body.session.permission).toBe("owner");
    expect((await alice.get(`/api/sessions/${sessionId}/shares`)).body.shares.map((s: Json) => s.user.id)).toEqual([users.dave.id]);

    // A view share is upgraded to edit.
    await alice.put(`/api/sessions/${sessionId}/shares/${users.bob.id}`, { permission: "view" });
    await users.bob.client.post(`/api/join/${token}`);
    expect((await users.bob.client.get(`/api/sessions/${sessionId}`)).body.session.permission).toBe("edit");

    const regen = await alice.post(`/api/sessions/${sessionId}/edit-link`, { enabled: true });
    expect(regen.body.editToken).not.toBe(token);
    expectError(await users.carol.client.post(`/api/join/${token}`), 404, "not_found");
    expect((await users.carol.client.post(`/api/join/${regen.body.editToken}`)).status).toBe(200);
    expect((await users.alice.client.get("/api/sessions")).body.sessions.find((s: Json) => s.id === sessionId).hasEditLink).toBe(true);

    const off = await alice.post(`/api/sessions/${sessionId}/edit-link`, { enabled: false });
    expect(off.body).toEqual({ editToken: null });
    expectError(await users.carol.client.post(`/api/join/${regen.body.editToken}`), 404, "not_found");
    // Existing shares stay.
    expect((await users.carol.client.get(`/api/sessions/${sessionId}`)).status).toBe(200);
  });
});

describe("transfer", () => {
  it("transfers ownership; the previous owner keeps edit", async () => {
    const alice = users.alice.client;
    expectError(await alice.post(`/api/sessions/${sessionId}/transfer`, { userId: users.alice.id }), 422, "validation");
    expectError(await alice.post(`/api/sessions/${sessionId}/transfer`, { userId: 999999 }), 422, "validation");
    expectError(await alice.post(`/api/sessions/${sessionId}/transfer`, {}), 422, "validation");

    const res = await alice.post(`/api/sessions/${sessionId}/transfer`, { userId: users.dave.id });
    expect(res.status).toBe(200);
    expect(res.body.session).toMatchObject({ permission: "edit", owner: { id: users.dave.id, name: "Dave" }, publicToken: null });

    const dave = users.dave.client;
    expect((await dave.get(`/api/sessions/${sessionId}`)).body.session.permission).toBe("owner");
    const shares = (await dave.get(`/api/sessions/${sessionId}/shares`)).body.shares;
    const byUser = Object.fromEntries(shares.map((s: Json) => [s.user.id, s.permission]));
    expect(byUser[users.alice.id]).toBe("edit");
    expect(byUser[users.dave.id]).toBeUndefined();
    expectError(await alice.del(`/api/sessions/${sessionId}`), 403, "forbidden");

    // And back to Alice for the following tests.
    const back = await dave.post(`/api/sessions/${sessionId}/transfer`, { userId: users.alice.id });
    expect(back.status).toBe(200);
    expect((await alice.get(`/api/sessions/${sessionId}`)).body.session.permission).toBe("owner");
  });
});

// ── Administration ───────────────────────────────────────────────────────────

describe("admin: users", () => {
  it("lists users with session counts", async () => {
    const res = await admin.get("/api/admin/users");
    const alice = res.body.users.find((u: Json) => u.id === users.alice.id);
    expect(alice).toMatchObject({ email: "alice@example.org", role: "user", isActive: true, sessionCount: 2 });
    expect(alice.lastLoginAt).toMatch(/Z$/);
    expect(alice.password_hash).toBeUndefined();
  });

  it("protects the acting admin", async () => {
    const me = admin.user.id;
    expectError(await admin.patch(`/api/admin/users/${me}`, { role: "user" }), 422, "validation");
    expectError(await admin.patch(`/api/admin/users/${me}`, { isActive: false }), 422, "validation");
    expectError(await admin.del(`/api/admin/users/${me}`), 422, "validation");
    const renamed = await admin.patch(`/api/admin/users/${me}`, { name: "Ada" });
    expect(renamed.body.user).toMatchObject({ name: "Ada", role: "admin", isActive: true });
  });

  it("keeps at least one active admin", async () => {
    // Make the only other admins inactive/non-admin, then verify the guard
    // via the remaining invariant: the acting admin cannot drop out.
    const list = (await admin.get("/api/admin/users")).body.users;
    const others = list.filter((u: Json) => u.role === "admin" && u.id !== admin.user.id);
    for (const other of others) {
      expect((await admin.patch(`/api/admin/users/${other.id}`, { role: "user" })).status).toBe(200);
    }
    expect((await admin.get("/api/admin/users")).body.users.filter((u: Json) => u.role === "admin" && u.isActive)).toHaveLength(1);
    expectError(await admin.patch(`/api/admin/users/${admin.user.id}`, { role: "user", isActive: false }), 422, "validation");
    // Promote dave so that another admin exists, then dave demotes ada → allowed, but dave cannot demote himself.
    expect((await admin.patch(`/api/admin/users/${users.dave.id}`, { role: "admin" })).body.user.role).toBe("admin");
    expectError(await users.dave.client.patch(`/api/admin/users/${users.dave.id}`, { role: "user" }), 422, "validation");
    expect((await admin.patch(`/api/admin/users/${users.dave.id}`, { role: "user" })).body.user.role).toBe("user");
  });

  it("validates updates", async () => {
    expectError(await admin.patch(`/api/admin/users/${users.bob.id}`, { email: "alice@example.org" }), 422, "validation");
    expectError(await admin.patch(`/api/admin/users/${users.bob.id}`, { isActive: "no" }), 422, "validation");
    expectError(await admin.patch(`/api/admin/users/${users.bob.id}`, { role: "root" }), 422, "validation");
    expectError(await admin.patch("/api/admin/users/999999", { name: "x" }), 404, "not_found");
    expectError(await admin.patch("/api/admin/users/abc", { name: "x" }), 400, "bad_request");
  });

  it("deactivation ends all logins and blocks login", async () => {
    const bob = users.bob.client;
    expect((await bob.get("/api/me")).status).toBe(200);
    expect((await admin.patch(`/api/admin/users/${users.bob.id}`, { isActive: false })).body.user.isActive).toBe(false);
    expectError(await bob.get("/api/me"), 401, "unauthenticated");
    const login = await new Client(server).login("bob@example.org", PW);
    expectError(login, 401, "unauthenticated");
    expect(login.body.message).toBe("E-Mail oder Passwort ist falsch.");
    expectError(await users.alice.client.put(`/api/sessions/${sessionId}/shares/${users.bob.id}`, { permission: "view" }), 422, "validation");
    expect((await admin.patch(`/api/admin/users/${users.bob.id}`, { isActive: true })).body.user.isActive).toBe(true);
    expect((await bob.login("bob@example.org", PW)).status).toBe(200);
  });

  it("reset links are single use and end other logins", async () => {
    const carol = users.carol.client;
    const first = await admin.post(`/api/admin/users/${users.carol.id}/reset-link`);
    expect(first.status).toBe(200);
    const days = (Date.parse(first.body.expiresAt) - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    const second = await admin.post(`/api/admin/users/${users.carol.id}/reset-link`);
    expect((await anon().get(`/api/auth/reset/${first.body.token}`)).body).toEqual({ valid: false, email: null });
    expect((await anon().get(`/api/auth/reset/${second.body.token}`)).body).toEqual({ valid: true, email: "carol@example.org" });

    expectError(await anon().post("/api/auth/reset", { token: second.body.token, password: "new-password-1" }, { xrw: false }), 403, "csrf");
    expectError(await anon().post("/api/auth/reset", { token: second.body.token, password: "short" }), 422, "validation");
    expectError(await anon().post("/api/auth/reset", { token: first.body.token, password: "new-password-1" }), 422, "validation");

    const fresh = new Client(server);
    const ok = fresh.adopt(await fresh.post("/api/auth/reset", { token: second.body.token, password: "new-password-1" }));
    expect(ok.status).toBe(200);
    expect(ok.body.user.email).toBe("carol@example.org");
    expect((await fresh.get("/api/me")).status).toBe(200);
    expectError(await carol.get("/api/me"), 401, "unauthenticated");

    const reuse = await anon().post("/api/auth/reset", { token: second.body.token, password: "other-password-1" });
    expectError(reuse, 422, "validation");
    expect(reuse.body.fields.token).toBeDefined();
    expectError(await new Client(server).login("carol@example.org", PW), 401, "unauthenticated");
    expect((await carol.login("carol@example.org", "new-password-1")).status).toBe(200);
  });

  it("deleting a user transfers their sessions to the acting admin", async () => {
    const tmp = await createUser("tina");
    const s1 = await tmp.client.post("/api/sessions", { data: workshop("Tinas Plan") });
    const s2 = await tmp.client.post("/api/sessions", {});
    // The admin already has a share on one of them: it disappears on transfer.
    await tmp.client.put(`/api/sessions/${s1.body.session.id}/shares/${admin.user.id}`, { permission: "view" });
    await tmp.client.put(`/api/sessions/${s1.body.session.id}/shares/${users.alice.id}`, { permission: "edit" });

    const res = await admin.del(`/api/admin/users/${tmp.id}`);
    expect(res.body).toEqual({ ok: true, transferredSessions: 2 });
    expectError(await tmp.client.get("/api/me"), 401, "unauthenticated");
    expectError(await new Client(server).login(tmp.email, PW), 401, "unauthenticated");

    const mine = (await admin.get("/api/sessions")).body.sessions;
    const ids = mine.filter((s: Json) => s.permission === "owner").map((s: Json) => s.id);
    expect(ids).toEqual(expect.arrayContaining([s1.body.session.id, s2.body.session.id]));
    const shares = (await admin.get(`/api/sessions/${s1.body.session.id}/shares`)).body.shares;
    expect(shares.map((s: Json) => s.user.id)).toEqual([users.alice.id]);
    expect((await users.alice.client.get(`/api/sessions/${s1.body.session.id}`)).body.session.owner.id).toBe(admin.user.id);
    expectError(await admin.del(`/api/admin/users/${tmp.id}`), 404, "not_found");
  });
});

describe("admin: settings", () => {
  const png1x1 =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  it("returns defaults", async () => {
    const res = await admin.get("/api/admin/settings");
    expect(res.body.branding).toEqual({ appName: "Sessionplan", logoDataUrl: null, accentColor: null, loginMessage: "", fontFamily: null });
    expect(res.body.registration.mode).toBe("invite");
  });

  it("validates branding", async () => {
    const bad = async (branding: Json, field: string) => {
      const res = await admin.put("/api/admin/settings", { branding });
      expectError(res, 422, "validation");
      expect(Object.keys(res.body.fields)).toContain(field);
    };
    await bad({ appName: "" }, "branding.appName");
    await bad({ appName: "x".repeat(61) }, "branding.appName");
    await bad({ accentColor: "red" }, "branding.accentColor");
    await bad({ accentColor: "#12345" }, "branding.accentColor");
    await bad({ logoDataUrl: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }, "branding.logoDataUrl");
    await bad({ logoDataUrl: "https://example.org/logo.png" }, "branding.logoDataUrl");
    await bad({ logoDataUrl: "data:image/png;base64,bm90IGEgcG5n" }, "branding.logoDataUrl");
    const bigPng = "data:image/png;base64," + Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(256 * 1024)]).toString("base64");
    await bad({ logoDataUrl: bigPng }, "branding.logoDataUrl");
    const evilSvg = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");
    await bad({ logoDataUrl: evilSvg }, "branding.logoDataUrl");
    const sneakySvg = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><svg/onload=alert(1)></svg>').toString("base64");
    await bad({ logoDataUrl: sneakySvg }, "branding.logoDataUrl");
    // Denylist bypasses: character references, animations, foreign namespaces, external references.
    const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
    for (const svg of [
      `<svg ${NS}><a xlink:href="&#106;avascript:alert(document.domain)"><rect width="100" height="100"/></a></svg>`,
      `<svg ${NS}><a><animate attributeName="href" values="&#x6A;avascript:alert(1)"/><text y="20">x</text></a></svg>`,
      `<svg ${NS}><use xlink:href="java&#9;script:alert(1)"/></svg>`,
      `<svg ${NS}><html:script xmlns:html="http://www.w3.org/1999/xhtml">alert(1)</html:script></svg>`,
      `<svg ${NS}><set attributeName="fill" to="red"/></svg>`,
      `<svg ${NS}><use href="https://evil.example/x.svg#a"/></svg>`,
      `<svg ${NS}><image href="data:image/svg+xml;base64,PHN2Zy8+"/></svg>`,
      `<svg ${NS}><rect style="fill:url(https://evil.example/x)"/></svg>`,
      `<svg ${NS}><style>rect{fill:\\75rl(https://evil.example/x)}</style></svg>`,
      `<!DOCTYPE svg [<!ENTITY x "y">]><svg ${NS}>&x;</svg>`,
      `<?xml-stylesheet href="https://evil.example/x.css"?><svg ${NS}/>`,
      `<svg><rect/></svg>`,
    ]) {
      await bad({ logoDataUrl: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64") }, "branding.logoDataUrl");
    }
    await bad({ loginMessage: "x".repeat(1001) }, "branding.loginMessage");
    await bad({ fontFamily: "comic-sans" }, "branding.fontFamily");
    await bad({ fontFamily: "" }, "branding.fontFamily");
    await bad({ fontFamily: 1 }, "branding.fontFamily");
    // Nothing was stored.
    expect((await admin.get("/api/admin/settings")).body.branding.appName).toBe("Sessionplan");
  });

  it("stores branding and exposes it in the state", async () => {
    const svg = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>').toString("base64");
    expect((await admin.put("/api/admin/settings", { branding: { logoDataUrl: svg } })).status).toBe(200);
    const richSvg =
      '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Logo --><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' +
      'xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" viewBox="0 0 10 10" inkscape:version="1.3">' +
      '<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient><path id="p" d="M0 0h10v10z"/></defs>' +
      "<style><![CDATA[.a{fill:url(#g)}]]></style><title>Logo</title>" +
      '<rect class="a" fill="url(\'#g\')" style="stroke:#000" width="10" height="10"/><use xlink:href="#p"/><use href="#p"/>' +
      '<image width="1" height="1" href="data:image/png;base64,iVBORw0KGgo="/><text x="1" y="5">Ä</text></svg>';
    const rich = await admin.put("/api/admin/settings", { branding: { logoDataUrl: "data:image/svg+xml;base64," + Buffer.from(richSvg).toString("base64") } });
    expect(rich.status, JSON.stringify(rich.body)).toBe(200);
    const res = await admin.put("/api/admin/settings", {
      branding: { appName: "  Planungstool  ", accentColor: "#AABBCC", logoDataUrl: png1x1, loginMessage: "Willkommen!\nBitte anmelden." },
    });
    expect(res.status).toBe(200);
    expect(res.body.branding).toEqual({ appName: "Planungstool", accentColor: "#aabbcc", logoDataUrl: png1x1, loginMessage: "Willkommen!\nBitte anmelden.", fontFamily: null });
    expect((await anon().get("/api/auth/state")).body.branding).toEqual(res.body.branding);
    const cleared = await admin.put("/api/admin/settings", { branding: { logoDataUrl: null, accentColor: null } });
    expect(cleared.body.branding).toMatchObject({ appName: "Planungstool", logoDataUrl: null, accentColor: null });
    // Default font of the organisation (PT Sans etc.); null = built-in default.
    for (const fontFamily of ["ptsans", "system", "archivo", null]) {
      const font = await admin.put("/api/admin/settings", { branding: { fontFamily } });
      expect(font.status, JSON.stringify(font.body)).toBe(200);
      expect(font.body.branding).toMatchObject({ appName: "Planungstool", fontFamily });
    }
    await admin.put("/api/admin/settings", { branding: { fontFamily: "ptsans" } });
    expect((await anon().get("/api/auth/state")).body.branding.fontFamily).toBe("ptsans");
    // Unknown stored values (e.g. from a newer version) read as the default.
    server.sql("UPDATE app_settings SET value_json = ? WHERE `key` = 'branding'", JSON.stringify({ appName: "Planungstool", fontFamily: "comic" }));
    expect((await admin.get("/api/admin/settings")).body.branding).toMatchObject({ appName: "Planungstool", fontFamily: null });
  });

  it("validates registration settings", async () => {
    const bad = async (registration: Json) => {
      const res = await admin.put("/api/admin/settings", { registration });
      expectError(res, 422, "validation");
      return res;
    };
    await bad({ mode: "everyone" });
    await bad({ allowedDomains: "example.org" });
    await bad({ allowedDomains: ["not a domain"] });
    await bad({ allowedDomains: ["localhost"] });
    await bad({ allowedDomains: Array.from({ length: 21 }, (_, i) => `d${i}.example`) });
    const ok = await admin.put("/api/admin/settings", { registration: { allowedDomains: Array.from({ length: 20 }, (_, i) => `D${i}.Example`) } });
    expect(ok.body.registration.allowedDomains).toHaveLength(20);
    expect(ok.body.registration.allowedDomains[0]).toBe("d0.example");
    await admin.put("/api/admin/settings", { registration: { allowedDomains: [] } });
    expectError(await admin.put("/api/admin/settings", { branding: { appName: "x".repeat(600 * 1024) } }), 413, "payload_too_large");
    expectError(await users.alice.client.put("/api/admin/settings", { branding: { appName: "Hacked" } }), 403, "forbidden");
  });
});

// ── Revoking access ──────────────────────────────────────────────────────────

describe("revoking access", () => {
  const resetValid = async (token: string) => (await anon().get(`/api/auth/reset/${token}`)).body.valid;
  const inviteValid = async (token: string) => (await anon().get(`/api/auth/invite/${token}`)).body.valid;

  it("a password change ends open reset links", async () => {
    const rita = await createUser("rita");
    const link = await admin.post(`/api/admin/users/${rita.id}/reset-link`);
    expect(await resetValid(link.body.token)).toBe(true);
    expect((await rita.client.post("/api/me/password", { currentPassword: PW, newPassword: "rita-password-2" })).status).toBe(200);
    expect(await resetValid(link.body.token)).toBe(false);
    expectError(await anon().post("/api/auth/reset", { token: link.body.token, password: "taken-over-1" }), 422, "validation");
    expect((await new Client(server).login(rita.email, "rita-password-2")).status).toBe(200);
  });

  it("deactivation deletes reset links, so reactivation does not revive them", async () => {
    const sam = await createUser("sam");
    const link = await admin.post(`/api/admin/users/${sam.id}/reset-link`);
    expect((await admin.patch(`/api/admin/users/${sam.id}`, { isActive: false })).status).toBe(200);
    expect((await admin.patch(`/api/admin/users/${sam.id}`, { isActive: true })).status).toBe(200);
    expect(await resetValid(link.body.token)).toBe(false);
    expectError(await anon().post("/api/auth/reset", { token: link.body.token, password: "taken-over-1" }), 422, "validation");
  });

  it("revokes open invitations of admins who lose their rights", async () => {
    const invitesOf = async (by: Client) => {
      const a = await by.post("/api/admin/invites", { role: "admin" });
      const u = await by.post("/api/admin/invites", { role: "user", email: `inv-${Math.random().toString(36).slice(2)}@example.org` });
      expect([a.status, u.status]).toEqual([201, 201]);
      return [a.body.token as string, u.body.token as string];
    };

    const uma = await createUser("uma", "admin");
    const demoted = await invitesOf(uma.client);
    expect((await admin.patch(`/api/admin/users/${uma.id}`, { role: "user" })).status).toBe(200);
    for (const token of demoted) expect(await inviteValid(token)).toBe(false);

    const vic = await createUser("vic", "admin");
    const deactivated = await invitesOf(vic.client);
    expect((await admin.patch(`/api/admin/users/${vic.id}`, { isActive: false })).status).toBe(200);
    for (const token of deactivated) expect(await inviteValid(token)).toBe(false);

    const wes = await createUser("wes", "admin");
    const deleted = await invitesOf(wes.client);
    const used = await wes.client.post("/api/admin/invites", { role: "user" });
    const reg = await anon().post("/api/auth/register", { name: "Xena", email: "xena@example.org", password: PW, inviteToken: used.body.token });
    expect(reg.status).toBe(200);
    expect((await admin.del(`/api/admin/users/${wes.id}`)).status).toBe(200);
    for (const token of deleted) expect(await inviteValid(token)).toBe(false);
    expectError(
      await anon().post("/api/auth/register", { name: "Eve", email: "eve2@example.org", password: PW, inviteToken: deleted[0] }),
      422,
      "validation",
    );
    // Used invitations stay in the list (without creator).
    const list = (await admin.get("/api/admin/invites")).body.invites;
    expect(list.find((i: Json) => i.id === used.body.invite.id)).toMatchObject({ createdBy: null, usedBy: { name: "Xena" } });

    // Admins who keep their rights keep their invitations.
    const kept = await invitesOf(admin);
    expect((await admin.patch(`/api/admin/users/${admin.user.id}`, { name: "Ada", role: "admin", isActive: true })).status).toBe(200);
    for (const token of kept) expect(await inviteValid(token)).toBe(true);
  });
});

// ── Configuration options ────────────────────────────────────────────────────

describe("configuration options", () => {
  let cfg: TestServer;
  let cfgAdmin: Client;
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

  beforeAll(async () => {
    cfg = await startServer({
      SP_PASSWORD_COST: "12", // like PHP 8.4's default
      SP_MAX_SESSIONS_PER_USER: "2",
      SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For",
      SP_TRUSTED_PROXY_HOPS: "2",
    });
    cfgAdmin = new Client(cfg, "10.0.0.1, 198.51.100.1, 10.9.9.9");
    expect(cfgAdmin.adopt(await cfgAdmin.post("/api/auth/setup", ADMIN)).status).toBe(200);
  });
  afterAll(async () => {
    await cfg?.stop();
  });

  it("hashes with SP_PASSWORD_COST and answers unknown emails just as slowly", async () => {
    const stored = cfg.sql("SELECT password_hash FROM users WHERE email = ?", ADMIN.email).rows[0].password_hash;
    expect(stored).toMatch(/^\$2y\$12\$/);
    const known: number[] = [];
    const unknown: number[] = [];
    for (let i = 0; i < 5; i++) {
      let t = performance.now();
      expectError(await new Client(cfg, `10.1.${i}.1, 198.51.100.${10 + i}, 10.9.9.9`).login(ADMIN.email, `wrong-${i}`), 401, "unauthenticated");
      known.push(performance.now() - t);
      t = performance.now();
      expectError(await new Client(cfg, `10.2.${i}.1, 198.51.100.${20 + i}, 10.9.9.9`).login(`nobody${i}@example.org`, `wrong-${i}`), 401, "unauthenticated");
      unknown.push(performance.now() - t);
    }
    // A cost-10 dummy hash would answer about 4× faster than a cost-12 hash.
    expect(median(unknown) / median(known)).toBeGreaterThan(0.6);
  });

  it("uses the entry SP_TRUSTED_PROXY_HOPS positions from the right", async () => {
    const c = new Client(cfg, "6.6.6.6, 198.51.100.40, 10.9.9.9");
    expect((await c.login(ADMIN.email, ADMIN.password)).status).toBe(200);
    const hash = createHash("sha256").update(c.cookies.get("sp_session")!).digest("hex");
    expect(cfg.sql("SELECT ip FROM logins WHERE token_hash = ?", hash).rows[0].ip).toBe("198.51.100.40");
  });

  it("limits the number of own sessions (SP_MAX_SESSIONS_PER_USER)", async () => {
    const first = await cfgAdmin.post("/api/sessions", {});
    expect(first.status).toBe(201);
    expect((await cfgAdmin.post("/api/sessions", {})).status).toBe(201);
    const third = await cfgAdmin.post("/api/sessions", {});
    expectError(third, 422, "validation");
    expect(third.body.message).toMatch(/2/);
    expectError(await cfgAdmin.post(`/api/sessions/${first.body.session.id}/duplicate`), 422, "validation");
    expect((await cfgAdmin.del(`/api/sessions/${first.body.session.id}`)).status).toBe(200);
    expect((await cfgAdmin.post("/api/sessions", {})).status).toBe(201);
  });
});

// ── Routing & protocol ───────────────────────────────────────────────────────

describe("routing", () => {
  it("answers unknown routes with 404 and wrong methods with 405", async () => {
    expectError(await anon().get("/api/nope"), 404, "not_found");
    expectError(await admin.get("/api/sessions/abc/unknown"), 404, "not_found");
    const res = await anon().del("/api/auth/state");
    expectError(res, 405, "method_not_allowed");
    expect(res.headers.get("allow")).toBe("GET");
    const put = await admin.post(`/api/sessions/${sessionId}`, {});
    expectError(put, 405, "method_not_allowed");
    expect(put.headers.get("allow")?.split(", ").sort()).toEqual(["DELETE", "GET", "PATCH", "PUT"]);
  });

  it("answers OPTIONS without CORS headers", async () => {
    const res = await anon().req("OPTIONS", "/api/sessions", undefined, { headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });

  it("ignores the query string and tolerates trailing slashes", async () => {
    expect((await anon().get("/api/auth/state?foo=bar")).status).toBe(200);
    expect((await anon().get("/api/auth/state/")).status).toBe(200);
  });

  it("rejects non-object bodies", async () => {
    expectError(await admin.post("/api/sessions", undefined, { raw: "[]" }), 400, "bad_request");
    expectError(await admin.post("/api/sessions", undefined, { raw: '"text"' }), 400, "bad_request");
  });

  it("does not serve anything but /api/ from the dev router", async () => {
    const res = await fetch(`${server.base}/api/_lib/db.php`);
    expect(res.status).toBe(404);
    expect((await fetch(`${server.base}/index.html`)).status).toBe(404);
  });

  it("never leaks server details in production mode", async () => {
    const prod = await startServer({ SP_ENV: "production", SP_DB_DSN: "unsupported:foo" }, { anyStatus: true });
    try {
      const res = await fetch(`${prod.base}/api/auth/state`);
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toBe("server_error");
      expect(body.detail).toBeUndefined();
    } finally {
      await prod.stop();
    }
  });
});
