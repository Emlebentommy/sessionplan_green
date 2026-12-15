# Sessionplan

**Sessionplan** ist eine Web-App, mit der Teams Ablaufpläne für Workshops, Trainings,
Sitzungen und Veranstaltungen auf einer interaktiven Zeitleiste planen. Sie wird selbst
gehostet: Personen melden sich mit einem Konto an, Sessions liegen in der Datenbank des
Servers und lassen sich mit anderen teilen.

## Funktionen

- **Zeitleiste:** Blöcke, Gruppen und Breakouts per Drag & drop anordnen; Startzeiten und
  Dauern rechnen sich automatisch.
- **Mehrtägige Pläne:** bis zu 14 Tage mit eigenem Datum, eigener Startzeit und eigenem Ablauf.
- **Live-Modus:** dem Plan während der Veranstaltung in Echtzeit folgen.
- **Sessions-Übersicht:** eigene und geteilte Sessions suchen, filtern und sortieren;
  anlegen (leer, aus Vorlage, aus JSON, mit KI-Hilfe), umbenennen, duplizieren, löschen.
- **Teilen:**
  - mit Nutzer\*innen der Instanz zum Ansehen oder Bearbeiten,
  - öffentlicher Lese-Link ohne Anmeldung (immer der aktuelle Stand, widerrufbar),
  - Bearbeiten per Link für angemeldete Personen,
  - Snapshot-Link mit eingebettetem Stand sowie Export als JSON, CSV und PDF (Druck).
  Ein Import legt immer eine neue eigene Session an.
- **Gemeinsames Bearbeiten:** Änderungen werden automatisch gespeichert; Änderungen anderer
  erscheinen ohne Neuladen, Konflikte werden erkannt.
- **Bibliothek:** eigene Bausteine und Vorlagen, mit dem Konto gespeichert.
- **Einstellungen pro Person:** Hell/Dunkel/System, Akzentfarbe, Schriftgröße, Dichte, Ecken,
  Schrift, Sprache (Deutsch/Englisch), Planer-Optionen.
- **Administration:** Nutzer\*innen verwalten, Einladungslinks, offene Registrierung (optional
  auf E-Mail-Domains begrenzt), Branding (App-Name, Logo, Standard-Akzentfarbe, Login-Hinweis).
- **Tastenkürzel** mit Hilfedialog und Einblendungen; Zeichentasten lassen sich abschalten.

## Technik

- **Frontend:** Vite · TypeScript · React 18 · Tailwind CSS · shadcn/ui (Radix) ·
  react-router 7 · i18next · @dnd-kit · Vitest
- **Backend:** PHP 8.3 ohne Abhängigkeiten (nur PDO), SQLite oder MySQL/MariaDB
- **API-Vertrag:** [`docs/API.md`](./docs/API.md); Aufbau, Konfiguration und Betrieb der API:
  [`api/README.md`](./api/README.md)
- Architektur des Frontends: [`ARCHITECTURE.md`](./ARCHITECTURE.md)

## Lokal entwickeln

Voraussetzungen: Node.js 22, PHP 8.3 mit `pdo_sqlite`.

```bash
npm install
npm run dev:full
```

`dev:full` startet den Vite-Dev-Server auf <http://localhost:8080> und die API mit PHPs
eingebautem Server auf Port 8081; Vite leitet `/api/` dorthin weiter. Die Daten (SQLite)
liegen in `.dev-data/` (per `.gitignore` ausgeschlossen). Beim ersten Aufruf führt die App
durch die Ersteinrichtung des Admin-Kontos.

Einzeln: `npm run dev` (Frontend) und `npm run dev:api` (API). `npm run preview` liefert einen
Build aus `dist/` aus und leitet `/api/` ebenfalls an `dev:api` weiter.

## Tests und Prüfungen

