import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  Client,
  bearer,
  pkcePair,
  postForm,
  rateLimitBucket,
  rawRequest,
  repoRoot,
  startServer,
  workshop,
  type Json,
  type RawRes,
  type TestServer,
} from "./helpers";

/*
 * OAuth 2.1 authorization server for the MCP connection (docs/API.md
 * „KI-Verbindung (MCP)“): metadata, DCR, consent, token (PKCE, rotation,
 * reuse detection), revocation, CIMD with SSRF rules, account events.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const REDIRECT = "http://127.0.0.1:43123/callback";
const SCOPES = ["sessions:read", "sessions:write"];

let server: TestServer;
let admin: Client;
let alice: Client;
let aliceId: number;

beforeAll(async () => {
  server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For", SP_OAUTH_CIMD_HOSTS: "claude.ai" });
  admin = new Client(server);
  admin.adopt(await admin.post("/api/auth/setup", ADMIN));
  ({ client: alice, id: aliceId } = await createUser(server, admin, "alice"));
});

afterAll(async () => {
  await server?.stop();
});

beforeEach(() => {
  server.sql("DELETE FROM rate_limits");
});

async function createUser(srv: TestServer, by: Client, key: string): Promise<{ client: Client; id: number; email: string }> {
  const email = `${key}@example.org`;
  const res = await by.post("/api/admin/users", { name: key[0].toUpperCase() + key.slice(1), email, role: "user", password: PW });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const client = new Client(srv);
  expect((await client.login(email, PW)).status).toBe(200);
  return { client, id: res.body.user.id, email };
}

function register(srv: TestServer, body: Json, headers: Record<string, string> = {}): Promise<RawRes> {
  return rawRequest(srv, "POST", "/api/oauth/register", {
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function registerClient(srv: TestServer, redirectUris: string[] = [REDIRECT], extra: Json = {}): Promise<string> {
  const res = await register(srv, { client_name: "Test-App", redirect_uris: redirectUris, application_type: "native", ...extra });
  expect(res.status, res.text).toBe(201);
  return res.body.client_id;
}

function query(params: Record<string, string | undefined> | Array<[string, string]>): string {
  const pairs = Array.isArray(params) ? params : Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined);
  return new URLSearchParams(pairs).toString();
}

function authParams(srv: TestServer, clientId: string, challenge: string, extra: Record<string, string | undefined> = {}) {
  return {
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    state: "st-123",
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: SCOPES.join(" "),
    resource: `${srv.base}/api/mcp`,
    ...extra,
  };
}

function consent(c: Client, q: string) {
  return c.get(`/api/oauth/consent?${q}`);
}

function decide(c: Client, q: string, decision: "allow" | "deny", scopes: string[] = SCOPES) {
  return c.post("/api/oauth/consent", { query: q, decision, scopes });
}

/** Runs the consent step and returns the code and the PKCE verifier. */
async function authorize(
  srv: TestServer,
  c: Client,
  clientId: string,
  options: { scopes?: string[]; extra?: Record<string, string | undefined> } = {},
): Promise<{ code: string; verifier: string; redirectTo: string; redirectUri: string }> {
  const { verifier, challenge } = pkcePair();
  const params = authParams(srv, clientId, challenge, options.extra);
  const res = await decide(c, query(params), "allow", options.scopes ?? SCOPES);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const url = new URL(res.body.redirectTo);
  expect(url.searchParams.get("iss")).toBe(srv.base);
  expect(url.searchParams.get("state")).toBe("st-123");
  return { code: url.searchParams.get("code")!, verifier, redirectTo: res.body.redirectTo, redirectUri: params.redirect_uri! };
}

function exchange(srv: TestServer, clientId: string, code: string, verifier: string, extra: Record<string, string> = {}) {
  return postForm(srv, "/api/oauth/token", {
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT,
    client_id: clientId,
    code_verifier: verifier,
    ...extra,
  });
}

async function connect(srv: TestServer, c: Client, clientId: string, scopes: string[] = SCOPES): Promise<Json> {
  const { code, verifier } = await authorize(srv, c, clientId, { scopes });
  const res = await exchange(srv, clientId, code, verifier);
  expect(res.status, res.text).toBe(200);
  return res.body;
}

function refresh(srv: TestServer, clientId: string, refreshToken: string, extra: Record<string, string> = {}) {
  return postForm(srv, "/api/oauth/token", { grant_type: "refresh_token", refresh_token: refreshToken, client_id: clientId, ...extra });
}

