import { spawn, execFileSync } from "node:child_process";
import { createHash, hkdfSync } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync, unlinkSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Client, rateLimitBucket, repoRoot, startServer, type Json, type Res, type TestServer } from "./helpers";
import {
  closedPort,
  extractLink,
  makeTestCerts,
  parseMail,
  startBannerServer,
  startSmtpSink,
  type Sink,
  type SinkOptions,
  type TestCerts,
} from "./smtp-sink";

/*
 * E-mail sending (docs/API.md "E-Mail-Versand (SMTP)"): admin settings with
 * a write-only, encrypted SMTP password, test mails over plain SMTP,
 * STARTTLS and implicit TLS (certificates are verified against a throwaway
 * CA made with the openssl CLI, passed via SP_SMTP_CA_FILE), error mapping,
 * invitations and password links by mail, rate limits, the environment
 * override and the CLI. Uses the local SMTP sink in smtp-sink.ts.
 * Tests within a describe block build on each other and run in order.
 */

const ADMIN = { name: "Ada Admin", email: "ada@example.org", password: "admin-password-1" };
const PW = "user-password-1";
const SMTP_PASSWORD = "S3cret-Pässwort!";

let certs: TestCerts;
let certDir = "";

beforeAll(() => {
  certDir = mkdtempSync(join(tmpdir(), "sp-mail-certs-"));
  certs = makeTestCerts(certDir);
});
afterAll(() => {
  if (certDir) rmSync(certDir, { recursive: true, force: true });
});

function expectError(res: Res, status: number, code: string) {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body.error).toBe(code);
}

