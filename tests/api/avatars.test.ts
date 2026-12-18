import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, startServer, workshop, type Json, type TestServer } from "./helpers";

/*
 * Profile pictures (docs/API.md "Profilbilder"): upload, validation,
 * delivery with caching headers, access control, blob release on replace /
 * remove / account deletion, GC safety and `avatarUrl` in user objects.
 * Tests within the describe block build on each other and run in order.
 */

const PW = "user-password-1";
const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };

// ── Fixtures ─────────────────────────────────────────────────────────────────

/** 64×64 lossy WebP and baseline JPEG (GD), as a browser canvas would produce them. */
const WEBP = Buffer.from(
  "UklGRmICAABXRUJQVlA4IFYCAABQDwCdASpAAEAAPl0kjEWjoiEb/1YAOAXEtgBi/e1Cf9y/BH8bur12V7PYZl+z+0ntAeIn0gPMB+zPrq+gD0AP2j6wD0AP2Z9NL2I/2q/dT2Zv/RnABzgtxzxm9gD9AFlEW87bUfL3QXlHXPRD5mtzVE6UXJTMmRogxpOje+1ipgTw4AD+7U3f/1ZjuQxwf/pndyjn4dHDeKC04k14i6TujnDk+iDJwVZnHPzRbqtvxMczgQqGXPBZQVC/+quS6feNvokUhJgB9g347XmSpTwXqjJms04ffhYFenQZnaVtoPXOqmgL+1Znd24lWUQ/MBd/S93WfWv3mdakgVTy6/8K2T6t2IJ4Bj/iEP8B8XwDhkNvdYM8O/WpMv0Y/v2tsnBekJ2kARvQut3R2vVTTE8Tuwo/O0I5yM1yM8Tg+x8bMU5zbJHlwZsmlPkwJqjvBzzIGMV6YvKflJYVlPVWjZtTbRJQ4c0Ef/IDoOmR5o9uJ7j9of7rmEtcS1UA/edylnUbsoIkUm64cXQpMCScuek+DoyR9BUz+Z4sJsR0a975CYWq0Jkd0InsDm0FPK52hNaKKSkmNsZ1cqh4UucFuGrhlUQPaZLaDHJygUgrJIjczep8SkOFmXCi/6igiDqR7CPKJUBNydrHjzPyTKspsE/+INX7HRQOwTI/CwQV9pB1QHgxaSgclve4HZ0v/ipPV8/hNzGslPkC1RfQ42GLLOHWf6vz9ld7hLBT7i607LxoladecYLmne/sXQaoLiW/eXn9coEblfIictaCh41torqaQ+WniAAA",
  "base64",
);
const WEBP_RED = Buffer.from(
  "UklGRkgAAABXRUJQVlA4IDwAAACQAwCdASpAAEAAPm02mEkkIyKhIggAgA2JaQAAEZ9x1gArxCmAAP7uCh5///sHf/+cB//zgP6KAAAAAAA=",
  "base64",
);
const JPEG = Buffer.from(
  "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",
  "base64",
);

/** One PNG chunk (length, type, data, CRC). */
function chunk(type: string, data: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, crc]);
}

/** A valid truecolour PNG of the given size, optionally with extra chunks before IDAT. */
function png(width: number, height: number, extra: Buffer[] = [], rgb: [number, number, number] = [40, 120, 200]): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", ihdr),
    ...extra,
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND"),
  ]);
}

