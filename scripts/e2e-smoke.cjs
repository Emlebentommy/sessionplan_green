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
 * the default categories under „Hinzufügen“ → a team with a person → a coloured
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
 * wave 4: a default duration for the category „Pause“ that a new „Pause“ block
 * gets → wave 6: a new session has the notes at half width and an own text
 * field „Regie“; there is no built-in material any more (no switch under
 * „Session einrichten“, nothing in the dialog), an own field „Material“ holds
 * it on the card → two own fields with „Halbe Breite“
 * stand side by side on a desktop card → the second person adds a profile
 * picture; sharing already listed them as a person linked to their account,
 * whom the owner assigns, shown with that picture → field visibility: a field restricted to
 * a team never reaches the editor outside it (API response and UI), the
 * editor's change keeps the hidden value, changing visibility through the API
 * is refused (403), and after the owner moves the editor's person into the
 * team they see it → the whole team on a block shows the team pill → on a
 * phone (390×844, touch): half-width fields stack, the pill shows only its
 * name, a one-day session gets a second day from the action bar; the public
 * link's notice sits below the sticky chrome, collapses by itself, stays
 * collapsed after a reload, can be closed with its X, and the (i) on „Nur
 * lesen“ shows it with the copy action; the public data carries no restricted
 * field, no account link and no profile picture → snapshot link: the same →
 * Ablauf-Link in a fresh context: title, time, duration and category, and its
 * data has no notes, material, fields or people → overview: a favourite is
 * pinned at the top, an archived session moves to the „Archiv“ filter (only
 * for that person) and comes back → wave 5: a person linked to an account
 * with access has no „Verknüpfung lösen“ (row and form) → in a session of its
 * own: real mouse drags from „Mitwirkende“ (person → team, person → block,
 * team → block with the team pill) → the „+“ on a card picks a person and
 * creates a new one → „Breite Ansicht“ widens the column at 1600 px (bounding
 * boxes) and changes nothing at 390 px → history: the owner captures a
 * version, the editor renames, unassigns with the „+“ and switches the wide
 * view off, the activity log names them and the changes; a viewer has no entry
 * point and gets 403; the editor outside a restricted field's audience gets
 * nothing of it from activity, version preview or compare; the owner restores
 * the version, both planners show it, and the state before is kept as a
 * version „Vor Wiederherstellung“ → wave 6 tools: the labelled tool bar at
 * 1440 px (panel below the header), clicks append at the end, „…“ with CSV and
 * history, Escape never leaves the session, the remembered panel, Live keeps
 * the tools (add, drag a person, collapse and expand), merging via
 * „Mitwirkende“, keyboard, 390 px dock and setup dialog, a phone held
 * sideways, the logged-out public link with ⇧C → wave 6 integration: „Neue
 * Session“ has Notizen and Regie side by side (hidden at rest, shown on hover,
 * typed right on the card), each tool opens and closes (button, Escape; Escape
 * in a row menu closes only the menu), the field form offers Text, Links and
 * Dateien and edits „Regie“, the category menu and the dialog show the colour
 * stripes and „Keine Kategorie“ clears, a block template dragged onto the plan
 * with the panel open, sharing lists the accounts as persons in both planners
 * while the editor types (no banner; a crossing save is rebased), the viewer
 * gets no editing tools, removing access drops an unassigned person and greys
 * an assigned one („Inaktiv“) in both planners, an editor merges a person
 * with the suggested account and takes it back with Undo, and is refused for
 * a merge that would widen a restricted field's readers; a session stored in
 * the old format (material, field type "text") opens with an own field
 * „Material“ and writes nothing until the first edit → E-Mail-Versand: SMTP to a local sink in
 * this script (plain, 127.0.0.1), a test mail, an invitation sent by e-mail
 * whose link opens the registration → logout, protected routes go to /login.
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
 * instance. The e-mail step needs the SMTP sink on this machine and is skipped
 * there.
 */
'use strict';

const { execFileSync, spawn } = require('node:child_process');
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
/** Categories of a new session, in their order under „Hinzufügen“ (DEFAULT_BLOCK_TYPES / SP_DEFAULT_BLOCK_TYPES). */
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
// Wave 4
const PAUSE_CATEGORY = 'Pause';
const PAUSE_DEFAULT_DURATION = 10;
const NOTES_TEXT = 'Schlüssel beim Hausmeister';
const MATERIAL_TEXT = 'Flipchart und Moderationskoffer';
const HALF_FIELDS = [
  { name: 'Raum', value: 'Saal 1' },
  { name: 'Technik', value: 'Beamer' },
];
/** Not „Regie“: a new session already has an own field of that name (wave 6). */
const RESTRICTED_FIELD = { name: 'Bühnenfunk', value: 'Funkstrecke 3' };
const GUEST_EDIT_TITLE = 'Begrüßung, Check-in und Ablauf';
const INVITE_EMAIL = 'cleo@example.org';
const MAIL_SENDER = 'sessionplan@example.org';
// Wave 5: a session of its own for drag and drop, „+“, „Breite Ansicht“ and the history.
const VIEWER = { name: 'Vera Viewer', email: 'vera@example.org' };
const W5_TITLE = 'E2E Welle 5';
const W5_PEOPLE = { anna: 'Anna Antrag', ben: 'Ben Bühne', cem: 'Cem Chor', hanna: 'Hanna Hover' };
const W5_TEAMS = { tech: 'Technik', mod: 'Moderation' };
/** Restricted to „Anna Antrag“ (no account): the editor is outside its audience. */
const W5_SECRET = { name: 'Notfallnummer', before: '0171 5550', after: '0171 9999' };
const W5_VERSION = 'Vor der Diskussion';
const W5_RENAMED = 'Offene Diskussion';
const w5Block = (id, title, extra = {}) => ({ id, type: 'block', blockTypeId: 'w5-talk', title, duration: 15, notes: '', personIds: [], ...extra });
const W5_PLAN = {
  version: '1.0',
  workshop: { title: W5_TITLE, description: '', date: null, startTime: '09:00' },
  blockTypes: [{ id: 'w5-talk', name: 'Vortrag', color: '#2563eb' }],
  persons: [
    { id: 'w5-anna', name: W5_PEOPLE.anna, color: '#db2777' },
    { id: 'w5-ben', name: W5_PEOPLE.ben, color: '#0891b2', teamId: 'w5-tech' },
    { id: 'w5-cem', name: W5_PEOPLE.cem, color: '#65a30d', teamId: 'w5-tech' },
  ],
  teams: [
    { id: 'w5-tech', name: W5_TEAMS.tech, color: '#7c3aed' },
    { id: 'w5-mod', name: W5_TEAMS.mod, color: '#ea580c' },
  ],
  fields: [{ id: 'w5-secret', name: W5_SECRET.name, type: 'longtext', visibleTo: { personIds: ['w5-anna'] } }],
  items: [
    w5Block('w5-b1', 'Eröffnung', { fieldValues: { 'w5-secret': W5_SECRET.before } }),
    w5Block('w5-b2', 'Diskussion'),
    w5Block('w5-b3', 'Abschluss'),
  ],
};
// Wave 6: the planner's tools (tool bar, „Hinzufügen“, „Mitwirkende“, „Session einrichten“, „…“).
const W6_TITLE = 'E2E Werkzeuge';
const W6_PLAIN_BEA = 'Bea';
const w6Block = (id, title) => ({ id, type: 'block', blockTypeId: 'w6-talk', title, duration: 15, notes: '', personIds: [] });
const W6_PLAN = {
  version: '1.0',
  workshop: { title: W6_TITLE, description: '', date: null, startTime: '09:00' },
  blockTypes: [
    { id: 'w6-talk', name: 'Vortrag', color: '#2563eb', defaultDuration: 20 },
    { id: 'w6-break', name: 'Kaffeepause', color: '#ea580c', defaultDuration: 10 },
  ],
  // Nine persons: „Mitwirkende“ offers its search (from 8). „Bea“ has no account yet (merged below).
  persons: [
    ...['Ada', 'Bruno', 'Carla', 'Dario', 'Emil', 'Frida', 'Gustav', 'Hedi'].map((name, index) => ({ id: `w6-p${index}`, name, color: '#0891b2' })),
    { id: 'w6-bea', name: W6_PLAIN_BEA, color: '#db2777' },
  ],
  teams: [],
  items: [w6Block('w6-b1', 'Begrüßung'), w6Block('w6-b2', 'Arbeitsphase'), w6Block('w6-b3', 'Abschluss')],
};
// Wave 6 (integration): a session made with „Neue Session“ (Notizen + Regie), categories, persons for
// accounts with access, merging as an editor, and an old-format session seeded in the database.
const W6I_TITLE = 'E2E Welle 6';
const W6I_BLOCK = 'Auftakt';
const W6I_NOTES = 'Notiz direkt auf der Karte';
const W6I_REGIE = 'Licht aus, Musik an';
const W6I_GUEST_TEXT = 'Bea schreibt gerade hier hinein';
const DORA = { name: 'Dora Dritt', email: 'dora@example.org' };
/** A field only „Kassenwart“ (no account) may read: merging that person with an account widens its readers. */
const W6I_KASSE = { name: 'Kasse', person: 'Kassenwart' };
const W6I_LEGACY = { title: 'E2E altes Format', material: 'Moderationskoffer und Karten', text: 'Saal 2' };
/** A phone held sideways: the dock leaves at least 160 px of plan. */
const PHONE_LANDSCAPE = { viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
/** A phone (iPhone 12–15 size) with touch. */
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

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

/**
 * A tiny SMTP sink (plain SMTP on 127.0.0.1, no TLS, no AUTH) that keeps every
 * message: { from, to: [], raw }.
 */
const startSmtpSink = async () => {
  const messages = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('latin1');
    let buffer = '';
    let inData = false;
    let envelope = { from: '', to: [] };
    const reply = (line) => socket.write(`${line}\r\n`);
    socket.on('error', () => {});
    reply('220 e2e-sink ESMTP');
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          // Dot-stuffing: a line starting with ".." was "." in the message.
          messages.push({ ...envelope, raw: buffer.slice(0, end).replace(/^\.\./gm, '.') });
          buffer = buffer.slice(end + 5);
          inData = false;
          envelope = { from: '', to: [] };
          reply('250 2.0.0 Ok: queued');
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol === -1) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const verb = line.split(' ')[0].toUpperCase();
        if (verb === 'EHLO') socket.write('250-e2e-sink\r\n250-8BITMIME\r\n250 ENHANCEDSTATUSCODES\r\n');
        else if (verb === 'HELO') reply('250 e2e-sink');
        else if (verb === 'MAIL') {
          envelope.from = line.replace(/^MAIL FROM:\s*/i, '');
          reply('250 2.1.0 Ok');
        } else if (verb === 'RCPT') {
          envelope.to.push(line.replace(/^RCPT TO:\s*/i, ''));
          reply('250 2.1.5 Ok');
        } else if (verb === 'DATA') {
          inData = true;
          reply('354 End data with <CR><LF>.<CR><LF>');
        } else if (verb === 'RSET') {
          envelope = { from: '', to: [] };
          reply('250 2.0.0 Ok');
        } else if (verb === 'NOOP') reply('250 2.0.0 Ok');
        else if (verb === 'QUIT') {
          reply('221 2.0.0 Bye');
          socket.end();
          return;
        } else reply('502 5.5.2 Command not implemented');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, messages, close: () => server.close() };
};

