import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "./helpers";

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
});
