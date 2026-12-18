import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, bearer, rawRequest, repoRoot, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * History per session (docs/API.md „Verlauf und Versionen“, api/_lib/history.php):
 * activity log (structured changes, merged per person + app), saved versions
 * (manual, daily automatic, before restore, before AI changes), restore through
 * the shared write core, field visibility in every history read and in restores,
 * attachments held by versions, cascades and cleanup. Only editors and the owner
 * have access. Tests within the describe block build on each other and run in order.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const PDF = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n`);

type Account = { id: number; email: string; name: string; client: Client; pat?: string };

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
  expect(typeof res.body.message).toBe("string");
}

function block(id: string, extra: Json = {}): Json {
  return { id, type: "block", title: id, duration: 10, notes: "", blockTypeId: null, ...extra };
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
/** Changes of all entries of an activity page, flattened. */
const allChanges = (page: Json): Json[] => page.entries.flatMap((e: Json) => e.changes);
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

describe("history", () => {
  let server: TestServer;
  let admin: Client;
  let olga: Account; // owner
  let erik: Account; // edit share, outside every field audience
  let tina: Account; // edit share, linked to p-tina (audience of f-secret)
  let vera: Account; // view share
  let uwe: Account; // no access
  let rpcId = 0;

  async function createUser(key: string, name: string): Promise<Account> {
    const email = `${key}@example.org`;
    const res = await admin.post("/api/admin/users", { name, email, role: "user", password: PW });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = new Client(server);
    expect((await client.login(email, PW)).status).toBe(200);
    return { id: res.body.user.id, email, name, client };
  }

  async function createSession(owner: Account, data: Json, shares: Array<[Account, "view" | "edit"]> = []): Promise<string> {
    const created = await owner.client.post("/api/sessions", { data });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.session.id as string;
    for (const [account, permission] of shares) {
      expect((await owner.client.put(`/api/sessions/${id}/shares/${account.id}`, { permission })).status).toBe(200);
    }
    return id;
  }

  const get = async (account: Account, id: string) => {
    const res = await account.client.get(`/api/sessions/${id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.session as Json;
  };
  /** Saves data on the current version (as the account sees it). */
  const save = async (account: Account, id: string, data: Json) => {
    const current = await get(account, id);
    const res = await account.client.put(`/api/sessions/${id}`, { data, baseVersion: current.version });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.version as number;
  };
  /** Changes the data as the account sees it. */
  const edit = async (account: Account, id: string, change: (data: Json) => void) => {
    const data = (await get(account, id)).data;
    change(data);
    return save(account, id, data);
  };
  const activity = async (account: Account, id: string, query = "") => {
    const res = await account.client.get(`/api/sessions/${id}/activity${query}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Json;
  };
  const versions = async (account: Account, id: string) => {
    const res = await account.client.get(`/api/sessions/${id}/versions`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Json;
  };
  const capture = async (account: Account, id: string, body: Json = {}) => {
    const res = await account.client.post(`/api/sessions/${id}/versions`, body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.version as Json;
  };
  /** Pretends the daily automatic version of today was not decided yet. */
  const newDay = (id: string) => server.sql("UPDATE sessions SET auto_version_day = '2000-01-01' WHERE id = ?", id);
  /** Ends the merge window of all open entries. */
  const closeWindow = (id: string) => server.sql("UPDATE session_activity SET updated_at = ?, created_at = ? WHERE session_id = ?", ago(3600 * 2), ago(3600 * 2), id);

  async function tool(account: Account, name: string, args: Json): Promise<Json> {
    const res = await rawRequest(server, "POST", "/api/mcp", {
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
        ...bearer(account.pat!),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body.result?.isError, JSON.stringify(res.body)).toBe(false);
    return res.body.result.structuredContent as Json;
  }

  beforeAll(async () => {
    server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For", SP_ATTACHMENT_GRACE_HOURS: "1" });
    admin = new Client(server);
    expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
    olga = await createUser("olga", "Olga Owner");
    erik = await createUser("erik", "Erik Editor");
    tina = await createUser("tina", "Tina Technik");
    vera = await createUser("vera", "Vera Viewer");
    uwe = await createUser("uwe", "Uwe Unbeteiligt");
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(() => {
    server.sql("DELETE FROM rate_limits");
  });

  it("passes the PHP unit and property tests (tests/api/history-unit.php)", () => {
    let output: string;
    try {
      output = execFileSync("php", [join(repoRoot, "tests/api/history-unit.php"), "300"], { cwd: repoRoot, encoding: "utf8" });
    } catch (error) {
      const failed = error as { stdout?: Buffer | string; stderr?: Buffer | string };
      throw new Error(`history-unit.php failed:\n${failed.stdout?.toString() ?? ""}\n${failed.stderr?.toString() ?? ""}`);
    }
    expect(output).toMatch(/\d+ passed, 0 failed/);
  });

  it("announces the feature in auth/state", async () => {
    const state = await new Client(server).get("/api/auth/state");
    expect(state.body.features).toEqual({ history: true });
  });

  it("records structured edits and merges them per person", async () => {
    const imported = await olga.client.post("/api/sessions", { data: workshop("Klausur", { items: [block("a", { title: "Begrüßung", duration: 10 })] }), origin: "import" });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    const id = imported.body.session.id as string;
    expect((await olga.client.put(`/api/sessions/${id}/shares/${erik.id}`, { permission: "edit" })).status).toBe(200);
    expectError(await olga.client.post("/api/sessions", { data: workshop("x"), origin: "magic" }), 422, "validation");
    const fresh = await createSession(olga, workshop("Neu"));
    expect((await activity(olga, fresh)).entries[0].changes).toEqual([{ type: "session.created" }]);
    const dup = await olga.client.post(`/api/sessions/${fresh}/duplicate`, {});
    expect((await activity(olga, dup.body.session.id)).entries[0].changes).toEqual([{ type: "session.copied" }]);
    const created = await activity(olga, id);
    expect(created.entries).toHaveLength(2);
    expect(created.entries[1]).toMatchObject({ kind: "session", changes: [{ type: "session.imported" }], changeCount: 1 });
    expect(created.entries[1].actor).toEqual({ key: `u:${olga.id}`, user: { id: olga.id, name: "Olga Owner", avatarUrl: null }, via: "web", app: null });
    // The share lists Erik among the persons, in the same entry (wave 6, member_persons.php).
    expect(created.entries[0]).toMatchObject({ kind: "share", changes: [
      { type: "share.added", permission: "edit", name: "Erik Editor" },
      { type: "person.added", name: "Erik Editor", auto: true },
    ] });
    expect(created.hasMore).toBe(false);
    expect(created.since).toBe(created.entries[1].startedAt);
    expect(created.actors).toEqual([created.entries[0].actor]);

    await edit(olga, id, (d) => {
      d.items[0].duration = 15;
    });
    await edit(olga, id, (d) => {
      d.items[0].duration = 20;
      d.items.push(block("b", { title: "Antrag A1" }));
      d.items[0].notes = "GEHEIME NOTIZ";
    });
    let page = await activity(olga, id);
    expect(page.entries).toHaveLength(3); // edit + share + session
    const entry = page.entries[0];
    expect(entry.kind).toBe("edit");
    // 10 → 15 → 20 is one change 10 → 20; the note is only "changed".
    expect(entry.changes).toEqual([
      { type: "item.duration", itemId: "a", title: "Begrüßung", from: 10, to: 20 },
      { type: "item.notes", itemId: "a", title: "Begrüßung" },
      { type: "item.added", itemId: "b", itemType: "block", title: "Antrag A1", parentTitle: null },
    ]);
    expect(JSON.stringify(page)).not.toContain("GEHEIME NOTIZ");
    expect(JSON.stringify(server.sql("SELECT changes_json FROM session_activity WHERE session_id = ?", id).rows)).not.toContain("GEHEIME NOTIZ");

    // Undo within the window cancels out.
    await edit(olga, id, (d) => {
      d.items[0].notes = "";
      d.items = d.items.filter((i: Json) => i.id !== "b");
    });
    page = await activity(olga, id);
    expect(page.entries[0].changes).toEqual([{ type: "item.duration", itemId: "a", title: "Begrüßung", from: 10, to: 20 }]);

    // Another person gets an own entry, even while Olga's stays open (and is merged into later).
    await edit(erik, id, (d) => {
      d.items[0].title = "Willkommen";
    });
    await edit(olga, id, (d) => {
      d.items[0].duration = 25;
    });
    page = await activity(olga, id);
    expect(page.entries.map((e: Json) => [e.kind, e.actor.user?.name])).toEqual([
      ["edit", "Erik Editor"],
      ["edit", "Olga Owner"],
      ["share", "Olga Owner"],
      ["session", "Olga Owner"],
    ]);
    expect(page.entries[0].changes).toEqual([{ type: "item.title", itemId: "a", from: "Begrüßung", to: "Willkommen" }]);
    expect(page.entries[1].changes).toEqual([{ type: "item.duration", itemId: "a", title: "Willkommen", from: 10, to: 25 }]);
    expect(page.entries[1].endedAt >= page.entries[1].startedAt).toBe(true);

    // After 10 minutes without changes a new entry starts.
    closeWindow(id);
    await edit(olga, id, (d) => {
      d.items[0].duration = 30;
    });
    page = await activity(olga, id);
    expect(page.entries[0].changes).toEqual([{ type: "item.duration", itemId: "a", title: "Willkommen", from: 25, to: 30 }]);
    expect(page.entries).toHaveLength(5);
  });

  it("allows only editors and the owner; viewers 403, others 404, versions of other sessions 404", async () => {
    const id = await createSession(olga, workshop("Rechte", { items: [block("a")] }), [[erik, "edit"], [vera, "view"]]);
    const other = await createSession(olga, workshop("Andere", { items: [block("x")] }));
    const vid = (await capture(olga, id)).id as number;
    const otherVid = (await capture(olga, other)).id as number;
    const routes: Array<[string, string, Json?]> = [
      ["GET", `/api/sessions/${id}/activity`],
      ["GET", `/api/sessions/${id}/versions`],
      ["POST", `/api/sessions/${id}/versions`, {}],
      ["GET", `/api/sessions/${id}/versions/${vid}`],
      ["PATCH", `/api/sessions/${id}/versions/${vid}`, { name: "x" }],
      ["DELETE", `/api/sessions/${id}/versions/${vid}`],
      ["GET", `/api/sessions/${id}/versions/${vid}/compare`],
      ["POST", `/api/sessions/${id}/versions/${vid}/restore`, { commitId: "c1" }],
      ["GET", `/api/sessions/${id}/versions/${vid}/attachments/AAAAAAAAAAAAAAAA`],
    ];
    for (const [method, path, body] of routes) {
      expectError(await vera.client.req(method, path, body), 403, "forbidden");
      expectError(await uwe.client.req(method, path, body), 404, "not_found");
      expectError(await new Client(server).req(method, path, body), 401, "unauthenticated");
    }
    // IDOR: a version of another session is not found, even for its owner.
    for (const [method, path, body] of [
      ["GET", `/api/sessions/${id}/versions/${otherVid}`],
      ["GET", `/api/sessions/${id}/versions/${otherVid}/compare`],
      ["PATCH", `/api/sessions/${id}/versions/${otherVid}`, { name: "x" }],
      ["DELETE", `/api/sessions/${id}/versions/${otherVid}`],
      ["POST", `/api/sessions/${id}/versions/${otherVid}/restore`, {}],
    ] as Array<[string, string, Json?]>) {
      expectError(await olga.client.req(method, path, body), 404, "not_found");
    }
    expectError(await olga.client.get(`/api/sessions/${id}/versions/abc`), 404, "not_found");
    expectError(await olga.client.get(`/api/sessions/${id}/activity?limit=0`), 400, "bad_request");
    expectError(await olga.client.get(`/api/sessions/${id}/activity?actor=x`), 400, "bad_request");
    // Editors have access; viewers get no lastRestore.
    expect((await erik.client.get(`/api/sessions/${id}/activity`)).status).toBe(200);
    expect((await get(vera, id)).lastRestore).toBeNull();
    expect((await get(erik, id)).lastRestore).toBeNull();
    // Public and agenda links never carry history.
    const link = await olga.client.post(`/api/sessions/${id}/public-link`, { enabled: true });
    const pub = await new Client(server).get(`/api/public/${link.body.publicToken}`);
    expect(pub.status).toBe(200);
    expect(pub.body.session).not.toHaveProperty("lastRestore");
    expect((await new Client(server).get(`/api/public/${link.body.publicToken}/versions`)).status).toBe(404);
  });

  it("captures, lists, renames, keeps and deletes versions with the right permissions", async () => {
    const id = await createSession(olga, workshop("Versionen", { items: [block("a")] }), [[erik, "edit"], [tina, "edit"]]);
    // The first write of the day keeps the state before it as an automatic version (the imported plan).
    await edit(olga, id, (d) => {
      d.items[0].notes = "x";
    });
    const [initial] = (await versions(olga, id)).versions;
    expect(initial).toMatchObject({ kind: "auto", sessionVersion: 1, isCurrent: false });
    server.sql("DELETE FROM session_versions WHERE id = ?", initial.id);
    const current = await get(erik, id);
    // Name validation and stale baseVersion.
    expectError(await erik.client.post(`/api/sessions/${id}/versions`, { name: "x".repeat(101) }), 422, "validation");
    expectError(await erik.client.post(`/api/sessions/${id}/versions`, { name: "a\u0001b" }), 422, "validation");
    const stale = await erik.client.post(`/api/sessions/${id}/versions`, { baseVersion: current.version - 1 });
    expectError(stale, 409, "conflict");
    expect(stale.body.session.version).toBe(current.version);

    const erikVersion = await capture(erik, id, { name: "  Vor der Probe  ", baseVersion: current.version });
    expect(erikVersion).toMatchObject({
      name: "Vor der Probe",
      kind: "manual",
      createdBy: { id: erik.id, name: "Erik Editor" },
      via: "web",
      app: null,
      sessionVersion: current.version,
      title: "Versionen",
      stats: { itemCount: 1, totalDuration: 10, dayCount: null },
      restoredFrom: null,
      isCurrent: true,
      can: { restore: true, rename: true, keep: false, delete: true },
    });
    expect(erikVersion.contentAt).toBe(current.updatedAt);
    const unnamed = await capture(tina, id, { name: "" });
    expect(unnamed.name).toBeNull();
    // Stored compressed as a real BLOB (not as text) and never returned in lists.
    if (!(process.env.SP_DB_DSN ?? "").startsWith("mysql:")) {
      const row = server.sql("SELECT typeof(data_blob) AS t, length(data_blob) AS n, stored_bytes, data_bytes FROM session_versions WHERE id = ?", unnamed.id).rows[0];
      expect(row.t).toBe("blob");
      expect(row.n).toBe(row.stored_bytes);
      expect(row.stored_bytes).toBeLessThan(row.data_bytes);
    }

    await edit(olga, id, (d) => {
      d.items[0].title = "Geändert";
    });
    const listed = await versions(erik, id);
    expect(listed.versions.map((v: Json) => v.id)).toEqual([unnamed.id, erikVersion.id]);
    expect(listed.versions[0]).toMatchObject({ isCurrent: false, can: { rename: false, delete: false, keep: false } });
    expect(listed.hasMore).toBe(false);
    expect(listed.limits).toEqual({ maxVersions: 200, maxManual: 50, quotaBytes: 25 * 1024 * 1024 });
    expect(listed.usage).toMatchObject({ versions: 2, manual: 2 });
    expect((await olga.client.get(`/api/sessions/${id}/versions`)).body.versions[0].can).toEqual({ restore: true, rename: true, keep: false, delete: true });

    // Rename: creator and owner only.
    expectError(await tina.client.patch(`/api/sessions/${id}/versions/${erikVersion.id}`, { name: "Fremd" }), 403, "forbidden");
    const renamed = await erik.client.patch(`/api/sessions/${id}/versions/${erikVersion.id}`, { name: "Nach der Probe" });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.version.name).toBe("Nach der Probe");
    expect((await olga.client.patch(`/api/sessions/${id}/versions/${erikVersion.id}`, { name: null })).body.version.name).toBeNull();
    // Delete: owner any, editor only own manual versions.
    expectError(await tina.client.del(`/api/sessions/${id}/versions/${erikVersion.id}`), 403, "forbidden");
    expect((await tina.client.del(`/api/sessions/${id}/versions/${unnamed.id}`)).body).toEqual({ ok: true });

    // An automatic version: only the owner deletes it; every editor can keep it (it becomes manual).
    newDay(id);
    await edit(olga, id, (d) => {
      d.items[0].duration = 50;
    });
    const auto = (await versions(tina, id)).versions[0];
    expect(auto).toMatchObject({ kind: "auto", createdBy: null, via: "system", title: "Versionen", can: { rename: false, keep: true, delete: false } });
    expectError(await tina.client.del(`/api/sessions/${id}/versions/${auto.id}`), 403, "forbidden");
    expectError(await tina.client.patch(`/api/sessions/${id}/versions/${auto.id}`, { name: "Name" }), 422, "validation");
    const kept = await tina.client.patch(`/api/sessions/${id}/versions/${auto.id}`, { keep: true, name: "Behalten" });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    // Keeping gives no creator rights: a kept automatic version can still only be deleted (and renamed) by the owner.
    expect(kept.body.version).toMatchObject({ kind: "manual", name: "Behalten", createdBy: null, can: { rename: false, delete: false } });
    expectError(await tina.client.del(`/api/sessions/${id}/versions/${auto.id}`), 403, "forbidden");
    expectError(await tina.client.patch(`/api/sessions/${id}/versions/${auto.id}`, { name: "Anders" }), 403, "forbidden");
    expect((await olga.client.get(`/api/sessions/${id}/versions`)).body.versions[0]).toMatchObject({ id: auto.id, can: { rename: true, delete: true } });

    const log = allChanges(await activity(olga, id)).filter((c: Json) => c.type.startsWith("version."));
    expect(log.map((c: Json) => c.type)).toEqual(["version.kept", "version.deleted", "version.renamed", "version.renamed", "version.created", "version.created"]);
    expect(log[0].version).toMatchObject({ id: auto.id, kind: "manual", name: "Behalten" });
    expect(log.find((c: Json) => c.type === "version.renamed" && c.to === "Nach der Probe")).toMatchObject({ from: "Vor der Probe" });
    // Automatic versions are not in the activity log.
    expect(allChanges(await activity(olga, id)).some((c: Json) => c.type === "version.created" && c.version.kind === "auto")).toBe(false);
  });

  it("creates the daily automatic version only on change, not for empty plans, also for rename and MCP", async () => {
    const id = await createSession(olga, workshop("Täglich", { items: [] }), [[erik, "edit"]]);
    const count = () => Number(server.sql("SELECT COUNT(*) AS n FROM session_versions WHERE session_id = ?", id).rows[0].n);
    // Empty plan: decided for today, but nothing captured.
    await edit(olga, id, (d) => {
      d.items.push(block("a"));
    });
    expect(count()).toBe(0);
    const before = await get(olga, id);
    newDay(id);
    await edit(erik, id, (d) => {
      d.items[0].duration = 20;
    });
    const [auto] = (await versions(olga, id)).versions;
    expect(auto).toMatchObject({ kind: "auto", sessionVersion: before.version, contentAt: before.updatedAt });
    const autoData = (await olga.client.get(`/api/sessions/${id}/versions/${auto.id}`)).body.data;
    expect(autoData.items[0].duration).toBe(10);
    // Second write of the same day: nothing new.
    await edit(erik, id, (d) => {
      d.items[0].duration = 30;
    });
    expect(count()).toBe(1);
    // A new day whose state equals the newest version: no duplicate.
    await capture(olga, id);
    newDay(id);
    await edit(olga, id, (d) => {
      d.items[0].duration = 40;
    });
    expect(count()).toBe(2);
    expect((await versions(olga, id)).versions.map((v: Json) => v.kind)).toEqual(["manual", "auto"]);
    // PATCH rename and MCP writes trigger it too (and are logged).
    newDay(id);
    expect((await olga.client.patch(`/api/sessions/${id}`, { title: "Täglich neu" })).status).toBe(200);
    expect((await versions(olga, id)).versions[0]).toMatchObject({ kind: "auto", title: "Täglich" });
    // The capture closed Olga's open entry: the changes after it form a new entry.
    const latest = (await activity(olga, id)).entries[0];
    expect(latest.changes).toEqual([
      { type: "item.duration", itemId: "a", title: "a", from: 30, to: 40 },
      { type: "session.title", from: "Täglich", to: "Täglich neu" },
    ]);
  });

  it("attributes MCP writes to the person and the app, keeps a version before the first AI change and hides token names", async () => {
    const id = await createSession(olga, workshop("KI", { items: [block("a", { title: "Start" })] }), [[erik, "edit"]]);
    for (const account of [olga, erik]) {
      const res = await account.client.post("/api/me/mcp/tokens", { name: `Token von ${account.name}`, scopes: ["sessions:read", "sessions:write"], expiresInDays: 30 });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      account.pat = res.body.secret;
    }
    const rules = (await tool(erik, "get_session_format", {})).rules.join("\n");
    expect(rules).toContain("activity log");
    const session = await tool(erik, "get_session", { session: id });
    const data = clone(session.data);
    data.items[0].title = "Von der KI";
    await tool(erik, "update_session", { sessionId: id, baseVersion: session.version, data });
    let list = (await versions(olga, id)).versions;
    // The share listed Erik among the persons (wave 6) – the first change of the day, so the daily
    // automatic version holds the state before it; the AI change gets its own version.
    expect(list).toHaveLength(2);
    expect(list[1]).toMatchObject({ kind: "auto" });
    expect(list[0]).toMatchObject({ kind: "before_ai", via: "mcp", app: { kind: "token", name: null }, createdBy: { id: erik.id } });
    expect((await versions(erik, id)).versions[0].app).toEqual({ kind: "token", name: "Token von Erik Editor" });
    const before = (await olga.client.get(`/api/sessions/${id}/versions/${list[0].id}`)).body.data;
    expect(before.items[0].title).toBe("Start");
    // Second AI change within the hour: no further version.
    const again = await tool(erik, "get_session", { session: id });
    again.data.items[0].duration = 99;
    await tool(erik, "update_session", { sessionId: id, baseVersion: again.version, data: again.data });
    await tool(erik, "rename_session", { sessionId: id, title: "KI umbenannt" });
    list = (await versions(olga, id)).versions;
    expect(list).toHaveLength(2);
    // Activity: one merged entry „Erik über ein Zugriffstoken“; the name only for Erik.
    const forOlga = await activity(olga, id);
    expect(forOlga.entries[0]).toMatchObject({ kind: "edit", actor: { key: expect.stringMatching(new RegExp(`^u:${erik.id}:g:\\d+$`)), via: "mcp", app: { kind: "token", name: null } } });
    expect(forOlga.entries[0].changes).toEqual([
      { type: "item.title", itemId: "a", from: "Start", to: "Von der KI" },
      { type: "item.duration", itemId: "a", title: "Von der KI", from: 10, to: 99 },
      { type: "session.title", from: "KI", to: "KI umbenannt" },
    ]);
    expect((await activity(erik, id)).entries[0].actor.app).toEqual({ kind: "token", name: "Token von Erik Editor" });
    // A web edit by Erik is a separate entry (same person, other app).
    await edit(erik, id, (d) => {
      d.items[0].duration = 5;
    });
    const entries = (await activity(olga, id)).entries;
    expect(entries[0].actor).toMatchObject({ key: `u:${erik.id}`, via: "web", app: null });
    expect(entries[1].actor.via).toBe("mcp");
    // MCP create_session is logged as created via the app.
    const created = await tool(olga, "create_session", { data: workshop("Von KI angelegt") });
    const createdLog = await activity(olga, created.sessionId);
    expect(createdLog.entries[0]).toMatchObject({ kind: "session", changes: [{ type: "session.created" }], actor: { via: "mcp", app: { kind: "token", name: "Token von Olga Owner" } } });
    // Filter by actor.
    const filtered = await activity(olga, id, `?actor=${encodeURIComponent(entries[1].actor.key)}`);
    expect(filtered.entries.every((e: Json) => e.actor.via === "mcp")).toBe(true);
    expect(forOlga.actors.map((a: Json) => a.key)).toContain(`u:${olga.id}`);
  });

  it("restores a version as owner: before-restore version, same write core, lastRestore, unchanged", async () => {
    const id = await createSession(olga, workshop("Wiederherstellen", { items: [block("a", { title: "Begrüßung" }), block("b")] }), [[erik, "edit"], [vera, "view"]]);
    await edit(olga, id, (d) => {
      d.items[0].duration = 15;
    });
    const standA = await capture(olga, id, { name: "Stand A" });
    const dataA = (await get(olga, id)).data;
    await edit(erik, id, (d) => {
      d.items[0].title = "Nach Stand A";
      d.items = d.items.filter((i: Json) => i.id !== "b");
    });
    const live = await olga.client.put(`/api/sessions/${id}/live`, { state: { v: 1, runId: "r1", dayId: "x", endedAt: null }, baseVersion: 0 });
    expect(live.status).toBe(200);
    const before = await get(olga, id);
    const count = () => Number(server.sql("SELECT COUNT(*) AS n FROM session_versions WHERE session_id = ?", id).rows[0].n);
    const versionsBefore = count();

    expectError(await olga.client.post(`/api/sessions/${id}/versions/${standA.id}/restore`, { commitId: "bad id!" }), 422, "validation");
    const res = await olga.client.post(`/api/sessions/${id}/versions/${standA.id}/restore`, { commitId: "restore-1" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.unchanged).toBe(false);
    expect(res.body.session).toMatchObject({ version: before.version + 1, commitId: "restore-1", permission: "owner" });
    expect(res.body.session.data).toEqual(dataA);
    expect(res.body.session.lastRestore).toEqual({
      sessionVersion: before.version + 1,
      at: expect.stringMatching(/Z$/),
      by: { id: olga.id, name: "Olga Owner", avatarUrl: null },
      via: "web",
      app: null,
      version: { id: standA.id, name: "Stand A", kind: "manual", createdAt: standA.createdAt },
      commitId: "restore-1",
    });
    expect(res.body.restored).toMatchObject({ id: standA.id, name: "Stand A" });
    expect(res.body.beforeRestore).toMatchObject({
      kind: "before_restore",
      sessionVersion: before.version,
      createdBy: { id: olga.id },
      restoredFrom: { id: standA.id, name: "Stand A", kind: "manual" },
    });
    expect(count()).toBe(versionsBefore + 1);
    const pre = (await olga.client.get(`/api/sessions/${id}/versions/${res.body.beforeRestore.id}`)).body;
    expect(pre.data.items.map((i: Json) => i.title)).toEqual(["Nach Stand A"]);
    // The live state is not touched; the activity log has the restore.
    expect((await get(olga, id)).live).toEqual(before.live);
    const entry = (await activity(erik, id)).entries[0];
    expect(entry).toMatchObject({ kind: "version", actor: { user: { id: olga.id } }, changes: [{ type: "version.restored", version: { id: standA.id, name: "Stand A" } }] });
    // Other editors learn about it (lastRestore), viewers do not; old base versions conflict.
    expect((await get(erik, id)).lastRestore).toMatchObject({ sessionVersion: before.version + 1, by: { id: olga.id }, commitId: "restore-1" });
    expect((await get(vera, id)).lastRestore).toBeNull();
    const conflict = await erik.client.put(`/api/sessions/${id}`, { data: before.data, baseVersion: before.version });
    expectError(conflict, 409, "conflict");
    expect(conflict.body.session.lastRestore.commitId).toBe("restore-1");
    // Same content again: nothing is written.
    const again = await olga.client.post(`/api/sessions/${id}/versions/${standA.id}/restore`, { commitId: "restore-2" });
    expect(again.body).toMatchObject({ unchanged: true, session: { version: before.version + 1, commitId: "restore-1" } });
    expect(count()).toBe(versionsBefore + 1);
    // Undo = restore the before-restore version (an editor may do that too).
    const undo = await erik.client.post(`/api/sessions/${id}/versions/${res.body.beforeRestore.id}/restore`, { commitId: "undo-1" });
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect(undo.body.session.data.items.map((i: Json) => i.title)).toEqual(["Nach Stand A"]);
    expect(undo.body.beforeRestore).toMatchObject({ kind: "before_restore", restoredFrom: { id: res.body.beforeRestore.id } });
    // A manual version equal to the current state is not reused as the safety net (its creator could delete it).
    const same = await capture(olga, id, { name: "Gleich" });
    const restoreSame = await olga.client.post(`/api/sessions/${id}/versions/${standA.id}/restore`, {});
    expect(restoreSame.body.beforeRestore).toMatchObject({ kind: "before_restore", sessionVersion: same.sessionVersion });
    expect(restoreSame.body.beforeRestore.id).not.toBe(same.id);
    expect(restoreSame.body.session.commitId).toBeNull();
    // An automatic version equal to the current state is reused (only the owner can delete it).
    const dataNow = (await get(olga, id)).data;
    newDay(id);
    await edit(olga, id, (d) => {
      d.items[0].duration = 77;
    });
    await save(olga, id, dataNow);
    const auto = (await versions(olga, id)).versions[0];
    expect(auto).toMatchObject({ kind: "auto", isCurrent: true });
    const reuse = await olga.client.post(`/api/sessions/${id}/versions/${same.id}/restore`, {});
    expect(reuse.status, JSON.stringify(reuse.body)).toBe(200);
    expect(reuse.body.beforeRestore.id).toBe(auto.id);
  });

  it("logs the wave-5 planner actions (assignments, team moves, „Breite Ansicht“) and restores them exactly", async () => {
    // What the „+“ picker, drag and drop from „Mitwirkende“ and the session setting „Breite Ansicht“ save:
    // personIds / lanePersons, persons[] (new person, teamId) and layout.wide – ordinary PUTs.
    const plan = workshop("Welle 5", {
      layout: { wide: true },
      persons: [
        { id: "p1", name: "Anna", color: "#111111" },
        { id: "p2", name: "Ben", color: "#222222", teamId: "t1" },
      ],
      teams: [
        { id: "t1", name: "Technik", color: "#000000" },
        { id: "t2", name: "Moderation", color: "#333333" },
      ],
      items: [
        block("a", { title: "Begrüßung", personIds: ["p1"] }),
        { id: "br", type: "breakout", title: "Workshops", duration: 30, lanes: 2, personIds: ["p2"], lanePersons: { "0": ["p2"] }, children: [] },
        block("b", { title: "Abschluss" }),
      ],
    });
    const id = await createSession(olga, plan, [[erik, "edit"]]);
    const v = await capture(olga, id, { name: "Breit, mit Zuordnung" });
    const dataV = (await get(olga, id)).data;
    expect(dataV.layout).toEqual({ wide: true });
    expect(dataV.items[1].lanePersons).toEqual({ "0": ["p2"] });

    await edit(erik, id, (d) => {
      delete d.layout; // „Breite Ansicht“ off: no layout key
      d.items[0].personIds = ["p1", "p2"]; // „+“: Ben assigned
      d.persons.push({ id: "p3", name: "Karl", color: "#444444" }); // „+“: „Karl“ neu anlegen …
      d.items[2].personIds = ["p3", "p2"]; // … and assigned; drop of team Technik (Ben) on „Abschluss“
      d.items[1].personIds = []; // Ben off the breakout and its rooms
      d.items[1].lanePersons = { "0": [] };
      d.persons[0].teamId = "t2"; // drag Anna → team Moderation
    });
    const entry = (await activity(olga, id)).entries[0];
    expect(entry).toMatchObject({ kind: "edit", actor: { user: { id: erik.id, name: "Erik Editor" }, via: "web" } });
    const changes = entry.changes as Json[];
    expect(changes).toEqual(
      expect.arrayContaining([
        { type: "layout.wide", to: false },
        { type: "item.persons", itemId: "a", title: "Begrüßung", added: ["Ben"], removed: [] },
        { type: "item.persons", itemId: "b", title: "Abschluss", added: ["Karl", "Ben"], removed: [] },
        { type: "item.persons", itemId: "br", title: "Workshops", added: [], removed: ["Ben"] },
        { type: "item.roomPersons", itemId: "br", title: "Workshops" },
        { type: "person.added", name: "Karl" },
        { type: "person.team", name: "Anna", from: null, to: "Moderation" },
      ]),
    );
    expect(changes).toHaveLength(7);

    // The compare names the same changes in reverse; the editor (no restricted fields) may restore.
    const compare = (await erik.client.get(`/api/sessions/${id}/versions/${v.id}/compare`)).body;
    expect(compare.restore).toEqual({ allowed: true, reason: null });
    expect(compare.changes).toEqual(expect.arrayContaining([{ type: "layout.wide", to: true }, { type: "person.removed", name: "Karl" }]));

    const res = await erik.client.post(`/api/sessions/${id}/versions/${v.id}/restore`, { commitId: "wave5-restore" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.session.data).toEqual(dataV);
    const stored = (await get(olga, id)).data;
    expect(stored.layout).toEqual({ wide: true });
    expect(stored.items.map((i: Json) => [i.id, i.personIds ?? [], i.lanePersons ?? null])).toEqual([
      ["a", ["p1"], null],
      ["br", ["p2"], { "0": ["p2"] }],
      ["b", [], null],
    ]);
    expect(stored.persons).toEqual(dataV.persons);
    // Undo of the restore brings the editor's state back, also through a non-owner.
    const undo = await erik.client.post(`/api/sessions/${id}/versions/${res.body.beforeRestore.id}/restore`, {});
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect(undo.body.session.data).not.toHaveProperty("layout");
    expect(undo.body.session.data.persons.map((p: Json) => [p.name, p.teamId ?? null])).toEqual([
      ["Anna", "t2"],
      ["Ben", "t1"],
      ["Olga Owner", null], // listed at creation (wave 6)
      ["Erik Editor", null], // listed by the share (wave 6)
      ["Karl", null],
    ]);
  });

  describe("restricted fields", () => {
    let id: string;
    let v1: Json;
    const persons = (erikTeam: string | null) => [
      { id: "p-tina", name: "Tina", color: "#111111", teamId: "t1", userId: 0 },
      { id: "p-erik", name: "Erik", color: "#222222", ...(erikTeam ? { teamId: erikTeam } : {}), userId: 0 },
    ];
    const plan = (extra: Json = {}) => {
      const p = workshop("Eingeschränkt", {
        persons: persons(null),
        teams: [{ id: "t1", name: "Technik", color: "#000000" }],
        fields: [
          { id: "f-open", name: "Raum", type: "longtext" },
          { id: "f-secret", name: "Regie", type: "longtext", visibleTo: { teamIds: ["t1"] } },
          { id: "f-erik", name: "Für Erik", type: "longtext", visibleTo: { personIds: ["p-erik"] } },
        ],
        items: [block("a", { title: "Alt", fieldValues: { "f-open": "Saal alt", "f-secret": "GEHEIM-1", "f-erik": "erik-damals" } })],
        ...extra,
      });
      p.persons[0].userId = tina.id;
      p.persons[1].userId = erik.id;
      return p;
    };

    beforeAll(async () => {
      id = await createSession(olga, plan(), [[erik, "edit"], [tina, "edit"]]);
      v1 = await capture(olga, id, { name: "V1" });
      // The owner changes the secret value and the open value, removes „Für Erik“ and renames the block.
      await edit(olga, id, (d) => {
        d.items[0].title = "Neu";
        d.items[0].fieldValues = { "f-open": "Saal neu", "f-secret": "GEHEIM-2" };
        d.fields = d.fields.filter((f: Json) => f.id !== "f-erik");
      });
    });

    it("hides restricted fields in versions, compare and activity for editors outside the audience", async () => {
      const forErik = (await erik.client.get(`/api/sessions/${id}/versions/${v1.id}`)).body;
      expect(forErik.data.fields.map((f: Json) => f.id)).toEqual(["f-open"]);
      expect(forErik.data.items[0].fieldValues).toEqual({ "f-open": "Saal alt" });
      expect(forErik.hiddenFieldCount).toBe(2); // f-secret (then and now), f-erik (restricted then, deleted now)
      expect(JSON.stringify(forErik)).not.toMatch(/GEHEIM|erik-damals|Regie|Für Erik/);
      const forTina = (await tina.client.get(`/api/sessions/${id}/versions/${v1.id}`)).body;
      expect(forTina.data.items[0].fieldValues).toEqual({ "f-open": "Saal alt", "f-secret": "GEHEIM-1" });
      const forOlga = (await olga.client.get(`/api/sessions/${id}/versions/${v1.id}`)).body;
      expect(forOlga.hiddenFieldCount).toBe(0);
      expect(forOlga.data.items[0].fieldValues["f-erik"]).toBe("erik-damals");

      const compare = (await erik.client.get(`/api/sessions/${id}/versions/${v1.id}/compare`)).body;
      expect(compare.restore).toEqual({ allowed: true, reason: null });
      expect(compare.changes).toEqual([
        { type: "item.title", itemId: "a", from: "Neu", to: "Alt" },
        { type: "item.field", itemId: "a", title: "Alt", field: "Raum", change: "changed" },
      ]);
      expect(compare.changeCount).toBe(2);
      const ownerCompare = (await olga.client.get(`/api/sessions/${id}/versions/${v1.id}/compare`)).body;
      expect(ownerCompare.changes.map((c: Json) => c.type)).toEqual(["item.title", "item.field", "item.field", "item.field", "field.added"]);

      const erikLog = JSON.stringify(await activity(erik, id));
      expect(erikLog).not.toMatch(/Regie|Für Erik|GEHEIM/);
      const tinaLog = allChanges(await activity(tina, id));
      expect(tinaLog.some((c: Json) => c.type === "item.field" && c.field === "Regie")).toBe(true);
      // f-erik was restricted and is deleted now: nobody but the owner sees its records any more.
      expect(JSON.stringify(tinaLog)).not.toContain("Für Erik");
      expect(JSON.stringify(await activity(olga, id))).toContain("Für Erik");

      // Restricted after the version: the old open value is hidden too (strictest of then and now).
      await edit(olga, id, (d) => {
        d.fields[0].visibleTo = { teamIds: ["t1"] };
      });
      const later = (await erik.client.get(`/api/sessions/${id}/versions/${v1.id}`)).body;
      expect(later.data).not.toHaveProperty("fields");
      expect(later.data.items[0]).not.toHaveProperty("fieldValues");
      await edit(olga, id, (d) => {
        delete d.fields[0].visibleTo;
      });
    });

    it("restores as an editor outside the audience without touching hidden fields", async () => {
      const count = () => Number(server.sql("SELECT COUNT(*) AS n FROM session_versions WHERE session_id = ?", id).rows[0].n);
      const res = await erik.client.post(`/api/sessions/${id}/versions/${v1.id}/restore`, { commitId: "erik-restore" });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.skippedFields).toBe(1); // „Für Erik“: restricted, Erik saw it then, deleted now
      expect(JSON.stringify(res.body)).not.toMatch(/GEHEIM/);
      const full = (await get(olga, id)).data;
      expect(full.items[0].title).toBe("Alt");
      expect(full.items[0].fieldValues).toEqual({ "f-open": "Saal alt", "f-secret": "GEHEIM-2" });
      expect(full.fields.map((f: Json) => [f.id, f.visibleTo ?? null])).toEqual([
        ["f-open", null],
        ["f-secret", { teamIds: ["t1"] }],
      ]);

      // Widening: a version in which Erik was in team Technik would let him read „Regie“.
      await edit(olga, id, (d) => {
        d.persons[1].teamId = "t1";
      });
      const v2 = await capture(olga, id, { name: "Erik in Technik" });
      await edit(olga, id, (d) => {
        delete d.persons[1].teamId;
        d.items[0].title = "Danach";
      });
      const compare = (await erik.client.get(`/api/sessions/${id}/versions/${v2.id}/compare`)).body;
      expect(compare.restore).toEqual({ allowed: false, reason: "visibility_owner_only" });
      const versionsBefore = count();
      const sessionBefore = await get(olga, id);
      const denied = await erik.client.post(`/api/sessions/${id}/versions/${v2.id}/restore`, { commitId: "nope" });
      expectError(denied, 403, "visibility_owner_only");
      expect(denied.body.reason).toBe("widened");
      expect(denied.body.message).toContain("nur die Eigentümer*in wiederherstellen");
      expect(count()).toBe(versionsBefore); // nothing persisted, no before-restore version
      expect((await get(olga, id)).version).toBe(sessionBefore.version);
      // The owner may.
      expect((await olga.client.get(`/api/sessions/${id}/versions/${v2.id}/compare`)).body.restore.allowed).toBe(true);
      expect((await olga.client.post(`/api/sessions/${id}/versions/${v2.id}/restore`, {})).status).toBe(200);
      expect((await get(olga, id)).data.persons[1].teamId).toBe("t1");
    });
  });

  it("keeps attachments held by versions through GC; deleting the version releases them", async () => {
    const id = await createSession(olga, workshop("Anhänge", { fields: [{ id: "f-file", name: "Datei", type: "file" }], items: [block("a")] }), [[erik, "edit"]]);
    const upload = await olga.client.upload(`/api/sessions/${id}/attachments`, { name: "programm.pdf", data: PDF("programm") });
    expect(upload.status, JSON.stringify(upload.body)).toBe(201);
    const ref = upload.body.attachment;
    await edit(olga, id, (d) => {
      d.items[0].fieldValues = { "f-file": [ref] };
    });
    const version = await capture(olga, id, { name: "Mit Datei" });
    await edit(olga, id, (d) => {
      delete d.items[0].fieldValues;
    });
    const backdate = () => server.sql("UPDATE attachments SET unreferenced_since = ? WHERE session_id = ?", ago(3600 * 48), id);
    backdate();
    server.cli("gc-attachments");
    let list = (await olga.client.get(`/api/sessions/${id}/attachments`)).body.attachments;
    expect(list).toEqual([expect.objectContaining({ attachmentId: ref.attachmentId, referenced: false, inVersions: true })]);
    expectError(await olga.client.del(`/api/sessions/${id}/attachments/${ref.attachmentId}`), 409, "in_version");
    // The preview can load it through the version (also editors); unknown ids are 404.
    const file = await erik.client.fetchRaw("GET", `/api/sessions/${id}/versions/${version.id}/attachments/${ref.attachmentId}`);
    expect(file.status).toBe(200);
    expect(file.bytes.toString()).toContain("programm");
    expect((await erik.client.fetchRaw("GET", `/api/sessions/${id}/versions/${version.id}/attachments/AAAAAAAAAAAAAAAA`)).status).toBe(404);
    // Restore brings it back into use.
    expect((await olga.client.post(`/api/sessions/${id}/versions/${version.id}/restore`, {})).status).toBe(200);
    list = (await olga.client.get(`/api/sessions/${id}/attachments`)).body.attachments;
    expect(list[0]).toMatchObject({ referenced: true, inVersions: true });
    // Out of the plan again, all versions deleted: GC collects it.
    await edit(olga, id, (d) => {
      delete d.items[0].fieldValues;
    });
    for (const v of (await versions(olga, id)).versions) {
      expect((await olga.client.del(`/api/sessions/${id}/versions/${v.id}`)).status).toBe(200);
    }
    backdate();
    server.cli("gc-attachments");
    expect((await olga.client.get(`/api/sessions/${id}/attachments`)).body.attachments).toEqual([]);
  });

  it("records sharing, links, joining, leaving, transfer and live mode", async () => {
    const id = await createSession(olga, workshop("Teilen", { items: [block("a", { title: "Eröffnung" })] }));
    expect((await olga.client.put(`/api/sessions/${id}/shares/${erik.id}`, { permission: "view" })).status).toBe(200);
    expect((await olga.client.put(`/api/sessions/${id}/shares/${erik.id}`, { permission: "edit" })).status).toBe(200);
    expect((await olga.client.put(`/api/sessions/${id}/shares/${vera.id}`, { permission: "view" })).status).toBe(200);
    expect((await olga.client.del(`/api/sessions/${id}/shares/${vera.id}`)).status).toBe(200);
    // public on → off cancels; agenda on; edit link on
    expect((await olga.client.post(`/api/sessions/${id}/public-link`, { enabled: true })).status).toBe(200);
    expect((await olga.client.post(`/api/sessions/${id}/public-link`, { enabled: false })).status).toBe(200);
    expect((await olga.client.post(`/api/sessions/${id}/agenda-link`, { enabled: true })).status).toBe(200);
    const editLink = await olga.client.post(`/api/sessions/${id}/edit-link`, { enabled: true });
    let page = await activity(olga, id);
    expect(page.entries[0].kind).toBe("share");
    // Sharing lists the account among the persons; removing the share again (Vera, never
    // assigned) removes the person too – both cancel out in the merged entry (wave 6).
    // (view → edit merges into one share.added, appended after the person.)
    expect(page.entries[0].changes).toEqual([
      { type: "person.added", name: "Erik Editor", auto: true },
      { type: "share.added", permission: "edit", name: "Erik Editor" },
      { type: "link.agenda", action: "enabled" },
      { type: "link.edit", action: "enabled" },
    ]);
    // Joining via the edit link, leaving, transfer
    expect((await tina.client.post(`/api/join/${editLink.body.editToken}`)).status).toBe(200);
    expect((await tina.client.post(`/api/join/${editLink.body.editToken}`)).status).toBe(200); // already in: no second entry
    expect((await tina.client.del(`/api/sessions/${id}/shares/me`)).status).toBe(200);
    expect((await olga.client.post(`/api/sessions/${id}/transfer`, { userId: erik.id })).status).toBe(200);
    page = await activity(erik, id);
    expect(page.entries.slice(0, 3).map((e: Json) => [e.actor.user.name, e.changes])).toEqual([
      ["Olga Owner", [{ type: "owner.transferred", name: "Erik Editor" }]],
      ["Tina Technik", [{ type: "share.left" }, { type: "person.removed", name: "Tina Technik", auto: true }]],
      ["Tina Technik", [{ type: "share.joined" }, { type: "person.added", name: "Tina Technik", auto: true }]],
    ]);
    // Live: start and stop are derived, other actions come from the optional hint.
    const live = `/api/sessions/${id}/live`;
    const run = (extra: Json = {}) => ({ v: 1, runId: "run-1", dayId: "d1", endedAt: null, ...extra });
    expectError(await erik.client.put(live, { state: run(), baseVersion: 0, event: { type: "explode" } }), 422, "validation");
    expect((await erik.client.put(live, { state: run(), baseVersion: 0 })).status).toBe(200);
    expect((await erik.client.put(live, { state: run({ anchor: 1 }), baseVersion: 1, event: { type: "jump", itemId: "a" } })).status).toBe(200);
    expect((await erik.client.put(live, { state: run({ extendMs: 300000 }), baseVersion: 2, event: { type: "extend", ms: 300000 } })).status).toBe(200);
    expect((await erik.client.put(live, { state: run({ endedAt: 5 }), baseVersion: 3 })).status).toBe(200);
    const liveEntry = (await activity(erik, id)).entries[0];
    expect(liveEntry).toMatchObject({ kind: "live", actor: { user: { id: erik.id } } });
    expect(liveEntry.changes).toEqual([
      { type: "live.started" },
      { type: "live.step", how: "jump", itemId: "a", title: "Eröffnung" },
      { type: "live.extended", ms: 300000 },
      { type: "live.stopped" },
    ]);
  });

  it("pages through the activity log with before and nextBefore", async () => {
    const id = await createSession(olga, workshop("Viele", { items: [block("a")] }));
    for (let i = 0; i < 34; i++) {
      server.sql("DELETE FROM rate_limits");
      await capture(olga, id, { name: `V${i}` });
    }
    const first = await activity(olga, id, "?limit=30");
    expect(first.entries).toHaveLength(30);
    expect(first.hasMore).toBe(true);
    expect(first.nextBefore).toBe(first.entries[29].id);
    const second = await activity(olga, id, `?limit=30&before=${first.nextBefore}`);
    expect(second.entries).toHaveLength(5); // 4 captures + session.created
    expect(second.hasMore).toBe(false);
    expect(second).not.toHaveProperty("actors");
    const ids = [...first.entries, ...second.entries].map((e: Json) => e.id);
    expect(new Set(ids).size).toBe(35);
    expect([...ids].sort((a, b) => b - a)).toEqual(ids);
  });

  it("limits manual versions to 50 and keeps history bounded (thinning, retention, CLI and opportunistic cleanup)", async () => {
    const id = await createSession(olga, workshop("Grenzen", { items: [block("a")] }), [[erik, "edit"]]);
    for (let i = 0; i < 50; i++) {
      if (i % 15 === 0) server.sql("DELETE FROM rate_limits");
      await capture(olga, id);
    }
    server.sql("DELETE FROM rate_limits");
    const full = await olga.client.post(`/api/sessions/${id}/versions`, {});
    expectError(full, 409, "version_limit");
    expect(full.body.message).toContain("50 festgehaltene Versionen");
    // An automatic version still works; keeping it would exceed the limit.
    await edit(olga, id, (d) => {
      d.items[0].duration = 98;
    });
    newDay(id);
    await edit(olga, id, (d) => {
      d.items[0].duration = 99;
    });
    const auto = (await versions(olga, id)).versions[0];
    expect(auto.kind).toBe("auto");
    expectError(await erik.client.patch(`/api/sessions/${id}/versions/${auto.id}`, { keep: true }), 409, "version_limit");

    // Thinning: automatic versions older than 90 days, at most one per ISO week; manual ones stay.
    const copyAs = (kind: string, createdAt: string) =>
      server.sql(
        `INSERT INTO session_versions (session_id, kind, name, session_version, title, item_count, total_duration, day_count, plan_date,
           data_encoding, data_blob, data_hash, data_bytes, stored_bytes, has_restrictions, content_at, created_at, created_by, via, app_kind, app_name, restored_from)
         SELECT session_id, ?, name, session_version, title, item_count, total_duration, day_count, plan_date, data_encoding, data_blob,
           data_hash, data_bytes, stored_bytes, has_restrictions, content_at, ?, created_by, via, app_kind, app_name, restored_from
         FROM session_versions WHERE id = ?`,
        kind, createdAt, auto.id,
      );
    // 2026-06-01 is a Monday; three automatic versions that week, two the week after, one before_restore and one old manual.
    copyAs("auto", "2026-06-01T08:00:00Z");
    copyAs("before_ai", "2026-06-02T08:00:00Z");
    copyAs("auto", "2026-06-03T08:00:00Z");
    copyAs("auto", "2026-06-08T08:00:00Z");
    copyAs("auto", "2026-06-09T08:00:00Z");
    copyAs("before_restore", "2026-06-02T09:00:00Z");
    server.sql("UPDATE session_versions SET created_at = '2026-06-04T08:00:00Z' WHERE id = (SELECT MIN(id) FROM (SELECT id FROM session_versions WHERE session_id = ? AND kind = 'manual') t)", id);
    // Activity older than the retention (365 days) goes too.
    server.sql("UPDATE session_activity SET updated_at = '2020-01-01T00:00:00Z', created_at = '2020-01-01T00:00:00Z' WHERE session_id = ? AND kind = 'session'", id);
    const out = server.cli("history-cleanup");
    expect(out).toContain("1 Aktivitätseinträge");
    expect(out).toContain("3 automatische Versionen");
    const old = server.sql("SELECT kind, created_at FROM session_versions WHERE session_id = ? AND created_at < '2026-07-01' ORDER BY created_at", id).rows;
    expect(old).toEqual([
      { kind: "before_restore", created_at: "2026-06-02T09:00:00Z" },
      { kind: "auto", created_at: "2026-06-03T08:00:00Z" },
      { kind: "manual", created_at: "2026-06-04T08:00:00Z" },
      { kind: "auto", created_at: "2026-06-09T08:00:00Z" },
    ]);
    expect((await activity(olga, id)).entries.some((e: Json) => e.kind === "session")).toBe(false);
  });

  it("enforces the storage quota and cleans up opportunistically (no cron needed)", async () => {
    const small = await startServer({ SP_VERSIONS_SESSION_QUOTA: "2K", SP_DEV_HISTORY_CLEANUP_EVERY_WRITE: "1", SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
    try {
      const a = new Client(small);
      expect(a.adopt(await a.post("/api/auth/setup", ADMIN)).status).toBe(200);
      // Hardly compressible titles: one version needs more than half of the 2 KB quota.
      const items = Array.from({ length: 40 }, (_, i) => block(`b${i}`, { title: randomBytes(20).toString("hex") }));
      const created = await a.post("/api/sessions", { data: workshop("Quota", { items }) });
      const id = created.body.session.id;
      const first = await a.post(`/api/sessions/${id}/versions`, {});
      expect(first.status, JSON.stringify(first.body)).toBe(201);
      const second = await a.post(`/api/sessions/${id}/versions`, {});
      expectError(second, 409, "version_quota");
      // Backdated activity disappears on the next write (cleanup runs with every write in this test setup).
      small.sql("UPDATE session_activity SET updated_at = '2020-01-01T00:00:00Z' WHERE session_id = ?", id);
      const current = (await a.get(`/api/sessions/${id}`)).body.session;
      current.data.items[0].duration = 1;
      expect((await a.put(`/api/sessions/${id}`, { data: current.data, baseVersion: current.version })).status).toBe(200);
      const left = small.sql("SELECT updated_at FROM session_activity WHERE session_id = ?", id).rows;
      expect(left.every((r: Json) => r.updated_at > "2020-01-01T00:00:00Z")).toBe(true);
      // An automatic version that does not fit is skipped; the save still succeeds.
      expect(Number(small.sql("SELECT COUNT(*) AS n FROM session_versions WHERE session_id = ?", id).rows[0].n)).toBe(1);
    } finally {
      await small.stop();
    }
  });

  it("never cancels across someone else's change: reverting or deleting another person's work stays visible", async () => {
    const id = await createSession(olga, workshop("Fremde Arbeit", { items: [block("a", { title: "Antrag", duration: 10 })] }), [[erik, "edit"]]);
    closeWindow(id);
    // 10 → 15 (Erik), 15 → 45 (Olga), 45 → 10 (Erik): Erik's revert of Olga's change is listed, not cancelled.
    await edit(erik, id, (d) => {
      d.items[0].duration = 15;
    });
    await edit(olga, id, (d) => {
      d.items[0].duration = 45;
    });
    await edit(erik, id, (d) => {
      d.items[0].duration = 10;
    });
    let page = await activity(olga, id);
    expect(page.entries.slice(0, 3).map((e: Json) => [e.actor.user.name, e.changes.map((c: Json) => `${c.type} ${c.from}→${c.to}`)])).toEqual([
      ["Erik Editor", ["item.duration 45→10"]],
      ["Olga Owner", ["item.duration 15→45"]],
      ["Erik Editor", ["item.duration 10→15"]],
    ]);
    // Erik adds x, Olga works on it, Erik deletes it: the deletion is logged.
    closeWindow(id);
    await edit(erik, id, (d) => {
      d.items.push(block("x", { title: "Neu" }));
    });
    await edit(olga, id, (d) => {
      d.items[1].title = "Olgas Antrag";
      d.items[1].duration = 90;
    });
    await edit(erik, id, (d) => {
      d.items = d.items.filter((i: Json) => i.id !== "x");
    });
    page = await activity(olga, id);
    expect(page.entries[0]).toMatchObject({ actor: { user: { id: erik.id } }, changes: [{ type: "item.removed", itemId: "x", title: "Olgas Antrag" }] });
    expect(page.entries[2]).toMatchObject({ actor: { user: { id: erik.id } }, changes: [{ type: "item.added", itemId: "x" }] });
    // Different properties of the same block still merge per person (others may edit in between).
    closeWindow(id);
    await edit(erik, id, (d) => {
      d.items[0].title = "Antrag A1";
    });
    await edit(olga, id, (d) => {
      d.items[0].notes = "Olga";
    });
    await edit(erik, id, (d) => {
      d.items[0].duration = 20;
    });
    page = await activity(olga, id);
    expect(page.entries[0].actor.user.id).toBe(olga.id);
    expect(page.entries[1].changes.map((c: Json) => c.type)).toEqual(["item.title", "item.duration"]);
  });

  it("drag and undo, room change and undo leave no phantom entry", async () => {
    const original = workshop("Ziehen", {
      items: [block("a"), block("b"), block("c"), block("g", { type: "group", title: "Gruppe", children: [block("x")] }),
        { id: "br", type: "breakout", title: "Räume", duration: 30, lanes: 3, notes: "", children: [block("r", { laneIndex: 0 })] }],
    });
    const id = await createSession(olga, original);
    closeWindow(id);
    const variants: Array<(d: Json) => void> = [
      (d) => {
        d.items = [d.items[1], d.items[2], d.items[0], d.items[3], d.items[4]];
      },
      (d) => {
        d.items[4].children[0].laneIndex = 2;
      },
      (d) => {
        d.items.push(d.items[3].children.pop());
      },
      (d) => {
        const x = d.items[3].children.pop();
        d.items[4].children.push({ ...x, laneIndex: 1 });
      },
    ];
    for (const change of variants) {
      const before = (await get(olga, id)).data;
      await edit(olga, id, change);
      await save(olga, id, before); // Undo
    }
    const page = await activity(olga, id);
    expect(page.entries.filter((e: Json) => e.kind === "edit")).toEqual([]);
  });

  it("keeps a restore undoable: a reused or kept version cannot be deleted by editors", async () => {
    const id = await createSession(olga, workshop("Netz", { items: [block("a", { title: "Start" })] }), [[erik, "edit"], [tina, "edit"]]);
    const v0 = await capture(olga, id, { name: "V0" });
    await edit(tina, id, (d) => {
      d.items[0].title = "Tinas Stand";
    });
    const tinas = await capture(tina, id, { name: "Tinas Version" });
    const restored = await erik.client.post(`/api/sessions/${id}/versions/${v0.id}/restore`, {});
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(restored.body.beforeRestore).toMatchObject({ kind: "before_restore", can: { delete: false } });
    expect((await tina.client.del(`/api/sessions/${id}/versions/${tinas.id}`)).status).toBe(200);
    const undo = await erik.client.post(`/api/sessions/${id}/versions/${restored.body.beforeRestore.id}/restore`, {});
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect(undo.body.session.data.items[0].title).toBe("Tinas Stand");
    // Keep, then delete: still owner-only (before_restore and auto alike).
    const before = restored.body.beforeRestore.id;
    expect((await erik.client.patch(`/api/sessions/${id}/versions/${before}`, { keep: true })).status).toBe(200);
    expectError(await erik.client.del(`/api/sessions/${id}/versions/${before}`), 403, "forbidden");
    expect((await olga.client.del(`/api/sessions/${id}/versions/${before}`)).status).toBe(200);
  });

  it("limits flooding the activity log: rate limits, merged renames, per-person budget, fair eviction", async () => {
    const id = await createSession(olga, workshop("Flut", { items: [block("a", { title: "Begrüßung" })] }), [[erik, "edit"], [tina, "edit"]]);
    await edit(erik, id, (d) => {
      d.items[0].title = "VANDALISMUS";
    });
    const version = await capture(erik, id, { name: "n0" });
    // Renaming the same version again and again is one entry (first „from“, last „to“).
    for (const name of ["n1", "n2", "n3"]) {
      expect((await erik.client.patch(`/api/sessions/${id}/versions/${version.id}`, { name })).status).toBe(200);
    }
    let renames = allChanges(await activity(olga, id)).filter((c: Json) => c.type === "version.renamed");
    expect(renames).toEqual([{ type: "version.renamed", version: expect.objectContaining({ id: version.id, name: "n3" }), from: "n0", to: "n3" }]);
    // Renaming back cancels; a rename by someone else in between is kept apart.
    expect((await erik.client.patch(`/api/sessions/${id}/versions/${version.id}`, { name: "n0" })).status).toBe(200);
    expect(allChanges(await activity(olga, id)).filter((c: Json) => c.type === "version.renamed")).toEqual([]);
    expect((await erik.client.patch(`/api/sessions/${id}/versions/${version.id}`, { name: "e1" })).status).toBe(200);
    expect((await olga.client.patch(`/api/sessions/${id}/versions/${version.id}`, { name: "o1" })).status).toBe(200);
    expect((await erik.client.patch(`/api/sessions/${id}/versions/${version.id}`, { name: "e2" })).status).toBe(200);
    renames = allChanges(await activity(olga, id)).filter((c: Json) => c.type === "version.renamed");
    expect(renames.map((c: Json) => `${c.from}→${c.to}`)).toEqual(["o1→e2", "e1→o1", "n0→e1"]);
    // Renaming, keeping and deleting versions is rate limited.
    server.sql("DELETE FROM rate_limits");
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      statuses.push((await erik.client.patch(`/api/sessions/${id}/versions/${version.id}`, { name: `r${i % 2}` })).status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
    // Joining through the edit link is rate limited too (leave + join writes entries).
    const link = (await olga.client.post(`/api/sessions/${id}/edit-link`, { enabled: true })).body.editToken;
    server.sql("DELETE FROM rate_limits");
    for (let i = 0; i < 30; i++) {
      expect((await vera.client.post(`/api/join/${link}`)).status).toBe(200);
    }
    expectError(await vera.client.post(`/api/join/${link}`), 429, "rate_limited");
    expect((await olga.client.post(`/api/sessions/${id}/edit-link`, { enabled: false })).status).toBe(200);
    expect((await olga.client.del(`/api/sessions/${id}/shares/${vera.id}`)).status).toBe(200);

    // More than 60 new entries per person and hour are appended to the newest one instead.
    // Many rows in one statement (SQLite and MySQL): 0–9999 from four digit tables.
    const digit = `(SELECT 0 AS d ${Array.from({ length: 9 }, (_, i) => `UNION ALL SELECT ${i + 1}`).join(" ")})`;
    const fill = (actorId: number, count: number, createdAt: string) =>
      server.sql(
        `INSERT INTO session_activity (session_id, kind, actor_id, actor_key, via, changes_json, change_count, mergeable, created_at, updated_at)
         SELECT ?, 'version', ?, ?, 'web', '{"r":[{"type":"share.left"}],"m":{}}', 1, 0, ?, ?
         FROM ${digit} a, ${digit} b, ${digit} c, ${digit} e WHERE a.d + 10 * b.d + 100 * c.d + 1000 * e.d < ${count}`,
        id, actorId, `u:${actorId}`, createdAt, createdAt,
      );
    const rows = () => Number(server.sql("SELECT COUNT(*) AS n FROM session_activity WHERE session_id = ?", id).rows[0].n);
    fill(erik.id, 60, ago(60));
    const beforeBudget = rows();
    server.sql("DELETE FROM rate_limits");
    await capture(erik, id, { name: "über dem Budget" });
    expect(rows()).toBe(beforeBudget);
    const newest = server.sql("SELECT changes_json FROM session_activity WHERE session_id = ? AND actor_id = ? ORDER BY id DESC LIMIT 1", id, erik.id).rows[0];
    expect(newest.changes_json).toContain("über dem Budget");

    // At 5000 entries, the person with the most entries loses their oldest ones – never Olga's.
    server.sql("DELETE FROM session_activity WHERE session_id = ? AND actor_id = ? AND created_at >= ?", id, erik.id, ago(3600));
    const olgaBefore = server.sql("SELECT id FROM session_activity WHERE session_id = ? AND actor_id = ? ORDER BY id", id, olga.id).rows.map((r: Json) => r.id);
    expect(olgaBefore.length).toBeGreaterThan(0);
    fill(erik.id, 5000 - rows() - 1, ago(86400 * 30));
    fill(tina.id, 1, ago(86400 * 60));
    expect(rows()).toBe(5000);
    server.sql("DELETE FROM rate_limits");
    await capture(erik, id, { name: "Flut 1" });
    await capture(tina, id, { name: "Tina" });
    expect(rows()).toBe(5000);
    const olgaAfter = server.sql("SELECT id FROM session_activity WHERE session_id = ? AND actor_id = ? ORDER BY id", id, olga.id).rows.map((r: Json) => r.id);
    expect(olgaAfter).toEqual(olgaBefore);
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM session_activity WHERE session_id = ? AND actor_id = ?", id, tina.id).rows[0].n)).toBe(2);
  });

  it("hides version sizes from editors when restricted fields are involved", async () => {
    const data = workshop("Größen", {
      persons: [{ id: "p-olga", name: "Olga", color: "#111111", userId: olga.id }],
      fields: [{ id: "f-sec", name: "Geheim", type: "longtext", visibleTo: { personIds: ["p-olga"] } }],
      items: [block("a", { fieldValues: { "f-sec": "SECRET-1" } })],
    });
    const id = await createSession(olga, data, [[erik, "edit"]]);
    const probe = await capture(erik, id, { name: "Probe" });
    expect(probe.sizeBytes).toBeNull();
    const listed = await versions(erik, id);
    expect(listed.versions[0].sizeBytes).toBeNull();
    expect(listed.usage.storedBytes).toBeNull();
    expect((await erik.client.get(`/api/sessions/${id}/versions/${probe.id}`)).body.version.sizeBytes).toBeNull();
    const own = await versions(olga, id);
    expect(own.versions[0].sizeBytes).toBeGreaterThan(0);
    expect(own.usage.storedBytes).toBeGreaterThan(0);
    // Without restrictions anywhere, editors see sizes.
    const open = await createSession(olga, workshop("Offen", { items: [block("a")] }), [[erik, "edit"]]);
    const openVersion = await capture(erik, open);
    expect(openVersion.sizeBytes).toBeGreaterThan(0);
    expect((await versions(erik, open)).usage.storedBytes).toBeGreaterThan(0);
  });

  it("lets many people join through the edit link at the same time (no deadlock on MySQL)", async () => {
    const id = await createSession(olga, workshop("Beitreten", { items: [block("a")] }));
    const token = (await olga.client.post(`/api/sessions/${id}/edit-link`, { enabled: true })).body.editToken;
    const people: Client[] = [];
    for (let i = 0; i < 10; i++) {
      const res = await admin.post("/api/admin/users", { name: `Gast ${i}`, email: `gast${i}@example.org`, role: "user", password: PW });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const client = new Client(server);
      expect((await client.login(`gast${i}@example.org`, PW)).status).toBe(200);
      people.push(client);
    }
    for (const batch of [people.slice(0, 5), people.slice(5)]) {
      const results = await Promise.all(batch.map((client) => client.post(`/api/join/${token}`)));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    }
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM session_shares WHERE session_id = ?", id).rows[0].n)).toBe(10);
    expect(allChanges(await activity(olga, id)).filter((c: Json) => c.type === "share.joined")).toHaveLength(10);
  });

  it("anonymises a deleted person and cascades with the session", async () => {
    const id = await createSession(olga, workshop("Löschen", { items: [block("a")] }), [[uwe, "edit"]]);
    await edit(uwe, id, (d) => {
      d.items[0].duration = 33;
    });
    await capture(uwe, id, { name: "Von Uwe" });
    const uwesOwn = await createSession(uwe, workshop("Uwes Session", { items: [block("u")] }));
    expect((await admin.del(`/api/admin/users/${uwe.id}`)).status).toBe(200);
    const page = await activity(olga, id);
    const uweEntries = page.entries.filter((e: Json) => e.actor.key === "deleted");
    expect(uweEntries.length).toBeGreaterThan(0);
    expect(uweEntries.every((e: Json) => e.actor.user === null)).toBe(true);
    expect(page.actors.map((a: Json) => a.key)).toContain("deleted");
    expect((await activity(olga, id, "?actor=deleted")).entries.length).toBe(uweEntries.length);
    const kept = (await versions(olga, id)).versions.find((v: Json) => v.name === "Von Uwe");
    expect(kept).toMatchObject({ createdBy: null, can: { delete: true } });
    // Uwe's own session went to the admin, with a log entry.
    const adminAccount = { client: admin } as Account;
    const transferred = await activity(adminAccount, uwesOwn);
    expect(transferred.entries[1]).toMatchObject({ kind: "share", actor: { via: "system", user: { name: "Ada Admin" } }, changes: [{ type: "owner.transferred", name: "Ada Admin", reason: "user_deleted" }] });
    // … and Uwe's own person, assigned nowhere, left the persons (wave 6, member_persons.php).
    expect(transferred.entries[0]).toMatchObject({ kind: "share", actor: { via: "system", user: { name: "Ada Admin" } }, changes: [{ type: "person.removed", name: "Uwe Unbeteiligt", auto: true }] });
    expect((await get(adminAccount, uwesOwn)).data.persons).toEqual([]);
    expect((await get(olga, id)).data.persons.map((p: Json) => p.name)).toEqual(["Olga Owner"]);
    // Deleting the session removes versions, held attachment references and activity.
    expect((await olga.client.del(`/api/sessions/${id}`)).status).toBe(200);
    for (const table of ["session_versions", "session_version_attachments", "session_activity"]) {
      expect(Number(server.sql(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ?`, id).rows[0].n), table).toBe(0);
    }
  });
});