/** Quoted-printable (RFC 2045) to text: soft line breaks and =XX bytes (UTF-8). */
const decodeQuotedPrintable = (text) => {
  const bytes = [];
  const joined = text.replace(/=\r?\n/g, '');
  for (let i = 0; i < joined.length; i += 1) {
    if (joined[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.slice(i + 1, i + 3))) {
      bytes.push(parseInt(joined.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(joined.charCodeAt(i) & 0xff);
    }
  }
  return Buffer.from(bytes).toString('utf8');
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
    // E-mail: configured in the settings (not from the environment), key file in SP_DATA_DIR.
    SP_MAIL_ENABLED: '',
    SP_SECRET_KEY: '',
    SP_SMTP_HOST: '',
    SP_SMTP_PASSWORD: '',
    SP_SMTP_PASSWORD_FILE: '',
    SP_SMTP_CA_FILE: '',
    SP_MAIL_DAILY_LIMIT: '',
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
  /**
   * Labels of pages whose planner may get a 409 on a save while another planner or the server
   * writes at the same time (wave 6: the planner rebases such saves without a banner). Outside
   * these windows every 409 in the console is a problem.
   */
  const conflictsAllowed = new Set();
  /** The 409s answered to plan saves inside such a window (`[label]`). */
  const rebasedSaves = [];

  /** A page in a new browser context; `options` override the desktop defaults (e.g. PHONE, storageState). */
  const newPage = async (label, options = {}) => {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 900 },
      locale: 'de-DE',
      ...options,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_TIMEOUT_MS);
    page.on('pageerror', (error) => problems.push(`[${label}] page error: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const savedPlan = /\/api\/sessions\/[A-Za-z0-9]+$/.test(message.location()?.url ?? '');
      if (conflictsAllowed.has(label) && savedPlan && /status of 409/.test(message.text())) rebasedSaves.push(label);
      else problems.push(`[${label}] console error: ${message.text()}`);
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

  /**
   * A request with the login of `page`'s browser context, sent from Node (not
   * from the page, so an expected 4xx does not show up as a console error).
   */
  const nodeApi = async (page, method, apiPath, body) => {
    const cookie = (await page.context().cookies(base)).map((c) => `${c.name}=${c.value}`).join('; ');
    const headers = { Accept: 'application/json', 'X-Requested-With': 'sessionplan', Cookie: cookie };
    const state = await (await fetch(`${base}/api/auth/state`, { headers })).json();
    const res = await fetch(`${base}/api${apiPath}`, {
      method,
      headers: { ...headers, 'Content-Type': 'application/json', ...(state.csrfToken ? { 'X-CSRF-Token': state.csrfToken } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  /**
   * Opens a tool of the planner („Hinzufügen“ `add`, „Mitwirkende“ `people`, „Session einrichten“
   * `setup`) by its button in the tool bar (expanding a collapsed bar first) and returns its panel:
   * `#tool-panel-{tool}` (side card from 1024 px, a dock below), or below 1024 px for „Einrichten“
   * the dialog „Session einrichten“.
   */
  const openTool = async (page, tool) => {
    const expand = page.locator('[data-tools-expand]');
    if ((await expand.count()) > 0) await expand.click();
    const button = page.locator(`[data-planner-tool="${tool}"]`);
    await button.waitFor();
    if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
    if (tool === 'setup' && (await button.getAttribute('aria-haspopup')) === 'dialog') {
      const dialog = page.getByRole('dialog', { name: 'Session einrichten' });
      await dialog.waitFor();
      return dialog;
    }
    const panel = page.locator(`#tool-panel-${tool}`);
    await panel.waitFor();
    return panel;
  };

  /** Closes the open tool panel by its own tool button. */
  const closeTool = async (page, tool) => {
    const button = page.locator(`[data-planner-tool="${tool}"]`);
    if ((await button.getAttribute('aria-expanded')) === 'true') await button.click();
    await page.locator(`#tool-panel-${tool}`).waitFor({ state: 'hidden' });
  };

  /** The header's „…“ (Weitere Aktionen) opened; returns the menu. */
  const openMoreMenu = async (page) => {
    await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    return menu;
  };

  /** „…“ › „Verlauf und Versionen“: returns the history sheet. */
  const openHistory = async (page) => {
    const menu = await openMoreMenu(page);
    await menu.getByRole('menuitem', { name: /^Verlauf und Versionen/ }).click();
    const sheet = page.locator('[data-history-sheet]');
    await sheet.waitFor();
    return sheet;
  };

  /** A row's „…“ in a tool panel (`Aktionen für „{{name}}“`) opened; returns the menu. */
  const openRowMenu = async (page, panel, name) => {
    await panel.getByRole('button', { name: `Aktionen für „${name}“`, exact: true }).click();
    const menu = page.getByRole('menu');
    await menu.waitFor();
    return menu;
  };

  /** Opens the details dialog of an item (a click on its card). */
  const openItemDialog = async (page, itemId) => {
    await page.locator(`[data-item-id="${itemId}"] .block-card`).first().dispatchEvent('click');
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    return dialog;
  };

  /** Fills an empty own text field of a block right on its card (the empty editor shows on hover). */
  const fillFieldOnCard = async (page, itemId, field, value) => {
    const card = page.locator(`[data-item-id="${itemId}"]`).first();
    await card.hover();
    const empty = card.locator(`[data-field-id="${field.id}"]`).first();
    await waitFor(async () => Number(await empty.evaluate((el) => getComputedStyle(el).opacity)) > 0.9, {
      what: `the empty field "${field.name}" to appear on hover`,
    });
    await empty.locator('textarea').click();
    const editor = card.getByRole('textbox', { name: field.name });
    await waitFor(() => editor.evaluate((el) => el === document.activeElement), { what: `the cursor in "${field.name}"` });
    await page.keyboard.type(value);
    // Esc leaves the field (it is saved); the session stays open.
    await page.keyboard.press('Escape');
  };

  /** The bounding box of an own field's cell on a card. */
  const fieldCellBox = (page, itemId, fieldId) =>
    page.locator(`[data-item-id="${itemId}"] .field-cell[data-field-id="${fieldId}"]`).first().boundingBox();

  /** Uploads AVATAR as profile picture in Settings → Profil; returns the new avatarUrl. */
  const uploadProfilePicture = async (page) => {
    await page.goto(`${base}/settings/profile`);
    await page.getByRole('heading', { name: 'Profilbild', exact: true }).waitFor();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByRole('button', { name: 'Bild auswählen …', exact: true }).click(),
    ]);
    await chooser.setFiles(AVATAR);
    const crop = page.getByRole('dialog', { name: 'Bildausschnitt wählen' });
    await crop.getByRole('button', { name: 'Übernehmen', exact: true }).click();
    await crop.waitFor({ state: 'detached' });
    await page.locator('[data-sonner-toast]', { hasText: 'Profilbild gespeichert.' }).waitFor();
    return waitFor(async () => (await apiGet(page, '/auth/state')).body?.user?.avatarUrl ?? null, { what: 'the profile picture to be saved' });
  };

  /** Whether an element is rendered (display not none, also for its ancestors). */
  const isDisplayed = (locator) => locator.evaluate((el) => el.checkVisibility());

  /**
   * A mouse drag out of „Mitwirkende“ as a person does it: press on the name, a short sideways
   * move (a drag starts after 8 px), then in steps onto the middle of the target. `during` runs
   * while hovering, before the release; its result is returned.
   */
  const dragPeople = async (page, source, target, during) => {
    await target.scrollIntoViewIfNeeded();
    await source.scrollIntoViewIfNeeded();
    const from = await source.boundingBox();
    const start = { x: from.x + Math.min(40, from.width / 2), y: from.y + from.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 12, start.y, { steps: 3 });
    const to = await target.boundingBox();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 15 });
    await sleep(250);
    const seen = during ? await during() : undefined;
    await page.mouse.up();
    await sleep(300);
    return seen;
  };

  /**
   * Closes the „+“ picker with Escape: the first one clears a search, the next closes it. Escape
   * never leaves the session (an extra one changes nothing).
   */
  const closePicker = async (page, picker) => {
    const search = picker.getByRole('combobox');
    if ((await search.inputValue()) !== '') {
      await search.focus();
      await page.keyboard.press('Escape');
      await waitFor(async () => (await search.inputValue()) === '', { what: 'Escape to clear the search' });
    }
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'detached' });
    await sleep(300);
    expect(new URL(page.url()).pathname.startsWith('/s/'), 'Escape closes the picker, the session stays open');
  };

  /** Width of the timeline column and of the card of an item (bounding boxes). */
  const columnAndCard = (page, itemId) =>
    page.locator(`[data-item-id="${itemId}"]`).first().evaluate((el) => ({
      column: Math.round(el.closest('.timeline-column').getBoundingClientRect().width),
      card: Math.round(el.querySelector('.block-card').getBoundingClientRect().width),
      scrollWidth: document.documentElement.scrollWidth,
    }));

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
    step('„Hinzufügen“ offers the default categories of a new session');
    let addPanel = await openTool(owner, 'add');
    await addPanel.getByText(DEFAULT_CATEGORIES[0], { exact: true }).waitFor();
    const shownCategories = (await addPanel.locator('[data-category-id] [data-row-name]').allTextContents()).map((text) => text.trim());
    expect(
      JSON.stringify(shownCategories) === JSON.stringify(DEFAULT_CATEGORIES),
      `categories under „Hinzufügen“: ${shownCategories.join(', ')}`,
    );
    const createdData = await sessionData(owner, sessionId);
    expect(
      JSON.stringify(createdData.blockTypes.map((type) => type.name)) === JSON.stringify(DEFAULT_CATEGORIES),
      'the session stores the same categories',
    );

    // ── Teams ─────────────────────────────────────────────────────────
    step('Mitwirkende: a person, a team, and the person assigned to it');
    const peoplePanel = await openTool(owner, 'people');
    await peoplePanel.getByRole('button', { name: 'Person hinzufügen', exact: true }).click();
    let entityForm = peoplePanel.getByRole('form', { name: 'Neue Person', exact: true });
    await entityForm.getByRole('textbox', { name: 'Name', exact: true }).fill(PERSON_NAME);
    await entityForm.getByRole('textbox', { name: 'Name', exact: true }).press('Enter');
    await entityForm.waitFor({ state: 'detached' });
    await peoplePanel.getByRole('button', { name: 'Team hinzufügen', exact: true }).click();
    entityForm = peoplePanel.getByRole('form', { name: 'Neues Team', exact: true });
    await entityForm.getByRole('textbox', { name: 'Name', exact: true }).fill(TEAM_NAME);
    await entityForm.getByRole('textbox', { name: 'Name', exact: true }).press('Enter');
    await entityForm.waitFor({ state: 'detached' });
    ok(`team "${TEAM_NAME}" created`);
    // The row's „…“ sits beside the name: names keep their whole width.
    const personRow = peoplePanel.locator('[data-tool-item][data-person-id]', { hasText: PERSON_NAME });
    const personName = personRow.locator('[data-row-name]');
    expect(
      await personName.evaluate((el) => el.scrollWidth <= el.clientWidth),
      `the name "${PERSON_NAME}" is not cut off by the row's „…“`,
    );
    // A click on the row opens its view „Person bearbeiten“.
    await personRow.locator('[data-tool-row]').click();
    entityForm = peoplePanel.getByRole('form', { name: 'Person bearbeiten', exact: true });
    await entityForm.getByRole('combobox').click();
    await owner.getByRole('option', { name: TEAM_NAME, exact: true }).click();
    await entityForm.getByRole('button', { name: 'Speichern', exact: true }).click();
    await entityForm.waitFor({ state: 'detached' });
    await peoplePanel.getByRole('group', { name: TEAM_NAME, exact: true }).getByText(PERSON_NAME, { exact: true }).waitFor();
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
    addPanel = await openTool(owner, 'add');
    await addPanel.getByRole('button', { name: 'Gruppe am Ende anhängen', exact: true }).click();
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
    step('Own fields: text typed right on the card, a file uploaded and downloaded');
    const setupPanel = await openTool(owner, 'setup');
    const addFieldButton = setupPanel.getByRole('button', { name: 'Feld hinzufügen', exact: true });
    await addFieldButton.click();
    let fieldForm = setupPanel.getByRole('form', { name: 'Neues Feld', exact: true });
    await fieldForm.getByRole('textbox', { name: 'Name', exact: true }).fill(TEXT_FIELD);
    await fieldForm.getByRole('textbox', { name: 'Name', exact: true }).press('Enter');
    await fieldForm.waitFor({ state: 'detached' });
    await addFieldButton.click();
    fieldForm = setupPanel.getByRole('form', { name: 'Neues Feld', exact: true });
    await fieldForm.getByRole('textbox', { name: 'Name', exact: true }).fill(FILE_FIELD);
    await fieldForm.getByText('Dateien', { exact: true }).click();
    expect(await fieldForm.getByRole('radio', { name: 'Dateien' }).isChecked(), 'file fields can be created (uploads are on)');
    await fieldForm.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
    await fieldForm.waitFor({ state: 'detached' });
    const fieldData = await waitForData(
      owner,
      sessionId,
      (data) => [TEXT_FIELD, FILE_FIELD].every((name) => (data.fields ?? []).some((field) => field.name === name)),
      'both fields to be saved',
    );
    const textField = fieldData.fields.find((field) => field.name === TEXT_FIELD);
    const fileField = fieldData.fields.find((field) => field.name === FILE_FIELD);
    expect(textField?.type === 'longtext' && fileField?.type === 'file', 'fields saved: a text field and a file field');

    const blockId = itemByTitle(fieldData, BLOCK_TITLE).id;
    const blockCard = owner.locator(`[data-item-id="${blockId}"]`);
    await blockCard.hover();
    const textGhost = blockCard.locator(`[data-field-id="${textField.id}"][data-field-state="ghost"]`);
    await waitFor(async () => Number(await textGhost.evaluate((el) => getComputedStyle(el).opacity)) > 0.9, {
      what: 'the empty text field to appear on hover',
    });
    ok('hovering the block reveals its empty fields');
    await textGhost.locator('textarea').click();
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
    await guest.getByText('Nur lesen.', { exact: true }).waitFor();
    await guest.getByText(BLOCK_TITLE, { exact: true }).waitFor();
    expect((await guest.locator('input[data-session-title-input]').count()) === 0, 'no editable title');
    expect((await guest.locator('input[data-block-id]').count()) === 0, 'no editable block titles');
    expect((await guest.locator(DRAG_HANDLES).count()) === 0, 'nothing to drag');
    await guest.getByText(TEXT_FIELD_VALUE, { exact: true }).waitFor();
    ok(`the field value "${TEXT_FIELD_VALUE}" is shown`);
    expect((await guest.locator('[data-field-slots]').count()) === 0, 'no empty fields to fill in');
    expect((await guest.locator('[data-item-id] [data-field-state], [data-item-id] textarea').count()) === 0, 'no text fields to write to');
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

    // ── Wave 4: default duration per category ─────────────────────────
    step('Kategorien: „Pause“ gets a default duration; a new „Pause“ block starts with it');
    await owner.goto(`${base}/s/${sessionId}`);
    await owner.locator('input[data-session-title-input]').waitFor();
    let setupTool = await openTool(owner, 'setup');
    const pauseSetupRow = setupTool.locator('[data-tool-item][data-category-id]', { has: owner.locator('[data-row-name]', { hasText: new RegExp(`^${PAUSE_CATEGORY}$`) }) }).first();
    // The row's „…“ › „Bearbeiten …“ (a click on the row opens the same view).
    const pauseMenu = await openRowMenu(owner, setupTool, PAUSE_CATEGORY);
    await pauseMenu.getByRole('menuitem', { name: 'Bearbeiten …', exact: true }).click();
    const categoryForm = setupTool.getByRole('form', { name: 'Kategorie bearbeiten', exact: true });
    await categoryForm.getByLabel('Standarddauer').fill(String(PAUSE_DEFAULT_DURATION));
    await categoryForm.getByRole('button', { name: 'Speichern', exact: true }).click();
    await categoryForm.waitFor({ state: 'detached' });
    await pauseSetupRow.locator(`[data-default-duration="${PAUSE_DEFAULT_DURATION}"]`).waitFor();
    const pauseType = (
      await waitForData(
        owner,
        sessionId,
        (data) => data.blockTypes.some((type) => type.name === PAUSE_CATEGORY && type.defaultDuration === PAUSE_DEFAULT_DURATION),
        'the default duration to be saved',
      )
    ).blockTypes.find((type) => type.name === PAUSE_CATEGORY);
    ok(`„${PAUSE_CATEGORY}“: Standarddauer ${PAUSE_DEFAULT_DURATION} Min. saved`);
    const pauseRow = (await openTool(owner, 'add')).locator(`[data-tool-row][data-category-id="${pauseType.id}"]`);
    await pauseRow.locator(`[data-default-duration="${PAUSE_DEFAULT_DURATION}"]`).waitFor();
    ok('the rows in „Session einrichten“ and „Hinzufügen“ show the default duration');
    const pauseCountBefore = allItems(await sessionData(owner, sessionId)).filter((item) => item.blockTypeId === pauseType.id).length;
    await pauseRow.click();
    const pauseData = await waitForData(
      owner,
      sessionId,
      (data) => allItems(data).filter((item) => item.blockTypeId === pauseType.id).length === pauseCountBefore + 1,
      'the new „Pause“ block to be saved',
    );
    const pauseBlock = allItems(pauseData).filter((item) => item.blockTypeId === pauseType.id).pop();
    expect(pauseBlock.duration === PAUSE_DEFAULT_DURATION, `the new „Pause“ block lasts ${pauseBlock.duration} minutes`);

    // ── Wave 6: defaults of a new session, no built-in material ───────
    step('A new session: notes at half width and an own field „Regie“; no built-in material, an own field „Material“ holds it');
    const firstBlockId = itemByTitle(pauseData, EDITED_BLOCK_TITLE).id;
    const secondBlockId = itemByTitle(pauseData, SECOND_BLOCK_TITLE).id;
    const defaultField = (pauseData.fields ?? []).find((field) => field.id === 'text-field');
    expect(
      pauseData.builtinFields?.notes?.width === 'half' && defaultField?.name === 'Regie' && defaultField?.type === 'longtext' && defaultField?.width === 'half',
      'the new session has the notes at half width and the own field „Regie“ (Text, half width)',
    );
    expect(
      !('material' in (pauseData.builtinFields ?? {})) && allItems(pauseData).every((item) => !('material' in item)),
      'the data has no built-in material',
    );
    setupTool = await openTool(owner, 'setup');
    expect((await setupTool.getByRole('switch', { name: 'Material anzeigen', exact: true }).count()) === 0, '„Session einrichten“ has no „Material“ switch');
    let itemDialog = await openItemDialog(owner, firstBlockId);
    await itemDialog.getByLabel('Notizen', { exact: true }).fill(NOTES_TEXT);
    expect((await itemDialog.getByLabel('Material', { exact: true }).count()) === 0, 'the details dialog has no „Material“');
    await itemDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await itemDialog.waitFor({ state: 'detached' });
    await waitForData(owner, sessionId, (data) => itemByTitle(data, EDITED_BLOCK_TITLE)?.notes === NOTES_TEXT, 'the notes to be saved');
    await setupTool.getByRole('button', { name: 'Feld hinzufügen', exact: true }).click();
    const materialForm = setupTool.getByRole('form', { name: 'Neues Feld', exact: true });
    await materialForm.getByRole('textbox', { name: 'Name', exact: true }).fill('Material');
    await materialForm.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
    await materialForm.waitFor({ state: 'detached' });
    const materialData = await waitForData(
      owner,
      sessionId,
      (data) => (data.fields ?? []).some((field) => field.name === 'Material'),
      'the own field „Material“ to be saved',
    );
    const materialField = materialData.fields.find((field) => field.name === 'Material');
    expect(materialField.type === 'longtext', 'the own field „Material“ is a text field');
    await fillFieldOnCard(owner, firstBlockId, materialField, MATERIAL_TEXT);
    await waitForData(
      owner,
      sessionId,
      (data) => itemByTitle(data, EDITED_BLOCK_TITLE)?.fieldValues?.[materialField.id] === MATERIAL_TEXT,
      'the material to be saved',
    );
    ok('the card holds the material in the own field „Material“');

    // ── Wave 4: field widths ──────────────────────────────────────────
    step('Two own fields with „Halbe Breite“ stand side by side on a desktop card');
    for (const field of HALF_FIELDS) {
      await setupTool.getByRole('button', { name: 'Feld hinzufügen', exact: true }).click();
      const form = setupTool.getByRole('form', { name: 'Neues Feld', exact: true });
      await form.getByRole('textbox', { name: 'Name', exact: true }).fill(field.name);
      await form.getByText('Halbe Breite', { exact: true }).click();
      expect(await form.getByRole('radio', { name: 'Halbe Breite' }).isChecked(), `„${field.name}“: width „Halbe Breite“ chosen`);
      await form.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
      await form.waitFor({ state: 'detached' });
    }
    const widthData = await waitForData(
      owner,
      sessionId,
      (data) => HALF_FIELDS.every(({ name }) => (data.fields ?? []).some((field) => field.name === name && field.width === 'half')),
      'the half-width fields to be saved',
    );
    const halfFields = HALF_FIELDS.map(({ name, value }) => ({ ...widthData.fields.find((field) => field.name === name), value }));
    ok(`fields saved with width "half": ${halfFields.map((field) => field.name).join(', ')}`);
    for (const field of halfFields) {
      await fillFieldOnCard(owner, secondBlockId, field, field.value);
      await waitForData(
        owner,
        sessionId,
        (data) => itemByTitle(data, SECOND_BLOCK_TITLE)?.fieldValues?.[field.id] === field.value,
        `"${field.name}" to be saved`,
      );
    }
    await owner.mouse.move(0, 0);
    const [halfA, halfB] = [await fieldCellBox(owner, secondBlockId, halfFields[0].id), await fieldCellBox(owner, secondBlockId, halfFields[1].id)];
    expect(
      !!halfA && !!halfB && Math.abs(halfA.y - halfB.y) < 2 && halfB.x >= halfA.x + halfA.width - 1,
      `1280 px: side by side (${Math.round(halfA?.x)}/${Math.round(halfA?.width)} px and ${Math.round(halfB?.x)}/${Math.round(halfB?.width)} px, same top)`,
    );

    // ── Wave 4: accounts with access as Mitwirkende ───────────────────
    step('The second person adds a profile picture; sharing made them a linked person, whom the owner assigns');
    const guestAvatarUrl = await uploadProfilePicture(guest);
    const guestId = (await apiGet(guest, '/auth/state')).body.user.id;
    ok(`the second person's picture: ${guestAvatarUrl}`);
    // The planner loads the members (with their pictures) when it opens.
    await owner.reload();
    await owner.locator('input[data-session-title-input]').waitFor();
    // Sharing the session added the account as a person linked to it (PEOPLE-BE): no second entry is needed.
    const sharedData = await sessionData(owner, sessionId);
    expect(sharedData.persons.filter((entry) => entry.userId === guestId).length === 1, 'the share added one person linked to the account');
    itemDialog = await openItemDialog(owner, secondBlockId);
    await itemDialog.locator('button[aria-pressed]', { hasText: GUEST.name }).first().click();
    await itemDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await itemDialog.waitFor({ state: 'detached' });
    const linkedData = await waitForData(
      owner,
      sessionId,
      (data) => {
        const person = data.persons.find((entry) => entry.userId === guestId);
        return !!person && itemByTitle(data, SECOND_BLOCK_TITLE)?.personIds?.includes(person.id);
      },
      'the linked person to be saved and assigned',
    );
    const guestPerson = linkedData.persons.find((entry) => entry.userId === guestId);
    expect(guestPerson.name === GUEST.name, `a person „${guestPerson.name}“ linked to the account (userId ${guestId})`);
    const guestCardAvatar = owner.locator(`[data-item-id="${secondBlockId}"] img[src="${guestAvatarUrl}"]`).first();
    await guestCardAvatar.waitFor();
    await waitFor(() => guestCardAvatar.evaluate((img) => img.complete && img.naturalWidth > 0), { what: 'the picture on the card' });
    ok('the card shows the person with the account’s profile picture');

    // ── Wave 4: field visibility ──────────────────────────────────────
    step('Field visibility: the owner restricts a field to a team; the editor outside it never gets it');
    const team = linkedData.teams.find((entry) => entry.name === TEAM_NAME);
    setupTool = await openTool(owner, 'setup');
    await setupTool.getByRole('button', { name: 'Feld hinzufügen', exact: true }).click();
    const restrictForm = setupTool.getByRole('form', { name: 'Neues Feld', exact: true });
    await restrictForm.getByRole('textbox', { name: 'Name', exact: true }).fill(RESTRICTED_FIELD.name);
    await restrictForm.getByText('Nur du und ausgewählte Mitwirkende', { exact: true }).click();
    await restrictForm.getByRole('checkbox', { name: new RegExp(`^${TEAM_NAME}`) }).check();
    await restrictForm.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
    await restrictForm.waitFor({ state: 'detached' });
    const restrictedData = await waitForData(
      owner,
      sessionId,
      (data) => (data.fields ?? []).some((field) => field.name === RESTRICTED_FIELD.name && JSON.stringify(field.visibleTo) === JSON.stringify({ teamIds: [team.id] })),
      'the restricted field to be saved',
    );
    const restrictedField = restrictedData.fields.find((field) => field.name === RESTRICTED_FIELD.name);
    ok(`„${RESTRICTED_FIELD.name}“ saved with visibleTo = team „${TEAM_NAME}“`);
    await fillFieldOnCard(owner, firstBlockId, restrictedField, RESTRICTED_FIELD.value);
    await waitForData(
      owner,
      sessionId,
      (data) => itemByTitle(data, EDITED_BLOCK_TITLE)?.fieldValues?.[restrictedField.id] === RESTRICTED_FIELD.value,
      'the restricted value to be saved',
    );
    await owner.locator(`[data-item-id="${firstBlockId}"] [data-field-lock]`).first().waitFor();
    ok('the owner sees the value, with a lock');

    const sessionResponse = (page) =>
      page.waitForResponse((res) => res.request().method() === 'GET' && new URL(res.url()).pathname === `/api/sessions/${sessionId}`);
    let guestDetail = sessionResponse(guest);
    await guest.goto(`${base}/s/${sessionId}`);
    let guestJson = await (await guestDetail).text();
    expect(
      !guestJson.includes(RESTRICTED_FIELD.value) && !guestJson.includes(`"${RESTRICTED_FIELD.name}"`) && !guestJson.includes(restrictedField.id),
      'the editor’s API response has neither the field nor its value',
    );
    expect(JSON.parse(guestJson).session.hiddenFieldCount === 1, 'and says that one field is hidden (hiddenFieldCount 1)');
    const guestFirstTitle = guest.locator(`input[data-block-id="${firstBlockId}"]`);
    await guestFirstTitle.waitFor();
    expect((await guest.getByText(RESTRICTED_FIELD.value).count()) === 0, 'the editor’s planner does not show it');
    await guestFirstTitle.fill(GUEST_EDIT_TITLE);
    await guestFirstTitle.blur();
    await waitFor(async () => (await sessionText(guest, sessionId)).includes(GUEST_EDIT_TITLE), { what: 'the editor’s change to be saved' });
    ok('the editor changes the block that holds the hidden value');
    const afterGuestEdit = await sessionData(owner, sessionId);
    const editedBlock = itemByTitle(afterGuestEdit, GUEST_EDIT_TITLE);
    expect(
      editedBlock?.fieldValues?.[restrictedField.id] === RESTRICTED_FIELD.value &&
        afterGuestEdit.fields.some((field) => field.id === restrictedField.id && field.visibleTo),
      'the stored plan keeps the hidden field and its value',
    );
    await waitFor(async () => (await owner.locator(`input[data-block-id="${firstBlockId}"]`).inputValue()) === GUEST_EDIT_TITLE, {
      timeout: POLL_TIMEOUT_MS,
      interval: 500,
      what: 'the owner’s planner to show the editor’s change',
    });
    await owner.locator(`[data-item-id="${firstBlockId}"]`).getByText(RESTRICTED_FIELD.value, { exact: true }).first().waitFor();
    ok('the owner still sees the hidden value after the editor’s change');

    const guestCopy = await nodeApi(guest, 'GET', `/sessions/${sessionId}`);
    const tampered = structuredClone(guestCopy.body.session.data);
    tampered.fields = tampered.fields.map((field) => (field.id === textField.id ? { ...field, visibleTo: {} } : field));
    const denied = await nodeApi(guest, 'PUT', `/sessions/${sessionId}`, { data: tampered, baseVersion: guestCopy.body.session.version });
    expect(
      denied.status === 403 && denied.body?.error === 'visibility_owner_only',
      `the editor cannot restrict a field through the API (HTTP ${denied.status} ${denied.body?.error})`,
    );
    expect(
      !(await sessionData(owner, sessionId)).fields.find((field) => field.id === textField.id).visibleTo,
      'nothing was stored',
    );

    let peopleTool = await openTool(owner, 'people');
    await peopleTool.locator('[data-tool-item][data-person-id]', { hasText: GUEST.name }).first().locator('[data-tool-row]').click();
    const personForm = peopleTool.getByRole('form', { name: 'Person bearbeiten', exact: true });
    await personForm.getByRole('combobox').click();
    await owner.getByRole('option', { name: TEAM_NAME, exact: true }).click();
    await personForm.getByRole('button', { name: 'Speichern', exact: true }).click();
    await personForm.waitFor({ state: 'detached' });
    await waitForData(
      owner,
      sessionId,
      (data) => data.persons.some((person) => person.userId === guestId && person.teamId === team.id),
      'the person to join the team',
    );
    ok(`the owner moves „${GUEST.name}“ into „${TEAM_NAME}“`);
    guestDetail = sessionResponse(guest);
    await guest.reload();
    guestJson = await (await guestDetail).text();
    expect(guestJson.includes(RESTRICTED_FIELD.value) && !JSON.parse(guestJson).session.hiddenFieldCount, 'now the API gives the editor the field');
    await guest.locator(`[data-item-id="${firstBlockId}"]`).getByText(RESTRICTED_FIELD.value, { exact: true }).first().waitFor();
    expect((await guest.locator(`[data-item-id="${firstBlockId}"] [data-field-lock]`).count()) > 0, 'and the planner shows it, with a lock');

    // ── Wave 4: team pill ─────────────────────────────────────────────
    step('The whole team on a block: the card shows the team pill');
    itemDialog = await openItemDialog(owner, secondBlockId);
    await itemDialog.getByRole('button', { name: `Ganzes Team ${TEAM_NAME}`, exact: true }).click();
    await itemDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await itemDialog.waitFor({ state: 'detached' });
    await waitForData(
      owner,
      sessionId,
      (data) => {
        const members = data.persons.filter((person) => person.teamId === team.id).map((person) => person.id);
        const assigned = itemByTitle(data, SECOND_BLOCK_TITLE)?.personIds ?? [];
        return members.length === 2 && members.every((id) => assigned.includes(id));
      },
      'the whole team to be assigned',
    );
    const pill = owner.locator(`[data-item-id="${secondBlockId}"] .team-pill`).first();
    await pill.waitFor();
    expect((await pill.innerText()).includes(TEAM_NAME), `the pill names the team: "${(await pill.innerText()).replace(/\s+/g, ' ').trim()}"`);
    expect(await isDisplayed(pill.locator('.team-pill-avatars')), '1280 px: the pill shows the members’ pictures');
    expect((await pill.locator(`img[src="${guestAvatarUrl}"]`).count()) === 1, 'including the linked account’s profile picture');

    // ── Wave 4: phone, owner ──────────────────────────────────────────
    step('Phone (390×844): fields stack, the pill shows only its name; a one-day session gets a day from the action bar');
    const ownerPhone = await newPage('owner-phone', { ...PHONE, storageState: await owner.context().storageState() });
    await ownerPhone.goto(`${base}/s/${sessionId}`);
    const phonePill = ownerPhone.locator(`[data-item-id="${secondBlockId}"] .team-pill`).first();
    await phonePill.waitFor();
    const [phoneA, phoneB] = [await fieldCellBox(ownerPhone, secondBlockId, halfFields[0].id), await fieldCellBox(ownerPhone, secondBlockId, halfFields[1].id)];
    expect(!!phoneA && !!phoneB && phoneB.y >= phoneA.y + phoneA.height - 1, `the half-width fields stack (tops ${Math.round(phoneA?.y)} and ${Math.round(phoneB?.y)} px)`);
    expect(
      (await phonePill.innerText()).includes(TEAM_NAME) && !(await isDisplayed(phonePill.locator('.team-pill-avatars'))),
      'the team pill shows only the team name',
    );
    await ownerPhone.goto(`${base}/s/${created.sessionId}`);
    const addDayButton = ownerPhone.locator('[data-add-day]:visible');
    await addDayButton.first().waitFor();
    expect((await addDayButton.count()) === 1, 'one-day session: exactly one „Tag hinzufügen“ in the action bar');
    await addDayButton.tap();
    await ownerPhone.getByRole('group', { name: 'Tage' }).waitFor();
    const focusedDay = await ownerPhone.evaluate(() => ({ current: document.activeElement?.getAttribute('aria-current'), text: document.activeElement?.textContent ?? '' }));
    expect(focusedDay.current === 'true' && /Tag 2/.test(focusedDay.text), `the new day has the focus ("${focusedDay.text.trim()}")`);
    await waitForData(ownerPhone, created.sessionId, (data) => (data.days?.length ?? 1) === 2, 'the second day to be saved');
    ok('the session now has two days');

    // ── Wave 4: phone, public link ────────────────────────────────────
    step('Public link on a phone: the notice sits below the chrome, collapses by itself, and the (i) on „Nur lesen“ shows it');
    const publicToken = publicUrl.split('/p/')[1];
    const publicPhone = await newPage('public-phone', PHONE);
    const publicData = publicPhone.waitForResponse((res) => new URL(res.url()).pathname === `/api/public/${publicToken}`);
    const publicOpenedAt = Date.now();
    await publicPhone.goto(publicUrl);
    await publicPhone.getByText('Öffentliche Ansicht.').waitFor();
    const publicJson = await (await publicData).text();
    expect(!publicJson.includes('userId'), 'the public data names no account (no userId)');
    expect(
      !publicJson.includes(RESTRICTED_FIELD.value) && !publicJson.includes(`"${RESTRICTED_FIELD.name}"`),
      'the public data has no restricted field',
    );
    expect(
      (await publicPhone.locator('img[src*="/avatar"], [data-avatar="image"]').count()) === 0,
      'no profile pictures on the public link (also not of the linked person)',
    );
    const chrome = await publicPhone.evaluate(() => {
      const bar = document.querySelector('[data-planner-chrome]').getBoundingClientRect();
      const notice = document.querySelector('[data-readonly-notice]');
      return { height: Math.round(bar.height), noticeInChrome: !!notice?.closest('[data-planner-chrome]'), noticeTop: Math.round(notice?.getBoundingClientRect().top ?? -1) };
    });
    expect(chrome.height < 200 && !chrome.noticeInChrome && chrome.noticeTop >= chrome.height - 2, `the notice is below the sticky chrome (${chrome.height} px high)`);
    await publicPhone.locator('[data-readonly-notice]').waitFor({ state: 'detached', timeout: 14_000 });
    ok(`the notice collapsed by itself after ${((Date.now() - publicOpenedAt) / 1000).toFixed(1)} s`);
    await publicPhone.reload();
    await publicPhone.getByRole('heading', { level: 1, name: SESSION_TITLE }).waitFor();
    await sleep(600);
    expect((await publicPhone.locator('[data-readonly-notice]').count()) === 0, 'after a reload it stays collapsed (remembered for this link)');
    await publicPhone.getByRole('button', { name: 'Nur lesen – Hinweis anzeigen', exact: true }).tap();
    const noticePopover = publicPhone.getByRole('dialog', { name: 'Öffentliche Ansicht.' });
    await noticePopover.waitFor();
    expect(
      (await noticePopover.innerText()).includes('Du siehst immer den aktuellen Stand') &&
        (await noticePopover.getByRole('button', { name: 'Anmelden, um eine Kopie zu speichern', exact: true }).count()) === 1,
      'the (i) on „Nur lesen“ shows the notice with the copy action',
    );
    // Radix attaches its Escape handler right after opening.
    await sleep(200);
    await publicPhone.keyboard.press('Escape');
    await noticePopover.waitFor({ state: 'detached' });
    ok('Escape closes it');
    const dismissPhone = await newPage('public-phone-dismiss', PHONE);
    await dismissPhone.goto(publicUrl);
    const dismissButton = dismissPhone.getByRole('button', { name: 'Hinweis ausblenden', exact: true });
    await dismissButton.waitFor();
    await sleep(400);
    await dismissButton.tap();
    await dismissPhone.locator('[data-readonly-notice]').waitFor({ state: 'detached', timeout: 3_000 });
    expect(
      await dismissPhone.evaluate(() => document.activeElement?.hasAttribute('data-readonly-info') ?? false),
      'the X closes the notice and moves the focus to the badge',
    );

    // ── Wave 4: snapshot link ─────────────────────────────────────────
    step('Snapshot link: no restricted field, no account link, no profile picture');
    await owner.evaluate(() => {
      window.__copiedTexts = [];
      navigator.clipboard.writeText = async (text) => {
        window.__copiedTexts.push(text);
      };
    });
    dialog = await openShareDialog(owner);
    await dialog.getByRole('button', { name: 'Snapshot-Link kopieren' }).click();
    const snapshotUrl = await waitFor(() => owner.evaluate(() => window.__copiedTexts?.[0] ?? null), { what: 'the snapshot link to be copied' });
    await closeDialog(owner, dialog);
    const LZString = require(path.join(ROOT, 'node_modules', 'lz-string'));
    const snapshotParam = snapshotUrl.split('#data=')[1].split('&')[0];
    const snapshotJson = LZString.decompressFromEncodedURIComponent(decodeURIComponent(snapshotParam).replace(/^v2:/, ''));
    expect(
      !!snapshotJson && snapshotJson.includes(TEXT_FIELD_VALUE) && !snapshotJson.includes(RESTRICTED_FIELD.value) && !snapshotJson.includes('userId'),
      'the snapshot keeps the open field but not the restricted one, and names no account',
    );
    const snapshotPage = await newPage('snapshot');
    await snapshotPage.goto(snapshotUrl);
    await snapshotPage.getByRole('heading', { level: 1, name: SESSION_TITLE }).waitFor();
    await snapshotPage.getByText('Snapshot.').first().waitFor();
    expect(
      (await snapshotPage.getByText(RESTRICTED_FIELD.value).count()) === 0 &&
        (await snapshotPage.locator('img[src*="/avatar"], [data-avatar="image"]').count()) === 0,
      'the snapshot page shows neither the restricted value nor profile pictures',
    );

    // ── Wave 4: Ablauf-Link ───────────────────────────────────────────
    step('Ablauf-Link: blocks with time, duration and category only');
    await owner.locator('[data-start-time-trigger]:visible').first().click();
    const startTimeInput = owner.locator('[data-radix-popper-content-wrapper] input[type="time"]');
    await startTimeInput.fill('09:00');
    await startTimeInput.press('Enter');
    await waitForData(owner, sessionId, (data) => data.workshop.startTime === '09:00', 'the start time to be saved');
    ok('the session starts at 09:00');
    dialog = await openShareDialog(owner);
    await dialog.getByRole('switch', { name: 'Ablauf-Link aktivieren' }).click();
    const agendaField = dialog.getByRole('textbox', { name: 'Ablauf-Link' });
    await agendaField.waitFor();
    const agendaUrl = await agendaField.inputValue();
    expect(/\/a\/[A-Za-z0-9_-]+$/.test(agendaUrl), 'Ablauf-Link enabled');
    // Copy, preview and regenerate do not squeeze the link field (they wrap below it instead).
    const agendaFieldWidth = (await agendaField.boundingBox()).width;
    expect(agendaFieldWidth >= 220, `the Ablauf-Link field stays readable next to its buttons (${Math.round(agendaFieldWidth)} px)`);
    await closeDialog(owner, dialog);
    const agendaPage = await newPage('agenda', PHONE);
    const agendaData = agendaPage.waitForResponse((res) => /^\/api\/agenda\/[^/]+$/.test(new URL(res.url()).pathname));
    await agendaPage.goto(agendaUrl);
    await agendaPage.getByRole('heading', { level: 1, name: SESSION_TITLE }).waitFor();
    const agendaJson = await (await agendaData).text();
    const agendaPlan = JSON.parse(agendaJson).session.data;
    const agendaSecrets = [
      NOTES_TEXT,
      MATERIAL_TEXT,
      RESTRICTED_FIELD.value,
      `"${TEXT_FIELD_VALUE}"`,
      ...HALF_FIELDS.map((field) => field.value),
      PERSON_NAME,
      GUEST.name,
      TEAM_NAME,
      GROUP_TITLE,
      'userId',
      '"fieldValues"',
      '"fields"',
      '"teams"',
    ];
    const leaked = agendaSecrets.filter((secret) => agendaJson.includes(secret));
    expect(leaked.length === 0 && agendaPlan.persons.length === 0, `the agenda data has no notes, material, fields, people or group titles${leaked.length ? ` (found: ${leaked.join(', ')})` : ''}`);
    const firstRow = agendaPage.locator(`[data-agenda-row="${firstBlockId}"]`);
    const firstRowText = (await firstRow.innerText()).replace(/\s+/g, ' ');
    expect(firstRowText.includes(GUEST_EDIT_TITLE) && firstRowText.includes('09:00'), `row with time and title: "${firstRowText}"`);
    const pauseRowText = (await agendaPage.locator(`[data-agenda-row="${pauseBlock.id}"]`).innerText()).replace(/\s+/g, ' ');
    expect(
      pauseRowText.includes(`${PAUSE_DEFAULT_DURATION} Min.`) && pauseRowText.includes(PAUSE_CATEGORY),
      `row with duration and category: "${pauseRowText}"`,
    );
    const agendaText = await agendaPage.locator('body').innerText();
    expect(![NOTES_TEXT, MATERIAL_TEXT, RESTRICTED_FIELD.value, PERSON_NAME, TEAM_NAME].some((secret) => agendaText.includes(secret)), 'the page shows none of it either');

    // ── Wave 4: favourites and archive ────────────────────────────────
    step('Overview: a favourite is pinned at the top; archiving hides a session for this person only');
    await owner.goto(`${base}/`);
    const sessionLink = (title) => owner.getByRole('link', { name: title, exact: true });
    await sessionLink(MCP_SESSION_TITLE).waitFor();
    await sessionLink(SESSION_TITLE).waitFor();
    const topOf = async (title) => (await sessionLink(title).boundingBox()).y;
    // Favour whichever session is listed second, so the pin is visible.
    const [upper, lower] = (await topOf(MCP_SESSION_TITLE)) < (await topOf(SESSION_TITLE)) ? [MCP_SESSION_TITLE, SESSION_TITLE] : [SESSION_TITLE, MCP_SESSION_TITLE];
    await owner.getByRole('button', { name: `„${lower}“ als Favorit`, exact: true }).click();
    await owner.getByRole('heading', { name: 'Favoriten' }).waitFor();
    await waitFor(async () => (await topOf(lower)) < (await topOf(upper)), { what: 'the favourite to move to the top' });
    ok(`„${lower}“ is pinned under „Favoriten“`);
    const favoriteId = lower === SESSION_TITLE ? sessionId : created.sessionId;
    expect(
      (await apiGet(owner, '/sessions')).body.sessions.find((entry) => entry.id === favoriteId)?.favorite === true,
      'the favourite is saved',
    );
    await owner.getByRole('button', { name: `Aktionen für „${SESSION_TITLE}“`, exact: true }).click();
    await owner.getByRole('menuitem', { name: 'Archivieren', exact: true }).click();
    await sessionLink(SESSION_TITLE).waitFor({ state: 'detached' });
    ok(`„${SESSION_TITLE}“ archived: gone from the list`);
    const guestRowAfterArchive = (await apiGet(guest, '/sessions')).body.sessions.find((entry) => entry.id === sessionId);
    expect(guestRowAfterArchive?.archivedAt === null && guestRowAfterArchive?.favorite === false, 'for the second person it is neither archived nor a favourite');
    await owner.getByRole('radio', { name: /Archiv\s*1/ }).click();
    await owner.getByText(/Das Archiv gilt nur für dich/).waitFor();
    await sessionLink(SESSION_TITLE).waitFor();
    ok('the „Archiv“ filter lists it');
    await owner.getByRole('button', { name: `„${SESSION_TITLE}“ aus dem Archiv holen`, exact: true }).click();
    await waitFor(async () => (await apiGet(owner, '/sessions')).body.sessions.find((entry) => entry.id === sessionId)?.archivedAt === null, {
      what: 'the session to be restored',
    });
    await owner.goto(`${base}/`);
    await sessionLink(SESSION_TITLE).waitFor();
    expect((await owner.getByRole('radio', { name: /Archiv/ }).count()) === 0, 'restored: back in the overview, the archive filter is gone');

    // ── Wave 5: unlinking only without access ─────────────────────────
    step('Mitwirkende: no „Verknüpfung lösen“ for a person linked to an account with access');
    await owner.goto(`${base}/s/${sessionId}`);
    await owner.locator('input[data-session-title-input]').waitFor();
    peopleTool = await openTool(owner, 'people');
    const linkedRow = peopleTool.locator('[data-tool-item][data-person-id]', { hasText: GUEST.name }).first();
    await linkedRow.locator('[data-tool-row]').click();
    const linkedForm = peopleTool.getByRole('form', { name: 'Person bearbeiten', exact: true });
    await linkedForm.locator('[data-account-box="linked"]').getByText(`Verknüpft mit dem Konto „${GUEST.name}“`, { exact: true }).waitFor();
    ok(`the view names the account („Verknüpft mit dem Konto „${GUEST.name}““, the members are loaded)`);
    expect((await linkedForm.getByRole('button', { name: 'Verknüpfung lösen', exact: true }).count()) === 0, 'the view offers no „Verknüpfung lösen“');
    await linkedForm.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await linkedForm.waitFor({ state: 'detached' });
    const linkedMenu = await openRowMenu(owner, peopleTool, GUEST.name);
    expect((await linkedMenu.getByRole('menuitem', { name: 'Verknüpfung lösen', exact: true }).count()) === 0, 'and neither does the row’s „…“');
    await owner.keyboard.press('Escape');
    await linkedMenu.waitFor({ state: 'detached' });

    // ── Wave 5: a session for the new features ────────────────────────
    step('Wave 5: a session with people, teams and a restricted field; an editor and a viewer');
    const viewerAccount = await nodeApi(owner, 'POST', '/admin/users', { name: VIEWER.name, email: VIEWER.email, role: 'user', password: PASSWORD });
    expect(viewerAccount.status === 201, `a third account „${VIEWER.name}“`);
    const w5Created = await nodeApi(owner, 'POST', '/sessions', { data: W5_PLAN });
    expect(w5Created.status === 201, `session „${W5_TITLE}“ created`);
    const w5Id = w5Created.body.session.id;
    expect((await nodeApi(owner, 'PUT', `/sessions/${w5Id}/shares/${guestId}`, { permission: 'edit' })).status === 200, `${GUEST.name} may edit it`);
    expect((await nodeApi(owner, 'PUT', `/sessions/${w5Id}/shares/${viewerAccount.body.user.id}`, { permission: 'view' })).status === 200, `${VIEWER.name} may view it`);
    const w5Item = (data, id) => allItems(data).find((item) => item.id === id);
    const w5Card = (page, id) => page.locator(`[data-item-id="${id}"] .block-card`).first();
    await owner.goto(`${base}/s/${w5Id}`);
    await owner.locator('input[data-block-id="w5-b3"]').waitFor();

    // ── Wave 5: drag and drop from „Mitwirkende“ ──────────────────────
    step('Drag and drop with the mouse: person → team, person → block, team → block');
    peopleTool = await openTool(owner, 'people');
    const annaHandle = peopleTool.locator('[data-person-drag="w5-anna"]');
    await annaHandle.waitFor();
    const overTeam = await dragPeople(owner, annaHandle, peopleTool.locator('[data-team-id="w5-mod"]'), async () =>
      owner.locator('[data-team-drop="w5-mod"]').getAttribute('data-drop-state'),
    );
    expect(overTeam === 'add', `while hovering, the team „${W5_TEAMS.mod}“ is marked as target (${overTeam})`);
    await waitForData(owner, w5Id, (data) => data.persons.find((p) => p.id === 'w5-anna')?.teamId === 'w5-mod', 'the person to join the team');
    ok(`„${W5_PEOPLE.anna}“ → team „${W5_TEAMS.mod}“: saved`);
    await peopleTool.getByRole('group', { name: W5_TEAMS.mod, exact: true }).getByText(W5_PEOPLE.anna, { exact: true }).waitFor();
    ok('„Mitwirkende“ lists the person under the team');

    const overBlock = await dragPeople(owner, peopleTool.locator('[data-person-drag="w5-anna"]'), w5Card(owner, 'w5-b2'), async () => ({
      drop: await w5Card(owner, 'w5-b2').getAttribute('data-people-drop'),
      chip: (await owner.locator('[data-people-drop-chip]').allTextContents()).join(' '),
    }));
    expect(overBlock.drop === 'add' && overBlock.chip.includes(W5_PEOPLE.anna), `while hovering, the card shows „${overBlock.chip}“`);
    await waitForData(owner, w5Id, (data) => (w5Item(data, 'w5-b2').personIds ?? []).includes('w5-anna'), 'the person to be assigned');
    ok(`„${W5_PEOPLE.anna}“ → block „Diskussion“: saved`);

    await dragPeople(owner, peopleTool.locator('[data-team-drag="w5-tech"]'), w5Card(owner, 'w5-b3'));
    await waitForData(
      owner,
      w5Id,
      (data) => ['w5-ben', 'w5-cem'].every((id) => (w5Item(data, 'w5-b3').personIds ?? []).includes(id)),
      'the team to be assigned',
    );
    await owner.locator('[data-item-id="w5-b3"] [data-team-pill="w5-tech"]').first().waitFor();
    ok(`team „${W5_TEAMS.tech}“ → block „Abschluss“: both members saved, the card shows the team pill`);

    // ── Wave 5: „+“ on a card ─────────────────────────────────────────
    step('The „+“ on a card assigns a person and creates a new one');
    const b1Card = w5Card(owner, 'w5-b1');
    const plusButton = owner.locator('[data-item-id="w5-b1"] [data-person-add]').first();
    await owner.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await owner.mouse.move(5, 5);
    await waitFor(async () => Number(await plusButton.evaluate((el) => getComputedStyle(el).opacity)) === 0, { what: 'the „+“ to be invisible at rest' });
    ok('the „+“ is invisible at rest');
    await b1Card.hover({ position: { x: 300, y: 40 } });
    await waitFor(async () => Number(await plusButton.evaluate((el) => getComputedStyle(el).opacity)) === 1, { what: 'the „+“ to appear on hover' });
    await plusButton.click();
    const picker = owner.getByRole('dialog', { name: 'Mitwirkende für „Eröffnung“' });
    await picker.waitFor();
    await picker.getByRole('option', { name: W5_PEOPLE.ben, exact: true }).click();
    await waitForData(owner, w5Id, (data) => (w5Item(data, 'w5-b1').personIds ?? []).includes('w5-ben'), 'the picked person to be assigned');
    ok(`picked „${W5_PEOPLE.ben}“: saved`);
    const pickerSearch = picker.getByRole('combobox', { name: 'Mitwirkende suchen oder neu anlegen' });
    await pickerSearch.fill(W5_PEOPLE.hanna);
    await picker.getByRole('option', { name: `„${W5_PEOPLE.hanna}“ als neue Person anlegen und eintragen`, exact: true }).waitFor();
    await pickerSearch.press('Enter');
    const hannaData = await waitForData(
      owner,
      w5Id,
      (data) => {
        const hanna = data.persons.find((p) => p.name === W5_PEOPLE.hanna);
        return !!hanna && (w5Item(data, 'w5-b1').personIds ?? []).includes(hanna.id);
      },
      'the new person to be created and assigned',
    );
    expect(!hannaData.persons.find((p) => p.name === W5_PEOPLE.hanna).teamId, `„${W5_PEOPLE.hanna}“ created (no team) and assigned`);
    await closePicker(owner, picker);

    // ── Wave 5: „Breite Ansicht“ ──────────────────────────────────────
    step('„Breite Ansicht“: a wider column at 1600 px, nothing changes at 390 px');
    const ownerWide = await newPage('owner-1600', { viewport: { width: 1600, height: 1000 }, storageState: await owner.context().storageState() });
    await ownerWide.goto(`${base}/s/${w5Id}`);
    await ownerWide.locator('[data-item-id="w5-b2"] .block-card').first().waitFor();
    const normalBoxes = await columnAndCard(ownerWide, 'w5-b2');
    expect(normalBoxes.column <= 1024, `1600 px, normal view: column ${normalBoxes.column} px, card ${normalBoxes.card} px`);
    const wideSetup = await openTool(ownerWide, 'setup');
    const wideSwitch = wideSetup.getByRole('switch', { name: 'Breite Ansicht', exact: true });
    expect((await wideSwitch.getAttribute('aria-checked')) === 'false', '„Breite Ansicht“ (in „Session einrichten“) is off');
    await wideSwitch.click();
    await waitForData(ownerWide, w5Id, (data) => data.layout?.wide === true, '„Breite Ansicht“ to be saved');
    ok('switched on: layout.wide is saved in the session');
    await closeTool(ownerWide, 'setup');
    await ownerWide.locator('[data-testid="timeline-content"][data-wide-view]').waitFor();
    const wideBoxes = await columnAndCard(ownerWide, 'w5-b2');
    expect(
      wideBoxes.column > 1024 && wideBoxes.card > normalBoxes.card + 100,
      `1600 px, wide view: column ${wideBoxes.column} px, card ${wideBoxes.card} px (wider than ${normalBoxes.card} px)`,
    );
    const phoneWide = await newPage('owner-phone-wide', { ...PHONE, storageState: await owner.context().storageState() });
    await phoneWide.goto(`${base}/s/${w5Id}`);
    await phoneWide.locator('[data-item-id="w5-b2"] .block-card').first().waitFor();
    await phoneWide.locator('[data-testid="timeline-content"][data-wide-view]').waitFor();
    const phoneBoxes = await columnAndCard(phoneWide, 'w5-b2');
    expect(phoneBoxes.card <= 358 && phoneBoxes.scrollWidth <= 390, `390 px with „Breite Ansicht“ on: card ${phoneBoxes.card} px, page ${phoneBoxes.scrollWidth} px wide (unchanged)`);
    await phoneWide.context().close();
    await ownerWide.context().close();
    await owner.locator('[data-testid="timeline-content"][data-wide-view]').waitFor({ timeout: POLL_TIMEOUT_MS });
    ok('the owner’s other planner takes over the setting by polling');

    // ── Wave 5: history ───────────────────────────────────────────────
    step('History: the owner captures a version; the editor changes things; the activity names them');
    const ownerActivity = await nodeApi(owner, 'GET', `/sessions/${w5Id}/activity`);
    const ownerTypes = ownerActivity.body.entries.flatMap((entry) => entry.changes.map((change) => change.type));
    expect(
      ['person.team', 'item.persons', 'person.added', 'layout.wide'].every((type) => ownerTypes.includes(type)),
      `the activity log holds the drags, the „+“ and the setting (${[...new Set(ownerTypes)].join(', ')})`,
    );
    let historySheet = await openHistory(owner);
    await historySheet.getByRole('tab', { name: 'Versionen', exact: true }).click();
    await historySheet.locator('[data-version-name]').fill(W5_VERSION);
    await historySheet.locator('[data-version-create]').click();
    await historySheet.locator('[data-version-id]', { hasText: W5_VERSION }).first().waitFor();
    const captured = (await nodeApi(owner, 'GET', `/sessions/${w5Id}/versions`)).body.versions.find((v) => v.name === W5_VERSION);
    expect(captured?.kind === 'manual', `version „${W5_VERSION}“ captured (manual)`);
    const capturedData = (await nodeApi(owner, 'GET', `/sessions/${w5Id}/versions/${captured.id}`)).body.data;
    expect(
      capturedData.layout?.wide === true && (w5Item(capturedData, 'w5-b2').personIds ?? []).includes('w5-anna'),
      'it holds „Breite Ansicht“ and the assignments',
    );
    await owner.keyboard.press('Escape');
    await historySheet.waitFor({ state: 'detached' });
    // The owner changes the restricted value afterwards (as from another device).
    const beforeSecret = await nodeApi(owner, 'GET', `/sessions/${w5Id}`);
    const secretChanged = structuredClone(beforeSecret.body.session.data);
    w5Item(secretChanged, 'w5-b1').fieldValues['w5-secret'] = W5_SECRET.after;
    expect(
      (await nodeApi(owner, 'PUT', `/sessions/${w5Id}`, { data: secretChanged, baseVersion: beforeSecret.body.session.version })).status === 200,
      'the owner changes the restricted value after the version',
    );

    await guest.goto(`${base}/s/${w5Id}`);
    const guestB2 = guest.locator('input[data-block-id="w5-b2"]');
    await guestB2.waitFor();
    const guestMore = await openMoreMenu(guest);
    expect((await guestMore.getByRole('menuitem', { name: /^Verlauf und Versionen/ }).count()) === 1, 'the editor has „…“ › „Verlauf und Versionen“');
    await guest.keyboard.press('Escape');
    await guestMore.waitFor({ state: 'detached' });
    await guestB2.fill(W5_RENAMED);
    await guestB2.blur();
    await waitForData(guest, w5Id, (data) => w5Item(data, 'w5-b2').title === W5_RENAMED, 'the editor’s rename to be saved');
    await w5Card(guest, 'w5-b2').hover({ position: { x: 300, y: 40 } });
    await guest.locator('[data-item-id="w5-b2"] [data-person-add]').first().click();
    const guestPicker = guest.getByRole('dialog', { name: `Mitwirkende für „${W5_RENAMED}“` });
    await guestPicker.getByRole('option', { name: W5_PEOPLE.anna, exact: true }).click();
    await waitForData(guest, w5Id, (data) => !(w5Item(data, 'w5-b2').personIds ?? []).includes('w5-anna'), 'the editor’s unassignment to be saved');
    await closePicker(guest, guestPicker);
    const guestSetup = await openTool(guest, 'setup');
    await guestSetup.getByRole('switch', { name: 'Breite Ansicht', exact: true }).click();
    await waitForData(guest, w5Id, (data) => data.layout === undefined, 'the editor to switch „Breite Ansicht“ off');
    await closeTool(guest, 'setup');
    const storedAfterEditor = await sessionData(owner, w5Id);
    expect(w5Item(storedAfterEditor, 'w5-b1').fieldValues?.['w5-secret'] === W5_SECRET.after, 'the editor’s saves keep the hidden value');
    ok(`the editor renamed „Diskussion“, took „${W5_PEOPLE.anna}“ off it with the „+“ and switched „Breite Ansicht“ off`);

    historySheet = await openHistory(owner);
    await historySheet.getByRole('tab', { name: 'Aktivität', exact: true }).click();
    const guestEntry = historySheet.locator('[data-activity-entry]', { hasText: GUEST.name }).first();
    await guestEntry.waitFor();
    const guestEntryText = (await guestEntry.innerText()).replace(/\s+/g, ' ');
    expect(
      guestEntryText.includes(`„Diskussion“ umbenannt in „${W5_RENAMED}“`) &&
        guestEntryText.includes(`${W5_PEOPLE.anna} bei „`) &&
        guestEntryText.includes('ausgetragen') &&
        guestEntryText.includes('Breite Ansicht ausgeschaltet'),
      `the activity names ${GUEST.name} and the changes: "${guestEntryText.slice(0, 220)}"`,
    );
    await owner.keyboard.press('Escape');
    await historySheet.waitFor({ state: 'detached' });

    step('History: a viewer has no entry point and gets 403; the editor outside the field’s audience sees nothing of it');
    const viewer = await newPage('viewer');
    await viewer.goto(`${base}/login`);
    await viewer.getByLabel('E-Mail-Adresse').fill(VIEWER.email);
    await viewer.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
    await viewer.getByRole('button', { name: 'Anmelden', exact: true }).click();
    await viewer.waitForURL(`${base}/`);
    await viewer.goto(`${base}/s/${w5Id}`);
    await viewer.getByText('Nur lesen.', { exact: true }).waitFor();
    await viewer.getByText(W5_RENAMED, { exact: true }).first().waitFor();
    await viewer.keyboard.press('Shift+V');
    await sleep(500);
    expect((await viewer.locator('[data-history-sheet]').count()) === 0, 'the viewer: Shift+V opens nothing');
    const viewerMore = await openMoreMenu(viewer);
    expect(
      (await viewerMore.getByRole('menuitem', { name: /^Verlauf und Versionen/ }).count()) === 0 &&
        (await viewerMore.getByRole('menuitem', { name: /^Als Session-Vorlage speichern/ }).count()) === 0,
      'the viewer’s „…“ has no „Verlauf und Versionen“ and no „Als Session-Vorlage speichern …“',
    );
    await viewer.keyboard.press('Escape');
    await viewerMore.waitFor({ state: 'detached' });
    expect((await viewer.locator('[data-planner-tools]').count()) === 0, 'the viewer has no tool bar');
    for (const apiPath of ['activity', 'versions', `versions/${captured.id}`, `versions/${captured.id}/compare`]) {
      const res = await nodeApi(viewer, 'GET', `/sessions/${w5Id}/${apiPath}`);
      expect(res.status === 403 && res.body?.error === 'forbidden', `viewer: GET …/${apiPath} → ${res.status}`);
    }

    const secretTexts = [W5_SECRET.name, W5_SECRET.before, W5_SECRET.after, 'w5-secret'];
    const leaks = (body) => secretTexts.filter((secret) => JSON.stringify(body).includes(secret));
    const ownerCompare = await nodeApi(owner, 'GET', `/sessions/${w5Id}/versions/${captured.id}/compare`);
    const ownerLog = await nodeApi(owner, 'GET', `/sessions/${w5Id}/activity`);
    expect(
      JSON.stringify(ownerCompare.body).includes(W5_SECRET.name) && JSON.stringify(ownerLog.body).includes(W5_SECRET.name),
      `the owner sees the restricted field („${W5_SECRET.name}“) in compare and activity (no values)`,
    );
    expect(!JSON.stringify(ownerLog.body).includes(W5_SECRET.after), 'even the owner’s activity holds no field value');
    for (const apiPath of ['activity', `versions/${captured.id}`, `versions/${captured.id}/compare`]) {
      const res = await nodeApi(guest, 'GET', `/sessions/${w5Id}/${apiPath}`);
      const found = leaks(res.body);
      expect(res.status === 200 && found.length === 0, `editor: GET …/${apiPath} has nothing of the restricted field${found.length ? ` (found: ${found.join(', ')})` : ''}`);
    }
    await guest.goto(`${base}/s/${w5Id}/versions/${captured.id}`);
    await guest.locator('[data-version-preview-banner]').getByText('Vorschau.', { exact: true }).waitFor();
    await guest.getByText('Diskussion', { exact: true }).first().waitFor();
    const previewText = await guest.locator('body').innerText();
    expect(!secretTexts.some((secret) => previewText.includes(secret)), 'the editor’s version preview shows the old state without the restricted field');
    await guest.goto(`${base}/s/${w5Id}`);
    await guest.locator('input[data-block-id="w5-b2"]').waitFor();

    step('History: the owner restores the version; both planners show it; the state before is kept as a version');
    historySheet = await openHistory(owner);
    await historySheet.getByRole('tab', { name: 'Versionen', exact: true }).click();
    await historySheet.getByRole('button', { name: `${W5_VERSION} wiederherstellen`, exact: true }).click();
    const restoreDialog = owner.locator('[data-restore-dialog]');
    await restoreDialog.getByText(/Änderungen? gegenüber dem aktuellen Stand/).waitFor();
    await restoreDialog.locator('[data-restore-confirm]').click();
    const restoredToast = owner.locator('[data-sonner-toast]', { hasText: `Version „${W5_VERSION}“ wiederhergestellt.` }).first();
    await restoredToast.waitFor();
    expect((await restoredToast.getByRole('button', { name: 'Rückgängig', exact: true }).count()) === 1, '„Version … wiederhergestellt.“ with „Rückgängig“');
    if (await historySheet.count()) {
      await owner.keyboard.press('Escape');
      await historySheet.waitFor({ state: 'detached' });
    }
    await waitFor(async () => (await owner.locator('input[data-block-id="w5-b2"]').inputValue()) === 'Diskussion', { what: 'the owner’s planner to show the old title' });
    const restored = await sessionData(owner, w5Id);
    expect(
      w5Item(restored, 'w5-b2').title === 'Diskussion' &&
        (w5Item(restored, 'w5-b2').personIds ?? []).includes('w5-anna') &&
        restored.layout?.wide === true &&
        w5Item(restored, 'w5-b1').fieldValues?.['w5-secret'] === W5_SECRET.before,
      'stored: the old title, the assignment and „Breite Ansicht“ are back (the owner restores the hidden value too)',
    );
    await owner.locator('[data-testid="timeline-content"][data-wide-view]').waitFor();
    await waitFor(async () => (await guest.locator('input[data-block-id="w5-b2"]').inputValue()) === 'Diskussion', {
      timeout: POLL_TIMEOUT_MS,
      interval: 500,
      what: 'the editor’s planner to show the restored state',
    });
    await guest.locator('[data-sonner-toast]', { hasText: `${OWNER.name} hat die Version „${W5_VERSION}“ wiederhergestellt.` }).first().waitFor();
    await guest.locator('[data-testid="timeline-content"][data-wide-view]').waitFor();
    ok('the editor’s planner shows the restored state, with a notice who restored it');
    const afterRestore = (await nodeApi(owner, 'GET', `/sessions/${w5Id}/versions`)).body.versions;
    const beforeRestore = afterRestore.find((v) => v.kind === 'before_restore');
    expect(beforeRestore?.restoredFrom?.id === captured.id, 'a version „Vor Wiederherstellung“ holds the state before');
    const beforeRestoreData = (await nodeApi(owner, 'GET', `/sessions/${w5Id}/versions/${beforeRestore.id}`)).body.data;
    expect(w5Item(beforeRestoreData, 'w5-b2').title === W5_RENAMED && beforeRestoreData.layout === undefined, 'with the editor’s changes in it');

    // ── Wave 6: the planner's tools ───────────────────────────────────
    step('Tools (1440 px): a labelled tool bar; „Hinzufügen“ opens below the header, the header stays put');
    const w6Created = await nodeApi(owner, 'POST', '/sessions', { data: W6_PLAN });
    expect(w6Created.status === 201, `session „${W6_TITLE}“ created`);
    const w6Id = w6Created.body.session.id;
    expect((await nodeApi(owner, 'PUT', `/sessions/${w6Id}/shares/${guestId}`, { permission: 'edit' })).status === 200, `${GUEST.name} may edit it`);
    const w6Ids = (data) => (data.items ?? []).map((item) => item.id);
    const desk = await newPage('owner-1440', { viewport: { width: 1440, height: 900 }, storageState: await owner.context().storageState() });
    await desk.goto(`${base}/s/${w6Id}`);
    await desk.locator('input[data-block-id="w6-b3"]').waitFor();
    const toolLabels = (await desk.locator('[data-planner-tool]').allInnerTexts()).map((text) => text.trim());
    expect(JSON.stringify(toolLabels) === JSON.stringify(['Hinzufügen', 'Mitwirkende', 'Einrichten']), `three labelled tools: ${toolLabels.join(' · ')}`);
    await closeTool(desk, 'people').catch(() => {});
    for (const tool of ['add', 'people', 'setup']) {
      const button = desk.locator(`[data-planner-tool="${tool}"]`);
      if ((await button.getAttribute('aria-expanded')) === 'true') await button.click();
    }
    const titleBox = () => desk.locator('input[data-session-title-input]').boundingBox();
    const titleBefore = await titleBox();
    const deskAdd = await openTool(desk, 'add');
    await sleep(300);
    const titleAfter = await titleBox();
    const chromeBox = await desk.locator('[data-planner-chrome]').boundingBox();
    const panelBox = await desk.locator('#planner-tool-panel').boundingBox();
    expect(Math.abs(titleBefore.x - titleAfter.x) < 1, `the title stays at x = ${Math.round(titleAfter.x)} px when the panel opens`);
    expect(panelBox.y >= chromeBox.y + chromeBox.height - 1, `the panel starts below the header (${Math.round(panelBox.y)} ≥ ${Math.round(chromeBox.y + chromeBox.height)} px)`);

    step('„Hinzufügen“: two clicks append two blocks at the end; the panel stays open, the last card is in view');
    const talkRow = deskAdd.locator('[data-tool-row][data-category-id="w6-talk"]');
    await talkRow.click();
    await talkRow.click();
    const appended = await waitForData(desk, w6Id, (data) => data.items.length === 5, 'two appended blocks');
    expect(
      JSON.stringify(w6Ids(appended).slice(0, 3)) === JSON.stringify(['w6-b1', 'w6-b2', 'w6-b3']) &&
        appended.items.slice(3).every((item) => item.blockTypeId === 'w6-talk' && item.duration === 20),
      'both at the end, as „Vortrag“ with its 20 minutes',
    );
    expect((await desk.locator('[data-planner-tool="add"]').getAttribute('aria-expanded')) === 'true', 'the panel is still open');
    const lastId = w6Ids(appended).pop();
    await waitFor(
      async () => {
        const box = await desk.locator(`[data-item-id="${lastId}"]`).first().boundingBox();
        return !!box && box.y >= 0 && box.y + box.height <= 900;
      },
      { what: 'the last card to be scrolled into view' },
    );
    ok('the new card is in view');

    step('„…“: CSV download, „Verlauf und Versionen“; Escape closes the sheet and the focus is back on „Weitere Aktionen“');
    const deskMenu = await openMoreMenu(desk);
    const [csv] = await Promise.all([desk.waitForEvent('download'), deskMenu.getByRole('menuitem', { name: 'Als Tabelle (CSV)', exact: true }).click()]);
    expect(/\.csv$/.test(csv.suggestedFilename()), `the CSV download starts (${csv.suggestedFilename()})`);
    const deskSheet = await openHistory(desk);
    await sleep(200);
    await desk.keyboard.press('Escape');
    await deskSheet.waitFor({ state: 'detached' });
    expect(await desk.evaluate(() => document.activeElement?.hasAttribute('data-more-menu-trigger') ?? false), 'the focus is back on „Weitere Aktionen“');

    step('Escape never leaves the session: three in a panel, three in the plan');
    const deskPeople = await openTool(desk, 'people');
    await deskPeople.locator('[data-tool-row]').first().focus();
    for (let i = 0; i < 3; i += 1) await desk.keyboard.press('Escape');
    await sleep(300);
    expect((await desk.locator('[data-planner-tool="people"]').getAttribute('aria-expanded')) === 'false', 'the first Escape closed „Mitwirkende“');
    await desk.locator('input[data-block-id="w6-b2"]').focus();
    for (let i = 0; i < 3; i += 1) await desk.keyboard.press('Escape');
    await sleep(300);
    expect(new URL(desk.url()).pathname === `/s/${w6Id}`, `still on /s/${w6Id}`);

    step('The last panel opens again after a reload; an empty session opens „Hinzufügen“');
    await openTool(desk, 'setup');
    await desk.reload();
    await desk.locator('input[data-block-id="w6-b3"]').waitFor();
    await waitFor(async () => (await desk.locator('[data-planner-tool="setup"]').getAttribute('aria-expanded')) === 'true', { what: '„Session einrichten“ to open again' });
    ok('„Session einrichten“ is open again');
    const emptyCreated = await nodeApi(owner, 'POST', '/sessions', { data: { ...W6_PLAN, workshop: { ...W6_PLAN.workshop, title: 'E2E leer' }, items: [] } });
    await desk.goto(`${base}/s/${emptyCreated.body.session.id}`);
    await waitFor(async () => (await desk.locator('[data-planner-tool="add"]').getAttribute('aria-expanded').catch(() => null)) === 'true', { what: '„Hinzufügen“ to open in an empty session' });
    ok('an empty session opens with „Hinzufügen“');

    step('Live keeps the tools: add a block and assign a person during Live; collapse and expand the bar in Live');
    await desk.goto(`${base}/s/${w6Id}`);
    await desk.locator('input[data-block-id="w6-b3"]').waitFor();
    const liveAdd = await openTool(desk, 'add');
    await desk.getByRole('button', { name: 'Live-Modus starten', exact: true }).click();
    const deskLive = desk.locator('[data-live-bar]');
    await deskLive.waitFor();
    expect((await desk.locator('[data-planner-tool="add"]').getAttribute('aria-expanded')) === 'true', 'the tool bar and „Hinzufügen“ stay as they were');
    const beforeLiveAdd = (await sessionData(desk, w6Id)).items.length;
    await liveAdd.locator('[data-tool-row][data-category-id="w6-break"]').click();
    await waitForData(desk, w6Id, (data) => data.items.length === beforeLiveAdd + 1 && data.items.at(-1).blockTypeId === 'w6-break', 'a block added during Live');
    ok('a „Kaffeepause“ block added during Live');
    const livePeople = await openTool(desk, 'people');
    await dragPeople(desk, livePeople.locator('[data-person-drag="w6-p0"]'), desk.locator('[data-item-id="w6-b2"] .block-card').first());
    await waitForData(desk, w6Id, (data) => (data.items.find((item) => item.id === 'w6-b2').personIds ?? []).includes('w6-p0'), 'a person assigned during Live');
    ok('„Ada“ dragged onto „Arbeitsphase“ during Live');
    await desk.locator('[data-tools-collapse]').click();
    const handle = desk.locator('[data-tools-expand]');
    await handle.waitFor();
    expect((await desk.locator('[data-tools-bar]').isVisible()) === false, 'collapsed: only the handle at the left edge is left');
    await waitFor(() => handle.evaluate((el) => el === document.activeElement), { what: 'the focus on „Werkzeugleiste ausklappen“' });
    await handle.click();
    await desk.locator('[data-tools-bar]').waitFor();
    ok('collapsed and expanded again without leaving Live');
    await deskLive.getByRole('button', { name: 'Live-Modus für alle beenden', exact: true }).click();
    await deskLive.waitFor({ state: 'detached' });
    expect(await desk.locator('[data-tools-bar]').isVisible(), 'after Live the tool bar is still there');

    step('Merge: „Bea“ (no account) is merged with the account of Bea Berg via „Mitwirkende“ › „…“');
    const mergePeople = await openTool(desk, 'people');
    const beaMenu = await openRowMenu(desk, mergePeople, W6_PLAIN_BEA);
    await beaMenu.getByRole('menuitem', { name: 'Mit Konto zusammenlegen …', exact: true }).click();
    const mergeView = mergePeople.locator('[data-panel-view="merge"]');
    await mergeView.waitFor();
    await mergeView.locator('[data-merge-option]', { hasText: GUEST.name }).first().click();
    await mergeView.getByRole('button', { name: 'Zusammenlegen', exact: true }).click();
    const merged = await waitForData(
      desk,
      w6Id,
      (data) => data.persons.filter((person) => person.userId === guestId).length === 1 && data.persons.some((person) => person.id === 'w6-bea' && person.userId === guestId),
      '„Bea“ to be linked to the account',
    );
    expect(merged.persons.filter((person) => person.userId === guestId).length === 1, 'one person for the account: „Bea“ took over the link');

    step('Keyboard (1280 px): from the search of „Mitwirkende“, Tab reaches „Person hinzufügen“; ↓ moves through the rows, → reaches the „…“');
    await owner.goto(`${base}/s/${w6Id}`);
    await owner.locator('input[data-block-id="w6-b3"]').waitFor();
    const keyPeople = await openTool(owner, 'people');
    const peopleSearch = keyPeople.locator('input[type="search"]');
    await peopleSearch.focus();
    let presses = 0;
    while (presses < 3 && !(await owner.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Person hinzufügen'))) {
      await owner.keyboard.press('Tab');
      presses += 1;
    }
    expect(await owner.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Person hinzufügen'), `Tab reaches „Person hinzufügen“ in ${presses} presses`);
    await keyPeople.locator('[data-tool-row][tabindex="0"]').first().focus();
    const rowBefore = await owner.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    await owner.keyboard.press('ArrowDown');
    const rowAfter = await owner.evaluate(() => (document.activeElement?.hasAttribute('data-tool-row') ? document.activeElement.getAttribute('aria-label') : null));
    expect(!!rowAfter && rowAfter !== rowBefore, `↓ moves to the next row („${rowAfter}“)`);
    await owner.keyboard.press('ArrowRight');
    expect(await owner.evaluate(() => document.activeElement?.hasAttribute('data-row-menu-trigger') ?? false), '→ reaches the row’s „…“');

    step('Phone (390 px): bottom bar; „Hinzufügen“ docks and stays open; „Session einrichten“ is a dialog that Escape closes');
    const w6Phone = await newPage('owner-phone-tools', { ...PHONE, storageState: await owner.context().storageState() });
    await w6Phone.goto(`${base}/s/${w6Id}`);
    await w6Phone.locator('[data-tools-bar="bottom"]').waitFor();
    const phoneAdd = await openTool(w6Phone, 'add');
    expect((await w6Phone.locator('#planner-tool-panel').getAttribute('data-tool-placement')) === 'dock', '„Hinzufügen“ is a dock above the bar');
    const phoneBefore = (await sessionData(w6Phone, w6Id)).items.length;
    const phoneRow = phoneAdd.locator('[data-tool-row][data-category-id="w6-talk"]');
    await phoneRow.tap();
    await phoneRow.tap();
    await waitForData(w6Phone, w6Id, (data) => data.items.length === phoneBefore + 2, 'two blocks tapped in');
    expect((await w6Phone.locator('[data-planner-tool="add"]').getAttribute('aria-expanded')) === 'true', 'two taps append two blocks; the dock stays open');
    const phoneUrl = w6Phone.url();
    const setupDialog = await openTool(w6Phone, 'setup');
    await sleep(200);
    await w6Phone.keyboard.press('Escape');
    await setupDialog.waitFor({ state: 'detached' });
    expect(w6Phone.url() === phoneUrl, 'Escape closes the dialog; the URL is unchanged');
    await w6Phone.context().close();

    step('Phone sideways (844 × 390): the dock is at most 170 px high; a tapped block shows above it');
    const sideways = await newPage('owner-phone-landscape', { ...PHONE_LANDSCAPE, storageState: await owner.context().storageState() });
    await sideways.goto(`${base}/s/${w6Id}`);
    const sidewaysAdd = await openTool(sideways, 'add');
    const dockBox = await sideways.locator('#planner-tool-panel').boundingBox();
    expect(dockBox.height <= 170, `dock height ${Math.round(dockBox.height)} px`);
    const sidewaysBefore = (await sessionData(sideways, w6Id)).items.length;
    await sidewaysAdd.locator('[data-tool-row][data-category-id="w6-break"]').tap();
    const sidewaysData = await waitForData(sideways, w6Id, (data) => data.items.length === sidewaysBefore + 1, 'the tapped block');
    const sidewaysNew = w6Ids(sidewaysData).pop();
    await waitFor(
      async () => {
        const box = await sideways.locator(`[data-item-id="${sidewaysNew}"]`).first().boundingBox();
        const dock = await sideways.locator('#planner-tool-panel').boundingBox();
        return !!box && !!dock && box.y < dock.y && box.y + box.height > 0;
      },
      { what: 'the new block to show above the dock' },
    );
    ok('the new block shows above the dock');
    await sideways.context().close();

    step('Public link, logged out: no tool bar; ⇧C opens „…“ with print and downloads');
    const publicDesk = await newPage('public-desktop');
    await publicDesk.goto(publicUrl);
    await publicDesk.getByRole('heading', { level: 1, name: SESSION_TITLE }).waitFor();
    expect((await publicDesk.locator('[data-planner-tools]').count()) === 0, 'no tool bar');
    await publicDesk.locator('body').click({ position: { x: 5, y: 600 } });
    await publicDesk.keyboard.press('Shift+C');
    const publicMenu = publicDesk.getByRole('menu');
    await publicMenu.waitFor();
    for (const name of ['Drucken / PDF', 'Als Tabelle (CSV)', 'Daten sichern (JSON)']) {
      expect((await publicMenu.getByRole('menuitem', { name, exact: true }).count()) === 1, `„${name}“`);
    }
    await publicDesk.context().close();
    await desk.context().close();

    // ── Wave 6 (integration): a session made with „Neue Session“ ──────
    step('Wave 6: „Neue Session“ starts with Notizen and Regie side by side; empty, they are hidden at rest and shown on hover');
    await owner.goto(`${base}/`);
    await owner.getByRole('button', { name: 'Neue Session', exact: true }).first().click();
    await owner.waitForURL(/\/s\/[A-Za-z0-9]+$/);
    const w6iId = new URL(owner.url()).pathname.split('/').pop();
    const w6iFirstTitle = owner.locator('input[data-block-id]').first();
    await w6iFirstTitle.waitFor();
    await waitFor(() => w6iFirstTitle.evaluate((el) => el === document.activeElement), { what: 'the first block to get the cursor' });
    await w6iFirstTitle.fill(W6I_BLOCK);
    const w6iTitle = owner.locator('input[data-session-title-input]');
    await w6iTitle.fill(W6I_TITLE);
    await w6iTitle.press('Enter');
    const w6iData0 = await waitForData(
      owner,
      w6iId,
      (data) => data.workshop?.title === W6I_TITLE && data.items.length === 1 && data.items[0].title === W6I_BLOCK,
      'the new session to be saved',
    );
    const ownerUserId = (await apiGet(owner, '/auth/state')).body.user.id;
    const [regieField] = w6iData0.fields ?? [];
    expect(
      JSON.stringify(w6iData0.builtinFields) === JSON.stringify({ notes: { width: 'half' } }) &&
        (w6iData0.fields ?? []).length === 1 &&
        regieField.id === 'text-field' && regieField.name === 'Regie' && regieField.type === 'longtext' && regieField.width === 'half',
      'stored: „Notizen“ at half width and the own text field „Regie“ at half width',
    );
    expect(
      w6iData0.persons.length === 1 && w6iData0.persons[0].userId === ownerUserId && w6iData0.persons[0].name === OWNER.name,
      `the owner is listed under „Mitwirkende“ from the start („${w6iData0.persons[0]?.name}“, linked to the account)`,
    );
    const w6iBlockId = w6iData0.items[0].id;
    const w6iCard = owner.locator(`[data-item-id="${w6iBlockId}"]`).first();
    const textCell = (page, itemId, key) =>
      page.locator(`[data-item-id="${itemId}"] .card-text-field[${key === 'notes' ? 'data-builtin-field="notes"' : `data-field-id="${key}"`}]`).first();
    const notesCell = textCell(owner, w6iBlockId, 'notes');
    const regieCell = textCell(owner, w6iBlockId, 'text-field');
    const opacityOf = (locator) => locator.evaluate((el) => Number(getComputedStyle(el).opacity));
    await owner.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await owner.mouse.move(5, 5);
    await waitFor(async () => (await opacityOf(notesCell)) === 0 && (await opacityOf(regieCell)) === 0, {
      what: 'the empty „Notizen“ and „Regie“ to be hidden at rest',
    });
    expect(
      (await notesCell.getAttribute('data-field-state')) === 'ghost' && (await regieCell.getAttribute('data-field-state')) === 'ghost',
      'at rest both are empty editors in place with opacity 0',
    );
    const cardHeight = async () => (await w6iCard.locator('.block-card').first().boundingBox()).height;
    const restHeight = await cardHeight();
    await w6iCard.hover();
    await waitFor(async () => (await opacityOf(notesCell)) > 0.9 && (await opacityOf(regieCell)) > 0.9, { what: 'both to appear on hover' });
    const hoverHeight = await cardHeight();
    expect(Math.abs(hoverHeight - restHeight) < 1, `on hover both appear; the card keeps its height (${Math.round(restHeight)} px)`);
    const [notesBox, regieBox] = [await notesCell.boundingBox(), await regieCell.boundingBox()];
    expect(
      Math.abs(notesBox.y - regieBox.y) < 2 && regieBox.x >= notesBox.x + notesBox.width - 1 && Math.abs(notesBox.width - regieBox.width) < 4,
      `side by side at half width (${Math.round(notesBox.width)} and ${Math.round(regieBox.width)} px, same top)`,
    );
    const placeholders = [
      await notesCell.locator('textarea').getAttribute('placeholder'),
      await regieCell.locator('textarea').getAttribute('placeholder'),
    ].map((text) => (text ?? '').replace(/\u00a0/g, ' '));
    expect(JSON.stringify(placeholders) === JSON.stringify(['Notizen …', 'Regie …']), `placeholders „${placeholders.join('“ and „')}“`);

    step('Wave 6: typing right into „Notizen“ and „Regie“ on the card, without opening anything');
    const typeIntoCell = async (page, cell, text) => {
      await cell.locator('textarea').click();
      await waitFor(() => cell.locator('textarea').evaluate((el) => el === document.activeElement), { what: 'the cursor in the field' });
      await page.keyboard.type(text);
      // Escape leaves the field (it is saved); the session stays open.
      await page.keyboard.press('Escape');
    };
    await typeIntoCell(owner, notesCell, W6I_NOTES);
    await w6iCard.hover();
    await typeIntoCell(owner, regieCell, W6I_REGIE);
    expect((await owner.getByRole('dialog').count()) === 0, 'no dialog opened');
    await waitForData(
      owner,
      w6iId,
      (data) => data.items[0].notes === W6I_NOTES && data.items[0].fieldValues?.['text-field'] === W6I_REGIE,
      'both texts to be saved',
    );
    ok('both texts are saved');
    await owner.mouse.move(5, 5);
    await waitFor(
      async () => (await notesCell.getAttribute('data-field-state')) === 'preview' && (await regieCell.getAttribute('data-field-state')) === 'preview',
      { what: 'both to show their text' },
    );
    const regieText = await regieCell.innerText();
    expect(regieText.includes('Regie') && regieText.includes(W6I_REGIE), 'after leaving, „Regie“ shows its label and its text');
    expect(new URL(owner.url()).pathname === `/s/${w6iId}`, 'Escape left the fields; the session stays open');

    step('Wave 6: each tool opens and closes its panel (button, Escape); Escape in a row menu closes only the menu');
    for (const tool of ['add', 'people', 'setup']) {
      const button = owner.locator(`[data-planner-tool="${tool}"]`);
      const panel = owner.locator(`#tool-panel-${tool}`);
      if ((await button.getAttribute('aria-expanded')) === 'true') {
        await button.click();
        await panel.waitFor({ state: 'hidden' });
      }
      await button.click();
      await panel.waitFor();
      await button.click();
      await panel.waitFor({ state: 'hidden' });
      await button.click();
      await panel.locator('[data-tool-row]').first().focus();
      await owner.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      expect((await button.getAttribute('aria-expanded')) === 'false', `„${(await button.innerText()).trim()}“: opened and closed by its button, then closed by Escape`);
    }
    let w6iPeople = await openTool(owner, 'people');
    const ownerRowMenu = await openRowMenu(owner, w6iPeople, OWNER.name);
    await owner.keyboard.press('Escape');
    await ownerRowMenu.waitFor({ state: 'detached' });
    expect(
      (await owner.locator('[data-planner-tool="people"]').getAttribute('aria-expanded')) === 'true' && new URL(owner.url()).pathname === `/s/${w6iId}`,
      'Escape closed only the row menu; „Mitwirkende“ and the session stay open',
    );

    step('Wave 6: „…“ holds the colour scheme (Hell · Dunkel · System; the menu stays open) and the JSON export');
    const moreMenu = await openMoreMenu(owner);
    const isDark = () => owner.evaluate(() => document.documentElement.classList.contains('dark'));
    const themeNames = (await moreMenu.getByRole('menuitemradio').allInnerTexts()).map((text) => text.trim());
    expect(JSON.stringify(themeNames) === JSON.stringify(['Hell', 'Dunkel', 'System']), `„Farbschema“ under „Meine Ansicht“: ${themeNames.join(' · ')}`);
    const startedDark = await isDark();
    await moreMenu.getByRole('menuitemradio', { name: startedDark ? 'Hell' : 'Dunkel', exact: true }).click();
    await waitFor(async () => (await isDark()) !== startedDark, { what: 'the colour scheme to switch' });
    expect(await moreMenu.isVisible(), `switched to ${startedDark ? 'light' : 'dark'}; the menu stays open`);
    await moreMenu.getByRole('menuitemradio', { name: startedDark ? 'Dunkel' : 'Hell', exact: true }).click();
    await waitFor(async () => (await isDark()) === startedDark, { what: 'the colour scheme to switch back' });
    const [jsonDownload] = await Promise.all([
      owner.waitForEvent('download'),
      moreMenu.getByRole('menuitem', { name: 'Daten sichern (JSON)', exact: true }).click(),
    ]);
    const exported = JSON.parse(fs.readFileSync(await jsonDownload.path(), 'utf8'));
    const exportedPlan = exported.data ?? exported;
    expect(
      exportedPlan.workshop?.title === W6I_TITLE && (exportedPlan.fields ?? []).some((field) => field.name === 'Regie') && !JSON.stringify(exported).includes('"material"'),
      `the JSON export (${jsonDownload.suggestedFilename()}) holds the plan with „Regie“ and no built-in material`,
    );

    step('Wave 6: „Session einrichten“: field types Text, Links and Dateien (no one-line text); „Regie“ is edited there');
    let w6iSetup = await openTool(owner, 'setup');
    await w6iSetup.getByRole('button', { name: 'Feld hinzufügen', exact: true }).click();
    const typeForm = w6iSetup.getByRole('form', { name: 'Neues Feld', exact: true });
    for (const name of ['Text', 'Links', 'Dateien']) {
      expect((await typeForm.getByRole('radio', { name, exact: true }).count()) === 1, `type „${name}“ offered`);
    }
    expect((await typeForm.getByRole('radio', { name: /einzeilig|Langer Text/i }).count()) === 0, 'no „Text (einzeilig)“ and no „Langer Text“');
    await typeForm.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await typeForm.waitFor({ state: 'detached' });
    const regieMenu = await openRowMenu(owner, w6iSetup, 'Regie');
    await regieMenu.getByRole('menuitem', { name: 'Bearbeiten …', exact: true }).click();
    const regieForm = w6iSetup.getByRole('form', { name: 'Feld bearbeiten', exact: true });
    await regieForm.getByText('Ganze Breite', { exact: true }).click();
    await regieForm.getByRole('button', { name: 'Speichern', exact: true }).click();
    await regieForm.waitFor({ state: 'detached' });
    await waitForData(owner, w6iId, (data) => data.fields.find((field) => field.id === 'text-field')?.width === 'full', '„Regie“ at full width to be saved');
    await owner.mouse.move(5, 5);
    await waitFor(
      async () => {
        const [n, r] = [await notesCell.boundingBox(), await regieCell.boundingBox()];
        return !!n && !!r && r.y >= n.y + n.height - 1;
      },
      { what: '„Regie“ to move below „Notizen“' },
    );
    ok('„Regie“ at full width stands below „Notizen“ on the card');

    step('Wave 6: card menu and details dialog show each category with its colour stripe; „Keine Kategorie“ clears');
    const cssColors = (page, colors) =>
      page.evaluate(
        (list) =>
          list.map((color) => {
            const probe = document.createElement('span');
            probe.style.backgroundColor = color;
            document.body.appendChild(probe);
            const value = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return value;
          }),
        colors,
      );
    const categoryColors = await cssColors(owner, w6iData0.blockTypes.map((type) => type.color));
    const stripeColors = (container, role) =>
      container.getByRole(role).evaluateAll((els) =>
        els.map((el) => {
          const stripe = el.querySelector('[data-category-stripe]');
          return stripe ? getComputedStyle(stripe).backgroundColor : null;
        }),
      );
    await w6iCard.getByRole('button', { name: 'Kategorie wählen', exact: true }).click();
    let categoryMenu = owner.getByRole('menu');
    await categoryMenu.waitFor();
    const menuNames = (await categoryMenu.getByRole('menuitemradio').allInnerTexts()).map((text) => text.trim());
    expect(JSON.stringify(menuNames) === JSON.stringify([...DEFAULT_CATEGORIES, 'Keine Kategorie']), `card menu: ${menuNames.join(', ')}`);
    expect(
      JSON.stringify(await stripeColors(categoryMenu, 'menuitemradio')) === JSON.stringify([...categoryColors, null]),
      'every category has a stripe in its colour; „Keine Kategorie“ has none',
    );
    expect(
      (await categoryMenu.getByRole('menuitemradio', { name: 'Keine Kategorie', exact: true }).getAttribute('aria-checked')) === 'true',
      '„Keine Kategorie“ is checked for a block without category',
    );
    const [antrag, wahl] = w6iData0.blockTypes;
    await categoryMenu.getByRole('menuitemradio', { name: antrag.name, exact: true }).click();
    await waitForData(owner, w6iId, (data) => data.items.find((item) => item.id === w6iBlockId)?.blockTypeId === antrag.id, `„${antrag.name}“ to be saved`);
    const namedTrigger = w6iCard.getByRole('button', { name: `Kategorie: ${antrag.name}`, exact: true });
    await namedTrigger.waitFor();
    ok(`the card trigger is named „Kategorie: ${antrag.name}“`);
    await namedTrigger.click();
    categoryMenu = owner.getByRole('menu');
    await categoryMenu.getByRole('menuitemradio', { name: 'Keine Kategorie', exact: true }).click();
    await waitForData(owner, w6iId, (data) => data.items.find((item) => item.id === w6iBlockId)?.blockTypeId == null, 'the category to be cleared');
    ok('„Keine Kategorie“ cleared it');
    const catDialog = await openItemDialog(owner, w6iBlockId);
    const categoryBox = catDialog.getByRole('combobox', { name: 'Kategorie', exact: true });
    expect((await categoryBox.innerText()).trim() === 'Kategorie auswählen', 'the dialog shows „Kategorie auswählen“');
    await categoryBox.click();
    const listbox = owner.getByRole('listbox');
    await listbox.waitFor();
    const optionNames = (await listbox.getByRole('option').allInnerTexts()).map((text) => text.trim());
    expect(JSON.stringify(optionNames) === JSON.stringify([...DEFAULT_CATEGORIES, 'Keine Kategorie']), `dialog options: ${optionNames.join(', ')}`);
    expect(JSON.stringify(await stripeColors(listbox, 'option')) === JSON.stringify([...categoryColors, null]), 'with the same stripes');
    await listbox.getByRole('option', { name: wahl.name, exact: true }).click();
    const triggerStripe = categoryBox.locator('[data-category-stripe]');
    await triggerStripe.waitFor();
    expect((await triggerStripe.evaluate((el) => getComputedStyle(el).backgroundColor)) === categoryColors[1], `the trigger shows „${wahl.name}“ with its stripe`);
    await categoryBox.click();
    await owner.getByRole('listbox').getByRole('option', { name: 'Keine Kategorie', exact: true }).click();
    await waitFor(async () => (await categoryBox.innerText()).trim() === 'Kategorie auswählen' && (await triggerStripe.count()) === 0, {
      what: '„Keine Kategorie“ to clear the trigger',
    });
    await categoryBox.click();
    await owner.getByRole('listbox').getByRole('option', { name: wahl.name, exact: true }).click();
    await catDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await catDialog.waitFor({ state: 'detached' });
    await waitForData(owner, w6iId, (data) => data.items.find((item) => item.id === w6iBlockId)?.blockTypeId === wahl.id, `„${wahl.name}“ to be saved from the dialog`);
    ok(`the dialog saved „${wahl.name}“`);

    step('Wave 6: with „Hinzufügen“ open, a block template is dragged onto the plan');
    const w6iAdd = await openTool(owner, 'add');
    const templateRow = w6iAdd.locator('[data-tool-row][data-template-id]').first();
    await templateRow.waitFor();
    const templateName = (await templateRow.locator('[data-row-name]').innerText()).trim();
    await dragPeople(owner, templateRow, w6iCard.locator('.block-card').first());
    const withTemplate = await waitForData(owner, w6iId, (data) => data.items.length === 2, 'the template to be inserted');
    const templateItem = withTemplate.items[0];
    expect(
      withTemplate.items[1].id === w6iBlockId && templateItem.title === templateName,
      `„${templateItem.title}“ inserted before the block it was dropped on; the panel stays open (${await owner.locator('[data-planner-tool="add"]').getAttribute('aria-expanded')})`,
    );

    // ── Wave 6: persons for accounts with access ──────────────────────
    step('Wave 6: sharing lists the account under „Mitwirkende“ in both planners, without a conflict banner while the other one types');
    const doraAccount = await nodeApi(owner, 'POST', '/admin/users', { name: DORA.name, email: DORA.email, role: 'user', password: PASSWORD });
    expect(doraAccount.status === 201, `a fourth account „${DORA.name}“`);
    const doraId = doraAccount.body.user.id;
    const veraId = viewerAccount.body.user.id;
    const openShareFor = async (page) => {
      await page.getByRole('button', { name: /^Teilen/ }).click();
      const shareDialog = page.getByRole('dialog');
      await shareDialog.getByRole('heading', { name: `„${W6I_TITLE}“ teilen` }).waitFor();
      return shareDialog;
    };
    const shareWith = async (shareDialog, query, name) => {
      const search = shareDialog.getByRole('combobox', { name: 'Person hinzufügen' });
      await search.fill(query);
      await shareDialog.getByRole('option', { name: new RegExp(name) }).waitFor();
      await search.press('ArrowDown');
      await search.press('Enter');
      await shareDialog.getByRole('button', { name: `Zugriff von ${name}: Kann ansehen` }).waitFor();
    };
    let w6iShare = await openShareFor(owner);
    await shareWith(w6iShare, 'Bea', GUEST.name);
    await w6iShare.getByRole('button', { name: `Zugriff von ${GUEST.name}: Kann ansehen` }).click();
    await owner.getByRole('menuitemradio', { name: /Kann bearbeiten/ }).click();
    await w6iShare.getByRole('button', { name: `Zugriff von ${GUEST.name}: Kann bearbeiten` }).waitFor();
    await closeDialog(owner, w6iShare);
    const personRowOf = (panel, name) => panel.locator('[data-tool-item][data-person-id]', { has: panel.page().locator('[data-row-name]', { hasText: name }) }).first();
    w6iPeople = await openTool(owner, 'people');
    await personRowOf(w6iPeople, GUEST.name).waitFor();
    ok(`the owner’s planner lists „${GUEST.name}“ right after sharing`);
    await guest.goto(`${base}/s/${w6iId}`);
    await guest.locator(`input[data-block-id="${templateItem.id}"]`).waitFor();
    const guestPeople = await openTool(guest, 'people');
    for (const name of [OWNER.name, GUEST.name]) await personRowOf(guestPeople, name).waitFor();
    ok('the editor’s planner lists the owner and themself');
    const guestCell = textCell(guest, templateItem.id, 'text-field');
    await guest.locator(`[data-item-id="${templateItem.id}"]`).first().hover();
    await waitFor(async () => (await opacityOf(guestCell)) > 0.9, { what: 'the editor to see the empty „Regie“ on hover' });
    await guestCell.locator('textarea').click();
    await waitFor(() => guestCell.locator('textarea').evaluate((el) => el === document.activeElement), { what: 'the editor’s cursor in „Regie“' });
    // The editor keeps typing while the owner shares the session with two more accounts. A save
    // that crosses the server's persons-only write gets 409 and is rebased (INLINE strategy a).
    conflictsAllowed.add('guest');
    conflictsAllowed.add('owner');
    const typing = guest.keyboard.type(W6I_GUEST_TEXT, { delay: 90 });
    w6iShare = await openShareFor(owner);
    await shareWith(w6iShare, 'Dora', DORA.name);
    await shareWith(w6iShare, 'Vera', VIEWER.name);
    await closeDialog(owner, w6iShare);
    await typing;
    await guest.keyboard.press('Escape');
    const shared = await waitForData(
      guest,
      w6iId,
      (data) =>
        data.items.find((item) => item.id === templateItem.id)?.fieldValues?.['text-field'] === W6I_GUEST_TEXT &&
        [doraId, veraId].every((id) => data.persons.some((person) => person.userId === id)),
      'the editor’s text and both new persons to be stored',
    );
    expect(shared.persons.filter((person) => person.userId === doraId).length === 1, 'one linked person per account');
    for (const name of [DORA.name, VIEWER.name]) {
      await personRowOf(guestPeople, name).waitFor({ timeout: POLL_TIMEOUT_MS });
      await personRowOf(w6iPeople, name).waitFor({ timeout: POLL_TIMEOUT_MS });
    }
    ok('both planners list „Dora Dritt“ and „Vera Viewer“');
    await sleep(1500);
    for (const [label, page] of [['owner', owner], ['editor', guest]]) {
      expect((await page.getByText('Es gab gleichzeitige Änderungen.', { exact: true }).count()) === 0, `${label}: no conflict banner`);
    }
    conflictsAllowed.clear();
    ok(`saves answered with 409 and rebased silently: ${rebasedSaves.length === 0 ? 'none (no save crossed the server’s write)' : rebasedSaves.join(', ')}`);
    // The owner’s planner shows the editor’s text before the owner changes the plan again (a
    // structural edit on a state that misses someone else’s text still ends in the banner).
    await waitFor(async () => (await owner.locator(`[data-item-id="${templateItem.id}"]`).first().innerText()).includes(W6I_GUEST_TEXT), {
      timeout: POLL_TIMEOUT_MS,
      interval: 500,
      what: 'the owner’s planner to show the editor’s text',
    });
    await viewer.goto(`${base}/s/${w6iId}`);
    await viewer.getByText('Nur lesen.', { exact: true }).waitFor();
    await viewer.getByText(W6I_REGIE, { exact: true }).waitFor();
    expect(
      (await viewer.locator('[data-planner-tools]').count()) === 0 && (await viewer.locator('[data-item-id] [data-field-state], [data-item-id] textarea').count()) === 0,
      'the viewer sees „Regie“ as text: no tool bar, no text fields to write to',
    );
    // Leave before the viewer loses access below (the open planner’s next poll would get 404).
    await viewer.goto(`${base}/`);

    step('Wave 6: removing access removes an unassigned person and greys an assigned one („Inaktiv“)');
    const veraPerson = shared.persons.find((person) => person.userId === veraId);
    await dragPeople(owner, w6iPeople.locator(`[data-person-drag="${veraPerson.id}"]`), w6iCard.locator('.block-card').first());
    await waitForData(
      owner,
      w6iId,
      (data) => (data.items.find((item) => item.id === w6iBlockId)?.personIds ?? []).includes(veraPerson.id),
      '„Vera Viewer“ dragged from „Mitwirkende“ onto the block',
    );
    ok('„Vera Viewer“ dragged from the open „Mitwirkende“ onto the block');
    w6iShare = await openShareFor(owner);
    for (const name of [DORA.name, VIEWER.name]) {
      await w6iShare.getByRole('button', { name: `Zugriff von ${name}: Kann ansehen` }).click();
      await owner.getByRole('menuitem', { name: 'Zugriff entfernen', exact: true }).click();
      await w6iShare.getByRole('button', { name: new RegExp(`^Zugriff von ${name}:`) }).waitFor({ state: 'detached' });
    }
    await closeDialog(owner, w6iShare);
    await waitForData(
      owner,
      w6iId,
      (data) => !data.persons.some((person) => person.userId === doraId) && data.persons.some((person) => person.id === veraPerson.id && person.userId === veraId),
      'Dora removed and Vera kept',
    );
    ok('the unassigned „Dora Dritt“ is gone; the assigned „Vera Viewer“ stays');
    for (const [label, page, people] of [['owner', owner, w6iPeople], ['editor', guest, guestPeople]]) {
      await page.locator(`[data-item-id="${w6iBlockId}"] [data-avatar][data-inactive]`).first().waitFor({ timeout: POLL_TIMEOUT_MS });
      const badge = personRowOf(people, VIEWER.name).locator('[data-account-badge="inactive"]');
      await badge.waitFor({ timeout: POLL_TIMEOUT_MS });
      const badgeText = (await badge.locator('[aria-hidden="true"]').innerText()).trim();
      expect(
        badgeText === 'Inaktiv' && (await badge.getAttribute('title')) === 'Inaktiv – kein Zugriff mehr',
        `${label}: „Vera Viewer“ greyed on the card and marked „${badgeText}“ („${await badge.getAttribute('title')}“)`,
      );
      await waitFor(async () => (await personRowOf(people, DORA.name).count()) === 0, { timeout: POLL_TIMEOUT_MS, what: `${label}: „Dora Dritt“ to be gone` });
    }

    step('Wave 6: an editor merges a person without account with the account (allowed); Undo in the planner takes it back');
    const prepSession = (await nodeApi(owner, 'GET', `/sessions/${w6iId}`)).body.session;
    const prepData = structuredClone(prepSession.data);
    prepData.persons.push({ id: 'w6i-dora', name: DORA.name, color: '#0891b2' }, { id: 'w6i-kasse', name: W6I_KASSE.person, color: '#65a30d' });
    prepData.fields.push({ id: 'w6i-kasse-field', name: W6I_KASSE.name, type: 'longtext', visibleTo: { personIds: ['w6i-kasse'] } });
    prepData.items.find((item) => item.id === w6iBlockId).personIds.push('w6i-dora');
    expect(
      (await nodeApi(owner, 'PUT', `/sessions/${w6iId}`, { data: prepData, baseVersion: prepSession.version })).status === 200,
      `the owner adds „${DORA.name}“ (no account, assigned) and „${W6I_KASSE.person}“, the only reader of the field „${W6I_KASSE.name}“`,
    );
    expect((await nodeApi(owner, 'PUT', `/sessions/${w6iId}/shares/${doraId}`, { permission: 'view' })).status === 200, `shared with ${DORA.name} again`);
    const twoDoras = await waitForData(guest, w6iId, (data) => data.persons.filter((person) => person.name === DORA.name).length === 2, 'two entries „Dora Dritt“');
    const doraLinked = twoDoras.persons.find((person) => person.userId === doraId);
    expect(!!doraLinked && doraLinked.id !== 'w6i-dora', 'the server adds a second, linked entry (it never matches by name)');
    const guestShare = await openShareFor(guest);
    const doraMember = guestShare.locator(`[data-member-person="${doraId}"]`);
    await doraMember.getByText(`„${DORA.name}“ steht schon ohne Konto bei den Mitwirkenden.`, { exact: true }).waitFor({ timeout: POLL_TIMEOUT_MS });
    ok('the editor’s share dialog suggests the merge');
    await doraMember.getByRole('button', { name: `„${DORA.name}“ aus den Mitwirkenden mit dem Konto von ${DORA.name} zusammenlegen`, exact: true }).click();
    const mergeForm = guestShare.locator('[data-merge-form="account"]');
    await mergeForm.waitFor();
    expect(await mergeForm.locator('[data-merge-option]', { has: guest.locator('[data-same-name]') }).locator('input[type="radio"]').isChecked(), 'the entry with the same name is preselected');
    await mergeForm.getByRole('button', { name: 'Zusammenlegen', exact: true }).click();
    await mergeForm.waitFor({ state: 'detached' });
    const mergedData = await waitForData(
      owner,
      w6iId,
      (data) => data.persons.filter((person) => person.userId === doraId).length === 1 && data.persons.some((person) => person.id === 'w6i-dora' && person.userId === doraId),
      'the merge to be stored',
    );
    expect(!mergedData.persons.some((person) => person.id === doraLinked.id), 'one person for the account: the entry without account took over the link');
    await closeDialog(guest, guestShare);
    const undoToast = guest.locator('[data-sonner-toast]', { hasText: `„${DORA.name}“ ist jetzt mit dem Konto von ${DORA.name} verknüpft.` }).first();
    await undoToast.getByRole('button', { name: 'Rückgängig', exact: true }).click();
    await waitForData(
      owner,
      w6iId,
      (data) => data.persons.some((person) => person.id === 'w6i-dora' && !person.userId) && data.persons.some((person) => person.id === doraLinked.id && person.userId === doraId),
      'Undo to bring both entries back',
    );
    ok('Undo brought back both entries');
    await sleep(1000);
    expect((await guest.getByText('Es gab gleichzeitige Änderungen.', { exact: true }).count()) === 0, 'no conflict banner after merge and Undo');

    step('Wave 6: the editor cannot merge a person that would widen who reads a restricted field');
    const kasseMenu = await openRowMenu(guest, guestPeople, W6I_KASSE.person);
    await kasseMenu.getByRole('menuitem', { name: 'Mit Konto zusammenlegen …', exact: true }).click();
    const refuseView = guestPeople.locator('[data-panel-view="merge"]');
    await refuseView.waitFor();
    await refuseView.locator('[data-merge-option]', { hasText: DORA.name }).first().click();
    const refusal = refuseView.locator('[data-merge-error]');
    await refusal.waitFor();
    expect(
      (await refusal.innerText()).includes('Diese Person ist für eingeschränkte Felder freigegeben. Zusammenlegen kann hier nur die Eigentümer*in.'),
      `the refusal is shown: „${(await refusal.innerText()).trim()}“`,
    );
    expect(await refuseView.getByRole('button', { name: 'Zusammenlegen', exact: true }).isDisabled(), '„Zusammenlegen“ is disabled');
    const afterRefusal = await sessionData(owner, w6iId);
    expect(afterRefusal.persons.some((person) => person.id === 'w6i-kasse' && !person.userId), 'nothing changed');
    await refuseView.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await refuseView.waitFor({ state: 'detached' });

    // ── Wave 6: an old-format session seeded in the database ───────────
    step('Wave 6: a session stored in the old format (material, field type "text") opens with an own field „Material“');
    if (external) {
      ok('skipped: the database of an external instance is not reachable from here');
    } else {
      const legacyCreated = await nodeApi(owner, 'POST', '/sessions', {
        data: { version: '1.0', workshop: { title: W6I_LEGACY.title, description: '', date: null, startTime: '09:00' }, blockTypes: [], persons: [], items: [] },
      });
      const legacyId = legacyCreated.body.session.id;
      const legacyData = {
        version: '1.0',
        workshop: { title: W6I_LEGACY.title, description: '', date: null, startTime: '09:00' },
        blockTypes: [],
        persons: [],
        fields: [{ id: 'legacy-room', name: 'Raum', type: 'text' }],
        builtinFields: { material: { enabled: true } },
        items: [{ id: 'legacy-b1', type: 'block', title: 'Altes Format', duration: 15, blockTypeId: null, notes: '', material: W6I_LEGACY.material, fieldValues: { 'legacy-room': W6I_LEGACY.text } }],
      };
      const dbEnv = { ...process.env, SP_ENV: 'development', SP_DATA_DIR: dataDir, SP_DB_DSN: '', SP_DB_USER: '', SP_DB_PASSWORD: '' };
      const dbExec = (query, ...params) =>
        JSON.parse(execFileSync('php', [path.join(ROOT, 'tests/api/db-exec.php'), query, ...params.map(String)], { cwd: ROOT, env: dbEnv }).toString());
      dbExec('UPDATE sessions SET data_json = ? WHERE id = ?', JSON.stringify(legacyData), legacyId);
      const legacyVersion = Number(dbExec('SELECT version FROM sessions WHERE id = ?', legacyId).rows[0].version);
      await owner.goto(`${base}/s/${legacyId}`);
      await owner.locator('input[data-block-id="legacy-b1"]').waitFor();
      const legacyMaterial = owner.locator('[data-item-id="legacy-b1"] .card-text-field[data-field-id="material-field"]').first();
      await legacyMaterial.getByText(W6I_LEGACY.material, { exact: true }).waitFor();
      ok('the card shows the material in the own field „Material“');
      const legacySetup = await openTool(owner, 'setup');
      const badges = Object.fromEntries(
        await legacySetup.locator('[data-tool-item][data-field-id]').evaluateAll((rows) =>
          rows.map((row) => [row.querySelector('[data-row-name]')?.textContent?.trim(), row.querySelector('[data-field-badge]')?.textContent?.trim()]),
        ),
      );
      expect(badges.Raum?.startsWith('Text') && badges.Material?.startsWith('Text'), `„Session einrichten“: Raum (${badges.Raum}) and Material (${badges.Material}) are text fields`);
      await sleep(2500);
      expect(Number(dbExec('SELECT version FROM sessions WHERE id = ?', legacyId).rows[0].version) === legacyVersion, 'opening it writes nothing');
      const legacyTitle = owner.locator('input[data-block-id="legacy-b1"]');
      await legacyTitle.fill('Neues Format');
      await legacyTitle.blur();
      await waitFor(() => !dbExec('SELECT data_json FROM sessions WHERE id = ?', legacyId).rows[0].data_json.includes('"material"'), {
        what: 'the first edit to store the new format',
      });
      const storedLegacy = JSON.parse(dbExec('SELECT data_json FROM sessions WHERE id = ?', legacyId).rows[0].data_json);
      expect(
        storedLegacy.items[0].fieldValues['material-field'] === W6I_LEGACY.material && storedLegacy.fields.every((field) => field.type !== 'text'),
        'the first edit stores the new format with the material kept',
      );
      const legacyActivity = (await nodeApi(owner, 'GET', `/sessions/${legacyId}/activity`)).body.entries
        .filter((entry) => entry.kind === 'edit')
        .flatMap((entry) => entry.changes.map((change) => change.type));
      expect(JSON.stringify(legacyActivity) === JSON.stringify(['item.title']), `the activity logs only the edit (${legacyActivity.join(', ')})`);
    }

    // ── Wave 4: e-mail ────────────────────────────────────────────────
    step('E-Mail-Versand: SMTP to a local sink, a test mail, an invitation sent by e-mail');
    if (external) {
      ok('skipped: the SMTP sink of this script is not reachable from an external instance');
    } else {
      const sink = await startSmtpSink();
      try {
        await owner.goto(`${base}/settings/mail`);
        await owner.getByRole('heading', { name: 'E-Mail-Versand', level: 2 }).waitFor();
        const mailSwitch = owner.getByRole('switch', { name: 'E-Mail-Versand aktivieren' });
        if ((await mailSwitch.getAttribute('aria-checked')) !== 'true') await mailSwitch.click();
        await owner.getByLabel('Server', { exact: true }).fill('127.0.0.1');
        await owner.getByRole('radio', { name: /Keine/ }).click();
        await owner.getByLabel('Port', { exact: true }).fill(String(sink.port));
        await owner.getByLabel('Absenderadresse', { exact: true }).fill(MAIL_SENDER);
        await owner.getByRole('button', { name: 'Speichern', exact: true }).click();
        await owner.getByText('Bereit', { exact: true }).waitFor();
        ok(`SMTP saved (127.0.0.1:${sink.port}, no encryption, no login): ready`);
        await owner.getByRole('button', { name: 'Testmail senden', exact: true }).click();
        await owner.getByText(`Testmail an ${OWNER.email} gesendet`, { exact: false }).waitFor();
        const testMail = await waitFor(() => sink.messages.find((message) => message.to.some((to) => to.includes(OWNER.email))), {
          what: 'the test mail to reach the sink',
        });
        expect(/^Subject: .*Testmail/im.test(testMail.raw), 'the sink received the test mail');

        await owner.goto(`${base}/settings/invites`);
        await owner.getByLabel('E-Mail-Adresse (optional)').fill(INVITE_EMAIL);
        const sendSwitch = owner.getByRole('switch', { name: 'Einladung per E-Mail senden' });
        await sendSwitch.waitFor();
        expect((await sendSwitch.getAttribute('aria-checked')) === 'true', '„Einladung per E-Mail senden“ is on by default');
        await owner.getByRole('button', { name: 'Einladung erstellen und senden', exact: true }).click();
        await owner.getByText(`Einladung an ${INVITE_EMAIL} gesendet.`).waitFor();
        const copiedInvite = await owner.getByLabel(`Einladungslink für ${INVITE_EMAIL}`).inputValue();
        const inviteMail = await waitFor(() => sink.messages.find((message) => message.to.some((to) => to.includes(INVITE_EMAIL))), {
          what: 'the invitation to reach the sink',
        });
        const mailedLink = (decodeQuotedPrintable(inviteMail.raw).match(/https?:\/\/[^\s"<>]+\/register\?invite=[A-Za-z0-9_-]+/) ?? [])[0];
        expect(!!mailedLink && mailedLink === copiedInvite, 'the mail carries the invitation link (the same as in the copy field)');
        const invitee = await newPage('invitee');
        await invitee.goto(mailedLink);
        await invitee.getByText('Du wurdest eingeladen.', { exact: false }).waitFor();
        expect((await invitee.getByLabel('E-Mail-Adresse').inputValue()) === INVITE_EMAIL, 'the link from the mail opens the registration for that address');
      } finally {
        sink.close();
      }
    }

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
