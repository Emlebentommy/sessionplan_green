import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, accountPerson, bearer, rawRequest, repoRoot, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * Field visibility (docs/API.md „Sichtbarkeit eigener Felder“,
 * api/_lib/field_visibility.php): restricted fields (`fields[].visibleTo`)
 * reach only the owner and the accounts linked to the listed persons/teams –
 * on every read path (detail, 409, rename, duplicate, attachmentsFrom,
 * attachments, public link, agenda link, MCP). Non-owner writes are merged
 * back (hidden fields and values survive) and only the owner may change who
 * can read a restricted field (403 visibility_owner_only).
 * Tests within the describe block build on each other and run in order.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const OWNER_ONLY = "Nur die Eigentümer*in kann ändern, wer eingeschränkte Felder sieht.";
const SECRET_PDF = Buffer.from("%PDF-1.4\n% GEHEIM\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const PUBLIC_PDF = Buffer.from("%PDF-1.4\n% offen\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

type Account = { id: number; email: string; client: Client; pat?: string };

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
  expect(typeof res.body.message).toBe("string");
}

function block(id: string, extra: Json = {}): Json {
  return { id, type: "block", title: id, duration: 10, notes: "", blockTypeId: null, ...extra };
}

/** All items of all days and levels, by id. */
function itemsById(data: Json): Record<string, Json> {
  const out: Record<string, Json> = {};
  const walk = (items: Json[] | undefined) => {
    for (const item of items ?? []) {
      out[item.id] = item;
      walk(item.children);
    }
  };
  walk(data.items);
  for (const day of data.days ?? []) walk(day.items);
  return out;
}