| Befehl | Was |
|---|---|
| `npm test` | Vitest-Suite des Frontends (jsdom; die API wird durch `src/test/fake-api.ts` nachgebildet) |
| `npm run lint` | ESLint |
| `npx tsc -p tsconfig.app.json --noEmit` | Typprüfung |
| `npm run test:api` | Integrationstests der PHP-API; jede Datei startet eigene `php -S`-Server mit frischen Datenverzeichnissen (MySQL: siehe `api/README.md`) |
| `npm run e2e` | Baut die App und führt `scripts/e2e-smoke.cjs` aus: Chromium (Playwright) gegen `dist/` und die echte API |

Der End-to-End-Test braucht PHP 8.3 und Playwright mit Chromium. Playwright ist keine
Abhängigkeit dieses Repositorys: entweder global installieren und per `NODE_PATH`
bereitstellen oder lokal mit `npm i --no-save playwright && npx playwright install chromium`.
Nach einem Build genügt `node scripts/e2e-smoke.cjs`. Er bedient `dist/` mit
`php -S … -t dist tests/e2e/router.php` in einem temporären Datenverzeichnis und spielt durch:
Ersteinrichtung, neue Session bearbeiten und speichern, Darstellung (Dunkel, Akzentfarbe),
Einladung und Registrierung einer zweiten Person, Teilen zum Ansehen und Bearbeiten,
Übernahme fremder Änderungen per Polling, öffentlichen Lese-Link und Abmelden. Er schlägt bei
Seitenfehlern, Konsolenfehlern und 5xx-Antworten fehl. `E2E_HEADED=1` zeigt den Browser,
`E2E_KEEP=1` behält Datenverzeichnis und Screenshots.

## Deployment

`npm run build` erzeugt in `dist/` die vollständige Webroot: die SPA und unter `dist/api/` eine
Kopie der API (ohne Tests und Entwicklungs-Router). Apache-Regeln liegen in `dist/.htaccess`
(SPA-Fallback, HTTPS) und `dist/api/.htaccess`.

- **Shared Hosting** (z. B. Hostinger): Inhalt von `dist/` hochladen, Datenbank und `.env`
  über dem Webroot anlegen – Schritt für Schritt in
  [`api/README.md` → Deployment auf Shared Hosting](./api/README.md#deployment-auf-shared-hosting-z-b-hostinger).
- **Docker:** `Dockerfile` und `docker-compose.yml` bauen die SPA und liefern sie mit
  `php:8.3-apache` aus – siehe
  [`api/README.md` → Deployment mit Docker](./api/README.md#deployment-mit-docker).

Konfiguration (Datenbank, Datenverzeichnis, Setup-Token, Proxy, Cookies) und Backups:
[`api/README.md`](./api/README.md#konfiguration).

## Erstes Admin-Konto

Solange es kein Konto gibt, leitet die App auf `/setup`: Dort wird das erste Konto angelegt, es
erhält Admin-Rechte. Auf öffentlich erreichbaren Servern **immer `SP_SETUP_TOKEN` setzen**,
sonst kann die erste Person, die die Seite öffnet, Admin werden; die Seite fragt das Token dann
ab. Alternativ per Kommandozeile:

```bash
php api/cli.php create-admin --email=du@example.org --name="Dein Name"
```

Danach lädt die Administration (Einstellungen → Einladungen) weitere Personen per Link ein oder
öffnet die Registrierung (Einstellungen → Registrierung).

## Lizenz

Sessionplan steht unter der **GNU Affero General Public License v3.0 (AGPL-3.0)**: Wer eine
veränderte Fassung als Netzwerkdienst anbietet, muss deren Quelltext ebenfalls offenlegen.
Volltext: [LICENSE](./LICENSE).

## Mitarbeit und Sicherheit

Fehlerberichte und Pull Requests sind willkommen, siehe [CONTRIBUTING.md](./CONTRIBUTING.md).
Sicherheitslücken bitte vertraulich melden, siehe [SECURITY.md](./SECURITY.md).
