import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildLiveSteps, type LiveStep } from "@/lib/liveSchedule";
import type { WorkshopData, WorkshopItem } from "@/types/workshop";
import { Client, repoRoot, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * Ablauf-Link (docs/API.md „Ablauf-Link“): its own token
 * (sessions.agenda_token), POST /api/sessions/{id}/agenda-link and
 * GET /api/agenda/{token}, /version, /live. The data goes through the
 * allowlist session_agenda_data() (api/_lib/agenda.php): nothing but titles of
 * blocks, times, durations, used categories, days and rooms. The agenda token
 * opens nothing else. Tests within a describe block build on each other.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

type Account = { id: number; client: Client };

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
}

/** Strings that must never reach the Ablauf-Link. */
const SECRETS = [
  "GEHEIM",
  "Alex Geheimname",
  "Technikteam",
  "Feldname",
  "geheim-datei",
  "geheim.example",
  "Geheimkategorie",
  "Gruppentitel",
  "Breakouttitel",
  "#7C3AED",
  "#DB2777",
  "targetDuration",
  "userId",
  "fieldValues",
  "personIds",
  "lanePersons",
];

/** A plan with a secret in every slot the Ablauf-Link must not show. */
function richPlan(attachment: Json): Json {
  return {
    version: "1.0",
    secret: "GEHEIM-top",
    workshop: {
      title: "Parteitag",
      description: "GEHEIM-beschreibung",
      date: "2027-03-01",
      startTime: "09:00",
      targetDuration: 480,
      durationLocked: true,
    },
    blockTypes: [
      { id: "motion", name: "Antrag", color: "#3B82F6", defaultDuration: 20 },
      { id: "secret", name: "Geheimkategorie", color: "#123456" },
      { id: "vote", name: "Abstimmung", color: "#059669" },
    ],
    persons: [{ id: "p1", name: "Alex Geheimname", color: "#111111", teamId: "t1" }],
    teams: [{ id: "t1", name: "Technikteam", color: "#222222" }],
    fields: [
      { id: "f1", name: "Text-Feldname", type: "longtext" },
      { id: "f2", name: "Datei-Feldname", type: "file" },
      { id: "f3", name: "Link-Feldname", type: "link" },
    ],
    builtinFields: { material: { enabled: true } },
    layout: { wide: true },
    items: [
      {
        id: "b1", type: "block", blockTypeId: "motion", title: "Begrüßung", duration: 15,
        notes: "GEHEIM-notiz", material: "GEHEIM-material", personIds: ["p1"], secret: "GEHEIM-item",
        fieldValues: { f1: "GEHEIM-text", f2: [attachment], f3: [{ url: "https://geheim.example/x", label: "GEHEIM-label" }] },
      },
      {
        id: "g1", type: "group", blockTypeId: null, title: "Gruppentitel GEHEIM", duration: 40, durationLocked: false,
        notes: "GEHEIM-gruppe", material: "", color: "#7C3AED",
        children: [
          { id: "b2", type: "block", blockTypeId: "vote", title: "Rede", duration: 25, notes: "", material: "", fixedStartTime: "09:20" },
          { id: "b2b", type: "block", blockTypeId: null, title: "Aussprache", duration: 15, notes: "", material: "" },
        ],
      },
      {
        id: "r1", type: "breakout", blockTypeId: null, title: "Breakouttitel GEHEIM", duration: 45, notes: "", material: "",
        color: "#DB2777", lanes: 2, laneNames: { 0: "Saal A", 1: "Saal B" }, lanePersons: { 0: ["p1"] },
        children: [
          { id: "b3", type: "block", blockTypeId: "motion", title: "Forum 1", duration: 30, notes: "GEHEIM-forum", material: "", laneIndex: 0 },
          { id: "b3b", type: "block", blockTypeId: null, title: "Forum 1b", duration: 15, notes: "", material: "", laneIndex: 0 },
          { id: "b4", type: "block", blockTypeId: null, title: "Forum 2", duration: 40, notes: "", material: "", laneIndex: 1 },
        ],
      },
      { id: "b6", type: "block", blockTypeId: null, title: "Mittag", duration: 60, notes: "", material: "", fixedStartTime: "11:00" },
    ],
    days: [
      { id: "d1", title: "Freitag" },
      {
        id: "d2", title: "Samstag", description: "GEHEIM-tag", date: "2027-03-02", startTime: "10:00", targetDuration: 120,
        items: [{ id: "b5", type: "block", blockTypeId: "motion", title: "Abschluss", duration: 20, notes: "GEHEIM-tag-notiz", material: "GEHEIM" }],
      },
    ],
  };
}

