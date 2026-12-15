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
 * downloaded → dark mode and accent colour → invitation → second account →
 * sharing for viewing (read-only, sees the field values and the file) → edit
 * permission → the second person's change reaches the owner by polling →
 * public read link without login (field values, file download) → Live Mode:
 * start, "Weiter", +1/+5 on the countdown without an "überschritten" message
 * and without changing the plan, jump to a block; the public link follows the
 * jump and the stop with its next poll → logout, protected routes go to /login.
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
  const php = spawn('php', [...PHP_UPLOAD_INI, '-S', `127.0.0.1:${port}`, '-t', DIST, ROUTER], { env, stdio: ['ignore', log, log] });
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
