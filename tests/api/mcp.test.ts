import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_BLOCK_TYPES, createEmptyWorkshop } from "../../src/types/workshop";
import { Client, accountPerson, bearer, rateLimitBucket, rawRequest, repoRoot, startServer, workshop, type Json, type RawRes, type TestServer } from "./helpers";

/*
 * MCP endpoint POST /api/mcp (docs/API.md „KI-Verbindung (MCP)“): personal
 * access tokens, both protocol eras (initialize-based 2025-xx and stateless
 * 2026-07-28), header rules, the six tools and the schema-driven validator.
 * OAuth tokens are covered in oauth.test.ts.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };

let server: TestServer;
let admin: Client;
const users: Record<string, { id: number; client: Client; pat: string }> = {};
let rpcId = 0;

beforeAll(async () => {
  // Written in upper case on purpose: scheme and host are normalised (http://localhost:6274).
  server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For", SP_MCP_ALLOWED_ORIGINS: "HTTP://LocalHost:6274/" });
  admin = new Client(server);
  admin.adopt(await admin.post("/api/auth/setup", ADMIN));
  for (const key of ["owner", "editor", "viewer", "stranger"]) {
    const email = `${key}@example.org`;
    const res = await admin.post("/api/admin/users", { name: key[0].toUpperCase() + key.slice(1), email, role: "user", password: PW });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = new Client(server);
    expect((await client.login(email, PW)).status).toBe(200);
    users[key] = { id: res.body.user.id, client, pat: await createPat(client, ["sessions:read", "sessions:write"]) };
  }
});

afterAll(async () => {
  await server?.stop();
});

beforeEach(() => {
  // Each test starts with fresh rate-limit windows (120 requests/min per token).
  server.sql("DELETE FROM rate_limits");
});

async function createPat(client: Client, scopes: string[], name = "Test-Token"): Promise<string> {
  const res = await client.post("/api/me/mcp/tokens", { name, scopes, expiresInDays: 30 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.secret).toMatch(/^sp_pat_[A-Za-z0-9_-]{43}$/);
  return res.body.secret;
}

function mcp(token: string | null, body: unknown, headers: Record<string, string> = {}): Promise<RawRes> {
  return rawRequest(server, "POST", "/api/mcp", {
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? bearer(token) : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function legacy(token: string, method: string, params?: Json, version = "2025-11-25", headers: Record<string, string> = {}) {
  return mcp(token, { jsonrpc: "2.0", id: ++rpcId, method, ...(params !== undefined ? { params } : {}) }, { "MCP-Protocol-Version": version, ...headers });
}

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

function modern(token: string, method: string, params: Json = {}, headers: Record<string, string> = {}, meta: Json = META) {
  const name: Record<string, string> = typeof params.name === "string" ? { "Mcp-Name": params.name } : {};
  return mcp(
    token,
    { jsonrpc: "2.0", id: ++rpcId, method, params: { ...params, _meta: meta } },
    { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...name, ...headers },
  );
}

async function callTool(token: string, name: string, args: Json = {}): Promise<Json> {
  const res = await legacy(token, "tools/call", { name, arguments: args });
  expect(res.status, res.text).toBe(200);
  expect(res.body.error, res.text).toBeUndefined();
  return res.body.result;
}

async function toolOk(token: string, name: string, args: Json = {}): Promise<Json> {
  const result = await callTool(token, name, args);
  expect(result.isError, JSON.stringify(result.content)).toBe(false);
  expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  return result.structuredContent;
}

async function toolError(token: string, name: string, args: Json = {}): Promise<string> {
  const result = await callTool(token, name, args);
  expect(result.isError, JSON.stringify(result)).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  return result.content[0].text as string;
}

const sha256hex = (value: string) => createHash("sha256").update(value).digest("hex");

function sessionCount(): number {
  return Number(server.sql("SELECT COUNT(*) AS n FROM sessions").rows[0].n);
}

function item(id: string | undefined, title: string, extra: Json = {}): Json {
  return { ...(id ? { id } : {}), type: "block", title, duration: 10, ...extra };
}

// ── Personal access tokens ───────────────────────────────────────────────────

describe("personal access tokens (/api/me/mcp)", () => {
  it("lists the server URL and the tokens without secrets", async () => {
    const res = await users.owner.client.get("/api/me/mcp");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      enabled: true,
      serverUrl: `${server.base}/api/mcp`,
      scopes: ["sessions:read", "sessions:write"],
      connections: [],
      limits: { maxTokens: 20, expiresInDays: [30, 90, 180, 365], defaultExpiresInDays: 90 },
    });
    expect(res.body.tokens).toHaveLength(1);
    const token = res.body.tokens[0];
    expect(Object.keys(token).sort()).toEqual(["createdAt", "expiresAt", "hint", "id", "lastUsedAt", "name", "scopes"]);
    expect(token.hint).toBe(users.owner.pat.slice(0, 11));
    expect(JSON.stringify(res.body)).not.toContain(users.owner.pat);
    // Only hashes are stored.
    expect(JSON.stringify(server.sql("SELECT * FROM mcp_tokens").rows)).not.toContain(users.owner.pat);
  });

  it("asks for the password when the login is older than 10 minutes", async () => {
    const res = await admin.post("/api/admin/users", { name: "Stale", email: "stale@example.org", role: "user", password: PW });
    expect(res.status).toBe(201);
    const client = new Client(server);
    await client.login("stale@example.org", PW);
    expect((await client.get("/api/me/mcp")).body.reauthRequired).toBe(false);
    const token = client.cookies.get("sp_session")!;
    server.sql("UPDATE logins SET created_at = ? WHERE token_hash = ?", "2000-01-01T00:00:00Z", sha256hex(token));
    expect((await client.get("/api/me/mcp")).body.reauthRequired).toBe(true);
    const input = { name: "Gestohlen?", scopes: ["sessions:read", "sessions:write"], expiresInDays: 365 };
    const missing = await client.post("/api/me/mcp/tokens", input);
    expect(missing.status).toBe(422);
    expect(Object.keys(missing.body.fields)).toEqual(["currentPassword"]);
    const wrong = await client.post("/api/me/mcp/tokens", { ...input, currentPassword: "wrong-password" });
    expect(wrong.status).toBe(422);
    expect(wrong.body.fields.currentPassword).toMatch(/falsch/);
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM mcp_grants WHERE user_id = ?", res.body.user.id).rows[0].n)).toBe(0);
    // Invalid fields are reported first, without using up a password attempt.
    expect(Object.keys((await client.post("/api/me/mcp/tokens", { ...input, name: "" })).body.fields)).toEqual(["name"]);
    const right = await client.post("/api/me/mcp/tokens", { ...input, currentPassword: PW });
    expect(right.status, JSON.stringify(right.body)).toBe(201);
    const bucket = server.sql("SELECT hits FROM rate_limits WHERE bucket = ?", rateLimitBucket("password", "user", String(res.body.user.id))).rows;
    expect(Number(bucket[0].hits)).toBe(2);
  });

  it("validates name, scopes and expiry", async () => {
    const c = users.stranger.client;
    const res = await c.post("/api/me/mcp/tokens", { name: " ", scopes: ["sessions:delete"], expiresInDays: 7 });
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.fields).sort()).toEqual(["expiresInDays", "name", "scopes"]);
    expect((await c.post("/api/me/mcp/tokens", { name: "x\u0001", scopes: ["sessions:read"] })).body.fields.name).toBeTruthy();
    expect((await c.post("/api/me/mcp/tokens", { name: "x".repeat(101), scopes: ["sessions:read"] })).body.fields.name).toBeTruthy();
    // Default expiry 90 days; sessions:write implies sessions:read.
    const ok = await c.post("/api/me/mcp/tokens", { name: "Nur schreiben", scopes: ["sessions:write"] });
    expect(ok.status).toBe(201);
    expect(ok.body.token.scopes).toEqual(["sessions:read", "sessions:write"]);
    const days = (Date.parse(ok.body.token.expiresAt) - Date.parse(ok.body.token.createdAt)) / 86400_000;
    expect(days).toBe(90);
    expect((await c.del(`/api/me/mcp/tokens/${ok.body.token.id}`)).body).toEqual({ ok: true });
  });

  it("requires login and CSRF", async () => {
    expect((await new Client(server).get("/api/me/mcp")).status).toBe(401);
    const res = await users.stranger.client.post("/api/me/mcp/tokens", { name: "x", scopes: ["sessions:read"] }, { csrf: false });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("csrf");
  });

  it("revokes only own tokens; ids are checked", async () => {
    const token = await createPat(users.stranger.client, ["sessions:read"], "Weg");
    const list = (await users.stranger.client.get("/api/me/mcp")).body.tokens;
    const id = list.find((t: Json) => t.name === "Weg").id;
    expect((await users.owner.client.del(`/api/me/mcp/tokens/${id}`)).status).toBe(404);
    expect((await users.stranger.client.del("/api/me/mcp/tokens/abc")).status).toBe(400);
    expect((await users.stranger.client.del(`/api/me/mcp/connections/${id}`)).status).toBe(404);
    expect((await users.stranger.client.del(`/api/me/mcp/tokens/${id}`)).status).toBe(200);
    expect((await users.stranger.client.del(`/api/me/mcp/tokens/${id}`)).status).toBe(404);
    expect((await legacy(token, "ping")).status).toBe(401);
  });

  it("allows at most 20 active tokens and 10 creations per 15 minutes", async () => {
    const res = await admin.post("/api/admin/users", { name: "Viele", email: "viele@example.org", role: "user", password: PW });
    const client = new Client(server);
    await client.login("viele@example.org", PW);
    const userId = res.body.user.id;
    const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    for (let i = 0; i < 20; i++) {
      server.sql(
        `INSERT INTO mcp_grants (user_id, kind, client_ref, name, scope, resource, created_at, expires_at)
         VALUES (?, 'pat', NULL, ?, 'sessions:read', ?, ?, '2099-01-01T00:00:00Z')`,
        userId, `alt ${i}`, `${server.base}/api/mcp`, now,
      );
    }
    const full = await client.post("/api/me/mcp/tokens", { name: "21.", scopes: ["sessions:read"] });
    expect(full.status).toBe(422);
    expect(full.body.fields).toBeUndefined();
    server.sql("DELETE FROM mcp_grants WHERE user_id = ?", userId);
    server.sql("DELETE FROM rate_limits"); // every creation request counts, also the refused one
    for (let i = 0; i < 10; i++) {
      expect((await client.post("/api/me/mcp/tokens", { name: `t${i}`, scopes: ["sessions:read"] })).status).toBe(201);
    }
    const limited = await client.post("/api/me/mcp/tokens", { name: "zu viel", scopes: ["sessions:read"] });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

// ── Authentication, origin, methods ──────────────────────────────────────────

describe("authentication and transport rules", () => {
  const challenge = () =>
    `Bearer resource_metadata="${server.base}/.well-known/oauth-protected-resource/api/mcp", scope="sessions:read sessions:write"`;

  it("answers 401 with the resource metadata challenge without a token", async () => {
    const res = await mcp(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(challenge());
    expect(res.body.error).toBe("invalid_request");
  });

  it("rejects garbage, expired and revoked tokens and inactive accounts", async () => {
    const invalid = await legacy("sp_pat_" + "x".repeat(43), "ping");
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("www-authenticate")).toBe(
      `Bearer error="invalid_token", error_description="The access token is invalid or expired", resource_metadata="${server.base}/.well-known/oauth-protected-resource/api/mcp", scope="sessions:read sessions:write"`,
    );
    expect(invalid.body.error).toBe("invalid_token");
    expect((await legacy("nonsense", "ping")).status).toBe(401);
    expect((await mcp(null, { jsonrpc: "2.0", id: 1, method: "ping" }, { Authorization: "Basic dXNlcjpwdw==" })).status).toBe(401);

    const expiring = await createPat(users.viewer.client, ["sessions:read"], "läuft ab");
    expect((await legacy(expiring, "ping")).status).toBe(200);
    server.sql("UPDATE mcp_grants SET expires_at = '2000-01-01T00:00:00Z' WHERE name = 'läuft ab'");
    expect((await legacy(expiring, "ping")).status).toBe(401);

    // Audience binding: a token for another resource URL is not accepted.
    const other = await createPat(users.viewer.client, ["sessions:read"], "andere Ressource");
    server.sql("UPDATE mcp_grants SET resource = 'https://other.example/api/mcp' WHERE name = 'andere Ressource'");
    expect((await legacy(other, "ping")).status).toBe(401);
  });

  it("never accepts the login cookie and REST never accepts bearer tokens", async () => {
    const cookie = [...users.owner.client.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    expect((await mcp(null, { jsonrpc: "2.0", id: 1, method: "ping" }, { Cookie: cookie })).status).toBe(401);
    const rest = await rawRequest(server, "GET", "/api/sessions", { headers: bearer(users.owner.pat) });
    expect(rest.status).toBe(401);
  });

  it("locks out a deactivated account", async () => {
    const res = await admin.post("/api/admin/users", { name: "Weg", email: "weg@example.org", role: "user", password: PW });
    const client = new Client(server);
    await client.login("weg@example.org", PW);
    const pat = await createPat(client, ["sessions:read"]);
    expect((await legacy(pat, "ping")).status).toBe(200);
    // Simulate a deactivation that did not revoke (e.g. direct DB change): the check still applies.
    server.sql("UPDATE users SET is_active = 0 WHERE id = ?", res.body.user.id);
    expect((await legacy(pat, "ping")).status).toBe(401);
  });

  it("checks the Origin header", async () => {
    const evil = await legacy(users.owner.pat, "ping", undefined, "2025-11-25", { Origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    expect(evil.body.error.code).toBe(-32600);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
    expect((await legacy(users.owner.pat, "ping", undefined, "2025-11-25", { Origin: "null" })).status).toBe(403);
    for (const origin of ["https://claude.ai", "https://chatgpt.com", server.base, "http://localhost:6274"]) {
      const res = await legacy(users.owner.pat, "ping", undefined, "2025-11-25", { Origin: origin });
      expect(res.status, origin).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(origin);
      expect(res.headers.get("vary")).toContain("Origin");
      expect(res.headers.get("access-control-expose-headers")).toContain("WWW-Authenticate");
    }
    // Without a token the 401 also carries CORS headers for allowed origins (browser clients read the challenge).
    const anon = await mcp(null, { jsonrpc: "2.0", id: 1, method: "ping" }, { Origin: "https://claude.ai" });
    expect(anon.status).toBe(401);
    expect(anon.headers.get("access-control-allow-origin")).toBe("https://claude.ai");
  });

  it("answers CORS preflights only for allowed origins", async () => {
    const ok = await rawRequest(server, "OPTIONS", "/api/mcp", {
      headers: { Origin: "http://localhost:6274", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, mcp-protocol-version" },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://localhost:6274");
    expect(ok.headers.get("access-control-allow-headers")).toContain("MCP-Protocol-Version");
    expect(ok.headers.get("access-control-allow-headers")).toContain("Mcp-Name");
    expect(ok.headers.get("access-control-allow-methods")).toContain("POST");
    const bad = await rawRequest(server, "OPTIONS", "/api/mcp", { headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" } });
    expect(bad.status).toBe(204);
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
    // Other API paths keep the same-origin policy.
    const rest = await rawRequest(server, "OPTIONS", "/api/sessions", { headers: { Origin: "https://claude.ai" } });
    expect(rest.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("allows only POST", async () => {
    for (const method of ["GET", "DELETE", "PUT"]) {
      const res = await rawRequest(server, method, "/api/mcp", { headers: bearer(users.owner.pat) });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  it("rate-limits requests per token", async () => {
    const pat = await createPat(users.viewer.client, ["sessions:read"], "Limit");
    expect((await legacy(pat, "ping")).status).toBe(200);
    const grantId = server.sql("SELECT id FROM mcp_grants WHERE name = 'Limit'").rows[0].id;
    server.sql("UPDATE rate_limits SET hits = 120 WHERE bucket = ?", rateLimitBucket("mcp", "grant", String(grantId)));
    const res = await legacy(pat, "ping");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(res.body.error.code).toBe(-31029);
  });
});

// ── Legacy era (initialize) ──────────────────────────────────────────────────

describe("legacy protocol (2025-03-26 … 2025-11-25)", () => {
  it("initializes statelessly and echoes supported versions", async () => {
    const res = await mcp(users.owner.pat, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("mcp-session-id")).toBeNull();
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(res.body.result.protocolVersion).toBe("2025-06-18");
    expect(res.body.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(res.body.result.serverInfo).toMatchObject({ name: "sessionplan", title: "Sessionplan", websiteUrl: server.base });
    expect(res.body.result.instructions).toContain("update_session");
    const old = await mcp(users.owner.pat, { jsonrpc: "2.0", id: "a", method: "initialize", params: { protocolVersion: "2024-11-05" } });
    expect(old.body).toMatchObject({ id: "a", result: { protocolVersion: "2025-11-25" } });
  });

  it("acknowledges notifications and responses with 202", async () => {
    for (const body of [
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
      { jsonrpc: "2.0", id: 5, result: {} },
    ]) {
      const res = await mcp(users.owner.pat, body, { "MCP-Protocol-Version": "2025-11-25" });
      expect(res.status).toBe(202);
      expect(res.text).toBe("");
    }
  });

  it("lists the six tools in a fixed order", async () => {
    const res = await legacy(users.owner.pat, "tools/list");
    expect(res.status).toBe(200);
    const tools = res.body.result.tools;
    expect(tools.map((t: Json) => t.name)).toEqual([
      "get_session_format", "list_sessions", "get_session", "create_session", "update_session", "rename_session",
    ]);
    expect(res.text).toContain('"inputSchema":{"type":"object","properties":{},"additionalProperties":false}');
    for (const tool of tools) {
      expect(typeof tool.title).toBe("string");
      expect(tool.annotations).toHaveProperty("readOnlyHint");
      expect(tool.annotations.openWorldHint).toBe(false);
    }
    expect(tools[4].annotations.destructiveHint).toBe(true);
    // The session schema is generated from public/data/sessionplan.schema.json.
    const create = tools[3].inputSchema;
    expect(create.required).toEqual(["data"]);
    expect(create.$defs.item.properties.color).toBeTruthy();
    expect(create.$defs.team).toBeTruthy();
    expect(create.$defs.item.required).toEqual(["type", "title", "duration"]);
    expect(JSON.stringify(create)).not.toMatch(/"(allOf|pattern|propertyNames|\$schema)"/);
    expect(res.body.result.ttlMs).toBeUndefined();
  });

  it("answers ping with {} and unknown methods with -32601", async () => {
    const ping = await legacy(users.owner.pat, "ping", undefined, "2025-03-26");
    expect(ping.text).toContain('"result":{}');
    const unknown = await legacy(users.owner.pat, "resources/list");
    expect(unknown.status).toBe(200);
    expect(unknown.body.error.code).toBe(-32601);
    // Missing header = 2025-03-26.
    const noHeader = await mcp(users.owner.pat, { jsonrpc: "2.0", id: 9, method: "ping" });
    expect(noHeader.status).toBe(200);
  });

  it("rejects bad versions, batches and malformed JSON", async () => {
    const version = await legacy(users.owner.pat, "ping", undefined, "1999-01-01");
    expect(version.status).toBe(400);
    expect(version.body.error.code).toBe(-32600);
    const modernHeader = await legacy(users.owner.pat, "tools/list", undefined, "2026-07-28");
    expect(modernHeader.status).toBe(400);
    expect(modernHeader.body.error.code).toBe(-32602);
    const batch = await mcp(users.owner.pat, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(batch.status).toBe(400);
    expect(batch.body.error.code).toBe(-32600);
    expect(batch.body.error.message).toContain("Batching");
    const parse = await mcp(users.owner.pat, "{not json");
    expect(parse.status).toBe(400);
    expect(parse.body).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    for (const body of [{ id: 1, method: "ping" }, { jsonrpc: "2.0", id: null, method: "ping" }, { jsonrpc: "2.0", id: 1.5, method: "ping" }]) {
      const res = await mcp(users.owner.pat, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe(-32600);
    }
    const params = await mcp(users.owner.pat, { jsonrpc: "2.0", id: 1, method: "tools/list", params: [1] });
    expect(params.body.error.code).toBe(-32602);
  });
});

// ── Modern era (2026-07-28) ──────────────────────────────────────────────────

describe("modern protocol (2026-07-28)", () => {
  it("serves server/discover with resultType and serverInfo", async () => {
    const res = await modern(users.owner.pat, "server/discover");
    expect(res.status, res.text).toBe(200);
    const result = res.body.result;
    expect(result.supportedVersions).toEqual(["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"]);
    expect(result.resultType).toBe("complete");
    expect(result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(result._meta["io.modelcontextprotocol/serverInfo"].name).toBe("sessionplan");
    expect(result.ttlMs).toBe(3_600_000);
    expect(result.cacheScope).toBe("public");
  });

  it("lists tools with ttlMs and cacheScope", async () => {
    const res = await modern(users.owner.pat, "tools/list");
    expect(res.body.result.tools).toHaveLength(6);
    expect(res.body.result).toMatchObject({ ttlMs: 300_000, cacheScope: "public", resultType: "complete" });
  });

  it("checks the protocol headers against the body", async () => {
    const mismatch = await modern(users.owner.pat, "tools/list", {}, { "MCP-Protocol-Version": "2025-11-25" });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe(-32020);
    const method = await modern(users.owner.pat, "tools/list", {}, { "Mcp-Method": "tools/call" });
    expect(method.status).toBe(400);
    expect(method.body.error.code).toBe(-32020);
    const missingMethod = await mcp(users.owner.pat, { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: META } }, { "MCP-Protocol-Version": "2026-07-28" });
    expect(missingMethod.body.error.code).toBe(-32020);
    const name = await modern(users.owner.pat, "tools/call", { name: "list_sessions", arguments: {} }, { "Mcp-Name": "get_session" });
    expect(name.status).toBe(400);
    expect(name.body.error.code).toBe(-32020);
    // Base64 sentinel for header values.
    const encoded = `=?base64?${Buffer.from("list_sessions").toString("base64")}?=`;
    const ok = await modern(users.owner.pat, "tools/call", { name: "list_sessions", arguments: {} }, { "Mcp-Name": encoded });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.result).toMatchObject({ isError: false, resultType: "complete" });
  });

  it("rejects unsupported versions with the supported list", async () => {
    const res = await modern(users.owner.pat, "tools/list", {}, { "MCP-Protocol-Version": "2099-01-01" }, {
      ...META,
      "io.modelcontextprotocol/protocolVersion": "2099-01-01",
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe(-32022);
    expect(res.body.error.data).toEqual({ supported: ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"], requested: "2099-01-01" });
  });

  it("requires clientCapabilities and answers unknown methods with 404", async () => {
    const { ["io.modelcontextprotocol/clientCapabilities"]: _caps, ...noCaps } = META;
    const caps = await modern(users.owner.pat, "tools/list", {}, {}, noCaps);
    expect(caps.status).toBe(400);
    expect(caps.body.error.code).toBe(-32602);
    const unknown = await modern(users.owner.pat, "prompts/list");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe(-32601);
    const ping = await modern(users.owner.pat, "ping");
    expect(ping.status).toBe(404);
  });

  it("answers unknown tools with -32602 (HTTP 200)", async () => {
    const res = await modern(users.owner.pat, "tools/call", { name: "delete_session", arguments: {} });
    expect(res.status).toBe(200);
    expect(res.body.error.code).toBe(-32602);
  });
});

// ── Tools ────────────────────────────────────────────────────────────────────

describe("tools", () => {
  let created: Json;

  it("get_session_format returns the canonical schema, rules and limits", async () => {
    const format = await toolOk(users.owner.pat, "get_session_format");
    const canonical = JSON.parse(readFileSync(join(repoRoot, "public/data/sessionplan.schema.json"), "utf8"));
    expect(format.schema).toEqual(canonical);
    expect(format.defaultBlockTypes).toEqual(DEFAULT_BLOCK_TYPES);
    expect(format.limits).toMatchObject({ maxItems: 500, maxDays: 14, maxLanes: 10, maxBytes: 2097152 });
    expect(format.rules.length).toBeGreaterThan(5);
    expect(await toolError(users.owner.pat, "get_session_format", { x: 1 })).toContain("Unknown argument");
  });

  it("create_session normalizes a minimal plan and computes stats", async () => {
    const before = sessionCount();
    created = await toolOk(users.owner.pat, "create_session", {
      data: {
        workshop: { title: "Vorstandsklausur", startTime: "09:00" },
        items: [
          item(undefined, "Ankommen", { duration: 15, blockTypeId: "break" }),
          {
            type: "breakout",
            title: "Arbeitsphase",
            duration: 45,
            lanes: 2,
            children: [item(undefined, "Raum A", { laneIndex: 0, duration: 45 }), item(undefined, "Raum B", { laneIndex: 1, duration: 40 })],
          },
        ],
      },
    });
    expect(sessionCount()).toBe(before + 1);
    expect(created).toMatchObject({ version: 1, title: "Vorstandsklausur", itemCount: 2, totalDuration: 60 });
    expect(created.url).toBe(`${server.base}/s/${created.sessionId}`);
    expect(created.warnings.join(" ")).toContain("default categories");

    const rest = await users.owner.client.get(`/api/sessions/${created.sessionId}`);
    expect(rest.status).toBe(200);
    const session = rest.body.session;
    expect(session).toMatchObject({ title: "Vorstandsklausur", itemCount: 2, totalDuration: 60, version: 1, permission: "owner" });
    expect(session.data.version).toBe("1.0");
    expect(session.data.blockTypes).toEqual(DEFAULT_BLOCK_TYPES);
    // The owner is listed among the persons from the start (wave 6, member_persons.php).
    expect(session.data.persons).toEqual([accountPerson({ id: users.owner.id, name: "Owner" })]);
    expect(session.data.workshop).toMatchObject({ description: "", date: null, startTime: "09:00" });
    expect(session.data.workshop.lastModified).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const first = session.data.items[0];
    expect(first).toMatchObject({ type: "block", title: "Ankommen", notes: "", blockTypeId: "break" });
    expect(first).not.toHaveProperty("material");
    // Without fields and builtinFields: the defaults of a new session („Notizen“ + „Regie“, half width each).
    expect(session.data.fields).toEqual([{ id: "text-field", name: "Regie", type: "longtext", width: "half" }]);
    expect(session.data.builtinFields).toEqual({ notes: { width: "half" } });
    expect(created.warnings.join(" ")).toContain('the own text field "Regie" (id "text-field", half width)');
    expect(first.id).toMatch(/^mcp-[A-Za-z0-9]{8}$/);
    expect(session.data.items[1].children[0].blockTypeId).toBeNull();
    const ids = [first.id, session.data.items[1].id, ...session.data.items[1].children.map((c: Json) => c.id)];
    expect(new Set(ids).size).toBe(4);
  });

  it("create_session accepts data as a JSON string", async () => {
    const res = await toolOk(users.owner.pat, "create_session", {
      data: "```json\n" + JSON.stringify(workshop("Als Text", { items: [item("a", "Eins")] })) + "\n```",
    });
    expect(res.title).toBe("Als Text");
    expect(await toolError(users.owner.pat, "create_session", { data: "{kaputt" })).toContain("not valid JSON");
    expect(await toolError(users.owner.pat, "create_session", { data: [1] })).toContain("session object");
    expect(await toolError(users.owner.pat, "create_session", {})).toContain("session object");
    expect(await toolError(users.owner.pat, "create_session", { data: {}, extra: 1 })).toContain("Unknown argument");
  });

  it("rejects invalid plans with path messages and writes nothing", async () => {
    const before = sessionCount();
    const message = await toolError(users.owner.pat, "create_session", {
      data: workshop("Kaputt", {
        blockTypes: [{ id: "talk", name: "Vortrag", color: "#123456" }],
        items: [
          item("b1", "Doppelt"),
          item("b1", "Doppelt 2", { blockTypeId: "missing" }),
          { id: "br", type: "breakout", title: "Räume", duration: 30, lanes: 2, children: [item("c1", "Zu weit", { laneIndex: 2 })] },
          { id: "g", type: "group", title: "Gruppe", duration: 5, children: [{ id: "g2", type: "group", title: "Verschachtelt", duration: 1, children: [] }] },
          item("t", "Zeit", { fixedStartTime: "25:00", duration: -5, color: "red" }),
          item("u", "Unbekannt", { nonsense: true }),
        ],
      }),
    });
    expect(message).toContain("nothing was saved");
    expect(message).toContain('data.items[1].id: duplicate item id "b1"');
    expect(message).toContain('data.items[1].blockTypeId: unknown category "missing"');
    expect(message).toContain('data.items[2].children[0].laneIndex: must be less than lanes (2) of breakout "br"');
    expect(message).toContain("data.items[3].children[0].type: must be one of block, breakout");
    expect(message).toContain("data.items[4].fixedStartTime: has an invalid format");
    expect(message).toContain("data.items[4].duration: must be >= 0");
    expect(message).toContain("data.items[5].nonsense: unknown property");
    expect(sessionCount()).toBe(before);
  });

  it("enforces the item limit and the days rules", async () => {
    const many = Array.from({ length: 501 }, (_, i) => item(`i${i}`, `Punkt ${i}`));
    const tooMany = await toolError(users.owner.pat, "create_session", { data: workshop("Viel", { items: many }) });
    expect(tooMany).toContain("data.items: must contain at most 500 entries");
    expect(tooMany).toContain("contains 501 items in total");
    const spread = await toolError(users.owner.pat, "create_session", {
      data: workshop("Tage", {
        items: Array.from({ length: 300 }, (_, i) => item(`a${i}`, "x")),
        days: [{ id: "d1", items: [] }, { id: "d2", items: Array.from({ length: 201 }, (_, i) => item(`b${i}`, "y")) }, { id: "d2" }],
      }),
    });
    expect(spread).toContain("contains 501 items in total");
    expect(spread).toContain("data.days[0].items: must be omitted");
    expect(spread).toContain('duplicate day id "d2"');
  });

  it("refuses huge data early, as object and as JSON string (memory protection)", async () => {
    const before = sessionCount();
    // Far above the limit: rejected before normalising (no ids generated for 50 000 items).
    const empties = Array.from({ length: 50_000 }, () => ({}));
    const started = Date.now();
    const asObject = await toolError(users.owner.pat, "create_session", { data: { workshop: { title: "x" }, items: empties } });
    expect(asObject).toContain("contains 50000 items in total");
    expect(asObject).not.toContain("ids were generated");
    // The same as a string: the body's limits apply to the string as well.
    const asString = await toolError(users.owner.pat, "create_session", { data: JSON.stringify({ workshop: { title: "x" }, items: empties }) });
    expect(asString).toContain("contains 50000 items in total");
    const deep = "[" + Array.from({ length: 150_000 }, () => "{}").join(",") + "]";
    const containers = await toolError(users.owner.pat, "create_session", { data: `{"items":${deep}}` });
    expect(containers).toContain("too deeply structured");
    const big = await toolError(users.owner.pat, "create_session", { data: `{"workshop":{"title":"${"x".repeat(2 * 1024 * 1024)}"}}` });
    expect(big).toContain("too large");
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(sessionCount()).toBe(before);
    // The server is still fine.
    expect((await toolOk(users.owner.pat, "list_sessions")).sessions).toBeDefined();
  });

  it("validates wave-2 data: teams, colours, custom fields and files", async () => {
    const good = await toolOk(users.owner.pat, "create_session", {
      data: workshop("Felder", {
        teams: [{ id: "t1", name: "Moderation", color: "#0891B2" }],
        persons: [{ id: "p1", name: "Kim", color: "#123456", teamId: "t1" }],
        fields: [
          { id: "f-text", name: "Ansprechperson", type: "longtext" },
          { id: "f-link", name: "Unterlagen", type: "link" },
          { id: "f-file", name: "Dateien", type: "file" },
        ],
        items: [
          { id: "g", type: "group", title: "Block", duration: 20, color: "#AA00FF", children: [item("g1", "Kind", { personIds: ["p1"] })] },
          item("x", "Mit Werten", {
            color: "#FF0000",
            fieldValues: { "f-text": "Kim", "f-link": [{ url: "https://example.org", label: "Seite" }], "f-file": [] },
          }),
        ],
      }),
    });
    const data = (await users.owner.client.get(`/api/sessions/${good.sessionId}`)).body.session.data;
    expect(data.items[0].color).toBe("#AA00FF");
    expect(data.items[1].color).toBeUndefined(); // blocks take their category colour
    expect(data.items[1].fieldValues).toEqual({ "f-text": "Kim", "f-link": [{ url: "https://example.org", label: "Seite" }] });

    const bad = await toolError(users.owner.pat, "create_session", {
      data: workshop("Felder kaputt", {
        teams: [{ id: "t1", name: "A", color: "#000000" }],
        persons: [{ id: "p1", name: "Kim", color: "#123456", teamId: "t9" }],
        fields: [{ id: "f1", name: "Text", type: "longtext" }, { id: "f2", name: "Link", type: "link" }, { id: "f3", name: "Datei", type: "file" }],
        items: [
          { id: "g", type: "group", title: "G", duration: 5, color: "lila", children: [] },
          item("a", "A", {
            personIds: ["p2"],
            fieldValues: {
              f1: ["kein Text"],
              f2: "kein Link",
              f3: [{ attachmentId: "AAAAAAAAAAAAAAAA", name: "x.pdf", size: 1, mime: "application/pdf" }],
              f9: "unbekannt",
            },
          }),
        ],
      }),
    });
    expect(bad).toContain('data.persons[0].teamId: unknown team "t9"');
    expect(bad).toContain("data.items[0].color: has an invalid format");
    expect(bad).toContain('data.items[1].personIds[0]: unknown person "p2"');
    expect(bad).toContain('data.items[1].fieldValues.f1: must be a string');
    expect(bad).toContain('data.items[1].fieldValues.f2: must be an array');
    expect(bad).toContain('unknown file "AAAAAAAAAAAAAAAA"');
    expect(bad).toContain('data.items[1].fieldValues.f9: unknown field "f9"');
  });

  it("names the actual problem of an invalid link or file value", async () => {
    const fields = [{ id: "fl", name: "Link", type: "link" }, { id: "ff", name: "Datei", type: "file" }];
    const check = (fieldValues: Json) =>
      toolError(users.owner.pat, "create_session", { data: workshop("Werte", { fields, items: [item("a", "A", { fieldValues })] }) });
    const ftp = await check({ fl: [{ url: "ftp://example.org" }] });
    expect(ftp).toContain("data.items[0].fieldValues.fl[0].url: has an invalid format");
    expect(ftp).not.toContain("does not match any allowed form");
    expect(ftp).not.toContain("must be string");
    expect(await check({ fl: [{ url: "https://example.org", label: "x".repeat(201) }] })).toContain(
      "data.items[0].fieldValues.fl[0].label: must have at most 200 characters",
    );
    expect(await check({ fl: [{ url: "https://example.org", title: "x" }] })).toContain("data.items[0].fieldValues.fl[0].title: unknown property");
    // A file reference is recognised as such (and not reported as a broken link).
    const file = await check({ ff: [{ attachmentId: "AAAAAAAAAAAAAAAA" }] });
    expect(file).toContain("data.items[0].fieldValues.ff[0].name: is required");
    expect(file).not.toContain(".url: is required");
    expect(await check({ fl: { url: "https://example.org" } })).toContain("data.items[0].fieldValues.fl: must be string or array, got object");
  });

  it("accepts field widths and the notes width and normalises automatic away; older data is upgraded with warnings", async () => {
    const res = await toolOk(users.owner.pat, "create_session", {
      data: workshop("Breiten", {
        fields: [
          { id: "f1", name: "Redner*in", type: "text", width: "half" },
          { id: "f2", name: "Antragsnummer", type: "text", width: "auto" },
          { id: "f3", name: "Antragstext", type: "longtext", width: null },
        ],
        builtinFields: { notes: { width: "third" }, material: { enabled: true, width: "auto" } },
        items: [item("a", "A", { material: "Stimmkarten" })],
      }),
    });
    const warnings = res.warnings.join("\n");
    expect(warnings).toContain('fields[0].type "text" is no longer supported');
    expect(warnings).toContain('fields[1].type "text" is no longer supported');
    expect(warnings).toContain('1 item(s) carried "material", which is no longer part of the format: it was moved into the own field "Material" (fields[].id "material-field")');
    expect(warnings).toContain("builtinFields.material is no longer part of the format");
    expect(warnings).not.toContain("default fields");
    const data = (await users.owner.client.get(`/api/sessions/${res.sessionId}`)).body.session.data;
    // The former one-line type is stored as longtext; an automatic width becomes half.
    expect(data.fields).toEqual([
      { id: "f1", name: "Redner*in", type: "longtext", width: "half" },
      { id: "f2", name: "Antragsnummer", type: "longtext", width: "half" },
      { id: "f3", name: "Antragstext", type: "longtext" },
      { id: "material-field", name: "Material", type: "longtext", width: "half" },
    ]);
    expect(data.builtinFields).toEqual({ notes: { width: "third" } });
    expect(data.items[0]).not.toHaveProperty("material");
    expect(data.items[0].fieldValues).toEqual({ "material-field": "Stimmkarten" });

    // Empty settings and null go away entirely (and with them the defaults of a new session: the key was sent).
    const empty = await toolOk(users.owner.pat, "create_session", {
      data: workshop("Leer", { builtinFields: { notes: { width: "auto" }, material: null }, items: [item("a", "A")] }),
    });
    const emptyData = (await users.owner.client.get(`/api/sessions/${empty.sessionId}`)).body.session.data;
    expect(emptyData).not.toHaveProperty("builtinFields");
    expect(emptyData).not.toHaveProperty("fields");
    const none = await toolOk(users.owner.pat, "create_session", { data: workshop("Null", { builtinFields: null, items: [item("a", "A")] }) });
    expect((await users.owner.client.get(`/api/sessions/${none.sessionId}`)).body.session.data).not.toHaveProperty("builtinFields");
  });

  it("rejects unknown widths and unknown settings with path messages", async () => {
    const bad = await toolError(users.owner.pat, "create_session", {
      data: workshop("Breiten kaputt", {
        fields: [{ id: "f1", name: "Text", type: "longtext", width: "quarter" }, { id: "f2", name: "Datum", type: "date" }],
        builtinFields: { notes: { width: "half", hidden: true }, foo: {} },
        items: [item("a", "A")],
      }),
    });
    expect(bad).toContain("data.fields[0].width");
    expect(bad).toContain("data.fields[1].type");
    expect(bad).toContain("data.builtinFields.notes.hidden: unknown property");
    expect(bad).toContain("data.builtinFields.foo: unknown property");
    // The schema itself knows no material any more (the validator upgrades it before the check).
    const schema = (await toolOk(users.owner.pat, "get_session_format")).schema;
    expect(schema.$defs.item.properties).not.toHaveProperty("material");
    expect(schema.$defs.item.required).not.toContain("material");
    expect(schema.properties.builtinFields.properties).not.toHaveProperty("material");
    expect(schema.$defs.field.properties.type.enum).toEqual(["longtext", "link", "file"]);
  });

  it("moves material of older data into the own field „Material“ and keeps every text, also library texts", async () => {
    const res = await toolOk(users.owner.pat, "create_session", {
      data: workshop("Material", {
        items: [item("a", "A", { material: "Stimmkarten" }), { id: "g", type: "group", title: "G", duration: 5, material: "  ", children: [item("b", "B", { material: 7 })] }],
        days: [{ id: "day-1" }, { id: "day-2", items: [item("c", "C", { material: "Flipchart" })] }],
      }),
    });
    const warnings = res.warnings.join("\n");
    expect(warnings).toContain('3 item(s) carried "material"');
    // No fields or builtinFields were sent: the defaults of a new session come first, then „Material“.
    expect(warnings).toContain("default fields of a new session");
    const data = (await users.owner.client.get(`/api/sessions/${res.sessionId}`)).body.session.data;
    expect(data.fields.map((f: Json) => f.id)).toEqual(["text-field", "material-field"]);
    expect(data.items[0].fieldValues).toEqual({ "material-field": "Stimmkarten" });
    expect(data.items[1]).not.toHaveProperty("fieldValues");
    expect(data.items[1].children[0].fieldValues).toEqual({ "material-field": "7" });
    expect(data.days[1].items[0].fieldValues).toEqual({ "material-field": "Flipchart" });
    expect(JSON.stringify(data)).not.toContain('"material"');

    const without = await toolOk(users.owner.pat, "create_session", { data: workshop("Ohne Material", { fields: [], items: [item("a", "A")] }) });
    expect(without.warnings.join(" ")).not.toContain("material");
  });

  it("puts material into the notes when the session already has 20 fields (hidden ones count)", async () => {
    const fields = Array.from({ length: 20 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, type: "longtext" }));
    const res = await toolOk(users.owner.pat, "create_session", {
      data: workshop("Voll", { fields, items: [item("a", "A", { notes: "Hallo", material: "Beamer" })] }),
    });
    expect(res.warnings.join(" ")).toContain('the session already has the maximum of 20 fields, so it was appended to the notes of those items ("Material: …")');
    const data = (await users.owner.client.get(`/api/sessions/${res.sessionId}`)).body.session.data;
    expect(data.fields).toHaveLength(20);
    expect(data.items[0].notes).toBe("Hallo\n\nMaterial: Beamer");
  });

  it("returns widths and builtinFields with get_session and keeps them in a round trip; omitted settings are kept, null resets them", async () => {
    const doc = workshop("Rundreise", {
      fields: [{ id: "f1", name: "Redner*in", type: "text", width: "half" }],
      builtinFields: { notes: { width: "half" }, material: { enabled: true, width: "half" } },
      items: [item("a", "A", { material: "Stimmkarten" })],
    });
    // Stored through REST in the old format: the server upgrades it on create.
    const id = (await users.owner.client.post("/api/sessions", { data: doc })).body.session.id;
    const current = await toolOk(users.owner.pat, "get_session", { session: id });
    expect(current.data.builtinFields).toEqual({ notes: { width: "half" } });
    expect(current.data.fields).toEqual([
      { id: "f1", name: "Redner*in", type: "longtext", width: "half" },
      { id: "material-field", name: "Material", type: "longtext", width: "half" },
    ]);
    expect(current.data.items[0].fieldValues).toEqual({ "material-field": "Stimmkarten" });
    const same = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: current.version, data: current.data });
    expect(same.warnings).toEqual([]);
    let stored = (await users.owner.client.get(`/api/sessions/${id}`)).body.session.data;
    expect(stored.builtinFields).toEqual(current.data.builtinFields);
    expect(stored.fields).toEqual(current.data.fields);

    // A model that rebuilds the plan without the key keeps the notes width.
    const { builtinFields: _omitted, ...rebuilt } = current.data;
    const kept = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: same.version, data: rebuilt });
    expect(kept.warnings.join(" ")).toContain("builtinFields was missing");
    stored = (await users.owner.client.get(`/api/sessions/${id}`)).body.session.data;
    expect(stored.builtinFields).toEqual(current.data.builtinFields);

    // null resets them.
    const reset = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: kept.version, data: { ...current.data, builtinFields: null } });
    expect(reset.warnings).toEqual([]);
    stored = (await users.owner.client.get(`/api/sessions/${id}`)).body.session.data;
    expect(stored).not.toHaveProperty("builtinFields");
    expect(stored.items[0].fieldValues).toEqual({ "material-field": "Stimmkarten" });
  });

  it("stores „Breite Ansicht“ (layout.wide), normalises the default away and refuses other values", async () => {
    const created = await toolOk(users.owner.pat, "create_session", { data: workshop("Breit", { layout: { wide: true }, items: [item("a", "A")] }) });
    expect((await users.owner.client.get(`/api/sessions/${created.sessionId}`)).body.session.data.layout).toEqual({ wide: true });
    expect((await toolOk(users.owner.pat, "get_session", { session: created.sessionId })).data.layout).toEqual({ wide: true });

    // Off is the default: nothing is stored.
    for (const layout of [{ wide: false }, { wide: null }, {}, null]) {
      const res = await toolOk(users.owner.pat, "create_session", { data: workshop("Normal", { layout, items: [item("a", "A")] }) });
      const data = (await users.owner.client.get(`/api/sessions/${res.sessionId}`)).body.session.data;
      expect(data, JSON.stringify(layout)).not.toHaveProperty("layout");
    }

    const bad = await toolError(users.owner.pat, "create_session", { data: workshop("Falsch", { layout: { wide: "ja", columns: 3 } }) });
    expect(bad).toContain("data.layout.wide: must be boolean");
    expect(bad).toContain("data.layout.columns: unknown property");
    expect(await toolError(users.owner.pat, "create_session", { data: workshop("Falsch", { layout: true }) })).toContain("data.layout");

    const rules = (await toolOk(users.owner.pat, "get_session_format")).rules.join("\n");
    expect(rules).toContain("layout.wide");
  });

  it("update_session keeps a stored „Breite Ansicht“ when layout is omitted; null switches it off", async () => {
    // Switched on in the planner (REST): update_session still accepts the session as it is.
    const id = (await users.owner.client.post("/api/sessions", { data: workshop("Planer", { layout: { wide: true }, items: [item("a", "A")] }) })).body.session.id;
    const current = await toolOk(users.owner.pat, "get_session", { session: id });
    expect(current.data.layout).toEqual({ wide: true });
    const same = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: current.version, data: current.data });
    expect(same.warnings ?? []).toEqual([]);

    // A model that rebuilds the plan without the key does not switch it off.
    const { layout: _omitted, ...rebuilt } = current.data;
    const kept = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: same.version, data: rebuilt });
    expect(kept.warnings.join(" ")).toContain("layout was missing");
    let stored = (await users.owner.client.get(`/api/sessions/${id}`)).body.session.data;
    expect(stored.layout).toEqual({ wide: true });

    // null (or wide: false) switches it off, without a warning about layout.
    const off = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: kept.version, data: { ...current.data, layout: null } });
    expect((off.warnings ?? []).join(" ")).not.toContain("layout");
    stored = (await users.owner.client.get(`/api/sessions/${id}`)).body.session.data;
    expect(stored).not.toHaveProperty("layout");

    // Nothing stored, nothing carried over.
    const again = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: off.version, data: rebuilt });
    expect((again.warnings ?? []).join(" ")).not.toContain("layout");
    expect((await users.owner.client.get(`/api/sessions/${id}`)).body.session.data).not.toHaveProperty("layout");
  });

  it("carries over only what may be stored: a hand-made layout from REST is dropped, not copied", async () => {
    const id = (await users.owner.client.post("/api/sessions", { data: workshop("Altlast", { layout: { wide: "ja" }, items: [item("a", "A")] }) })).body.session.id;
    const current = await toolOk(users.owner.pat, "get_session", { session: id });
    const { layout: _omitted, ...rebuilt } = current.data;
    const res = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: current.version, data: rebuilt });
    expect((res.warnings ?? []).join(" ")).not.toContain("layout");
    expect((await users.owner.client.get(`/api/sessions/${id}`)).body.session.data).not.toHaveProperty("layout");
  });

  it("explains widths, the field types and the former material in the rules, and returns the default fields", async () => {
    const format = await toolOk(users.owner.pat, "get_session_format");
    const rules = format.rules.join("\n");
    expect(rules).toContain("fields[].width");
    expect(rules).toContain('"text" is still accepted and stored as "longtext"');
    expect(rules).toContain('There is no built-in material any more');
    expect(rules).toContain("at most 100000 characters");
    expect(rules).not.toContain("builtinFields.material");
    expect(format.defaultFields).toEqual({
      fields: [{ id: "text-field", name: "Regie", type: "longtext", width: "half" }],
      builtinFields: { notes: { width: "half" } },
    });
  });

  it("accepts default durations of categories (1–1440 whole minutes) and keeps them in a round trip", async () => {
    const doc = workshop("Standarddauer", {
      blockTypes: [
        { id: "talk", name: "Vortrag", color: "#123456", defaultDuration: 20 },
        { id: "pause", name: "Pause", color: "#6B7280", defaultDuration: 1440 },
        { id: "free", name: "Frei", color: "#111111" },
      ],
      items: [item("a", "Vortrag", { blockTypeId: "talk", duration: 20 })],
    });
    const res = await toolOk(users.owner.pat, "create_session", { data: doc });
    const current = await toolOk(users.owner.pat, "get_session", { session: res.sessionId });
    expect(current.data.blockTypes).toEqual(doc.blockTypes);
    // Stored by a planner (REST) → update_session keeps working on that session.
    const updated = await toolOk(users.owner.pat, "update_session", { sessionId: res.sessionId, baseVersion: current.version, data: current.data });
    expect(updated.warnings ?? []).toEqual([]);

    for (const [bad, expected] of [
      [0, "must be >= 1"],
      [1441, "must be <= 1440"],
      [2.5, "must be integer"],
      ["20", "must be integer"],
    ] as const) {
      const message = await toolError(users.owner.pat, "create_session", {
        data: workshop("Falsch", { blockTypes: [{ id: "talk", name: "Vortrag", color: "#123456", defaultDuration: bad }] }),
      });
      expect(message, String(bad)).toContain("data.blockTypes[0].defaultDuration");
      expect(message, String(bad)).toContain(expected);
    }
    const rules = (await toolOk(users.owner.pat, "get_session_format")).rules.join("\n");
    expect(rules).toContain("blockTypes[].defaultDuration");
  });

  it("accepts account links of persons, refuses invalid and new duplicate ones, tolerates stored duplicates", async () => {
    const persons = [
      { id: "p1", name: "Alex", color: "#1d4ed8", userId: 5 },
      { id: "p2", name: "Bea", color: "#0891B2" },
    ];
    // Assigned: a new session keeps other accounts' persons only then (unassigned ones go, see below).
    const res = await toolOk(users.owner.pat, "create_session", { data: workshop("Konten", { persons, items: [item("a", "A", { personIds: ["p1"] })] }) });
    expect((await toolOk(users.owner.pat, "get_session", { session: res.sessionId })).data.persons)
      .toEqual([...persons, accountPerson({ id: users.owner.id, name: "Owner" })]);
    const unassigned = await toolOk(users.owner.pat, "create_session", { data: workshop("Konten", { persons }) });
    expect((await toolOk(users.owner.pat, "get_session", { session: unassigned.sessionId })).data.persons)
      .toEqual([persons[1], accountPerson({ id: users.owner.id, name: "Owner" })]);

    for (const bad of ["5", 0, 1.5, -3]) {
      const message = await toolError(users.owner.pat, "create_session", {
        data: workshop("Falsch", { persons: [{ id: "p1", name: "Alex", color: "#1d4ed8", userId: bad }] }),
      });
      expect(message, String(bad)).toContain("data.persons[0].userId");
    }
    const dup = await toolError(users.owner.pat, "create_session", {
      data: workshop("Doppelt", { persons: [persons[0], { ...persons[1], userId: 5 }], items: [item("a", "A", { personIds: ["p1", "p2"] })] }),
    });
    expect(dup).toContain('data.persons[1].userId: account 5 is already linked to person "p1" (one person per account)');

    // A duplicate the planner stored (REST does not check) is tolerated, a new one is not.
    const stored = workshop("Altlast", {
      persons: [persons[0], { ...persons[1], userId: 5 }, { id: "p3", name: "Cem", color: "#111111" }],
      items: [item("a", "A", { personIds: ["p1", "p2"] })],
    });
    const id = (await users.owner.client.post("/api/sessions", { data: stored })).body.session.id;
    const current = await toolOk(users.owner.pat, "get_session", { session: id });
    const kept = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: current.version, data: current.data });
    expect(kept.version).toBe(current.version + 1);
    const fresh = await toolError(users.owner.pat, "update_session", {
      sessionId: id,
      baseVersion: kept.version,
      data: { ...current.data, persons: [...current.data.persons.slice(0, 2), { id: "p3", name: "Cem", color: "#111111", userId: 9 }, { id: "p4", name: "Dora", color: "#222222", userId: 9 }] },
    });
    expect(fresh).toContain("account 9 is already linked");
    expect(fresh).not.toContain("account 5");

    const rules = (await toolOk(users.owner.pat, "get_session_format")).rules.join("\n");
    expect(rules).toContain("persons[].userId");
    expect(rules).toContain("Keep it unchanged");
  });

  it("accepts links with an upper-case scheme saved by older planners (get → update round trip)", async () => {
    const doc = workshop("Großbuchstaben", {
      fields: [{ id: "fl", name: "Link", type: "link" }],
      items: [item("a", "A", { fieldValues: { fl: [{ url: "HTTPS://Example.org/Agenda" }] } })],
    });
    const id = (await users.owner.client.post("/api/sessions", { data: doc })).body.session.id;
    const current = await toolOk(users.owner.pat, "get_session", { session: id });
    const ok = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: current.version, data: current.data });
    expect(ok.version).toBe(current.version + 1);
    const stored = (await users.owner.client.get(`/api/sessions/${id}`)).body.session.data;
    expect(stored.items[0].fieldValues.fl).toEqual([{ url: "https://Example.org/Agenda" }]);
  });

  it("validates the empty plan of the planner and a rich fixture", async () => {
    const empty = await toolOk(users.owner.pat, "create_session", { data: createEmptyWorkshop() });
    // Only the note about the default fields of a new session (the planner's empty plan has none).
    expect(empty.warnings).toEqual([expect.stringContaining("default fields of a new session")]);
    const rich = await toolOk(users.owner.pat, "create_session", {
      data: {
        ...createEmptyWorkshop(),
        workshop: { title: "Reich", description: "*fett*", date: "2026-03-01", startTime: "09:30", targetDuration: 480, durationLocked: true },
        persons: [{ id: "p1", name: "Kim", color: "#123456" }],
        items: [
          item("a", "Start", { blockTypeId: "motion", personIds: ["p1"], fixedStartTime: "09:30", notes: "x", material: "y" }),
          {
            id: "br", type: "breakout", title: "Räume", duration: 60, lanes: 3, parallel: true, sameInAllBreakouts: false,
            lanePersons: { "0": ["p1"], "2": [] }, laneNames: { "1": "Team B" },
            children: [item("r0", "A", { laneIndex: 0 }), item("r2", "C", { laneIndex: 2 })],
          },
        ],
        days: [{ id: "day-1", title: "Tag 1" }, { id: "day-2", title: "Tag 2", date: "2026-03-02", startTime: null, items: [item("d2", "Weiter")] }],
      },
    });
    expect(rich).toMatchObject({ itemCount: 3, totalDuration: 80 });
    const summary = (await users.owner.client.get("/api/sessions")).body.sessions.find((s: Json) => s.id === rich.sessionId);
    expect(summary).toMatchObject({ dayCount: 2, date: "2026-03-01" });
  });

  it("get_session accepts an ID or a link and list_sessions filters and pages", async () => {
    const byId = await toolOk(users.owner.pat, "get_session", { session: created.sessionId });
    const byUrl = await toolOk(users.owner.pat, "get_session", { session: `${created.url}?day=2` });
    expect(byUrl).toEqual(byId);
    expect(byId).toMatchObject({ id: created.sessionId, version: 1, permission: "owner", url: created.url, title: "Vorstandsklausur" });
    expect(byId.data.items).toHaveLength(2);
    expect(await toolError(users.owner.pat, "get_session", { session: "kurz" })).toContain("Invalid session");
    expect(await toolError(users.owner.pat, "get_session", { session: "AAAAAAAAAAAA" })).toBe("Session not found or no access.");

    const filtered = await toolOk(users.owner.pat, "list_sessions", { query: "VORSTAND" });
    expect(filtered.sessions.map((s: Json) => s.id)).toEqual([created.sessionId]);
    expect(filtered.sessions[0]).toMatchObject({ permission: "owner", owner: "Owner", url: created.url, itemCount: 2 });
    const page1 = await toolOk(users.owner.pat, "list_sessions", { limit: 2 });
    expect(page1.sessions).toHaveLength(2);
    expect(page1.nextCursor).toBe("o2");
    const page2 = await toolOk(users.owner.pat, "list_sessions", { limit: 2, cursor: page1.nextCursor });
    expect(page2.sessions[0].id).not.toBe(page1.sessions[0].id);
    expect(await toolError(users.owner.pat, "list_sessions", { limit: 0 })).toContain("limit");
    expect(await toolError(users.owner.pat, "list_sessions", { cursor: "x" })).toContain("cursor");
    // Strangers see nothing of it.
    expect((await toolOk(users.stranger.pat, "list_sessions", { query: "Vorstand" })).sessions).toEqual([]);
  });

  it("update_session writes with baseVersion and detects conflicts", async () => {
    const current = await toolOk(users.owner.pat, "get_session", { session: created.sessionId });
    const data = { ...current.data, items: [...current.data.items, item(undefined, "Abschluss", { duration: 5 })] };
    const stale = await callTool(users.owner.pat, "update_session", { sessionId: created.sessionId, baseVersion: 7, data });
    expect(stale.isError).toBe(true);
    expect(stale.content[0].text).toContain("Version conflict: the session is now at version 1");
    const ok = await toolOk(users.owner.pat, "update_session", { sessionId: created.url, baseVersion: 1, data });
    expect(ok).toMatchObject({ version: 2, itemCount: 3, totalDuration: 65 });
    // Same request again: version 1 is stale now; nothing changes.
    const again = await toolError(users.owner.pat, "update_session", { sessionId: created.sessionId, baseVersion: 1, data: current.data });
    expect(again).toContain("is now at version 2");
    const rest = (await users.owner.client.get(`/api/sessions/${created.sessionId}`)).body.session;
    expect(rest.version).toBe(2);
    expect(rest.data.items).toHaveLength(3);
    expect(rest.commitId).toBeNull();
    expect(rest.updatedBy.name).toBe("Owner");
    expect(await toolError(users.owner.pat, "update_session", { sessionId: created.sessionId, baseVersion: "zwei", data })).toContain("baseVersion");
  });

  it("respects view, edit and owner permissions", async () => {
    await users.owner.client.put(`/api/sessions/${created.sessionId}/shares/${users.viewer.id}`, { permission: "view" });
    await users.owner.client.put(`/api/sessions/${created.sessionId}/shares/${users.editor.id}`, { permission: "edit" });
    const viewer = await toolOk(users.viewer.pat, "get_session", { session: created.sessionId });
    expect(viewer.permission).toBe("view");
    expect((await toolOk(users.viewer.pat, "list_sessions", {})).sessions.map((s: Json) => s.id)).toContain(created.sessionId);
    const denied = await toolError(users.viewer.pat, "update_session", { sessionId: created.sessionId, baseVersion: viewer.version, data: viewer.data });
    expect(denied).toContain("only have view access");
    expect(await toolError(users.viewer.pat, "rename_session", { sessionId: created.sessionId, title: "Nein" })).toContain("only have view access");

    const editor = await toolOk(users.editor.pat, "update_session", { sessionId: created.sessionId, baseVersion: viewer.version, data: viewer.data });
    expect(editor.version).toBe(viewer.version + 1);
    expect(await toolError(users.stranger.pat, "get_session", { session: created.sessionId })).toBe("Session not found or no access.");
    expect(await toolError(users.stranger.pat, "update_session", { sessionId: created.sessionId, baseVersion: 1, data: viewer.data })).toBe(
      "Session not found or no access.",
    );
  });

  it("rename_session changes the title", async () => {
    const res = await toolOk(users.editor.pat, "rename_session", { sessionId: created.sessionId, title: "  Neue Klausur  " });
    expect(res.title).toBe("Neue Klausur");
    const rest = (await users.owner.client.get(`/api/sessions/${created.sessionId}`)).body.session;
    expect(rest.title).toBe("Neue Klausur");
    expect(rest.data.workshop.title).toBe("Neue Klausur");
    expect(rest.version).toBe(res.version);
    expect(await toolError(users.editor.pat, "rename_session", { sessionId: created.sessionId, title: "" })).toContain("title");
    expect(await toolError(users.editor.pat, "rename_session", { sessionId: created.sessionId, title: "x".repeat(501) })).toContain("500");
  });

  it("tolerates problems of the stored plan but not new ones", async () => {
    // The planner keeps references to deleted categories and persons; REST stores them unchecked.
    const doc = workshop("Altlasten", {
      blockTypes: [{ id: "keep", name: "Bleibt", color: "#111111" }],
      items: [item("a", "Alt", { blockTypeId: "deleted-category", personIds: ["gone"] })],
    });
    const created2 = await users.owner.client.post("/api/sessions", { data: doc });
    const id = created2.body.session.id;
    const current = await toolOk(users.owner.pat, "get_session", { session: id });
    const kept = await toolOk(users.owner.pat, "update_session", {
      sessionId: id,
      baseVersion: current.version,
      data: { ...current.data, items: [...current.data.items, item("b", "Neu", { blockTypeId: "keep" })] },
    });
    expect(kept.version).toBe(current.version + 1);
    const fresh = await toolError(users.owner.pat, "update_session", {
      sessionId: id,
      baseVersion: kept.version,
      data: { ...current.data, items: [...current.data.items, item("c", "Neu kaputt", { blockTypeId: "also-missing" })] },
    });
    expect(fresh).toContain('unknown category "also-missing"');
    expect(fresh).not.toContain("deleted-category");
  });

  it("keeps existing attachments and refuses invented ones", async () => {
    const doc = workshop("Mit Datei", { fields: [{ id: "f", name: "Datei", type: "file" }], items: [item("a", "A")] });
    const id = (await users.owner.client.post("/api/sessions", { data: doc })).body.session.id;
    const upload = await users.owner.client.upload(`/api/sessions/${id}/attachments`, {
      name: "Agenda.pdf",
      data: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"),
      type: "application/pdf",
    });
    expect(upload.status, JSON.stringify(upload.body)).toBe(201);
    const ref = upload.body.attachment;
    const current = await toolOk(users.owner.pat, "get_session", { session: id });
    const withFile = structuredClone(current.data);
    withFile.items[0].fieldValues = { f: [{ ...ref, name: "umbenannt.exe", size: 1, mime: "text/html" }] };
    const ok = await toolOk(users.owner.pat, "update_session", { sessionId: id, baseVersion: current.version, data: withFile });
    const stored = (await users.owner.client.get(`/api/sessions/${id}`)).body.session.data;
    // Name, size and type come from the server, not from the model.
    expect(stored.items[0].fieldValues.f).toEqual([ref]);
    const invented = structuredClone(withFile);
    invented.items[0].fieldValues.f.push({ attachmentId: "BBBBBBBBBBBBBBBB", name: "neu.pdf", size: 5, mime: "application/pdf" });
    expect(await toolError(users.owner.pat, "update_session", { sessionId: id, baseVersion: ok.version, data: invented })).toContain(
      "files can only be kept",
    );
    // The attachment counts as referenced after the MCP write.
    const list = (await users.owner.client.get(`/api/sessions/${id}/attachments`)).body.attachments;
    expect(list[0].referenced).toBe(true);
  });

  it("refuses writes with a read-only token", async () => {
    const readOnly = await createPat(users.owner.client, ["sessions:read"], "Nur lesen");
    expect((await toolOk(readOnly, "list_sessions")).sessions.length).toBeGreaterThan(0);
    const message = await toolError(readOnly, "create_session", { data: workshop("Nein") });
    expect(message).toContain("read-only");
  });

  it("writes an audit trail without arguments", async () => {
    const rows = server.sql(
      "SELECT a.tool, a.outcome, a.session_id, a.client_name FROM mcp_audit a JOIN users u ON u.id = a.user_id WHERE u.email = 'owner@example.org'",
    ).rows;
    const outcomes = new Set(rows.map((r: Json) => `${r.tool}:${r.outcome}`));
    for (const expected of ["create_session:ok", "create_session:tool_error", "update_session:conflict", "get_session:ok", "create_session:denied"]) {
      expect(outcomes, expected).toContain(expected);
    }
    expect(rows.some((r: Json) => r.session_id === created.sessionId)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("Vorstandsklausur");
    expect(server.sql("SELECT COUNT(*) AS n FROM mcp_audit WHERE outcome = 'denied' AND tool = 'update_session'").rows[0].n).toBeGreaterThan(0);
  });

  it("limits write tools per person", async () => {
    server.sql(
      "INSERT INTO rate_limits (bucket, hits, window_start) VALUES (?, 30, ?)",
      rateLimitBucket("mcp-write", "user", String(users.editor.id)),
      new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    );
    expect(await toolError(users.editor.pat, "rename_session", { sessionId: created.sessionId, title: "Zu schnell" })).toContain("Rate limit");
    expect((await toolOk(users.editor.pat, "list_sessions")).sessions.length).toBeGreaterThan(0);
  });
});

describe("validator contract", () => {
  it("supports every keyword of the canonical schema and fails loudly on unknown ones", () => {
    const php = (code: string) =>
      execFileSync("php", ["-r", `require 'api/_lib/bootstrap.php'; ${code}`], {
        cwd: repoRoot,
        env: { ...process.env, SP_ENV: "development", SP_DATA_DIR: server.dataDir },
      }).toString();
    expect(php("mcp_schema(); echo 'ok';")).toBe("ok");
    expect(
      php(`try { mcp_schema_assert_supported(json_decode('{"type":"object","properties":{"a":{"dependentRequired":{}}}}'), '#'); echo 'no'; } catch (McpSchemaError $e) { echo $e->getMessage(); }`),
    ).toContain('unsupported JSON Schema keyword "dependentRequired" at #/properties/a');
    // The PHP defaults equal the planner's defaults.
    expect(JSON.parse(php("echo json_encode(empty_session_data()->blockTypes);"))).toEqual(DEFAULT_BLOCK_TYPES);
  });
});

describe("session quota", () => {
  let small: TestServer;
  afterAll(async () => {
    await small?.stop();
  });

  it("applies SP_MAX_SESSIONS_PER_USER to create_session", async () => {
    small = await startServer({ SP_MAX_SESSIONS_PER_USER: "1" });
    const a = new Client(small);
    a.adopt(await a.post("/api/auth/setup", ADMIN));
    const pat = (await a.post("/api/me/mcp/tokens", { name: "q", scopes: ["sessions:write"] })).body.secret;
    const call = (name: string, args: Json) =>
      rawRequest(small, "POST", "/api/mcp", {
        headers: { "Content-Type": "application/json", ...bearer(pat) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
    expect((await call("create_session", { data: workshop("Eins") })).body.result.isError).toBe(false);
    const second = (await call("create_session", { data: workshop("Zwei") })).body.result;
    expect(second.isError).toBe(true);
    expect(second.content[0].text).toContain("maximum of 1 sessions");
  });
});
