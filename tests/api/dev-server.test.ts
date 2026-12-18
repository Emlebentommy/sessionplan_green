import { mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type ViteDevServer } from "vite";
import { repoRoot } from "./helpers";

/*
 * The Vite dev server listens on all interfaces and serves the repo root;
 * `npm run dev:api` keeps its SQLite database in .dev-data/. It must never be
 * downloadable through Vite.
 */

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

describe("vite dev server", () => {
  let vite: ViteDevServer;
  let base: string;
  const devData = join(repoRoot, ".dev-data");
  const createdDir = !existsSync(devData);
  const probe = `probe-${process.pid}-${Date.now()}`;
  const probeFiles = [`${probe}.sqlite`, `${probe}.sqlite-wal`, `${probe}.txt`];

  beforeAll(async () => {
    mkdirSync(devData, { recursive: true });
    for (const file of probeFiles) writeFileSync(join(devData, file), "secret password hashes");
    writeFileSync(join(repoRoot, `${probe}.sqlite`), "secret");
    const port = await freePort();
    vite = await createServer({
      configFile: join(repoRoot, "vite.config.ts"),
      root: repoRoot,
      logLevel: "silent",
      clearScreen: false,
      server: { host: "127.0.0.1", port, strictPort: true, hmr: false, watch: null },
      optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    });
    await vite.listen();
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await vite?.close();
    for (const file of probeFiles) rmSync(join(devData, file), { force: true });
    rmSync(join(repoRoot, `${probe}.sqlite`), { force: true });
    if (createdDir) rmSync(devData, { recursive: true, force: true });
  });

  it("does not serve the dev database or other files from .dev-data/", async () => {
    for (const file of probeFiles) {
      const res = await fetch(`${base}/.dev-data/${file}`);
      const text = await res.text();
      expect(res.status, file).toBe(403);
      expect(text).not.toContain("secret password hashes");
    }
  });

  it("does not serve SQLite files anywhere in the repo", async () => {
    const res = await fetch(`${base}/${probe}.sqlite`);
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain("secret");
  });

  it("still serves ordinary files", async () => {
    expect((await fetch(`${base}/package.json`)).status).toBe(200);
  });
});
