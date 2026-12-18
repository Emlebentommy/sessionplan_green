import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import tls from "node:tls";

/*
 * A tiny SMTP server for tests of the PHP mail client (api/_lib/smtp.php),
 * built on node:net/node:tls only. Modes:
 *   plain    – no TLS
 *   starttls – advertises STARTTLS (and by default requires it before AUTH/MAIL)
 *   tls      – implicit TLS from the first byte (like port 465)
 * Supports AUTH PLAIN/LOGIN and scripted failures. Plain ESM-compatible
 * TypeScript (erasable syntax only), so Node ≥ 22.18 can import it directly
 * (e.g. from scripts/e2e-smoke.cjs via dynamic import()).
 *
 * Important: never block the event loop (execFileSync) while PHP talks to the
 * sink – it would never answer. API tests drive PHP via a spawned `php -S`
 * and async fetch; CLI calls must use an async spawn.
 */

export interface SinkMessage {
  from: string | null;
  to: string[];
  raw: string;
  authUser: string | null;
  secure: boolean;
}

export interface SinkOptions {
  mode?: "plain" | "starttls" | "tls";
  cert?: string | Buffer;
  key?: string | Buffer;
  /** AUTH required before MAIL FROM. */
  auth?: { user: string; pass: string } | null;
  authMethods?: string[];
  requireTls?: boolean;
  advertiseStarttls?: boolean;
  /** Recipients answered with 550. */
  rejectRcpt?: string[];
  /** Accept TCP but never greet (timeout tests). */
  silent?: boolean;
  banner?: string;
  bindHost?: string;
}

export interface Sink {
  port: number;
  messages: SinkMessage[];
  /** One transcript per connection ("C: …"/"S: …"; AUTH payloads as ***). */
  transcripts: string[][];
  stop: () => Promise<void>;
}

