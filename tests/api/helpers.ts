import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Json = any;

export interface TestServer {
  base: string;
  env: Record<string, string>;
  output: () => string;
  stop: () => Promise<void>;
  /** Runs SQL with the server's DB configuration (test-only helper). */
  sql: (sql: string, ...params: Array<string | number>) => { rows: Json[]; rowCount: number };
}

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
  options: { anyStatus?: boolean } = {},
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
  // memory_limit as in production (PHP default, Dockerfile): the CLI default
  // is often unlimited and would hide memory problems.
  const child: ChildProcess = spawn("php", ["-d", "memory_limit=128M", "-S", `127.0.0.1:${port}`, "api/dev-router.php"], {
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
    output: () => log,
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
    const headers: Record<string, string> = { Accept: "application/json", "X-Forwarded-For": this.ip };
    let payload: string | undefined;
    if (opts.raw !== undefined) {
      payload = opts.raw;
      headers["Content-Type"] = "application/json";
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
    const unsafe = !["GET", "HEAD", "OPTIONS"].includes(method);
    if (unsafe && opts.csrf !== false) {
      const token = typeof opts.csrf === "string" ? opts.csrf : this.csrf;
      if (token) headers["X-CSRF-Token"] = token;
    }
    if (opts.xrw !== false) headers["X-Requested-With"] = "sessionplan";
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    Object.assign(headers, opts.headers ?? {});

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
