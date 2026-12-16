import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * Attachments (field type "file", docs/API.md "Anhänge"): upload, list,
 * download, public download, copies, cleanup, GC, limits and quotas.
 * Tests within a describe block build on each other and run in order.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const MB = 1024 * 1024;

// ── Fixtures ─────────────────────────────────────────────────────────────────

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const JPEG = Buffer.from(
  "ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434341f27393d38323c2e333432ffd9",
  "hex",
);
const OLE = Buffer.concat([Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(504)]);

/** Minimal ZIP archive (stored entries), enough for finfo and the magic check. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(content);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const DOCX = zip({
  "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  "word/document.xml": "<w:document/>",
});
const ODT = zip({ mimetype: "application/vnd.oasis.opendocument.text", "content.xml": "<x/>" });

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const blobFile = (server: TestServer, data: Buffer | string) => {
  const hash = sha256(data);
  return join(server.dataDir, "blobs", hash.slice(0, 2), hash);
};

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
  expect(typeof res.body.message).toBe("string");
}

/** A plan whose first item references the given attachments in a file field. */
function planWith(refs: Json[], extra: Record<string, unknown> = {}): Json {
  return workshop("Anhänge", {
    fields: [{ id: "f-files", name: "Unterlagen", type: "file" }],
    items: [{ id: "i1", type: "block", title: "TOP 1", duration: 30, fieldValues: { "f-files": refs } }],
    ...extra,
  });
}