export async function startSmtpSink(options: SinkOptions = {}): Promise<Sink> {
  const mode = options.mode ?? "plain";
  const auth = options.auth ?? null;
  const authMethods = options.authMethods ?? ["PLAIN", "LOGIN"];
  const requireTls = options.requireTls ?? mode === "starttls";
  const advertiseStarttls = options.advertiseStarttls ?? mode === "starttls";
  const rejectRcpt = options.rejectRcpt ?? [];
  const banner = options.banner ?? "220 sink.test ESMTP ready";
  const messages: SinkMessage[] = [];
  const transcripts: string[][] = [];
  const sockets = new Set<net.Socket>();

  const handle = (rawSocket: net.Socket, startsSecure: boolean) => {
    sockets.add(rawSocket);
    rawSocket.on("close", () => sockets.delete(rawSocket));
    let socket: net.Socket = rawSocket;
    let secure = startsSecure;
    let buffer = "";
    let state = "cmd";
    let authed = false;
    let authUser: string | null = null;
    let tx: { from: string | null; to: string[] } = { from: null, to: [] };
    let data: string[] = [];
    const log: string[] = [];
    transcripts.push(log);
    const send = (line: string) => {
      log.push("S: " + line);
      socket.write(line + "\r\n");
    };

    const finishAuth = (user: string, pass: string) => {
      if (auth && user === auth.user && pass === auth.pass) {
        authed = true;
        authUser = user;
        return send("235 2.7.0 Authentication successful");
      }
      return send("535 5.7.8 Error: authentication failed: bad credentials");
    };
    const checkPlain = (b64: string) => {
      const parts = Buffer.from(b64, "base64").toString("utf8").split("\0");
      return finishAuth(parts[1] ?? "", parts[2] ?? "");
    };

    const onLine = (line: string) => {
      log.push("C: " + (state.startsWith("auth") || /^AUTH PLAIN \S/i.test(line) ? "***" : line));
      if (state === "data") {
        if (line === ".") {
          state = "cmd";
          const raw = data.map((l) => (l.startsWith(".") ? l.slice(1) : l)).join("\r\n");
          messages.push({ from: tx.from, to: tx.to, raw, authUser, secure });
          send("250 2.0.0 Ok: queued as SINK" + messages.length);
          tx = { from: null, to: [] };
        } else {
          data.push(line);
        }
        return;
      }
      if (state === "auth-plain") {
        state = "cmd";
        return checkPlain(line);
      }
      if (state === "auth-login-user") {
        authUser = Buffer.from(line, "base64").toString("utf8");
        state = "auth-login-pass";
        return send("334 UGFzc3dvcmQ6");
      }
      if (state === "auth-login-pass") {
        state = "cmd";
        return finishAuth(authUser ?? "", Buffer.from(line, "base64").toString("utf8"));
      }
      const [verbRaw, ...rest] = line.split(" ");
      const verb = verbRaw.toUpperCase();
      const arg = rest.join(" ");
      switch (verb) {
        case "EHLO": {
          const lines = [`250-sink.test greets ${arg}`, "250-PIPELINING", "250-SIZE 10485760", "250-8BITMIME"];
          if (advertiseStarttls && !secure) lines.push("250-STARTTLS");
          if (auth && (secure || !requireTls)) lines.push("250-AUTH " + authMethods.join(" "));
          lines.push("250 ENHANCEDSTATUSCODES");
          for (const l of lines) send(l);
          return;
        }
        case "HELO":
          return send("250 sink.test");
        case "STARTTLS": {
          if (!advertiseStarttls || secure) return send("502 5.5.1 Not available");
          send("220 2.0.0 Ready to start TLS");
          socket.removeAllListeners("data");
          const secured = new tls.TLSSocket(socket, { isServer: true, cert: options.cert, key: options.key });
          socket = secured;
          secure = true;
          buffer = "";
          secured.on("data", onData);
          secured.on("error", () => {});
          return;
        }
        case "AUTH": {
          if (!auth) return send("503 5.5.1 AUTH not available");
          if (requireTls && !secure) return send("530 5.7.0 Must issue STARTTLS first");
          const [mech, initial] = arg.split(" ");
          if (mech?.toUpperCase() === "PLAIN" && authMethods.includes("PLAIN")) {
            if (initial) return checkPlain(initial);
            state = "auth-plain";
            return send("334 ");
          }
          if (mech?.toUpperCase() === "LOGIN" && authMethods.includes("LOGIN")) {
            state = "auth-login-user";
            return send("334 VXNlcm5hbWU6");
          }
          return send("504 5.5.4 Unrecognized authentication type");
        }
        case "MAIL": {
          if (requireTls && !secure) return send("530 5.7.0 Must issue STARTTLS first");
          if (auth && !authed) return send("530 5.7.0 Authentication required");
          tx.from = /<(.*)>/.exec(arg)?.[1] ?? null;
          return send("250 2.1.0 Ok");
        }
        case "RCPT": {
          const to = /<(.*)>/.exec(arg)?.[1] ?? "";
          if (rejectRcpt.includes(to)) return send(`550 5.1.1 <${to}>: Recipient address rejected: User unknown`);
          tx.to.push(to);
          return send("250 2.1.5 Ok");
        }
        case "DATA":
          if (tx.to.length === 0) return send("554 5.5.1 No valid recipients");
          state = "data";
          data = [];
          return send("354 End data with <CR><LF>.<CR><LF>");
        case "RSET":
          tx = { from: null, to: [] };
          return send("250 2.0.0 Ok");
        case "NOOP":
          return send("250 2.0.0 Ok");
        case "QUIT":
          send("221 2.0.0 Bye");
          socket.end();
          return;
        default:
          return send("502 5.5.2 Error: command not recognized");
      }
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let index: number;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        onLine(line);
      }
    };

    socket.on("data", onData);
    socket.on("error", () => {});
    if (!options.silent) send(banner);
  };

  const server =
    mode === "tls"
      ? tls.createServer({ cert: options.cert, key: options.key }, (s) => handle(s, true))
      : net.createServer((s) => handle(s, false));
  if (mode === "tls") server.on("tlsClientError", () => {});
  await new Promise<void>((resolve) => server.listen(0, options.bindHost ?? "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    messages,
    transcripts,
    stop: () =>
      new Promise<void>((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A TCP service that answers with a non-SMTP banner (must never be echoed). */
export async function startBannerServer(banner: string): Promise<{ port: number; stop: () => Promise<void> }> {
  const server = net.createServer((s) => {
    s.on("error", () => {});
    s.end(banner);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    port: typeof address === "object" && address ? address.port : 0,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A port on 127.0.0.1 that nothing listens on (connection refused). */
export async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

// ── Test certificates (openssl CLI) ──────────────────────────────────────────

export interface TestCerts {
  dir: string;
  /** Path of the test CA (PEM) – pass as SP_SMTP_CA_FILE. */
  caFile: string;
  /** Server certificate for localhost / 127.0.0.1, signed by the CA. */
  cert: Buffer;
  key: Buffer;
  /** Signed by the same CA, but for mail.example.invalid (hostname mismatch). */
  wrongNameCert: Buffer;
  wrongNameKey: Buffer;
}

/**
 * Generates a throwaway CA plus server certificates with the openssl CLI
 * (EC P-256, valid 2 days). Call before any sink or PHP server is running.
 */
export function makeTestCerts(dir: string): TestCerts {
  mkdirSync(dir, { recursive: true });
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  openssl("req", "-x509", ...ec, "-keyout", "ca-key.pem", "-out", "ca.pem", "-days", "2", "-subj", "/CN=Sessionplan Test CA",
    "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign");
  const leaf = (name: string, san: string) => {
    writeFileSync(join(dir, `${name}.ext`),
      `basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=${san}\n`);
    openssl("req", ...ec, "-keyout", `${name}-key.pem`, "-out", `${name}.csr`, "-subj", `/CN=${san.split(",")[0].replace(/^DNS:/, "")}`);
    openssl("x509", "-req", "-in", `${name}.csr`, "-CA", "ca.pem", "-CAkey", "ca-key.pem", "-CAcreateserial",
      "-out", `${name}.pem`, "-days", "2", "-sha256", "-extfile", `${name}.ext`);
  };
  leaf("server", "DNS:localhost,IP:127.0.0.1");
  leaf("wrong-name", "DNS:mail.example.invalid");
  return {
    dir,
    caFile: join(dir, "ca.pem"),
    cert: readFileSync(join(dir, "server.pem")),
    key: readFileSync(join(dir, "server-key.pem")),
    wrongNameCert: readFileSync(join(dir, "wrong-name.pem")),
    wrongNameKey: readFileSync(join(dir, "wrong-name-key.pem")),
  };
}

// ── Parsing received messages ────────────────────────────────────────────────

export interface ParsedMail {
  /** Unfolded header values by lower-case name (first occurrence). */
  headers: Record<string, string>;
  /** Raw header lines as sent (folded). */
  headerLines: string[];
  subject: string;
  text: string;
  html: string;
}

function decodeQp(body: string): string {
  const soft = body.replace(/=\r\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < soft.length; i++) {
    const ch = soft[i];
    if (ch === "=" && /^[0-9A-F]{2}$/i.test(soft.slice(i + 1, i + 3))) {
      bytes.push(parseInt(soft.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(ch, "utf8"));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/** RFC 2047 (B and Q) decoding of an unfolded header value. */
export function decodeWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_m, _charset: string, enc: string, text: string) =>
      enc.toUpperCase() === "B"
        ? Buffer.from(text, "base64").toString("utf8")
        : decodeQp(text.replace(/_/g, " ")),
    );
}

function splitHead(raw: string): { headerLines: string[]; headers: Record<string, string>; body: string } {
  const end = raw.indexOf("\r\n\r\n");
  const head = end >= 0 ? raw.slice(0, end) : raw;
  const body = end >= 0 ? raw.slice(end + 4) : "";
  const headerLines = head.split("\r\n");
  const headers: Record<string, string> = {};
  const unfolded = head.replace(/\r\n([ \t])/g, "$1");
  for (const line of unfolded.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).toLowerCase();
    if (!(name in headers)) headers[name] = line.slice(colon + 1).trim();
  }
  return { headerLines, headers, body };
}

/** Parses a multipart/alternative message as built by api/_lib/mail.php. */
export function parseMail(raw: string): ParsedMail {
  const { headerLines, headers, body } = splitHead(raw);
  const boundary = /boundary="([^"]+)"/.exec(headers["content-type"] ?? "")?.[1];
  let text = "";
  let html = "";
  if (boundary) {
    for (const part of body.split("--" + boundary)) {
      const { headers: partHeaders, body: partBody } = splitHead(part.replace(/^\r\n/, ""));
      const type = partHeaders["content-type"] ?? "";
      const decoded = /quoted-printable/i.test(partHeaders["content-transfer-encoding"] ?? "") ? decodeQp(partBody) : partBody;
      if (type.startsWith("text/plain")) text = decoded.replace(/\r\n$/, "");
      if (type.startsWith("text/html")) html = decoded.replace(/\r\n$/, "");
    }
  }
  return { headers, headerLines, subject: decodeWords(headers.subject ?? ""), text, html };
}

/** First URL in a text containing `needle` (e.g. "/register?invite="). */
export function extractLink(text: string, needle: string): string | null {
  for (const match of text.matchAll(/https?:\/\/\S+/g)) {
    if (match[0].includes(needle)) return match[0];
  }
  return null;
}