/** WebP with a VP8X header (flags) in front of the lossy WEBP fixture's VP8 chunk. */
function webpWithFlags(flags: number, extraChunks: Buffer[] = []): Buffer {
  const vp8 = WEBP.subarray(12); // "VP8 " chunk
  const vp8x = Buffer.alloc(18);
  vp8x.write("VP8X", 0, "latin1");
  vp8x.writeUInt32LE(10, 4);
  vp8x[8] = flags;
  vp8x.writeUIntLE(63, 12, 3); // canvas width − 1
  vp8x.writeUIntLE(63, 15, 3); // canvas height − 1
  const body = Buffer.concat([Buffer.from("WEBP", "latin1"), vp8x, vp8, ...extraChunks]);
  const riff = Buffer.alloc(8);
  riff.write("RIFF", 0, "latin1");
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

function webpChunk(fourcc: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(fourcc, 0, "latin1");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

/** JPEG with an extra segment right after SOI. */
function jpegWithSegment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([JPEG.subarray(0, 2), head, payload, JPEG.subarray(2)]);
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const blobFile = (server: TestServer, data: Buffer) => {
  const hash = sha256(data);
  return join(server.dataDir, "blobs", hash.slice(0, 2), hash);
};

function expectError(res: { status: number; body: Json }, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
  expect(typeof res.body.message).toBe("string");
}

async function createUser(admin: Client, server: TestServer, key: string): Promise<{ id: number; client: Client }> {
  const res = await admin.post("/api/admin/users", { name: key[0].toUpperCase() + key.slice(1), email: `${key}@example.org`, role: "user", password: PW });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const client = new Client(server);
  expect((await client.login(`${key}@example.org`, PW)).status).toBe(200);
  return { id: res.body.user.id, client };
}

const upload = (client: Client, data: Buffer, name = "avatar.webp", type = "image/webp") =>
  client.upload("/api/me/avatar", { name, data, type });

const avatarUrlPattern = (id: number) => new RegExp(`^/api/users/${id}/avatar\\?v=[0-9a-f]{16}$`);

describe("profile pictures", () => {
  let server: TestServer;
  let admin: Client;
  let olga: { id: number; client: Client };
  let emil: { id: number; client: Client };
  let vera: { id: number; client: Client };
  let olgaUrl: string;

  beforeAll(async () => {
    server = await startServer({ SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
    admin = new Client(server);
    expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
    olga = await createUser(admin, server, "olga");
    emil = await createUser(admin, server, "emil");
    vera = await createUser(admin, server, "vera");
  });

  afterAll(async () => {
    await server?.stop();
  });

  it("starts without a picture (avatarUrl null)", async () => {
    expect((await olga.client.get("/api/me")).body.user.avatarUrl).toBeNull();
    expect((await olga.client.get("/api/auth/state")).body.user.avatarUrl).toBeNull();
    expectError(await olga.client.get(`/api/users/${olga.id}/avatar`), 404, "not_found");
  });

  it("uploads a WebP and answers with the updated user", async () => {
    const res = await upload(olga.client, WEBP, "ich.png", "text/html");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.user).toMatchObject({ id: olga.id, name: "Olga", avatarUrl: expect.stringMatching(avatarUrlPattern(olga.id)) });
    expect(res.body.user.avatarUrl.endsWith(`?v=${sha256(WEBP).slice(0, 16)}`)).toBe(true);
    olgaUrl = res.body.user.avatarUrl;
    expect(existsSync(blobFile(server, WEBP))).toBe(true);
    expect((await olga.client.get("/api/me")).body.user.avatarUrl).toBe(olgaUrl);
    expect((await olga.client.get("/api/auth/state")).body.user.avatarUrl).toBe(olgaUrl);
  });

  it("serves the picture to logged-in people with strict headers", async () => {
    const res = await emil.client.fetchRaw("GET", olgaUrl);
    expect(res.status).toBe(200);
    expect(res.bytes.equals(WEBP)).toBe(true);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(res.headers.get("content-disposition")).toMatch(/^inline; filename="avatar\.webp"/);
    expect(res.headers.get("etag")).toBe(`"${sha256(WEBP)}"`);
    // Current version → cacheable for a year, privately.
    expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  });

  it("revalidates without or with a stale version and answers 304 to If-None-Match", async () => {
    const plain = await emil.client.fetchRaw("GET", `/api/users/${olga.id}/avatar`);
    expect(plain.status).toBe(200);
    expect(plain.headers.get("cache-control")).toBe("private, no-cache");
    const stale = await emil.client.fetchRaw("GET", `/api/users/${olga.id}/avatar?v=0000000000000000`);
    expect(stale.headers.get("cache-control")).toBe("private, no-cache");

    const etag = plain.headers.get("etag") ?? "";
    const notModified = await emil.client.fetchRaw("GET", olgaUrl, { headers: { "If-None-Match": etag } });
    expect(notModified.status).toBe(304);
    expect(notModified.bytes.length).toBe(0);
    expect(notModified.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    const weak = await emil.client.fetchRaw("GET", olgaUrl, { headers: { "If-None-Match": `W/${etag}` } });
    expect(weak.status).toBe(304);

    const head = await emil.client.fetchRaw("HEAD", olgaUrl);
    expect(head.status).toBe(200);
    expect(head.bytes.length).toBe(0);
    expect(head.headers.get("content-length")).toBe(String(WEBP.length));
  });

  it("requires a login to see pictures and checks the id", async () => {
    const anon = new Client(server);
    expectError(await anon.get(olgaUrl), 401, "unauthenticated");
    expectError(await emil.client.get("/api/users/abc/avatar"), 400, "bad_request");
    expectError(await emil.client.get("/api/users/0/avatar"), 400, "bad_request");
    expectError(await emil.client.get("/api/users/99999/avatar"), 404, "not_found");
    expectError(await emil.client.get(`/api/users/${vera.id}/avatar`), 404, "not_found");
  });

  it("requires a login and the CSRF token to upload or remove", async () => {
    const anon = new Client(server);
    expectError(await upload(anon, WEBP), 401, "unauthenticated");
    expectError(await olga.client.upload("/api/me/avatar", { name: "a.webp", data: WEBP }, { csrf: false }), 403, "csrf");
    expectError(await olga.client.del("/api/me/avatar", undefined, { csrf: false }), 403, "csrf");
    expect((await olga.client.get("/api/me")).body.user.avatarUrl).toBe(olgaUrl);
  });

  it("accepts JPEG and PNG, also non-square, and stores the detected type", async () => {
    const jpeg = await upload(emil.client, JPEG, "foto.webp", "image/webp");
    expect(jpeg.status, JSON.stringify(jpeg.body)).toBe(200);
    const served = await olga.client.fetchRaw("GET", jpeg.body.user.avatarUrl);
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    expect(served.headers.get("content-disposition")).toMatch(/filename="avatar\.jpg"/);

    const wide = png(64, 32);
    const pngRes = await upload(emil.client, wide, "x.png", "image/png");
    expect(pngRes.status, JSON.stringify(pngRes.body)).toBe(200);
    expect((await olga.client.fetchRaw("GET", pngRes.body.user.avatarUrl)).headers.get("content-type")).toBe("image/png");
    // Replacing released the JPEG.
    expect(existsSync(blobFile(server, JPEG))).toBe(false);
    expect(existsSync(blobFile(server, wide))).toBe(true);
  });

  it("rejects everything that is not a clean PNG, JPEG or WebP", async () => {
    const bad = async (data: Buffer | string, name: string, type: string, pattern?: RegExp) => {
      const res = await upload(vera.client, Buffer.from(data), name, type);
      expectError(res, 422, "validation");
      expect(typeof res.body.fields?.file, name).toBe("string");
      if (pattern) expect(res.body.fields.file, name).toMatch(pattern);
    };
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>';
    await bad(svg, "a.svg", "image/svg+xml", /PNG-, JPEG- und WebP/);
    await bad(svg, "a.png", "image/png", /PNG-, JPEG- und WebP/);
    await bad("<!doctype html><html><body><script>alert(document.cookie)</script></body></html>", "a.png", "image/png");
    await bad(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"), "a.gif", "image/gif");
    await bad("", "empty.png", "image/png");
    await bad("not an image at all", "a.webp", "image/webp");

    // Polyglots: valid image plus HTML appended, or hidden in a text chunk / comment.
    await bad(Buffer.concat([png(32, 32), Buffer.from("<html><script>alert(1)</script></html>")]), "p.png", "image/png", /zusätzliche Daten/);
    await bad(png(32, 32, [chunk("tEXt", Buffer.from("Comment\0<script>alert(1)</script>"))]), "t.png", "image/png", /zusätzliche Daten/);
    await bad(Buffer.concat([JPEG, Buffer.from("<html><body>x</body></html>")]), "p.jpg", "image/jpeg");
    await bad(jpegWithSegment(0xfe, Buffer.from("<svg onload=alert(1)>")), "c.jpg", "image/jpeg");
    await bad(Buffer.concat([WEBP, Buffer.from("<script>")]), "p.webp", "image/webp");
    // A PNG header in front of HTML (truncated, no IEND).
    await bad(Buffer.concat([png(32, 32).subarray(0, 33), Buffer.from("<html>")]), "h.png", "image/png");
    // Broken checksum.
    const broken = png(32, 32);
    broken[broken.length - 20] ^= 0xff;
    await bad(broken, "crc.png", "image/png");

    // Animation and metadata.
    const actl = Buffer.alloc(8);
    actl.writeUInt32BE(1, 0);
    await bad(png(32, 32, [chunk("acTL", actl)]), "apng.png", "image/png", /Animierte/);
    await bad(webpWithFlags(0x02), "anim.webp", "image/webp", /Animierte/);
    await bad(png(32, 32, [chunk("eXIf", Buffer.from("MM\0*\0\0\0\x08\0\0", "latin1"))]), "exif.png", "image/png", /Metadaten/);
    await bad(webpWithFlags(0x08, [webpChunk("EXIF", Buffer.from("MM\0*\0\0\0\x08\0\0", "latin1"))]), "exif.webp", "image/webp", /Metadaten/);
    await bad(jpegWithSegment(0xe1, Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\0", "latin1")), "exif.jpg", "image/jpeg", /Metadaten/);

    // Dimensions.
    await bad(png(1025, 16), "wide.png", "image/png", /16 und 1024 Pixel/);
    await bad(png(16, 1100), "tall.png", "image/png", /16 und 1024 Pixel/);
    await bad(png(8, 8), "tiny.png", "image/png", /16 und 1024 Pixel/);

    expect((await vera.client.get("/api/me")).body.user.avatarUrl).toBeNull();
  });

  it("accepts a plain VP8X WebP and the largest allowed size", async () => {
    const vp8x = await upload(vera.client, webpWithFlags(0x00));
    expect(vp8x.status, JSON.stringify(vp8x.body)).toBe(200);
    const big = await upload(vera.client, png(1024, 1024, [], [10, 20, 30]), "big.png", "image/png");
    expect(big.status, JSON.stringify(big.body)).toBe(200);
  });

  it("rejects files over 512 KB with 413", async () => {
    const res = await upload(vera.client, Buffer.concat([png(32, 32), Buffer.alloc(512 * 1024)]), "big.png", "image/png");
    expectError(res, 413, "payload_too_large");
    expect(typeof res.body.fields?.file).toBe("string");
    expectError(await vera.client.upload("/api/me/avatar", null), 422, "validation");
  });

  it("deduplicates identical pictures and releases files only when unused", async () => {
    // Emil uses the same picture as Olga: one file.
    const same = await upload(emil.client, WEBP);
    expect(same.status).toBe(200);
    expect(same.body.user.avatarUrl).toBe(olgaUrl.replace(`/users/${olga.id}/`, `/users/${emil.id}/`));
    // Olga replaces hers: the file stays (Emil still uses it).
    const replaced = await upload(olga.client, WEBP_RED);
    expect(replaced.status).toBe(200);
    expect(replaced.body.user.avatarUrl).not.toBe(olgaUrl);
    expect(existsSync(blobFile(server, WEBP))).toBe(true);
    // The old version URL is no longer cacheable for long.
    expect((await vera.client.fetchRaw("GET", olgaUrl)).headers.get("cache-control")).toBe("private, no-cache");
    // Emil removes his: now the file is gone. Removing again is fine.
    const removed = await emil.client.del("/api/me/avatar");
    expect(removed.status).toBe(200);
    expect(removed.body.user.avatarUrl).toBeNull();
    expect(existsSync(blobFile(server, WEBP))).toBe(false);
    expect((await emil.client.del("/api/me/avatar")).status).toBe(200);
    expectError(await vera.client.get(`/api/users/${emil.id}/avatar`), 404, "not_found");
  });

  it("never loses pictures in the attachment garbage collection", async () => {
    const before = (await olga.client.get("/api/me")).body.user.avatarUrl;
    server.cli("gc-attachments", "--full");
    expect(existsSync(blobFile(server, WEBP_RED))).toBe(true);
    const res = await vera.client.fetchRaw("GET", before);
    expect(res.status).toBe(200);
    expect(res.bytes.equals(WEBP_RED)).toBe(true);
  });

  it("puts avatarUrl into every user object of the logged-in API", async () => {
    const url = (await olga.client.get("/api/me")).body.user.avatarUrl as string;
    expect(url).toMatch(avatarUrlPattern(olga.id));

    // People search and shares.
    const search = await emil.client.get("/api/users?q=olga");
    expect(search.body.users).toEqual([{ id: olga.id, name: "Olga", email: "olga@example.org", avatarUrl: url }]);
    const created = await olga.client.post("/api/sessions", { data: workshop("Mit Bild") });
    const sessionId = created.body.session.id;
    expect(created.body.session.owner).toEqual({ id: olga.id, name: "Olga", avatarUrl: url });
    expect(created.body.session.updatedBy).toEqual({ id: olga.id, name: "Olga", avatarUrl: url });
    const shared = await olga.client.put(`/api/sessions/${sessionId}/shares/${emil.id}`, { permission: "edit" });
    expect(shared.body.shares[0].user).toEqual({ id: emil.id, name: "Emil", email: "emil@example.org", avatarUrl: null });

    // Session list, version polling, conflict body.
    const listed = (await emil.client.get("/api/sessions")).body.sessions.find((s: Json) => s.id === sessionId);
    expect(listed.owner.avatarUrl).toBe(url);
    expect((await emil.client.get(`/api/sessions/${sessionId}/version`)).body.updatedBy.avatarUrl).toBe(url);
    // The share appended Emil's person (wave 6) and raised the version.
    const v1 = (await olga.client.get(`/api/sessions/${sessionId}/version`)).body.version;
    expect((await olga.client.put(`/api/sessions/${sessionId}`, { data: workshop("Neu"), baseVersion: v1 })).status).toBe(200);
    const conflict = await emil.client.put(`/api/sessions/${sessionId}`, { data: workshop("Alt"), baseVersion: v1 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.session.owner.avatarUrl).toBe(url);

    // Live envelope.
    const live = await olga.client.put(`/api/sessions/${sessionId}/live`, { state: { running: false }, baseVersion: 0 });
    expect(live.status, JSON.stringify(live.body)).toBe(200);
    expect(live.body.live.updatedBy).toEqual({ id: olga.id, name: "Olga", avatarUrl: url });

    // Admin list and invites.
    const adminList = (await admin.get("/api/admin/users")).body.users.find((u: Json) => u.id === olga.id);
    expect(adminList.avatarUrl).toBe(url);
    const invite = await admin.post("/api/admin/invites", { role: "user" });
    expect(invite.body.invite.createdBy).toEqual({ id: admin.user.id, name: "Ada Admin", avatarUrl: null });

    // Never on the public link.
    const link = await olga.client.post(`/api/sessions/${sessionId}/public-link`, { enabled: true });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    const token = link.body.publicToken;
    const anon = new Client(server);
    for (const path of [`/api/public/${token}`, `/api/public/${token}/version`, `/api/public/${token}/live`]) {
      const res = await anon.get(path);
      expect(res.status, path).toBe(200);
      expect(JSON.stringify(res.body), path).not.toMatch(/avatar/i);
    }
  });

  it("lets admins remove a picture and checks permissions", async () => {
    const url = (await olga.client.get("/api/me")).body.user.avatarUrl as string;
    expectError(await emil.client.del(`/api/admin/users/${olga.id}/avatar`), 403, "forbidden");
    expectError(await admin.del(`/api/admin/users/${olga.id}/avatar`, undefined, { csrf: false }), 403, "csrf");
    expectError(await admin.del("/api/admin/users/99999/avatar"), 404, "not_found");
    expectError(await admin.del("/api/admin/users/abc/avatar"), 400, "bad_request");

    const res = await admin.del(`/api/admin/users/${olga.id}/avatar`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.user).toMatchObject({ id: olga.id, avatarUrl: null, sessionCount: expect.any(Number) });
    expect(existsSync(blobFile(server, WEBP_RED))).toBe(false);
    expectError(await emil.client.get(url), 404, "not_found");
    // Idempotent.
    expect((await admin.del(`/api/admin/users/${olga.id}/avatar`)).status).toBe(200);
  });

  it("releases the picture when the account is deleted", async () => {
    const res = await upload(vera.client, WEBP);
    expect(res.status).toBe(200);
    const url = res.body.user.avatarUrl;
    expect(existsSync(blobFile(server, WEBP))).toBe(true);
    // Deactivated people keep their picture (their name still appears as owner).
    expect((await admin.patch(`/api/admin/users/${vera.id}`, { isActive: false })).status).toBe(200);
    expect((await emil.client.fetchRaw("GET", url)).status).toBe(200);

    expect((await admin.del(`/api/admin/users/${vera.id}`)).status).toBe(200);
    expect(existsSync(blobFile(server, WEBP))).toBe(false);
    expectError(await emil.client.get(url), 404, "not_found");
  });

  it("rate-limits uploads per person", async () => {
    const limited = await createUser(admin, server, "rita");
    let last = 0;
    for (let i = 0; i < 31; i++) {
      last = (await upload(limited.client, i % 2 ? WEBP : WEBP_RED)).status;
      if (last === 429) break;
    }
    expect(last).toBe(429);
  });
});