async function save(client: Client, sessionId: string, data: Json): Promise<void> {
  const version = (await client.get(`/api/sessions/${sessionId}/version`)).body.version;
  const res = await client.put(`/api/sessions/${sessionId}`, { data, baseVersion: version });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function setupAdmin(server: TestServer): Promise<Client> {
  const admin = new Client(server);
  expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
  return admin;
}

async function createUser(server: TestServer, admin: Client, key: string): Promise<{ id: number; client: Client }> {
  const res = await admin.post("/api/admin/users", { name: key[0].toUpperCase() + key.slice(1), email: `${key}@example.org`, role: "user", password: PW });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const client = new Client(server);
  expect((await client.login(`${key}@example.org`, PW)).status).toBe(200);
  return { id: res.body.user.id, client };
}

const listOf = async (client: Client, sessionId: string) => (await client.get(`/api/sessions/${sessionId}/attachments`)).body;

// ── Main server (default limits) ─────────────────────────────────────────────

describe("attachments", () => {
  let server: TestServer;
  let admin: Client;
  let owner: { id: number; client: Client };
  let editor: { id: number; client: Client };
  let viewer: { id: number; client: Client };
  let stranger: { id: number; client: Client };
  let sessionId: string;
  let pdfRef: Json;
  let txtRef: Json;
  let publicToken: string;

  beforeAll(async () => {
    server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
    admin = await setupAdmin(server);
    owner = await createUser(server, admin, "olga");
    editor = await createUser(server, admin, "emil");
    viewer = await createUser(server, admin, "vera");
    stranger = await createUser(server, admin, "sven");
    const created = await owner.client.post("/api/sessions", { data: planWith([]) });
    sessionId = created.body.session.id;
    await owner.client.put(`/api/sessions/${sessionId}/shares/${editor.id}`, { permission: "edit" });
    await owner.client.put(`/api/sessions/${sessionId}/shares/${viewer.id}`, { permission: "view" });
  });

  afterAll(async () => {
    await server?.stop();
  });

  const url = (suffix = "") => `/api/sessions/${sessionId}/attachments${suffix}`;

  it("reports the upload limit in /api/auth/state", async () => {
    expect((await new Client(server).get("/api/auth/state")).body.limits).toEqual({ attachmentMaxBytes: 10 * MB });
  });

  it("uploads a file and answers with an AttachmentRef", async () => {
    const res = await owner.client.upload(url(), { name: "Tagesordnung.pdf", data: PDF, type: "text/html" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toEqual({
      attachment: { attachmentId: expect.stringMatching(/^[A-Za-z0-9]{16}$/), name: "Tagesordnung.pdf", size: PDF.length, mime: "application/pdf" },
    });
    pdfRef = res.body.attachment;
    // Stored once, by content hash, private to the server process.
    expect(existsSync(blobFile(server, PDF))).toBe(true);

    const byEditor = await editor.client.upload(url(), { name: "notizen.txt", data: "Hallo Welt\nZeile 2 äöü\n" });
    expect(byEditor.status, JSON.stringify(byEditor.body)).toBe(201);
    expect(byEditor.body.attachment.mime).toBe("text/plain");
    txtRef = byEditor.body.attachment;
  });

  it("requires edit rights, a login and the CSRF token to upload", async () => {
    expectError(await viewer.client.upload(url(), { name: "a.pdf", data: PDF }), 403, "forbidden");
    expectError(await stranger.client.upload(url(), { name: "a.pdf", data: PDF }), 404, "not_found");
    expectError(await admin.upload(url(), { name: "a.pdf", data: PDF }), 404, "not_found");
    expectError(await new Client(server).upload(url(), { name: "a.pdf", data: PDF }), 401, "unauthenticated");
    expectError(await owner.client.upload(url(), { name: "a.pdf", data: PDF }, { csrf: false }), 403, "csrf");
    expectError(await owner.client.upload("/api/sessions/short/attachments", { name: "a.pdf", data: PDF }), 400, "bad_request");
  });

  it("accepts the allowed types and stores canonical MIME types", async () => {
    const cases: Array<[string, Buffer | string, string]> = [
      ["bild.png", PNG, "image/png"],
      ["foto.JPG", JPEG, "image/jpeg"],
      ["animation.gif", GIF, "image/gif"],
      ["liste.csv", "name;anzahl\nA;1\n", "text/plain"],
      ["readme.md", "# Titel\n\n- Punkt\n", "text/plain"],
      ["antrag.docx", DOCX, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["text.odt", ODT, "application/vnd.oasis.opendocument.text"],
      ["alt.doc", OLE, "application/msword"],
      ["paket.zip", zip({ "a.txt": "a" }), "application/zip"],
    ];
    for (const [name, data, mime] of cases) {
      const res = await owner.client.upload(url(), { name, data });
      expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(201);
      expect(res.body.attachment, name).toMatchObject({ name, mime });
    }
  });

  it("rejects other types, content that does not match the extension and empty uploads", async () => {
    const rejected: Array<[string, Buffer | string]> = [
      ["seite.html", "<!DOCTYPE html><html><body><script>alert(1)</script></body></html>"],
      ["getarnt.txt", "<!DOCTYPE html><html><body><script>alert(1)</script></body></html>"],
      ["logo.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
      ["bild.png.svg", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
      ["daten.xml", '<?xml version="1.0"?><a/>'],
      ["code.php", "<?php echo 1;"],
      ["code.txt", "<?php echo 1;"],
      ["programm.exe", Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200)])],
      ["ohne-endung", PDF],
      ["bild.pdf", PNG],
      ["dokument.docx", PDF],
      ["kaputt.doc", Buffer.from("not an OLE file at all")],
      ["leer.txt", ""],
    ];
    for (const [name, data] of rejected) {
      const res = await owner.client.upload(url(), { name, data });
      expectError(res, 422, "validation");
      expect(res.body.fields.file, name).toEqual(expect.any(String));
    }
  });

  it("requires exactly one file in the field 'file'", async () => {
    const none = await owner.client.upload(url(), null, { extra: [{ field: "other", name: "a.pdf", data: PDF }] });
    expectError(none, 422, "validation");
    expect(none.body.fields.file).toBeDefined();
    const json = await owner.client.post(url(), { file: "a.pdf" });
    expectError(json, 422, "validation");
    const many = await owner.client.upload(url(), { name: "a.pdf", data: PDF, field: "file[]" }, { extra: [{ field: "file[]", name: "b.pdf", data: PDF }] });
    expectError(many, 422, "validation");
  });

  it("sanitises file names", async () => {
    const cases: Array<[string, string]> = [
      ["C:\\Users\\olga\\Bericht.pdf", "Bericht.pdf"],
      ["../../etc/Bericht.pdf", "Bericht.pdf"],
      ["Rechnung\u202Efdp.exe.pdf", "Rechnungfdp.exe.pdf"],
      ["Null\u200Bbreite\u0007.pdf", "Nullbreite.pdf"],
      ["  Zeilen\numbruch\t  und   Leerraum .pdf", "Zeilenumbruch und Leerraum.pdf"],
      ['Antrag "neu".pdf', 'Antrag "neu".pdf'],
      ["....pdf", "Datei.pdf"],
      [".pdf", "Datei.pdf"],
    ];
    for (const [name, expected] of cases) {
      const res = await owner.client.upload(url(), { name, data: PDF });
      expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(201);
      expect(res.body.attachment.name, name).toBe(expected);
    }
    const long = await owner.client.upload(url(), { name: `${"Ä".repeat(150)}.pdf`, data: PDF });
    expect(Buffer.byteLength(long.body.attachment.name)).toBeLessThanOrEqual(200);
    expect(long.body.attachment.name).toMatch(/^Ä+\.pdf$/);
  });

  it("lists attachments with usage and limits; unsaved uploads are unreferenced", async () => {
    const list = await listOf(owner.client, sessionId);
    const pdf = list.attachments.find((a: Json) => a.attachmentId === pdfRef.attachmentId);
    expect(pdf).toEqual({
      ...pdfRef,
      createdAt: expect.stringMatching(/Z$/),
      createdBy: { id: owner.id, name: "Olga", avatarUrl: null },
      referenced: false,
      inVersions: false,
    });
    expect(list.attachments.find((a: Json) => a.attachmentId === txtRef.attachmentId).createdBy).toEqual({ id: editor.id, name: "Emil", avatarUrl: null });
    const total = list.attachments.reduce((sum: number, a: Json) => sum + a.size, 0);
    expect(list.usage.sessionBytes).toBe(total);
    // Deduplicated: the same PDF content counts once for the owner.
    expect(list.usage.ownerBytes).toBeLessThan(total);
    expect(list.limits).toEqual({
      attachmentMaxBytes: 10 * MB,
      sessionQuotaBytes: 100 * MB,
      ownerQuotaBytes: 500 * MB,
      maxAttachmentsPerSession: 500,
      maxAttachmentsPerOwner: 10000,
    });
    // View: only attachments the plan uses, no owner usage.
    const viewList = await listOf(viewer.client, sessionId);
    expect(viewList.attachments).toEqual([]);
    expect(viewList.usage.ownerBytes).toBeNull();
    // Editors see the attachments the plan uses plus their own unsaved uploads (here: none used
    // yet), but not other people's unsaved uploads, nor the owner's (deduplicated) usage.
    const editList = await listOf(editor.client, sessionId);
    expect(editList.attachments.map((a: Json) => a.attachmentId)).toEqual([txtRef.attachmentId]);
    expect(editList.usage).toEqual({ sessionBytes: total, ownerBytes: null });
    expectError(await stranger.client.get(url()), 404, "not_found");
  });

  it("downloads with strict headers, ETag/304 and HEAD", async () => {
    const res = await owner.client.fetchRaw("GET", url(`/${pdfRef.attachmentId}`));
    expect(res.status).toBe(200);
    expect(res.bytes.equals(PDF)).toBe(true);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-length")).toBe(String(PDF.length));
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="Tagesordnung.pdf"; filename*=UTF-8''Tagesordnung.pdf`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox; frame-ancestors 'none'");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    const etag = res.headers.get("etag");
    expect(etag).toBe(`"${sha256(PDF)}"`);

    const text = await editor.client.fetchRaw("GET", url(`/${txtRef.attachmentId}`));
    expect(text.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(text.bytes.toString()).toBe("Hallo Welt\nZeile 2 äöü\n");

    const notModified = await owner.client.fetchRaw("GET", url(`/${pdfRef.attachmentId}`), { headers: { "If-None-Match": `W/"x", ${etag}` } });
    expect(notModified.status).toBe(304);
    expect(notModified.bytes.length).toBe(0);
    expect(notModified.headers.get("etag")).toBe(etag);
    const changed = await owner.client.fetchRaw("GET", url(`/${pdfRef.attachmentId}`), { headers: { "If-None-Match": '"other"' } });
    expect(changed.status).toBe(200);

    const head = await owner.client.fetchRaw("HEAD", url(`/${pdfRef.attachmentId}`));
    expect(head.status).toBe(200);
    expect(head.bytes.length).toBe(0);
    expect(head.headers.get("content-length")).toBe(String(PDF.length));
    expect(head.headers.get("content-disposition")).toMatch(/^attachment;/);
  });

  it("encodes non-ASCII names in Content-Disposition", async () => {
    const up = await owner.client.upload(url(), { name: 'Übersicht "Antrag" 2027.pdf', data: PDF });
    const res = await owner.client.fetchRaw("GET", url(`/${up.body.attachment.attachmentId}`));
    expect(res.headers.get("content-disposition")).toBe(
      `attachment; filename="_bersicht _Antrag_ 2027.pdf"; filename*=UTF-8''%C3%9Cbersicht%20%22Antrag%22%202027.pdf`,
    );
  });

  it("lets editors download their own fresh uploads, viewers only attachments the plan uses", async () => {
    const path = url(`/${pdfRef.attachmentId}`);
    // The owner's unsaved upload is not for editors; their own is.
    expectError(await editor.client.get(path), 404, "not_found");
    expect((await editor.client.fetchRaw("GET", url(`/${txtRef.attachmentId}`))).status).toBe(200);
    expectError(await viewer.client.get(path), 404, "not_found");
    expectError(await stranger.client.get(path), 404, "not_found");
    expectError(await admin.get(path), 404, "not_found");
    expectError(await new Client(server).get(path), 401, "unauthenticated");
    expectError(await owner.client.get(url("/aaaaaaaaaaaaaaaa")), 404, "not_found");
    expectError(await owner.client.get(url("/not-an-id")), 404, "not_found");

    await save(owner.client, sessionId, planWith([pdfRef, txtRef]));
    expect((await viewer.client.fetchRaw("GET", path)).status).toBe(200);
    expect((await editor.client.fetchRaw("GET", path)).status).toBe(200);
    const viewList = await listOf(viewer.client, sessionId);
    expect(viewList.attachments.map((a: Json) => a.attachmentId).sort()).toEqual([pdfRef.attachmentId, txtRef.attachmentId].sort());
    expect(viewList.attachments.every((a: Json) => a.referenced)).toBe(true);
  });

  it("keeps the reference state in sync with every save", async () => {
    const referenced = async () =>
      Object.fromEntries((await listOf(owner.client, sessionId)).attachments.map((a: Json) => [a.attachmentId, a.referenced]));
    expect((await referenced())[pdfRef.attachmentId]).toBe(true);

    // Removed from the plan: unreferenced (kept for the grace period), viewers lose access.
    await save(editor.client, sessionId, planWith([txtRef]));
    expect((await referenced())[pdfRef.attachmentId]).toBe(false);
    const row = server.sql("SELECT unreferenced_since FROM attachments WHERE session_id = ? AND id = ?", sessionId, pdfRef.attachmentId).rows[0];
    expect(row.unreferenced_since).toMatch(/Z$/);
    expectError(await viewer.client.get(url(`/${pdfRef.attachmentId}`)), 404, "not_found");

    // Undo: referenced again, anywhere in the data (here: on a second day).
    await save(owner.client, sessionId, planWith([txtRef], { days: [{ id: "d1" }, { id: "d2", items: [{ id: "x", fieldValues: { "f-files": [pdfRef] } }] }] }));
    expect((await referenced())[pdfRef.attachmentId]).toBe(true);
    await save(owner.client, sessionId, planWith([pdfRef, txtRef]));

    // An attachmentId inside a text value is not a reference.
    const fake = `notes: {"attachmentId":"${txtRef.attachmentId}"}`;
    await save(owner.client, sessionId, planWith([pdfRef], { items: [{ id: "i1", notes: fake, fieldValues: { "f-files": [pdfRef] } }] }));
    expect((await referenced())[txtRef.attachmentId]).toBe(false);
    await save(owner.client, sessionId, planWith([pdfRef, txtRef]));
    expect((await referenced())[txtRef.attachmentId]).toBe(true);
  });

  it("serves only referenced attachments through the public link", async () => {
    const on = await owner.client.post(`/api/sessions/${sessionId}/public-link`, { enabled: true });
    publicToken = on.body.publicToken;
    const anon = new Client(server);
    const pub = await anon.fetchRaw("GET", `/api/public/${publicToken}/attachments/${pdfRef.attachmentId}`);
    expect(pub.status).toBe(200);
    expect(pub.bytes.equals(PDF)).toBe(true);
    expect(pub.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(pub.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox; frame-ancestors 'none'");
    expect(pub.headers.get("cache-control")).toBe("private, no-cache");
    expect((await anon.fetchRaw("HEAD", `/api/public/${publicToken}/attachments/${pdfRef.attachmentId}`)).status).toBe(200);

    const unreferenced = (await listOf(owner.client, sessionId)).attachments.find((a: Json) => !a.referenced);
    expect(unreferenced).toBeDefined();
    expectError(await anon.get(`/api/public/${publicToken}/attachments/${unreferenced.attachmentId}`), 404, "not_found");
    expectError(await anon.get(`/api/public/${publicToken}/attachments/zzzz`), 404, "not_found");
    expectError(await anon.get(`/api/public/not-a-token/attachments/${pdfRef.attachmentId}`), 404, "not_found");
    // The listing is not public.
    expectError(await anon.get(`/api/public/${publicToken}/attachments`), 404, "not_found");

    const renewed = await owner.client.post(`/api/sessions/${sessionId}/public-link`, { enabled: true });
    expectError(await anon.get(`/api/public/${publicToken}/attachments/${pdfRef.attachmentId}`), 404, "not_found");
    publicToken = renewed.body.publicToken;
    expect((await anon.fetchRaw("GET", `/api/public/${publicToken}/attachments/${pdfRef.attachmentId}`)).status).toBe(200);
  });

  it("duplicates referenced attachments with the same ids and files", async () => {
    const copy = await owner.client.post(`/api/sessions/${sessionId}/duplicate`);
    expect(copy.status, JSON.stringify(copy.body)).toBe(201);
    const copyId = copy.body.session.id;
    const list = await listOf(owner.client, copyId);
    expect(list.attachments.map((a: Json) => a.attachmentId).sort()).toEqual([pdfRef.attachmentId, txtRef.attachmentId].sort());
    expect(list.attachments.every((a: Json) => a.referenced && a.createdBy.id === owner.id)).toBe(true);
    const res = await owner.client.fetchRaw("GET", `/api/sessions/${copyId}/attachments/${pdfRef.attachmentId}`);
    expect(res.bytes.equals(PDF)).toBe(true);
    // Deduplicated on disk and in the owner's usage.
    expect(list.usage.ownerBytes).toBe((await listOf(owner.client, sessionId)).usage.ownerBytes);

    // A viewer's copy belongs to the viewer and gets the referenced attachments.
    const viewerCopy = await viewer.client.post(`/api/sessions/${sessionId}/duplicate`);
    expect(viewerCopy.status).toBe(201);
    const viewerList = await listOf(viewer.client, viewerCopy.body.session.id);
    expect(viewerList.attachments).toHaveLength(2);
    expect(viewerList.usage.ownerBytes).toBe(PDF.length + Buffer.byteLength("Hallo Welt\nZeile 2 äöü\n"));
    expect((await viewer.client.del(`/api/sessions/${viewerCopy.body.session.id}`)).status).toBe(200);
    expect(existsSync(blobFile(server, PDF))).toBe(true);
    expect((await owner.client.del(`/api/sessions/${copyId}`)).status).toBe(200);
  });

  it("copies attachments on create with attachmentsFrom (session or public link)", async () => {
    // Only attachments the new data mentions are copied.
    const fromSession = await editor.client.post("/api/sessions", { data: planWith([pdfRef]), attachmentsFrom: { sessionId } });
    expect(fromSession.status, JSON.stringify(fromSession.body)).toBe(201);
    const list = await listOf(editor.client, fromSession.body.session.id);
    expect(list.attachments.map((a: Json) => a.attachmentId)).toEqual([pdfRef.attachmentId]);
    expect(list.attachments[0]).toMatchObject({ referenced: true, createdBy: { id: editor.id, name: "Emil" } });
    expect((await editor.client.fetchRaw("GET", `/api/sessions/${fromSession.body.session.id}/attachments/${pdfRef.attachmentId}`)).status).toBe(200);

    // Editors may also take over fresh (not yet saved) uploads of the source.
    const fresh = await editor.client.upload(url(), { name: "frisch.png", data: PNG });
    const withFresh = await editor.client.post("/api/sessions", { data: planWith([fresh.body.attachment]), attachmentsFrom: { sessionId } });
    expect((await listOf(editor.client, withFresh.body.session.id)).attachments).toHaveLength(1);
    // Viewers and the public link only get attachments the source uses.
    const viewerTry = await viewer.client.post("/api/sessions", { data: planWith([fresh.body.attachment, pdfRef]), attachmentsFrom: { sessionId } });
    expect((await listOf(viewer.client, viewerTry.body.session.id)).attachments.map((a: Json) => a.attachmentId)).toEqual([pdfRef.attachmentId]);
    const viaLink = await stranger.client.post("/api/sessions", { data: planWith([fresh.body.attachment, txtRef]), attachmentsFrom: { publicToken } });
    expect(viaLink.status).toBe(201);
    expect((await listOf(stranger.client, viaLink.body.session.id)).attachments.map((a: Json) => a.attachmentId)).toEqual([txtRef.attachmentId]);

    // Without attachmentsFrom nothing is copied.
    const plain = await owner.client.post("/api/sessions", { data: planWith([pdfRef]) });
    expect((await listOf(owner.client, plain.body.session.id)).attachments).toEqual([]);

    // Invalid sources: no access, unknown token, wrong shape.
    for (const attachmentsFrom of [
      { sessionId },
      { publicToken: "x".repeat(43) },
      { sessionId: "short" },
      { sessionId, publicToken },
      "abc",
      {},
    ]) {
      const res = await stranger.client.post("/api/sessions", { data: planWith([pdfRef]), attachmentsFrom });
      expectError(res, 422, "validation");
      expect(res.body.fields.attachmentsFrom, JSON.stringify(attachmentsFrom)).toBeDefined();
    }
  });

  it("deletes unused attachments on request: the owner any, editors only their own never-used uploads", async () => {
    const plan = planWith([pdfRef, txtRef]);
    const own = (await editor.client.upload(url(), { name: "eigen.txt", data: "nur vom Editor\n" })).body.attachment;
    const ownerFresh = (await owner.client.upload(url(), { name: "owner.txt", data: "von Olga\n" })).body.attachment;
    const path = (ref: Json) => url(`/${ref.attachmentId}`);

    expectError(await viewer.client.del(path(own)), 403, "forbidden");
    expectError(await stranger.client.del(path(own)), 404, "not_found");
    expectError(await new Client(server).del(path(own)), 401, "unauthenticated");
    expectError(await owner.client.del(url("/aaaaaaaaaaaaaaaa")), 404, "not_found");
    // Editors may not delete other people's uploads …
    expectError(await editor.client.del(path(ownerFresh)), 403, "forbidden");
    // … but their own, never used ones (the file goes with it).
    expect((await editor.client.del(path(own))).status).toBe(200);
    expectError(await editor.client.get(path(own)), 404, "not_found");
    expect(existsSync(blobFile(server, "nur vom Editor\n"))).toBe(false);

    // Attachments the plan uses cannot be deleted.
    expectError(await owner.client.del(path(pdfRef)), 409, "in_use");

    // Used once, then removed: kept for undo – only the owner may delete it early.
    const used = (await editor.client.upload(url(), { name: "benutzt.txt", data: "war im Plan\n" })).body.attachment;
    await save(editor.client, sessionId, planWith([pdfRef, txtRef, used]));
    await save(editor.client, sessionId, plan);
    expectError(await editor.client.del(path(used)), 403, "forbidden");
    expect((await owner.client.del(path(used))).status).toBe(200);
    expect((await owner.client.del(path(ownerFresh))).status).toBe(200);

    // The saved data is checked again under the lock: a stale "unreferenced" mark does not delete it.
    server.sql("UPDATE attachments SET unreferenced_since = ? WHERE session_id = ? AND id = ?", "2000-01-01T00:00:00Z", sessionId, txtRef.attachmentId);
    expectError(await owner.client.del(path(txtRef)), 409, "in_use");
    expect((await viewer.client.fetchRaw("GET", path(txtRef))).status).toBe(200);
  });

  it("removes never-used uploads of people who lose edit access", async () => {
    const pending = (await editor.client.upload(url(), { name: "offen.txt", data: "nie gespeichert 1\n" })).body.attachment;
    const kept = (await editor.client.upload(url(), { name: "gespeichert.txt", data: "gespeichert\n" })).body.attachment;
    const ownerPending = (await owner.client.upload(url(), { name: "olga.txt", data: "Olgas Upload\n" })).body.attachment;
    await save(editor.client, sessionId, planWith([pdfRef, txtRef, kept]));
    const ids = async () => (await listOf(owner.client, sessionId)).attachments.map((a: Json) => a.attachmentId);

    // Edit → view
    await owner.client.put(`/api/sessions/${sessionId}/shares/${editor.id}`, { permission: "view" });
    expect(await ids()).not.toContain(pending.attachmentId);
    expect(await ids()).toEqual(expect.arrayContaining([kept.attachmentId, ownerPending.attachmentId]));
    expect(existsSync(blobFile(server, "nie gespeichert 1\n"))).toBe(false);

    // Removed share, and leaving a session oneself
    await owner.client.put(`/api/sessions/${sessionId}/shares/${editor.id}`, { permission: "edit" });
    const second = (await editor.client.upload(url(), { name: "offen2.txt", data: "nie gespeichert 2\n" })).body.attachment;
    expect((await owner.client.del(`/api/sessions/${sessionId}/shares/${editor.id}`)).status).toBe(200);
    expect(await ids()).not.toContain(second.attachmentId);
    await owner.client.put(`/api/sessions/${sessionId}/shares/${editor.id}`, { permission: "edit" });
    const third = (await editor.client.upload(url(), { name: "offen3.txt", data: "nie gespeichert 3\n" })).body.attachment;
    expect((await editor.client.del(`/api/sessions/${sessionId}/shares/me`)).status).toBe(200);
    expect(await ids()).not.toContain(third.attachmentId);

    await owner.client.put(`/api/sessions/${sessionId}/shares/${editor.id}`, { permission: "edit" });
    await save(owner.client, sessionId, planWith([pdfRef, txtRef]));
    expect((await owner.client.del(url(`/${ownerPending.attachmentId}`))).status).toBe(200);
    expect((await owner.client.del(url(`/${kept.attachmentId}`))).status).toBe(200);
  });

  it("saves the data and the reference state together", async () => {
    // Saving references a fresh upload: viewers can download it right after the PUT.
    const fresh = (await owner.client.upload(url(), { name: "sofort.pdf", data: PDF })).body.attachment;
    await save(owner.client, sessionId, planWith([pdfRef, txtRef, fresh]));
    expect((await viewer.client.fetchRaw("GET", url(`/${fresh.attachmentId}`))).status).toBe(200);
    const row = server.sql("SELECT unreferenced_since, ever_referenced FROM attachments WHERE session_id = ? AND id = ?", sessionId, fresh.attachmentId).rows[0];
    expect(row.unreferenced_since).toBeNull();
    expect(Number(row.ever_referenced)).toBe(1);
    await save(owner.client, sessionId, planWith([pdfRef, txtRef]));
    expect((await owner.client.del(url(`/${fresh.attachmentId}`))).status).toBe(200);
  });

  it("deletes attachments with the session and frees files nobody references", async () => {
    const own = await owner.client.post("/api/sessions", { data: planWith([]) });
    const ownId = own.body.session.id;
    const unique = "nur in dieser Session\n";
    const up = await owner.client.upload(`/api/sessions/${ownId}/attachments`, { name: "einmalig.txt", data: unique });
    expect(up.status).toBe(201);
    await owner.client.upload(`/api/sessions/${ownId}/attachments`, { name: "geteilt.pdf", data: PDF });
    expect(existsSync(blobFile(server, unique))).toBe(true);

    expect((await owner.client.del(`/api/sessions/${ownId}`)).status).toBe(200);
    expect(server.sql("SELECT COUNT(*) AS n FROM attachments WHERE session_id = ?", ownId).rows[0].n).toBe(0);
    expect(existsSync(blobFile(server, unique))).toBe(false);
    // Still referenced by other sessions.
    expect(existsSync(blobFile(server, PDF))).toBe(true);
  });

  it("garbage-collects only after the grace period (default 168 h)", async () => {
    const before = server.sql("SELECT COUNT(*) AS n FROM attachments").rows[0].n;
    expect(server.cli("gc-attachments")).toMatch(/Anhänge gelöscht: 0/);
    expect(server.sql("SELECT COUNT(*) AS n FROM attachments").rows[0].n).toBe(before);

    // Pretend the unreferenced uploads are older than the grace period.
    const unique = "läuft ab\n";
    const up = await owner.client.upload(url(), { name: "alt.txt", data: unique });
    server.sql("UPDATE attachments SET unreferenced_since = ? WHERE session_id = ? AND id = ?", "2000-01-01T00:00:00Z", sessionId, up.body.attachment.attachmentId);
    const out = server.cli("gc-attachments");
    expect(out).toMatch(/Anhänge gelöscht: 1, freigegebene Dateien: 1/);
    expect(existsSync(blobFile(server, unique))).toBe(false);
    expectError(await owner.client.get(url(`/${up.body.attachment.attachmentId}`)), 404, "not_found");
    // Referenced attachments are never collected.
    expect((await owner.client.fetchRaw("GET", url(`/${pdfRef.attachmentId}`))).status).toBe(200);
  });

  it("keeps never-used uploads for at most 24 h, removed attachments for the whole grace period", async () => {
    const neverUsed = (await owner.client.upload(url(), { name: "nie.txt", data: "nie verwendet\n" })).body.attachment;
    const removed = (await owner.client.upload(url(), { name: "entfernt.txt", data: "entfernt\n" })).body.attachment;
    await save(owner.client, sessionId, planWith([pdfRef, txtRef, removed]));
    await save(owner.client, sessionId, planWith([pdfRef, txtRef]));
    const dayAgo = new Date(Date.now() - 25 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, "Z");
    for (const ref of [neverUsed, removed]) {
      server.sql("UPDATE attachments SET unreferenced_since = ? WHERE session_id = ? AND id = ?", dayAgo, sessionId, ref.attachmentId);
    }
    expect(server.cli("gc-attachments")).toMatch(/Anhänge gelöscht: 1, freigegebene Dateien: 1/);
    expectError(await owner.client.get(url(`/${neverUsed.attachmentId}`)), 404, "not_found");
    expect((await owner.client.fetchRaw("GET", url(`/${removed.attachmentId}`))).status).toBe(200);
    expect((await owner.client.del(url(`/${removed.attachmentId}`))).status).toBe(200);
  });

  it("does not collect attachments the saved data still uses (stale reference state)", async () => {
    // As if the reference sync after a save had failed: the row says "unused" for ages.
    server.sql("UPDATE attachments SET unreferenced_since = ? WHERE session_id = ? AND id = ?", "2000-01-01T00:00:00Z", sessionId, pdfRef.attachmentId);
    expectError(await viewer.client.get(url(`/${pdfRef.attachmentId}`)), 404, "not_found");
    expect(server.cli("gc-attachments")).toMatch(/Anhänge gelöscht: 0/);
    // The GC checked the data, found the reference and repaired the state.
    expect((await viewer.client.fetchRaw("GET", url(`/${pdfRef.attachmentId}`))).status).toBe(200);
  });

  it("reconciles files without references and stale temporary files (--full)", () => {
    const orphan = "a".repeat(64);
    mkdirSync(join(server.dataDir, "blobs", "aa"), { recursive: true });
    writeFileSync(join(server.dataDir, "blobs", "aa", orphan), "verwaist");
    const staging = join(server.dataDir, "blobs", "tmp");
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, "old.part"), "x");
    writeFileSync(join(staging, "new.part"), "x");
    const old = new Date(Date.now() - 2 * 3600 * 1000);
    utimesSync(join(staging, "old.part"), old, old);

    const out = server.cli("gc-attachments", "--full");
    expect(out).toMatch(/1 Dateien ohne Verweis und 1 verwaiste temporäre Dateien/);
    expect(existsSync(join(server.dataDir, "blobs", "aa", orphan))).toBe(false);
    expect(readdirSync(staging)).toEqual(["new.part"]);
    expect(existsSync(blobFile(server, PDF))).toBe(true);
  });
});

// ── Limits and quotas ────────────────────────────────────────────────────────

describe("attachment limits and quotas", () => {
  let server: TestServer;
  let owner: { id: number; client: Client };
  let other: { id: number; client: Client };

  beforeAll(async () => {
    server = await startServer({
      SP_ATTACHMENT_MAX_BYTES: "1000",
      SP_ATTACHMENT_SESSION_QUOTA: "2500",
      SP_ATTACHMENT_USER_QUOTA: "4K",
    });
    const admin = await setupAdmin(server);
    owner = await createUser(server, admin, "olga");
    other = await createUser(server, admin, "otto");
  });
  afterAll(async () => {
    await server?.stop();
  });

  const text = (seed: string, size: number) => (seed + "\n").repeat(Math.ceil(size / (seed.length + 1))).slice(0, size);

  it("reports and enforces SP_ATTACHMENT_MAX_BYTES (413)", async () => {
    expect((await new Client(server).get("/api/auth/state")).body.limits).toEqual({ attachmentMaxBytes: 1000 });
    const s = await owner.client.post("/api/sessions", {});
    const id = s.body.session.id;
    expect((await owner.client.upload(`/api/sessions/${id}/attachments`, { name: "ok.txt", data: text("a", 1000) })).status).toBe(201);
    const big = await owner.client.upload(`/api/sessions/${id}/attachments`, { name: "big.txt", data: text("b", 1001) });
    expectError(big, 413, "payload_too_large");
    expect(big.body.fields.file).toMatch(/1000 Byte/);
    expect((await owner.client.get(`/api/sessions/${id}/attachments`)).body.limits).toMatchObject({
      attachmentMaxBytes: 1000,
      sessionQuotaBytes: 2500,
      ownerQuotaBytes: 4096,
    });
    expect((await owner.client.del(`/api/sessions/${id}`)).status).toBe(200);
  });

  it("enforces the session quota", async () => {
    const s = await owner.client.post("/api/sessions", {});
    const id = s.body.session.id;
    expect((await owner.client.upload(`/api/sessions/${id}/attachments`, { name: "1.txt", data: text("c", 900) })).status).toBe(201);
    expect((await owner.client.upload(`/api/sessions/${id}/attachments`, { name: "2.txt", data: text("d", 900) })).status).toBe(201);
    const third = await owner.client.upload(`/api/sessions/${id}/attachments`, { name: "3.txt", data: text("e", 900) });
    expectError(third, 422, "validation");
    expect(third.body.fields.file).toMatch(/Session/);
    expect(existsSync(blobFile(server, text("e", 900)))).toBe(false);
    expect(readdirSync(join(server.dataDir, "blobs", "tmp"))).toEqual([]);
    expect((await owner.client.del(`/api/sessions/${id}`)).status).toBe(200);
  });

  it("enforces the owner quota, counting identical files once", async () => {
    const a = (await owner.client.post("/api/sessions", {})).body.session.id;
    const b = (await owner.client.post("/api/sessions", {})).body.session.id;
    const files = ["f", "g", "h", "i"].map((seed) => text(seed, 1000));
    for (const [i, data] of files.slice(0, 2).entries()) {
      expect((await owner.client.upload(`/api/sessions/${a}/attachments`, { name: `${i}.txt`, data })).status).toBe(201);
    }
    for (const [i, data] of files.slice(2, 4).entries()) {
      expect((await owner.client.upload(`/api/sessions/${b}/attachments`, { name: `${i}.txt`, data })).status).toBe(201);
    }
    expect((await owner.client.get(`/api/sessions/${a}/attachments`)).body.usage).toEqual({ sessionBytes: 2000, ownerBytes: 4000 });
    // The same content again costs nothing …
    const c = (await owner.client.post("/api/sessions", {})).body.session.id;
    expect((await owner.client.upload(`/api/sessions/${c}/attachments`, { name: "kopie.txt", data: files[0] })).status).toBe(201);
    // … new content exceeds 4 KB.
    const over = await owner.client.upload(`/api/sessions/${c}/attachments`, { name: "neu.txt", data: text("j", 200) });
    expectError(over, 422, "validation");
    expect(over.body.fields.file).toMatch(/Speicherplatz/);

    // Uploads of people with edit rights count against the owner.
    await owner.client.put(`/api/sessions/${a}/shares/${other.id}`, { permission: "edit" });
    expectError(await other.client.upload(`/api/sessions/${a}/attachments`, { name: "x.txt", data: text("k", 200) }), 422, "validation");

    // A copy into another person's account counts against that person (rolled back as a whole).
    const refs = (await owner.client.get(`/api/sessions/${a}/attachments`)).body.attachments.map((x: Json) => ({
      attachmentId: x.attachmentId,
      name: x.name,
      size: x.size,
      mime: x.mime,
    }));
    await save(owner.client, a, planWith(refs));
    for (const seeds of [["l", "m"], ["n"]]) {
      const own = (await other.client.post("/api/sessions", {})).body.session.id;
      for (const seed of seeds) {
        expect((await other.client.upload(`/api/sessions/${own}/attachments`, { name: `${seed}.txt`, data: text(seed, 1000) })).status).toBe(201);
      }
    }
    const before = (await other.client.get("/api/sessions")).body.sessions.length;
    const copy = await other.client.post("/api/sessions", { data: planWith(refs), attachmentsFrom: { sessionId: a } });
    expectError(copy, 422, "validation");
    expect(copy.body.fields.attachmentsFrom).toMatch(/Speicherplatz/);
    expect((await other.client.get("/api/sessions")).body.sessions.length).toBe(before);
    expectError(await other.client.post(`/api/sessions/${a}/duplicate`), 422, "validation");
    expect((await other.client.get("/api/sessions")).body.sessions.length).toBe(before);
  });
});

describe("attachment quotas for transfers, other people's uploads and many rows", () => {
  let server: TestServer;
  let admin: Client;
  let anna: { id: number; client: Client };
  let bert: { id: number; client: Client };

  beforeAll(async () => {
    server = await startServer({
      SP_ATTACHMENT_MAX_BYTES: "2000",
      SP_ATTACHMENT_USER_QUOTA: "3000",
      SP_MAX_SESSIONS_PER_USER: "4",
    });
    admin = await setupAdmin(server);
    anna = await createUser(server, admin, "anna");
    bert = await createUser(server, admin, "bert");
  });
  afterAll(async () => {
    await server?.stop();
  });

  const text = (seed: string, size: number) => (seed + "\n").repeat(Math.ceil(size / (seed.length + 1))).slice(0, size);
  const sessionWith = async (who: { client: Client }, files: Array<[string, number]>) => {
    const id = (await who.client.post("/api/sessions", {})).body.session.id;
    const refs = [];
    for (const [seed, size] of files) {
      const res = await who.client.upload(`/api/sessions/${id}/attachments`, { name: `${seed}.txt`, data: text(seed, size) });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      refs.push(res.body.attachment);
    }
    await save(who.client, id, planWith(refs));
    return id;
  };
  const ownerOf = (id: string) => Number(server.sql("SELECT owner_id FROM sessions WHERE id = ?", id).rows[0].owner_id);

  it("checks the new owner's quota when transferring a session with attachments", async () => {
    await sessionWith(bert, [["b", 1000]]);
    const fits = await sessionWith(anna, [["a", 1500]]);
    const tooBig = await sessionWith(anna, [["c", 1400]]);
    expect((await anna.client.post(`/api/sessions/${fits}/transfer`, { userId: bert.id })).status).toBe(200);
    // 2500 + 1400 > 3000: refused, nothing changes.
    const refused = await anna.client.post(`/api/sessions/${tooBig}/transfer`, { userId: bert.id });
    expectError(refused, 422, "validation");
    expect(refused.body.fields.userId).toMatch(/Speicherplatz/);
    expect(ownerOf(tooBig)).toBe(anna.id);
    expect((await bert.client.get(`/api/sessions/${tooBig}`)).status).toBe(404);
    // Sessions without new files still fit (also identical files: they cost nothing).
    const same = await sessionWith(anna, [["a", 1500]]);
    expect((await anna.client.post(`/api/sessions/${same}/transfer`, { userId: bert.id })).status).toBe(200);
  });

  it("checks the new owner's session limit when transferring", async () => {
    // Bert owns 3 sessions now; the limit is 4.
    const empty = (await anna.client.post("/api/sessions", {})).body.session.id;
    expect((await anna.client.post(`/api/sessions/${empty}/transfer`, { userId: bert.id })).status).toBe(200);
    const another = (await admin.post("/api/sessions", {})).body.session.id;
    const res = await admin.post(`/api/sessions/${another}/transfer`, { userId: bert.id });
    expectError(res, 422, "validation");
    expect(res.body.fields.userId).toMatch(/Höchstzahl/);
    expect(ownerOf(another)).not.toBe(bert.id);
  });

  it("does not reveal whether the owner stores a file elsewhere", async () => {
    // Anna: 1400 (session "c") + a private file of 1000 bytes = 2400 of 3000.
    const priv = await sessionWith(anna, [["geheim", 1000]]);
    const shared = (await anna.client.post("/api/sessions", {})).body.session.id;
    await anna.client.put(`/api/sessions/${shared}/shares/${bert.id}`, { permission: "edit" });
    const before = (await anna.client.get(`/api/sessions/${shared}/attachments`)).body.usage.ownerBytes;
    expect(before).toBe(2400);
    expect((await bert.client.get(`/api/sessions/${shared}/attachments`)).body.usage.ownerBytes).toBeNull();
    // For others, a file counts in full unless it is already in this session: the guess is refused
    // exactly like any other file of that size would be …
    const guess = await bert.client.upload(`/api/sessions/${shared}/attachments`, { name: "g.txt", data: text("geheim", 1000) });
    expectError(guess, 422, "validation");
    const other = await bert.client.upload(`/api/sessions/${shared}/attachments`, { name: "o.txt", data: text("anders", 1000) });
    expectError(other, 422, "validation");
    // … while the owner's own upload of an identical file costs nothing.
    expect((await anna.client.upload(`/api/sessions/${shared}/attachments`, { name: "g.txt", data: text("geheim", 1000) })).status).toBe(201);
    // Inside the same session, identical files are free for everybody.
    expect((await bert.client.upload(`/api/sessions/${shared}/attachments`, { name: "g2.txt", data: text("geheim", 1000) })).status).toBe(201);
    expect((await anna.client.del(`/api/sessions/${priv}`)).status).toBe(200);
  });

  it("limits the number of attachment rows per owner", async () => {
    const carla = await createUser(server, admin, "carla");
    const bulk = (await carla.client.post("/api/sessions", {})).body.session.id;
    const hash = sha256("bulk");
    // 10 000 rows (as many copies would create), inserted directly: 500 rows, then 19 copies
    // of them with another first letter of the id.
    const columns = "session_id, id, blob_sha256, name, mime, size, created_at, created_by, unreferenced_since, ever_referenced";
    const values = Array.from({ length: 500 }, (_, i) => `('${bulk}', 'a${String(i).padStart(15, "0")}', '${hash}', 'x.txt', 'text/plain', 1, '2026-01-01T00:00:00Z', NULL, NULL, 1)`);
    server.sql(`INSERT INTO attachments (${columns}) VALUES ${values.join(", ")}`);
    for (const letter of "bcdefghijklmnopqrst") {
      server.sql(`INSERT INTO attachments (${columns}) SELECT session_id, REPLACE(id, 'a', '${letter}'), blob_sha256, name, mime, size, created_at, created_by, unreferenced_since, ever_referenced FROM attachments WHERE session_id = ? AND id LIKE 'a%'`, bulk);
    }
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM attachments WHERE session_id = ?", bulk).rows[0].n)).toBe(10000);
    const next = (await carla.client.post("/api/sessions", {})).body.session.id;
    const res = await carla.client.upload(`/api/sessions/${next}/attachments`, { name: "n.txt", data: "neu\n" });
    expectError(res, 422, "validation");
    expect(res.body.fields.file).toMatch(/10\.000 Anhänge/);
    // Transfers into the account are refused the same way.
    const withFile = await sessionWith(anna, [["z", 10]]);
    const transfer = await anna.client.post(`/api/sessions/${withFile}/transfer`, { userId: carla.id });
    expectError(transfer, 422, "validation");
    expect(transfer.body.fields.userId).toMatch(/10\.000 Anhänge/);
    expect((await carla.client.del(`/api/sessions/${bulk}`)).status).toBe(200);
    expect((await carla.client.upload(`/api/sessions/${next}/attachments`, { name: "n.txt", data: "neu\n" })).status).toBe(201);
  });
});

describe("attachment limits from php.ini and disabled uploads", () => {
  let small: TestServer;
  let disabled: TestServer;

  beforeAll(async () => {
    small = await startServer({}, { ini: { upload_max_filesize: "50K", post_max_size: "100K" } });
    disabled = await startServer({ SP_ATTACHMENT_MAX_BYTES: "0" });
  });
  afterAll(async () => {
    await small?.stop();
    await disabled?.stop();
  });

  it("caps the limit at upload_max_filesize and post_max_size minus 64 KB", async () => {
    expect((await new Client(small).get("/api/auth/state")).body.limits.attachmentMaxBytes).toBe(36 * 1024);
    const admin = await setupAdmin(small);
    const id = (await admin.post("/api/sessions", {})).body.session.id;
    const path = `/api/sessions/${id}/attachments`;
    expect((await admin.upload(path, { name: "ok.txt", data: "o".repeat(36 * 1024) })).status).toBe(201);
    expectError(await admin.upload(path, { name: "app.txt", data: "a".repeat(40 * 1024) }), 413, "payload_too_large");
    // Above upload_max_filesize: PHP reports UPLOAD_ERR_INI_SIZE.
    expectError(await admin.upload(path, { name: "ini.txt", data: "i".repeat(60 * 1024) }), 413, "payload_too_large");
    // Above post_max_size: PHP drops the whole body.
    const post = await admin.upload(path, { name: "post.txt", data: "p".repeat(150 * 1024) });
    expectError(post, 413, "payload_too_large");
    expect(post.body.fields.file).toBeDefined();
  });

  it("rejects uploads when SP_ATTACHMENT_MAX_BYTES is 0", async () => {
    expect((await new Client(disabled).get("/api/auth/state")).body.limits).toEqual({ attachmentMaxBytes: 0 });
    const admin = await setupAdmin(disabled);
    const id = (await admin.post("/api/sessions", {})).body.session.id;
    const res = await admin.upload(`/api/sessions/${id}/attachments`, { name: "a.pdf", data: PDF });
    expectError(res, 422, "validation");
    expect(res.body.fields.file).toMatch(/deaktiviert/);
  });
});

describe("attachment GC with a short grace period", () => {
  let server: TestServer;

  beforeAll(async () => {
    // 0.001 h ≈ 4 s
    server = await startServer({ SP_ATTACHMENT_GRACE_HOURS: "0.001" });
  });
  afterAll(async () => {
    await server?.stop();
  });

  it("deletes unreferenced attachments after the grace period and frees their files", async () => {
    const admin = await setupAdmin(server);
    const id = (await admin.post("/api/sessions", {})).body.session.id;
    const path = `/api/sessions/${id}/attachments`;
    const keep = (await admin.upload(path, { name: "bleibt.pdf", data: PDF })).body.attachment;
    const shared = (await admin.upload(path, { name: "geteilt.png", data: PNG })).body.attachment;
    const drop = (await admin.upload(path, { name: "weg.png", data: PNG })).body.attachment;
    const gone = (await admin.upload(path, { name: "weg.txt", data: "weg\n" })).body.attachment;
    await save(admin, id, planWith([keep, shared, drop, gone]));
    await save(admin, id, planWith([keep, shared]));
    // Uploads that were never saved are kept for at least an hour, however short the grace period.
    const fresh = (await admin.upload(path, { name: "frisch.txt", data: "frisch\n" })).body.attachment;
    expect(server.cli("gc-attachments")).toMatch(/Anhänge gelöscht: 0/);

    await new Promise((resolve) => setTimeout(resolve, 5200));
    expect(server.cli("gc-attachments")).toMatch(/Anhänge gelöscht: 2, freigegebene Dateien: 1/);
    const ids = (await admin.get(path)).body.attachments.map((a: Json) => a.attachmentId).sort();
    expect(ids).toEqual([keep.attachmentId, shared.attachmentId, fresh.attachmentId].sort());
    expect((await admin.fetchRaw("GET", `${path}/${fresh.attachmentId}`)).status).toBe(200);
    expect(existsSync(blobFile(server, "weg\n"))).toBe(false);
    // Same content as a referenced attachment: the file stays.
    expect(existsSync(blobFile(server, PNG))).toBe(true);
    expectError(await admin.get(`${path}/${drop.attachmentId}`), 404, "not_found");
    expectError(await admin.get(`${path}/${gone.attachmentId}`), 404, "not_found");
    expect((await admin.fetchRaw("GET", `${path}/${keep.attachmentId}`)).status).toBe(200);
  });
});
