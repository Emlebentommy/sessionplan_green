import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * Members of a session (docs/API.md "Mitglieder einer Session") and the
 * account link of plan persons (`persons[].userId`): who is listed, what is
 * never exposed (emails, permissions for viewers, links in public data).
 * Tests within the describe block build on each other and run in order.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };

/** 64×64 lossy WebP (valid profile picture). */
const WEBP = Buffer.from(
  "UklGRkgAAABXRUJQVlA4IDwAAACQAwCdASpAAEAAPm02mEkkIyKhIggAgA2JaQAAEZ9x1gArxCmAAP7uCh5///sHf/+cB//zgP6KAAAAAAA=",
  "base64",
);

type Account = { id: number; email: string; client: Client };

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
  expect(typeof res.body.message).toBe("string");
}

describe("session members", () => {
  let server: TestServer;
  let admin: Client;
  let olga: Account; // owner
  let bea: Account; // edit share
  let anna: Account; // view share (lower-case name: sorting ignores case)
  let zora: Account; // view share
  let otto: Account; // no access
  let jana: Account; // joins via the edit link
  let sessionId: string;
  let publicToken: string;

  async function createUser(key: string, name: string): Promise<Account> {
    const email = `${key}@example.org`;
    const res = await admin.post("/api/admin/users", { name, email, role: "user", password: PW });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = new Client(server);
    expect((await client.login(email, PW)).status).toBe(200);
    return { id: res.body.user.id, email, client };
  }

  const members = async (account: Account) => {
    const res = await account.client.get(`/api/sessions/${sessionId}/members`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.members as Json[];
  };
  const ids = (list: Json[]) => list.map((m) => m.id);

  beforeAll(async () => {
    server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
    admin = new Client(server);
    expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
    olga = await createUser("olga", "Olga Owner");
    zora = await createUser("zora", "Zora");
    bea = await createUser("bea", "Bea");
    anna = await createUser("anna", "anna");
    otto = await createUser("otto", "Otto");
    jana = await createUser("jana", "Jana");

    const created = await olga.client.post("/api/sessions", { data: workshop("Mitglieder") });
    expect(created.status).toBe(201);
    sessionId = created.body.session.id;
    for (const [account, permission] of [
      [zora, "view"],
      [bea, "edit"],
      [anna, "view"],
    ] as const) {
      expect((await olga.client.put(`/api/sessions/${sessionId}/shares/${account.id}`, { permission })).status).toBe(200);
    }
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("lists the owner first, then the shares by name (case-insensitive), emails only for the owner", async () => {
    const list = await members(olga);
    // The owner sees the addresses under „Freigaben“ anyway; they tell same-name accounts apart.
    expect(list).toEqual([
      { id: olga.id, name: "Olga Owner", avatarUrl: null, permission: "owner", email: olga.email },
      { id: anna.id, name: "anna", avatarUrl: null, permission: "view", email: anna.email },
      { id: bea.id, name: "Bea", avatarUrl: null, permission: "edit", email: bea.email },
      { id: zora.id, name: "Zora", avatarUrl: null, permission: "view", email: zora.email },
    ]);
  });

  it("gives editors the permissions (never emails) and viewers only id, name and picture", async () => {
    const forEditor = await members(bea);
    expect(forEditor).toEqual((await members(olga)).map(({ email: _email, ...member }: Json) => member));
    expect(JSON.stringify(forEditor)).not.toContain("@");
    const forViewer = await members(zora);
    expect(ids(forViewer)).toEqual([olga.id, anna.id, bea.id, zora.id]);
    for (const member of forViewer) {
      expect(Object.keys(member).sort()).toEqual(["avatarUrl", "id", "name"]);
    }
    expect(JSON.stringify(forViewer)).not.toContain("@");
  });

  it("answers like GET /api/sessions/{id} without access, login or a valid id", async () => {
    expectError(await otto.client.get(`/api/sessions/${sessionId}/members`), 404, "not_found");
    expectError(await new Client(server).get(`/api/sessions/${sessionId}/members`), 401, "unauthenticated");
    expectError(await olga.client.get("/api/sessions/abc/members"), 400, "bad_request");
    expectError(await olga.client.get("/api/sessions/AAAAAAAAAAAA/members"), 404, "not_found");
    const head = await olga.client.fetchRaw("HEAD", `/api/sessions/${sessionId}/members`);
    expect(head.status).toBe(200);
    expect(head.bytes.length).toBe(0);
  });

  it("leaves out deactivated accounts (also the owner) until they are active again", async () => {
    expect((await admin.patch(`/api/admin/users/${bea.id}`, { isActive: false })).status).toBe(200);
    expect(ids(await members(olga))).toEqual([olga.id, anna.id, zora.id]);
    expect((await admin.patch(`/api/admin/users/${bea.id}`, { isActive: true })).status).toBe(200);
    expect(ids(await members(olga))).toEqual([olga.id, anna.id, bea.id, zora.id]);
    expect((await bea.client.login(bea.email, PW)).status).toBe(200);

    expect((await admin.patch(`/api/admin/users/${olga.id}`, { isActive: false })).status).toBe(200);
    expect(ids(await members(zora))).toEqual([anna.id, bea.id, zora.id]);
    expect((await admin.patch(`/api/admin/users/${olga.id}`, { isActive: true })).status).toBe(200);
    expect((await olga.client.login(olga.email, PW)).status).toBe(200);
    expect(ids(await members(zora))).toEqual([olga.id, anna.id, bea.id, zora.id]);
  });

  it("follows removed shares and edit-link joins", async () => {
    expect((await olga.client.del(`/api/sessions/${sessionId}/shares/${zora.id}`)).status).toBe(200);
    expect(ids(await members(olga))).toEqual([olga.id, anna.id, bea.id]);
    expectError(await zora.client.get(`/api/sessions/${sessionId}/members`), 404, "not_found");

    // Leaving the session ("Aus meiner Liste entfernen") removes the account too.
    expect((await anna.client.del(`/api/sessions/${sessionId}/shares/me`)).status).toBe(200);
    expect(ids(await members(olga))).toEqual([olga.id, bea.id]);

    const link = await olga.client.post(`/api/sessions/${sessionId}/edit-link`, { enabled: true });
    expect(link.status).toBe(200);
    expect((await jana.client.post(`/api/join/${link.body.editToken}`)).status).toBe(200);
    expect(await members(olga)).toEqual([
      { id: olga.id, name: "Olga Owner", avatarUrl: null, permission: "owner", email: olga.email },
      { id: bea.id, name: "Bea", avatarUrl: null, permission: "edit", email: bea.email },
      { id: jana.id, name: "Jana", avatarUrl: null, permission: "edit", email: jana.email },
    ]);
  });

  it("returns the versioned picture path after an upload", async () => {
    const res = await bea.client.upload("/api/me/avatar", { name: "bea.webp", data: WEBP, type: "image/webp" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = await members(jana);
    const entry = list.find((m) => m.id === bea.id);
    expect(entry.avatarUrl).toMatch(new RegExp(`^/api/users/${bea.id}/avatar\\?v=[0-9a-f]{16}$`));
    expect(entry.avatarUrl).toBe(res.body.user.avatarUrl);
  });

  it("keeps persons[].userId for logged-in readers and strips it from the public link", async () => {
    const data = workshop("Mitglieder", {
      teams: [{ id: "t1", name: "Technik", color: "#0891B2" }],
      persons: [
        { id: "p1", name: "Bea (Moderation)", color: "#1d4ed8", userId: bea.id, teamId: "t1" },
        { id: "p2", name: "Gast", color: "#6B7280" },
      ],
    });
    const current = await olga.client.get(`/api/sessions/${sessionId}`);
    const put = await bea.client.put(`/api/sessions/${sessionId}`, { data, baseVersion: current.body.session.version });
    expect(put.status, JSON.stringify(put.body)).toBe(200);

    for (const reader of [olga, bea, jana]) {
      const res = await reader.client.get(`/api/sessions/${sessionId}`);
      expect(res.body.session.data.persons).toEqual(data.persons);
    }

    const pub = await olga.client.post(`/api/sessions/${sessionId}/public-link`, { enabled: true });
    publicToken = pub.body.publicToken;
    const res = await new Client(server).get(`/api/public/${publicToken}`);
    expect(res.status).toBe(200);
    expect(res.body.session.data.persons).toEqual([
      { id: "p1", name: "Bea (Moderation)", color: "#1d4ed8", teamId: "t1" },
      { id: "p2", name: "Gast", color: "#6B7280" },
    ]);
    expect(res.body.session.data.teams).toEqual(data.teams);
    expect(JSON.stringify(res.body)).not.toContain("userId");
    // Logged in makes no difference for the public link.
    expect(JSON.stringify((await bea.client.get(`/api/public/${publicToken}`)).body)).not.toContain("userId");
  });

  it("lists both accounts after a transfer of ownership", async () => {
    const res = await olga.client.post(`/api/sessions/${sessionId}/transfer`, { userId: bea.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await members(bea)).map((m) => [m.id, m.permission])).toEqual([
      [bea.id, "owner"],
      [jana.id, "edit"],
      [olga.id, "edit"],
    ]);
  });
});
