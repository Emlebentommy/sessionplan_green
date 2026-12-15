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
 * Flow: first-admin setup → empty overview → new session with two blocks
 * (Enter adds the second) and a title, saved and still there after a reload →
 * the default categories in the sidebar → a team with a person → a coloured
 * group, a block added into it through the hover edge → own fields (text and
 * files): text filled through the card's hover row, a PDF uploaded and
 * downloaded → dark mode and accent colour → profile picture (a generated PNG,
 * cropped in the browser) shown in the account menu → PT Sans as own font →
 * passkey added in Settings → Profil through a CDP virtual authenticator, then
 * log out and back in with the passkey (autofill, and the button "Mit Passkey
 * anmelden") → personal access token created in Settings → KI & MCP, used from
 * Node to create a session over MCP that appears in the overview, and to send
 * the plan made in the planner through get_session → update_session (the
 * validator accepts it and nothing changes) → OAuth from
 * Node (dynamic client registration, PKCE) through the real consent page, code
 * exchange, tools/list with the access token; the connection is disconnected
 * in the settings and the token is rejected → invitation → second account →
 * the admin sets the default font (branding), which the second person gets
 * while the owner keeps PT Sans → sharing for viewing (read-only, sees the
 * field values and the file, the owner's profile picture in the overview) →
 * edit permission → the second person's change reaches the owner by polling →
 * public read link without login (field values, file download, branding font,
 * no profile pictures) → Live Mode: start, "Weiter", +1/+5 on the countdown
 * without an "überschritten" message and without changing the plan, jump to a
 * block; the public link follows the jump and the stop with its next poll →
 * logout, protected routes go to /login.
 *
 * The app is opened at http://localhost:<port> (the PHP server listens on
 * 127.0.0.1): passkeys need a domain as relying party ID, browsers reject IP
 * addresses. In SP_ENV=development the server derives SP_PUBLIC_URL from the
 * Host header, so passkeys and MCP are on.
 *
 * Environment: E2E_PORT (default: a free port), E2E_HEADED=1 to watch,
 * E2E_KEEP=1 to keep the data directory and screenshots.
 *
 * E2E_BASE_URL runs the flow against an already running, EMPTY instance
 * instead (e.g. the Docker image: `docker run -p 8089:80 -e SP_SETUP_TOKEN=…
 * -e SP_PUBLIC_URL=http://localhost:8089`), with E2E_SETUP_TOKEN as its setup
 * token. Passkeys and MCP must be on there (SP_PUBLIC_URL = the URL the test
 * opens). It creates accounts and sessions, so never point it at a production
 * instance.
 */
'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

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
const SECOND_BLOCK_TITLE = 'Bericht des Vorstands';
const EDITED_BLOCK_TITLE = 'Begrüßung und Check-in';
/** Drag handles of timeline items (dnd-kit marks them as sortable). */
const DRAG_HANDLES = '[aria-roledescription="sortable"]';
/** Categories of a new session, in sidebar order (DEFAULT_BLOCK_TYPES / SP_DEFAULT_BLOCK_TYPES). */
const DEFAULT_CATEGORIES = ['Antrag', 'Wahl', 'Abstimmung', 'Einbringung', 'Gegenrede', 'Pause', 'Inszenierung', 'Anweisung'];
const PERSON_NAME = 'Karla Kommission';
const TEAM_NAME = 'Antragskommission';
const GROUP_TITLE = 'Antragsberatung';
const GROUP_BLOCKS = ['Antrag A1', 'Antrag A2'];
/** A preset group colour ("Farbe" submenu of the item menu). */
const GROUP_COLOR = { name: 'Smaragdgrün', value: '#059669' };
const TEXT_FIELD = 'Ansprechperson';
const TEXT_FIELD_VALUE = 'Vorstand';
const FILE_FIELD = 'Unterlagen';
/** A tiny but real PDF: the server checks the content type with finfo. */
const ATTACHMENT = {
  name: 'tagesordnung.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from(
    [
      '%PDF-1.4',
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj',
      'trailer << /Root 1 0 R >>',
      '%%EOF',
      '',
    ].join('\n'),
  ),
};
const PASSKEY_NAME = 'E2E-Laptop';
const TOKEN_NAME = 'E2E – Skript';
const MCP_SESSION_TITLE = 'Per MCP angelegt';
const OAUTH_CLIENT_NAME = 'E2E-KI-App';
const MCP_TOOLS = ['get_session_format', 'list_sessions', 'get_session', 'create_session', 'update_session', 'rename_session'];

/** A 320×240 PNG with a colour gradient, as a photo picked for the profile picture would be. */
const pngImage = (width = 320, height = 240) => {
  const chunk = (type, data = Buffer.alloc(0)) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) row.set([(x * 255) / width, (y * 255) / height, 160], 1 + x * 3);
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND'),
  ]);
};
const AVATAR = { name: 'portrait.png', mimeType: 'image/png', buffer: pngImage() };

/** Upload limits of the PHP server, as in Docker, api/.user.ini and `npm run dev:api`. */
const PHP_UPLOAD_INI = ['-d', 'upload_max_filesize=12M', '-d', 'post_max_size=16M', '-d', 'max_file_uploads=5'];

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

/** POST /api/mcp from Node, as an AI app sends it (Bearer token, no cookies). */
const mcpRequest = async (base, token, method, params) => {
  const res = await fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-11-25',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
  });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, wwwAuthenticate: res.headers.get('www-authenticate'), body };
};

/** A tool call over MCP; fails unless the tool succeeded. Returns structuredContent. */
const mcpTool = async (base, token, name, args) => {
  const res = await mcpRequest(base, token, 'tools/call', { name, arguments: args });
  if (res.status !== 200 || res.body?.result?.isError !== false) {
    throw new SmokeFailure(`MCP ${name} failed: HTTP ${res.status} ${JSON.stringify(res.body).slice(0, 300)}`);
  }
  return res.body.result.structuredContent;
};

/** Form POST from Node (OAuth token endpoint). */
const postForm = async (url, params) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

/**
 * The redirect target of an OAuth app on this machine (like Claude Code's
 * loopback listener): resolves with the query of the first /callback request.
 */