/** Runs `php api/cli.php …` without blocking the event loop (the sink must keep answering). */
function cliAsync(server: TestServer, ...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith("SP_")) env[key] = value;
  return new Promise((resolve) => {
    const child = spawn("php", [join(repoRoot, "api/cli.php"), ...args], { cwd: repoRoot, env: { ...env, ...server.env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c.toString()));
    child.stderr.on("data", (c) => (stderr += c.toString()));
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

async function setupAdmin(server: TestServer): Promise<Client> {
  const admin = new Client(server);
  expect(admin.adopt(await admin.post("/api/auth/setup", ADMIN)).status).toBe(200);
  return admin;
}

async function createUser(admin: Client, server: TestServer, name: string): Promise<{ id: number; email: string; client: Client }> {
  const email = `${name}@example.org`;
  const res = await admin.post("/api/admin/users", { name, email, password: PW, role: "user" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const client = new Client(server);
  expect((await client.login(email, PW)).status).toBe(200);
  return { id: res.body.user.id, email, client };
}

/** Plain-SMTP configuration for a sink on 127.0.0.1 (no login). */
function plainConfig(sink: { port: number }, extra: Json = {}): Json {
  return {
    enabled: true,
    host: "127.0.0.1",
    port: sink.port,
    encryption: "none",
    username: "",
    password: null,
    fromAddress: "noreply@example.org",
    fromName: "",
    replyTo: null,
    ...extra,
  };
}

describe("e-mail: PHP unit tests (MIME, secrets, SMTP client pieces)", () => {
  it("mail-unit.php passes", () => {
    let output = "";
    try {
      output = execFileSync("php", [join(repoRoot, "tests/api/mail-unit.php")], {
        cwd: repoRoot,
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SP_"))),
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
      }).toString();
    } catch (error) {
      const failed = error as { stdout?: Buffer; stderr?: Buffer };
      throw new Error(`mail-unit.php failed:\n${failed.stdout?.toString() ?? ""}\n${failed.stderr?.toString() ?? ""}`);
    }
    expect(output).toMatch(/\n(\d+) passed, 0 failed\n/);
    expect(Number(/(\d+) passed/.exec(output)?.[1])).toBeGreaterThanOrEqual(25);
  });
});

describe("e-mail: the SMTP client keeps a fixed wall-clock deadline (tests/api/smtp-deadline.php)", () => {
  type Outcome = { ok: boolean; stage: string | null; reason: string | null; elapsed: number; bytes: number };
  const sockets = new Set<Socket>();
  const servers: Array<ReturnType<typeof createServer>> = [];
  afterAll(async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all(servers.map((srv) => new Promise((resolve) => srv.close(resolve))));
  });

  /** A TCP server on 127.0.0.1 whose connections `handle` drives. */
  async function scripted(handle: (socket: Socket) => void): Promise<number> {
    const srv = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      handle(socket);
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    return (srv.address() as { port: number }).port;
  }

  /** Answers SMTP commands line by line; `onData` takes over after DATA (354). */
  function smtpReplies(socket: Socket, replies: Record<string, string>, onData?: (socket: Socket, first: Buffer) => void) {
    let buffer = "";
    let inData = false;
    socket.write("220 test\r\n");
    socket.on("data", (chunk: Buffer) => {
      if (inData) return;
      buffer += chunk.toString("latin1");
      let nl: number;
      while (!inData && (nl = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "DATA" && onData) {
          inData = true;
          socket.write("354 go\r\n");
          onData(socket, Buffer.from(buffer, "latin1"));
          return;
        }
        socket.write(replies[verb] ?? "250 ok\r\n");
      }
    });
  }

  /** Runs SmtpClient::send() in a PHP process (without blocking this event loop, which serves the test server). */
  function send(port: number, encryption: string, totalTimeout: number, readTimeout: number, size = 0): Promise<Outcome> {
    return new Promise((resolve, reject) => {
      const child = spawn("php", [join(repoRoot, "tests/api/smtp-deadline.php"), String(port), encryption, String(totalTimeout), String(readTimeout), String(size)]);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c) => (stdout += c.toString()));
      child.stderr.on("data", (c) => (stderr += c.toString()));
      child.on("close", () => {
        try {
          resolve(JSON.parse(stdout) as Outcome);
        } catch {
          reject(new Error(`smtp-deadline.php: ${stdout}\n${stderr}`));
        }
      });
    });
  }

  it("gives up at the deadline when the server drips a reply byte by byte", async () => {
    // Each byte used to restart the read timeout: a line of 4095 bytes could hold a worker for hours.
    const port = await scripted((socket) => {
      socket.write("220");
      const timer = setInterval(() => !socket.destroyed && socket.write("x"), 150);
      socket.on("close", () => clearInterval(timer));
    });
    const outcome = await send(port, "none", 2, 20);
    expect(outcome).toMatchObject({ ok: false, stage: "greeting", reason: "timeout" });
    expect(outcome.elapsed).toBeGreaterThanOrEqual(1.9);
    expect(outcome.elapsed).toBeLessThan(2.8);
  });

  it("bounds the STARTTLS handshake by the remaining time", async () => {
    const port = await scripted((socket) => {
      // The greeting comes late; after "220" to STARTTLS the server says nothing more.
      socket.pause();
      setTimeout(() => {
        socket.resume();
        smtpReplies(socket, { EHLO: "250-test\r\n250 STARTTLS\r\n", STARTTLS: "220 go ahead\r\n" });
      }, 1500);
    });
    const outcome = await send(port, "starttls", 3, 20);
    expect(outcome).toMatchObject({ ok: false, stage: "tls", reason: "timeout" });
    expect(outcome.elapsed).toBeLessThan(3.8);
  });

  it("refuses plaintext that follows the STARTTLS reply (no command injection into the TLS session)", async () => {
    const port = await scripted((socket) => smtpReplies(socket, {
      EHLO: "250-test\r\n250 STARTTLS\r\n",
      STARTTLS: "220 go ahead\r\n250 eingeschleust\r\n",
    }));
    expect(await send(port, "starttls", 5, 5)).toMatchObject({ ok: false, stage: "starttls", reason: "protocol" });
  });

  it("gives up at the deadline when the server reads the message very slowly", async () => {
    const port = await scripted((socket) => smtpReplies(socket, {}, (sock) => {
      // About one chunk every 200 ms: progress resets a per-write timeout, never the deadline.
      sock.pause();
      const timer = setInterval(() => {
        if (sock.destroyed) return;
        sock.once("data", () => sock.pause());
        sock.resume();
      }, 200);
      sock.on("close", () => clearInterval(timer));
    }));
    const outcome = await send(port, "none", 3, 20, 24 * 1024 * 1024);
    expect(outcome).toMatchObject({ ok: false, stage: "write", reason: "timeout" });
    expect(outcome.elapsed).toBeLessThan(4);
  }, 30_000);

  it("still writes large messages completely (partial non-blocking writes)", async () => {
    let received = 0;
    const port = await scripted((socket) => smtpReplies(socket, {}, (sock, first) => {
      let tail = "";
      let done = false;
      const take = (chunk: Buffer) => {
        if (done) {
          if (chunk.toString("latin1").startsWith("QUIT")) sock.write("221 bye\r\n");
          return;
        }
        received += chunk.length;
        tail = (tail + chunk.toString("latin1")).slice(-5);
        if (tail === "\r\n.\r\n") {
          done = true;
          sock.write("250 angenommen\r\n");
        }
      };
      take(first);
      sock.on("data", take);
    }));
    const outcome = await send(port, "none", 20, 20, 3 * 1024 * 1024);
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    expect(outcome.elapsed).toBeLessThan(10);
    // Body plus the terminating "\r\n.\r\n" minus the leading "\r\n" (no dot-stuffing needed here).
    expect(received).toBe(outcome.bytes + 3);
  });
});

describe("e-mail: admin settings, test mails, invitations and password links", () => {
  let server: TestServer;
  let admin: Client;
  let uli: { id: number; email: string; client: Client };
  const sinks: Sink[] = [];

  async function sink(options: SinkOptions = {}): Promise<Sink> {
    const s = await startSmtpSink({ cert: certs.cert, key: certs.key, ...options });
    sinks.push(s);
    return s;
  }
  const configure = (smtp: Json) => admin.put("/api/admin/mail", { smtp });
  const testMail = (body: Json = {}) => admin.post("/api/admin/mail/test", body);
  const lastLog = (): Json => server.sql("SELECT * FROM mail_log ORDER BY id DESC LIMIT 1").rows[0];

  beforeAll(async () => {
    server = await startServer({ SP_SMTP_CA_FILE: certs.caFile, SP_SMTP_TIMEOUT: "3", SP_TRUSTED_PROXY_HEADER: "X-Forwarded-For" });
    admin = await setupAdmin(server);
    uli = await createUser(admin, server, "uli");
  });
  beforeEach(() => {
    server.sql("DELETE FROM rate_limits");
  });
  afterAll(async () => {
    await Promise.all(sinks.map((s) => s.stop()));
    await server?.stop();
  });

  it("starts unconfigured, is admin-only and never public", async () => {
    const res = await admin.get("/api/admin/mail");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      smtp: {
        enabled: false, host: "", port: 587, encryption: "starttls", username: "", passwordSet: false,
        fromAddress: "", fromName: "", replyTo: null,
      },
      source: "settings",
      updatedAt: null,
      updatedBy: null,
      status: { ready: false, linksAvailable: true, problems: [{ code: "not_configured", message: expect.any(String) }] },
      lastTest: null,
      recent: [],
    });
    expectError(await uli.client.get("/api/admin/mail"), 403, "forbidden");
    expectError(await uli.client.put("/api/admin/mail", { smtp: { host: "x.example.org" } }), 403, "forbidden");
    expectError(await uli.client.post("/api/admin/mail/test", {}), 403, "forbidden");
    expectError(await new Client(server).get("/api/admin/mail"), 401, "unauthenticated");
    expectError(await admin.put("/api/admin/mail", { smtp: { host: "x.example.org" } }, { csrf: false }), 403, "csrf");
    const state = JSON.stringify((await new Client(server).get("/api/auth/state")).body);
    expect(state).not.toMatch(/smtp|passwordSet|fromAddress/i);
    expect(JSON.stringify((await admin.get("/api/admin/settings")).body)).not.toMatch(/smtp/i);
    // Not ready: no test mail.
    const test = await testMail();
    expectError(test, 409, "mail_unavailable");
    expect(test.body.problem).toBe("not_configured");
  });

  it("validates PUT /admin/mail", async () => {
    expectError(await admin.put("/api/admin/mail", { smtp: "x" }), 422, "validation");
    const bad = await configure({
      enabled: "yes", host: "https://smtp.example.org:587", port: "587", encryption: "ssl", username: "a\nb",
      fromAddress: "jürgen@example.org", fromName: "x".repeat(101), replyTo: "kein", password: "p".repeat(513),
    });
    expectError(bad, 422, "validation");
    expect(Object.keys(bad.body.fields).sort()).toEqual([
      "smtp.enabled", "smtp.encryption", "smtp.fromAddress", "smtp.fromName", "smtp.host", "smtp.password", "smtp.port",
      "smtp.replyTo", "smtp.username",
    ]);
    expect(bad.body.fields["smtp.host"]).toContain("ohne https://");
    const enable = await configure({ enabled: true });
    expectError(enable, 422, "validation");
    expect(enable.body.fields).toEqual({ "smtp.enabled": "Zum Aktivieren brauchst du Server und Absenderadresse." });
    const plaintextAuth = await configure({ host: "smtp.example.org", encryption: "none", username: "u" });
    expect(plaintextAuth.body.fields["smtp.encryption"]).toContain("STARTTLS oder SSL/TLS");
    for (const host of ["169.254.169.254", "fe80::1", "smtp.example.org/path", "[::1]"]) {
      expect((await configure({ host })).body.fields?.["smtp.host"], host).toBeDefined();
    }
    // Nothing was stored.
    expect(server.sql("SELECT COUNT(*) AS n FROM app_settings WHERE `key` = 'smtp'").rows[0].n).toBe(0);
    // Login without TLS is fine on the local machine.
    const local = await configure({ host: "127.0.0.1", port: 25, encryption: "none", username: "local" });
    expect(local.status, JSON.stringify(local.body)).toBe(200);
    expect(local.body.status.problems.map((p: Json) => p.code)).toEqual(["not_enabled", "password_missing"]);
  });

  it("stores the password encrypted and never returns it", async () => {
    const res = await configure({
      enabled: true, host: "localhost", port: 2525, encryption: "starttls", username: "u@example.org",
      password: SMTP_PASSWORD, fromAddress: "noreply@example.org", fromName: "", replyTo: "",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(SMTP_PASSWORD);
    expect(res.body.smtp).toMatchObject({ passwordSet: true, host: "localhost", port: 2525, encryption: "starttls", replyTo: null });
    expect(res.body.status).toEqual({ ready: true, linksAvailable: true, problems: [] });
    expect(res.body.updatedBy).toEqual({ id: admin.user.id, name: ADMIN.name, avatarUrl: null });
    expect(Date.parse(res.body.updatedAt)).toBeGreaterThan(Date.now() - 60_000);
    const get = await admin.get("/api/admin/mail");
    expect(JSON.stringify(get.body)).not.toContain(SMTP_PASSWORD);
    expect(get.body.smtp.passwordSet).toBe(true);
    const stored = String(server.sql("SELECT value_json FROM app_settings WHERE `key` = 'smtp'").rows[0].value_json);
    expect(stored).toMatch(/"passwordEnc":"v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+"/);
    expect(stored).not.toContain(SMTP_PASSWORD);
    expect(stored).not.toContain(Buffer.from(SMTP_PASSWORD).toString("base64"));
    // Without SP_SECRET_KEY the key file is created on the first save, 0600.
    const keyFile = join(server.dataDir, "secret.key");
    expect(existsSync(keyFile)).toBe(true);
    expect((statSync(keyFile).mode & 0o777).toString(8)).toBe("600");
  });

  it("drops the stored password when server, port, encryption or username change without a new one", async () => {
    const fromName = await configure({ fromName: "Team Planung" });
    expect(fromName.body.smtp.passwordSet).toBe(true);
    const moved = await configure({ host: "evil.example.org" });
    expect(moved.status).toBe(200);
    expect(moved.body.smtp.passwordSet).toBe(false);
    expect(moved.body.status.ready).toBe(false);
    expect(moved.body.status.problems.map((p: Json) => p.code)).toEqual(["password_missing"]);
    expect(String(server.sql("SELECT value_json FROM app_settings WHERE `key` = 'smtp'").rows[0].value_json)).toContain('"passwordEnc":null');
    const withPassword = await configure({ host: "localhost", password: SMTP_PASSWORD });
    expect(withPassword.body.smtp.passwordSet).toBe(true);
    for (const change of [{ port: 2526 }, { encryption: "tls" }, { username: "other@example.org" }]) {
      expect((await configure({ password: SMTP_PASSWORD })).body.smtp.passwordSet).toBe(true);
      expect((await configure(change)).body.smtp.passwordSet, JSON.stringify(change)).toBe(false);
      expect((await configure({ ...change, password: SMTP_PASSWORD })).body.smtp.passwordSet, JSON.stringify(change)).toBe(true);
    }
    const removed = await configure({ password: null });
    expect(removed.body.smtp.passwordSet).toBe(false);
  });

  it("sends a test mail over plain SMTP with correct headers", async () => {
    const s = await sink();
    const saved = await configure(plainConfig(s, { fromName: "Grüne Fraktion – Planung", replyTo: "team@example.org" }));
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.status.ready).toBe(true);
    const res = await testMail();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toMatchObject({ status: "sent", to: ADMIN.email, messageId: expect.stringMatching(/^<[0-9a-f]{32}@127\.0\.0\.1>$/) });
    expect(res.body.result.reply).toContain("queued as SINK1");
    expect(res.body.transcript[0]).toBe(`… Verbindung zu tcp://127.0.0.1:${s.port}`);
    expect(res.body.transcript).toContain(`C: MAIL FROM:<noreply@example.org>`);
    expect(s.messages).toHaveLength(1);
    const msg = s.messages[0];
    expect(msg).toMatchObject({ from: "noreply@example.org", to: [ADMIN.email], secure: false, authUser: null });
    const mail = parseMail(msg.raw);
    expect(mail.subject).toBe("Testmail von Sessionplan");
    expect(mail.headers.from).toMatch(/^=\?UTF-8\?B\?.+<noreply@example\.org>$/);
    expect(execFileSync("php", ["-r", "echo iconv_mime_decode($argv[1], 0, 'UTF-8');", mail.headers.from]).toString())
      .toBe("Grüne Fraktion – Planung <noreply@example.org>");
    expect(mail.headers.to).toBe(ADMIN.email);
    expect(mail.headers["reply-to"]).toBe("team@example.org");
    expect(mail.headers["message-id"]).toBe(res.body.result.messageId);
    expect(mail.headers["auto-submitted"]).toBe("auto-generated");
    expect(mail.headers["mime-version"]).toBe("1.0");
    expect(Date.parse(mail.headers.date)).toBeGreaterThan(Date.now() - 60_000);
    expect(mail.headers["content-type"]).toMatch(/^multipart\/alternative; boundary="=_sp_[0-9a-f]{24}"$/);
    expect(mail.text).toContain(`über 127.0.0.1:${s.port} (ohne Verschlüsselung) E-Mails senden kann`);
    expect(mail.text).toContain("Ausgelöst von Ada Admin am ");
    expect(mail.html).toContain("<!DOCTYPE html>");
    expect(mail.html).toContain("Testmail von Sessionplan");
    for (const line of msg.raw.split("\r\n")) expect(line.length).toBeLessThanOrEqual(998);
    expect(msg.raw).not.toMatch(/[^\r]\n/);

    // Other recipient; invalid recipients are rejected before connecting.
    const other = await testMail({ to: "Someone@Example.org" });
    expect(other.body.result).toMatchObject({ status: "sent", to: "someone@example.org" });
    expect(s.messages[1].to).toEqual(["someone@example.org"]);
    expectError(await testMail({ to: "kein" }), 422, "validation");
    const umlaut = await testMail({ to: "jürgen@example.org" });
    expectError(umlaut, 422, "validation");
    expect(umlaut.body.fields.to).toContain("Sonderzeichen");
    expect(s.messages).toHaveLength(2);

    const get = (await admin.get("/api/admin/mail")).body;
    expect(get.lastTest).toEqual({ at: expect.any(String), ok: true, message: "An someone@example.org gesendet." });
    expect(get.recent[0]).toMatchObject({
      kind: "test", recipient: "someone@example.org", status: "sent", error: null,
      createdBy: { id: admin.user.id, name: ADMIN.name, avatarUrl: null },
    });
    expect(get.recent).toHaveLength(2);
  });

  it("sends over STARTTLS with AUTH PLAIN, verified against the test CA, without leaking the password", async () => {
    const s = await sink({ mode: "starttls", auth: { user: "u@example.org", pass: SMTP_PASSWORD } });
    const saved = await configure({ host: "localhost", port: s.port, encryption: "starttls", username: "u@example.org", password: SMTP_PASSWORD });
    expect(saved.body.status.ready).toBe(true);
    const res = await testMail();
    expect(res.body.result.status, JSON.stringify(res.body)).toBe("sent");
    expect(s.messages[0]).toMatchObject({ secure: true, authUser: "u@example.org" });
    expect(res.body.transcript).toContain("… TLS aktiv");
    expect(res.body.transcript).toContain("C: AUTH PLAIN ***");
    const leak = [SMTP_PASSWORD, Buffer.from(`\0u@example.org\0${SMTP_PASSWORD}`).toString("base64"), Buffer.from(SMTP_PASSWORD).toString("base64")];
    for (const secret of leak) {
      expect(JSON.stringify(res.body)).not.toContain(secret);
      expect(JSON.stringify(server.sql("SELECT * FROM mail_log").rows)).not.toContain(secret);
      expect(JSON.stringify((await admin.get("/api/admin/mail")).body)).not.toContain(secret);
    }
  });

  it("supports AUTH LOGIN and implicit TLS", async () => {
    const login = await sink({ mode: "starttls", auth: { user: "u", pass: SMTP_PASSWORD }, authMethods: ["LOGIN"] });
    await configure({ host: "localhost", port: login.port, encryption: "starttls", username: "u", password: SMTP_PASSWORD });
    const viaLogin = await testMail();
    expect(viaLogin.body.result.status, JSON.stringify(viaLogin.body)).toBe("sent");
    expect(viaLogin.body.transcript.filter((l: string) => l === "C: ***")).toHaveLength(2);
    expect(login.messages[0].authUser).toBe("u");

    const implicit = await sink({ mode: "tls", auth: { user: "u", pass: SMTP_PASSWORD } });
    await configure({ host: "localhost", port: implicit.port, encryption: "tls", username: "u", password: SMTP_PASSWORD });
    const viaTls = await testMail();
    expect(viaTls.body.result.status, JSON.stringify(viaTls.body)).toBe("sent");
    expect(viaTls.body.transcript[0]).toBe(`… Verbindung zu tls://localhost:${implicit.port}`);
    expect(implicit.messages[0]).toMatchObject({ secure: true, authUser: "u" });
  });

  it("maps failures to error codes, answers 200 and logs them", async () => {
    const failed = async (smtp: Json, expected: { code: string; stage: string; smtpCode?: number | null }) => {
      const saved = await configure(smtp);
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const res = await testMail();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.result.status, JSON.stringify(res.body)).toBe("failed");
      expect(res.body.result.error, JSON.stringify(res.body)).toMatchObject(expected);
      expect(lastLog()).toMatchObject({ kind: "test", status: "failed", error_code: expected.code, error_stage: expected.stage });
      return res;
    };

    const auth = await sink({ mode: "starttls", auth: { user: "u", pass: "richtig" } });
    const wrong = await failed({ host: "localhost", port: auth.port, encryption: "starttls", username: "u", password: "falsch" },
      { code: "auth_failed", stage: "auth", smtpCode: 535 });
    expect(wrong.body.result.error.message).toContain("Benutzername oder Passwort falsch");

    const noStarttls = await sink({ mode: "plain", auth: { user: "u", pass: "p" }, requireTls: false });
    await failed({ host: "localhost", port: noStarttls.port, encryption: "starttls", username: "u", password: "p" },
      { code: "starttls_unsupported", stage: "starttls" });
    // Never downgraded: no login and no mail over the plaintext connection.
    expect(noStarttls.transcripts.flat().some((l) => /^C: (AUTH|MAIL|\*\*\*)/.test(l))).toBe(false);

    const wrongName = await sink({ mode: "starttls", cert: certs.wrongNameCert, key: certs.wrongNameKey });
    await failed({ host: "localhost", port: wrongName.port, encryption: "starttls", username: "", password: null },
      { code: "tls_certificate", stage: "tls" });
    expect(wrongName.messages).toHaveLength(0);

    const plain = await sink({ mode: "plain" });
    await failed({ host: "localhost", port: plain.port, encryption: "tls" }, { code: "tls_mismatch", stage: "tls" });

    const tlsOnly = await sink({ mode: "tls" });
    const started = Date.now();
    const timeout = await failed({ host: "localhost", port: tlsOnly.port, encryption: "none" }, { code: "timeout", stage: "greeting" });
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(timeout.body.result.error.message).toContain("Zeitüberschreitung");

    await failed({ host: "127.0.0.1", port: await closedPort(), encryption: "none" }, { code: "refused", stage: "connect" });

    const banner = await startBannerServer("-ERR wrong protocol SECRET-BANNER\r\n");
    try {
      const notSmtp = await failed({ host: "127.0.0.1", port: banner.port, encryption: "none" }, { code: "not_smtp", stage: "greeting" });
      expect(JSON.stringify(notSmtp.body)).not.toContain("SECRET-BANNER");
      expect(JSON.stringify(server.sql("SELECT * FROM mail_log").rows)).not.toContain("SECRET-BANNER");
    } finally {
      await banner.stop();
    }

    const rcpt = await sink({ mode: "plain", rejectRcpt: [ADMIN.email] });
    const rejected = await failed(plainConfig(rcpt), { code: "recipient_rejected", stage: "rcpt_to", smtpCode: 550 });
    expect(rejected.body.result.error.message).toContain("Antwort: 550");

    const get = (await admin.get("/api/admin/mail")).body;
    expect(get.lastTest).toMatchObject({ ok: false, message: expect.stringContaining("Empfängeradresse") });
    expect(get.recent[0]).toMatchObject({ kind: "test", status: "failed", error: expect.stringContaining("Empfängeradresse") });
  });

  describe("invitations", () => {
    let s: Sink;
    beforeAll(async () => {
      s = await sink();
    });
    beforeEach(async () => {
      expect((await configure(plainConfig(s))).status).toBe(200);
      s.messages.length = 0;
    });

    it("creates an invitation and mails the link (the mailed token is the one returned)", async () => {
      const res = await admin.post("/api/admin/invites", { email: "Neu@Example.org", role: "admin", sendEmail: true });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.mail).toMatchObject({ status: "sent", to: "neu@example.org" });
      expect(res.body.invite.mail).toMatchObject({ sentCount: 1, lastStatus: "sent", lastError: null, sentAt: expect.any(String) });
      expect(s.messages).toHaveLength(1);
      const mail = parseMail(s.messages[0].raw);
      expect(mail.subject).toBe("Einladung zu Sessionplan");
      const link = extractLink(mail.text, "/register?invite=");
      expect(link).toBe(`${server.base}/register?invite=${res.body.token}`);
      expect(mail.html).toContain(`href="${link}"`);
      expect(mail.text).toContain("Ada Admin hat dich zu Sessionplan eingeladen. Du erhältst Admin-Rechte.");
      expect(mail.text).toContain("Bitte registriere dich mit dieser E-Mail-Adresse: neu@example.org");
      const token = new URL(link!).searchParams.get("invite")!;
      expect((await new Client(server).get(`/api/auth/invite/${token}`)).body).toEqual({ valid: true, email: "neu@example.org", role: "admin" });
      const neu = new Client(server);
      const registered = await neu.post("/api/auth/register", { name: "Neu", email: "neu@example.org", password: PW, inviteToken: token });
      expect(registered.status, JSON.stringify(registered.body)).toBe(200);
      const listed = (await admin.get("/api/admin/invites")).body.invites.find((i: Json) => i.id === res.body.invite.id);
      expect(listed.mail).toMatchObject({ sentCount: 1, lastStatus: "sent" });
      expect(listed.usedAt).not.toBeNull();
      // Invitations without e-mail have mail: null.
      const plainInvite = await admin.post("/api/admin/invites", { role: "user" });
      expect(plainInvite.body.invite.mail).toBeNull();
      expect(plainInvite.body.mail).toBeUndefined();
    });

    it("refuses sendEmail without a sendable address or when mail is not ready, and creates nothing", async () => {
      const count = () => Number(server.sql("SELECT COUNT(*) AS n FROM invites").rows[0].n);
      const before = count();
      const noEmail = await admin.post("/api/admin/invites", { role: "user", sendEmail: true });
      expectError(noEmail, 422, "validation");
      expect(noEmail.body.fields.email).toBe("Zum Senden per E-Mail brauchst du eine E-Mail-Adresse.");
      const umlaut = await admin.post("/api/admin/invites", { email: "jürgen@example.org", role: "user", sendEmail: true });
      expectError(umlaut, 422, "validation");
      expect(umlaut.body.fields.email).toContain("Sonderzeichen");
      expectError(await admin.post("/api/admin/invites", { email: "x@example.org", role: "user", sendEmail: "ja" }), 422, "validation");
      await configure({ enabled: false });
      const off = await admin.post("/api/admin/invites", { email: "x@example.org", role: "user", sendEmail: true });
      expectError(off, 409, "mail_unavailable");
      expect(off.body.problem).toBe("not_enabled");
      expect(count()).toBe(before);
      expect(s.messages).toHaveLength(0);
      // Without sendEmail it still works while mail is off.
      expect((await admin.post("/api/admin/invites", { email: "x@example.org", role: "user" })).status).toBe(201);
    });

    it("keeps the invitation when the mail fails", async () => {
      const failing = await sink({ rejectRcpt: ["nobody@example.org"] });
      await configure({ port: failing.port });
      const res = await admin.post("/api/admin/invites", { email: "nobody@example.org", role: "user", sendEmail: true });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.mail).toMatchObject({ status: "failed", error: { code: "recipient_rejected", stage: "rcpt_to", smtpCode: 550 } });
      expect(res.body.invite.mail).toMatchObject({ sentAt: null, sentCount: 0, lastStatus: "failed", lastError: expect.stringContaining("Empfängeradresse") });
      expect((await new Client(server).get(`/api/auth/invite/${res.body.token}`)).body.valid).toBe(true);
    });

    it("resends with a new token; the old link stops working", async () => {
      const created = await admin.post("/api/admin/invites", { email: "resend@example.org", role: "user", sendEmail: true });
      const first = created.body.token as string;
      const resent = await admin.post(`/api/admin/invites/${created.body.invite.id}/send`);
      expect(resent.status, JSON.stringify(resent.body)).toBe(200);
      expect(resent.body.mail.status).toBe("sent");
      const second = resent.body.token as string;
      expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(second).not.toBe(first);
      expect(extractLink(parseMail(s.messages[1].raw).text, "/register?invite=")).toBe(`${server.base}/register?invite=${second}`);
      expect((await new Client(server).get(`/api/auth/invite/${first}`)).body.valid).toBe(false);
      expect((await new Client(server).get(`/api/auth/invite/${second}`)).body.valid).toBe(true);
      expect(resent.body.invite.mail).toMatchObject({ sentCount: 2, lastStatus: "sent" });
      expect(resent.body.invite).not.toHaveProperty("token_hash");

      // Sending fails: no new token, the previous link stays valid.
      const failing = await sink({ rejectRcpt: ["resend@example.org"] });
      await configure({ port: failing.port });
      const failedResend = await admin.post(`/api/admin/invites/${created.body.invite.id}/send`);
      expect(failedResend.status).toBe(200);
      expect(failedResend.body).toMatchObject({ token: null, mail: { status: "failed", error: { code: "recipient_rejected" } } });
      expect((await new Client(server).get(`/api/auth/invite/${second}`)).body.valid).toBe(true);
      expect(failedResend.body.invite.mail).toMatchObject({ sentCount: 2, lastStatus: "failed" });
    });

    it("refuses to resend used, expired, address-less, unknown and meanwhile registered invitations", async () => {
      const used = await admin.post("/api/admin/invites", { email: "used@example.org", role: "user" });
      expect((await new Client(server).post("/api/auth/register", { name: "Used", email: "used@example.org", password: PW, inviteToken: used.body.token })).status).toBe(200);
      const usedRes = await admin.post(`/api/admin/invites/${used.body.invite.id}/send`);
      expectError(usedRes, 409, "conflict");
      expect(usedRes.body.message).toBe("Die Einladung ist nicht mehr offen.");

      const expired = await admin.post("/api/admin/invites", { email: "expired@example.org", role: "user" });
      server.sql("UPDATE invites SET expires_at = ? WHERE id = ?", "2000-01-01T00:00:00Z", expired.body.invite.id);
      expectError(await admin.post(`/api/admin/invites/${expired.body.invite.id}/send`), 409, "conflict");

      const anyone = await admin.post("/api/admin/invites", { role: "user" });
      const noAddress = await admin.post(`/api/admin/invites/${anyone.body.invite.id}/send`);
      expectError(noAddress, 422, "validation");
      expect(noAddress.body.message).toBe("Die Einladung hat keine E-Mail-Adresse.");

      expectError(await admin.post("/api/admin/invites/999999/send"), 404, "not_found");
      expectError(await admin.post("/api/admin/invites/abc/send"), 400, "bad_request");

      const taken = await admin.post("/api/admin/invites", { email: "taken@example.org", role: "user" });
      await admin.post("/api/admin/users", { name: "Taken", email: "taken@example.org", password: PW, role: "user" });
      const takenRes = await admin.post(`/api/admin/invites/${taken.body.invite.id}/send`);
      expectError(takenRes, 409, "conflict");
      expect(takenRes.body.message).toBe("Für diese E-Mail-Adresse gibt es inzwischen ein Konto.");
      expectError(await uli.client.post(`/api/admin/invites/${taken.body.invite.id}/send`), 403, "forbidden");
      expect(s.messages).toHaveLength(0);
    });

    it("mails a password link to a person (admin-triggered)", async () => {
      const empty = await admin.post(`/api/admin/users/${uli.id}/reset-link`);
      expect(empty.status).toBe(200);
      expect(empty.body).not.toHaveProperty("mail");

      const res = await admin.post(`/api/admin/users/${uli.id}/reset-link`, { sendEmail: true });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.mail).toMatchObject({ status: "sent", to: uli.email });
      expect(s.messages).toHaveLength(1);
      const mail = parseMail(s.messages[0].raw);
      expect(mail.subject).toBe("Neues Passwort für Sessionplan");
      expect(mail.text).toContain("Hallo uli,");
      const link = extractLink(mail.text, "/reset/");
      expect(link).toBe(`${server.base}/reset/${res.body.token}`);
      // The older (copy-only) link is replaced.
      expect((await new Client(server).get(`/api/auth/reset/${empty.body.token}`)).body.valid).toBe(false);
      const reset = await new Client(server).post("/api/auth/reset", { token: res.body.token, password: "new-user-password-2" });
      expect(reset.status, JSON.stringify(reset.body)).toBe(200);
      expect(lastLog()).toMatchObject({ kind: "reset", status: "sent", user_id: uli.id, created_by: admin.user.id });

      // Failing mail: the link is still created and usable.
      const failing = await sink({ rejectRcpt: [uli.email] });
      await configure({ port: failing.port });
      const failed = await admin.post(`/api/admin/users/${uli.id}/reset-link`, { sendEmail: true });
      expect(failed.status).toBe(200);
      expect(failed.body.mail).toMatchObject({ status: "failed", error: { code: "recipient_rejected" } });
      expect((await new Client(server).get(`/api/auth/reset/${failed.body.token}`)).body.valid).toBe(true);

      // Deactivated accounts get no mail.
      expect((await admin.patch(`/api/admin/users/${uli.id}`, { isActive: false })).status).toBe(200);
      const inactive = await admin.post(`/api/admin/users/${uli.id}/reset-link`, { sendEmail: true });
      expectError(inactive, 409, "conflict");
      expect(inactive.body.message).toBe("Das Konto ist deaktiviert.");
      expect((await admin.patch(`/api/admin/users/${uli.id}`, { isActive: true })).status).toBe(200);
      expectError(await admin.post(`/api/admin/users/${uli.id}/reset-link`, { sendEmail: 1 }), 422, "validation");
      await configure({ enabled: false });
      expectError(await admin.post(`/api/admin/users/${uli.id}/reset-link`, { sendEmail: true }), 409, "mail_unavailable");
    });

    it("limits mails per recipient, test mails per admin and mails per admin", async () => {
      for (let i = 0; i < 5; i++) {
        const ok = await admin.post("/api/admin/invites", { email: "limit@example.org", role: "user", sendEmail: true });
        expect(ok.status, JSON.stringify(ok.body)).toBe(201);
      }
      const limited = await admin.post("/api/admin/invites", { email: "limit@example.org", role: "user", sendEmail: true });
      expectError(limited, 429, "rate_limited");
      expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
      expect(Number(server.sql("SELECT COUNT(*) AS n FROM invites WHERE email = ?", "limit@example.org").rows[0].n)).toBe(5);
      // Other recipients are not affected.
      expect((await admin.post("/api/admin/invites", { email: "other-limit@example.org", role: "user", sendEmail: true })).status).toBe(201);

      server.sql("DELETE FROM rate_limits");
      for (let i = 0; i < 10; i++) expect((await testMail()).status).toBe(200);
      const tooMany = await testMail();
      expectError(tooMany, 429, "rate_limited");
      expect(tooMany.headers.get("Retry-After")).toMatch(/^\d+$/);

      server.sql("DELETE FROM rate_limits");
      server.sql("INSERT INTO rate_limits (bucket, hits, window_start) VALUES (?, 30, ?)",
        rateLimitBucket("mail", "admin", String(admin.user.id)), new Date().toISOString().slice(0, 19) + "Z");
      expectError(await admin.post(`/api/admin/users/${uli.id}/reset-link`, { sendEmail: true }), 429, "rate_limited");
    });

    it("deletes log entries older than 90 days on the next send", async () => {
      const old = new Date(Date.now() - 91 * 86400_000).toISOString().slice(0, 19) + "Z";
      const recent = new Date(Date.now() - 89 * 86400_000).toISOString().slice(0, 19) + "Z";
      server.sql("INSERT INTO mail_log (kind, recipient, status, created_at) VALUES ('test', 'old@example.org', 'sent', ?)", old);
      server.sql("INSERT INTO mail_log (kind, recipient, status, created_at) VALUES ('test', 'recent@example.org', 'sent', ?)", recent);
      expect((await testMail()).body.result.status).toBe("sent");
      const recipients = server.sql("SELECT recipient FROM mail_log").rows.map((r: Json) => r.recipient);
      expect(recipients).not.toContain("old@example.org");
      expect(recipients).toContain("recent@example.org");
    });

    it("sends a test mail from the CLI (mail-test)", async () => {
      const ok = await cliAsync(server, "mail-test", "--to=cli@example.org");
      expect(ok.code, ok.stderr).toBe(0);
      expect(ok.stdout).toContain("Testmail an cli@example.org gesendet.");
      expect(ok.stdout).toContain(`… Verbindung zu tcp://127.0.0.1:${s.port}`);
      expect(s.messages.at(-1)?.to).toEqual(["cli@example.org"]);
      expect(parseMail(s.messages.at(-1)!.raw).text).toContain("Ausgelöst über die Kommandozeile");
      expect(lastLog()).toMatchObject({ kind: "test", status: "sent", created_by: null });

      await configure({ port: await closedPort() });
      const failed = await cliAsync(server, "mail-test", "--to=cli@example.org");
      expect(failed.code).toBe(1);
      expect(failed.stderr).toContain("(refused)");
      const usage = await cliAsync(server, "mail-test");
      expect(usage.code).toBe(1);
      expect(usage.stderr).toContain("mail-test --to=");
    });
  });

  it("reports an unreadable password after the key is lost and recovers when it is entered again", async () => {
    const s = await sink({ mode: "starttls", auth: { user: "u", pass: SMTP_PASSWORD } });
    await configure({ enabled: true, host: "localhost", port: s.port, encryption: "starttls", username: "u", password: SMTP_PASSWORD });
    unlinkSync(join(server.dataDir, "secret.key"));
    const get = await admin.get("/api/admin/mail");
    expect(get.status).toBe(200);
    expect(get.body.smtp.passwordSet).toBe(true);
    expect(get.body.status.ready).toBe(false);
    expect(get.body.status.problems.map((p: Json) => p.code)).toEqual(["password_unreadable"]);
    const test = await testMail();
    expectError(test, 409, "mail_unavailable");
    expect(test.body.message).toContain("nicht mehr entschlüsseln");
    expectError(await admin.post("/api/admin/invites", { email: "k@example.org", role: "user", sendEmail: true }), 409, "mail_unavailable");
    const again = await configure({ password: SMTP_PASSWORD });
    expect(again.body.status.ready).toBe(true);
    expect((await testMail()).body.result.status).toBe("sent");
  });

  it("never writes the SMTP password to the server log", () => {
    expect(server.output()).not.toContain(SMTP_PASSWORD);
  });
});

