import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PHP_INI, repoRoot } from "./helpers";

/*
 * Checks of the deployment defaults that cannot run as live integration tests
 * here (Apache, Docker): they must be safe without extra configuration.
 */

const read = (file: string) => readFileSync(join(repoRoot, file), "utf8");
/** Lines that are not comments. */
const active = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));

describe("deployment defaults", () => {
  it("docker compose refuses to start without SP_SETUP_TOKEN", () => {
    const line = active(read("docker-compose.yml")).find((l) => l.startsWith("SP_SETUP_TOKEN:"));
    expect(line).toMatch(/\$\{SP_SETUP_TOKEN:\?/);
  });

  it("Apache redirects to HTTPS and sends HSTS on HTTPS", () => {
    const rules = active(read("public/.htaccess"));
    const redirect = rules.findIndex((l) => /^RewriteRule \^ https:\/\/%\{HTTP_HOST\}/.test(l));
    expect(redirect).toBeGreaterThan(-1);
    // Conditions directly before the rule: only plain HTTP, not behind a TLS proxy, not localhost.
    const conditions = rules.slice(0, redirect).filter((l) => l.startsWith("RewriteCond")).slice(-4).join("\n");
    expect(conditions).toMatch(/%\{HTTPS\} !=on/);
    expect(conditions).toMatch(/X-Forwarded-Proto\} !=https/);
    expect(conditions).toMatch(/localhost/);
    // The redirect comes before the API and SPA rules.
    expect(redirect).toBeLessThan(rules.findIndex((l) => l.startsWith("RewriteRule ^api/")));
    expect(rules.some((l) => /^Header always set Strict-Transport-Security "max-age=\d+" env=HTTPS$/.test(l))).toBe(true);
  });

  it("uses the same PHP upload limits in Docker, on shared hosting, in dev:api and in the tests", () => {
    const keys = ["upload_max_filesize", "post_max_size", "max_file_uploads"];
    const iniValues = (lines: string[]) =>
      Object.fromEntries(
        lines
          .map((l) => /^(?:echo ')?([a-z_]+) = ([^';]+)/.exec(l))
          .filter((m): m is RegExpExecArray => m !== null && keys.includes(m[1]))
          .map((m) => [m[1], m[2].trim()]),
      );
    const expected = Object.fromEntries(keys.map((k) => [k, PHP_INI[k]]));
    expect(iniValues(active(read("Dockerfile")))).toEqual(expected);
    expect(iniValues(read("api/.user.ini").split("\n").filter((l) => !l.startsWith(";")))).toEqual(expected);
    const devApi = JSON.parse(read("package.json")).scripts["dev:api"] as string;
    for (const key of keys) expect(devApi).toContain(`-d ${key}=${PHP_INI[key]}`);
    // 12M per file must stay above the default SP_ATTACHMENT_MAX_BYTES (10 MB),
    // 16M must cover a file plus the form and a 2 MB + 64 KB session body.
    expect(expected).toEqual({ upload_max_filesize: "12M", post_max_size: "16M", max_file_uploads: "5" });
  });

  it("routes the OAuth/MCP metadata to the API before the SPA fallback", () => {
    const rules = active(read("public/.htaccess"));
    const wellKnown = rules.findIndex((l) => l.startsWith("RewriteRule ^\\.well-known/(oauth-protected-resource|oauth-authorization-server|openid-configuration)"));
    expect(wellKnown).toBeGreaterThan(-1);
    expect(rules[wellKnown]).toMatch(/ api\/index\.php \[QSA,L\]$/);
    const spaFallback = rules.findIndex((l) => l.startsWith("RewriteRule . /index.html"));
    expect(wellKnown).toBeLessThan(spaFallback);
    // After the HTTPS redirect: metadata is only served over HTTPS.
    expect(wellKnown).toBeGreaterThan(rules.findIndex((l) => /^RewriteRule \^ https:/.test(l)));
  });

  it("passes the Authorization header to PHP under mod_php (bearer tokens for /api/mcp)", () => {
    for (const file of ["public/.htaccess", "api/.htaccess"]) {
      const rules = active(read(file));
      expect(rules, file).toContain("CGIPassAuth On");
      const pass = rules.findIndex((l) => l === "RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]");
      expect(pass, file).toBeGreaterThan(-1);
      expect(rules[pass - 1]).toBe("RewriteCond %{HTTP:Authorization} .");
      // Before any rule that ends the rewrite processing.
      expect(pass).toBeLessThan(rules.findIndex((l) => /\[(F,)?L\]|\[QSA,L\]|\[R=301,L\]/.test(l)));
    }
  });

  it("keeps the service worker away from the API, OAuth metadata and the consent page", () => {
    const config = read("vite.config.ts");
    const denylist = /navigateFallbackDenylist: \[([^\]]*)\]/.exec(config)?.[1] ?? "";
    for (const pattern of ["/^\\/api\\//", "/^\\/\\.well-known\\//", "/^\\/oauth\\//"]) {
      expect(denylist).toContain(pattern);
    }
    // The Vite dev and preview servers proxy the metadata to the PHP API.
    expect(config.match(/'\^\/\\\\\.well-known\/\(oauth-\|openid-\)'/g)).toHaveLength(2);
  });

  it("never serves api/.user.ini", () => {
    const deny = active(read("api/.htaccess")).find((l) => l.startsWith("<FilesMatch"));
    expect(deny).toContain("\\.user\\.ini");
  });

  it("never serves key files (SP_DATA_DIR/secret.key), databases or .env files from either .htaccess", () => {
    for (const file of ["public/.htaccess", "api/.htaccess"]) {
      const line = active(read(file)).find((l) => l.startsWith("<FilesMatch")) ?? "";
      const pattern = new RegExp(/^<FilesMatch "(.*)">$/.exec(line)?.[1] ?? "^$");
      for (const name of ["secret.key", "sessionplan.sqlite", "sessionplan.sqlite-wal", ".env", "php-error.log"]) {
        expect(pattern.test(name), `${file}: ${name}`).toBe(true);
      }
      expect(pattern.test("index.html"), file).toBe(false);
      expect(pattern.test("keyboard.js"), file).toBe(false);
    }
  });
});
