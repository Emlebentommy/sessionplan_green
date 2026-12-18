# Sessionplan for Teams

**Plan workshops, meetings and assemblies on a timeline, together and on your own server.**

This is a fork of [Sessionplan](https://github.com/tim-peters/sessionplan) by Tim J. Peters. The original runs in the browser without accounts. This version adds a server with user accounts, so a team can keep its plans in one place, edit them together and follow them live.

![A session on the timeline with the tool bar on the left and the „Add“ panel open](docs/images/planner.webp)

## What is different from the original?

| | Original Sessionplan | This fork |
|---|---|---|
| **Accounts** | None needed | Login with password or passkey, invitations, admin area |
| **Where plans are stored** | In your browser | In the database of your server |
| **Sharing** | Snapshot links and end-to-end encrypted dynamic links | With people (view or edit), public read link, agenda link, edit link, snapshot link |
| **Live mode** | Follow the plan on your own device | One shared run that all devices follow |
| **History** | List of recent plans in your browser | Activity log, saved versions, compare and restore |
| **People** | Assign people | Also teams, profile pictures and drag and drop |
| **Own fields** | – | Up to 20 extra fields per session, including file attachments |
| **AI assistants** | Copyable prompt, ChatGPT and Claude | Connection to your own instance over MCP |
| **Default categories** | General workshops | Assemblies: motion, election, vote, counter-speech and more |

The landing pages and blog of sessionplan.de are not part of this fork.

> **Good to know:** Sessions are stored on your server without end-to-end encryption. Whoever runs the server can technically read them.

## Features

### Plan

Arrange blocks, groups and parallel breakouts by drag and drop. Start times and durations update automatically. A plan can span up to 14 days. Reusable blocks and templates live in a personal library.

A labelled tool bar holds everything for editing, one panel at a time: **Add** (click a category, a group, a breakout or a block template to append it at the end, or drag it to a spot), **People** (people and teams, drag them onto blocks) and **Set up** (categories, fields on the cards, wide view). On desktops the panel opens next to the plan; on tablets and phones the tool bar sits at the bottom and the panels open as a dock above it. Live mode leaves the tools as they are, so you can keep adjusting the plan while it runs. You can collapse the tool bar by hand when you need the room. Keys: H, M and S open the panels; Escape never closes the session.

### Keep an overview

Search, sort, pin and archive your own sessions and those shared with you.

![Overview of all sessions](docs/images/overview.webp)

### Share

Invite people to view or edit, or create links that need no login. The agenda link shows only titles, times and categories, so it is safe to hand to participants. Export as JSON, CSV or PDF from the „…“ menu in the planner's header.

Everyone with access, the owner included, is listed among the session's people automatically. When someone loses access, their entry disappears unless it is assigned somewhere; then it stays, greyed out as inactive. A person you added by hand can later be merged with their account, from the share dialog or the person's „…“ under People (owners and editors).

![Share dialog with people and link options](docs/images/share.webp)

### Run it live

Start live mode to see the time left, what comes next and how far you are ahead or behind. Add or remove minutes, pause, or jump to any block. Everyone with the plan open follows along. There is also a view for projectors.

![Live mode with a countdown and the current block highlighted](docs/images/live-mode.webp)

### More

- **History:** see who changed what, save versions and restore them („…“ › History and versions).
- **Own fields:** text, links or files, optionally visible only to certain people or teams. A new session starts with notes and a second text field („Regie“, “Direction” in the English interface) side by side. Type into text fields right on the block; empty ones appear when you point at the block. If someone else edits another part of the plan while you type, both changes are kept.
- **AI connection (MCP):** assistants such as Claude or ChatGPT can read and edit sessions with your permission. They cannot delete or share them.
- **Look:** light and dark mode (switch it right in the planner's „…“ menu), accent colour, font size, and your own logo and app name.
- **Languages:** German (default) and English.

## Install

You need a server with Docker, or web hosting with PHP 8.3. SQLite works out of the box; MySQL and MariaDB are supported.

```bash
git clone https://github.com/Emlebentommy/sessionplan_green.git
cd sessionplan_green
echo "SP_SETUP_TOKEN=$(openssl rand -hex 24)" >> .env
echo "SP_PUBLIC_URL=http://localhost:8080" >> .env
docker compose up -d --build
```

Open <http://localhost:8080> and create the first admin account with the setup token from `.env`.

For a public server:

- Set `SP_PUBLIC_URL` to your `https://` address. Without it, passkeys and the AI connection stay off.
- Always set `SP_SETUP_TOKEN`. Otherwise the first visitor could become admin.
- Behind a reverse proxy, also set `SP_TRUSTED_PROXY_HEADER` and `SP_FORCE_SECURE_COOKIE=1`.
- Back up the whole data volume. It holds the database, the attachments and the encryption key for the mail password.
- Updating from a version that still had the built-in „Material“: the first request converts all sessions (material becomes an own field „Material“). With SQLite the server backs up the database first; with MySQL/MariaDB make a backup yourself before the update. See „Update mit Datenformat-Umstellung“ in the server guide.

All settings, shared hosting, e-mail and backups are described in the [server guide](api/README.md) (in German).

## Develop

You need Node.js 22 and PHP 8.3 with `pdo_sqlite`.

```bash
npm install
npm run dev:full
```

The app runs at <http://localhost:8080> and guides you through the first account.

| Command | Purpose |
|---|---|
| `npm test` | Frontend tests |
| `npm run test:api` | API tests |
| `npm run e2e` | Full test in a real browser (needs Playwright) |
| `npm run lint` | Linting |

The frontend uses React, TypeScript, Vite and Tailwind CSS. The API is plain PHP without dependencies. Read more in [ARCHITECTURE.md](ARCHITECTURE.md) and the [API reference](docs/API.md) (both in German).

## License

[GNU Affero General Public License v3.0](LICENSE), like the original. If you offer a modified version as a network service, you must make its source code available to its users.

## Credits

- **Original project:** [Sessionplan](https://github.com/tim-peters/sessionplan) by Tim J. Peters, online at [sessionplan.de](https://sessionplan.de)
- **This fork:** [Emlebentommy](https://github.com/Emlebentommy), developed with Claude
- **Built with:** [React](https://react.dev), [Tailwind CSS](https://tailwindcss.com), [shadcn/ui](https://ui.shadcn.com), [dnd kit](https://dndkit.com) and [i18next](https://www.i18next.com)

This fork is independent. Please don't report its problems to the original project. Security issues: see [SECURITY.md](SECURITY.md).
