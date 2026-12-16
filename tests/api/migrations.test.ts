import { crc32, deflateSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { Client, bearer, rawRequest, startServer, type Json, type TestServer } from "./helpers";

/*
 * Schema migrations (api/_lib/migrations.php): a fresh database ends at the
 * latest version, and a database at schema 5 (end of wave 2) is upgraded to
 * 6 (passkeys), 7 (MCP/OAuth), 8 (profile pictures) and the wave 4 versions
 * (9: sessions.agenda_token, 10: session_user_prefs, 11: mail_log) and 12
 * (sessions.removed_hidden_values) and the wave 5 version 13 (history: session_versions,
 * session_version_attachments, session_activity, sessions.auto_version_day/last_restore) on the
 * first request without losing data. With SP_DB_DSN=mysql:… this runs against MySQL/MariaDB.
 */

/**
 * Applied schema versions in order. Wave 4: 9 and 10 belong to the sessions
 * package (agenda link, per-person preferences), 11 is mail_log (e-mail
 * sending), 12 keeps the hidden field values of removed items for undo
 * (field visibility). Wave 5: 13 is the activity log and saved versions (history).
 */
const VERSIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const LATEST = VERSIONS[VERSIONS.length - 1];
const WAVE3_TABLES = ["passkeys", "webauthn_challenges", "oauth_clients", "mcp_grants", "mcp_tokens", "oauth_codes", "mcp_audit"];
const WAVE4_TABLES = ["session_user_prefs", "mail_log"];
const WAVE5_TABLES = ["session_versions", "session_version_attachments", "session_activity"];
const isMysql = (process.env.SP_DB_DSN ?? "").startsWith("mysql:");

const servers: TestServer[] = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => s.stop()));
});

function versions(server: TestServer): number[] {
  return server.sql("SELECT version FROM schema_migrations ORDER BY version").rows.map((r: Json) => Number(r.version));
}

function tableExists(server: TestServer, table: string): boolean {
  const sql = isMysql
    ? "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?"
    : "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?";
  return Number(server.sql(sql, table).rows[0].n) === 1;
}

/** A valid 32×32 truecolour PNG (as a resized browser canvas would be). */
function png(size = 32): Buffer {
  const chunk = (type: string, data: Buffer = Buffer.alloc(0)) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + size * 3, 0x80);
  row[0] = 0;
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
    chunk("IEND"),
  ]);
}

