import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  UnauthorizedError,
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  extractWWWAuthenticateParams,
  type OAuthClientProvider,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { Client as ModernClient, SdkHttpError, StreamableHTTPClientTransport as ModernTransport } from "@modelcontextprotocol/client";
import { Client, startServer, type Json, type TestServer } from "./helpers";

/*
 * POST /api/mcp with the official MCP TypeScript SDKs, as real assistants
 * connect (docs/API.md „KI-Verbindung (MCP)“):
 * - @modelcontextprotocol/sdk (v1): initialize-based era (2025-11-25),
 * - @modelcontextprotocol/client (v2) with version negotiation "auto":
 *   stateless era 2026-07-28 via server/discover,
 * both with a personal access token; v1 additionally through the SDK's own
 * OAuth flow (discovery, DCR, PKCE, resource indicator, token exchange) with
 * the consent step done through the API; without a token both get 401 with
 * the resource_metadata hint that starts the OAuth flow in real clients.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const LEGACY_VERSION = "2025-11-25";
const MODERN_VERSION = "2026-07-28";
const TOOL_NAMES = ["get_session_format", "list_sessions", "get_session", "create_session", "update_session", "rename_session"];

let server: TestServer;
let admin: Client;
let mcpUrl: URL;
let pat: string;

beforeAll(async () => {
  server = await startServer();
  mcpUrl = new URL("/api/mcp", server.base);
  admin = new Client(server);
  admin.adopt(await admin.post("/api/auth/setup", ADMIN));
  const res = await admin.post("/api/me/mcp/tokens", { name: "SDK-Test", scopes: ["sessions:read", "sessions:write"], expiresInDays: 30 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  pat = res.body.secret;
});

afterAll(async () => {
  await server?.stop();
});

/** fetch that records every response (status and headers) the SDK saw. */
function recordingFetch(): { fetch: typeof fetch; responses: Response[] } {
  const responses: Response[] = [];
  const recording: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    responses.push(res.clone());
    return res;
  };
  return { fetch: recording, responses };
}

/** Structured tool result; fails with the tool's error text otherwise. */
function structured(result: Json): Json {
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return result.structuredContent;
}

type ToolCaller = (name: string, args: Json) => Promise<Json>;

/** create → get → update (baseVersion) → stale update → rename, as an assistant would do it. */
async function sessionRoundTrip(callTool: ToolCaller, label: string): Promise<string> {
  const created = structured(
    await callTool("create_session", {
      data: {
        workshop: { title: `Klausur ${label}` },
        items: [{ type: "block", title: "Ankommen", duration: 15 }],
      },
    }),
  );
  expect(created).toMatchObject({ version: 1, title: `Klausur ${label}`, itemCount: 1, totalDuration: 15 });
  expect(created.url).toBe(`${server.base}/s/${created.sessionId}`);

  const got = structured(await callTool("get_session", { session: created.url }));
  expect(got).toMatchObject({ id: created.sessionId, version: 1, permission: "owner" });
  expect(got.data.items[0]).toMatchObject({ type: "block", title: "Ankommen", duration: 15 });

  const data = { ...got.data, items: [...got.data.items, { type: "block", title: "Abschluss", duration: 10 }] };
  const updated = structured(await callTool("update_session", { sessionId: created.sessionId, baseVersion: got.version, data }));
  expect(updated).toMatchObject({ sessionId: created.sessionId, version: 2, itemCount: 2, totalDuration: 25 });

  const stale = await callTool("update_session", { sessionId: created.sessionId, baseVersion: 1, data });
  expect(stale.isError).toBe(true);
  expect(stale.content[0].text).toMatch(/Version conflict/);

  const renamed = structured(await callTool("rename_session", { sessionId: created.sessionId, title: `Klausur ${label} (final)` }));
  expect(renamed).toMatchObject({ sessionId: created.sessionId, title: `Klausur ${label} (final)`, version: 3 });

  // The planner (REST, cookie login) sees the result.
  const rest = await admin.get(`/api/sessions/${created.sessionId}`);
  expect(rest.status).toBe(200);
  expect(rest.body.session).toMatchObject({ title: `Klausur ${label} (final)`, version: 3, itemCount: 2 });
  expect(rest.body.session.data.items.map((i: Json) => i.title)).toEqual(["Ankommen", "Abschluss"]);
  return created.sessionId;
}

