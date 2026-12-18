import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { upgradePlanDataWithReport } from "@/lib/plan-upgrade";
import { randomUpgradeCase, seededRandom } from "@/test/plan-upgrade-random";
import { Client, repoRoot, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * Datenformat-Umstellung (wave 6): api/_lib/plan_upgrade.php and
 * src/lib/plan-upgrade.ts must give identical results for every input.
 *  - PHP unit runner: golden fixtures, idempotence, independent check, numbers, fast path.
 *  - The same golden fixtures through TypeScript.
 *  - Cross-language property test: seeded random legacy plans through both;
 *    decoded results and reports deep-equal, PHP invariants hold.
 *  - The server's entry and exit points (REST create/PUT/GET, public and agenda
 *    link, non-owners with hidden fields, stale clients) and the defaults of a
 *    new session.
 */

const fixtureDir = join(repoRoot, "tests/api/fixtures/plan-upgrade");
const fixtures = readdirSync(fixtureDir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(join(fixtureDir, f), "utf8")));

describe("plan upgrade (PHP ↔ TypeScript)", () => {
  it("passes the PHP unit tests (tests/api/plan-upgrade-unit.php)", () => {
    let output = "";
    try {
      output = execFileSync("php", [join(repoRoot, "tests/api/plan-upgrade-unit.php")], { cwd: repoRoot, encoding: "utf8" });
    } catch (error) {
      const failed = error as { stdout?: Buffer | string; stderr?: Buffer | string };
      throw new Error(`plan-upgrade-unit.php failed:\n${failed.stdout?.toString() ?? ""}\n${failed.stderr?.toString() ?? ""}`);
    }
    expect(output).toMatch(/\n\d+ bestanden, 0 fehlgeschlagen/);
  });

  it.each(fixtures.map((fx) => [fx.name, fx]))("TypeScript matches the golden fixture %s", (_name, fx) => {
    const { data, report } = upgradePlanDataWithReport(fx.input, fx.options ?? {});
    expect(data).toEqual(fx.expected);
    expect(report).toEqual(fx.report);
  });

  it("gives identical results in PHP and TypeScript for 400 random legacy plans", () => {
    const rnd = seededRandom(20261218);
    const cases = Array.from({ length: 400 }, () => randomUpgradeCase(rnd));
    // The 100 000-character guard (code points in both languages) and reserved ids.
    const field = { id: "material-field", name: "Material", type: "longtext" };
    const options = { maxFields: 20, dropLibraryMaterial: true };
    cases.push(
      { input: { fields: [field], items: [{ id: "a", material: "Beamer", fieldValues: { "material-field": "a".repeat(99_992) } }] }, options },
      { input: { fields: [field], items: [{ id: "a", material: "Beamer", fieldValues: { "material-field": "a".repeat(99_991) } }] }, options },
      { input: { fields: [field], items: [{ id: "a", material: "b".repeat(49_999), fieldValues: { "material-field": "🎤".repeat(49_999) } }] }, options },
      { input: { fields: [field], items: [{ id: "a", material: "bb".repeat(25_000), fieldValues: { "material-field": "🎤".repeat(49_999) } }] }, options },
      { input: { fields: [field], items: [{ id: "a", material: "x", fieldValues: { "material-field": "ä".repeat(99_997) } }] }, options },
      { input: { fields: [field], items: [{ id: "a", material: "x" }] }, options: { ...options, reservedIds: ["material-field"] } },
    );
    const dir = mkdtempSync(join(tmpdir(), "plan-upgrade-"));
    try {
      const file = join(dir, "cases.json");
      writeFileSync(file, JSON.stringify(cases));
      const output = execFileSync("php", [join(repoRoot, "tests/api/plan-upgrade-unit.php"), "--batch", file], {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      const php = JSON.parse(output) as Array<{ data: unknown; report: unknown; problem: string | null }>;
      expect(php).toHaveLength(cases.length);
      let converted = 0;
      const seen = new Set<string>();
      cases.forEach((c, i) => {
        const ts = upgradePlanDataWithReport(c.input, c.options);
        const context = `case ${i}: ${JSON.stringify(c)}`;
        expect(php[i].problem, context).toBeNull();
        // Compare decoded JSON (key order may differ between the languages).
        expect(php[i].data, context).toEqual(JSON.parse(JSON.stringify(ts.data)));
        expect(php[i].report, context).toEqual(ts.report);
        if (ts.report.materialTarget !== null) converted++;
        seen.add(String(ts.report.materialTarget));
        if (ts.report.materialDropped > 0) seen.add("dropped");
        if (ts.report.textFields.length > 0) seen.add("text");
        if (ts.report.materialFieldId?.startsWith("material-field-")) seen.add("variant");
      });
      // The generator must actually exercise every path.
      expect(converted).toBeGreaterThan(100);
      expect([...seen].sort()).toEqual(["dropped", "existing", "field", "notes", "null", "text", "variant"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };

/** A block in the format up to wave 5 (material on every item). */
const legacyBlock = (id: string, extra: Json = {}): Json => ({ id, type: "block", title: id, duration: 10, notes: "", material: "", blockTypeId: null, ...extra });

describe("plan upgrade on the server's entry and exit points", () => {
  let server: TestServer;
  let olga: { id: number; client: Client };
  let erik: { id: number; client: Client };

  beforeAll(async () => {
    server = await startServer();
    const admin = new Client(server);
    expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
    const create = async (key: string, name: string) => {
      const res = await admin.post("/api/admin/users", { name, email: `${key}@example.org`, role: "user", password: PW });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const client = new Client(server);
      expect((await client.login(`${key}@example.org`, PW)).status).toBe(200);
      return { id: res.body.user.id as number, client };
    };
    olga = await create("olga", "Olga");
    erik = await create("erik", "Erik");
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("gives a session created without data the defaults of a new session, and none to imports and copies", async () => {
    const empty = await olga.client.post("/api/sessions", {});
    expect(empty.status, JSON.stringify(empty.body)).toBe(201);
    expect(empty.body.session.data.fields).toEqual([{ id: "text-field", name: "Regie", type: "longtext", width: "half" }]);
    expect(empty.body.session.data.builtinFields).toEqual({ notes: { width: "half" } });
    const imported = await olga.client.post("/api/sessions", { data: workshop("Import", { items: [legacyBlock("a")] }), origin: "import" });
    expect(imported.body.session.data).not.toHaveProperty("fields");
    expect(imported.body.session.data).not.toHaveProperty("builtinFields");
    expect(imported.body.session.data.items[0]).not.toHaveProperty("material");
    const copy = await olga.client.post(`/api/sessions/${empty.body.session.id}/duplicate`, { title: "Kopie" });
    expect(copy.body.session.data.fields).toEqual(empty.body.session.data.fields);
  });

  it("stores a stale client's PUT in the old format upgraded; the activity names only the real edit", async () => {
    const created = await olga.client.post("/api/sessions", {
      data: workshop("Veraltet", { builtinFields: { material: { enabled: true } }, items: [legacyBlock("a", { material: "Beamer" }), legacyBlock("b")] }),
    });
    const id = created.body.session.id as string;
    expect(created.body.session.data.items[0].fieldValues).toEqual({ "material-field": "Beamer" });
    // An open tab with the old bundle still sends material and builtinFields.material.
    const stale = workshop("Veraltet", { builtinFields: { material: { enabled: true } }, items: [legacyBlock("a", { material: "Beamer", duration: 20 }), legacyBlock("b")] });
    stale.persons = created.body.session.data.persons; // the owner's person, listed at creation (wave 6)
    const saved = await olga.client.put(`/api/sessions/${id}`, { data: stale, baseVersion: 1 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const row = server.sql("SELECT data_json FROM sessions WHERE id = ?", id).rows[0].data_json as string;
    expect(row).not.toContain('"material":');
    const data = JSON.parse(row);
    expect(data.items[0]).toMatchObject({ duration: 20, fieldValues: { "material-field": "Beamer" } });
    expect(data.fields).toEqual([{ id: "material-field", name: "Material", type: "longtext", width: "half" }]);
    const activity = (await olga.client.get(`/api/sessions/${id}/activity`)).body;
    expect(activity.entries[0].changes).toEqual([{ type: "item.duration", itemId: "a", title: "a", from: 10, to: 20 }]);
  });

  it("upgrades a row in the old format on every read (owner, editor, public link) without writing it; the agenda has no material", async () => {
    const created = await olga.client.post("/api/sessions", { data: workshop("Lesen", { items: [legacyBlock("a")] }) });
    const id = created.body.session.id as string;
    expect((await olga.client.put(`/api/sessions/${id}/shares/${erik.id}`, { permission: "edit" })).status).toBe(200);
    // As a not yet migrated row (deploy window): written directly.
    const legacy = JSON.stringify(workshop("Lesen", {
      fields: [{ id: "f-room", name: "Raum", type: "text" }, { id: "f-secret", name: "Geheim", type: "longtext", visibleTo: {} }],
      items: [legacyBlock("a", { material: "Beamer", fieldValues: { "f-room": "Saal", "f-secret": "GEHEIM" } })],
    }));
    server.sql("UPDATE sessions SET data_json = ? WHERE id = ?", legacy, id);
    const asOwner = (await olga.client.get(`/api/sessions/${id}`)).body.session.data;
    expect(asOwner.fields.map((f: Json) => [f.id, f.type])).toEqual([["f-room", "longtext"], ["f-secret", "longtext"], ["material-field", "longtext"]]);
    expect(asOwner.items[0].fieldValues).toEqual({ "f-room": "Saal", "f-secret": "GEHEIM", "material-field": "Beamer" });
    // The editor gets the upgraded data, redacted after the upgrade (the field „Material“ exists before redaction).
    const asEditor = (await erik.client.get(`/api/sessions/${id}`)).body.session;
    expect(asEditor.data.items[0].fieldValues).toEqual({ "f-room": "Saal", "material-field": "Beamer" });
    expect(asEditor.hiddenFieldCount).toBe(1);
    const publicToken = (await olga.client.post(`/api/sessions/${id}/public-link`, { enabled: true })).body.publicToken;
    const pub = (await new Client(server).get(`/api/public/${publicToken}`)).body.session.data;
    expect(pub.items[0].fieldValues).toEqual({ "f-room": "Saal", "material-field": "Beamer" });
    const agendaToken = (await olga.client.post(`/api/sessions/${id}/agenda-link`, { enabled: true })).body.agendaToken;
    const agenda = (await new Client(server).get(`/api/agenda/${agendaToken}`)).body.session.data;
    expect(agenda.items[0]).not.toHaveProperty("material");
    expect(JSON.stringify(agenda)).not.toContain("Beamer");
    // Reading wrote nothing.
    expect(server.sql("SELECT data_json FROM sessions WHERE id = ?", id).rows[0].data_json).toBe(legacy);
    // The report sees it (read-only).
    expect(server.cli("data-upgrade-report")).toMatch(/Sessions im alten Format: +1\b/);
  });

  it("puts a stale editor's material into the notes when hidden fields fill the 20 (no 422)", async () => {
    const fields = [
      ...Array.from({ length: 19 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, type: "longtext" })),
      { id: "f-owner", name: "Nur Olga", type: "longtext", visibleTo: {} },
    ];
    const created = await olga.client.post("/api/sessions", { data: workshop("Voll", { fields, items: [legacyBlock("a")] }) });
    const id = created.body.session.id as string;
    expect((await olga.client.put(`/api/sessions/${id}/shares/${erik.id}`, { permission: "edit" })).status).toBe(200);
    const seen = (await erik.client.get(`/api/sessions/${id}`)).body.session;
    expect(seen.data.fields).toHaveLength(19);
    // Erik's old tab sends material: with the hidden field the session has 20 fields → notes.
    const items = [{ ...seen.data.items[0], notes: "Hallo", material: "Beamer" }];
    const saved = await erik.client.put(`/api/sessions/${id}`, { data: { ...seen.data, items }, baseVersion: seen.version });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const data = JSON.parse(server.sql("SELECT data_json FROM sessions WHERE id = ?", id).rows[0].data_json);
    expect(data.fields).toHaveLength(20);
    expect(data.items[0].notes).toBe("Hallo\n\nMaterial: Beamer");
  });
});