async function mcpStatus(srv: TestServer, token: string): Promise<number> {
  const res = await rawRequest(srv, "POST", "/api/mcp", {
    headers: { "Content-Type": "application/json", ...bearer(token) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  return res.status;
}

function oauthError(res: RawRes, status: number, error: string) {
  expect(res.status, res.text).toBe(status);
  expect(res.body.error).toBe(error);
  expect(typeof res.body.error_description).toBe("string");
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
/** Like now_iso() on the server: seconds, "Z" (fits VARCHAR(20)). */
const isoNow = () => `${new Date().toISOString().slice(0, 19)}Z`;

// ── Metadata ─────────────────────────────────────────────────────────────────

describe("metadata", () => {
  it("publishes the protected resource metadata (RFC 9728)", async () => {
    const expected = {
      resource: `${server.base}/api/mcp`,
      authorization_servers: [server.base],
      scopes_supported: SCOPES,
      bearer_methods_supported: ["header"],
      resource_name: "Sessionplan",
      resource_documentation: `${server.base}/settings/ai`,
    };
    for (const path of ["/.well-known/oauth-protected-resource/api/mcp", "/.well-known/oauth-protected-resource"]) {
      const res = await rawRequest(server, "GET", path);
      expect(res.status, path).toBe(200);
      expect(res.body).toEqual(expected);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    }
  });

  it("publishes the authorization server metadata (RFC 8414)", async () => {
    const res = await rawRequest(server, "GET", "/.well-known/oauth-authorization-server");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      issuer: server.base,
      authorization_endpoint: `${server.base}/oauth/authorize`,
      token_endpoint: `${server.base}/api/oauth/token`,
      registration_endpoint: `${server.base}/api/oauth/register`,
      revocation_endpoint: `${server.base}/api/oauth/revoke`,
      scopes_supported: SCOPES,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      service_documentation: `${server.base}/settings/ai`,
    });
    const prm = (await rawRequest(server, "GET", "/.well-known/oauth-protected-resource/api/mcp")).body;
    expect(prm.authorization_servers[0]).toBe(res.body.issuer);
    expect(res.body.issuer.endsWith("/")).toBe(false);
  });

  it("answers openid-configuration with a JSON 404", async () => {
    const res = await rawRequest(server, "GET", "/.well-known/openid-configuration");
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });

  it("answers CORS preflights of the OAuth endpoints for every origin", async () => {
    for (const path of ["/api/oauth/token", "/api/oauth/register", "/api/oauth/revoke", "/.well-known/oauth-authorization-server"]) {
      const res = await rawRequest(server, "OPTIONS", path, { headers: { Origin: "http://localhost:6274", "Access-Control-Request-Method": "POST" } });
      expect(res.status, path).toBe(204);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(res.headers.get("access-control-allow-headers")).toContain("Content-Type");
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    }
  });

  it("reports mcp.enabled in auth/state", async () => {
    expect((await alice.get("/api/auth/state")).body.mcp).toEqual({ enabled: true });
  });
});

describe("configuration", () => {
  const started: TestServer[] = [];
  afterAll(async () => {
    await Promise.all(started.map((s) => s.stop()));
  });

  it("turns everything off with SP_MCP_ENABLED=0", async () => {
    const off = await startServer({ SP_MCP_ENABLED: "0" });
    started.push(off);
    const a = new Client(off);
    a.adopt(await a.post("/api/auth/setup", ADMIN));
    expect((await a.get("/api/auth/state")).body.mcp).toEqual({ enabled: false });
    for (const path of ["/.well-known/oauth-protected-resource/api/mcp", "/.well-known/oauth-authorization-server"]) {
      expect((await rawRequest(off, "GET", path)).status, path).toBe(404);
    }
    for (const path of ["/api/oauth/register", "/api/oauth/token", "/api/oauth/revoke", "/api/mcp"]) {
      expect((await rawRequest(off, "POST", path, { headers: { "Content-Type": "application/json" }, body: "{}" })).status, path).toBe(404);
    }
    expect((await a.get("/api/me/mcp")).status).toBe(404);
    expect((await a.post("/api/me/mcp/tokens", { name: "x", scopes: ["sessions:read"] })).status).toBe(404);
    expect((await a.get("/api/oauth/consent?client_id=x")).status).toBe(404);
    const preflight = await rawRequest(off, "OPTIONS", "/api/oauth/token", { headers: { Origin: "https://claude.ai" } });
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("is off in production without SP_PUBLIC_URL and never trusts the Host header", async () => {
    const prod = await startServer({ SP_ENV: "production" });
    started.push(prod);
    expect((await rawRequest(prod, "GET", "/api/auth/state")).body.mcp).toEqual({ enabled: false });
    expect((await rawRequest(prod, "GET", "/.well-known/oauth-protected-resource/api/mcp")).status).toBe(404);
    expect((await rawRequest(prod, "POST", "/api/mcp", { body: "{}" })).status).toBe(404);

    const configured = await startServer({ SP_ENV: "production", SP_PUBLIC_URL: "https://sessionplan.example.org/" });
    started.push(configured);
    expect((await rawRequest(configured, "GET", "/api/auth/state")).body.mcp).toEqual({ enabled: true });
    const prm = await rawRequest(configured, "GET", "/.well-known/oauth-protected-resource/api/mcp", { headers: { Host: "evil.example" } });
    expect(prm.body.resource).toBe("https://sessionplan.example.org/api/mcp");
    expect(prm.body.authorization_servers).toEqual(["https://sessionplan.example.org"]);
    // Scheme and host in upper case are fine too (normalised to lower case).
    const upper = await startServer({ SP_ENV: "production", SP_PUBLIC_URL: "HTTPS://Sessionplan.Example.org:443/" });
    started.push(upper);
    expect((await rawRequest(upper, "GET", "/api/auth/state")).body.mcp).toEqual({ enabled: true });
    expect((await rawRequest(upper, "GET", "/.well-known/oauth-protected-resource/api/mcp")).body.resource).toBe(
      "https://sessionplan.example.org/api/mcp",
    );
    const challenge = await rawRequest(configured, "POST", "/api/mcp", { body: "{}" });
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://sessionplan.example.org/.well-known/oauth-protected-resource/api/mcp"',
    );
  });
});

// ── Dynamic client registration ──────────────────────────────────────────────

describe("dynamic client registration", () => {
  it("registers public clients and forces token_endpoint_auth_method none", async () => {
    const res = await register(server, {
      client_name: "Claude Code\u0007",
      redirect_uris: [REDIRECT, "https://app.example/cb", "http://localhost:8080/cb", "http://[::1]/cb"],
      application_type: "native",
      token_endpoint_auth_method: "client_secret_basic",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_uri: "https://app.example",
      logo_uri: "javascript:alert(1)",
    });
    expect(res.status, res.text).toBe(201);
    expect(res.body.client_id).toMatch(/^dcr_[A-Za-z0-9]{24}$/);
    expect(res.body).toMatchObject({
      client_name: "Claude Code",
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      application_type: "native",
      client_uri: "https://app.example",
    });
    expect(res.body.logo_uri).toBeUndefined();
    expect(typeof res.body.client_id_issued_at).toBe("number");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects redirect URIs that are neither https nor loopback", async () => {
    const bad = [
      ["http://example.org/cb"],
      ["https://a.example/cb#frag"],
      ["cursor://anysphere/callback"],
      ["/relative"],
      ["https://user:pw@a.example/cb"],
      ["https://a.example/c b"],
      // Hosts that a browser (WHATWG URL) reads differently than PHP's parse_url:
      ["https://attacker.example\\.claude.ai/api/mcp/auth_callback"],
      ["https://attacker.example\\@claude.ai/cb"],
      ["https://0x7f.1/cb"],
      ["https://2130706433/cb"],
      ["https://evil.example%2eclaude.ai/cb"],
      ["https://a^b.example/cb"],
      ["https://a.example/cb?x=<script>"],
      ["https://-a.example/cb"],
      ["https://a..example/cb"],
      [`https://a.example/${"x".repeat(500)}`],
      Array.from({ length: 11 }, (_, i) => `https://a.example/${i}`),
      // ≤ 512 characters each, but more than 4096 together
      Array.from({ length: 9 }, (_, i) => `https://a.example/${i}/${"y".repeat(480)}`),
      [],
    ];
    for (const uris of bad) {
      server.sql("DELETE FROM rate_limits"); // every registration request counts
      const res = await register(server, { redirect_uris: uris });
      expect(res.status, JSON.stringify(uris).slice(0, 120)).toBe(400);
      oauthError(res, 400, "invalid_redirect_uri");
    }
    oauthError(await register(server, { redirect_uris: "https://a.example/cb" }), 400, "invalid_redirect_uri");
  });

  it("rejects unsupported metadata and bodies", async () => {
    oauthError(await register(server, { redirect_uris: [REDIRECT], grant_types: ["client_credentials"] }), 400, "invalid_client_metadata");
    oauthError(await register(server, { redirect_uris: [REDIRECT], response_types: ["token"] }), 400, "invalid_client_metadata");
    oauthError(await register(server, { redirect_uris: [REDIRECT], application_type: "desktop" }), 400, "invalid_client_metadata");
    oauthError(await register(server, "not json"), 400, "invalid_request");
  });

  it("accepts plain host names, IPv4, IPv6 and loopback hosts with ports", async () => {
    const ok = [
      "https://app.example:8443/cb?mode=x&y=%20",
      "https://xn--bcher-kva.example/cb",
      "https://my_app.example/cb",
      "https://192.0.2.10/cb",
      "https://[2001:db8::1]/cb",
      "http://[::1]:5173/callback",
    ];
    const res = await register(server, { redirect_uris: ok });
    expect(res.status, res.text).toBe(201);
    expect(res.body.redirect_uris).toEqual(ok);
  });

  it("rate-limits registrations per IP", async () => {
    const ip = { "X-Forwarded-For": "203.0.113.7" };
    for (let i = 0; i < 10; i++) {
      expect((await register(server, { redirect_uris: [REDIRECT] }, ip)).status).toBe(201);
    }
    const res = await register(server, { redirect_uris: [REDIRECT] }, ip);
    oauthError(res, 429, "rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await register(server, { redirect_uris: [REDIRECT] }, { "X-Forwarded-For": "203.0.113.8" })).status).toBe(201);
  });

  it("rate-limits IPv6 registrations per /48, not per /64", async () => {
    for (let i = 0; i < 10; i++) {
      // a different /64 each time, all in 2001:db8:1::/48
      expect((await register(server, { redirect_uris: [REDIRECT] }, { "X-Forwarded-For": `2001:db8:1:${i}::5` })).status).toBe(201);
    }
    oauthError(await register(server, { redirect_uris: [REDIRECT] }, { "X-Forwarded-For": "2001:db8:1:ff::9" }), 429, "rate_limited");
    expect((await register(server, { redirect_uris: [REDIRECT] }, { "X-Forwarded-For": "2001:db8:2::5" })).status).toBe(201);
  });

  it("removes never-used clients after a day and caps their number", async () => {
    const before = Number(server.sql("SELECT COUNT(*) AS n FROM oauth_clients").rows[0].n);
    const unused = await registerClient(server);
    const used = await registerClient(server);
    await connect(server, alice, used);
    server.sql("UPDATE oauth_clients SET created_at = '2000-01-01T00:00:00Z' WHERE client_id IN (?, ?)", unused, used);
    server.sql("UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?", isoNow(), used);
    expect(server.cli("mcp-cleanup")).toMatch(/Aufgeräumt: /);
    const left = server.sql("SELECT client_id FROM oauth_clients WHERE client_id IN (?, ?)", unused, used).rows.map((r: Json) => r.client_id);
    expect(left).toEqual([used]);

    // Global budget: 2000 unused registrations at most. Fill it with fresh rows …
    const now = isoNow();
    const missing = 2000 - Number(server.sql("SELECT COUNT(*) AS n FROM oauth_clients WHERE kind = 'dcr' AND last_used_at IS NULL").rows[0].n);
    const values = Array.from({ length: missing }, (_, i) =>
      `('dcr_budget${String(i).padStart(14, "0")}', '${sha256(`budget${i}`)}', 'dcr', 'x', '["${REDIRECT}"]', '{}', '${now}')`);
    for (let i = 0; i < values.length; i += 500) {
      server.sql(`INSERT INTO oauth_clients (client_id, client_id_hash, kind, name, redirect_uris_json, metadata_json, created_at)
                  VALUES ${values.slice(i, i + 500).join(", ")}`);
    }
    const full = await register(server, { redirect_uris: [REDIRECT] }, { "X-Forwarded-For": "198.51.100.1" });
    oauthError(full, 429, "rate_limited");
    expect(full.headers.get("retry-after")).toBe("3600");
    // … stale ones are purged on demand, then registration works again.
    server.sql("UPDATE oauth_clients SET created_at = '2000-01-01T00:00:00Z' WHERE client_id LIKE 'dcr_budget%'");
    expect((await register(server, { redirect_uris: [REDIRECT] }, { "X-Forwarded-For": "198.51.100.1" })).status).toBe(201);
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM oauth_clients WHERE client_id LIKE 'dcr_budget%'").rows[0].n)).toBe(0);
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM oauth_clients").rows[0].n)).toBeLessThanOrEqual(before + 2);
  });
});

// ── Consent ──────────────────────────────────────────────────────────────────

describe("authorization request and consent", () => {
  let clientId: string;
  let challenge: string;
  const q = (extra: Record<string, string | undefined> = {}) => query(authParams(server, clientId, challenge, extra));

  beforeAll(async () => {
    clientId = await registerClient(server, [REDIRECT, "https://app.example/cb?x=1"]);
    challenge = pkcePair().challenge;
  });

  it("requires login", async () => {
    const res = await consent(new Client(server), q());
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("unauthenticated");
  });

  it("describes the request for the consent page", async () => {
    const res = await consent(alice, q());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      client: { clientId, name: "Test-App", host: "127.0.0.1", registration: "dcr", verified: false, verifiedLabel: null },
      redirect: { uri: REDIRECT, host: "127.0.0.1", loopback: true },
      scopes: [
        { scope: "sessions:read", requested: true },
        { scope: "sessions:write", requested: true },
      ],
      resource: `${server.base}/api/mcp`,
      user: { id: aliceId, name: "Alice", email: "alice@example.org" },
      reauthRequired: false,
    });
    const readOnly = await consent(alice, q({ scope: "sessions:read" }));
    expect(readOnly.body.scopes).toEqual([
      { scope: "sessions:read", requested: true },
      { scope: "sessions:write", requested: false },
    ]);
    // Unknown scopes (e.g. OIDC) are ignored; without known scopes all are offered.
    const oidc = await consent(alice, q({ scope: "openid profile" }));
    expect(oidc.body.scopes.every((s: Json) => s.requested)).toBe(true);
    const none = await consent(alice, q({ scope: undefined, resource: undefined, state: undefined }));
    expect(none.status).toBe(200);
  });

  it("labels clients by their redirect target, never by their name", async () => {
    const claude = await registerClient(server, ["https://claude.ai/api/mcp/auth_callback"], { client_name: "Claude" });
    const res = await consent(alice, q({ client_id: claude, redirect_uri: "https://claude.ai/api/mcp/auth_callback" }));
    expect(res.body.client).toMatchObject({ verified: true, verifiedLabel: "Claude (Anthropic)", host: "claude.ai" });
    expect(res.body.redirect).toEqual({ uri: "https://claude.ai/api/mcp/auth_callback", host: "claude.ai", loopback: false });
    const fake = await registerClient(server, ["https://evil.example/cb"], { client_name: "Claude (Anthropic)" });
    const faked = await consent(alice, q({ client_id: fake, redirect_uri: "https://evil.example/cb" }));
    expect(faked.body.client).toMatchObject({ verified: false, verifiedLabel: null, host: "evil.example" });
  });

  it("never redirects on client or redirect URI errors", async () => {
    const cases: Array<[Record<string, string | undefined>, string]> = [
      [{ client_id: undefined }, "invalid_client"],
      [{ client_id: "dcr_AAAAAAAAAAAAAAAAAAAAAAAA" }, "invalid_client"],
      [{ client_id: "abc" }, "invalid_client"],
      [{ client_id: "http://127.0.0.1:1/client.json" }, "invalid_client"],
      [{ redirect_uri: undefined }, "invalid_redirect_uri"],
      [{ redirect_uri: "https://evil.example/cb" }, "invalid_redirect_uri"],
      [{ redirect_uri: "http://127.0.0.1:5555/other" }, "invalid_redirect_uri"],
      [{ redirect_uri: "http://localhost:43123/callback" }, "invalid_redirect_uri"],
      [{ redirect_uri: "https://app.example/cb" }, "invalid_redirect_uri"],
      [{ redirect_uri: "https://app.example/cb?x=1&y=2" }, "invalid_redirect_uri"],
    ];
    for (const [extra, error] of cases) {
      const res = await consent(alice, q(extra));
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(res.body.error).toBe(error);
      expect(res.body.redirectTo).toBeUndefined();
    }
    const dupClient = await consent(alice, `${q()}&client_id=${clientId}`);
    expect(dupClient.status).toBe(400);
    expect(dupClient.body.error).toBe("invalid_client");
  });

  it("matches loopback redirects with any port (RFC 8252)", async () => {
    for (const uri of ["http://127.0.0.1:5555/callback", "http://127.0.0.1/callback", "https://app.example/cb?x=1"]) {
      expect((await consent(alice, q({ redirect_uri: uri }))).status, uri).toBe(200);
    }
    const localhost = await registerClient(server, ["http://localhost/callback", "http://127.0.0.1/callback"]);
    for (const uri of ["http://localhost:3118/callback", "http://127.0.0.1:40000/callback"]) {
      expect((await consent(alice, q({ client_id: localhost, redirect_uri: uri }))).status, uri).toBe(200);
    }
    expect((await consent(alice, q({ client_id: localhost, redirect_uri: "http://localhost:3118/callback/x" }))).status).toBe(400);
  });

  it("reports other errors with a redirect carrying error, state and iss", async () => {
    const cases: Array<[Record<string, string | undefined>, string]> = [
      [{ code_challenge: undefined }, "invalid_request"],
      [{ code_challenge_method: "plain" }, "invalid_request"],
      [{ code_challenge_method: undefined }, "invalid_request"],
      [{ code_challenge: "short" }, "invalid_request"],
      [{ response_type: "token" }, "unsupported_response_type"],
      [{ resource: "https://evil.example/api/mcp" }, "invalid_target"],
      [{ resource: `${server.base}/api/other` }, "invalid_target"],
    ];
    for (const [extra, error] of cases) {
      const res = await consent(alice, q(extra));
      expect(res.status, JSON.stringify(extra)).toBe(422);
      expect(res.body).toMatchObject({ error: "oauth_request", oauthError: error });
      const url = new URL(res.body.redirectTo);
      expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
      expect(url.searchParams.get("error")).toBe(error);
      expect(url.searchParams.get("state")).toBe("st-123");
      expect(url.searchParams.get("iss")).toBe(server.base);
      expect(url.searchParams.get("code")).toBeNull();
    }
    const dup = await consent(alice, `${q()}&scope=sessions%3Aread`);
    expect(dup.status).toBe(422);
    expect(dup.body.oauthError).toBe("invalid_request");
  });

  it("accepts the origin and normalized forms as resource", async () => {
    for (const resource of [server.base, `${server.base}/`, `${server.base}/api/mcp/`, server.base.replace("http://", "HTTP://")]) {
      const res = await consent(alice, q({ resource }));
      expect(res.status, resource).toBe(200);
      expect(res.body.resource).toBe(`${server.base}/api/mcp`);
    }
  });

  it("requires CSRF, a decision and at least one scope", async () => {
    const noCsrf = await alice.post("/api/oauth/consent", { query: q(), decision: "allow", scopes: SCOPES }, { csrf: false });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.error).toBe("csrf");
    expect((await alice.post("/api/oauth/consent", { query: q(), decision: "maybe", scopes: SCOPES })).body.fields.decision).toBeTruthy();
    const empty = await decide(alice, q(), "allow", []);
    expect(empty.status).toBe(422);
    expect(empty.body.fields.scopes).toBeTruthy();
    expect((await decide(alice, q(), "allow", ["sessions:delete"])).status).toBe(422);
    // All checks are repeated: a manipulated query is refused.
    expect((await decide(alice, q({ redirect_uri: "https://evil.example/cb" }), "allow")).status).toBe(400);
  });

  it("asks for the password when the login is older than 10 minutes (no silent grant from a stolen login)", async () => {
    const user = await createUser(server, admin, "stale");
    const token = user.client.cookies.get("sp_session")!;
    server.sql("UPDATE logins SET created_at = ? WHERE token_hash = ?", "2000-01-01T00:00:00Z", sha256(token));
    expect((await consent(user.client, q())).body.reauthRequired).toBe(true);
    const codes = () => Number(server.sql("SELECT COUNT(*) AS n FROM oauth_codes WHERE user_id = ?", user.id).rows[0].n);
    const missing = await decide(user.client, q(), "allow");
    expect(missing.status).toBe(422);
    expect(Object.keys(missing.body.fields)).toEqual(["currentPassword"]);
    const wrong = await user.client.post("/api/oauth/consent", { query: q(), decision: "allow", scopes: SCOPES, currentPassword: "wrong-password" });
    expect(wrong.status).toBe(422);
    expect(wrong.body.fields.currentPassword).toMatch(/falsch/);
    expect(codes()).toBe(0);
    // Denying never needs the password.
    expect((await decide(user.client, q(), "deny")).status).toBe(200);
    const right = await user.client.post("/api/oauth/consent", { query: q(), decision: "allow", scopes: SCOPES, currentPassword: PW });
    expect(right.status, JSON.stringify(right.body)).toBe(200);
    expect(new URL(right.body.redirectTo).searchParams.get("code")).toMatch(/^sp_ac_/);
    // Failures count in the person's password bucket (shared with /me/password).
    const bucket = server.sql("SELECT hits FROM rate_limits WHERE bucket = ?", rateLimitBucket("password", "user", String(user.id))).rows;
    expect(Number(bucket[0].hits)).toBe(2);
  });

  it("returns access_denied on deny without issuing a code", async () => {
    const before = Number(server.sql("SELECT COUNT(*) AS n FROM oauth_codes").rows[0].n);
    const res = await decide(alice, q(), "deny");
    expect(res.status).toBe(200);
    const url = new URL(res.body.redirectTo);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("st-123");
    expect(url.searchParams.get("iss")).toBe(server.base);
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM oauth_codes").rows[0].n)).toBe(before);
  });

  it("keeps an existing query of the redirect URI and accepts a leading ?", async () => {
    const res = await decide(alice, `?${q({ redirect_uri: "https://app.example/cb?x=1" })}`, "allow");
    expect(res.status).toBe(200);
    expect(res.body.redirectTo).toMatch(/^https:\/\/app\.example\/cb\?x=1&code=sp_ac_[A-Za-z0-9_-]{43}&state=st-123&iss=/);
  });
});

// ── Token endpoint ───────────────────────────────────────────────────────────

describe("token endpoint", () => {
  let clientId: string;
  let otherClient: string;

  beforeAll(async () => {
    clientId = await registerClient(server);
    otherClient = await registerClient(server);
  });

  it("exchanges a code for tokens (PKCE S256)", async () => {
    const { code, verifier } = await authorize(server, alice, clientId);
    const res = await exchange(server, clientId, code, verifier);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({
      access_token: expect.stringMatching(/^sp_at_[A-Za-z0-9_-]{43}$/),
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: expect.stringMatching(/^sp_rt_[A-Za-z0-9_-]{43}$/),
      scope: "sessions:read sessions:write",
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("pragma")).toBe("no-cache");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await mcpStatus(server, res.body.access_token)).toBe(200);
    // Refresh tokens are no access tokens.
    expect(await mcpStatus(server, res.body.refresh_token)).toBe(401);
    // Only hashes are stored.
    expect(JSON.stringify(server.sql("SELECT * FROM mcp_tokens").rows)).not.toContain(res.body.access_token);
    expect(JSON.stringify(server.sql("SELECT * FROM oauth_codes").rows)).not.toContain(code);
  });

  it("does not consume the code on a wrong verifier", async () => {
    const { code, verifier } = await authorize(server, alice, clientId);
    oauthError(await exchange(server, clientId, code, pkcePair().verifier), 400, "invalid_grant");
    oauthError(await exchange(server, clientId, code, "short"), 400, "invalid_grant");
    oauthError(await exchange(server, clientId, code, verifier, { redirect_uri: "http://127.0.0.1:43123/other" }), 400, "invalid_grant");
    expect((await exchange(server, clientId, code, verifier)).status).toBe(200);
  });

  it("revokes the connection when a code is replayed", async () => {
    const { code, verifier } = await authorize(server, alice, clientId);
    const first = await exchange(server, clientId, code, verifier);
    expect(first.status).toBe(200);
    oauthError(await exchange(server, clientId, code, verifier), 400, "invalid_grant");
    expect(await mcpStatus(server, first.body.access_token)).toBe(401);
    oauthError(await refresh(server, clientId, first.body.refresh_token), 400, "invalid_grant");
  });

  it("rejects expired codes and codes of other clients", async () => {
    const expired = await authorize(server, alice, clientId);
    server.sql("UPDATE oauth_codes SET expires_at = '2000-01-01T00:00:00Z' WHERE code_hash = ?", sha256(expired.code));
    oauthError(await exchange(server, clientId, expired.code, expired.verifier), 400, "invalid_grant");

    const foreign = await authorize(server, alice, clientId);
    oauthError(await exchange(server, otherClient, foreign.code, foreign.verifier), 400, "invalid_grant");
    oauthError(await exchange(server, "dcr_AAAAAAAAAAAAAAAAAAAAAAAA", foreign.code, foreign.verifier), 401, "invalid_client");
    oauthError(await exchange(server, clientId, "sp_ac_" + "x".repeat(43), foreign.verifier), 400, "invalid_grant");
  });

  it("supports only public clients and form bodies", async () => {
    const { code, verifier } = await authorize(server, alice, clientId);
    oauthError(await exchange(server, clientId, code, verifier, { client_secret: "s" }), 401, "invalid_client");
    const basic = await postForm(
      server,
      "/api/oauth/token",
      { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier },
      { Authorization: `Basic ${Buffer.from(`${clientId}:x`).toString("base64")}` },
    );
    oauthError(basic, 401, "invalid_client");
    expect(basic.headers.get("www-authenticate")).toContain("Basic");
    const json = await rawRequest(server, "POST", "/api/oauth/token", {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grant_type: "authorization_code", code, client_id: clientId }),
    });
    oauthError(json, 400, "invalid_request");
    oauthError(await postForm(server, "/api/oauth/token", { code, client_id: clientId }), 400, "invalid_request");
    oauthError(await postForm(server, "/api/oauth/token", { grant_type: "password", client_id: clientId }), 400, "unsupported_grant_type");
    oauthError(await postForm(server, "/api/oauth/token", [["grant_type", "authorization_code"], ["code", code], ["code", code]]), 400, "invalid_request");
    // The code survived all of that.
    expect((await exchange(server, clientId, code, verifier)).status).toBe(200);
  });

  it("binds tokens to the resource (RFC 8707)", async () => {
    const a = await authorize(server, alice, clientId);
    oauthError(await exchange(server, clientId, a.code, a.verifier, { resource: "https://evil.example/api/mcp" }), 400, "invalid_target");
    expect((await exchange(server, clientId, a.code, a.verifier, { resource: server.base })).status).toBe(200);
  });

  it("issues read-only tokens; write tools then ask for step-up (403 insufficient_scope)", async () => {
    const tokens = await connect(server, alice, clientId, ["sessions:read"]);
    expect(tokens.scope).toBe("sessions:read");
    const call = (name: string, args: Json) =>
      rawRequest(server, "POST", "/api/mcp", {
        headers: { "Content-Type": "application/json", ...bearer(tokens.access_token) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }),
      });
    expect((await call("list_sessions", {})).body.result.isError).toBe(false);
    const write = await call("create_session", { data: workshop("Nein") });
    expect(write.status).toBe(403);
    expect(write.headers.get("www-authenticate")).toBe(
      `Bearer error="insufficient_scope", error_description="Writing sessions requires the sessions:write scope", resource_metadata="${server.base}/.well-known/oauth-protected-resource/api/mcp", scope="sessions:read sessions:write"`,
    );
    expect(write.body).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: -31003 } });
  });

  it("rate-limits failures per IP", async () => {
    const ip = "198.51.100.9";
    oauthError(await postForm(server, "/api/oauth/token", { grant_type: "nope" }, { "X-Forwarded-For": ip }), 400, "unsupported_grant_type");
    server.sql("UPDATE rate_limits SET hits = 60 WHERE bucket = ?", rateLimitBucket("oauth-token", "ip", ip));
    const res = await postForm(server, "/api/oauth/token", { grant_type: "nope" }, { "X-Forwarded-For": ip });
    oauthError(res, 429, "rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

// ── Refresh ──────────────────────────────────────────────────────────────────

describe("refresh tokens", () => {
  let clientId: string;

  beforeAll(async () => {
    clientId = await registerClient(server);
  });

  it("rotates on every use", async () => {
    const first = await connect(server, alice, clientId);
    const second = await refresh(server, clientId, first.refresh_token);
    expect(second.status, second.text).toBe(200);
    expect(second.body.refresh_token).not.toBe(first.refresh_token);
    expect(second.body.access_token).not.toBe(first.access_token);
    expect(second.body.scope).toBe("sessions:read sessions:write");
    expect(await mcpStatus(server, second.body.access_token)).toBe(200);
    const used = server.sql("SELECT used_at FROM mcp_tokens WHERE token_hash = ?", sha256(first.refresh_token)).rows[0];
    expect(used.used_at).not.toBeNull();
  });

  it("tolerates a parallel reuse but revokes the connection on a late reuse", async () => {
    const first = await connect(server, alice, clientId);
    const second = (await refresh(server, clientId, first.refresh_token)).body;
    // Reuse within 30 s (e.g. two requests refreshing at once): refused, connection stays.
    oauthError(await refresh(server, clientId, first.refresh_token), 400, "invalid_grant");
    expect(await mcpStatus(server, second.access_token)).toBe(200);
    // Later reuse: the old token was probably stolen – the whole connection goes.
    server.sql("UPDATE mcp_tokens SET used_at = '2000-01-01T00:00:00Z' WHERE token_hash = ?", sha256(first.refresh_token));
    oauthError(await refresh(server, clientId, first.refresh_token), 400, "invalid_grant");
    expect(await mcpStatus(server, second.access_token)).toBe(401);
    oauthError(await refresh(server, clientId, second.refresh_token), 400, "invalid_grant");
    expect(server.output()).toContain("refresh token reuse");
  });

  it("checks client, scope and expiry", async () => {
    const tokens = await connect(server, alice, clientId, ["sessions:read"]);
    const other = await registerClient(server);
    oauthError(await refresh(server, other, tokens.refresh_token), 400, "invalid_grant");
    oauthError(await refresh(server, clientId, tokens.refresh_token, { scope: "sessions:read sessions:write" }), 400, "invalid_scope");
    const narrowed = await refresh(server, clientId, tokens.refresh_token, { scope: "sessions:read" });
    expect(narrowed.status).toBe(200);
    server.sql("UPDATE mcp_tokens SET expires_at = '2000-01-01T00:00:00Z' WHERE token_hash = ?", sha256(narrowed.body.refresh_token));
    oauthError(await refresh(server, clientId, narrowed.body.refresh_token), 400, "invalid_grant");
    oauthError(await refresh(server, clientId, "garbage"), 400, "invalid_grant");
  });

  it("expires access tokens after their lifetime", async () => {
    const tokens = await connect(server, alice, clientId);
    server.sql("UPDATE mcp_tokens SET expires_at = '2000-01-01T00:00:00Z' WHERE token_hash = ?", sha256(tokens.access_token));
    expect(await mcpStatus(server, tokens.access_token)).toBe(401);
    expect((await refresh(server, clientId, tokens.refresh_token)).status).toBe(200);
  });
});

// ── Revocation ───────────────────────────────────────────────────────────────

describe("revocation (RFC 7009)", () => {
  let clientId: string;
  const revoke = (params: Record<string, string>) => postForm(server, "/api/oauth/revoke", params);

  beforeAll(async () => {
    clientId = await registerClient(server);
  });

  it("answers 200 {} for unknown tokens", async () => {
    const res = await revoke({ token: "sp_rt_" + "y".repeat(43), client_id: clientId });
    expect(res.status).toBe(200);
    expect(res.text).toBe("{}");
    expect((await revoke({ token: "whatever" })).status).toBe(200);
    oauthError(await revoke({}), 400, "invalid_request");
    oauthError(await revoke({ token: "x", client_id: "dcr_AAAAAAAAAAAAAAAAAAAAAAAA" }), 401, "invalid_client");
  });

  it("revokes the connection with its refresh token, only the token with an access token", async () => {
    const a = await connect(server, alice, clientId);
    expect((await revoke({ token: a.access_token, client_id: clientId, token_type_hint: "access_token" })).status).toBe(200);
    expect(await mcpStatus(server, a.access_token)).toBe(401);
    const renewed = await refresh(server, clientId, a.refresh_token);
    expect(renewed.status).toBe(200);
    expect((await revoke({ token: renewed.body.refresh_token, client_id: clientId })).status).toBe(200);
    expect(await mcpStatus(server, renewed.body.access_token)).toBe(401);
  });

  it("ignores tokens of other clients and lets a PAT revoke itself", async () => {
    const a = await connect(server, alice, clientId);
    const other = await registerClient(server);
    expect((await revoke({ token: a.refresh_token, client_id: other })).status).toBe(200);
    expect((await revoke({ token: a.refresh_token })).status).toBe(200);
    expect(await mcpStatus(server, a.access_token)).toBe(200);

    const pat = (await alice.post("/api/me/mcp/tokens", { name: "selbst", scopes: ["sessions:read"] })).body.secret;
    expect(await mcpStatus(server, pat)).toBe(200);
    expect((await revoke({ token: pat })).status).toBe(200);
    expect(await mcpStatus(server, pat)).toBe(401);
  });
});

// ── Connections in the account ───────────────────────────────────────────────

describe("connected apps", () => {
  it("lists and disconnects OAuth connections", async () => {
    const { client: bob } = await createUser(server, admin, "bob");
    const clientId = await registerClient(server, [REDIRECT], { client_name: "Bobs App" });
    const tokens = await connect(server, bob, clientId, ["sessions:read"]);
    await mcpStatus(server, tokens.access_token);
    const list = (await bob.get("/api/me/mcp")).body;
    expect(list.connections).toHaveLength(1);
    const connection = list.connections[0];
    expect(connection).toEqual({
      id: expect.any(Number),
      name: "Bobs App",
      clientHost: "127.0.0.1",
      registration: "dcr",
      verified: false,
      scopes: ["sessions:read"],
      createdAt: expect.any(String),
      lastUsedAt: expect.any(String),
    });
    expect((await alice.del(`/api/me/mcp/connections/${connection.id}`)).status).toBe(404);
    expect((await bob.del(`/api/me/mcp/tokens/${connection.id}`)).status).toBe(404);
    expect((await bob.del(`/api/me/mcp/connections/${connection.id}`)).body).toEqual({ ok: true });
    expect(await mcpStatus(server, tokens.access_token)).toBe(401);
    oauthError(await refresh(server, clientId, tokens.refresh_token), 400, "invalid_grant");
    expect((await bob.get("/api/me/mcp")).body.connections).toEqual([]);
  });
});

// ── Account events ───────────────────────────────────────────────────────────

describe("account events revoke connections and tokens", () => {
  let clientId: string;

  beforeAll(async () => {
    clientId = await registerClient(server);
  });

  async function equip(c: Client): Promise<{ access: string; pat: string }> {
    const tokens = await connect(server, c, clientId);
    const pat = (await c.post("/api/me/mcp/tokens", { name: "PAT", scopes: ["sessions:read"] })).body.secret;
    expect(await mcpStatus(server, tokens.access_token)).toBe(200);
    expect(await mcpStatus(server, pat)).toBe(200);
    return { access: tokens.access_token, pat };
  }

  it("deactivation (also pending codes; reactivation does not restore)", async () => {
    const user = await createUser(server, admin, "deact");
    const { access, pat } = await equip(user.client);
    const pending = await authorize(server, user.client, clientId);
    expect((await admin.patch(`/api/admin/users/${user.id}`, { isActive: false })).status).toBe(200);
    expect(await mcpStatus(server, access)).toBe(401);
    expect(await mcpStatus(server, pat)).toBe(401);
    oauthError(await exchange(server, clientId, pending.code, pending.verifier), 400, "invalid_grant");
    expect((await admin.patch(`/api/admin/users/${user.id}`, { isActive: true })).status).toBe(200);
    expect(await mcpStatus(server, pat)).toBe(401);
  });

  it("password reset via link", async () => {
    const user = await createUser(server, admin, "resetlink");
    const { access, pat } = await equip(user.client);
    const link = await admin.post(`/api/admin/users/${user.id}/reset-link`);
    const reset = await new Client(server).post("/api/auth/reset", { token: link.body.token, password: "new-password-12" });
    expect(reset.status).toBe(200);
    expect(await mcpStatus(server, access)).toBe(401);
    expect(await mcpStatus(server, pat)).toBe(401);
  });

  it("a voluntary password change (e.g. after a stolen login) revokes them", async () => {
    const user = await createUser(server, admin, "changer");
    const { access, pat } = await equip(user.client);
    const pending = await authorize(server, user.client, clientId);
    expect((await user.client.post("/api/me/password", { currentPassword: PW, newPassword: "other-password-1" })).status).toBe(200);
    expect(await mcpStatus(server, access)).toBe(401);
    expect(await mcpStatus(server, pat)).toBe(401);
    oauthError(await exchange(server, clientId, pending.code, pending.verifier), 400, "invalid_grant");
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM mcp_grants WHERE user_id = ?", user.id).rows[0].n)).toBe(0);
    // The login that changed the password stays and can connect again.
    expect((await user.client.get("/api/me/mcp")).body.tokens).toEqual([]);
    expect(await mcpStatus(server, (await connect(server, user.client, clientId)).access_token)).toBe(200);
  });

  it("CLI reset-password, mcp-revoke and mcp-cleanup", async () => {
    const one = await createUser(server, admin, "clireset");
    const a = await equip(one.client);
    expect(server.cli("reset-password", `--email=${one.email}`, "--password=cli-password-123")).toContain("KI-Verbindungen");
    expect(await mcpStatus(server, a.access)).toBe(401);
    expect(await mcpStatus(server, a.pat)).toBe(401);

    const two = await createUser(server, admin, "clirevoke");
    const b = await equip(two.client);
    expect(server.cli("mcp-revoke", `--email=${two.email}`)).toContain("widerrufen: 2");
    expect(await mcpStatus(server, b.access)).toBe(401);
    expect(await mcpStatus(server, b.pat)).toBe(401);

    server.sql("UPDATE oauth_codes SET expires_at = '2000-01-01T00:00:00Z'");
    expect(server.cli("mcp-cleanup")).toMatch(/Aufgeräumt: \d+ Autorisierungscodes/);
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM oauth_codes").rows[0].n)).toBe(0);
  });

  it("deleting the account removes everything", async () => {
    const user = await createUser(server, admin, "gone");
    await equip(user.client);
    expect((await admin.del(`/api/admin/users/${user.id}`)).status).toBe(200);
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM mcp_grants WHERE user_id = ?", user.id).rows[0].n)).toBe(0);
  });
});

// ── Client ID metadata documents ─────────────────────────────────────────────

describe("client ID metadata documents (CIMD)", () => {
  let cimd: TestServer;
  let owner: Client;
  let docs: Server;
  let base = "";
  const hits: Record<string, number> = {};
  let failCached = false;

  function doc(path: string, extra: Json = {}): Json {
    return { client_id: `${base}${path}`, client_name: "Test App", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", ...extra };
  }

  beforeAll(async () => {
    docs = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0];
      hits[path] = (hits[path] ?? 0) + 1;
      const json = (body: Json, headers: Record<string, string> = {}) => {
        res.writeHead(200, { "Content-Type": "application/json", ...headers });
        res.end(JSON.stringify(body));
      };
      switch (path) {
        case "/good.json":
          return json(doc(path));
        case "/cached.json":
          if (failCached) {
            res.writeHead(503);
            return res.end("down");
          }
          return json(doc(path), { "Cache-Control": "public, max-age=600" });
        case "/flaky.json":
          if (hits[path] === 1) {
            res.writeHead(500);
            return res.end("oops");
          }
          return json(doc(path));
        case "/mismatch.json":
          return json(doc(path, { client_id: `${base}/other.json` }));
        case "/secret.json":
          return json(doc(path, { client_secret: "s3cret" }));
        case "/shared-secret.json":
          return json(doc(path, { token_endpoint_auth_method: "client_secret_basic" }));
        case "/bad-redirect.json":
          return json(doc(path, { redirect_uris: ["http://example.org/cb"] }));
        case "/big.json":
          return json(doc(path, { padding: "x".repeat(6000) }));
        case "/text.json":
          res.writeHead(200, { "Content-Type": "text/plain" });
          return res.end(JSON.stringify(doc(path)));
        case "/redirect.json":
          res.writeHead(302, { Location: `${base}/good.json` });
          return res.end();
        default:
          res.writeHead(404);
          return res.end();
      }
    });
    await new Promise<void>((resolve) => docs.listen(0, "127.0.0.1", resolve));
    const address = docs.address();
    base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    cimd = await startServer({ SP_OAUTH_DCR: "0", SP_OAUTH_DEV_INSECURE_CIMD: "1" });
    owner = new Client(cimd);
    owner.adopt(await owner.post("/api/auth/setup", ADMIN));
  });

  afterAll(async () => {
    await cimd?.stop();
    await new Promise((resolve) => docs?.close(resolve));
  });

  const cq = (clientId: string) => query(authParams(cimd, clientId, pkcePair().challenge));

  it("advertises CIMD and no registration endpoint when DCR is off", async () => {
    const metadata = (await rawRequest(cimd, "GET", "/.well-known/oauth-authorization-server")).body;
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.registration_endpoint).toBeUndefined();
    expect((await register(cimd, { redirect_uris: [REDIRECT] })).status).toBe(404);
  });

  it("fetches and shows a valid document and completes the flow", async () => {
    const clientId = `${base}/good.json`;
    const res = await consent(owner, cq(clientId));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.client).toEqual({ clientId, name: "Test App", host: "127.0.0.1", registration: "cimd", verified: false, verifiedLabel: null });
    const tokens = await connect(cimd, owner, clientId);
    expect(await mcpStatus(cimd, tokens.access_token)).toBe(200);
    expect((await refresh(cimd, clientId, tokens.refresh_token)).status).toBe(200);
    const connections = (await owner.get("/api/me/mcp")).body.connections;
    expect(connections[0]).toMatchObject({ registration: "cimd", clientHost: "127.0.0.1", name: "Test App" });
  });

  it("rejects invalid documents and never follows redirects", async () => {
    for (const path of ["/mismatch.json", "/secret.json", "/shared-secret.json", "/bad-redirect.json", "/big.json", "/text.json", "/redirect.json", "/missing.json"]) {
      const res = await consent(owner, cq(`${base}${path}`));
      expect(res.status, path).toBe(400);
      expect(res.body.error).toBe("invalid_client");
    }
    expect(hits["/good.json"]).toBe(1); // the redirect target was never fetched
  });

  it("caches by max-age, uses a stale copy on transient errors and never caches errors", async () => {
    const clientId = `${base}/cached.json`;
    expect((await consent(owner, cq(clientId))).status).toBe(200);
    expect((await consent(owner, cq(clientId))).status).toBe(200);
    expect(hits["/cached.json"]).toBe(1);
    const row = cimd.sql("SELECT fetched_at, refresh_after FROM oauth_clients WHERE client_id = ?", clientId).rows[0];
    expect(Date.parse(row.refresh_after) - Date.parse(row.fetched_at)).toBe(600_000);

    cimd.sql("UPDATE oauth_clients SET refresh_after = '2000-01-01T00:00:00Z' WHERE client_id = ?", clientId);
    expect((await consent(owner, cq(clientId))).status).toBe(200);
    expect(hits["/cached.json"]).toBe(2);

    failCached = true;
    cimd.sql("UPDATE oauth_clients SET refresh_after = '2000-01-01T00:00:00Z' WHERE client_id = ?", clientId);
    expect((await consent(owner, cq(clientId))).status).toBe(200); // stale copy
    expect(hits["/cached.json"]).toBe(3);
    cimd.sql("UPDATE oauth_clients SET fetched_at = '2000-01-01T00:00:00Z' WHERE client_id = ?", clientId);
    const unavailable = await consent(owner, cq(clientId));
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.error).toBe("client_metadata_unavailable");

    const flaky = `${base}/flaky.json`;
    expect((await consent(owner, cq(flaky))).status).toBe(503);
    expect(cimd.sql("SELECT COUNT(*) AS n FROM oauth_clients WHERE client_id = ?", flaky).rows[0].n).toBe(0);
    expect((await consent(owner, cq(flaky))).status).toBe(200);
    expect(cimd.output()).toContain("client metadata fetch failed (127.0.0.1)");
  });

  it("refuses CIMD URLs that are not public https outside the test mode", async () => {
    const urls = [
      `${base}/good.json`,
      "https://127.0.0.1/client.json",
      "https://10.0.0.1/client.json",
      "https://[::1]/client.json",
      "https://claude.ai/",
      "https://claude.ai:8443/client.json",
      "https://claude.ai/a/../client.json",
      "https://chatgpt.com/oauth/client.json", // not in SP_OAUTH_CIMD_HOSTS
    ];
    for (const url of urls) {
      const res = await consent(alice, query(authParams(server, url, pkcePair().challenge)));
      expect(res.status, url).toBe(400);
      expect(res.body.error).toBe("invalid_client");
    }
  });

  it("only fetches from public addresses (SSRF)", () => {
    const php = (code: string) =>
      execFileSync("php", ["-r", `require 'api/_lib/bootstrap.php'; ${code}`], {
        cwd: repoRoot,
        env: { ...process.env, SP_ENV: "development", SP_DATA_DIR: server.dataDir },
      }).toString();
    expect(php(`try { oauth_cimd_pinned_ip('localhost'); echo 'allowed'; } catch (OAuthCimdInvalid $e) { echo $e->getMessage(); }`)).toBe(
      "host resolves to a non-public address",
    );
    expect(php("var_dump(oauth_cimd_url_parts('https://claude.ai/oauth/mcp-oauth-client-metadata') !== null);")).toContain("bool(true)");
    expect(php("var_dump(oauth_cimd_url_parts('https://Claude.ai/x'));")).toContain("NULL");
  });
});
