import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * Shared live state (docs/API.md "Live-Zustand"): GET/PUT /api/sessions/{id}/live,
 * GET /api/public/{token}/live and the inline `live` + `serverTime` in
 * /version, the session detail and the public endpoints.
 * Tests build on each other and run in order.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const EMPTY = { version: 0, updatedAt: null, updatedBy: null, state: null };

let server: TestServer;
let admin: Client;
const users: Record<string, { id: number; client: Client }> = {};
let sessionId: string;
let publicToken: string;

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
  expect(typeof res.body.message).toBe("string");
}

async function createUser(key: string) {
  const res = await admin.post("/api/admin/users", { name: key[0].toUpperCase() + key.slice(1), email: `${key}@example.org`, role: "user", password: PW });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const client = new Client(server);
  expect((await client.login(`${key}@example.org`, PW)).status).toBe(200);
  users[key] = { id: res.body.user.id, client };
  return users[key];
}

/** A LiveRunState as the frontend stores it (opaque to the server). */
const run = (extra: Record<string, unknown> = {}) => ({
  v: 1,
  runId: "run-1",
  dayId: "day-1",
  origin: 1_800_000_000_000,
  anchor: null,
  extendMs: {},
  pausedAt: null,
  autoAdvance: true,
  endedAt: null,
  ...extra,
});

const live = (id = sessionId) => `/api/sessions/${id}/live`;

beforeAll(async () => {
  server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
  admin = new Client(server);
  expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
  for (const key of ["olga", "emil", "vera", "sven"]) await createUser(key);
  const created = await users.olga.client.post("/api/sessions", { data: workshop("Parteitag") });
  sessionId = created.body.session.id;
  await users.olga.client.put(`/api/sessions/${sessionId}/shares/${users.emil.id}`, { permission: "edit" });
  await users.olga.client.put(`/api/sessions/${sessionId}/shares/${users.vera.id}`, { permission: "view" });
  publicToken = (await users.olga.client.post(`/api/sessions/${sessionId}/public-link`, { enabled: true })).body.publicToken;
});

afterAll(async () => {
  await server?.stop();
});