describe("schema migrations", () => {
  it("bring a fresh database to the latest version", async () => {
    const server = await startServer();
    servers.push(server);
    expect(versions(server)).toEqual(VERSIONS);
    for (const table of [...WAVE3_TABLES, ...WAVE4_TABLES, ...WAVE5_TABLES]) expect(tableExists(server, table), table).toBe(true);
    // New user columns exist (the query fails otherwise).
    expect(server.sql("SELECT webauthn_user_id, avatar_sha256, avatar_mime FROM users").rows).toEqual([]);
    expect(server.sql("SELECT agenda_token, removed_hidden_values, auto_version_day, last_restore FROM sessions").rows).toEqual([]);
    // Re-running is a no-op.
    expect(server.cli("migrate")).toContain(String(LATEST));
    expect(versions(server)).toEqual(VERSIONS);
  });

  it("upgrade a wave 4 database (schema 12) to 13 and start the history lazily", async () => {
    let seed: Json = null;
    const server = await startServer(
      { SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" },
      {
        prepare: (php) => {
          seed = JSON.parse(php("tests/api/migrate-to.php", "12", "--seed"));
        },
      },
    );
    servers.push(server);
    expect(seed).toMatchObject({ version: 12 });
    expect(versions(server)).toEqual(VERSIONS);
    for (const table of WAVE5_TABLES) expect(tableExists(server, table), table).toBe(true);
    expect(server.sql("SELECT auto_version_day, last_restore FROM sessions WHERE id = ?", seed.sessionId).rows)
      .toEqual([{ auto_version_day: null, last_restore: null }]);

    // No backfill: an existing session starts with an empty history …
    const user = new Client(server);
    expect((await user.login("user@example.org", "upgrade-pass-1234")).status).toBe(200);
    const activity = await user.get(`/api/sessions/${seed.sessionId}/activity`);
    expect(activity.status, JSON.stringify(activity.body)).toBe(200);
    expect(activity.body).toMatchObject({ entries: [], hasMore: false, since: null, actors: [] });
    expect((await user.get(`/api/sessions/${seed.sessionId}/versions`)).body.versions).toEqual([]);
    const detail = (await user.get(`/api/sessions/${seed.sessionId}`)).body.session;
    expect(detail.lastRestore).toBeNull();

    // … and the first change keeps the state before it as an automatic version.
    detail.data.items[0].duration = 20;
    const saved = await user.put(`/api/sessions/${seed.sessionId}`, { data: detail.data, baseVersion: detail.version });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const list = (await user.get(`/api/sessions/${seed.sessionId}/versions`)).body.versions;
    expect(list).toEqual([expect.objectContaining({ kind: "auto", sessionVersion: 3, title: "Vor dem Upgrade" })]);
    const restored = (await user.get(`/api/sessions/${seed.sessionId}/versions/${list[0].id}`)).body.data;
    expect(restored.items[0]).toMatchObject({ title: "Begrüßung", duration: 15 });
    const after = (await user.get(`/api/sessions/${seed.sessionId}/activity`)).body;
    expect(after.entries[0].changes).toEqual([{ type: "item.duration", itemId: "b1", title: "Begrüßung", from: 15, to: 20 }]);
    if (isMysql) {
      // Re-running 13 after an interrupted MySQL run is tolerated (1060 / IF NOT EXISTS).
      server.sql("DELETE FROM schema_migrations WHERE version = 13");
      expect(server.cli("migrate")).toContain("13");
      expect(versions(server)).toEqual(VERSIONS);
    }
  });

  it("upgrade a wave 2 database (schema 5) to the latest version and keep its data", async () => {
    let seed: Json = null;
    const server = await startServer(
      { SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" },
      {
        prepare: (php) => {
          seed = JSON.parse(php("tests/api/migrate-to.php", "5", "--seed"));
        },
      },
    );
    servers.push(server);
    expect(seed).toMatchObject({ version: 5 });
    // The server's first request (startup probe) ran migrations 6 and later.
    expect(versions(server)).toEqual(VERSIONS);
    for (const table of [...WAVE3_TABLES, ...WAVE4_TABLES]) expect(tableExists(server, table), table).toBe(true);
    const rows = server.sql("SELECT email, webauthn_user_id, avatar_sha256, avatar_mime FROM users ORDER BY id").rows;
    expect(rows).toEqual([
      { email: "admin@example.org", webauthn_user_id: null, avatar_sha256: null, avatar_mime: null },
      { email: "user@example.org", webauthn_user_id: null, avatar_sha256: null, avatar_mime: null },
    ]);

    // Old branding without fontFamily reads as "built-in default".
    const anon = new Client(server);
    const state = await anon.get("/api/auth/state");
    expect(state.status).toBe(200);
    expect(state.body.branding).toMatchObject({ appName: "Upgrade-Test", fontFamily: null });
    expect(state.body.mcp).toEqual({ enabled: true });

    // Existing accounts log in; user objects gain avatarUrl, prefs are kept.
    const admin = new Client(server);
    const login = await admin.login("admin@example.org", "upgrade-pass-1234");
    expect(login.status, JSON.stringify(login.body)).toBe(200);
    expect(login.body.user).toMatchObject({ id: seed.adminId, role: "admin", avatarUrl: null });
    const me = await admin.get("/api/me");
    expect(me.body.prefs).toMatchObject({ fontFamily: "archivo", theme: "dark" });

    // Existing sessions and shares are intact; owner/updatedBy are UserRefs.
    const user = new Client(server);
    expect((await user.login("user@example.org", "upgrade-pass-1234")).status).toBe(200);
    const list = await user.get("/api/sessions");
    expect(list.status).toBe(200);
    const listed = list.body.sessions.find((s: Json) => s.id === seed.sessionId);
    expect(listed).toMatchObject({
      title: "Vor dem Upgrade",
      version: 3,
      permission: "edit",
      owner: { id: seed.adminId, name: "Ada Admin", avatarUrl: null },
      updatedBy: { id: seed.userId, name: "Uli User", avatarUrl: null },
      // Wave 4: no Ablauf-Link, not marked as favourite or archived.
      hasAgendaLink: false,
      favorite: false,
      archivedAt: null,
    });
    expect(server.sql("SELECT agenda_token, removed_hidden_values FROM sessions WHERE id = ?", seed.sessionId).rows)
      .toEqual([{ agenda_token: null, removed_hidden_values: null }]);
    const marked = await user.patch(`/api/sessions/${seed.sessionId}/prefs`, { favorite: true });
    expect(marked.body).toEqual({ favorite: true, archivedAt: null });
    const detail = await user.get(`/api/sessions/${seed.sessionId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.session.data.items[0].title).toBe("Begrüßung");

    // Wave 3 features work on the upgraded data.
    const passkeys = await user.get("/api/me/passkeys");
    expect(passkeys.status).toBe(200);
    expect(passkeys.body.passkeys).toEqual([]);

    const pat = await user.post("/api/me/mcp/tokens", { name: "Upgrade", scopes: ["sessions:read"], expiresInDays: 30 });
    expect(pat.status, JSON.stringify(pat.body)).toBe(201);
    const call = await rawRequest(server, "POST", "/api/mcp", {
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25", ...bearer(pat.body.secret) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_sessions", arguments: {} } }),
    });
    expect(call.status, call.text).toBe(200);
    expect(call.body.result.isError).toBe(false);
    expect(call.body.result.structuredContent.sessions.map((s: Json) => s.id)).toContain(seed.sessionId);

    const upload = await user.upload("/api/me/avatar", { name: "avatar.png", data: png(), type: "image/png" });
    expect(upload.status, JSON.stringify(upload.body)).toBe(200);
    expect(upload.body.user.avatarUrl).toMatch(new RegExp(`^/api/users/${seed.userId}/avatar\\?v=[0-9a-f]{16}$`));
    const afterUpload = await admin.get("/api/sessions");
    expect(afterUpload.body.sessions.find((s: Json) => s.id === seed.sessionId).updatedBy.avatarUrl).toBe(upload.body.user.avatarUrl);

    const adminUsers = await admin.get("/api/admin/users");
    expect(adminUsers.status).toBe(200);
    expect(adminUsers.body.users.map((u: Json) => [u.email, u.passkeyCount])).toEqual([
      ["admin@example.org", 0],
      ["user@example.org", 0],
    ]);

    // Wave 4 e-mail sending: unconfigured after the upgrade, existing
    // invitations are listed without mail status.
    server.sql(
      "INSERT INTO invites (token_hash, email, role, created_by, created_at, expires_at) VALUES (?, ?, 'user', ?, ?, ?)",
      "a".repeat(64), "old-invite@example.org", seed.adminId, "2026-01-01T00:00:00Z", "2099-01-01T00:00:00Z",
    );
    const invites = await admin.get("/api/admin/invites");
    expect(invites.body.invites.find((i: Json) => i.email === "old-invite@example.org")).toMatchObject({ mail: null });
    const mail = await admin.get("/api/admin/mail");
    expect(mail.status).toBe(200);
    expect(mail.body.status.problems.map((p: Json) => p.code)).toEqual(["not_configured"]);

    if (isMysql) {
      // MySQL DDL is not transactional: after an interrupted run the columns
      // and tables of 6–8 may already exist while schema_migrations does not
      // list them. A re-run must tolerate that (error 1060, IF NOT EXISTS).
      server.sql("DELETE FROM schema_migrations WHERE version >= 6");
      expect(server.cli("migrate")).toContain(String(LATEST));
      expect(versions(server)).toEqual(VERSIONS);
      expect(server.sql("SELECT COUNT(*) AS n FROM mcp_grants").rows[0].n).toBeGreaterThan(0);
    } else {
      expect(server.cli("migrate")).toContain(String(LATEST));
    }
  });
});
