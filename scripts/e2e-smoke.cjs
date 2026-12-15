/**
 * End-to-end smoke test: the built SPA (dist/) and the PHP API in a real
 * browser. Run it with `npm run e2e` (builds first) or, after `npm run build`,
 * with `node scripts/e2e-smoke.cjs`.
 *
 * - Serves dist/ with PHP's built-in server and tests/e2e/router.php, with a
 *   fresh SQLite database in a temporary SP_DATA_DIR (SP_ENV=development).
 * - Drives Chromium through Playwright (`require('playwright')`, e.g. via
 *   NODE_PATH; it is not a dependency of this repository).
 * - Fails on page errors, console errors and 5xx responses.
 *
 * Flow: first-admin setup → empty overview → new session with a block and a
 * title, saved and still there after a reload → dark mode and accent colour →
 * invitation → second account → sharing for viewing (read-only) → edit
 * permission → the second person's change reaches the owner by polling →
 * public read link without login → logout, protected routes go to /login.
 *
 * Environment: E2E_PORT (default: a free port), E2E_HEADED=1 to watch,
 * E2E_KEEP=1 to keep the data directory and screenshots.
 *
 * E2E_BASE_URL runs the flow against an already running, EMPTY instance
 * instead (e.g. the Docker image: `docker run -p 8089:80 -e SP_SETUP_TOKEN=…`),
 * with E2E_SETUP_TOKEN as its setup token. It creates accounts and sessions,
 * so never point it at a production instance.
 */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const ROUTER = path.join(ROOT, 'tests', 'e2e', 'router.php');
const PASSWORD = 'e2e-sehr-geheim-123';
const STEP_TIMEOUT_MS = 15_000;
/** The planner polls every 8 s while a session is active. */
const POLL_TIMEOUT_MS = 40_000;

const OWNER = { name: 'Olga Owner', email: 'olga@example.org' };
const GUEST = { name: 'Bea Berg', email: 'bea@example.org' };
const SESSION_TITLE = 'E2E Klausurtagung';
const BLOCK_TITLE = 'Begrüßung';
const EDITED_BLOCK_TITLE = 'Begrüßung und Check-in';
/** Drag handles of timeline items (dnd-kit marks them as sortable). */
const DRAG_HANDLES = '[aria-roledescription="sortable"]';

let playwright;
try {
  playwright = require('playwright');
} catch {
  console.error('Playwright is not installed. Install it (npm i -D playwright, then npx playwright install chromium) or set NODE_PATH.');
  process.exit(2);
}

const step = (name) => console.log(`\n▶ ${name}`);
const ok = (message) => console.log(`  ✓ ${message}`);

class SmokeFailure extends Error {}
const expect = (condition, message) => {
  if (!condition) throw new SmokeFailure(message);
  ok(message);
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `check` until it returns a truthy value. */
const waitFor = async (check, { timeout = STEP_TIMEOUT_MS, interval = 250, what }) => {
  const until = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) throw new SmokeFailure(`Timed out waiting for ${what}`);
    await sleep(interval);
  }
};

const startServer = async (port, dataDir) => {
  const env = {
    ...process.env,
    SP_ENV: 'development',
    SP_DATA_DIR: dataDir,
    // Empty values win over a local .env file (see api/_lib/env.php).
    SP_DB_DSN: '',
    SP_DB_USER: '',
    SP_DB_PASSWORD: '',
    SP_SETUP_TOKEN: '',
    SP_TRUSTED_PROXY_HEADER: '',
  };
  const log = fs.openSync(path.join(dataDir, 'php.log'), 'a');
  const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', DIST, ROUTER], { env, stdio: ['ignore', log, log] });
  php.on('error', (error) => {
    console.error(`Could not start PHP: ${error.message}`);
    process.exit(2);
  });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(
    async () => {
      try {
        const res = await fetch(`${base}/api/auth/state`, { headers: { 'X-Requested-With': 'sessionplan' } });
        return res.ok;
      } catch {
        return false;
      }
    },
    { timeout: 20_000, what: 'the PHP server' },
  );
  return { php, base };
};