describe("e-mail: configuration from the environment and server switches", () => {
  const servers: TestServer[] = [];
  const sinks: Sink[] = [];
  afterAll(async () => {
    await Promise.all(sinks.map((s) => s.stop()));
    await Promise.all(servers.map((s) => s.stop()));
  });
  async function serverWith(env: Record<string, string>): Promise<{ server: TestServer; admin: Client }> {
    const server = await startServer({ SP_SMTP_CA_FILE: certs.caFile, SP_SMTP_TIMEOUT: "3", ...env });
    servers.push(server);
    return { server, admin: await setupAdmin(server) };
  }

  it("uses SP_SMTP_* read-only (all or nothing)", async () => {
    const s = await startSmtpSink();
    sinks.push(s);
    const { admin } = await serverWith({
      SP_SMTP_HOST: "127.0.0.1", SP_SMTP_PORT: String(s.port), SP_SMTP_ENCRYPTION: "none",
      SP_SMTP_FROM: "env@example.org", SP_SMTP_FROM_NAME: "Aus der Umgebung",
    });
    const get = await admin.get("/api/admin/mail");
    expect(get.body).toMatchObject({
      source: "environment",
      smtp: { enabled: true, host: "127.0.0.1", port: s.port, encryption: "none", username: "", passwordSet: false, fromAddress: "env@example.org", fromName: "Aus der Umgebung" },
      status: { ready: true, linksAvailable: true, problems: [] },
      updatedAt: null,
    });
    const put = await admin.put("/api/admin/mail", { smtp: { host: "other.example.org" } });
    expectError(put, 409, "mail_locked");
    expect(put.body.message).toContain("Server-Konfiguration");
    const test = await admin.post("/api/admin/mail/test", {});
    expect(test.body.result.status, JSON.stringify(test.body)).toBe("sent");
    expect(parseMail(s.messages[0].raw).headers.from).toBe("Aus der Umgebung <env@example.org>");
    expect(s.messages[0].from).toBe("env@example.org");
  });

  it("reports invalid environment values", async () => {
    const { admin } = await serverWith({ SP_SMTP_HOST: "smtp.example.org", SP_SMTP_FROM: "kein-absender", SP_SMTP_PORT: "70000" });
    const get = await admin.get("/api/admin/mail");
    expect(get.body.source).toBe("environment");
    expect(get.body.status.ready).toBe(false);
    const problem = get.body.status.problems.find((p: Json) => p.code === "env_invalid");
    expect(problem.message).toContain("SP_SMTP_FROM");
    expect(problem.message).toContain("SP_SMTP_PORT");
    expectError(await admin.post("/api/admin/mail/test", {}), 409, "mail_unavailable");
  });

  it("encrypts with SP_SECRET_KEY and creates no key file", async () => {
    const secret = "a-long-test-secret-key-with-more-than-32-chars";
    const { server, admin } = await serverWith({ SP_SECRET_KEY: secret });
    const res = await admin.put("/api/admin/mail", { smtp: { host: "smtp.example.org", username: "u", password: SMTP_PASSWORD, fromAddress: "a@example.org" } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(existsSync(join(server.dataDir, "secret.key"))).toBe(false);
    const key = Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), "sessionplan/secretbox/v1", 32));
    const kid = createHash("sha256").update(Buffer.concat([Buffer.from("kid"), key])).digest("hex").slice(0, 8);
    expect(String(server.sql("SELECT value_json FROM app_settings WHERE `key` = 'smtp'").rows[0].value_json)).toContain(`"passwordEnc":"v1.${kid}.`);
  });

  it("is switched off completely with SP_MAIL_ENABLED=0", async () => {
    const { admin } = await serverWith({ SP_MAIL_ENABLED: "0" });
    const get = await admin.get("/api/admin/mail");
    expect(get.body.status).toEqual({ ready: false, linksAvailable: true, problems: [{ code: "disabled_by_server", message: expect.stringContaining("SP_MAIL_ENABLED=0") }] });
    expectError(await admin.put("/api/admin/mail", { smtp: { host: "smtp.example.org" } }), 409, "mail_locked");
    expectError(await admin.post("/api/admin/mail/test", {}), 409, "mail_unavailable");
    expectError(await admin.post("/api/admin/invites", { email: "x@example.org", role: "user", sendEmail: true }), 409, "mail_unavailable");
    expect((await admin.get("/api/admin/invites")).body.invites).toEqual([]);
    expectError(await admin.post(`/api/admin/users/${admin.user.id}/reset-link`, { sendEmail: true }), 409, "mail_unavailable");
  });

  it("enforces the daily instance limit (SP_MAIL_DAILY_LIMIT)", async () => {
    const s = await startSmtpSink();
    sinks.push(s);
    const { admin } = await serverWith({ SP_MAIL_DAILY_LIMIT: "2" });
    expect((await admin.put("/api/admin/mail", { smtp: plainConfig(s) })).status).toBe(200);
    expect((await admin.post("/api/admin/mail/test", {})).body.result.status).toBe("sent");
    expect((await admin.post("/api/admin/mail/test", {})).body.result.status).toBe("sent");
    const third = await admin.post("/api/admin/mail/test", {});
    expectError(third, 429, "rate_limited");
    expect(third.body.message).toContain("Tageslimit");
    expect(Number(third.headers.get("Retry-After"))).toBeGreaterThan(80_000);
    expect(s.messages).toHaveLength(2);
  });

  it("sends test mails but no links without SP_PUBLIC_URL in production", async () => {
    const s = await startSmtpSink();
    sinks.push(s);
    const { server, admin } = await serverWith({ SP_ENV: "production" });
    const saved = await admin.put("/api/admin/mail", { smtp: plainConfig(s) });
    expect(saved.body.status).toMatchObject({ ready: true, linksAvailable: false });
    expect(saved.body.status.problems.map((p: Json) => p.code)).toEqual(["public_url_missing"]);
    expect((await admin.post("/api/admin/mail/test", {})).body.result.status).toBe("sent");
    const invite = await admin.post("/api/admin/invites", { email: "x@example.org", role: "user", sendEmail: true });
    expectError(invite, 409, "mail_unavailable");
    expect(invite.body.problem).toBe("public_url_missing");
    expect(Number(server.sql("SELECT COUNT(*) AS n FROM invites").rows[0].n)).toBe(0);
    // EHLO uses a fallback name, Message-ID the domain of the sender.
    expect(parseMail(s.messages[0].raw).headers["message-id"]).toMatch(/@example\.org>$/);
  });
});
