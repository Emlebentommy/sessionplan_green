import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";

export const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Json = any;

export interface TestServer {
  base: string;
  env: Record<string, string>;
  /** SP_DATA_DIR of the instance (SQLite file, blobs/). */
  dataDir: string;
  output: () => string;
  stop: () => Promise<void>;
  /** Runs SQL with the server's DB configuration (test-only helper). */
  sql: (sql: string, ...params: Array<string | number>) => { rows: Json[]; rowCount: number };
  /** Runs `php api/cli.php <args>` with the server's configuration; returns stdout. */
  cli: (...args: string[]) => string;
}

/**
 * php.ini values of the test servers. Upload limits as in the Dockerfile and
 * api/.user.ini (the CLI defaults are 2M/8M).
 */
export const PHP_INI: Record<string, string> = {
  memory_limit: "128M",
  upload_max_filesize: "12M",
  post_max_size: "16M",
  max_file_uploads: "5",
};

let instanceCounter = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

/** DB settings for the spawned server: SQLite by default, MySQL via env. */
function databaseEnv(instance: number): Record<string, string> {
  const dsn = process.env.SP_DB_DSN ?? "";
  if (!dsn.startsWith("mysql:")) return {};
  const match = /dbname=([A-Za-z0-9_]+)/.exec(dsn);
  if (!match) throw new Error("SP_DB_DSN needs a dbname");
  const testDsn = dsn.replace(/dbname=[A-Za-z0-9_]+/, `dbname=${match[1]}_t${instance}`);
  const env = {
    SP_DB_DSN: testDsn,
    SP_DB_USER: process.env.SP_DB_USER ?? "",
    SP_DB_PASSWORD: process.env.SP_DB_PASSWORD ?? "",
  };
  execFileSync("php", [join(repoRoot, "tests/api/mysql-reset.php")], {
    env: { ...cleanEnv(), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return env;
}

/** Inherited environment without any SP_* configuration of the developer. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("SP_")) env[key] = value;
  }
  return env;
}

export async function startServer(
  extraEnv: Record<string, string> = {},
  options: {
    anyStatus?: boolean;
    ini?: Record<string, string>;
    /**
     * Runs after the (empty) database is configured and before the server
     * starts, e.g. to bring the database to an older schema version
     * (tests/api/migrate-to.php). Gets a runner for PHP CLI scripts with the
     * server's configuration; returns their stdout.
     */
    prepare?: (php: (script: string, ...args: string[]) => string) => void;
  } = {},
): Promise<TestServer> {
  const instance = ++instanceCounter;
  const port = await freePort();
  const dataDir = mkdtempSync(join(tmpdir(), "sp-api-test-"));
  const env: Record<string, string> = {
    SP_ENV: "development",
    SP_DATA_DIR: dataDir,
    ...databaseEnv(instance),
    ...extraEnv,
  };
  options.prepare?.((script, ...args) =>
    execFileSync("php", [join(repoRoot, script), ...args], { cwd: repoRoot, env: { ...cleanEnv(), ...env } }).toString(),
  );
  // memory_limit as in production (PHP default, Dockerfile): the CLI default
  // is often unlimited and would hide memory problems.
  const ini = { ...PHP_INI, ...options.ini };
  const iniArgs = Object.entries(ini).flatMap(([key, value]) => ["-d", `${key}=${value}`]);
  const child: ChildProcess = spawn("php", [...iniArgs, "-S", `127.0.0.1:${port}`, "api/dev-router.php"], {
    cwd: repoRoot,
    env: { ...cleanEnv(), PHP_CLI_SERVER_WORKERS: "4", ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let log = "";
  const append = (chunk: Buffer) => {
    log = (log + chunk.toString()).slice(-20_000);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    try {
      const res = await fetch(`${base}/api/auth/state`);
      if (res.status === 200 || options.anyStatus) {
        await res.arrayBuffer();
        break;
      }
      throw new Error(`status ${res.status}: ${await res.text()}`);
    } catch (error) {
      if (Date.now() > deadline || child.exitCode !== null) {
        child.kill("SIGKILL");
        throw new Error(`PHP server did not start: ${String(error)}\n${log}`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  return {
    base,
    env,
    dataDir,
    output: () => log,
    cli: (...args) =>
      execFileSync("php", [join(repoRoot, "api/cli.php"), ...args], {
        cwd: repoRoot,
        env: { ...cleanEnv(), ...env },
      }).toString(),
    sql: (sql, ...params) => {
      const out = execFileSync("php", [join(repoRoot, "tests/api/db-exec.php"), sql, ...params.map(String)], {
        cwd: repoRoot,
        env: { ...cleanEnv(), ...env },
      });
      return JSON.parse(out.toString());
    },
    stop: async () => {
      if (child.exitCode === null && child.pid) {
        const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
        try {
          process.kill(-child.pid, "SIGTERM"); // whole process group incl. workers
        } catch {
          child.kill("SIGTERM");
        }
        await Promise.race([exited, new Promise((r) => setTimeout(r, 3000))]);
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          /* already gone */
        }
      }
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export interface Res {
  status: number;
  body: Json;
  headers: Headers;
  setCookies: string[];
}

export interface ReqOptions {
  /** false = no X-CSRF-Token, string = this token instead of the client's. */
  csrf?: boolean | string;
  /** false = no X-Requested-With header. */
  xrw?: boolean;
  /** Raw body string (sent as-is). */
  raw?: string;
  headers?: Record<string, string>;
}

let ipCounter = 0;

/** Simulated browser: cookie jar, CSRF token and its own client IP. */
export class Client {
  cookies = new Map<string, string>();
  csrf: string | null = null;
  user: Json = null;
  ip: string;

  constructor(
    public server: TestServer,
    ip?: string,
  ) {
    ipCounter++;
    this.ip = ip ?? `10.${Math.floor(ipCounter / 250) % 250}.${ipCounter % 250}.${(ipCounter * 7) % 250 || 1}`;
  }

  async req(method: string, path: string, body?: unknown, opts: ReqOptions = {}): Promise<Res> {
    let payload: string | undefined;
    const json = opts.raw !== undefined || body !== undefined;
    if (opts.raw !== undefined) {
      payload = opts.raw;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
    }
    const headers = this.headersFor(method, { ...opts, headers: { ...(json ? { "Content-Type": "application/json" } : {}), ...opts.headers } });

    const res = await fetch(this.server.base + path, { method, headers, body: payload, redirect: "manual" });
    const setCookies = res.headers.getSetCookie();
    for (const cookie of setCookies) {
      const [pair, ...attrs] = cookie.split(";").map((p) => p.trim());
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      const maxAge = attrs.find((a) => a.toLowerCase().startsWith("max-age="));
      const expired = value === "" || value === "deleted" || (maxAge !== undefined && Number(maxAge.split("=")[1]) <= 0);
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await res.text();
    let parsed: Json = null;
    if (text !== "") {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return { status: res.status, body: parsed, headers: res.headers, setCookies };
  }

  /** Uploads one file as multipart/form-data (field "file" unless given). */
  async upload(
    path: string,
    file: { name: string; data: string | Uint8Array; type?: string; field?: string } | null,
    opts: ReqOptions & { extra?: Array<{ field: string; name: string; data: string | Uint8Array }> } = {},
  ): Promise<Res> {
    const form = new FormData();
    const blob = (data: string | Uint8Array, type?: string) =>
      new Blob([typeof data === "string" ? data : new Uint8Array(data)], { type: type ?? "application/octet-stream" });
    if (file) form.append(file.field ?? "file", blob(file.data, file.type), file.name);
    for (const extra of opts.extra ?? []) form.append(extra.field, blob(extra.data), extra.name);
    return this.send("POST", path, form, opts);
  }

  /** Raw request (no JSON handling); the body is returned as bytes. */
  async fetchRaw(method: string, path: string, opts: ReqOptions = {}): Promise<{ status: number; headers: Headers; bytes: Buffer }> {
    const res = await fetch(this.server.base + path, { method, headers: this.headersFor(method, opts), redirect: "manual" });
    return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
  }

  private headersFor(method: string, opts: ReqOptions): Record<string, string> {
    const headers: Record<string, string> = { Accept: "application/json", "X-Forwarded-For": this.ip };
    const unsafe = !["GET", "HEAD", "OPTIONS"].includes(method);
    if (unsafe && opts.csrf !== false) {
      const token = typeof opts.csrf === "string" ? opts.csrf : this.csrf;
      if (token) headers["X-CSRF-Token"] = token;
    }
    if (opts.xrw !== false) headers["X-Requested-With"] = "sessionplan";
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    return Object.assign(headers, opts.headers ?? {});
  }

  private async send(method: string, path: string, body: FormData, opts: ReqOptions): Promise<Res> {
    const res = await fetch(this.server.base + path, { method, headers: this.headersFor(method, opts), body, redirect: "manual" });
    const text = await res.text();
    let parsed: Json = null;
    if (text !== "") {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    return { status: res.status, body: parsed, headers: res.headers, setCookies: res.headers.getSetCookie() };
  }

  get(path: string, opts?: ReqOptions) {
    return this.req("GET", path, undefined, opts);
  }
  post(path: string, body?: unknown, opts?: ReqOptions) {
    return this.req("POST", path, body, opts);
  }
  put(path: string, body?: unknown, opts?: ReqOptions) {
    return this.req("PUT", path, body, opts);
  }
  patch(path: string, body?: unknown, opts?: ReqOptions) {
    return this.req("PATCH", path, body, opts);
  }
  del(path: string, body?: unknown, opts?: ReqOptions) {
    return this.req("DELETE", path, body, opts);
  }

  /** Stores user/csrf from a successful login-like response. */
  adopt(res: Res): Res {
    if (res.status === 200 && res.body?.csrfToken) {
      this.csrf = res.body.csrfToken;
      this.user = res.body.user;
    }
    return res;
  }

  async login(email: string, password: string): Promise<Res> {
    return this.adopt(await this.post("/api/auth/login", { email, password }));
  }
}

export function workshop(title: string, extra: Record<string, unknown> = {}): Json {
  return {
    version: "1.0",
    workshop: { title, description: "", date: null, startTime: "09:00" },
    blockTypes: [],
    persons: [],
    items: [],
    ...extra,
  };
}

/** Initials colours as AVATAR_COLORS in src/lib/userAvatar.ts (api/_lib/member_persons.php). */
const AVATAR_COLORS = [
  "#1d4ed8", "#047857", "#6d28d9", "#c2410c", "#0e7490", "#be123c",
  "#4338ca", "#15803d", "#a21caf", "#b45309", "#0f766e", "#be185d",
];

/** Format of person ids the server creates (like generateId() in the client). */
export const PERSON_ID = /^\d{13}-[0-9a-z]{9}$/;

/**
 * The person the server appends for an account with access (wave 6,
 * api/_lib/member_persons.php), as an asymmetric matcher (the id is random).
 */
export function accountPerson(account: { id: number; name: string }): Json {
  return {
    id: expect.stringMatching(PERSON_ID),
    name: account.name,
    color: AVATAR_COLORS[Math.abs(account.id) % AVATAR_COLORS.length],
    userId: account.id,
  };
}

/** `data` as the server stores a new session of `owner`: the owner's person appended to `persons`. */
export function withOwnerPerson(data: Json, owner: { id: number; name: string }): Json {
  return { ...data, persons: [...(Array.isArray(data.persons) ? data.persons : []), accountPerson(owner)] };
}

/** `data.persons` without persons linked to an account (to compare plan content around server-made persons). */
export function withoutAccountPersons(data: Json): Json {
  return { ...data, persons: (Array.isArray(data.persons) ? data.persons : []).filter((p: Json) => p?.userId === undefined) };
}

// ── OAuth / MCP (form posts, bearer tokens, raw responses) ──────────────────

export interface RawRes {
  status: number;
  headers: Headers;
  /** Parsed JSON body, the text if it is no JSON, null if empty. */
  body: Json;
  text: string;
}

/**
 * Request without cookies, CSRF or X-Requested-With – as an OAuth or MCP
 * client sends it. `X-Forwarded-For` can be set via headers (rate limits).
 */
export async function rawRequest(
  server: TestServer,
  method: string,
  path: string,
  init: { headers?: Record<string, string>; body?: string } = {},
): Promise<RawRes> {
  const res = await fetch(server.base + path, { method, headers: init.headers, body: init.body, redirect: "manual" });
  const text = await res.text();
  let body: Json = null;
  if (text !== "") {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, headers: res.headers, body, text };
}

/** POST application/x-www-form-urlencoded (pairs allow repeated names). */
export function postForm(
  server: TestServer,
  path: string,
  params: Record<string, string> | Array<[string, string]>,
  headers: Record<string, string> = {},
): Promise<RawRes> {
  const body = new URLSearchParams(Array.isArray(params) ? params : Object.entries(params)).toString();
  return rawRequest(server, "POST", path, {
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body,
  });
}

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

/** PKCE pair (RFC 7636, S256). */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Bucket name of the PHP rate limiter (rl_bucket()). */
export function rateLimitBucket(action: string, kind: string, value: string): string {
  return `${action}:${kind}:${createHash("sha256").update(value).digest("hex").slice(0, 40)}`;
}