describe("live state", () => {
  it("starts empty for everybody with read access", async () => {
    for (const key of ["olga", "emil", "vera"]) {
      const res = await users[key].client.get(live());
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ live: EMPTY, serverTime: expect.stringMatching(ISO_MS) });
    }
    const pub = await new Client(server).get(`/api/public/${publicToken}/live`);
    expect(pub.body).toEqual({ live: { version: 0, updatedAt: null, state: null }, serverTime: expect.stringMatching(ISO_MS) });
  });

  it("hides the live state from strangers and anonymous callers", async () => {
    expectError(await users.sven.client.get(live()), 404, "not_found");
    expectError(await admin.get(live()), 404, "not_found");
    expectError(await new Client(server).get(live()), 401, "unauthenticated");
    expectError(await users.sven.client.put(live(), { state: run(), baseVersion: 0 }), 404, "not_found");
    expectError(await users.olga.client.get("/api/sessions/short/live"), 400, "bad_request");
    expectError(await new Client(server).get("/api/public/not-a-token/live"), 404, "not_found");
  });

  it("lets editors write; viewers get 403; CSRF is required", async () => {
    expectError(await users.vera.client.put(live(), { state: run(), baseVersion: 0 }), 403, "forbidden");
    expectError(await users.emil.client.put(live(), { state: run(), baseVersion: 0 }, { csrf: false }), 403, "csrf");

    const before = Date.now();
    const res = await users.emil.client.put(live(), { state: run(), baseVersion: 0 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      live: { version: 1, updatedAt: expect.stringMatching(/Z$/), updatedBy: { id: users.emil.id, name: "Emil", avatarUrl: null }, state: run() },
      serverTime: expect.stringMatching(ISO_MS),
    });
    // serverTime is the server clock (same machine here).
    expect(Math.abs(Date.parse(res.body.serverTime) - before)).toBeLessThan(5_000);

    const read = await users.vera.client.get(live());
    expect(read.body.live).toEqual(res.body.live);
  });

  it("versions writes optimistically and answers 409 with the current state", async () => {
    const olga = users.olga.client;
    const stale = await olga.put(live(), { state: run({ pausedAt: 1 }), baseVersion: 0 });
    expectError(stale, 409, "conflict");
    expect(stale.body.live).toMatchObject({ version: 1, updatedBy: { id: users.emil.id, name: "Emil" }, state: run() });
    expect(stale.body.serverTime).toMatch(ISO_MS);
    expectError(await olga.put(live(), { state: run(), baseVersion: 5 }), 409, "conflict");

    const next = await olga.put(live(), { state: run({ anchor: { stepId: "b2", at: 1_800_000_060_000, offsetMin: 0, plannedStartMin: 30 } }), baseVersion: 1 });
    expect(next.status).toBe(200);
    expect(next.body.live).toMatchObject({ version: 2, updatedBy: { id: users.olga.id, name: "Olga" } });
  });

  it("lets exactly one of several concurrent writes win", async () => {
    const base = (await users.olga.client.get(live())).body.live.version as number;
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => (i % 2 ? users.emil : users.olga).client.put(live(), { state: run({ runId: `r${i}` }), baseVersion: base })),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
    const winner = results.find((r) => r.status === 200)!;
    expect((await users.vera.client.get(live())).body.live).toEqual(winner.body.live);
  });

  it("also handles concurrent first writes (baseVersion 0)", async () => {
    const id = (await users.olga.client.post("/api/sessions", { data: workshop("Neu") })).body.session.id;
    const results = await Promise.all(Array.from({ length: 4 }, () => users.olga.client.put(live(id), { state: run(), baseVersion: 0 })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    expect((await users.olga.client.del(`/api/sessions/${id}`)).status).toBe(200);
  });

  it("stores null and empty objects as they are", async () => {
    const olga = users.olga.client;
    let version = (await olga.get(live())).body.live.version as number;
    const cleared = await olga.put(live(), { state: null, baseVersion: version });
    expect(cleared.body.live).toMatchObject({ version: version + 1, state: null });
    expect((await olga.get(live())).body.live).toMatchObject({ version: version + 1, state: null, updatedBy: { id: users.olga.id } });

    version += 1;
    const empty = await olga.put(live(), { state: { extendMs: {}, list: [] }, baseVersion: version });
    expect(empty.status).toBe(200);
    const raw = await olga.req("GET", live());
    expect(JSON.stringify(raw.body.live.state)).toBe('{"extendMs":{},"list":[]}');

    // Stop for everybody: an ended run stays visible (endedAt set).
    const ended = await olga.put(live(), { state: run({ endedAt: 1_800_000_900_000 }), baseVersion: version + 1 });
    expect(ended.body.live.state.endedAt).toBe(1_800_000_900_000);
  });

  it("validates the body", async () => {
    const olga = users.olga.client;
    const version = (await olga.get(live())).body.live.version as number;
    for (const body of [{ baseVersion: version }, { state: [1, 2], baseVersion: version }, { state: "x", baseVersion: version }, { state: 3, baseVersion: version }]) {
      const res = await olga.put(live(), body);
      expectError(res, 422, "validation");
      expect(res.body.fields.state, JSON.stringify(body)).toBeDefined();
    }
    for (const baseVersion of [-1, "1", 1.5, null, undefined]) {
      const res = await olga.put(live(), { state: run(), baseVersion });
      expectError(res, 422, "validation");
      expect(res.body.fields.baseVersion, String(baseVersion)).toBeDefined();
    }
    expectError(await olga.put(live(), undefined, { raw: "[]" }), 400, "bad_request");
    expect((await olga.get(live())).body.live.version).toBe(version);
  });

  it("limits state to 8 KB and the body to 16 KB", async () => {
    const olga = users.olga.client;
    const version = (await olga.get(live())).body.live.version as number;
    // {"pad":"…"} = 10 bytes + padding
    const ok = await olga.put(live(), { state: { pad: "x".repeat(8 * 1024 - 10) }, baseVersion: version });
    expect(ok.status, JSON.stringify(ok.body).slice(0, 200)).toBe(200);
    expectError(await olga.put(live(), { state: { pad: "x".repeat(8 * 1024 - 9) }, baseVersion: version + 1 }), 413, "payload_too_large");
    expectError(await olga.put(live(), { state: run(), baseVersion: version + 1, extra: "x".repeat(16 * 1024) }), 413, "payload_too_large");
    expect((await olga.get(live())).body.live.version).toBe(version + 1);
    expect((await olga.put(live(), { state: run(), baseVersion: version + 1 })).status).toBe(200);
  });

  it("limits the nesting depth of state; deeply nested stored states never break responses", async () => {
    const olga = users.olga.client;
    /** JSON text of `levels` nested objects: {"a":{"a":{}}} has 3 levels. */
    const nestedJson = (levels: number) => '{"a":'.repeat(levels - 1) + "{}" + "}".repeat(levels - 1);
    const version = (await olga.get(live())).body.live.version as number;
    const tooDeep = await olga.put(live(), undefined, { raw: `{"state":${nestedJson(33)},"baseVersion":${version}}` });
    expectError(tooDeep, 422, "validation");
    expect(tooDeep.body.fields.state).toMatch(/32/);
    const deepest = await olga.put(live(), undefined, { raw: `{"state":${nestedJson(32)},"baseVersion":${version}}` });
    expect(deepest.status, JSON.stringify(deepest.body)).toBe(200);

    // As deep as a request body allows (stored before the limit existed): every response that
    // embeds the state still encodes.
    server.sql("UPDATE session_live SET state_json = ? WHERE session_id = ?", nestedJson(510), sessionId);
    expect((await users.vera.client.get(`/api/sessions/${sessionId}`)).status).toBe(200);
    const planVersion = (await users.vera.client.get(`/api/sessions/${sessionId}/version`)).body.version as number;
    const conflict = await olga.put(`/api/sessions/${sessionId}`, { data: workshop("x"), baseVersion: planVersion + 5 });
    expectError(conflict, 409, "conflict");
    expect(conflict.body.session.live.version).toBe(version + 1);
    expect((await olga.put(live(), { state: run(), baseVersion: version + 1 })).status).toBe(200);
  });

  it("never changes the session's version, updatedAt or updatedBy", async () => {
    const olga = users.olga.client;
    const before = (await olga.get(`/api/sessions/${sessionId}`)).body.session;
    for (let i = 0; i < 3; i++) {
      const current = (await users.emil.client.get(live())).body.live.version as number;
      expect((await users.emil.client.put(live(), { state: run({ runId: `x${i}` }), baseVersion: current })).status).toBe(200);
    }
    const after = (await olga.get(`/api/sessions/${sessionId}`)).body.session;
    expect(after.version).toBe(before.version);
    expect(after.updatedAt).toBe(before.updatedAt);
    expect(after.updatedBy).toEqual(before.updatedBy);
    const listed = (await olga.get("/api/sessions")).body.sessions.find((s: Json) => s.id === sessionId);
    expect(listed.updatedAt).toBe(before.updatedAt);
    expect(listed.live).toBeUndefined();
    // A plan save with the old base version still succeeds.
    expect((await olga.put(`/api/sessions/${sessionId}`, { data: workshop("Parteitag"), baseVersion: before.version })).status).toBe(200);
  });

  it("is inlined in /version, the session detail and conflict responses", async () => {
    const olga = users.olga.client;
    const current = (await olga.get(live())).body.live;
    const version = await users.vera.client.get(`/api/sessions/${sessionId}/version`);
    expect(version.body.live).toEqual(current);
    expect(version.body.serverTime).toMatch(ISO_MS);

    const detail = (await users.vera.client.get(`/api/sessions/${sessionId}`)).body.session;
    expect(detail.live).toEqual(current);
    expect(detail.serverTime).toMatch(ISO_MS);

    const conflict = await olga.put(`/api/sessions/${sessionId}`, { data: workshop("x"), baseVersion: 1 });
    expectError(conflict, 409, "conflict");
    expect(conflict.body.session.live).toEqual(current);
  });

  it("is public without updatedBy and follows link renewal", async () => {
    const anon = new Client(server);
    const current = (await users.olga.client.get(live())).body.live;
    const { updatedBy, ...publicLive } = current;
    expect(updatedBy).not.toBeNull();

    const pub = await anon.get(`/api/public/${publicToken}/live`);
    expect(pub.body).toEqual({ live: publicLive, serverTime: expect.stringMatching(ISO_MS) });
    const version = await anon.get(`/api/public/${publicToken}/version`);
    expect(version.body.live).toEqual(publicLive);
    expect(version.body.serverTime).toMatch(ISO_MS);
    const session = await anon.get(`/api/public/${publicToken}`);
    expect(session.body.session.live).toEqual(publicLive);
    expect(session.body.session.serverTime).toMatch(ISO_MS);
    expect(JSON.stringify(session.body)).not.toContain("Olga");

    // No public writes.
    expectError(await anon.req("PUT", `/api/public/${publicToken}/live`, { state: null, baseVersion: 1 }), 405, "method_not_allowed");

    const renewed = (await users.olga.client.post(`/api/sessions/${sessionId}/public-link`, { enabled: true })).body.publicToken;
    expectError(await anon.get(`/api/public/${publicToken}/live`), 404, "not_found");
    expect((await anon.get(`/api/public/${renewed}/live`)).body.live).toEqual(publicLive);
    publicToken = renewed;
  });

  it("is not copied by duplicate; transfer keeps it", async () => {
    const copy = await users.vera.client.post(`/api/sessions/${sessionId}/duplicate`);
    expect(copy.status).toBe(201);
    expect(copy.body.session.live).toEqual(EMPTY);
    expect((await users.vera.client.get(live(copy.body.session.id))).body.live).toEqual(EMPTY);

    const current = (await users.olga.client.get(live())).body.live;
    expect((await users.olga.client.post(`/api/sessions/${sessionId}/transfer`, { userId: users.emil.id })).status).toBe(200);
    expect((await users.emil.client.get(live())).body.live).toEqual(current);
    expect((await users.emil.client.post(`/api/sessions/${sessionId}/transfer`, { userId: users.olga.id })).status).toBe(200);
  });

  it("forgets the author when the person is deleted and cascades on session delete", async () => {
    const zoe = await createUser("zoe");
    const id = (await zoe.client.post("/api/sessions", { data: workshop("Zoe") })).body.session.id;
    await zoe.client.put(`/api/sessions/${id}/shares/${users.olga.id}`, { permission: "edit" });
    expect((await zoe.client.put(live(id), { state: run(), baseVersion: 0 })).status).toBe(200);
    expect((await admin.del(`/api/admin/users/${zoe.id}`)).status).toBe(200);
    // The session now belongs to the admin; Olga still has edit access.
    const after = (await users.olga.client.get(live(id))).body.live;
    expect(after).toMatchObject({ version: 1, updatedBy: null, state: run() });

    expect(server.sql("SELECT COUNT(*) AS n FROM session_live WHERE session_id = ?", id).rows[0].n).toBe(1);
    expect((await admin.del(`/api/sessions/${id}`)).status).toBe(200);
    expect(server.sql("SELECT COUNT(*) AS n FROM session_live WHERE session_id = ?", id).rows[0].n).toBe(0);
  });
});