async function main() {
  const external = process.env.E2E_BASE_URL ? process.env.E2E_BASE_URL.replace(/\/+$/, '') : null;
  if (!external && !fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('dist/ is missing: run `npm run build` first (or use `npm run e2e`).');
    process.exit(2);
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessionplan-e2e-'));
  const shotsDir = path.join(dataDir, 'screenshots');
  fs.mkdirSync(shotsDir);
  let php = null;
  let base = external;
  if (external) {
    console.log(`Testing the running instance at ${base} (screenshots: ${shotsDir})`);
  } else {
    const port = process.env.E2E_PORT ? Number(process.env.E2E_PORT) : await freePort();
    ({ php, base } = await startServer(port, dataDir));
    console.log(`Serving dist/ at ${base} (data: ${dataDir})`);
  }

  const browser = await playwright.chromium.launch({ headless: process.env.E2E_HEADED !== '1' });
  const problems = [];
  const pages = [];
  let passed = false;

  const newPage = async (label) => {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 900 },
      locale: 'de-DE',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_TIMEOUT_MS);
    page.on('pageerror', (error) => problems.push(`[${label}] page error: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') problems.push(`[${label}] console error: ${message.text()}`);
    });
    page.on('response', (response) => {
      if (response.status() >= 500) problems.push(`[${label}] HTTP ${response.status()} ${response.request().method()} ${response.url()}`);
    });
    pages.push({ label, page });
    return page;
  };

  /** GET on the API with the page's login cookie. */
  const apiGet = (page, apiPath) =>
    page.evaluate(async (target) => {
      const res = await fetch(`/api${target}`, { headers: { 'X-Requested-With': 'sessionplan' } });
      return { status: res.status, body: await res.json().catch(() => null) };
    }, apiPath);

  const sessionText = async (page, id) => {
    const { status, body } = await apiGet(page, `/sessions/${id}`);
    return status === 200 ? JSON.stringify(body.session.data) : '';
  };

  const openShareDialog = async (page) => {
    await page.getByRole('button', { name: /^Teilen/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('heading', { name: `„${SESSION_TITLE}“ teilen` }).waitFor();
    return dialog;
  };

  const closeDialog = async (page, dialog) => {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
  };

  try {
    // ── Setup ─────────────────────────────────────────────────────────
    step('First start: setup creates the admin account');
    const owner = await newPage('owner');
    await owner.goto(`${base}/`);
    await owner.waitForURL(`${base}/setup`);
    ok('/ redirects to /setup');
    await owner.getByLabel('Name').fill(OWNER.name);
    await owner.getByLabel('E-Mail-Adresse').fill(OWNER.email);
    await owner.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
    if (process.env.E2E_SETUP_TOKEN) await owner.getByLabel('Setup-Token').fill(process.env.E2E_SETUP_TOKEN);
    await owner.getByRole('button', { name: 'Admin-Konto anlegen' }).click();
    await owner.waitForURL(`${base}/`);
    await owner.getByRole('heading', { name: 'Noch keine Sessions' }).waitFor();
    ok('logged in, the overview is empty');

    // ── New session ───────────────────────────────────────────────────
    step('New session with a block and a title');
    await owner.getByRole('button', { name: 'Neue Session', exact: true }).first().click();
    await owner.waitForURL(/\/s\/[A-Za-z0-9]+$/);
    const sessionId = new URL(owner.url()).pathname.split('/').pop();
    ok(`planner opened for session ${sessionId}`);
    const firstBlock = owner.locator('input[data-block-id]').first();
    await firstBlock.waitFor();
    await firstBlock.fill(BLOCK_TITLE);
    await firstBlock.press('Enter');
    const titleInput = owner.locator('input[data-session-title-input]');
    await titleInput.fill(SESSION_TITLE);
    await titleInput.press('Enter');
    await waitFor(
      async () => {
        const text = await sessionText(owner, sessionId);
        return text.includes(BLOCK_TITLE) && text.includes(SESSION_TITLE);
      },
      { what: 'the session to be saved' },
    );
    ok('block and title are saved on the server');
    await owner.reload();
    await owner.locator('input[data-session-title-input]').waitFor();
    expect((await owner.locator('input[data-session-title-input]').inputValue()) === SESSION_TITLE, 'title is still there after a reload');
    expect((await owner.locator('input[data-block-id]').first().inputValue()) === BLOCK_TITLE, 'block is still there after a reload');
    expect((await owner.locator(DRAG_HANDLES).count()) > 0, 'the owner can drag blocks');

    // ── Design settings ───────────────────────────────────────────────
    step('Settings: dark mode and accent colour');
    await owner.goto(`${base}/settings/design`);
    await owner.getByRole('heading', { name: 'Darstellung', level: 2 }).waitFor();
    const primary = () => owner.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
    const primaryBefore = await primary();
    await owner.getByRole('radio', { name: 'Dunkel' }).click();
    await waitFor(() => owner.evaluate(() => document.documentElement.classList.contains('dark')), { what: 'html.dark' });
    ok('html has the class "dark"');
    const primaryDark = await primary();
    await owner.getByRole('radio', { name: 'Rot' }).click();
    const primaryRed = await waitFor(async () => {
      const value = await primary();
      return value !== primaryDark ? value : null;
    }, { what: 'the accent colour to change --primary' });
    ok(`--primary changed (${primaryBefore} → ${primaryDark} → ${primaryRed})`);
    await waitFor(
      async () => {
        const { body } = await apiGet(owner, '/auth/state');
        return body?.prefs?.design?.theme === 'dark' && typeof body.prefs.design.accentColor === 'string';
      },
      { what: 'the design to be saved with the account' },
    );
    ok('design is saved with the account');

    // ── Invitation and second account ─────────────────────────────────
    step('Admin invites a second person, who registers');
    await owner.goto(`${base}/settings/invites`);
    await owner.getByRole('button', { name: 'Einladung erstellen' }).click();
    const inviteField = owner.getByRole('textbox', { name: 'Einladungslink' });
    await inviteField.waitFor();
    const inviteUrl = await inviteField.inputValue();
    expect(/\/register\?invite=/.test(inviteUrl), `invitation link created (${inviteUrl.replace(/invite=.*/, 'invite=…')})`);

    const guest = await newPage('guest');
    await guest.goto(inviteUrl);
    await guest.getByText('Du wurdest eingeladen.', { exact: false }).waitFor();
    await guest.getByLabel('Name').fill(GUEST.name);
    await guest.getByLabel('E-Mail-Adresse').fill(GUEST.email);
    await guest.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
    await guest.getByRole('button', { name: 'Konto erstellen' }).click();
    await guest.waitForURL(`${base}/`);
    await guest.getByRole('heading', { name: 'Noch keine Sessions' }).waitFor();
    ok('second account registered and logged in');

    // ── Sharing for viewing ───────────────────────────────────────────
    step('Owner shares the session for viewing');
    await owner.goto(`${base}/s/${sessionId}`);
    await owner.locator('input[data-session-title-input]').waitFor();
    let dialog = await openShareDialog(owner);
    const search = dialog.getByRole('combobox', { name: 'Person hinzufügen' });
    await search.fill('Bea');
    await dialog.getByRole('option', { name: new RegExp(GUEST.name) }).waitFor();
    await search.press('ArrowDown');
    await search.press('Enter');
    await dialog.getByRole('button', { name: `Zugriff von ${GUEST.name}: Kann ansehen` }).waitFor();
    ok('shared with the second person (can view)');
    await closeDialog(owner, dialog);

    step('The second person sees the session read-only');
    await guest.reload();
    await guest.getByRole('link', { name: SESSION_TITLE }).click();
    await guest.waitForURL(`${base}/s/${sessionId}`);
    await guest.getByRole('heading', { level: 1, name: SESSION_TITLE }).waitFor();
    await guest.getByText('Nur ansehen.').waitFor();
    await guest.getByText(BLOCK_TITLE, { exact: true }).waitFor();
    expect((await guest.locator('input[data-session-title-input]').count()) === 0, 'no editable title');
    expect((await guest.locator('input[data-block-id]').count()) === 0, 'no editable block titles');
    expect((await guest.locator(DRAG_HANDLES).count()) === 0, 'nothing to drag');

    // ── Edit permission ───────────────────────────────────────────────
    step('Owner allows editing; the change reaches the owner');
    dialog = await openShareDialog(owner);
    await dialog.getByRole('button', { name: `Zugriff von ${GUEST.name}: Kann ansehen` }).click();
    await owner.getByRole('menuitemradio', { name: /Kann bearbeiten/ }).click();
    await dialog.getByRole('button', { name: `Zugriff von ${GUEST.name}: Kann bearbeiten` }).waitFor();
    ok('permission changed to "Kann bearbeiten"');
    await closeDialog(owner, dialog);

    await guest.reload();
    const guestBlock = guest.locator('input[data-block-id]').first();
    await guestBlock.waitFor();
    ok('the second person can edit now');
    await guestBlock.fill(EDITED_BLOCK_TITLE);
    await guestBlock.press('Enter');
    await waitFor(async () => (await sessionText(guest, sessionId)).includes(EDITED_BLOCK_TITLE), {
      what: 'the second person’s change to be saved',
    });
    ok('the change is saved');
    await waitFor(
      async () => (await owner.locator('input[data-block-id]').first().inputValue()) === EDITED_BLOCK_TITLE,
      { timeout: POLL_TIMEOUT_MS, interval: 500, what: 'the owner’s planner to show the change' },
    );
    ok('the owner’s planner shows the change without a reload');

    // ── Public link ───────────────────────────────────────────────────
    step('Public read link works without login');
    dialog = await openShareDialog(owner);
    await dialog.getByRole('switch', { name: 'Öffentlichen Lese-Link aktivieren' }).click();
    const publicField = dialog.getByRole('textbox', { name: 'Öffentlicher Lese-Link' });
    await publicField.waitFor();
    const publicUrl = await publicField.inputValue();
    expect(/\/p\/[A-Za-z0-9_-]+$/.test(publicUrl), 'public link enabled');
    await closeDialog(owner, dialog);

    const anonymous = await newPage('anonymous');
    await anonymous.goto(publicUrl);
    await anonymous.getByRole('heading', { level: 1, name: SESSION_TITLE }).waitFor();
    await anonymous.getByText('Öffentliche Ansicht.').waitFor();
    await anonymous.getByText(EDITED_BLOCK_TITLE, { exact: true }).waitFor();
    expect((await anonymous.locator('input[data-session-title-input], input[data-block-id]').count()) === 0, 'read-only for anonymous visitors');

    // ── Logout ────────────────────────────────────────────────────────
    step('Logout; protected routes lead to the login');
    await owner.goto(`${base}/`);
    await owner.getByRole('button', { name: `Kontomenü von ${OWNER.name}` }).click();
    await owner.getByRole('menuitem', { name: 'Abmelden' }).click();
    await owner.waitForURL(/\/login$/);
    ok('logged out');
    await owner.goto(`${base}/s/${sessionId}`);
    await owner.waitForURL(/\/login\?next=/);
    expect(new URL(owner.url()).searchParams.get('next') === `/s/${sessionId}`, 'a protected route redirects to /login?next=…');
    await owner.getByRole('heading', { name: 'Anmelden' }).waitFor();

    if (problems.length > 0) throw new SmokeFailure('Errors in the browser or the server (see above)');
    passed = true;
    console.log('\nE2E smoke test passed.');
    return 0;
  } catch (error) {
    console.error(`\n✗ ${error instanceof SmokeFailure ? error.message : error.stack || error}`);
    for (const { label, page } of pages) {
      const file = path.join(shotsDir, `${label}.png`);
      await page.screenshot({ path: file, fullPage: true }).catch(() => {});
      console.error(`  screenshot: ${file} (${page.url()})`);
    }
    if (php) console.error(`  PHP log: ${path.join(dataDir, 'php.log')}`);
    return 1;
  } finally {
    if (problems.length > 0) {
      console.error('\nProblems:');
      for (const problem of problems) console.error(`  - ${problem}`);
    }
    await browser.close();
    php?.kill();
    if (passed && process.env.E2E_KEEP !== '1') fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(error);
    process.exitCode = 1;
  },
);