describe("MCP SDK clients with a personal access token", () => {
  it("legacy SDK (@modelcontextprotocol/sdk, initialize) runs the full tool round trip", async () => {
    const client = new LegacyClient({ name: "sp-legacy-test", version: "1.0.0" });
    const transport = new LegacyTransport(mcpUrl, { requestInit: { headers: { Authorization: `Bearer ${pat}` } } });
    await client.connect(transport);
    try {
      expect(transport.protocolVersion).toBe(LEGACY_VERSION);
      expect(client.getServerVersion()).toMatchObject({ name: "sessionplan" });
      expect(client.getInstructions()).toBeTruthy();
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toEqual(TOOL_NAMES);
      const id = await sessionRoundTrip((name, args) => client.callTool({ name, arguments: args }), "legacy");
      const listed = structured(await client.callTool({ name: "list_sessions", arguments: { query: "legacy" } }));
      expect(listed.sessions.map((s: Json) => s.id)).toEqual([id]);
    } finally {
      await client.close();
    }
  });

  it("modern SDK (@modelcontextprotocol/client, negotiation auto) uses 2026-07-28 and runs the round trip", async () => {
    const client = new ModernClient({ name: "sp-modern-test", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
    const transport = new ModernTransport(mcpUrl, { requestInit: { headers: { Authorization: `Bearer ${pat}` } } });
    await client.connect(transport);
    try {
      expect(client.getNegotiatedProtocolVersion()).toBe(MODERN_VERSION);
      expect(client.getServerVersion()).toMatchObject({ name: "sessionplan" });
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toEqual(TOOL_NAMES);
      for (const tool of tools.tools) expect(tool.inputSchema.type).toBe("object");
      await sessionRoundTrip((name, args) => client.callTool({ name, arguments: args }), "modern");
    } finally {
      await client.close();
    }
  });
});

describe("MCP SDK clients without a token", () => {
  async function expectResourceMetadataHint(responses: Response[]) {
    const last = responses.at(-1);
    expect(last?.status).toBe(401);
    const header = last?.headers.get("www-authenticate") ?? "";
    expect(header).toMatch(/^Bearer /);
    const params = extractWWWAuthenticateParams(last!);
    expect(params.resourceMetadataUrl?.href).toBe(`${server.base}/.well-known/oauth-protected-resource/api/mcp`);
    expect(params.scope).toBe("sessions:read sessions:write");
    // The hint leads to valid metadata (validated by the SDK's own schemas).
    const prm = await discoverOAuthProtectedResourceMetadata(mcpUrl, { resourceMetadataUrl: params.resourceMetadataUrl });
    expect(prm.resource).toBe(mcpUrl.href);
    expect(prm.authorization_servers).toEqual([server.base]);
    const asm = await discoverAuthorizationServerMetadata(server.base);
    expect(asm).toMatchObject({
      issuer: server.base,
      authorization_endpoint: `${server.base}/oauth/authorize`,
      token_endpoint: `${server.base}/api/oauth/token`,
      code_challenge_methods_supported: ["S256"],
    });
  }

  it("legacy SDK gets 401 with the resource_metadata hint", async () => {
    const recorder = recordingFetch();
    const client = new LegacyClient({ name: "sp-noauth", version: "1.0.0" });
    const error = await client.connect(new LegacyTransport(mcpUrl, { fetch: recorder.fetch })).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StreamableHTTPError);
    expect((error as StreamableHTTPError).code).toBe(401);
    await expectResourceMetadataHint(recorder.responses);
  });

  it("modern SDK gets 401 with the resource_metadata hint", async () => {
    const recorder = recordingFetch();
    const client = new ModernClient({ name: "sp-noauth", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
    const error = await client.connect(new ModernTransport(mcpUrl, { fetch: recorder.fetch })).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SdkHttpError);
    expect((error as SdkHttpError).status).toBe(401);
    await expectResourceMetadataHint(recorder.responses);
  });

  it("an invalid token is rejected the same way", async () => {
    const recorder = recordingFetch();
    const client = new ModernClient({ name: "sp-badtoken", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
    const transport = new ModernTransport(mcpUrl, { fetch: recorder.fetch, requestInit: { headers: { Authorization: "Bearer sp_pat_invalid" } } });
    await expect(client.connect(transport)).rejects.toBeInstanceOf(SdkHttpError);
    expect(recorder.responses.at(-1)?.headers.get("www-authenticate")).toMatch(/error="invalid_token"/);
  });
});

describe("MCP SDK OAuth flow (legacy SDK, DCR + PKCE)", () => {
  /**
   * In-memory OAuth client of the SDK. "Opening the browser" means: the
   * logged-in person approves on the consent page (GET + POST
   * /api/oauth/consent, as OAuthAuthorizePage does) and the redirect's code
   * is kept for finishAuth().
   */
  class TestOAuthProvider implements OAuthClientProvider {
    client?: OAuthClientInformationMixed;
    savedTokens?: OAuthTokens;
    verifier = "";
    authorizationUrl?: URL;
    code?: string;
    redirectParams?: URLSearchParams;

    constructor(private person: Client) {}

    get redirectUrl() {
      return "http://127.0.0.1:33418/callback";
    }
    get clientMetadata(): OAuthClientMetadata {
      return {
        client_name: "SDK-Testclient",
        redirect_uris: [this.redirectUrl],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      };
    }
    state() {
      return "sdk-state-1";
    }
    clientInformation() {
      return this.client;
    }
    saveClientInformation(info: OAuthClientInformationMixed) {
      this.client = info;
    }
    tokens() {
      return this.savedTokens;
    }
    saveTokens(tokens: OAuthTokens) {
      this.savedTokens = tokens;
    }
    saveCodeVerifier(verifier: string) {
      this.verifier = verifier;
    }
    codeVerifier() {
      return this.verifier;
    }
    async redirectToAuthorization(url: URL) {
      this.authorizationUrl = url;
      const query = url.search.slice(1);
      const info = await this.person.get(`/api/oauth/consent?${query}`);
      expect(info.status, JSON.stringify(info.body)).toBe(200);
      expect(info.body.client).toMatchObject({ name: "SDK-Testclient", registration: "dcr", verified: false });
      const decision = await this.person.post("/api/oauth/consent", { query, decision: "allow", scopes: ["sessions:read", "sessions:write"] });
      expect(decision.status, JSON.stringify(decision.body)).toBe(200);
      const redirect = new URL(decision.body.redirectTo);
      expect(`${redirect.origin}${redirect.pathname}`).toBe(this.redirectUrl);
      this.redirectParams = redirect.searchParams;
      this.code = redirect.searchParams.get("code") ?? undefined;
    }
  }

  it("discovers, registers, authorizes with PKCE and connects with the access token", async () => {
    const provider = new TestOAuthProvider(admin);
    const first = new LegacyClient({ name: "sp-oauth", version: "1.0.0" });
    const transport = new LegacyTransport(mcpUrl, { authProvider: provider });
    await expect(first.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);

    // DCR happened and the authorization request is complete and bound to our resource.
    expect(provider.client?.client_id).toMatch(/^dcr_/);
    const request = provider.authorizationUrl!;
    expect(`${request.origin}${request.pathname}`).toBe(`${server.base}/oauth/authorize`);
    expect(Object.fromEntries(request.searchParams)).toMatchObject({
      response_type: "code",
      client_id: provider.client!.client_id,
      redirect_uri: provider.redirectUrl,
      code_challenge_method: "S256",
      state: "sdk-state-1",
      resource: mcpUrl.href,
    });
    expect(provider.redirectParams?.get("state")).toBe("sdk-state-1");
    expect(provider.redirectParams?.get("iss")).toBe(server.base);
    expect(provider.code).toMatch(/^sp_ac_/);

    await transport.finishAuth(provider.code!);
    expect(provider.savedTokens).toMatchObject({ token_type: "Bearer", scope: "sessions:read sessions:write" });
    expect(provider.savedTokens?.access_token).toMatch(/^sp_at_/);
    expect(provider.savedTokens?.refresh_token).toMatch(/^sp_rt_/);

    const client = new LegacyClient({ name: "sp-oauth", version: "1.0.0" });
    await client.connect(new LegacyTransport(mcpUrl, { authProvider: provider }));
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toEqual(TOOL_NAMES);
      const listed = structured(await client.callTool({ name: "list_sessions", arguments: {} }));
      expect(listed.sessions.length).toBeGreaterThanOrEqual(2);
    } finally {
      await client.close();
    }

    // The connection shows up in the account and can be revoked there.
    const overview = await admin.get("/api/me/mcp");
    const connection = overview.body.connections.find((c: Json) => c.name === "SDK-Testclient");
    expect(connection).toMatchObject({ registration: "dcr", verified: false, scopes: ["sessions:read", "sessions:write"] });
    expect((await admin.del(`/api/me/mcp/connections/${connection.id}`)).status).toBe(200);
    const revoked = new LegacyClient({ name: "sp-oauth", version: "1.0.0" });
    const recorder = recordingFetch();
    const revokedTransport = new LegacyTransport(mcpUrl, {
      fetch: recorder.fetch,
      requestInit: { headers: { Authorization: `Bearer ${provider.savedTokens!.access_token}` } },
    });
    await expect(revoked.connect(revokedTransport)).rejects.toBeInstanceOf(StreamableHTTPError);
    expect(recorder.responses.at(-1)?.status).toBe(401);
    expect(recorder.responses.at(-1)?.headers.get("www-authenticate")).toMatch(/error="invalid_token"/);
  });
});
