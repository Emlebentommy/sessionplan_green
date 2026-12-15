import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot } from "./helpers";

// Runs the PHP unit tests of api/_lib/webauthn.php (W3C WebAuthn L3 test
// vectors, simulated authenticators, negative and CBOR robustness cases) and
// of the SP_PUBLIC_URL helpers. No server needed.
describe("webauthn verifier (PHP unit tests)", () => {
  it("passes all checks", () => {
    let output = "";
    try {
      output = execFileSync("php", [join(repoRoot, "tests/api/webauthn-unit.php")], {
        cwd: repoRoot,
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SP_"))),
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
      }).toString();
    } catch (error) {
      const failed = error as { stdout?: Buffer; stderr?: Buffer };
      throw new Error(`webauthn-unit.php failed:\n${failed.stdout?.toString() ?? ""}\n${failed.stderr?.toString() ?? ""}`);
    }
    expect(output).toMatch(/\n(\d+) passed, 0 failed\n/);
    // The W3C vectors must actually have run (not skipped).
    expect(output).toContain("ok   packed.Ed25519");
    expect(output).toContain("ok   none.ES256");
    expect(Number(/(\d+) passed/.exec(output)?.[1])).toBeGreaterThanOrEqual(80);
  });
});