const fieldIds = (data: Json) => (data.fields ?? []).map((f: Json) => f.id);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe("field visibility", () => {
  let server: TestServer;
  let admin: Client;
  let olga: Account; // owner
  let erik: Account; // edit share, linked to p-erik (no team) – outside every audience
  let tina: Account; // edit share, linked to p-tina in team Technik
  let vera: Account; // view share, linked to p-vera in team Technik
  let uwe: Account; // view share, not linked
  let jana: Account; // joins via the edit link
  let sessionId: string;
  let version: number;
  let secretRef: Json;
  let publicRef: Json;
  let stored: Json;
  let rpcId = 0;

  async function createUser(key: string, name: string): Promise<Account> {
    const email = `${key}@example.org`;
    const res = await admin.post("/api/admin/users", { name, email, role: "user", password: PW });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = new Client(server);
    expect((await client.login(email, PW)).status).toBe(200);
    return { id: res.body.user.id, email, client };
  }

  const get = async (account: Account, id = sessionId) => {
    const res = await account.client.get(`/api/sessions/${id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.session as Json;
  };
  const put = (account: Account, data: Json, baseVersion = version) =>
    account.client.put(`/api/sessions/${sessionId}`, { data, baseVersion });
  const save = async (account: Account, data: Json) => {
    const res = await put(account, data);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    version = res.body.version;
  };
  const sessionVersion = async () => (await get(olga)).version as number;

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
    expect(res.body.error, res.text).toBeUndefined();
    return res.body.result;
  }
  const toolOk = async (account: Account, name: string, args: Json) => {
    const result = await tool(account, name, args);
    expect(result.isError, JSON.stringify(result.content)).toBe(false);
    return result.structuredContent as Json;
  };
  const toolError = async (account: Account, name: string, args: Json) => {
    const result = await tool(account, name, args);
    expect(result.isError, JSON.stringify(result)).toBe(true);
    return result.content[0].text as string;
  };

  beforeAll(async () => {
    server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
    admin = new Client(server);
    expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
    olga = await createUser("olga", "Olga Owner");
    erik = await createUser("erik", "Erik");
    tina = await createUser("tina", "Tina");
    vera = await createUser("vera", "Vera");
    uwe = await createUser("uwe", "Uwe");
    jana = await createUser("jana", "Jana");

    const created = await olga.client.post("/api/sessions", { data: workshop("Sichtbarkeit") });
    expect(created.status).toBe(201);
    sessionId = created.body.session.id;
    version = created.body.session.version;
    for (const [account, permission] of [
      [erik, "edit"],
      [tina, "edit"],
      [vera, "view"],
      [uwe, "view"],
    ] as const) {
      expect((await olga.client.put(`/api/sessions/${sessionId}/shares/${account.id}`, { permission })).status).toBe(200);
    }
    // Each new share appends the account's person (wave 6, member_persons.php) and raises the version.
    version = (await olga.client.get(`/api/sessions/${sessionId}/version`)).body.version;
    const attachments = `/api/sessions/${sessionId}/attachments`;
    secretRef = (await olga.client.upload(attachments, { name: "vertraulich.pdf", data: SECRET_PDF })).body.attachment;
    publicRef = (await olga.client.upload(attachments, { name: "programm.pdf", data: PUBLIC_PDF })).body.attachment;
    expect(secretRef.attachmentId).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(publicRef.attachmentId).toMatch(/^[A-Za-z0-9]{16}$/);

    stored = workshop("Sichtbarkeit", {
      persons: [
        { id: "p-tina", name: "Tina", color: "#111111", teamId: "t-tech", userId: tina.id },
        { id: "p-vera", name: "Vera", color: "#222222", teamId: "t-tech", userId: vera.id },
        { id: "p-erik", name: "Erik", color: "#333333", userId: erik.id },
        { id: "p-cleo", name: "Cleo", color: "#444444", teamId: "t-tech" },
      ],
      teams: [{ id: "t-tech", name: "Technik", color: "#0891B2" }],
      fields: [
        { id: "f-pub", name: "Raum", type: "longtext" },
        { id: "f-tech", name: "Regie", type: "longtext", visibleTo: { teamIds: ["t-tech"] } },
        { id: "f-owner", name: "Vertraulich", type: "file", visibleTo: {} },
        { id: "f-docs", name: "Unterlagen", type: "file" },
      ],
      items: [
        block("a", { fieldValues: { "f-pub": "Saal 1", "f-tech": "GEHEIM-regie-a", "f-owner": [secretRef], "f-docs": [publicRef] } }),
        block("g", { type: "group", children: [block("g1", { fieldValues: { "f-tech": "GEHEIM-regie-g1" } })] }),
        block("del", { fieldValues: { "f-tech": "GEHEIM-regie-del", "f-pub": "Foyer" } }),
      ],
      days: [
        { id: "d1", title: "Tag 1" },
        { id: "d2", title: "Tag 2", items: [block("b", { fieldValues: { "f-pub": "Saal 2", "f-tech": "GEHEIM-regie-b" } })] },
      ],
    });
    await save(olga, stored);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(() => {
    server.sql("DELETE FROM rate_limits");
  });

  it("passes the PHP unit and property tests (tests/api/field-visibility-unit.php)", () => {
    let output: string;
    try {
      output = execFileSync("php", [join(repoRoot, "tests/api/field-visibility-unit.php"), "300"], {
        cwd: repoRoot,
        encoding: "utf8",
      });
    } catch (error) {
      const failed = error as { stdout?: Buffer | string; stderr?: Buffer | string };
      throw new Error(`field-visibility-unit.php failed:\n${failed.stdout?.toString() ?? ""}\n${failed.stderr?.toString() ?? ""}`);
    }
    expect(output).toMatch(/\d+ passed, 0 failed/);
  });

  it("gives the owner everything", async () => {
    const session = await get(olga);
    expect(session.data).toEqual(stored);
    expect(session.hiddenFieldCount).toBe(0);
  });

  it("gives editors and viewers only the fields meant for them (all days and levels)", async () => {
    const forErik = await get(erik);
    expect(fieldIds(forErik.data)).toEqual(["f-pub", "f-docs"]);
    expect(forErik.hiddenFieldCount).toBe(2);
    const text = JSON.stringify(forErik);
    expect(text).not.toContain("GEHEIM");
    expect(text).not.toContain(secretRef.attachmentId);
    expect(text).not.toContain("visibleTo");
    expect(itemsById(forErik.data).a.fieldValues).toEqual({ "f-pub": "Saal 1", "f-docs": [publicRef] });
    expect(itemsById(forErik.data).g1.fieldValues).toBeUndefined();
    // Everything else is untouched.
    expect(forErik.data.persons).toEqual(stored.persons);
    expect(forErik.data.items.map((i: Json) => i.id)).toEqual(["a", "g", "del"]);

    for (const account of [tina, vera]) {
      const session = await get(account);
      expect(fieldIds(session.data)).toEqual(["f-pub", "f-tech", "f-docs"]);
      expect(session.data.fields[1].visibleTo).toEqual({ teamIds: ["t-tech"] });
      expect(session.hiddenFieldCount).toBe(1);
      const items = itemsById(session.data);
      expect(items.a.fieldValues["f-tech"]).toBe("GEHEIM-regie-a");
      expect(items.g1.fieldValues).toEqual({ "f-tech": "GEHEIM-regie-g1" });
      expect(items.b.fieldValues).toEqual({ "f-pub": "Saal 2", "f-tech": "GEHEIM-regie-b" });
      expect(JSON.stringify(session)).not.toContain(secretRef.attachmentId);
    }

    const forUwe = await get(uwe);
    expect(fieldIds(forUwe.data)).toEqual(["f-pub", "f-docs"]);
    expect(JSON.stringify(forUwe)).not.toContain("GEHEIM");
  });

  it("tells editors (only) who reads the fields hidden from them – ids, no names or values", async () => {
    const erikView = await get(erik);
    expect(erikView.hiddenFieldAudiences).toEqual([
      { personIds: [], teamIds: ["t-tech"] },
      { personIds: [], teamIds: [] },
    ]);
    expect(JSON.stringify(erikView.hiddenFieldAudiences)).not.toMatch(/Regie|Vertraulich|f-tech|f-owner|GEHEIM/);
    expect((await get(tina)).hiddenFieldAudiences).toEqual([{ personIds: [], teamIds: [] }]);
    for (const account of [olga, vera, uwe]) expect((await get(account)).hiddenFieldAudiences, account.email).toEqual([]);
  });

  it("treats edit-link joiners like every other editor", async () => {
    const link = await olga.client.post(`/api/sessions/${sessionId}/edit-link`, { enabled: true });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    expect((await jana.client.post(`/api/join/${link.body.editToken}`)).status).toBe(200);
    const session = await get(jana);
    expect(session.permission).toBe("edit");
    expect(fieldIds(session.data)).toEqual(["f-pub", "f-docs"]);
    expect(JSON.stringify(session)).not.toContain("GEHEIM");
    // Joining appended Jana's person (wave 6): fresh id, no team – she still reads no restricted field.
    expect(session.data.persons.at(-1)).toEqual(accountPerson({ id: jana.id, name: "Jana" }));
    expect(session.hiddenFieldCount).toBe(2);
    version = session.version;
  });

  it("returns sessions without restrictions unchanged (fast path), and lists carry no data", async () => {
    const plain = workshop("Ohne Einschränkung", {
      fields: [{ id: "x", name: "X", type: "longtext" }],
      items: [block("i", { fieldValues: { x: "1", orphan: "2" } })],
    });
    const created = await olga.client.post("/api/sessions", { data: plain });
    expect(created.status).toBe(201);
    const id = created.body.session.id;
    expect((await olga.client.put(`/api/sessions/${id}/shares/${uwe.id}`, { permission: "view" })).status).toBe(200);
    const session = await get(uwe, id);
    // Unchanged except for the persons of the owner and the new share (wave 6, member_persons.php).
    expect(session.data).toEqual({ ...plain, persons: [accountPerson({ id: olga.id, name: "Olga Owner" }), accountPerson({ id: uwe.id, name: "Uwe" })] });
    expect(session.hiddenFieldCount).toBe(0);

    const list = (await erik.client.get("/api/sessions")).body.sessions as Json[];
    expect(list.length).toBeGreaterThan(0);
    for (const entry of list) expect(entry.data).toBeUndefined();
  });

  it("never puts restricted fields into the public link or the agenda link", async () => {
    const on = await olga.client.post(`/api/sessions/${sessionId}/public-link`, { enabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    const anon = new Client(server);
    const pub = await anon.get(`/api/public/${on.body.publicToken}`);
    expect(pub.status).toBe(200);
    expect(fieldIds(pub.body.session.data)).toEqual(["f-pub", "f-docs"]);
    const pubText = JSON.stringify(pub.body);
    for (const secret of ["GEHEIM", "visibleTo", "userId", secretRef.attachmentId]) expect(pubText).not.toContain(secret);
    // Logged-in readers of the public link get the same.
    expect((await tina.client.get(`/api/public/${on.body.publicToken}`)).body.session.data).toEqual(pub.body.session.data);

    const agenda = await olga.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: true });
    expect(agenda.status, JSON.stringify(agenda.body)).toBe(200);
    const view = await anon.get(`/api/agenda/${agenda.body.agendaToken}`);
    expect(view.status).toBe(200);
    const agendaText = JSON.stringify(view.body);
    for (const secret of ["GEHEIM", "fields", "fieldValues", "Saal", "userId", "visibleTo", secretRef.attachmentId, publicRef.attachmentId]) {
      expect(agendaText).not.toContain(secret);
    }
  });

  it("answers 404 for files that only restricted fields mention", async () => {
    const attachments = `/api/sessions/${sessionId}/attachments`;
    const listed = async (account: Account) =>
      ((await account.client.get(attachments)).body.attachments as Json[]).map((a) => a.attachmentId).sort();
    expect(await listed(olga)).toEqual([secretRef.attachmentId, publicRef.attachmentId].sort());
    for (const account of [erik, tina, vera, uwe, jana]) {
      expect(await listed(account)).toEqual([publicRef.attachmentId]);
      expectError(await account.client.get(`${attachments}/${secretRef.attachmentId}`), 404, "not_found");
      expect((await account.client.fetchRaw("GET", `${attachments}/${publicRef.attachmentId}`)).status).toBe(200);
    }
    const owner = await olga.client.fetchRaw("GET", `${attachments}/${secretRef.attachmentId}`);
    expect(owner.status).toBe(200);
    expect(owner.bytes.equals(SECRET_PDF)).toBe(true);

    const token = (await get(olga)).publicToken;
    const anon = new Client(server);
    expectError(await anon.get(`/api/public/${token}/attachments/${secretRef.attachmentId}`), 404, "not_found");
    expect((await anon.fetchRaw("GET", `/api/public/${token}/attachments/${publicRef.attachmentId}`)).status).toBe(200);
  });

  it("lets editors outside the audience use their own fresh uploads", async () => {
    const up = await erik.client.upload(`/api/sessions/${sessionId}/attachments`, { name: "erik.txt", data: "Hallo" });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const id = up.body.attachment.attachmentId;
    const list = (await erik.client.get(`/api/sessions/${sessionId}/attachments`)).body.attachments as Json[];
    expect(list.map((a) => a.attachmentId)).toContain(id);
    expect((await erik.client.fetchRaw("GET", `/api/sessions/${sessionId}/attachments/${id}`)).status).toBe(200);
    // Not yet saved: other non-owners do not get it in a restricted session, the owner does.
    expectError(await tina.client.get(`/api/sessions/${sessionId}/attachments/${id}`), 404, "not_found");
    expect((await olga.client.fetchRaw("GET", `/api/sessions/${sessionId}/attachments/${id}`)).status).toBe(200);
  });

  it("keeps hidden fields and values when an editor outside the audience saves", async () => {
    const data = (await get(erik)).data;
    const items = itemsById(data);
    items.a.title = "A neu";
    items.a.fieldValues["f-pub"] = "Saal 3";
    data.items.push(block("neu", { fieldValues: { "f-pub": "Bühne" } }));
    data.fields.push({ id: "f-erik", name: "Ansprechperson", type: "longtext" });
    await save(erik, data);

    const full = (await get(olga)).data;
    expect(fieldIds(full)).toEqual(["f-pub", "f-tech", "f-owner", "f-docs", "f-erik"]);
    expect(full.fields.slice(0, 4)).toEqual(stored.fields);
    const after = itemsById(full);
    expect(after.a.title).toBe("A neu");
    expect(after.a.fieldValues).toEqual({ "f-pub": "Saal 3", "f-tech": "GEHEIM-regie-a", "f-owner": [secretRef], "f-docs": [publicRef] });
    expect(after.g1.fieldValues).toEqual({ "f-tech": "GEHEIM-regie-g1" });
    expect(after.b.fieldValues).toEqual({ "f-pub": "Saal 2", "f-tech": "GEHEIM-regie-b" });
    expect(after.neu.fieldValues).toEqual({ "f-pub": "Bühne" });
    // Erik reads back exactly what he sent.
    expect((await get(erik)).data).toEqual(data);
    // The hidden file is still referenced, so it is not cleaned up.
    expect((await olga.client.fetchRaw("GET", `/api/sessions/${sessionId}/attachments/${secretRef.attachmentId}`)).status).toBe(200);
  });

  it("drops the hidden values of a deleted block and keeps them when a block moves", async () => {
    const data = (await get(erik)).data;
    data.items = data.items.filter((item: Json) => item.id !== "del");
    const moved = data.days[1].items.pop();
    data.items[1].children.push(moved);
    await save(erik, data);

    const full = (await get(olga)).data;
    expect(JSON.stringify(full)).not.toContain("GEHEIM-regie-del");
    expect(itemsById(full).del).toBeUndefined();
    expect(full.items[1].children.map((c: Json) => c.id)).toEqual(["g1", "b"]);
    expect(full.items[1].children[1].fieldValues).toEqual({ "f-pub": "Saal 2", "f-tech": "GEHEIM-regie-b" });
  });

  it("ignores definitions and values an editor sends for hidden field ids", async () => {
    const before = (await get(olga)).data;
    const data = (await get(erik)).data;
    data.fields.push({ id: "f-tech", name: "Gekapert", type: "longtext" });
    itemsById(data).a.fieldValues["f-tech"] = "überschrieben";
    itemsById(data).neu.fieldValues["f-owner"] = "untergeschoben";
    await save(erik, data);
    const full = (await get(olga)).data;
    expect(full.fields).toEqual(before.fields);
    expect(itemsById(full).a.fieldValues["f-tech"]).toBe("GEHEIM-regie-a");
    expect(itemsById(full).neu.fieldValues).toEqual({ "f-pub": "Bühne" });
  });

  it("redacts the 409 conflict body, the rename response and copies", async () => {
    const data = (await get(erik)).data;
    const stale = await put(erik, data, version - 1);
    expectError(stale, 409, "conflict");
    expect(JSON.stringify(stale.body)).not.toContain("GEHEIM");
    expect(stale.body.session.hiddenFieldCount).toBe(2);
    expect(fieldIds(stale.body.session.data)).toEqual(["f-pub", "f-docs", "f-erik"]);
    // The owner's conflict body is complete.
    const ownerStale = await put(olga, (await get(olga)).data, version - 1);
    expectError(ownerStale, 409, "conflict");
    expect(ownerStale.body.session.hiddenFieldCount).toBe(0);
    expect(JSON.stringify(ownerStale.body)).toContain("GEHEIM-regie-a");

    const renamed = await erik.client.patch(`/api/sessions/${sessionId}`, { title: "Sichtbarkeit (umbenannt)" });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(JSON.stringify(renamed.body)).not.toContain("GEHEIM");
    expect(renamed.body.session.hiddenFieldCount).toBe(2);
    version = renamed.body.session.version;

    const copy = await erik.client.post(`/api/sessions/${sessionId}/duplicate`, {});
    expect(copy.status, JSON.stringify(copy.body)).toBe(201);
    expect(copy.body.session.permission).toBe("owner");
    const copyText = JSON.stringify((await get(erik, copy.body.session.id)).data);
    expect(copyText).not.toContain("GEHEIM");
    expect(copyText).not.toContain(secretRef.attachmentId);
    const copyFiles = (await erik.client.get(`/api/sessions/${copy.body.session.id}/attachments`)).body.attachments as Json[];
    expect(copyFiles.map((a) => a.attachmentId)).toEqual([publicRef.attachmentId]);
    expect(Number(server.sql(`SELECT COUNT(*) AS n FROM attachments WHERE session_id = '${copy.body.session.id}'`).rows[0].n)).toBe(1);

    // A viewer in the audience keeps the field meant for her, not the owner-only one.
    const viewerCopy = await vera.client.post(`/api/sessions/${sessionId}/duplicate`, {});
    expect(viewerCopy.status, JSON.stringify(viewerCopy.body)).toBe(201);
    const viewerData = (await get(vera, viewerCopy.body.session.id)).data;
    expect(fieldIds(viewerData)).toEqual(["f-pub", "f-tech", "f-docs", "f-erik"]);
    expect(JSON.stringify(viewerData)).not.toContain(secretRef.attachmentId);
    expect(Number(server.sql(`SELECT COUNT(*) AS n FROM attachments WHERE session_id = '${viewerCopy.body.session.id}' AND id = '${secretRef.attachmentId}'`).rows[0].n)).toBe(0);
  });

  it("never copies files of hidden fields through attachmentsFrom", async () => {
    // Even when the request names the hidden file (e.g. a guessed id).
    const data = workshop("Kopie", {
      fields: [{ id: "f", name: "Dateien", type: "file" }],
      items: [block("x", { fieldValues: { f: [secretRef, publicRef] } })],
    });
    const fromSession = await erik.client.post("/api/sessions", { data, attachmentsFrom: { sessionId } });
    expect(fromSession.status, JSON.stringify(fromSession.body)).toBe(201);
    const newId = fromSession.body.session.id;
    const rows = server.sql(`SELECT id FROM attachments WHERE session_id = '${newId}'`).rows.map((r: Json) => r.id);
    expect(rows).toEqual([publicRef.attachmentId]);

    const token = (await get(olga)).publicToken;
    const fromPublic = await uwe.client.post("/api/sessions", { data, attachmentsFrom: { publicToken: token } });
    expect(fromPublic.status, JSON.stringify(fromPublic.body)).toBe(201);
    const publicRows = server.sql(`SELECT id FROM attachments WHERE session_id = '${fromPublic.body.session.id}'`).rows.map((r: Json) => r.id);
    expect(publicRows).toEqual([publicRef.attachmentId]);

    const ownerCopy = await olga.client.post("/api/sessions", { data, attachmentsFrom: { sessionId } });
    const ownerRows = server.sql(`SELECT id FROM attachments WHERE session_id = '${ownerCopy.body.session.id}'`).rows.map((r: Json) => r.id);
    expect(ownerRows.sort()).toEqual([secretRef.attachmentId, publicRef.attachmentId].sort());
  });

  it("lets only the owner change who reads a restricted field (403 visibility_owner_only)", async () => {
    const rejected = async (account: Account, edit: (data: Json) => void, reason: string) => {
      const data = (await get(account)).data;
      edit(data);
      const before = await sessionVersion();
      const res = await put(account, data);
      expectError(res, 403, "visibility_owner_only");
      expect(res.body.message).toBe(OWNER_ONLY);
      expect(res.body.reason).toBe(reason);
      expect(JSON.stringify(res.body)).not.toContain("GEHEIM");
      expect(await sessionVersion()).toBe(before);
    };
    const field = (data: Json, id: string) => data.fields.find((f: Json) => f.id === id);
    const person = (data: Json, id: string) => data.persons.find((p: Json) => p.id === id);

    // Tina sees "Regie" but may neither widen, narrow nor lift its restriction.
    await rejected(tina, (d) => (field(d, "f-tech").visibleTo = { teamIds: ["t-tech"], personIds: ["p-erik"] }), "changed");
    await rejected(tina, (d) => (field(d, "f-tech").visibleTo = { personIds: ["p-tina"] }), "changed");
    await rejected(tina, (d) => delete field(d, "f-tech").visibleTo, "changed");
    // Nobody but the owner restricts a field, new or existing.
    await rejected(erik, (d) => d.fields.push({ id: "f-neu", name: "Neu", type: "longtext", visibleTo: { personIds: ["p-erik"] } }), "added");
    await rejected(erik, (d) => (field(d, "f-pub").visibleTo = {}), "changed");
    // Linking one's own account to a listed person or team, or moving a linked person into a listed team.
    await rejected(erik, (d) => {
      delete person(d, "p-erik").userId;
      person(d, "p-cleo").userId = erik.id;
    }, "widened");
    await rejected(erik, (d) => (person(d, "p-erik").teamId = "t-tech"), "widened");
    await rejected(jana, (d) => d.persons.push({ id: "p-jana", name: "Jana", color: "#555555", teamId: "t-tech", userId: jana.id }), "widened");

    // Allowed: canonically equal visibleTo, new unrestricted persons and fields, unlinking.
    const data = (await get(tina)).data;
    field(data, "f-tech").visibleTo = { teamIds: ["t-tech", "t-tech"], personIds: [] };
    data.persons.push({ id: "p-gast", name: "Gast", color: "#666666" });
    await save(tina, data);
    expect(field((await get(olga)).data, "f-tech").visibleTo).toEqual({ teamIds: ["t-tech", "t-tech"], personIds: [] });

    // The owner may change it: Erik now reads "Regie".
    const full = (await get(olga)).data;
    field(full, "f-tech").visibleTo = { teamIds: ["t-tech"], personIds: ["p-erik"] };
    await save(olga, full);
    const forErik = await get(erik);
    expect(fieldIds(forErik.data)).toEqual(["f-pub", "f-tech", "f-docs", "f-erik"]);
    expect(forErik.hiddenFieldCount).toBe(1);
  });

  it("counts hidden fields towards the limit of 20 (422)", async () => {
    const data = (await get(erik)).data;
    expect(data.fields).toHaveLength(4); // + 1 hidden
    const withFields = (n: number) => {
      const copy = clone(data);
      for (let i = 0; i < n; i++) copy.fields.push({ id: `n${i}`, name: `N${i}`, type: "longtext" });
      return copy;
    };
    const tooMany = await put(erik, withFields(16));
    expectError(tooMany, 422, "validation");
    expect(tooMany.body.reason).toBe("field_limit");
    expect(tooMany.body.fields.fields).toMatch(/höchstens 20 eigene Felder/);
    await save(erik, withFields(15));
    expect((await get(olga)).data.fields).toHaveLength(20);
    // Back to the previous fields for the next tests.
    await save(erik, data);
    expect((await get(olga)).data.fields).toHaveLength(5);
  });

  describe("MCP", () => {
    beforeAll(async () => {
      for (const account of [olga, erik, tina, vera]) {
        const res = await account.client.post("/api/me/mcp/tokens", { name: "Test", scopes: ["sessions:read", "sessions:write"], expiresInDays: 30 });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        account.pat = res.body.secret;
      }
      // Erik outside the audience again.
      const full = (await get(olga)).data;
      full.fields.find((f: Json) => f.id === "f-tech").visibleTo = { teamIds: ["t-tech"] };
      await save(olga, full);
    });

    it("explains the rules to the model", async () => {
      const format = await toolOk(erik, "get_session_format", {});
      const rules = (format.rules as string[]).join("\n");
      expect(rules).toMatch(/fields\[\]\.visibleTo/);
      expect(rules).toMatch(/hiddenFieldCount/);
      expect(rules).toMatch(/Only the owner may add, change or remove visibleTo/);
      expect(format.schema.$defs.field.properties.visibleTo).toEqual({ $ref: "#/$defs/fieldVisibility" });
    });

    it("get_session returns only the visible fields plus hiddenFieldCount", async () => {
      const forErik = await toolOk(erik, "get_session", { session: sessionId });
      expect(fieldIds(forErik.data)).toEqual(["f-pub", "f-docs", "f-erik"]);
      expect(forErik.hiddenFieldCount).toBe(2);
      expect(JSON.stringify(forErik)).not.toContain("GEHEIM");
      const forVera = await toolOk(vera, "get_session", { session: sessionId });
      expect(fieldIds(forVera.data)).toEqual(["f-pub", "f-tech", "f-docs", "f-erik"]);
      expect(forVera.hiddenFieldCount).toBe(1);
      const forOlga = await toolOk(olga, "get_session", { session: sessionId });
      expect(forOlga.data.fields).toHaveLength(5);
      expect(forOlga.hiddenFieldCount).toBeUndefined();
      const list = await toolOk(erik, "list_sessions", {});
      expect(JSON.stringify(list)).not.toContain("GEHEIM");
      for (const entry of list.sessions) expect(entry.data).toBeUndefined();
    });

    it("update_session by an editor outside the audience keeps the hidden fields", async () => {
      const current = await toolOk(erik, "get_session", { session: sessionId });
      const data = current.data;
      data.items[0].title = "Per KI geändert";
      const saved = await toolOk(erik, "update_session", { sessionId, baseVersion: current.version, data });
      version = saved.version;
      const full = (await get(olga)).data;
      expect(full.items[0].title).toBe("Per KI geändert");
      expect(fieldIds(full)).toEqual(["f-pub", "f-tech", "f-owner", "f-docs", "f-erik"]);
      expect(itemsById(full).a.fieldValues["f-tech"]).toBe("GEHEIM-regie-a");
      expect(itemsById(full).a.fieldValues["f-owner"]).toEqual([secretRef]);
      expect(itemsById(full).b.fieldValues["f-tech"]).toBe("GEHEIM-regie-b");
    });

    it("update_session keeps an omitted visibleTo and refuses changes by non-owners", async () => {
      const current = await toolOk(tina, "get_session", { session: sessionId });
      const data = current.data;
      delete data.fields.find((f: Json) => f.id === "f-tech").visibleTo;
      const kept = await toolOk(tina, "update_session", { sessionId, baseVersion: current.version, data });
      expect(kept.warnings.join("\n")).toMatch(/visibleTo was missing: the stored restriction was kept/);
      version = kept.version;
      expect((await get(olga)).data.fields[1].visibleTo).toEqual({ teamIds: ["t-tech"] });

      const again = await toolOk(tina, "get_session", { session: sessionId });
      again.data.fields.find((f: Json) => f.id === "f-tech").visibleTo = null;
      const lifted = await toolError(tina, "update_session", { sessionId, baseVersion: again.version, data: again.data });
      expect(lifted).toMatch(/Only the owner of this session may change who can see restricted fields/);
      again.data.fields.find((f: Json) => f.id === "f-tech").visibleTo = { teamIds: ["t-tech"], personIds: ["p-erik"] };
      expect(await toolError(tina, "update_session", { sessionId, baseVersion: again.version, data: again.data })).toMatch(/Only the owner/);
      expect(await sessionVersion()).toBe(again.version);

      const forErik = await toolOk(erik, "get_session", { session: sessionId });
      // 3 visible + 16 new = 19 (the schema allows 20), plus 2 hidden = 21.
      for (let i = 0; i < 16; i++) forErik.data.fields.push({ id: `m${i}`, name: `M${i}`, type: "longtext" });
      expect(await toolError(erik, "update_session", { sessionId, baseVersion: forErik.version, data: forErik.data })).toMatch(
        /Too many fields: a session may have at most 20 fields, including the ones hidden from this user/,
      );
    });

    it("lets the owner lift a restriction with visibleTo: null", async () => {
      const current = await toolOk(olga, "get_session", { session: sessionId });
      current.data.fields.find((f: Json) => f.id === "f-tech").visibleTo = null;
      const saved = await toolOk(olga, "update_session", { sessionId, baseVersion: current.version, data: current.data });
      expect(saved.warnings.join("\n")).toMatch(/visibleTo was null: the restriction was removed/);
      version = saved.version;
      const forErik = await get(erik);
      expect(fieldIds(forErik.data)).toContain("f-tech");
      expect(itemsById(forErik.data).a.fieldValues["f-tech"]).toBe("GEHEIM-regie-a");
      // Put the restriction back for the last test.
      const full = (await get(olga)).data;
      full.fields.find((f: Json) => f.id === "f-tech").visibleTo = { teamIds: ["t-tech"] };
      await save(olga, full);
    });
  });

  it("gives open planners a new version when the owner changes, so nobody saves the state of their old role", async () => {
    const restricted = workshop("Übergabe", {
      persons: [{ id: "p-tina", name: "Tina", color: "#111111", userId: tina.id }],
      fields: [{ id: "f-geheim", name: "Geheim", type: "longtext", visibleTo: { personIds: ["p-tina"] } }],
      items: [block("x", { fieldValues: { "f-geheim": "GEHEIM-x" } })],
    });
    const created = await olga.client.post("/api/sessions", { data: restricted });
    const id = created.body.session.id;
    expect((await olga.client.put(`/api/sessions/${id}/shares/${erik.id}`, { permission: "edit" })).status).toBe(200);
    const erikView = (await get(erik, id)) as Json;
    expect(JSON.stringify(erikView.data)).not.toContain("GEHEIM");

    const moved = await olga.client.post(`/api/sessions/${id}/transfer`, { userId: erik.id });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.session.version).toBe(erikView.version + 1);
    // The previous owner now reads like everyone else …
    expect(JSON.stringify(moved.body.session.data)).not.toContain("GEHEIM");
    expect(moved.body.session.hiddenFieldCount).toBe(1);
    // … and the new owner's stale tab (redacted state, old version) cannot overwrite the hidden field.
    const stale = await erik.client.put(`/api/sessions/${id}`, { data: erikView.data, baseVersion: erikView.version });
    expectError(stale, 409, "conflict");
    expect(stale.body.session.data.items[0].fieldValues).toEqual({ "f-geheim": "GEHEIM-x" });
    expect(stale.body.session.hiddenFieldCount).toBe(0);

    // Sessions without restrictions keep their version on transfer (unchanged behaviour) – when the
    // new owner already had access; otherwise their person is appended (wave 6, member_persons.php).
    const plain = await olga.client.post("/api/sessions", { data: workshop("Offen") });
    const plainId = plain.body.session.id as string;
    expect((await olga.client.put(`/api/sessions/${plainId}/shares/${erik.id}`, { permission: "view" })).status).toBe(200);
    const shared = await get(olga, plainId);
    expect(shared.version).toBe(plain.body.session.version + 1);
    const back = await olga.client.post(`/api/sessions/${plainId}/transfer`, { userId: erik.id });
    expect(back.body.session.version).toBe(shared.version);
  });

  it("keeps files of a deleted restricted field from editors, also once no restricted field is left", async () => {
    const created = await olga.client.post("/api/sessions", { data: workshop("Gehalt") });
    const id = created.body.session.id as string;
    expect((await olga.client.put(`/api/sessions/${id}/shares/${erik.id}`, { permission: "edit" })).status).toBe(200);
    let v = (await get(olga, id)).version as number; // the share appended Erik's person (wave 6)
    const attachments = `/api/sessions/${id}/attachments`;
    const ref = (await olga.client.upload(attachments, { name: "gehalt.pdf", data: SECRET_PDF })).body.attachment;
    const erikSees = async () => {
      const listed = ((await erik.client.get(attachments)).body.attachments as Json[]).map((a) => a.attachmentId);
      const download = (await erik.client.fetchRaw("GET", `${attachments}/${ref.attachmentId}`)).status;
      return { listed: listed.includes(ref.attachmentId), download };
    };
    const ownerSave = async (data: Json) => {
      const res = await olga.client.put(`/api/sessions/${id}`, { data, baseVersion: v });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      v = res.body.version;
    };
    // Between the upload and the save that restricts its field, the file is not for editors either.
    expect(await erikSees()).toEqual({ listed: false, download: 404 });
    await ownerSave(workshop("Gehalt", {
      fields: [{ id: "f-secret", name: "Vertraulich", type: "file", visibleTo: {} }],
      items: [block("a", { fieldValues: { "f-secret": [ref] } })],
    }));
    expect(await erikSees()).toEqual({ listed: false, download: 404 });
    // The owner deletes the field and its values (as removeField() does): no restricted field is
    // left, the file stays unreferenced for the grace period – and still not for editors.
    const after = workshop("Gehalt", { items: [block("a")] });
    delete after.fields;
    await ownerSave(after);
    expect(server.sql("SELECT unreferenced_since FROM attachments WHERE session_id = ? AND id = ?", id, ref.attachmentId).rows[0].unreferenced_since).toMatch(/Z$/);
    expect(await erikSees()).toEqual({ listed: false, download: 404 });
    const copy = await erik.client.post("/api/sessions", {
      data: workshop("Kopie", { fields: [{ id: "x", name: "x", type: "file" }], items: [block("c", { fieldValues: { x: [ref] } })] }),
      attachmentsFrom: { sessionId: id },
    });
    expect(copy.status, JSON.stringify(copy.body)).toBe(201);
    expect(server.sql("SELECT id FROM attachments WHERE session_id = ?", copy.body.session.id).rows).toEqual([]);
    // The owner keeps it (undo, quota clean-up).
    expect((await olga.client.fetchRaw("GET", `${attachments}/${ref.attachmentId}`)).status).toBe(200);
  });

  it("gives back hidden values when a deleted block returns (undo), also after the owner's deletion", async () => {
    const data = workshop("Rückgängig", {
      persons: [
        { id: "p-erik", name: "Erik", color: "#333333", userId: erik.id },
        { id: "p-tina", name: "Tina", color: "#111111", userId: tina.id },
      ],
      fields: [
        { id: "f-pub", name: "Raum", type: "longtext" },
        { id: "f-h", name: "Honorar", type: "longtext", visibleTo: { personIds: ["p-tina"] } },
      ],
      items: [
        block("b1", { fieldValues: { "f-pub": "Saal", "f-h": "500 Euro" } }),
        block("b2", { fieldValues: { "f-h": "zweites" } }),
        block("b3"),
      ],
    });
    const created = await olga.client.post("/api/sessions", { data });
    const id = created.body.session.id as string;
    let v = created.body.session.version as number;
    for (const account of [erik, tina]) {
      expect((await olga.client.put(`/api/sessions/${id}/shares/${account.id}`, { permission: "edit" })).status).toBe(200);
    }
    const read = async (account: Account) => (await account.client.get(`/api/sessions/${id}`)).body.session;
    // Erik's unassigned person did not survive the creation (no access yet); his share added a new one.
    v = (await read(olga)).version as number;
    const write = async (account: Account, next: Json) => {
      const res = await account.client.put(`/api/sessions/${id}`, { data: next, baseVersion: v });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      v = res.body.version;
    };
    const stored = async () => itemsById((await read(olga)).data);
    const trash = () => server.sql("SELECT removed_hidden_values AS r FROM sessions WHERE id = ?", id).rows[0].r as string | null;

    // Erik (outside the audience) deletes b1 – the save goes through – and then undoes it.
    const erikUndo = (await read(erik)).data;
    expect(erikUndo.items[0].fieldValues).toEqual({ "f-pub": "Saal" });
    const withoutB1 = clone(erikUndo);
    withoutB1.items = withoutB1.items.filter((i: Json) => i.id !== "b1");
    await write(erik, withoutB1);
    expect((await stored()).b1).toBeUndefined();
    expect(JSON.parse(trash()!)).toEqual({ b1: { at: expect.any(Number), v: { "f-h": "500 Euro" } } });
    expect(JSON.stringify(await read(erik))).not.toContain("500 Euro");
    await write(erik, erikUndo);
    expect((await stored()).b1.fieldValues).toEqual({ "f-pub": "Saal", "f-h": "500 Euro" });
    expect(trash()).toBeNull();

    // The owner deletes b2; Erik undoes that change from elsewhere (his history has b2 without the value).
    const ownerView = (await read(olga)).data;
    const erikBefore = (await read(erik)).data;
    ownerView.items = ownerView.items.filter((i: Json) => i.id !== "b2");
    await write(olga, ownerView);
    expect(JSON.parse(trash()!).b2.v).toEqual({ "f-h": "zweites" });
    await write(erik, erikBefore);
    expect((await stored()).b2.fieldValues).toEqual({ "f-h": "zweites" });

    // Tina sees the field: when she brings back a block without the value, it stays without.
    const tinaUndo = (await read(tina)).data;
    const tinaDeleted = clone(tinaUndo);
    tinaDeleted.items = tinaDeleted.items.filter((i: Json) => i.id !== "b2");
    await write(tina, tinaDeleted);
    delete tinaUndo.items.find((i: Json) => i.id === "b2").fieldValues;
    await write(tina, tinaUndo);
    expect((await stored()).b2.fieldValues).toBeUndefined();

    // After the grace period (SP_ATTACHMENT_GRACE_HOURS) a removed value is gone for good.
    const beforeExpiry = (await read(erik)).data;
    const expiring = clone(beforeExpiry);
    expiring.items = expiring.items.filter((i: Json) => i.id !== "b1");
    await write(erik, expiring);
    const old = JSON.parse(trash()!);
    old.b1.at = 1;
    server.sql("UPDATE sessions SET removed_hidden_values = ? WHERE id = ?", JSON.stringify(old), id);
    await write(erik, beforeExpiry);
    expect((await stored()).b1.fieldValues).toEqual({ "f-pub": "Saal" });

    // Once nothing is restricted any more, nothing is kept.
    const full = (await read(olga)).data;
    full.items.find((i: Json) => i.id === "b3").fieldValues = { "f-h": "drei" };
    await write(olga, full);
    full.items = full.items.filter((i: Json) => i.id !== "b3");
    await write(olga, full);
    expect(JSON.parse(trash()!).b3.v).toEqual({ "f-h": "drei" });
    const lifted = (await read(olga)).data;
    delete lifted.fields[1].visibleTo;
    await write(olga, lifted);
    expect(trash()).toBeNull();
  });

  it("lets readers of a restricted field delete it and unlink their own account", async () => {
    const data = (await get(tina)).data;
    data.fields = data.fields.filter((f: Json) => f.id !== "f-tech");
    for (const item of Object.values(itemsById(data))) delete item.fieldValues?.["f-tech"];
    await save(tina, data);
    const full = (await get(olga)).data;
    // The hidden field keeps its stored position (index 2), clamped to the list.
    expect(fieldIds(full)).toEqual(["f-pub", "f-docs", "f-owner", "f-erik"]);
    expect(JSON.stringify(full)).not.toContain("GEHEIM-regie");

    const own = (await get(tina)).data;
    delete own.persons.find((p: Json) => p.id === "p-tina").userId;
    await save(tina, own);
    expect((await get(olga)).data.persons.find((p: Json) => p.id === "p-tina").userId).toBeUndefined();
  });

  it("lets an editor outside a field's audience switch „Breite Ansicht“; hidden fields stay, the public link shows it", async () => {
    const plan = workshop("Breit", {
      persons: [{ id: "p-tina", name: "Tina", color: "#111111", userId: tina.id }],
      fields: [{ id: "f-secret", name: "Regie", type: "longtext", visibleTo: { personIds: ["p-tina"] } }],
      items: [block("w1", { fieldValues: { "f-secret": "GEHEIM-breit" } })],
    });
    const created = await olga.client.post("/api/sessions", { data: plan });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.session.id;
    expect((await olga.client.put(`/api/sessions/${id}/shares/${erik.id}`, { permission: "edit" })).status).toBe(200);
    expect((await olga.client.put(`/api/sessions/${id}/shares/${vera.id}`, { permission: "view" })).status).toBe(200);

    // Erik (no access to „Regie“) switches it on with a normal save.
    const mine = await get(erik, id);
    expect(mine.data).not.toHaveProperty("fields");
    expect(mine.hiddenFieldCount).toBe(1);
    const on = await erik.client.put(`/api/sessions/${id}`, { data: { ...mine.data, layout: { wide: true } }, baseVersion: mine.version });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    const full = (await get(olga, id)).data;
    expect(full.layout).toEqual({ wide: true });
    expect(full.fields).toEqual(plan.fields);
    expect(full.items[0].fieldValues).toEqual({ "f-secret": "GEHEIM-breit" });
    // Viewers get it, but cannot change it.
    const viewer = await get(vera, id);
    expect(viewer.data.layout).toEqual({ wide: true });
    expectError(await vera.client.put(`/api/sessions/${id}`, { data: { ...viewer.data, layout: undefined }, baseVersion: viewer.version }), 403, "forbidden");

    // The public link passes it through unchanged (and still no hidden field).
    const link = await olga.client.post(`/api/sessions/${id}/public-link`, { enabled: true });
    expect(link.status).toBe(200);
    const pub = await new Client(server).get(`/api/public/${link.body.publicToken}`);
    expect(pub.status).toBe(200);
    expect(pub.body.session.data.layout).toEqual({ wide: true });
    expect(JSON.stringify(pub.body)).not.toContain("GEHEIM");

    // The owner switches it off again: the key goes, the hidden values stay.
    const owner = await get(olga, id);
    const { layout: _layout, ...off } = owner.data;
    expect((await olga.client.put(`/api/sessions/${id}`, { data: off, baseVersion: owner.version })).status).toBe(200);
    const after = (await get(olga, id)).data;
    expect(after).not.toHaveProperty("layout");
    expect(after.items[0].fieldValues).toEqual({ "f-secret": "GEHEIM-breit" });
  });

  it("lets an editor outside the audiences create and link persons without a team and assign them (the „+“ on cards)", async () => {
    const plan = workshop("Plus", {
      teams: [{ id: "t-tech", name: "Technik", color: "#0891B2" }],
      persons: [
        { id: "p-tina", name: "Tina", color: "#111111", teamId: "t-tech", userId: tina.id },
        { id: "p-cleo", name: "Cleo", color: "#222222" },
        { id: "p-erik", name: "Erik", color: "#333333", userId: erik.id },
      ],
      fields: [
        { id: "f-tech", name: "Regie", type: "longtext", visibleTo: { teamIds: ["t-tech"] } },
        { id: "f-cleo", name: "Nur Cleo", type: "longtext", visibleTo: { personIds: ["p-cleo"] } },
      ],
      items: [block("p1", { fieldValues: { "f-tech": "GEHEIM-plus-regie", "f-cleo": "GEHEIM-plus-cleo" } })],
    });
    const created = await olga.client.post("/api/sessions", { data: plan });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.session.id;
    for (const [account, permission] of [[erik, "edit"], [uwe, "view"]] as const) {
      expect((await olga.client.put(`/api/sessions/${id}/shares/${account.id}`, { permission })).status).toBe(200);
    }

    // Erik (outside both audiences) links Uwe's account, creates „Karl“ by name and assigns both and himself.
    const mine = await get(erik, id);
    expect(mine.data).not.toHaveProperty("fields");
    const data = clone(mine.data);
    data.persons.push({ id: "p-uwe", name: "Uwe", color: "#444444", userId: uwe.id }, { id: "p-karl", name: "Karl", color: "#555555" });
    data.items[0].personIds = ["p-uwe", "p-karl", "p-erik"];
    const saved = await erik.client.put(`/api/sessions/${id}`, { data, baseVersion: mine.version });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const full = (await get(olga, id)).data;
    expect(full.fields).toEqual(plan.fields);
    expect(full.items[0].fieldValues).toEqual({ "f-tech": "GEHEIM-plus-regie", "f-cleo": "GEHEIM-plus-cleo" });
    expect(full.items[0].personIds).toEqual(["p-uwe", "p-karl", "p-erik"]);
    expect(full.persons.find((p: Json) => p.id === "p-uwe")).toEqual({ id: "p-uwe", name: "Uwe", color: "#444444", userId: uwe.id });
    // Uwe still reads neither restricted field.
    const forUwe = await get(uwe, id);
    expect(forUwe.data).not.toHaveProperty("fields");
    expect(JSON.stringify(forUwe.data)).not.toContain("GEHEIM");

    // Control: the same person in the restricted team would let Uwe read „Regie“ – only the owner may.
    const again = await get(erik, id);
    const widened = clone(again.data);
    widened.persons.find((p: Json) => p.id === "p-uwe").teamId = "t-tech";
    const refused = await erik.client.put(`/api/sessions/${id}`, { data: widened, baseVersion: again.version });
    expectError(refused, 403, "visibility_owner_only");
    expect(refused.body.reason).toBe("widened");
    expect((await get(olga, id)).data.persons.find((p: Json) => p.id === "p-uwe")).not.toHaveProperty("teamId");
  });
});