/** Times and structure of the live steps (titles of groups and breakouts are blank on the Ablauf-Link). */
const timing = (steps: LiveStep[]) =>
  steps.map((step) => ({
    id: step.id,
    kind: step.kind,
    plannedStartMin: step.plannedStartMin,
    plannedDurationMin: step.plannedDurationMin,
    holdPoint: step.holdPoint,
    containers: step.containers.map((c) => `${c.kind}:${c.id}`),
    lanes: step.lanes?.map((lane) => ({ ...lane, title: undefined })),
  }));

/** Day items and start time per day, as the client resolves them (src/lib/workshop-days.ts). */
const dayPlans = (data: WorkshopData): Array<{ items: WorkshopItem[]; startTime: string | null }> => [
  { items: data.items, startTime: data.workshop.startTime },
  ...(data.days ?? []).slice(1).map((day) => ({ items: day.items ?? [], startTime: day.startTime ?? null })),
];

describe("Ablauf-Link", () => {
  let server: TestServer;
  let admin: Client;
  let olga: Account; // owner
  let bea: Account; // edit share
  let vera: Account; // view share
  let otto: Account; // no access
  let sessionId: string;
  let agendaToken: string;
  let fullData: Json;

  const anon = () => new Client(server);

  async function createUser(key: string, name: string): Promise<Account> {
    const email = `${key}@example.org`;
    const res = await admin.post("/api/admin/users", { name, email, role: "user", password: PW });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = new Client(server);
    expect((await client.login(email, PW)).status).toBe(200);
    return { id: res.body.user.id, client };
  }

  beforeAll(async () => {
    server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
    admin = new Client(server);
    expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
    olga = await createUser("olga", "Olga");
    bea = await createUser("bea", "Bea");
    vera = await createUser("vera", "Vera");
    otto = await createUser("otto", "Otto");

    const created = await olga.client.post("/api/sessions", { data: workshop("Parteitag") });
    expect(created.status).toBe(201);
    sessionId = created.body.session.id;
    const upload = await olga.client.upload(`/api/sessions/${sessionId}/attachments`, { name: "geheim-datei.pdf", data: PDF });
    expect(upload.status, JSON.stringify(upload.body)).toBe(201);
    fullData = richPlan(upload.body.attachment);
    const put = await olga.client.put(`/api/sessions/${sessionId}`, { data: fullData, baseVersion: 1 });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    for (const [account, permission] of [[bea, "edit"], [vera, "view"]] as const) {
      expect((await olga.client.put(`/api/sessions/${sessionId}/shares/${account.id}`, { permission })).status).toBe(200);
    }
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("is off by default and only the owner can turn it on", async () => {
    const list = (await olga.client.get("/api/sessions")).body.sessions;
    expect(list.find((s: Json) => s.id === sessionId).hasAgendaLink).toBe(false);
    expect((await olga.client.get(`/api/sessions/${sessionId}`)).body.session.agendaToken).toBeNull();
    expect((await olga.client.get(`/api/sessions/${sessionId}/shares`)).body.agendaToken).toBeNull();

    expectError(await olga.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: "yes" }), 422, "validation");
    expectError(await olga.client.post(`/api/sessions/${sessionId}/agenda-link`, {}), 422, "validation");
    expectError(await bea.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: true }), 403, "forbidden");
    expectError(await vera.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: true }), 403, "forbidden");
    expectError(await otto.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: true }), 404, "not_found");
    expectError(await olga.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: true }, { csrf: false }), 403, "csrf");
    expectError(await anon().post(`/api/sessions/${sessionId}/agenda-link`, { enabled: true }), 401, "unauthenticated");
    expectError(await olga.client.post(`/api/sessions/short/agenda-link`, { enabled: true }), 400, "bad_request");
  });

  it("creates a token that the owner sees and nobody else", async () => {
    const on = await olga.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: true });
    expect(on.status).toBe(200);
    expect(Object.keys(on.body)).toEqual(["agendaToken"]);
    agendaToken = on.body.agendaToken;
    expect(agendaToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const owner = (await olga.client.get(`/api/sessions/${sessionId}`)).body.session;
    expect(owner).toMatchObject({ agendaToken, hasAgendaLink: true, isPublic: false, publicToken: null });
    expect((await olga.client.get(`/api/sessions/${sessionId}/shares`)).body).toMatchObject({ agendaToken, publicToken: null });
    for (const account of [bea, vera]) {
      const detail = (await account.client.get(`/api/sessions/${sessionId}`)).body.session;
      expect(detail.agendaToken).toBeNull();
      expect(detail.hasAgendaLink).toBe(true);
      const entry = (await account.client.get("/api/sessions")).body.sessions.find((s: Json) => s.id === sessionId);
      expect(entry.hasAgendaLink).toBe(true);
      expect(entry).not.toHaveProperty("agendaToken");
    }
  });

  it("serves only titles, times, durations, used categories, days and rooms", async () => {
    const res = await anon().get(`/api/agenda/${agendaToken}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    // Same envelope as /api/public/{token}.
    expect(Object.keys(res.body.session).sort()).toEqual(["data", "live", "serverTime", "title", "updatedAt", "version"]);
    const text = JSON.stringify(res.body);
    for (const secret of SECRETS) expect(text, secret).not.toContain(secret);

    const { session } = res.body;
    expect(session.title).toBe("Parteitag");
    const data = session.data;
    expect(Object.keys(data)).toEqual(["version", "workshop", "blockTypes", "persons", "items", "days"]);
    // „Breite Ansicht“ is a planner layout: the Ablauf view has its own and never gets it.
    expect(data).not.toHaveProperty("layout");
    expect(data.workshop).toEqual({ title: "Parteitag", description: "", date: "2027-03-01", startTime: "09:00" });
    expect(data.persons).toEqual([]);
    expect(data.blockTypes).toEqual([
      { id: "motion", name: "Antrag", color: "#3B82F6" },
      { id: "vote", name: "Abstimmung", color: "#059669" },
    ]);
    expect(data.items[0]).toEqual({ id: "b1", type: "block", title: "Begrüßung", blockTypeId: "motion", duration: 15, notes: "", material: "" });
    const group = data.items[1];
    expect(group).toMatchObject({ id: "g1", type: "group", title: "", blockTypeId: null, duration: 40, durationLocked: false });
    expect(group).not.toHaveProperty("color");
    expect(group.children[0]).toEqual({
      id: "b2", type: "block", title: "Rede", blockTypeId: "vote", duration: 25, notes: "", material: "", fixedStartTime: "09:20",
    });
    const breakout = data.items[2];
    expect(breakout).toMatchObject({ id: "r1", type: "breakout", title: "", lanes: 2, laneNames: { 0: "Saal A", 1: "Saal B" } });
    expect(breakout).not.toHaveProperty("color");
    expect(breakout.children.map((c: Json) => [c.id, c.title, c.laneIndex, c.duration])).toEqual([
      ["b3", "Forum 1", 0, 30],
      ["b3b", "Forum 1b", 0, 15],
      ["b4", "Forum 2", 1, 40],
    ]);
    expect(data.days).toEqual([
      { id: "d1", title: "Freitag" },
      {
        id: "d2", title: "Samstag", date: "2027-03-02", startTime: "10:00",
        items: [{ id: "b5", type: "block", title: "Abschluss", blockTypeId: "motion", duration: 20, notes: "", material: "" }],
      },
    ]);
  });

  it("gives every day exactly the times and live steps of the full plan", async () => {
    const agenda = (await anon().get(`/api/agenda/${agendaToken}`)).body.session.data as WorkshopData;
    const full = (await olga.client.get(`/api/sessions/${sessionId}`)).body.session.data as WorkshopData;
    const fullDays = dayPlans(full);
    const agendaDays = dayPlans(agenda);
    expect(agendaDays).toHaveLength(fullDays.length);
    fullDays.forEach((day, index) => {
      const expected = timing(buildLiveSteps(day.items, day.startTime));
      expect(expected.length).toBeGreaterThan(0);
      expect(timing(buildLiveSteps(agendaDays[index].items, agendaDays[index].startTime))).toEqual(expected);
    });
  });

  it("follows version and live state without updatedBy", async () => {
    const version = (await anon().get(`/api/agenda/${agendaToken}/version`)).body;
    const detail = (await olga.client.get(`/api/sessions/${sessionId}`)).body.session;
    expect(version).toEqual({
      version: detail.version,
      updatedAt: detail.updatedAt,
      live: { version: 0, updatedAt: null, state: null },
      serverTime: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    });

    const state = { v: 1, runId: "run1", dayId: "d1", origin: Date.now(), anchor: null, extendMs: {}, pausedAt: null, autoAdvance: true, endedAt: null, ops: [] };
    const put = await olga.client.put(`/api/sessions/${sessionId}/live`, { state, baseVersion: 0 });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const live = await anon().get(`/api/agenda/${agendaToken}/live`);
    expect(live.status).toBe(200);
    expect(live.body.live).toEqual({ version: 1, updatedAt: expect.any(String), state });
    expect(live.body.serverTime).toMatch(/Z$/);
    expect((await anon().get(`/api/agenda/${agendaToken}/version`)).body.live).toEqual(live.body.live);
    expect((await anon().get(`/api/agenda/${agendaToken}`)).body.session.live).toEqual(live.body.live);

    // A plan change (even one the agenda does not show) bumps the version.
    const notesOnly = structuredClone(fullData);
    notesOnly.items[0].notes = "GEHEIM-neu";
    const saved = await bea.client.put(`/api/sessions/${sessionId}`, { data: notesOnly, baseVersion: detail.version });
    expect(saved.status).toBe(200);
    const after = await anon().get(`/api/agenda/${agendaToken}/version`);
    expect(after.body.version).toBe(detail.version + 1);
    expect(JSON.stringify((await anon().get(`/api/agenda/${agendaToken}`)).body)).not.toContain("GEHEIM");
    expectError(await anon().req("PUT", `/api/agenda/${agendaToken}/live`, { state: null, baseVersion: 1 }), 405, "method_not_allowed");
  });

  it("opens nothing else: public link, attachments, copies and joining reject the agenda token", async () => {
    const attachmentId = fullData.items[0].fieldValues.f2[0].attachmentId;
    for (const path of [
      `/api/public/${agendaToken}`,
      `/api/public/${agendaToken}/version`,
      `/api/public/${agendaToken}/live`,
      `/api/public/${agendaToken}/attachments/${attachmentId}`,
      `/api/agenda/${agendaToken}/attachments/${attachmentId}`,
    ]) {
      expectError(await anon().get(path), 404, "not_found");
    }
    const copy = await otto.client.post("/api/sessions", { data: workshop("Kopie"), attachmentsFrom: { publicToken: agendaToken } });
    expectError(copy, 422, "validation");
    expect(copy.body.fields).toHaveProperty("attachmentsFrom");
    expectError(await otto.client.post(`/api/join/${agendaToken}`), 404, "not_found");
    expectError(await otto.client.get(`/api/sessions/${sessionId}`), 404, "not_found");

    // …and the other tokens do not open the Ablauf-Link.
    const publicToken = (await olga.client.post(`/api/sessions/${sessionId}/public-link`, { enabled: true })).body.publicToken;
    const editToken = (await olga.client.post(`/api/sessions/${sessionId}/edit-link`, { enabled: true })).body.editToken;
    for (const token of [publicToken, editToken]) {
      expectError(await anon().get(`/api/agenda/${token}`), 404, "not_found");
      expectError(await anon().get(`/api/agenda/${token}/version`), 404, "not_found");
      expectError(await anon().get(`/api/agenda/${token}/live`), 404, "not_found");
    }
    for (const bad of ["not-a-token", "x".repeat(43), `${agendaToken}x`]) {
      expectError(await anon().get(`/api/agenda/${bad}`), 404, "not_found");
    }
  });

  it("is independent of the other links and survives transfer, not duplicate", async () => {
    // Turning the public and edit links off leaves the agenda link as it is.
    expect((await olga.client.post(`/api/sessions/${sessionId}/public-link`, { enabled: false })).body).toEqual({ publicToken: null });
    expect((await olga.client.post(`/api/sessions/${sessionId}/edit-link`, { enabled: false })).body).toEqual({ editToken: null });
    expect((await anon().get(`/api/agenda/${agendaToken}`)).status).toBe(200);

    const dup = await vera.client.post(`/api/sessions/${sessionId}/duplicate`, {});
    expect(dup.status).toBe(201);
    expect(dup.body.session).toMatchObject({ hasAgendaLink: false, agendaToken: null });

    const transfer = await olga.client.post(`/api/sessions/${sessionId}/transfer`, { userId: bea.id });
    expect(transfer.status, JSON.stringify(transfer.body)).toBe(200);
    expect(transfer.body.session).toMatchObject({ hasAgendaLink: true, agendaToken: null, permission: "edit" });
    expect((await bea.client.get(`/api/sessions/${sessionId}`)).body.session.agendaToken).toBe(agendaToken);
    expect((await anon().get(`/api/agenda/${agendaToken}`)).status).toBe(200);
  });

  it("regenerates and disables: old tokens stop working on every route", async () => {
    const regen = await bea.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: true });
    expect(regen.status).toBe(200);
    const renewed = regen.body.agendaToken as string;
    expect(renewed).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(renewed).not.toBe(agendaToken);
    for (const suffix of ["", "/version", "/live"]) {
      expectError(await anon().get(`/api/agenda/${agendaToken}${suffix}`), 404, "not_found");
      expect((await anon().get(`/api/agenda/${renewed}${suffix}`)).status).toBe(200);
    }
    const off = await bea.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: false });
    expect(off.body).toEqual({ agendaToken: null });
    expect((await bea.client.get(`/api/sessions/${sessionId}`)).body.session).toMatchObject({ agendaToken: null, hasAgendaLink: false });
    const notFound = await anon().get(`/api/agenda/${renewed}`);
    expectError(notFound, 404, "not_found");
    expect(notFound.body.message).toBe("Dieser Link ist ungültig oder wurde deaktiviert.");

    // Deleting the session ends a link as well.
    const again = (await bea.client.post(`/api/sessions/${sessionId}/agenda-link`, { enabled: true })).body.agendaToken;
    expect((await anon().get(`/api/agenda/${again}`)).status).toBe(200);
    expect((await bea.client.del(`/api/sessions/${sessionId}`)).status).toBe(200);
    expectError(await anon().get(`/api/agenda/${again}`), 404, "not_found");
  });

  it("stays safe with odd stored data", async () => {
    const created = await olga.client.post("/api/sessions", { data: workshop("Seltsam") });
    const id = created.body.session.id;
    let deep: Json = { id: "leaf", type: "block", title: "GEHEIM-tief", duration: 1, notes: "", material: "" };
    for (let i = 0; i < 40; i += 1) deep = { id: `g${i}`, type: "group", title: "GEHEIM-g", duration: 1, notes: "", material: "", children: [deep] };
    const odd = workshop("Seltsam", {
      items: [
        { id: "n", type: "block", title: 42, duration: "15", notes: "GEHEIM", material: "", children: "x" },
        { id: "r", type: "breakout", title: "GEHEIM-r", duration: 5, notes: "", material: "", laneNames: { abc: "GEHEIM-lane", 0: 5, 1: "Saal" }, children: [] },
        deep,
      ],
      days: "kaputt",
    });
    expect((await olga.client.put(`/api/sessions/${id}`, { data: odd, baseVersion: 1 })).status).toBe(200);
    const token = (await olga.client.post(`/api/sessions/${id}/agenda-link`, { enabled: true })).body.agendaToken;
    const res = await anon().get(`/api/agenda/${token}`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain("GEHEIM");
    const items = res.body.session.data.items;
    expect(items[0]).toEqual({ id: "n", type: "block", title: "", blockTypeId: null, duration: 0, notes: "", material: "" });
    expect(items[1].laneNames).toEqual({ 1: "Saal" });
    expect(res.body.session.data).not.toHaveProperty("days");
  });

  it("passes the PHP unit tests of the allowlist (tests/api/agenda-unit.php)", () => {
    let output = "";
    try {
      output = execFileSync("php", [join(repoRoot, "tests/api/agenda-unit.php")], {
        cwd: repoRoot,
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SP_"))),
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
      }).toString();
    } catch (error) {
      const failed = error as { stdout?: Buffer; stderr?: Buffer };
      throw new Error(`agenda-unit.php failed:\n${failed.stdout?.toString() ?? ""}\n${failed.stderr?.toString() ?? ""}`);
    }
    expect(output).toMatch(/\n(\d+) passed, 0 failed\n/);
    expect(Number(/(\d+) passed/.exec(output)?.[1])).toBeGreaterThanOrEqual(16);
  });
});
