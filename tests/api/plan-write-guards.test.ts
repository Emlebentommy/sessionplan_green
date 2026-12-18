import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, bearer, rawRequest, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * Write guards around the wave 6 data format upgrade (api/_lib/plan_upgrade.php):
 * - old `item.material` from a non-owner never lands in a field hidden from them
 *   (REST PUT, MCP update_session): it goes into a new, visible field „Material“;
 * - at most 20 own fields on every REST and MCP write, for owners too, checked
 *   before the upgrade (the upgrade's id search stays cheap);
 * - text values at most 100 000 characters on REST for new or changed values;
 *   stored, unchanged longer values stay writable over REST and MCP.
 * Tests in the describe block build on each other and run in order.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };

type Account = { id: number; client: Client; pat: string };

function block(id: string, extra: Json = {}): Json {
  return { id, type: "block", title: id, duration: 10, notes: "", blockTypeId: null, ...extra };
}

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
}

describe("plan write guards", () => {
  let server: TestServer;
  let admin: Client;
  let olga: Account; // owner
  let bea: Account; // editor, outside the audience of the restricted field
  let sessionId: string;
  let rpcId = 0;

  async function createUser(key: string, name: string): Promise<Account> {
    const res = await admin.post("/api/admin/users", { name, email: `${key}@example.org`, role: "user", password: PW });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = new Client(server);
    expect((await client.login(`${key}@example.org`, PW)).status).toBe(200);
    const token = await client.post("/api/me/mcp/tokens", { name: "Test", scopes: ["sessions:read", "sessions:write"], expiresInDays: 30 });
    expect(token.status, JSON.stringify(token.body)).toBe(201);
    return { id: res.body.user.id, client, pat: token.body.secret };
  }

  const detail = async (account: Account, id = sessionId) => {
    const res = await account.client.get(`/api/sessions/${id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.session as Json;
  };

  async function tool(account: Account, name: string, args: Json): Promise<Json> {
    const res = await rawRequest(server, "POST", "/api/mcp", {
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
        ...bearer(account.pat),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    });
    expect(res.status, res.text).toBe(200);
    return res.body.result;
  }

  beforeAll(async () => {
    server = await startServer();
    admin = new Client(server);
    expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
    olga = await createUser("olga", "Olga Owner");
    bea = await createUser("bea", "Bea Editor");
    // A restricted text field whose id happens to be the target id of old material.
    const created = await olga.client.post("/api/sessions", {
      data: workshop("Vertraulich", {
        persons: [{ id: "px", name: "Xaver", color: "#1d4ed8" }],
        fields: [{ id: "material-field", name: "Vertraulich", type: "longtext", visibleTo: { personIds: ["px"] } }],
        items: [block("a", { fieldValues: { "material-field": "SECRET" } }), block("b")],
      }),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    sessionId = created.body.session.id;
    expect((await olga.client.put(`/api/sessions/${sessionId}/shares/${bea.id}`, { permission: "edit" })).status).toBe(200);
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("REST: an editor's old item.material never lands in a field hidden from them", async () => {
    const forBea = await detail(bea);
    expect(forBea.data.fields ?? []).toEqual([]);
    expect(forBea.hiddenFieldCount).toBe(1);
    forBea.data.items[0].material = "INJECTED BY EDITOR";
    forBea.data.items[1].material = "planted";
    const saved = await bea.client.put(`/api/sessions/${sessionId}`, { data: forBea.data, baseVersion: forBea.version });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const full = (await detail(olga)).data;
    expect(full.fields).toEqual([
      { id: "material-field", name: "Vertraulich", type: "longtext", visibleTo: { personIds: ["px"] } },
      { id: "material-field-2", name: "Material", type: "longtext", width: "half" },
    ]);
    expect(full.items[0].fieldValues).toEqual({ "material-field": "SECRET", "material-field-2": "INJECTED BY EDITOR" });
    expect(full.items[1].fieldValues).toEqual({ "material-field-2": "planted" });
    // Bea sees what she wrote, nothing else.
    const again = await detail(bea);
    expect(again.data.fields.map((f: Json) => f.id)).toEqual(["material-field-2"]);
    expect(again.data.items[0].fieldValues).toEqual({ "material-field-2": "INJECTED BY EDITOR" });
  });

  it("MCP: update_session by an editor skips the hidden field and does not mention it", async () => {
    const current = await tool(bea, "get_session", { session: sessionId });
    expect(current.isError).toBe(false);
    const data = current.structuredContent.data;
    data.items[1].material = "via MCP";
    const result = await tool(bea, "update_session", { sessionId, baseVersion: current.structuredContent.version, data });
    expect(result.isError, JSON.stringify(result.content)).toBe(false);
    const warnings = (result.structuredContent.warnings as string[]).join("\n");
    expect(warnings).toContain('"material-field-2"');
    expect(warnings).not.toMatch(/visibleTo was missing/);
    expect(warnings).not.toMatch(/"material-field"[^-]/);
    const full = (await detail(olga)).data;
    expect(full.items[0].fieldValues["material-field"]).toBe("SECRET");
    expect(full.items[1].fieldValues).toEqual({ "material-field-2": "planted\n\nvia MCP" });
  });

  it("allows at most 20 own fields on every REST and MCP write, also for the owner, before the upgrade", async () => {
    const fields = (n: number, type = "longtext") =>
      Array.from({ length: n }, (_, i) => ({ id: i === 0 ? "material-field" : `material-field-${i + 1}`, name: `F${i}`, type }));
    const tooMany = await olga.client.post("/api/sessions", { data: workshop("Viele", { fields: fields(21), items: [] }) });
    expectError(tooMany, 422, "validation");
    expect(tooMany.body.reason).toBe("field_limit");
    // A crafted plan with 20 000 link fields and old material is refused at once (no quadratic id search).
    const start = Date.now();
    const crafted = await olga.client.post("/api/sessions", {
      data: workshop("Viele", { fields: fields(20_000, "link"), items: [block("a", { material: "x" })] }),
    });
    expectError(crafted, 422, "validation");
    expect(Date.now() - start).toBeLessThan(3000);
    const twenty = await olga.client.post("/api/sessions", { data: workshop("Zwanzig", { fields: fields(20), items: [] }) });
    expect(twenty.status, JSON.stringify(twenty.body)).toBe(201);

    // PUT by the owner.
    const own = await detail(olga, twenty.body.session.id);
    own.data.fields.push({ id: "f21", name: "F21", type: "longtext" });
    const put = await olga.client.put(`/api/sessions/${own.id}`, { data: own.data, baseVersion: own.version });
    expectError(put, 422, "validation");
    expect(put.body.reason).toBe("field_limit");

    // MCP create and update.
    const created = await tool(olga, "create_session", { data: workshop("KI", { fields: fields(21), items: [] }) });
    expect(created.isError).toBe(true);
    expect(created.content[0].text).toMatch(/at most 20/);
    const mcpOwn = await tool(olga, "get_session", { session: own.id });
    mcpOwn.structuredContent.data.fields.push({ id: "f21", name: "F21", type: "longtext" });
    const updated = await tool(olga, "update_session", { sessionId: own.id, baseVersion: mcpOwn.structuredContent.version, data: mcpOwn.structuredContent.data });
    expect(updated.isError).toBe(true);
    expect(updated.content[0].text).toMatch(/at most 20/);
  });

  it("refuses new or changed texts above 100 000 characters on REST and keeps stored unchanged ones writable", async () => {
    const long = "ä".repeat(100_001);
    const tooLong = await olga.client.post("/api/sessions", {
      data: workshop("Lang", { fields: [{ id: "f1", name: "Text", type: "longtext" }], items: [block("a", { fieldValues: { f1: long } })] }),
    });
    expectError(tooLong, 422, "validation");
    expect(tooLong.body.reason).toBe("text_too_long");
    // Old material moves into a text field and counts as new text too.
    const material = await olga.client.post("/api/sessions", { data: workshop("Lang", { items: [block("a", { material: long })] }) });
    expect(material.body.reason).toBe("text_too_long");
    // Exactly 100 000 characters (code points, not bytes) is fine.
    const created = await olga.client.post("/api/sessions", {
      data: workshop("Grenze", { fields: [{ id: "f1", name: "Text", type: "longtext" }], items: [block("a", { fieldValues: { f1: "🎤".repeat(100_000) } })] }),
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.session.id;

    // A value stored before the limit (wave 5 took up to 2 MB per plan): unchanged, it stays writable.
    const stored = workshop("Alt", {
      fields: [{ id: "f1", name: "Text", type: "longtext" }],
      items: [block("a", { fieldValues: { f1: "x".repeat(100_010) } })],
    });
    stored.persons = (await detail(olga, id)).data.persons;
    server.sql("UPDATE sessions SET data_json = ? WHERE id = ?", JSON.stringify(stored), id);
    const current = await detail(olga, id);
    current.data.workshop.title = "Neu";
    const kept = await olga.client.put(`/api/sessions/${id}`, { data: current.data, baseVersion: current.version });
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    current.data.items[0].fieldValues.f1 += "y";
    const changed = await olga.client.put(`/api/sessions/${id}`, { data: current.data, baseVersion: kept.body.version });
    expectError(changed, 422, "validation");
    expect(changed.body.reason).toBe("text_too_long");

    // MCP tolerates the stored value too (the AI can still edit this session).
    const viaMcp = await tool(olga, "get_session", { session: id });
    viaMcp.structuredContent.data.workshop.title = "Per KI";
    const ok = await tool(olga, "update_session", { sessionId: id, baseVersion: viaMcp.structuredContent.version, data: viaMcp.structuredContent.data });
    expect(ok.isError, JSON.stringify(ok.content)).toBe(false);
    expect((await detail(olga, id)).data.items[0].fieldValues.f1).toHaveLength(100_010);
    viaMcp.structuredContent.data.items[0].fieldValues.f1 += "z";
    const refused = await tool(olga, "update_session", { sessionId: id, baseVersion: ok.structuredContent.version, data: viaMcp.structuredContent.data });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/at most 100000 characters/);
  });
});