const startCallbackServer = async () => {
  let resolveQuery;
  const received = new Promise((resolve) => {
    resolveQuery = resolve;
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/callback') {
      res.writeHead(204).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="de"><head><link rel="icon" href="data:,"><title>Verbunden</title></head><body><p>Verbindung hergestellt.</p></body></html>');
    resolveQuery(url.searchParams);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { redirectUri: `http://127.0.0.1:${server.address().port}/callback`, received, close: () => server.close() };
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
    // Passkeys and MCP on, with the public URL taken from the Host header.
    SP_PUBLIC_URL: '',
    SP_WEBAUTHN_RP_ID: '',
    SP_PASSKEYS: '',
    SP_MCP_ENABLED: '',
    SP_OAUTH_DCR: '',
  };
  const log = fs.openSync(path.join(dataDir, 'php.log'), 'a');
  const php = spawn('php', [...PHP_UPLOAD_INI, '-S', `127.0.0.1:${port}`, '-t', DIST, ROUTER], { env, stdio: ['ignore', log, log] });
  php.on('error', (error) => {
    console.error(`Could not start PHP: ${error.message}`);
    process.exit(2);
  });
  // localhost, not 127.0.0.1: passkeys need a domain as relying party ID.
  const base = `http://localhost:${port}`;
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

  /** The stored plan (`session.data`), or null. */
  const sessionData = async (page, id) => {
    const { status, body } = await apiGet(page, `/sessions/${id}`);
    return status === 200 ? body.session.data : null;
  };

  /** All items of a plan (all days, at every depth). */
  const allItems = (data) => {
    const result = [];
    const walk = (items) => {
      for (const item of items ?? []) {
        result.push(item);
        walk(item.children);
      }
    };
    walk(data?.items);
    for (const day of data?.days ?? []) walk(day.items);
    return result;
  };
  const itemByTitle = (data, title) => allItems(data).find((item) => item.title === title);

  /** Waits until the stored plan passes `check` and returns that plan. */
  const waitForData = (page, id, check, what) =>
    waitFor(
      async () => {
        const data = await sessionData(page, id);
        return data && check(data) ? data : null;
      },
      { what },
    );

  /** Downloads a URL the way the browser's download does (cookies, no API headers). */
  const fetchFile = (page, url) =>
    page.evaluate(async (target) => {
      const res = await fetch(target, { credentials: 'same-origin', cache: 'no-store' });
      const bytes = new Uint8Array(await res.arrayBuffer());
      return {
        status: res.status,
        type: res.headers.get('content-type'),
        disposition: res.headers.get('content-disposition'),
        bytes: Array.from(bytes),
      };
    }, url);

  const expectAttachmentResponse = (res, label) => {
    expect(res.status === 200, `${label}: HTTP 200`);
    expect(res.type === ATTACHMENT.mimeType, `${label}: Content-Type ${res.type}`);
    expect(
      /^attachment;/.test(res.disposition ?? '') && res.disposition.includes(`filename*=UTF-8''${encodeURIComponent(ATTACHMENT.name)}`),
      `${label}: Content-Disposition ${res.disposition}`,
    );
    expect(Buffer.from(res.bytes).equals(ATTACHMENT.buffer), `${label}: the file is unchanged`);
  };

  /** "12:34" or "1:02:03" in seconds. */
  const parseCountdown = (text) => {
    const parts = text.trim().replace(/^\+/, '').split(':').map(Number);
    if (parts.length < 2 || parts.some((part) => !Number.isFinite(part))) return null;
    return parts.reduce((total, part) => total * 60 + part, 0);
  };

  /** Fails when a page shows the old Live Mode message "um X Minuten überschritten" (or any "überschritten"). */
  const expectNoOverrunMessage = async (page, label) => {
    const text = await page.locator('body').innerText();
    expect(!/überschritten/i.test(text), `${label}: no "überschritten" message`);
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
    // Enter adds a block below and moves the cursor there (after a short delay):
    // wait for it, or the next typing could land in the new block.
    const secondBlock = owner.locator('input[data-block-id]').nth(1);
    await waitFor(() => secondBlock.evaluate((el) => el === document.activeElement).catch(() => false), {
      what: 'Enter to add a block below and focus it',
    });
    ok('Enter adds a block below and puts the cursor there');
    await secondBlock.fill(SECOND_BLOCK_TITLE);
    const titleInput = owner.locator('input[data-session-title-input]');
    await titleInput.fill(SESSION_TITLE);
    await titleInput.press('Enter');
    await waitFor(
      async () => {
        const data = await sessionData(owner, sessionId);
        return (
          data?.workshop?.title === SESSION_TITLE &&
          JSON.stringify(data.items.map((item) => item.title)) === JSON.stringify([BLOCK_TITLE, SECOND_BLOCK_TITLE])
        );
      },
      { what: 'the session to be saved' },
    );
    ok('blocks and title are saved on the server');
    await owner.reload();
    await owner.locator('input[data-session-title-input]').waitFor();
    expect((await owner.locator('input[data-session-title-input]').inputValue()) === SESSION_TITLE, 'title is still there after a reload');
    expect((await owner.locator('input[data-block-id]').first().inputValue()) === BLOCK_TITLE, 'block is still there after a reload');
    expect((await owner.locator(DRAG_HANDLES).count()) > 0, 'the owner can drag blocks');

    // ── Default categories ────────────────────────────────────────────
    step('The sidebar offers the default categories of a new session');
    const sidebar = owner.locator('aside');
    // The sidebar starts collapsed to icons: the menu button expands it.
    if ((await sidebar.locator('.sidebar-panel').count()) === 0) {
      await owner.getByRole('button', { name: 'Menü öffnen', exact: true }).click();
    }
    const categoryPanel = sidebar.locator('.sidebar-panel').first();
    await categoryPanel.getByText(DEFAULT_CATEGORIES[0], { exact: true }).waitFor();
    const panelEntries = (await categoryPanel.locator('.sidebar-item > span.flex-1').allTextContents()).map((text) => text.trim());
    const shownCategories = panelEntries.slice(0, panelEntries.indexOf('Gruppe'));
    expect(
      JSON.stringify(shownCategories) === JSON.stringify(DEFAULT_CATEGORIES),
      `categories in the sidebar: ${shownCategories.join(', ')}`,
    );
    const createdData = await sessionData(owner, sessionId);
    expect(
      JSON.stringify(createdData.blockTypes.map((type) => type.name)) === JSON.stringify(DEFAULT_CATEGORIES),
      'the session stores the same categories',
    );

    // ── Teams ─────────────────────────────────────────────────────────
    step('Mitwirkende: a person, a team, and the person assigned to it');
    await sidebar.getByRole('button', { name: /^Mitwirkende/ }).click();
    await sidebar.getByRole('button', { name: 'Person hinzufügen', exact: true }).click();
    let entityForm = sidebar.getByRole('group', { name: 'Person hinzufügen', exact: true });
    await entityForm.getByRole('textbox').first().fill(PERSON_NAME);
    await entityForm.getByRole('textbox').first().press('Enter');
    await entityForm.waitFor({ state: 'detached' });
    await sidebar.getByRole('button', { name: 'Team hinzufügen', exact: true }).click();
    entityForm = sidebar.getByRole('group', { name: 'Team hinzufügen', exact: true });
    await entityForm.getByRole('textbox').first().fill(TEAM_NAME);
    await entityForm.getByRole('textbox').first().press('Enter');
    await entityForm.waitFor({ state: 'detached' });
    ok(`team "${TEAM_NAME}" created`);
    // The row actions lie over the end of the row: names keep their whole width.
    const personName = sidebar.locator('.sidebar-item', { hasText: PERSON_NAME }).getByText(PERSON_NAME, { exact: true });
    expect(
      await personName.evaluate((el) => el.scrollWidth <= el.clientWidth),
      `the name "${PERSON_NAME}" is not cut off by the row actions`,
    );
    await sidebar.locator('.sidebar-item', { hasText: PERSON_NAME }).hover();
    await sidebar.locator('.sidebar-item', { hasText: PERSON_NAME }).getByRole('button', { name: `„${PERSON_NAME}“ bearbeiten`, exact: true }).click();
    entityForm = sidebar.getByRole('group', { name: 'Person bearbeiten', exact: true });
    await entityForm.getByRole('combobox').click();
    await owner.getByRole('option', { name: TEAM_NAME, exact: true }).click();
    await entityForm.getByRole('button', { name: 'Speichern', exact: true }).click();
    await entityForm.waitFor({ state: 'detached' });
    await sidebar.getByRole('group', { name: TEAM_NAME, exact: true }).getByText(PERSON_NAME, { exact: true }).waitFor();
    ok('the person is listed under the team');
    await waitForData(
      owner,
      sessionId,
      (data) => {
        const team = (data.teams ?? []).find((entry) => entry.name === TEAM_NAME);
        return !!team && data.persons.some((person) => person.name === PERSON_NAME && person.teamId === team.id);
      },
      'the team and its member to be saved',
    );
    ok('team and assignment are saved');

    // ── Group colour and adding into a group ──────────────────────────
    step('A coloured group; a block added into it through the hover edge');
    await sidebar.getByRole('button', { name: 'Gruppe', exact: true }).click();
    const group = owner.locator('.group-container').first();
    await group.waitFor();
    await group.locator('.group-title-area input[data-block-id]').fill(GROUP_TITLE);
    await group.locator('.group-children-area').getByRole('button', { name: 'Block hinzufügen', exact: true }).click();
    const focusedTitle = owner.locator('input[data-block-id]:focus');
    await focusedTitle.waitFor();
    await focusedTitle.fill(GROUP_BLOCKS[0]);
    await waitForData(
      owner,
      sessionId,
      (data) => itemByTitle(data, GROUP_TITLE)?.children?.some((child) => child.title === GROUP_BLOCKS[0]),
      'the group and its first block to be saved',
    );
    ok('group with its first block saved');
    await group.locator('.group-title-area').getByRole('button', { name: 'Aktionen' }).click();
    await owner.getByRole('menuitem', { name: 'Farbe' }).click();
    await owner.getByRole('menuitemradio', { name: GROUP_COLOR.name }).click();
    await waitFor(async () => (await group.getAttribute('data-container-color')) === 'group', { what: 'the group to take its colour' });
    expect(((await group.getAttribute('style')) ?? '').includes('--cc-l:'), 'the group is drawn in its own colour');
    await waitForData(
      owner,
      sessionId,
      (data) => itemByTitle(data, GROUP_TITLE)?.color?.toLowerCase() === GROUP_COLOR.value.toLowerCase(),
      'the group colour to be saved',
    );
    ok(`group colour ${GROUP_COLOR.value} saved`);
    await group.locator('.group-title-area').hover();
    const addEdge = group.getByRole('button', { name: `Block in „${GROUP_TITLE}“ hinzufügen`, exact: true });
    await waitFor(async () => Number(await addEdge.evaluate((el) => getComputedStyle(el).opacity)) === 1, {
      what: 'the "+ Block" edge to appear on hover',
    });
    ok('hovering the group reveals "+ Block"');
    await addEdge.click();
    await focusedTitle.waitFor();
    await focusedTitle.fill(GROUP_BLOCKS[1]);
    await waitForData(
      owner,
      sessionId,
      (data) => JSON.stringify(itemByTitle(data, GROUP_TITLE)?.children?.map((child) => child.title)) === JSON.stringify(GROUP_BLOCKS),
      'the second block to be saved in the group',
    );
    ok(`the group holds ${GROUP_BLOCKS.join(', ')}`);

    // ── Own fields and attachments ────────────────────────────────────
    step('Own fields: text filled through the hover row, a file uploaded and downloaded');
    await sidebar.getByRole('button', { name: /^Felder/ }).click();
    const addFieldButton = sidebar.getByRole('button', { name: 'Feld hinzufügen', exact: true });
    await addFieldButton.click();
    let fieldForm = sidebar.getByRole('group', { name: 'Feld hinzufügen', exact: true });
    await fieldForm.getByRole('textbox', { name: 'Name des Feldes' }).fill(TEXT_FIELD);
    await fieldForm.getByRole('textbox', { name: 'Name des Feldes' }).press('Enter');
    await fieldForm.waitFor({ state: 'detached' });
    await addFieldButton.click();
    fieldForm = sidebar.getByRole('group', { name: 'Feld hinzufügen', exact: true });
    await fieldForm.getByRole('textbox', { name: 'Name des Feldes' }).fill(FILE_FIELD);
    await fieldForm.getByText('Dateien', { exact: true }).click();
    expect(await fieldForm.getByRole('radio', { name: 'Dateien' }).isChecked(), 'file fields can be created (uploads are on)');
    await fieldForm.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
    await fieldForm.waitFor({ state: 'detached' });
    const fieldData = await waitForData(
      owner,
      sessionId,
      (data) => (data.fields ?? []).length === 2,
      'both fields to be saved',
    );
    const textField = fieldData.fields.find((field) => field.name === TEXT_FIELD);
    const fileField = fieldData.fields.find((field) => field.name === FILE_FIELD);
    expect(textField?.type === 'text' && fileField?.type === 'file', 'fields saved: a text field and a file field');

    const blockId = itemByTitle(fieldData, BLOCK_TITLE).id;
    const blockCard = owner.locator(`[data-item-id="${blockId}"]`);
    await blockCard.hover();
    const textSlot = blockCard.locator(`[data-field-slot="${textField.id}"]`);
    await waitFor(async () => Number(await textSlot.evaluate((el) => getComputedStyle(el.parentElement).opacity)) > 0.9, {
      what: 'the empty-field row to appear on hover',
    });
    ok('hovering the block reveals its empty fields');
    await textSlot.click();
    const textEditor = blockCard.getByRole('textbox', { name: TEXT_FIELD });
    await waitFor(() => textEditor.evaluate((el) => el === document.activeElement), { what: 'the cursor in the new field' });
    await owner.keyboard.type(TEXT_FIELD_VALUE);
    await owner.keyboard.press('Tab');
    await waitForData(
      owner,
      sessionId,
      (data) => itemByTitle(data, BLOCK_TITLE)?.fieldValues?.[textField.id] === TEXT_FIELD_VALUE,
      'the field value to be saved',
    );
    ok(`"${TEXT_FIELD}" = "${TEXT_FIELD_VALUE}" saved`);

    await blockCard.hover();
    const [fileChooser] = await Promise.all([
      owner.waitForEvent('filechooser'),
      blockCard.locator(`[data-field-slot="${fileField.id}"]`).click(),
    ]);
    await fileChooser.setFiles(ATTACHMENT);
    const fileChip = (page) => page.getByRole('link', { name: new RegExp(`^„${ATTACHMENT.name.replace('.', '\\.')}“ herunterladen`) });
    await fileChip(owner).waitFor();
    const uploadData = await waitForData(
      owner,
      sessionId,
      (data) => (itemByTitle(data, BLOCK_TITLE)?.fieldValues?.[fileField.id] ?? []).length === 1,
      'the attachment reference to be saved',
    );
    const [attachment] = itemByTitle(uploadData, BLOCK_TITLE).fieldValues[fileField.id];
    expect(
      attachment.name === ATTACHMENT.name && attachment.mime === ATTACHMENT.mimeType && attachment.size === ATTACHMENT.buffer.length,
      `uploaded: ${attachment.name}, ${attachment.mime}, ${attachment.size} bytes`,
    );
    const [download] = await Promise.all([owner.waitForEvent('download'), fileChip(owner).click()]);
    expect(download.suggestedFilename() === ATTACHMENT.name, `the chip downloads "${download.suggestedFilename()}"`);
    const downloadPath = await download.path();
    expect(!!downloadPath && fs.readFileSync(downloadPath).equals(ATTACHMENT.buffer), 'the downloaded file is the uploaded one');
    const ownerFileUrl = await fileChip(owner).getAttribute('href');
    expectAttachmentResponse(await fetchFile(owner, ownerFileUrl), 'owner download');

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

    const ownerState = (await apiGet(owner, '/auth/state')).body;
    const ownerId = ownerState.user.id;
    if (!ownerState.passkeys?.enabled || !ownerState.mcp?.enabled) {
      throw new SmokeFailure(
        `passkeys (${ownerState.passkeys?.enabled}) and MCP (${ownerState.mcp?.enabled}) must be on: set SP_PUBLIC_URL to ${base}`,
      );
    }

    // ── Profile picture ───────────────────────────────────────────────
    step('Profile picture: upload in Settings → Profil, shown in the account menu');
    await owner.goto(`${base}/settings/profile`);
    await owner.getByRole('heading', { name: 'Profilbild', exact: true }).waitFor();
    const [avatarChooser] = await Promise.all([
      owner.waitForEvent('filechooser'),
      owner.getByRole('button', { name: 'Bild auswählen …', exact: true }).click(),
    ]);
    await avatarChooser.setFiles(AVATAR);
    const cropDialog = owner.getByRole('dialog', { name: 'Bildausschnitt wählen' });
    await cropDialog.waitFor();
    ok('the crop dialog opens');
    await cropDialog.getByRole('button', { name: 'Übernehmen', exact: true }).click();
    await cropDialog.waitFor({ state: 'detached' });
    await owner.locator('[data-sonner-toast]', { hasText: 'Profilbild gespeichert.' }).waitFor();
    const avatarUrl = await waitFor(
      async () => {
        const { body } = await apiGet(owner, '/auth/state');
        return body?.user?.avatarUrl ?? null;
      },
      { what: 'the profile picture to be saved' },
    );
    expect(new RegExp(`^/api/users/${ownerId}/avatar\\?v=[0-9a-f]{16}$`).test(avatarUrl), `avatarUrl ${avatarUrl}`);
    const avatarFile = await fetchFile(owner, avatarUrl);
    expect(
      avatarFile.status === 200 && ['image/webp', 'image/png'].includes(avatarFile.type),
      `the picture is re-encoded in the browser (${avatarFile.type}, ${avatarFile.bytes.length} bytes)`,
    );
    const accountButton = owner.getByRole('button', { name: `Kontomenü von ${OWNER.name}` });
    const menuAvatar = accountButton.locator('[data-avatar="image"] img');
    await menuAvatar.waitFor();
    await waitFor(() => menuAvatar.evaluate((img) => img.complete && img.naturalWidth > 0), { what: 'the account menu picture to load' });
    expect((await menuAvatar.getAttribute('src')) === avatarUrl, 'the account menu shows the profile picture');

    // ── Own font: PT Sans ─────────────────────────────────────────────
    step('Settings → Darstellung: PT Sans as own font');
    await owner.goto(`${base}/settings/design`);
    await owner.getByRole('radiogroup', { name: 'Schrift', exact: true }).getByRole('radio', { name: /^PT Sans/ }).click();
    const bodyFont = (page) => page.evaluate(() => getComputedStyle(document.body).fontFamily);
    await waitFor(async () => /^"?PT Sans"?,/.test(await bodyFont(owner)), { what: 'the body to use PT Sans' });
    ok(`body font-family: ${await bodyFont(owner)}`);
    const ptSansLoaded = (page) =>
      page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].some((face) => face.family.replace(/["']/g, '') === 'PT Sans' && face.status === 'loaded');
      });
    await waitFor(() => ptSansLoaded(owner), { what: 'the PT Sans font file to load' });
    ok('the PT Sans font file is loaded (served from /assets, allowed by the CSP)');
    await waitFor(
      async () => (await apiGet(owner, '/auth/state')).body?.prefs?.design?.fontFamily === 'ptsans',
      { what: 'the font to be saved with the account' },
    );
    ok('the font is saved with the account');

    // ── Passkey ───────────────────────────────────────────────────────
    step('Passkey: added in Settings → Profil, then log out and back in with it');
    // A virtual platform authenticator (like Touch ID / Windows Hello) with
    // user verification, attached to the owner's page.
    const cdp = await owner.context().newCDPSession(owner);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    await owner.goto(`${base}/settings/profile`);
    await owner.getByRole('button', { name: 'Passkey hinzufügen', exact: true }).click();
    const passkeyDialog = owner.getByRole('dialog', { name: 'Passkey hinzufügen' });
    await passkeyDialog.getByLabel('Name (optional)').fill(PASSKEY_NAME);
    await passkeyDialog.getByRole('button', { name: 'Weiter', exact: true }).click();
    await passkeyDialog.waitFor({ state: 'detached' });
    await owner.getByRole('list', { name: 'Deine Passkeys' }).getByText(PASSKEY_NAME, { exact: true }).waitFor();
    ok(`passkey "${PASSKEY_NAME}" is listed`);
    const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    expect(
      credentials.length === 1 && credentials[0].isResidentCredential && credentials[0].rpId === new URL(base).hostname,
      `the authenticator holds a discoverable credential for ${credentials[0]?.rpId}`,
    );
    const passkeysBefore = (await apiGet(owner, '/me/passkeys')).body.passkeys;
    expect(passkeysBefore.length === 1 && passkeysBefore[0].lastUsedAt === null, 'the server stores the passkey (not used yet)');

    const logout = async () => {
      await owner.getByRole('button', { name: `Kontomenü von ${OWNER.name}` }).click();
      await owner.getByRole('menuitem', { name: 'Abmelden' }).click();
      await owner.waitForURL(/\/login$/);
    };
    // Autofill (conditional mediation): the login page asks quietly in the
    // background; the virtual authenticator answers at once.
    await owner.goto(`${base}/`);
    const autofillLogin = owner.waitForResponse((res) => new URL(res.url()).pathname === '/api/auth/passkey/login');
    await logout();
    ok('logged out');
    expect(
      (await owner.getByLabel('E-Mail-Adresse').getAttribute('autocomplete')) === 'username webauthn',
      'the e-mail field offers passkeys in the autofill',
    );
    expect((await autofillLogin).status() === 200, 'autofill: the passkey login is accepted');
    await owner.waitForURL(`${base}/`);
    await accountButton.waitFor();
    ok('autofill: logged in again with the passkey');

    // The button: Chromium's virtual authenticator would answer the pending
    // autofill request at once, so this part runs with autofill switched off
    // (as in browsers without passkey autofill) and the presence check paused
    // until the page has loaded.
    await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: false });
    await owner.context().addInitScript(() => {
      const PKC = window.PublicKeyCredential;
      if (!PKC) return;
      PKC.isConditionalMediationAvailable = async () => false;
      if (typeof PKC.getClientCapabilities === 'function') {
        const original = PKC.getClientCapabilities.bind(PKC);
        PKC.getClientCapabilities = async () => ({ ...(await original()), conditionalGet: false });
      }
    });
    await logout();
    await owner.goto(`${base}/login`);
    await cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: true });
    await owner.getByRole('heading', { name: 'Anmelden' }).waitFor();
    const passkeyButton = owner.getByRole('button', { name: 'Mit Passkey anmelden', exact: true });
    await passkeyButton.click();
    await owner.waitForURL(`${base}/`);
    await accountButton.waitFor();
    ok('"Mit Passkey anmelden": logged in with the passkey');
    const passkeysAfter = (await apiGet(owner, '/me/passkeys')).body.passkeys;
    expect(passkeysAfter[0]?.lastUsedAt !== null, 'the passkey shows when it was last used');
    // The rest of the flow logs out and stays out: remove the authenticator.
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
    await cdp.send('WebAuthn.disable');

    // ── Personal access token and MCP ─────────────────────────────────
    step('Settings → KI & MCP: personal access token; a session created over MCP appears in the overview');
    await owner.goto(`${base}/settings/ai`);
    const serverUrl = await owner.getByLabel('Server-Adresse (MCP)').inputValue();
    expect(serverUrl === `${base}/api/mcp`, `server address ${serverUrl}`);
    await owner.getByRole('button', { name: 'Token erstellen', exact: true }).click();
    const tokenDialog = owner.getByRole('dialog', { name: 'Persönliches Zugriffstoken erstellen' });
    await tokenDialog.getByLabel('Name', { exact: true }).fill(TOKEN_NAME);
    await tokenDialog.getByRole('radio', { name: /^Lesen & bearbeiten/ }).click();
    await tokenDialog.getByRole('button', { name: 'Token erstellen', exact: true }).click();
    const createdDialog = owner.getByRole('dialog', { name: 'Token erstellt', exact: true });
    const pat = await createdDialog.getByLabel('Dein Token').inputValue();
    expect(/^sp_pat_[A-Za-z0-9_-]{43}$/.test(pat), 'the token is shown once');
    expect(
      (await createdDialog.getByLabel('Befehl für Claude Code').inputValue()).includes(`Authorization: Bearer ${pat}`),
      'with a ready-to-use command for Claude Code',
    );
    await createdDialog.getByRole('button', { name: 'Fertig', exact: true }).click();
    await createdDialog.waitFor({ state: 'detached' });
    await owner.getByRole('list', { name: 'Persönliche Zugriffstoken' }).getByText(TOKEN_NAME, { exact: true }).waitFor();
    ok('the token is listed (without its secret)');

    const initialize = await mcpRequest(base, pat, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'e2e-smoke', version: '1.0.0' },
    });
    expect(
      initialize.status === 200 && initialize.body?.result?.serverInfo?.name === 'sessionplan',
      `MCP initialize: protocol ${initialize.body?.result?.protocolVersion}`,
    );
    const created = await mcpTool(base, pat, 'create_session', {
      data: {
        workshop: { title: MCP_SESSION_TITLE },
        items: [
          { type: 'block', title: 'Ankommen', duration: 15 },
          { type: 'block', title: 'Arbeitsphase', duration: 45 },
        ],
      },
    });
    expect(created.url === `${base}/s/${created.sessionId}` && created.itemCount === 2, `create_session over MCP: ${created.url}`);
    await owner.goto(`${base}/`);
    await owner.getByRole('link', { name: MCP_SESSION_TITLE }).waitFor();
    ok(`"${MCP_SESSION_TITLE}" appears in the overview`);
    const mcpData = await sessionData(owner, created.sessionId);
    expect(
      JSON.stringify(mcpData.items.map((item) => item.title)) === JSON.stringify(['Ankommen', 'Arbeitsphase']) && mcpData.blockTypes.length > 0,
      'the planner gets the plan with its blocks and the default categories',
    );
    // The planner's own output (team, fields with a file, a coloured group)
    // passes the MCP validator: get_session → update_session keeps it as it is.
    const plannerPlan = await mcpTool(base, pat, 'get_session', { session: `${base}/s/${sessionId}` });
    const roundTrip = await mcpTool(base, pat, 'update_session', {
      sessionId,
      baseVersion: plannerPlan.version,
      data: plannerPlan.data,
    });
    expect(
      roundTrip.version === plannerPlan.version + 1 && roundTrip.warnings.length === 0,
      `update_session accepts the plan made in the planner (version ${plannerPlan.version} → ${roundTrip.version})`,
    );
    const withoutTimestamp = (data) => JSON.stringify({ ...data, workshop: { ...data.workshop, lastModified: null } });
    const storedAfterRoundTrip = await sessionData(owner, sessionId);
    expect(withoutTimestamp(storedAfterRoundTrip) === withoutTimestamp(plannerPlan.data), 'and stores it unchanged');

    // ── OAuth ─────────────────────────────────────────────────────────
    step('OAuth: an app registers, the person allows it on the consent page, the app uses MCP; disconnecting revokes it');
    const protectedResource = await (await fetch(`${base}/.well-known/oauth-protected-resource/api/mcp`)).json();
    expect(
      protectedResource.resource === `${base}/api/mcp` && protectedResource.authorization_servers[0] === base,
      'protected resource metadata under /.well-known',
    );
    const authServer = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
    expect(authServer.issuer === base && authServer.authorization_endpoint === `${base}/oauth/authorize`, 'authorization server metadata');
    const callback = await startCallbackServer();
    try {
      const registration = await fetch(authServer.registration_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_name: OAUTH_CLIENT_NAME, redirect_uris: [callback.redirectUri], application_type: 'native' }),
      });
      const client = await registration.json();
      expect(registration.status === 201 && /^dcr_/.test(client.client_id), `client registered (${client.client_id})`);
      const verifier = crypto.randomBytes(32).toString('base64url');
      const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
      const state = crypto.randomBytes(16).toString('base64url');
      const authorizeUrl = new URL(authServer.authorization_endpoint);
      authorizeUrl.search = new URLSearchParams({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: callback.redirectUri,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        scope: 'sessions:read sessions:write',
        resource: protectedResource.resource,
      }).toString();

      await owner.goto(authorizeUrl.href);
      await owner.getByRole('heading', { name: 'Zugriff auf Sessionplan erlauben?' }).waitFor();
      await owner.getByText(OAUTH_CLIENT_NAME, { exact: true }).first().waitFor();
      await owner.getByText('Nicht verifiziert', { exact: true }).first().waitFor();
      ok('the consent page names the app, marked as not verified');
      await owner.getByText(`Angemeldet als ${OWNER.name} (${OWNER.email})`).waitFor();
      ok('and says who is logged in');
      await owner.getByRole('button', { name: 'Erlauben', exact: true }).click();
      const redirect = await callback.received;
      await owner.waitForURL((url) => url.href.startsWith(callback.redirectUri));
      expect(redirect.get('state') === state && redirect.get('iss') === base, 'the app gets its state back and the issuer (iss)');
      const code = redirect.get('code');
      expect(/^sp_ac_/.test(code ?? ''), 'and an authorization code');

      const exchange = await postForm(authServer.token_endpoint, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: callback.redirectUri,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: protectedResource.resource,
      });
      expect(
        exchange.status === 200 && /^sp_at_/.test(exchange.body?.access_token ?? '') && exchange.body.scope === 'sessions:read sessions:write',
        'code exchanged with the PKCE verifier for an access token',
      );
      const accessToken = exchange.body.access_token;
      const tools = await mcpRequest(base, accessToken, 'tools/list');
      expect(
        tools.status === 200 && JSON.stringify(tools.body.result.tools.map((tool) => tool.name)) === JSON.stringify(MCP_TOOLS),
        `tools/list with the access token: ${tools.body?.result?.tools?.length} tools`,
      );

      await owner.goto(`${base}/settings/ai`);
      const connections = owner.getByRole('list', { name: 'Verbundene Apps' });
      await connections.getByText(OAUTH_CLIENT_NAME, { exact: true }).waitFor();
      ok('the app is listed under "Verbundene Apps"');
      await connections.getByRole('button', { name: `„${OAUTH_CLIENT_NAME}“ trennen`, exact: true }).click();
      const confirmDisconnect = owner.getByRole('alertdialog');
      await confirmDisconnect.getByRole('button', { name: 'Trennen', exact: true }).click();
      await confirmDisconnect.waitFor({ state: 'detached' });
      await owner.getByText('Noch keine App verbunden.').waitFor();
      ok('disconnected');
      const rejected = await mcpRequest(base, accessToken, 'tools/list');
      expect(
        rejected.status === 401 && /error="invalid_token"/.test(rejected.wwwAuthenticate ?? ''),
        'the access token is rejected (401 invalid_token)',
      );
      const refresh = await postForm(authServer.token_endpoint, {
        grant_type: 'refresh_token',
        refresh_token: exchange.body.refresh_token,
        client_id: client.client_id,
      });
      expect(refresh.status === 400 && refresh.body?.error === 'invalid_grant', 'and so is the refresh token');
      // Last: a replayed code is refused, and would revoke the connection it created.
      const replay = await postForm(authServer.token_endpoint, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: callback.redirectUri,
        client_id: client.client_id,
        code_verifier: verifier,
      });
      expect(replay.status === 400 && replay.body?.error === 'invalid_grant', 'the authorization code works only once');
    } finally {
      callback.close();
    }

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

    // ── Default font (branding) ───────────────────────────────────────
    step('Admin sets the default font (Branding); it applies to everyone without an own font');
    expect(/^"?Archivo"?,/.test(await bodyFont(guest)), `the second person starts with the built-in font (${await bodyFont(guest)})`);
    await owner.goto(`${base}/settings/branding`);
    await owner.getByRole('radiogroup', { name: 'Standardschrift', exact: true }).getByRole('radio', { name: /^Systemschrift/ }).click();
    await owner.getByRole('button', { name: 'Speichern', exact: true }).click();
    await waitFor(async () => (await apiGet(owner, '/auth/state')).body?.branding?.fontFamily === 'system', {
      what: 'the default font to be saved',
    });
    ok('default font "Systemschrift" saved');
    await guest.reload();
    await waitFor(async () => /^system-ui,/.test(await bodyFont(guest)), { what: 'the second person to get the default font' });
    ok(`the second person gets it: ${await bodyFont(guest)}`);
    await owner.reload();
    await owner.getByRole('radiogroup', { name: 'Standardschrift', exact: true }).waitFor();
    expect(/^"?PT Sans"?,/.test(await bodyFont(owner)), 'the owner keeps the own choice PT Sans');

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
    const ownerAvatar = guest.locator(`img[src="${avatarUrl}"]`).first();
    await ownerAvatar.waitFor();
    await waitFor(() => ownerAvatar.evaluate((img) => img.complete && img.naturalWidth > 0), {
      what: 'the owner’s picture in the overview',
    });
    ok('the overview shows the owner’s profile picture next to the shared session');
    await guest.getByRole('link', { name: SESSION_TITLE }).click();
    await guest.waitForURL(`${base}/s/${sessionId}`);
    await guest.getByRole('heading', { level: 1, name: SESSION_TITLE }).waitFor();
    await guest.getByText('Nur ansehen.').waitFor();
    await guest.getByText(BLOCK_TITLE, { exact: true }).waitFor();
    expect((await guest.locator('input[data-session-title-input]').count()) === 0, 'no editable title');
    expect((await guest.locator('input[data-block-id]').count()) === 0, 'no editable block titles');
    expect((await guest.locator(DRAG_HANDLES).count()) === 0, 'nothing to drag');
    await guest.getByText(TEXT_FIELD_VALUE, { exact: true }).waitFor();
    ok(`the field value "${TEXT_FIELD_VALUE}" is shown`);
    expect((await guest.locator('[data-field-slots]').count()) === 0, 'no empty fields to fill in');
    expect((await guest.locator('.group-container[data-container-color="group"]').count()) === 1, 'the group has its colour');
    await fileChip(guest).waitFor();
    expectAttachmentResponse(await fetchFile(guest, await fileChip(guest).getAttribute('href')), 'download with view permission');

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
    // Blur rather than Enter: Enter would add an empty block below.
    await guestBlock.blur();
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
    /** Browser start times (epoch ms) of the public viewer's polls (`/version`, `/live`). */
    const publicPolls = [];
    anonymous.on('requestfinished', (request) => {
      if (/^\/api\/public\/[^/]+\/(version|live)$/.test(new URL(request.url()).pathname)) publicPolls.push(request.timing().startTime);
    });
    await anonymous.goto(publicUrl);
    await anonymous.getByRole('heading', { level: 1, name: SESSION_TITLE }).waitFor();
    await anonymous.getByText('Öffentliche Ansicht.').waitFor();
    await anonymous.getByText(EDITED_BLOCK_TITLE, { exact: true }).waitFor();
    expect((await anonymous.locator('input[data-session-title-input], input[data-block-id]').count()) === 0, 'read-only for anonymous visitors');
    await anonymous.getByText(TEXT_FIELD_VALUE, { exact: true }).waitFor();
    ok(`the field value "${TEXT_FIELD_VALUE}" is shown`);
    expect((await anonymous.locator('img[src*="/avatar"], [data-avatar="image"]').count()) === 0, 'no profile pictures on the public link');
    expect(/^system-ui,/.test(await bodyFont(anonymous)), 'the public link uses the default font of the branding');
    const publicFileUrl = await fileChip(anonymous).getAttribute('href');
    expect(publicFileUrl.startsWith('/api/public/'), `the file is linked through the public link (${publicFileUrl.replace(/public\/[^/]+/, 'public/…')})`);
    expectAttachmentResponse(await fetchFile(anonymous, publicFileUrl), 'public download');

    // ── Live Mode ─────────────────────────────────────────────────────
    step('Live Mode: start, "Weiter", +1/+5, jump; the public link follows');
    const livePlan = await sessionData(owner, sessionId);
    const jumpTarget = itemByTitle(livePlan, GROUP_BLOCKS[1]);
    // "Weiter" leads to the second top-level item (a group: its first block).
    const firstStepTitle = (item) => (item.type === 'group' && item.children?.length ? firstStepTitle(item.children[0]) : item.title);
    const secondStepTitle = firstStepTitle(livePlan.items[1]);
    expect(secondStepTitle === SECOND_BLOCK_TITLE, `the second step is "${secondStepTitle}"`);
    const durationsOf = (data) => JSON.stringify(allItems(data).map((item) => [item.id, item.duration]));
    /**
     * Waits for the owner's live write (PUT …/live) whose state passes `check`;
     * resolves with the time the server's answer arrived (browser clock, epoch ms).
     */
    const liveWrite = async (page, check) => {
      const response = await page.waitForResponse(
        (res) =>
          res.request().method() === 'PUT' &&
          /^\/api\/sessions\/[^/]+\/live$/.test(new URL(res.url()).pathname) &&
          check(res.request().postDataJSON()?.state),
      );
      await response.finished();
      if (response.status() !== 200) throw new SmokeFailure(`live write answered HTTP ${response.status()}`);
      const timing = response.request().timing();
      return timing.startTime + timing.responseEnd;
    };
    /** The public viewer showed a live change with the first poll it started after the change was saved. */
    const expectWithinOnePoll = (savedAt, label) => {
      const polls = publicPolls.filter((startedAt) => startedAt >= savedAt);
      const seconds = ((polls[0] ?? Date.now()) - savedAt) / 1000;
      expect(polls.length <= 1, `${label} with the next poll (${seconds.toFixed(1)} s after the change was saved)`);
    };
    await owner.getByRole('button', { name: 'Live-Modus starten', exact: true }).click();
    const liveBar = owner.locator('[data-live-bar]');
    await liveBar.waitFor();
    const liveTitle = (page) => page.locator('[data-live-bar] [data-live-title]').innerText().catch(() => '');
    await waitFor(async () => (await liveTitle(owner)).includes(EDITED_BLOCK_TITLE), { what: 'the first block to run' });
    ok(`running: ${await liveTitle(owner)}`);
    await liveBar.getByRole('button', { name: 'Weiter', exact: true }).click();
    await waitFor(async () => (await liveTitle(owner)).includes(secondStepTitle), { what: '"Weiter" to move to the next block' });
    ok(`"Weiter": ${await liveTitle(owner)}`);
    const countdown = liveBar.locator('[data-live-countdown] [role="timer"]');
    const secondsLeft = async () => parseCountdown(await countdown.innerText());
    const beforeExtend = await secondsLeft();
    expect(beforeExtend !== null && beforeExtend > 0, `countdown shows ${await countdown.innerText()}`);
    await liveBar.getByRole('button', { name: '1 Minute länger', exact: true }).click();
    const afterOne = await waitFor(
      async () => {
        const left = await secondsLeft();
        return left !== null && left >= beforeExtend + 50 && left <= beforeExtend + 61 ? left : null;
      },
      { what: '+1 to add a minute to the countdown' },
    );
    ok(`+1: ${beforeExtend} s → ${afterOne} s left`);
    await liveBar.getByRole('button', { name: '5 Minuten länger', exact: true }).click();
    const afterFive = await waitFor(
      async () => {
        const left = await secondsLeft();
        return left !== null && left >= afterOne + 290 && left <= afterOne + 301 ? left : null;
      },
      { what: '+5 to add five minutes to the countdown' },
    );
    ok(`+5: ${afterOne} s → ${afterFive} s left`);
    await expectNoOverrunMessage(owner, 'owner');
    expect(
      durationsOf(await sessionData(owner, sessionId)) === durationsOf(livePlan),
      'extending in Live Mode leaves the plan unchanged',
    );

    const jumpCard = owner.locator(`[data-item-id="${jumpTarget.id}"]`);
    await jumpCard.hover();
    const jumpWrite = liveWrite(owner, (state) => state?.anchor?.stepId === jumpTarget.id);
    await jumpCard.getByRole('button', { name: `Jetzt bei „${GROUP_BLOCKS[1]}“ weitermachen`, exact: true }).click();
    await waitFor(async () => (await liveTitle(owner)).includes(GROUP_BLOCKS[1]), { what: 'the jump to the block' });
    // Cards carry the status twice (time column and phone row); one is visible at a time.
    await owner.locator(`[data-live-card-status="${jumpTarget.id}"] [data-live-now]:visible`).waitFor();
    ok(`jumped: ${await liveTitle(owner)}`);
    const jumpSavedAt = await jumpWrite;
    await waitFor(async () => (await liveTitle(anonymous)).includes(GROUP_BLOCKS[1]), {
      timeout: POLL_TIMEOUT_MS,
      interval: 100,
      what: 'the public link to follow the jump',
    });
    expectWithinOnePoll(jumpSavedAt, 'the public link follows the jump');
    await anonymous.locator(`[data-live-card-status="${jumpTarget.id}"] [data-live-now]:visible`).waitFor();
    ok(`the public link shows "Jetzt" on ${GROUP_BLOCKS[1]}`);
    expect((await anonymous.locator('[data-live-bar]').getByRole('button', { name: 'Weiter', exact: true }).count()) === 0, 'the public link cannot control the run');
    await expectNoOverrunMessage(anonymous, 'public link');

    const stopWrite = liveWrite(owner, (state) => typeof state?.endedAt === 'number');
    // A shared run: the stop says that it ends Live Mode for everyone, and offers Undo.
    await liveBar.getByRole('button', { name: 'Live-Modus für alle beenden', exact: true }).click();
    await liveBar.waitFor({ state: 'detached' });
    ok('stopped on the owner’s device');
    const stopToast = owner.locator('[data-sonner-toast]', { hasText: 'Live-Modus für alle beendet' });
    await stopToast.getByRole('button', { name: 'Rückgängig', exact: true }).waitFor();
    expect((await stopToast.getAttribute('data-y-position')) === 'bottom', 'the stop offers Undo in a toast at the bottom (not over the live bar)');
    const stopSavedAt = await stopWrite;
    await anonymous.locator('[data-live-bar]').waitFor({ state: 'detached', timeout: POLL_TIMEOUT_MS });
    expectWithinOnePoll(stopSavedAt, 'the public link no longer shows Live Mode');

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
