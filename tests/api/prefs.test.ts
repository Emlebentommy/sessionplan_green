import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, bearer, rawRequest, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * Favoriten und Archiv der Session-Übersicht (docs/API.md „Favoriten und
 * Archiv“): PATCH /api/sessions/{id}/prefs, per person, never touching the
 * session itself; `favorite` and `archivedAt` in every summary and detail;
 * cleanup when access ends; MCP list_sessions leaves archived sessions out
 * unless includeArchived. Tests within the describe block build on each other.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

type Account = { id: number; client: Client };

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
}

describe("favourites and archive", () => {
  let server: TestServer;
  let admin: Client;
  let olga: Account; // owner
  let bea: Account; // edit share
  let vera: Account; // view share
  let otto: Account; // no access
  let sessionId: string;
  let rpcId = 0;

  const prefs = (account: Account, body: unknown, id = sessionId) => account.client.patch(`/api/sessions/${id}/prefs`, body);
  const entryOf = async (account: Account, id = sessionId) =>
    ((await account.client.get("/api/sessions")).body.sessions as Json[]).find((s) => s.id === id);
  const rowCount = (id = sessionId) => Number(server.sql("SELECT COUNT(*) AS n FROM session_user_prefs WHERE session_id = ?", id).rows[0].n);

  async function createUser(key: string, name: string): Promise<Account> {
    const email = `${key}@example.org`;
    const res = await admin.post("/api/admin/users", { name, email, role: "user", password: PW });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = new Client(server);
    expect((await client.login(email, PW)).status).toBe(200);
    return { id: res.body.user.id, client };
  }

  async function listSessions(token: string, args: Json = {}): Promise<Json> {
    const res = await rawRequest(server, "POST", "/api/mcp", {
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25", ...bearer(token) },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: "list_sessions", arguments: args } }),
    });
    expect(res.status, res.text).toBe(200);
    return res.body.result;
  }

  beforeAll(async () => {
    server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
    admin = new Client(server);
    expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
    olga = await createUser("olga", "Olga");
    bea = await createUser("bea", "Bea");
    vera = await createUser("vera", "Vera");
    otto = await createUser("otto", "Otto");
    const created = await olga.client.post("/api/sessions", { data: workshop("Klausur") });
    expect(created.status).toBe(201);
    sessionId = created.body.session.id;
    for (const [account, permission] of [[bea, "edit"], [vera, "view"]] as const) {
      expect((await olga.client.put(`/api/sessions/${sessionId}/shares/${account.id}`, { permission })).status).toBe(200);
    }
  });

  beforeEach(() => {
    server.sql("DELETE FROM rate_limits");
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("starts unmarked everywhere", async () => {
    const created = await olga.client.post("/api/sessions", { data: workshop("Neu") });
    expect(created.body.session).toMatchObject({ favorite: false, archivedAt: null });
    expect((await olga.client.get(`/api/sessions/${sessionId}`)).body.session).toMatchObject({ favorite: false, archivedAt: null });
    for (const account of [olga, bea, vera]) {
      expect(await entryOf(account)).toMatchObject({ favorite: false, archivedAt: null });
    }
    expect((await olga.client.del(`/api/sessions/${created.body.session.id}`)).status).toBe(200);
  });

  it("validates the body and checks access", async () => {
    expectError(await prefs(olga, {}), 422, "validation");
    const empty = await prefs(olga, {});
    expect(empty.body.fields).toEqual({ favorite: "Gib favorite und/oder archived an." });
    const bad = await prefs(olga, { favorite: "yes", archived: 1 });
    expectError(bad, 422, "validation");
    expect(bad.body.fields).toEqual({ favorite: "favorite muss true oder false sein.", archived: "archived muss true oder false sein." });
    expectError(await prefs(olga, { favorite: null }), 422, "validation");
    expectError(await prefs(otto, { favorite: true }), 404, "not_found");
    expectError(await prefs(olga, { favorite: true }, "short"), 400, "bad_request");
    expectError(await olga.client.patch(`/api/sessions/${sessionId}/prefs`, { favorite: true }, { csrf: false }), 403, "csrf");
    expectError(await new Client(server).patch(`/api/sessions/${sessionId}/prefs`, { favorite: true }), 401, "unauthenticated");
    expect(rowCount()).toBe(0);
  });

  it("keeps the flags per person, for owner, editor and viewer", async () => {
    const before = (await olga.client.get(`/api/sessions/${sessionId}`)).body.session;

    const fav = await prefs(olga, { favorite: true });
    expect(fav.status).toBe(200);
    expect(fav.body).toEqual({ favorite: true, archivedAt: null });
    const archived = await prefs(bea, { archived: true });
    expect(archived.body).toEqual({ favorite: false, archivedAt: expect.stringMatching(ISO) });
    const both = await prefs(vera, { favorite: true, archived: true });
    expect(both.body).toEqual({ favorite: true, archivedAt: expect.stringMatching(ISO) });

    expect(await entryOf(olga)).toMatchObject({ favorite: true, archivedAt: null });
    expect(await entryOf(bea)).toMatchObject({ favorite: false, archivedAt: archived.body.archivedAt });
    expect(await entryOf(vera)).toMatchObject({ favorite: true, archivedAt: both.body.archivedAt });
    expect((await bea.client.get(`/api/sessions/${sessionId}`)).body.session).toMatchObject({ favorite: false, archivedAt: archived.body.archivedAt });
    expect(rowCount()).toBe(3);

    // The session itself is untouched: same version, same updatedAt, no conflict for a stale base.
    const after = (await olga.client.get(`/api/sessions/${sessionId}`)).body.session;
    expect(after.version).toBe(before.version);
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.updatedBy).toEqual(before.updatedBy);
    const put = await bea.client.put(`/api/sessions/${sessionId}`, { data: workshop("Klausur"), baseVersion: before.version });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  });

  it("keeps the first timestamp when a flag is set again and drops empty rows", async () => {
    const first = (await prefs(bea, { archived: true })).body.archivedAt;
    server.sql("UPDATE session_user_prefs SET archived_at = ? WHERE session_id = ? AND user_id = ?", "2026-01-02T03:04:05Z", sessionId, bea.id);
    expect((await prefs(bea, { archived: true })).body.archivedAt).toBe("2026-01-02T03:04:05Z");
    expect((await prefs(bea, { favorite: false })).body).toEqual({ favorite: false, archivedAt: "2026-01-02T03:04:05Z" });
    expect(first).toMatch(ISO);
    expect((await prefs(bea, { archived: false })).body).toEqual({ favorite: false, archivedAt: null });
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM session_user_prefs WHERE user_id = ?", bea.id).rows[0].n)).toBe(0);
    expect(await entryOf(bea)).toMatchObject({ favorite: false, archivedAt: null });
  });

  it("carries the caller's flags in rename, conflict, transfer and duplicate answers", async () => {
    expect((await prefs(bea, { favorite: true, archived: true })).status).toBe(200);
    const renamed = await bea.client.patch(`/api/sessions/${sessionId}`, { title: "Klausur 2027" });
    expect(renamed.body.session).toMatchObject({ favorite: true, archivedAt: expect.stringMatching(ISO), permission: "edit" });

    const conflict = await bea.client.put(`/api/sessions/${sessionId}`, { data: workshop("Alt"), baseVersion: 1 });
    expectError(conflict, 409, "conflict");
    expect(conflict.body.session).toMatchObject({ favorite: true, archivedAt: expect.stringMatching(ISO) });

    // A copy starts unmarked, even of an archived favourite.
    const dup = await bea.client.post(`/api/sessions/${sessionId}/duplicate`, {});
    expect(dup.status).toBe(201);
    expect(dup.body.session).toMatchObject({ favorite: false, archivedAt: null });
    expect(rowCount(dup.body.session.id)).toBe(0);

    // Transfer keeps everyone's flags (all keep their access).
    const transfer = await olga.client.post(`/api/sessions/${sessionId}/transfer`, { userId: bea.id });
    expect(transfer.status, JSON.stringify(transfer.body)).toBe(200);
    expect(transfer.body.session).toMatchObject({ permission: "edit", favorite: true, archivedAt: null });
    expect(await entryOf(bea)).toMatchObject({ permission: "owner", favorite: true, archivedAt: expect.stringMatching(ISO) });
    const back = await bea.client.post(`/api/sessions/${sessionId}/transfer`, { userId: olga.id });
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.session).toMatchObject({ permission: "edit", favorite: true });
  });

  it("forgets the flags when access ends; re-sharing starts unmarked", async () => {
    // Vera leaves.
    expect(await entryOf(vera)).toMatchObject({ favorite: true });
    expect((await vera.client.del(`/api/sessions/${sessionId}/shares/me`)).status).toBe(200);
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM session_user_prefs WHERE user_id = ?", vera.id).rows[0].n)).toBe(0);
    expect((await olga.client.put(`/api/sessions/${sessionId}/shares/${vera.id}`, { permission: "view" })).status).toBe(200);
    expect(await entryOf(vera)).toMatchObject({ favorite: false, archivedAt: null });

    // The owner revokes Bea.
    expect((await prefs(bea, { archived: true })).status).toBe(200);
    expect((await olga.client.del(`/api/sessions/${sessionId}/shares/${bea.id}`)).status).toBe(200);
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM session_user_prefs WHERE session_id = ? AND user_id = ?", sessionId, bea.id).rows[0].n)).toBe(0);
    expectError(await prefs(bea, { favorite: true }), 404, "not_found");
    expect((await olga.client.put(`/api/sessions/${sessionId}/shares/${bea.id}`, { permission: "edit" })).status).toBe(200);
    expect(await entryOf(bea)).toMatchObject({ favorite: false, archivedAt: null });
    // The owner's own flags stay.
    expect(await entryOf(olga)).toMatchObject({ favorite: true });
  });

  it("cascades when the session or the person is deleted", async () => {
    const created = await olga.client.post("/api/sessions", { data: workshop("Weg damit") });
    const id = created.body.session.id;
    expect((await olga.client.put(`/api/sessions/${id}/shares/${otto.id}`, { permission: "view" })).status).toBe(200);
    expect((await prefs(olga, { favorite: true }, id)).status).toBe(200);
    expect((await prefs(otto, { archived: true }, id)).status).toBe(200);
    expect((await prefs(otto, { favorite: true })).status).toBe(404);
    expect(rowCount(id)).toBe(2);
    expect((await admin.del(`/api/admin/users/${otto.id}`)).status).toBe(200);
    expect(rowCount(id)).toBe(1);
    expect((await olga.client.del(`/api/sessions/${id}`)).status).toBe(200);
    expect(rowCount(id)).toBe(0);
  });

  it("MCP list_sessions leaves archived sessions out unless includeArchived", async () => {
    const tokenRes = await olga.client.post("/api/me/mcp/tokens", { name: "Test", scopes: ["sessions:read"], expiresInDays: 30 });
    expect(tokenRes.status, JSON.stringify(tokenRes.body)).toBe(201);
    const pat = tokenRes.body.secret as string;
    const ids: string[] = [];
    for (const [index, title] of ["A", "B", "C", "D", "E"].entries()) {
      const id = (await olga.client.post("/api/sessions", { data: workshop(`MCP ${title}`) })).body.session.id;
      // Distinct times: the list is newest first.
      server.sql("UPDATE sessions SET updated_at = ? WHERE id = ?", `2026-12-0${index + 1}T10:00:00Z`, id);
      ids.push(id);
    }
    // Archive B and D (between the others in the newest-first order), star C.
    for (const id of [ids[1], ids[3]]) expect((await prefs(olga, { archived: true }, id)).status).toBe(200);
    expect((await prefs(olga, { favorite: true }, ids[2])).status).toBe(200);

    const visible = (await listSessions(pat, { query: "MCP" })).structuredContent;
    expect(visible.sessions.map((s: Json) => s.title)).toEqual(["MCP E", "MCP C", "MCP A"]);
    expect(visible.sessions.map((s: Json) => [s.favorite, s.archived])).toEqual([[false, false], [true, false], [false, false]]);

    const all = (await listSessions(pat, { query: "MCP", includeArchived: true })).structuredContent;
    expect(all.sessions.map((s: Json) => `${s.title}:${s.archived}`)).toEqual(["MCP E:false", "MCP D:true", "MCP C:false", "MCP B:true", "MCP A:false"]);

    // Paging stays consistent with archived sessions in between.
    const page1 = (await listSessions(pat, { query: "MCP", limit: 2 })).structuredContent;
    expect(page1.sessions.map((s: Json) => s.title)).toEqual(["MCP E", "MCP C"]);
    const page2 = (await listSessions(pat, { query: "MCP", limit: 2, cursor: page1.nextCursor })).structuredContent;
    expect(page2.sessions.map((s: Json) => s.title)).toEqual(["MCP A"]);
    expect(page2).not.toHaveProperty("nextCursor");

    const wrong = await listSessions(pat, { includeArchived: "yes" });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0].text).toContain("includeArchived must be true or false.");

    // Another person's archive does not hide it for Olga.
    expect((await olga.client.put(`/api/sessions/${ids[0]}/shares/${vera.id}`, { permission: "view" })).status).toBe(200);
    expect((await prefs(vera, { archived: true }, ids[0])).status).toBe(200);
    const again = (await listSessions(pat, { query: "MCP A" })).structuredContent;
    expect(again.sessions.map((s: Json) => s.title)).toEqual(["MCP A"]);

    // The tool definition names the new input.
    const tools = await rawRequest(server, "POST", "/api/mcp", {
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25", ...bearer(pat) },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/list" }),
    });
    const listTool = tools.body.result.tools.find((tool: Json) => tool.name === "list_sessions");
    expect(listTool.inputSchema.properties.includeArchived).toEqual({ type: "boolean", description: expect.stringContaining("archived") });
    expect(listTool.description).toContain("includeArchived");
  });
});
