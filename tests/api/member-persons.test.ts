import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, PERSON_ID, accountPerson, repoRoot, startServer, withoutAccountPersons, workshop, type Json, type TestServer } from "./helpers";

/*
 * Wave 6 R4/R5 (docs/API.md „Mitwirkende für Konten mit Zugriff“,
 * api/_lib/member_persons.php): accounts with access appear as persons in
 * „Mitwirkende“ (owner from the start, every access gain), unassigned ones
 * disappear on access loss, and a person without an account can be merged
 * with an account (POST /api/sessions/{id}/persons/link). Runs on SQLite and
 * MySQL/MariaDB (SP_DB_DSN). Tests are independent unless noted.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const MERGE_REFUSED = "Diese Person ist für eingeschränkte Felder freigegeben. Zusammenlegen kann hier nur die Eigentümer*in.";

type Account = { id: number; email: string; name: string; client: Client };

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
  expect(typeof res.body.message).toBe("string");
}

function block(id: string, extra: Json = {}): Json {
  return { id, type: "block", title: id, duration: 10, notes: "", blockTypeId: null, ...extra };
}

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

describe("persons for accounts with access", () => {
  let server: TestServer;
  let admin: Client;
  let adminId: number;
  let olga: Account; // owner of most sessions
  let bea: Account;
  let carl: Account;
  let dora: Account;
  let emil: Account;
  let otto: Account; // never has access

  async function createUser(key: string, name: string): Promise<Account> {
    const email = `${key}@example.org`;
    const res = await admin.post("/api/admin/users", { name, email, role: "user", password: PW });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const client = new Client(server);
    expect((await client.login(email, PW)).status).toBe(200);
    return { id: res.body.user.id, email, name, client };
  }

  const person = (account: Account) => accountPerson({ id: account.id, name: account.name });

  async function create(owner: Account, data: Json = workshop("Test")): Promise<{ id: string; session: Json }> {
    const res = await owner.client.post("/api/sessions", { data });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { id: res.body.session.id as string, session: res.body.session };
  }
  const get = async (account: Account | { client: Client }, id: string) => {
    const res = await account.client.get(`/api/sessions/${id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.session as Json;
  };
  const share = async (id: string, account: Account, permission: "view" | "edit" = "edit", owner = olga) => {
    const res = await owner.client.put(`/api/sessions/${id}/shares/${account.id}`, { permission });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const unshare = async (id: string, account: Account, owner = olga) => {
    const res = await owner.client.del(`/api/sessions/${id}/shares/${account.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  /** Saves data on the current version (as the account sees it). */
  const edit = async (account: Account, id: string, change: (data: Json) => void) => {
    const current = await get(account, id);
    change(current.data);
    const res = await account.client.put(`/api/sessions/${id}`, { data: current.data, baseVersion: current.version });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.version as number;
  };
  const activity = async (account: Account, id: string) => {
    const res = await account.client.get(`/api/sessions/${id}/activity`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.entries as Json[];
  };
  /** Ends the merge window of all open activity entries of a session. */
  const closeWindow = (id: string) =>
    server.sql("UPDATE session_activity SET updated_at = ?, created_at = ? WHERE session_id = ?", ago(7200), ago(7200), id);
  const names = (data: Json) => (data.persons as Json[]).map((p) => p.name);
  const link = (account: Account, id: string, body: Json) => account.client.post(`/api/sessions/${id}/persons/link`, body);

  beforeAll(async () => {
    server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
    admin = new Client(server);
    const setup = admin.adopt(await admin.post("/api/auth/setup", ADMIN));
    adminId = setup.body.user.id;
    olga = await createUser("olga", "Olga Owner");
    bea = await createUser("bea", "Bea Berg");
    carl = await createUser("carl", "Carl  Kurz"); // double space: the person's name is normalised
    dora = await createUser("dora", "Dora");
    emil = await createUser("emil", "Emil");
    otto = await createUser("otto", "Otto");
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(() => {
    server.sql("DELETE FROM rate_limits");
  });

  it("passes the PHP unit and property tests and the shared fixtures (tests/api/people-unit.php)", () => {
    let output: string;
    try {
      output = execFileSync("php", [join(repoRoot, "tests/api/people-unit.php"), "300"], { cwd: repoRoot, encoding: "utf8" });
    } catch (error) {
      const failed = error as { stdout?: Buffer | string; stderr?: Buffer | string };
      throw new Error(`people-unit.php failed:\n${failed.stdout?.toString() ?? ""}\n${failed.stderr?.toString() ?? ""}`);
    }
    expect(output).toMatch(/\d+ bestanden, 0 fehlgeschlagen/);
  });

  // ── Creation: the owner is always listed ───────────────────────────────────

  it("lists the owner in every new session: REST with and without data, copies; never twice, never by name", async () => {
    const empty = await olga.client.post("/api/sessions", {});
    expect(empty.status).toBe(201);
    expect(empty.body.session.data.persons).toEqual([person(olga)]);
    expect(empty.body.session.version).toBe(1);

    // Imported data keeps its persons; an unlinked „Olga Owner“ is NOT linked by name (that is R5).
    const imported = await create(olga, workshop("Import", { persons: [{ id: "p-olga", name: "Olga Owner", color: "#111111" }] }));
    expect(imported.session.data.persons).toEqual([{ id: "p-olga", name: "Olga Owner", color: "#111111" }, person(olga)]);
    // Already linked (e.g. „Als Kopie speichern“): unchanged.
    const linked = [{ id: "p1", name: "Olga (Plan)", color: "#111111", userId: olga.id }];
    expect((await create(olga, workshop("Kopie", { persons: linked }))).session.data.persons).toEqual(linked);
    // Malformed persons stay as they are.
    expect((await create(olga, workshop("Kaputt", { persons: "x" }))).session.data.persons).toBe("x");

    // Duplicate: the copying account is listed (here an editor of the original). Other accounts have
    // no access to the copy: their unassigned persons go (like on access loss), assigned ones stay.
    await share(imported.id, bea);
    const copy = await bea.client.post(`/api/sessions/${imported.id}/duplicate`, {});
    expect(copy.status, JSON.stringify(copy.body)).toBe(201);
    expect(copy.body.session.data.persons.map((p: Json) => p.userId ?? null)).toEqual([null, bea.id]);
    // The person the share created is Bea's; a copy by her does not get a second one.
    const again = await bea.client.post(`/api/sessions/${copy.body.session.id}/duplicate`, {});
    expect(again.body.session.data.persons.filter((p: Json) => p.userId === bea.id)).toHaveLength(1);
    // A copy saved through REST („Als Kopie speichern“, a template) the same way: Olga's assigned
    // person stays (inactive in Bea's copy), Carl's unassigned one goes.
    const withOthers = workshop("Kopie mit anderen", {
      persons: [
        { id: "p-o", name: "Olga Owner", color: "#111111", userId: olga.id },
        { id: "p-c", name: "Carl", color: "#222222", userId: carl.id },
        { id: "p-t", name: "Tom", color: "#333333", userId: carl.id + 1000, teamId: "t1" },
      ],
      teams: [{ id: "t1", name: "Technik", color: "#0891B2" }],
      items: [block("a", { personIds: ["p-o"] })],
    });
    const saved = await create(bea, withOthers);
    expect(saved.session.data.persons.map((p: Json) => p.id)).toEqual(["p-o", "p-t", expect.any(String)]);
    expect(saved.session.data.persons[2]).toEqual(person(bea));
  });

  // ── Access gained ──────────────────────────────────────────────────────────

  it("appends a person for a new share – only persons change, the version rises, nothing else", async () => {
    const plan = workshop("Teilen", { items: [block("a")], persons: [{ id: "p-x", name: "Xaver", color: "#111111" }] });
    const { id, session: created } = await create(olga, plan);
    server.sql("UPDATE sessions SET commit_id = 'own-commit' WHERE id = ?", id);
    await share(id, carl, "view");
    const after = await get(olga, id);
    expect(after.version).toBe(created.version + 1);
    expect(after.updatedAt).toBe(created.updatedAt);
    expect(after.updatedBy).toEqual(created.updatedBy);
    expect(after.commitId).toBeNull();
    // Appended at the end, name normalised, colour like the account's initials; everything else unchanged.
    expect(after.data.persons).toEqual([...created.data.persons, accountPerson({ id: carl.id, name: "Carl Kurz" })]);
    expect(after.data.persons.at(-1).id).toMatch(PERSON_ID);
    expect({ ...after.data, persons: [] }).toEqual({ ...created.data, persons: [] });
    expect(after.data.workshop.lastModified).toBe(created.data.workshop.lastModified);
    // The share entry carries the automatic change.
    const [entry] = await activity(olga, id);
    expect(entry).toMatchObject({ kind: "share", actor: { user: { id: olga.id } }, changes: [
      { type: "share.added", permission: "view", name: "Carl  Kurz" }, // the account name as it is
      { type: "person.added", name: "Carl Kurz", auto: true },
    ] });

    // A permission change is no access gain: nothing changes.
    await share(id, carl, "edit");
    expect((await get(olga, id)).version).toBe(after.version);
    // A second account: only that one is added.
    await share(id, dora, "view");
    expect(names((await get(olga, id)).data)).toEqual(["Xaver", "Olga Owner", "Carl Kurz", "Dora"]);
    // A client that saves with the base from before the share gets the normal conflict (it rebases).
    expectError(await olga.client.put(`/api/sessions/${id}`, { data: created.data, baseVersion: created.version }), 409, "conflict");
  });

  it("keeps a deleted person deleted until the account gains access again", async () => {
    const { id } = await create(olga);
    await share(id, bea);
    await edit(olga, id, (d) => {
      d.persons = d.persons.filter((p: Json) => p.userId !== bea.id);
    });
    const v = (await get(olga, id)).version;
    await share(id, bea, "view"); // permission change: no gain
    expect((await get(olga, id)).version).toBe(v);
    expect(names((await get(olga, id)).data)).toEqual(["Olga Owner"]);
    await unshare(id, bea);
    await share(id, bea);
    expect(names((await get(olga, id)).data)).toEqual(["Olga Owner", "Bea Berg"]);
  });

  it("adds an edit-link joiner once (not on a second join or a view → edit upgrade)", async () => {
    const { id } = await create(olga);
    const token = (await olga.client.post(`/api/sessions/${id}/edit-link`, { enabled: true })).body.editToken;
    expect((await emil.client.post(`/api/join/${token}`)).status).toBe(200);
    const joined = await get(olga, id);
    expect(joined.data.persons).toEqual([person(olga), person(emil)]);
    const [entry] = await activity(olga, id);
    expect(entry).toMatchObject({ actor: { user: { id: emil.id } }, changes: [{ type: "share.joined" }, { type: "person.added", name: "Emil", auto: true }] });
    expect((await emil.client.post(`/api/join/${token}`)).status).toBe(200);
    expect((await get(olga, id)).version).toBe(joined.version);
    // Dora had read access already: the join upgrades it, no new person.
    await share(id, dora, "view");
    await edit(olga, id, (d) => {
      d.persons = d.persons.filter((p: Json) => p.userId !== dora.id);
    });
    expect((await dora.client.post(`/api/join/${token}`)).status).toBe(200);
    expect(names((await get(olga, id)).data)).toEqual(["Olga Owner", "Emil"]);
  });

  it("lists each of many parallel joiners exactly once", async () => {
    const { id } = await create(olga);
    const token = (await olga.client.post(`/api/sessions/${id}/edit-link`, { enabled: true })).body.editToken;
    const joiners = [bea, carl, dora, emil];
    const results = await Promise.all(joiners.map((a) => a.client.post(`/api/join/${token}`)));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const persons = (await get(olga, id)).data.persons as Json[];
    expect(persons.map((p) => p.userId).sort((a, b) => a - b)).toEqual([olga.id, ...joiners.map((a) => a.id)].sort((a, b) => a - b));
  });

  it("adds the new owner on a transfer to an account without access; the old owner keeps their person", async () => {
    const { id } = await create(olga);
    const moved = await olga.client.post(`/api/sessions/${id}/transfer`, { userId: carl.id });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.session.data.persons).toEqual([person(olga), accountPerson({ id: carl.id, name: "Carl Kurz" })]);
    const [entry] = await activity(carl, id);
    expect(entry.changes).toEqual([{ type: "owner.transferred", name: "Carl  Kurz" }, { type: "person.added", name: "Carl Kurz", auto: true }]);
    // Back to Olga, who has access (edit share): no new person.
    const v = (await get(carl, id)).version;
    expect((await carl.client.post(`/api/sessions/${id}/transfer`, { userId: olga.id })).status).toBe(200);
    expect((await get(olga, id)).version).toBe(v);
  });

  // ── Access lost ────────────────────────────────────────────────────────────

  it("removes the person of a removed share only when it is assigned nowhere and in no team", async () => {
    const { id } = await create(olga, workshop("Entfernen", {
      teams: [{ id: "t1", name: "Technik", color: "#000000" }],
      fields: [{ id: "f", name: "Budget", type: "longtext", visibleTo: { personIds: [] } }],
      items: [block("a"), { id: "br", type: "breakout", title: "R", duration: 10, lanes: 2, lanePersons: {}, children: [] }],
      days: [{ id: "d1", title: "Tag 1" }, { id: "d2", title: "Tag 2", items: [{ id: "g", type: "group", title: "G", duration: 5, children: [block("c")] }] }],
    }));
    for (const account of [bea, carl, dora, emil]) await share(id, account);
    const byUser = (data: Json, account: Account) => (data.persons as Json[]).find((p) => p.userId === account.id);
    await edit(olga, id, (d) => {
      d.days[1].items[0].children[0].personIds = [byUser(d, bea).id]; // nested, day 2
      d.items[1].lanePersons = { "1": [byUser(d, carl).id] }; // a room
      byUser(d, dora).teamId = "t1"; // a team
    });
    closeWindow(id);
    const before = await get(olga, id);
    for (const account of [bea, carl, dora, emil]) await unshare(id, account);
    const after = await get(olga, id);
    // Emil (unassigned) is gone, the others stay with their account link (shown as inactive).
    expect(names(after.data)).toEqual(["Olga Owner", "Bea Berg", "Carl Kurz", "Dora"]);
    expect(after.data.persons.map((p: Json) => p.userId)).toEqual([olga.id, bea.id, carl.id, dora.id]);
    expect(after.version).toBe(before.version + 1);
    expect({ ...after.data, persons: [] }).toEqual({ ...before.data, persons: [] });
    const [entry] = await activity(olga, id);
    expect(entry.changes).toEqual(expect.arrayContaining([{ type: "share.removed", name: "Emil" }, { type: "person.removed", name: "Emil", auto: true }]));
    // Access again: the same person stands for the account again (no duplicate, no version bump).
    await share(id, bea);
    const back = await get(olga, id);
    expect(back.version).toBe(after.version);
    expect(byUser(back.data, bea).id).toBe(byUser(after.data, bea).id);
  });

  it("keeps a person a restricted field is visible to; access again lets the account read it", async () => {
    const { id } = await create(olga, workshop("Feld", { fields: [{ id: "f", name: "Budget", type: "longtext" }], items: [block("a", { fieldValues: { f: "GEHEIM" } })] }));
    await share(id, bea);
    await edit(olga, id, (d) => {
      d.fields[0].visibleTo = { personIds: [d.persons.find((p: Json) => p.userId === bea.id).id] };
    });
    expect((await get(bea, id)).hiddenFieldCount).toBe(0);
    await unshare(id, bea);
    expect(names((await get(olga, id)).data)).toEqual(["Olga Owner", "Bea Berg"]);
    await share(id, bea, "view");
    expect((await get(bea, id)).hiddenFieldCount).toBe(0);
  });

  it("removes the person of someone who leaves; the entry is theirs", async () => {
    const { id } = await create(olga);
    await share(id, dora, "view");
    expect((await dora.client.del(`/api/sessions/${id}/shares/me`)).status).toBe(200);
    expect(names((await get(olga, id)).data)).toEqual(["Olga Owner"]);
    const [entry] = await activity(olga, id);
    expect(entry).toMatchObject({ actor: { user: { id: dora.id } }, changes: [{ type: "share.left" }, { type: "person.removed", name: "Dora", auto: true }] });
  });

  it("follows deactivation and reactivation by an admin in every session of the account (also its own)", async () => {
    const frieda = await createUser("frieda", "Frieda");
    const shared = await create(olga, workshop("Geteilt", { items: [block("a")] }));
    const sharedAssigned = await create(olga, workshop("Eingeplant", { items: [block("a")] }));
    await share(shared.id, frieda);
    await share(sharedAssigned.id, frieda);
    await edit(olga, sharedAssigned.id, (d) => {
      d.items[0].personIds = [d.persons.find((p: Json) => p.userId === frieda.id).id];
    });
    const own = await create(frieda, workshop("Eigene"));
    await share(own.id, bea, "edit", frieda);
    const keptId = (await get(olga, sharedAssigned.id)).data.persons.find((p: Json) => p.userId === frieda.id).id;

    expect((await admin.patch(`/api/admin/users/${frieda.id}`, { isActive: false })).status).toBe(200);
    expect(names((await get(olga, shared.id)).data)).toEqual(["Olga Owner"]);
    expect(names((await get(olga, sharedAssigned.id)).data)).toEqual(["Olga Owner", "Frieda"]);
    expect(names((await get(bea, own.id)).data)).toEqual(["Bea Berg"]);
    const [entry] = await activity(olga, shared.id);
    expect(entry).toMatchObject({ kind: "share", actor: { via: "system", user: { id: adminId } }, changes: [{ type: "person.removed", name: "Frieda", auto: true }] });
    // Deactivating again changes nothing; other admin edits do not touch sessions.
    const v = (await get(olga, shared.id)).version;
    expect((await admin.patch(`/api/admin/users/${frieda.id}`, { isActive: false, name: "Frieda F." })).status).toBe(200);
    expect((await get(olga, shared.id)).version).toBe(v);

    expect((await admin.patch(`/api/admin/users/${frieda.id}`, { isActive: true })).status).toBe(200);
    expect(names((await get(olga, shared.id)).data)).toEqual(["Olga Owner", "Frieda F."]);
    const reactivated = (await get(olga, sharedAssigned.id)).data.persons as Json[];
    expect(reactivated.filter((p) => p.userId === frieda.id).map((p) => p.id)).toEqual([keptId]);
    expect(names((await get(bea, own.id)).data)).toEqual(["Bea Berg", "Frieda F."]);
    // Reactivating an active account is no access gain (a deleted person stays deleted).
    await edit(olga, shared.id, (d) => {
      d.persons = d.persons.filter((p: Json) => p.userId !== frieda.id);
    });
    expect((await admin.patch(`/api/admin/users/${frieda.id}`, { isActive: true })).status).toBe(200);
    expect(names((await get(olga, shared.id)).data)).toEqual(["Olga Owner"]);
  });

  it("removes a deleted account's unassigned persons; the admin who inherits sessions gets none", async () => {
    const gustav = await createUser("gustav", "Gustav");
    const shared = await create(olga);
    const assigned = await create(olga, workshop("Eingeplant", { items: [block("a")] }));
    await share(shared.id, gustav);
    await share(assigned.id, gustav);
    await edit(olga, assigned.id, (d) => {
      d.items[0].personIds = [d.persons.find((p: Json) => p.userId === gustav.id).id];
    });
    const own = await create(gustav, workshop("Gustavs"));
    expect((await admin.del(`/api/admin/users/${gustav.id}`)).status).toBe(200);
    expect(names((await get(olga, shared.id)).data)).toEqual(["Olga Owner"]);
    expect((await get(olga, assigned.id)).data.persons.map((p: Json) => p.userId)).toEqual([olga.id, gustav.id]);
    const inherited = await get({ client: admin }, own.id);
    expect(inherited.permission).toBe("owner");
    expect(inherited.data.persons).toEqual([]);
  });

  // ── Reads ──────────────────────────────────────────────────────────────────

  it("leaves unassigned account persons out of the public link (assigned and team members stay, without userId)", async () => {
    const { id } = await create(olga, workshop("Öffentlich", {
      teams: [{ id: "t", name: "T", color: "#000000" }],
      persons: [{ id: "p-x", name: "Xaver", color: "#111111" }],
      items: [block("a")],
    }));
    for (const account of [bea, carl, dora]) await share(id, account, "view");
    await edit(olga, id, (d) => {
      d.items[0].personIds = [d.persons.find((p: Json) => p.userId === bea.id).id];
      d.persons.find((p: Json) => p.userId === carl.id).teamId = "t";
    });
    const token = (await olga.client.post(`/api/sessions/${id}/public-link`, { enabled: true })).body.publicToken;
    const pub = await new Client(server).get(`/api/public/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.body.session.data.persons.map((p: Json) => p.name)).toEqual(["Xaver", "Bea Berg", "Carl Kurz"]);
    expect(JSON.stringify(pub.body.session.data)).not.toContain("userId");
    expect(JSON.stringify(pub.body.session.data)).not.toContain("Dora");
    expect(JSON.stringify(pub.body.session.data)).not.toContain("Olga Owner");
  });

  it("never widens who reads a restricted field: a new share reads only what it is given", async () => {
    const { id } = await create(olga, workshop("Team", {
      teams: [{ id: "t", name: "Technik", color: "#000000" }],
      fields: [{ id: "f", name: "Regie intern", type: "longtext", visibleTo: { teamIds: ["t"] } }],
      items: [block("a", { fieldValues: { f: "GEHEIM" } })],
    }));
    await share(id, emil, "view");
    const view = await get(emil, id);
    expect(view.hiddenFieldCount).toBe(1);
    expect(JSON.stringify(view.data)).not.toContain("GEHEIM");
  });

  // ── Best effort: plan data never blocks access changes ─────────────────────

  it("grants and removes access even when the plan data cannot take a person", async () => {
    const broken = await create(olga, workshop("Kaputt", { persons: { not: "a list" } }));
    await share(broken.id, bea);
    expect((await get(olga, broken.id)).data.persons).toEqual({ not: "a list" });
    await unshare(broken.id, bea);

    // 50 bytes below the limit of 2 MB: one more person does not fit.
    const big = await create(olga, workshop("Groß", { items: [block("a")] }));
    const size = Number(server.sql("SELECT LENGTH(data_json) AS n FROM sessions WHERE id = ?", big.id).rows[0].n);
    await edit(olga, big.id, (d) => {
      d.items[0].notes = "x".repeat(2 * 1024 * 1024 - 50 - size);
    });
    expect(Number(server.sql("SELECT LENGTH(data_json) AS n FROM sessions WHERE id = ?", big.id).rows[0].n)).toBe(2 * 1024 * 1024 - 50);
    const before = await get(olga, big.id);
    await share(big.id, bea);
    const after = await get(olga, big.id);
    expect(after.version).toBe(before.version);
    expect(after.data.persons).toEqual(before.data.persons);
    expect((await get(bea, big.id)).permission).toBe("edit");

    const unreadable = await create(olga);
    server.sql("UPDATE sessions SET data_json = ? WHERE id = ?", "{kaputt", unreadable.id);
    await share(unreadable.id, carl);
    await unshare(unreadable.id, carl);
    expect(server.sql("SELECT data_json FROM sessions WHERE id = ?", unreadable.id).rows[0].data_json).toBe("{kaputt");
    server.sql("DELETE FROM sessions WHERE id = ?", unreadable.id);
  });

  it("creates the daily automatic version of the state before the first change of the day", async () => {
    const { id, session } = await create(olga, workshop("Versionen", { items: [block("a")] }));
    await share(id, carl, "view");
    const versions = (await olga.client.get(`/api/sessions/${id}/versions`)).body.versions as Json[];
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ kind: "auto", sessionVersion: session.version });
    const preview = (await olga.client.get(`/api/sessions/${id}/versions/${versions[0].id}`)).body.data;
    expect(preview.persons).toEqual([person(olga)]);
  });

  // ── R5: merge a person without an account with an account ────────────────

  it("merges a person without an account with an account (owner): references, activity, commitId, idempotent", async () => {
    const { id } = await create(olga, workshop("Zusammenlegen", {
      persons: [{ id: "p-bea", name: "Bea B.", color: "#111111" }],
      items: [block("a", { personIds: ["p-bea"] }), block("b")],
    }));
    await share(id, bea);
    await edit(olga, id, (d) => {
      d.items[1].personIds = [d.persons.find((p: Json) => p.userId === bea.id).id, "p-bea"];
    });
    const auto = (await get(olga, id)).data.persons.find((p: Json) => p.userId === bea.id);
    closeWindow(id);
    const before = await get(olga, id);
    const res = await link(olga, id, { userId: bea.id, personId: "p-bea", commitId: "merge-1" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ person: { id: "p-bea", name: "Bea B.", userId: bea.id }, mergedPersonIds: [auto.id], changed: true });
    const s = res.body.session;
    expect(s).toMatchObject({ version: before.version + 1, commitId: "merge-1", permission: "owner", updatedBy: { id: olga.id } });
    expect(s.data.persons).toEqual([{ id: "p-bea", name: "Bea B.", color: "#111111", userId: bea.id }, person(olga)]);
    expect(s.data.items.map((i: Json) => i.personIds)).toEqual([["p-bea"], ["p-bea"]]);
    expect((await olga.client.get(`/api/sessions/${id}/version`)).body.commitId).toBe("merge-1");
    const [entry] = await activity(olga, id);
    expect(entry).toMatchObject({ kind: "edit", actor: { user: { id: olga.id } }, changes: [
      { type: "person.merged", name: "Bea B.", account: "Bea Berg", from: ["Bea Berg"] },
    ] });
    // Again: nothing to do.
    const again = await link(olga, id, { userId: bea.id, personId: "p-bea" });
    expect(again.body).toMatchObject({ changed: false, mergedPersonIds: [], person: { id: "p-bea" } });
    expect(again.body.session.version).toBe(s.version);
    // The account name on request.
    const renamed = await link(olga, id, { userId: bea.id, personId: "p-bea", useAccountName: true });
    expect(renamed.body).toMatchObject({ changed: true, person: { name: "Bea Berg" } });
    expect((await activity(olga, id))[0].changes).toEqual([{ type: "person.renamed", from: "Bea B.", to: "Bea Berg" }]);
    // A stale editor base after the merge is a normal conflict.
    expectError(await olga.client.put(`/api/sessions/${id}`, { data: before.data, baseVersion: before.version }), 409, "conflict");
  });

  it("adds a person for an account without one (no personId), idempotent", async () => {
    const { id } = await create(olga);
    await share(id, carl);
    const existing = (await get(olga, id)).data.persons.find((p: Json) => p.userId === carl.id);
    const same = await link(olga, id, { userId: carl.id });
    expect(same.body).toMatchObject({ changed: false, person: { id: existing.id, userId: carl.id } });
    await edit(olga, id, (d) => {
      d.persons = d.persons.filter((p: Json) => p.userId !== carl.id);
    });
    const added = await link(carl, id, { userId: carl.id });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body).toMatchObject({ changed: true, person: { name: "Carl Kurz", userId: carl.id } });
    expect(added.body.person.id).toMatch(PERSON_ID);
    expect(added.body.session.data.persons).toEqual([person(olga), accountPerson({ id: carl.id, name: "Carl Kurz" })]);
    expect((await activity(olga, id))[0].changes).toEqual([{ type: "person.added", name: "Carl Kurz" }]);
  });

  it("lets editors merge, also remapping fields they cannot see, unless the merge changes who reads a restricted field", async () => {
    const { id } = await create(olga, workshop("Editor", {
      teams: [{ id: "t1", name: "Technik", color: "#000000" }, { id: "t2", name: "Moderation", color: "#333333" }],
      persons: [
        { id: "p-dora", name: "Dora", color: "#111111" },
        { id: "p-dora2", name: "Dora (Team)", color: "#222222", teamId: "t2" },
      ],
      fields: [
        { id: "f-pub", name: "Raum", type: "longtext" },
        { id: "f-dora", name: "Honorar Dora", type: "longtext", visibleTo: { personIds: [] } },
        { id: "f-team", name: "Technik intern", type: "longtext", visibleTo: { teamIds: ["t1"] } },
      ],
      items: [block("a", { fieldValues: { "f-dora": "GEHEIM-1", "f-team": "GEHEIM-2" } })],
    }));
    await share(id, emil); // the editor who merges, outside every restricted field
    await share(id, dora, "view");
    const autoDora = (await get(olga, id)).data.persons.find((p: Json) => p.userId === dora.id);
    // Dora's own (auto) person may read „Honorar Dora“; it is in no team.
    await edit(olga, id, (d) => {
      d.fields[1].visibleTo = { personIds: [autoDora.id] };
    });
    expect((await get(dora, id)).hiddenFieldCount).toBe(1);

    // Allowed: Dora keeps exactly what she reads – the hidden visibleTo is remapped on the server.
    const ok = await link(emil, id, { userId: dora.id, personId: "p-dora" });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.session.permission).toBe("edit");
    expect(ok.body.session.hiddenFieldCount).toBe(2);
    expect(JSON.stringify(ok.body.session)).not.toContain("GEHEIM");
    const stored = await get(olga, id);
    expect(stored.data.fields[1].visibleTo).toEqual({ personIds: ["p-dora"] });
    expect(stored.data.persons.map((p: Json) => [p.id, p.userId ?? null])).toEqual([
      ["p-dora", dora.id],
      ["p-dora2", null],
      [expect.stringMatching(PERSON_ID), olga.id],
      [expect.stringMatching(PERSON_ID), emil.id],
    ]);
    expect((await get(dora, id)).hiddenFieldCount).toBe(1);

    // Refused (narrow): the survivor is in team t2, the absorbed person in t1 (which reads „Technik intern“).
    await edit(olga, id, (d) => {
      const p = d.persons.find((x: Json) => x.id === "p-dora");
      delete p.userId;
      d.persons.push({ id: "auto-2", name: "Dora", color: "#047857", userId: dora.id, teamId: "t1" });
    });
    const narrowBefore = await get(olga, id);
    const narrow = await link(emil, id, { userId: dora.id, personId: "p-dora2" });
    expectError(narrow, 403, "visibility_owner_only");
    expect(narrow.body.message).toBe(MERGE_REFUSED);
    expect((await get(olga, id)).version).toBe(narrowBefore.version);

    // Refused (widen): „p-dora“ may read „Honorar Dora“; the account's current person may not.
    const widen = await link(emil, id, { userId: dora.id, personId: "p-dora" });
    expectError(widen, 403, "visibility_owner_only");
    expect(widen.body.message).toBe(MERGE_REFUSED);

    // The owner may: „p-dora“ has no team and takes t1 from the absorbed person; Dora reads both fields.
    const owner = await link(olga, id, { userId: dora.id, personId: "p-dora" });
    expect(owner.status, JSON.stringify(owner.body)).toBe(200);
    expect(owner.body.session.data.persons.find((p: Json) => p.id === "p-dora")).toMatchObject({ userId: dora.id, teamId: "t1" });
    expect((await get(dora, id)).hiddenFieldCount).toBe(0);
  });

  it("checks rights and input of the link endpoint", async () => {
    // „Vergeben“ is assigned: a new session keeps another account's person only then.
    const { id } = await create(olga, workshop("Rechte", {
      persons: [{ id: "p-free", name: "Frei", color: "#111111" }, { id: "p-taken", name: "Vergeben", color: "#222222", userId: 999999 }],
      items: [block("a", { personIds: ["p-taken"] })],
    }));
    await share(id, bea, "view");
    await share(id, carl);
    expectError(await link(bea, id, { userId: carl.id, personId: "p-free" }), 403, "forbidden");
    expectError(await link(otto, id, { userId: carl.id, personId: "p-free" }), 404, "not_found");
    expectError(await new Client(server).post(`/api/sessions/${id}/persons/link`, { userId: carl.id }), 401, "unauthenticated");
    const invalid = async (body: Json, field: string) => {
      const res = await link(olga, id, body);
      expectError(res, 422, "validation");
      expect(Object.keys(res.body.fields)).toContain(field);
      return res.body.fields[field] as string;
    };
    expect(await invalid({ userId: otto.id, personId: "p-free" }, "userId")).toBe("Dieses Konto hat keinen Zugriff auf diese Session.");
    expect(await invalid({ personId: "p-free" }, "userId")).toContain("userId");
    expect(await invalid({ userId: carl.id, personId: "p-nope" }, "personId")).toBe("Diese Person gibt es in der Session nicht (mehr).");
    expect(await invalid({ userId: carl.id, personId: "p-taken" }, "personId")).toBe("Diese Person ist schon mit einem anderen Konto verknüpft.");
    await invalid({ userId: carl.id, personId: "x".repeat(201) }, "personId");
    await invalid({ userId: carl.id, personId: "p-free", useAccountName: "ja" }, "useAccountName");
    await invalid({ userId: carl.id, personId: "p-free", commitId: "nicht gültig!" }, "commitId");
    // An inactive member has no access.
    expect((await admin.patch(`/api/admin/users/${carl.id}`, { isActive: false })).status).toBe(200);
    expect(await invalid({ userId: carl.id, personId: "p-free" }, "userId")).toBe("Dieses Konto hat keinen Zugriff auf diese Session.");
    expect((await admin.patch(`/api/admin/users/${carl.id}`, { isActive: true })).status).toBe(200);
    expect((await carl.client.login(carl.email, PW)).status).toBe(200);
    // Malformed persons.
    const broken = await create(olga, workshop("Kaputt", { persons: { x: 1 } }));
    await share(broken.id, carl);
    const res = await link(olga, broken.id, { userId: carl.id, personId: "p-free" });
    expectError(res, 422, "validation");
    expect(res.body.fields.personId).toBe("Die Mitwirkenden dieser Session lassen sich nicht ändern.");
  });

  it("merges in a session with attachments (blob lock) and keeps them", async () => {
    const { id } = await create(olga, workshop("Anhang", {
      fields: [{ id: "f", name: "Datei", type: "file" }],
      persons: [{ id: "p-emil", name: "Emil", color: "#111111" }],
      items: [block("a")],
    }));
    await share(id, emil);
    const upload = await olga.client.upload(`/api/sessions/${id}/attachments`, { name: "a.pdf", data: "%PDF-1.4\n%%EOF\n" });
    expect(upload.status, JSON.stringify(upload.body)).toBe(201);
    await edit(olga, id, (d) => {
      d.items[0].fieldValues = { f: [upload.body.attachment] };
    });
    const res = await link(olga, id, { userId: emil.id, personId: "p-emil" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(withoutAccountPersons(res.body.session.data).persons).toEqual([]);
    expect(res.body.session.data.items[0].fieldValues.f[0].attachmentId).toBe(upload.body.attachment.attachmentId);
    const list = (await olga.client.get(`/api/sessions/${id}/attachments`)).body.attachments as Json[];
    expect(list).toEqual([expect.objectContaining({ referenced: true })]);
  });
});
