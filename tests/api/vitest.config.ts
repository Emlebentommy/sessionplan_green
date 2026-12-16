import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Integration tests for the PHP API (api/). Each test file starts its own
// `php -S` instance(s) with a fresh data directory; see helpers.ts.
//
// MySQL/MariaDB: set SP_DB_DSN (mysql:host=…;dbname=…), SP_DB_USER and
// SP_DB_PASSWORD. Every server instance then gets its own database
// <dbname>_<n>, which is dropped and recreated before the instance starts
// (the user needs CREATE/DROP rights on these databases).
export default defineConfig({
  root: fileURLToPath(new URL("../..", import.meta.url)),
  // Pure client modules (e.g. src/lib/liveSchedule.ts in agenda.test.ts) use the app's "@" alias.
  resolve: { alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)) } },
  test: {
    environment: "node",
    include: ["tests/api/**/*.test.ts"],
    globals: false,
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
