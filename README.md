# Sessionplan

**Sessionplan** ist eine Web-App, mit der Teams Ablaufpläne für Workshops, Trainings,
Sitzungen und Veranstaltungen auf einer interaktiven Zeitleiste planen. Sie wird selbst
gehostet: Personen melden sich mit einem Konto an, Sessions liegen in der Datenbank des
Servers und lassen sich mit anderen teilen.

## Funktionen

- **Zeitleiste:** Blöcke, Gruppen und Breakouts per Drag & drop anordnen; Startzeiten und
  Dauern rechnen sich automatisch. Gruppen und Breakouts lassen sich einfärben; beim Überfahren
  einer Gruppe oder eines Raums fügt „+ Block“ direkt darin einen Block hinzu (auch über das
  Aktionsmenü, per Tastatur und auf Touch-Geräten).
- **Kategorien:** neue Sessions starten mit Antrag, Wahl, Abstimmung, Einbringung, Gegenrede,
  Pause, Inszenierung und Anweisung; die Standard-Bibliothek enthält Bausteine und Vorlagen für
  Versammlungen und Parteitage. Jede Kategorie kann eine Standarddauer haben, mit der neue
  Blöcke starten.
- **Mitwirkende und Teams:** Personen lassen sich Teams zuordnen; Teams erscheinen gruppiert in
  der Seitenleiste, im Block-Dialog („Ganzes Team“), bei der Personenauswahl für Räume und
  im CSV-Export. Ist ein ganzes Team zugeordnet, zeigt die Karte eine Team-Blase mit Namen und
  Bildern. Personen mit Zugriff auf die Session (auch „nur lesen“) lassen sich im Block-Dialog
  direkt als Mitwirkende auswählen und zeigen dann ihr Profilbild. Beim Überfahren einer Karte
  (Block, Gruppe, Breakout) erscheint direkt neben der Kategorie ein runder Plus-Knopf: Personen
  und ganze Teams zuweisen, Personen mit Zugriff übernehmen oder neue Personen per Name anlegen
  – jede Aktion ein Rückgängig-Schritt (auf Tablets immer sichtbar; nicht auf dem Handy, nicht
  im Live-Modus). Auf großen Bildschirmen lassen sich Personen und Teams aus der Seitenleiste
  auf Blöcke, Gruppen, Breakouts und einzelne Räume ziehen, Personen auch in ein anderes Team –
  ebenfalls mit „Rückgängig“. „Verknüpfung lösen“ gibt es nur noch für Konten, die keinen
  Zugriff mehr auf die Session haben.
- **Eigene Felder:** neben Notizen und Material bis zu 20 weitere Spalten für alle Einträge einer
  Session – Text, langer Text, Links oder Dateien (Anhänge, z. B. PDF oder Office-Dokumente, auf
  dem Server gespeichert). Beim Überfahren einer Karte erscheinen leere Felder als Platzhalter,
  ein Klick setzt den Cursor direkt hinein. Jedes Feld (auch Notizen und Material) kann die ganze,
  die halbe Breite oder ein Drittel der Karte einnehmen; Felder mit halber Breite oder einem
  Drittel stehen nebeneinander, auf schmalen Karten und Handys untereinander. „Material“ ist
  optional und anfangs ausgeschaltet (Schalter unter „Felder“; eingetragenes Material bleibt
  gespeichert und erscheint wieder, sobald es eingeschaltet wird). Die Eigentümer*in kann ein
  Feld auf ausgewählte Mitwirkende oder Teams beschränken („Sichtbar für“): Der Server gibt es
  dann nur an sie und an die Eigentümer*in heraus – nicht an andere Bearbeitende, nicht über
  Links, Exporte oder die KI-Verbindung.
- **Breite Ansicht:** eine Einstellung je Session („Einstellungen“ → „Diese Session“): Auf
  großen Bildschirmen nutzen die Blöcke fast die ganze Breite, Breakouts zeigen mehr Räume
  nebeneinander – für alle, die die Session ansehen, auch über den öffentlichen Link. Telefone,
  Druck und der Ablauf-Link bleiben unverändert.
- **Mehrtägige Pläne:** bis zu 14 Tage mit eigenem Datum, eigener Startzeit und eigenem Ablauf;
  auf dem Handy fügt „Tag hinzufügen“ in der Aktionsleiste auch einem eintägigen Plan einen Tag
  hinzu.
- **Auf dem Handy lesen:** Der Hinweis in Lese-Ansichten (öffentlicher Link, Ansehen, Snapshot)
  scrollt mit, lässt sich schließen und klappt nach einigen Sekunden oder bei der ersten
  Bedienung von selbst ein (je Link gemerkt); danach zeigt ihn das (i) am Abzeichen „Nur lesen“.
- **Live-Modus:** ein Live-Lauf über dem Plan, ohne ihn zu ändern: große Restzeit, „Weiter“ und
  „Zurück“, +1/+5/−1 Minute für den laufenden Schritt, Pause, zu jedem Block oder jeder Gruppe
  springen („Jetzt hier“), Verzug und voraussichtliches Ende, Präsentationsansicht für Beamer
  (`?present=1`), eigene Tastenkürzel. Wer die Session bearbeiten darf, steuert einen gemeinsamen
  Lauf auf dem Server; alle anderen Geräte – auch der öffentliche Lese-Link und der Ablauf-Link –
  folgen ihm.
- **Verlauf und Versionen:** Ein Aktivitätsprotokoll je Session zeigt, wer was geändert hat
  (einzelne Änderungen, je Person über einige Minuten zusammengefasst, auch Freigaben, Live-Modus,
  Versionen und Änderungen über die KI-Verbindung – nie Inhalte von Notizen oder Feldern). Wer
  bearbeiten darf, kann den aktuellen Stand als Version festhalten und frühere Versionen
  ansehen, vergleichen und wiederherstellen; vorher sichert der Server den aktuellen Stand
  („Vor Wiederherstellung“). Dazu legt er täglich automatisch eine Version an, wenn sich etwas
  geändert hat, und vor der ersten Änderung durch eine KI-App. Eingeschränkte Felder bleiben
  geschützt. Nur für Bearbeitende und die Eigentümer*in, nie über Links. Im Planer über das
  Verlaufs-Symbol neben „Teilen“, „Einstellungen“ → „Verlauf und Versionen“ oder Umschalt+V; ein
  Klick auf eine Änderung zeigt den Block im Plan, „Vorschau“ öffnet eine Version nur lesend.
- **Sessions-Übersicht:** eigene und geteilte Sessions suchen, filtern und sortieren;
  anlegen (leer, aus Vorlage, aus JSON, mit KI), umbenennen, duplizieren, löschen; Favoriten
  oben anheften und Sessions archivieren (beides nur für die eigene Übersicht, Filter „Archiv“).
- **KI-Verbindung (MCP):** Claude, ChatGPT, Claude Code und andere MCP-fähige Assistenten
  verbinden sich mit dem eigenen Konto (Anmeldung per OAuth mit Freigabeseite oder mit einem
  persönlichen Zugriffstoken) und können Sessions lesen, anlegen, bearbeiten und umbenennen –
  nicht löschen und nicht teilen. Jede Änderung wird gegen das Schema des Plans geprüft.
  Verbundene Apps und Tokens lassen sich unter Einstellungen → KI & MCP widerrufen.
- **Anmelden mit Passkey:** zusätzlich zum Passwort per Fingerabdruck, Gesichtserkennung oder
  Geräte-PIN (auch über das Autofill des Browsers); Passkeys werden im Profil verwaltet.
- **Teilen:**
  - mit Nutzer\*innen der Instanz zum Ansehen oder Bearbeiten,
  - öffentlicher Lese-Link ohne Anmeldung (immer der aktuelle Stand samt verwendeter Anhänge,
    widerrufbar),
  - Ablauf-Link ohne Anmeldung für Teilnehmende und Publikum: eine kompakte Liste nur mit Blöcken,
    Uhrzeit, Dauer und Kategorie (keine Notizen, kein Material, keine eigenen Felder, keine
    Mitwirkenden), folgt dem Live-Modus, druckbar, eigenes Token,
  - Bearbeiten per Link für angemeldete Personen,
  - Snapshot-Link mit eingebettetem Stand sowie Export als JSON, CSV und PDF (Druck).
  Ein Import legt immer eine neue eigene Session an.
- **Gemeinsames Bearbeiten:** Änderungen werden automatisch gespeichert; Änderungen anderer
  erscheinen ohne Neuladen, Konflikte werden erkannt.
- **Bibliothek:** eigene Bausteine und Vorlagen, mit dem Konto gespeichert.
- **Einstellungen pro Person:** Profilbild, Hell/Dunkel/System, Akzentfarbe, Schriftgröße,
  Dichte, Ecken, Schrift (Archivo, PT Sans oder Systemschrift), Sprache (Deutsch/Englisch),
  Planer-Optionen.
- **Profilbilder:** freiwillig; das Bild wird im Browser quadratisch zugeschnitten, auf
  256 × 256 Pixel verkleinert und neu kodiert (ohne Metadaten wie Standort). Sichtbar nur für
  angemeldete Personen der Instanz (Kontomenü, Teilen, Übersicht, Nutzer\*innen-Liste), nie
  über öffentliche Links; sonst erscheinen Initialen. Admins können Bilder entfernen.
- **Administration:** Nutzer\*innen verwalten (inkl. Passkeys und Profilbild entfernen),
  Einladungslinks, offene Registrierung (optional auf E-Mail-Domains begrenzt), Branding
  (App-Name, Logo, Standard-Akzentfarbe, Standardschrift, Login-Hinweis), E-Mail-Versand über
  einen eigenen Mailserver (SMTP): Einladungen und Passwort-Links direkt per E-Mail senden.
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
eingebautem Server auf Port 8081; Vite leitet `/api/` und `/.well-known/oauth-*` dorthin
weiter. Die Daten (SQLite) liegen in `.dev-data/` (per `.gitignore` ausgeschlossen). Beim
ersten Aufruf führt die App durch die Ersteinrichtung des Admin-Kontos. Passkeys und die
KI-Verbindung funktionieren lokal unter `http://localhost:…` (nicht unter `127.0.0.1`: Passkeys
brauchen einen Domainnamen); in der Entwicklung leitet der Server die öffentliche Adresse aus
dem `Host` ab.

Einzeln: `npm run dev` (Frontend) und `npm run dev:api` (API). `npm run preview` liefert einen
Build aus `dist/` aus und leitet `/api/` ebenfalls an `dev:api` weiter.

## Tests und Prüfungen

| Befehl | Was |
|---|---|
| `npm test` | Vitest-Suite des Frontends (jsdom; die API wird durch `src/test/fake-api.ts` nachgebildet) |
| `npm run lint` | ESLint |
| `npx tsc -p tsconfig.app.json --noEmit` | Typprüfung |
| `npm run test:api` | Integrationstests der PHP-API; jede Datei startet eigene `php -S`-Server mit frischen Datenverzeichnissen (MySQL: siehe `api/README.md`). Dazu gehören die offiziellen MCP-SDKs als Clients (`tests/api/mcp-sdk.test.ts`), WebAuthn-Testvektoren und ein Upgrade-Test der Datenbank-Migrationen |
| `npm run e2e` | Baut die App und führt `scripts/e2e-smoke.cjs` aus: Chromium (Playwright) gegen `dist/` und die echte API |

Der End-to-End-Test braucht PHP 8.3 und Playwright mit Chromium. Playwright ist keine
Abhängigkeit dieses Repositorys: entweder global installieren und per `NODE_PATH`
bereitstellen oder lokal mit `npm i --no-save playwright && npx playwright install chromium`.
Nach einem Build genügt `node scripts/e2e-smoke.cjs`. Er bedient `dist/` mit
`php -S … -t dist tests/e2e/router.php` in einem temporären Datenverzeichnis unter
`http://localhost:<port>` und spielt durch: Ersteinrichtung, neue Session bearbeiten und
speichern, Standard-Kategorien, ein Team mit einer Person, eine eingefärbte Gruppe und
„+ Block“ beim Überfahren, eigene Felder (Text über die Feldzeile der Karte, Upload und Download
eines PDF-Anhangs), Darstellung (Dunkel, Akzentfarbe), Profilbild hochladen (im Kontomenü
sichtbar), PT Sans als Schrift, Passkey hinzufügen (virtueller Authenticator über das
Chrome-DevTools-Protokoll) und damit wieder anmelden (Autofill und „Mit Passkey anmelden“),
persönliches Zugriffstoken erstellen und damit per MCP eine Session anlegen, die in der
Übersicht erscheint (und den im Planer gebauten Plan per `get_session` → `update_session`
unverändert zurückschreiben), OAuth mit PKCE über die echte Freigabeseite (Code-Tausch, `tools/list`,
Trennen in den Einstellungen macht das Token ungültig), Einladung und Registrierung einer
zweiten Person, Standardschrift im Branding (gilt für die zweite Person, nicht für die eigene
Wahl), Teilen zum Ansehen (Feldwerte, Anhang und Profilbild sichtbar) und Bearbeiten, Übernahme
fremder Änderungen per Polling, öffentlichen Lese-Link (Feldwerte, Download, keine
Profilbilder), Live-Modus (Start, „Weiter“, +1/+5 ohne „überschritten“-Meldung, Springen; der
öffentliche Lese-Link folgt mit seiner nächsten Abfrage, auch dem Beenden), Standarddauer einer
Kategorie, Material ein- und ausschalten, zwei Felder mit halber Breite (nebeneinander auf dem
Desktop, untereinander auf dem Handy), die zweite Person mit ihrem Profilbild als Mitwirkende,
Sichtbarkeit eines Feldes (fehlt in der API-Antwort für Bearbeitende außerhalb des Teams, bleibt
bei ihren Änderungen erhalten, 403 beim Versuch, die Sichtbarkeit zu ändern; sichtbar, sobald die
Person im Team ist), Team-Blase, auf dem Handy (390 × 844, Touch) „Tag hinzufügen“ und den
Hinweis des öffentlichen Links (klappt von selbst ein, X, (i) am „Nur lesen“), Snapshot- und
Ablauf-Link ohne eingeschränkte Felder, Kontoverknüpfungen und Profilbilder, Favoriten und
Archiv; dann kein „Verknüpfung lösen“ für eine verknüpfte Person mit Zugriff, Ziehen mit der Maus
aus „Mitwirkende“ (Person → Team, Person → Block, Team → Block mit Team-Blase), der „+“ auf einer
Karte (Person zuordnen, neue Person anlegen), „Breite Ansicht“ (breitere Spalte bei 1600 px,
unverändert bei 390 px), Verlauf und Versionen (Version festhalten, Änderungen einer
bearbeitenden Person im Aktivitätsprotokoll, kein Zugang und 403 für Lesende, nichts von einem
eingeschränkten Feld in Aktivität, Vorschau und Vergleich für Bearbeitende außerhalb der
Zielgruppe, Wiederherstellen in beiden Planern samt „Vor Wiederherstellung“); E-Mail-Versand über
einen SMTP-Empfänger im Skript (Testmail, Einladung per E-Mail, deren Link zur Registrierung
führt) und Abmelden. Er
schlägt bei Seitenfehlern, Konsolenfehlern und 5xx-Antworten fehl. `E2E_HEADED=1` zeigt den Browser,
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

**Öffentliche Adresse:** In Produktion muss `SP_PUBLIC_URL` gesetzt sein (z. B.
`SP_PUBLIC_URL=https://sessionplan.example.org`, ohne Pfad und ohne `/` am Ende). Ohne sie sind
Passkeys und die KI-Verbindung (MCP/OAuth) aus – die Adresse wird in Produktion nie aus dem
`Host`-Header abgeleitet. Die App muss an der Wurzel der Domain liegen (die OAuth-Metadaten
stehen unter `/.well-known/`). Hinter einem Reverse Proxy (z. B. Dokploy/Traefik) zusätzlich
`SP_TRUSTED_PROXY_HEADER` setzen, damit Rate-Limits je Client-IP greifen. Details:
[`api/README.md` → Konfiguration](./api/README.md#konfiguration).

Anhänge und Profilbilder liegen als Dateien im Datenverzeichnis (`SP_DATA_DIR/blobs/`, auch bei
MySQL) und gehören deshalb mit ins Backup – ebenso `SP_DATA_DIR/secret.key`, falls der
E-Mail-Versand ohne `SP_SECRET_KEY` eingerichtet ist (ohne den Schlüssel ist das gespeicherte
SMTP-Passwort nicht mehr lesbar). Uploads brauchen die PHP-Erweiterung `fileinfo` und passende
PHP-Grenzen (`upload_max_filesize = 12M`, `post_max_size = 16M`; Docker setzt sie, auf Shared
Hosting mit PHP-FPM gilt `api/.user.ini`). Nicht mehr verwendete Anhänge räumt ein täglicher
Cronjob mit `php api/cli.php gc-attachments` zuverlässig auf.

**Verlauf und Versionen** liegen in der Datenbank (Migration 13 legt die Tabellen beim ersten
Aufruf an; ältere Sessions beginnen mit leerem Verlauf). Gespeicherte Versionen sind
vollständige, komprimierte Stände – höchstens 200 bzw. `SP_VERSIONS_SESSION_QUOTA` (Standard
25 MB) je Session –, die Datenbank wächst also mit. Aufgeräumt wird ohne Cron nebenbei beim
Speichern (Aktivität älter als `SP_ACTIVITY_RETENTION_DAYS`, automatische Versionen älter als 90
Tage ausgedünnt), vollständig mit `php api/cli.php history-cleanup`. Anhänge, die eine Version
erwähnt, bleiben erhalten, solange es sie gibt. MySQL-Backups mit `mysqldump --hex-blob`
(Versionen sind BLOBs); eine ältere App-Version nicht länger als die Karenzzeit der Anhänge
zurückspielen – ihr Aufräumen kennt die Versionen nicht. Details:
[`api/README.md` → Backups](./api/README.md#backups).

**E-Mail-Versand:** Der Mailserver wird unter Einstellungen → E-Mail-Versand eingerichtet (oder
per `SP_SMTP_*`); in Docker/Dokploy `SP_SECRET_KEY` setzen. Viele Hosting- und VPS-Anbieter
sperren ausgehende Mail-Ports (25, oft auch 465/587) – nach dem Deployment deshalb eine Testmail
senden (`php api/cli.php mail-test --to=…`); Details:
[`api/README.md` → E-Mail-Versand](./api/README.md#e-mail-versand-smtp).

Konfiguration (Datenbank, Datenverzeichnis, Setup-Token, öffentliche Adresse, Passkeys,
KI-Verbindung, E-Mail-Versand, Proxy, Cookies, Grenzen für Anhänge) und Backups:
[`api/README.md`](./api/README.md#konfiguration).

## Erstes Admin-Konto

Solange es kein Konto gibt, leitet die App auf `/setup`: Dort wird das erste Konto angelegt, es
erhält Admin-Rechte. Auf öffentlich erreichbaren Servern **immer `SP_SETUP_TOKEN` setzen**,
sonst kann die erste Person, die die Seite öffnet, Admin werden; die Seite fragt das Token dann
ab. Alternativ per Kommandozeile:

```bash
php api/cli.php create-admin --email=du@example.org --name="Dein Name"
```

Danach lädt die Administration (Einstellungen → Einladungen) weitere Personen per Link ein –
mit eingerichtetem Mailserver (Einstellungen → E-Mail-Versand) auch direkt per E-Mail – oder
öffnet die Registrierung (Einstellungen → Registrierung).

## Lizenz

Sessionplan steht unter der **GNU Affero General Public License v3.0 (AGPL-3.0)**: Wer eine
veränderte Fassung als Netzwerkdienst anbietet, muss deren Quelltext ebenfalls offenlegen.
Volltext: [LICENSE](./LICENSE).

Mitgelieferte Schriften (selbst gehostet, keine Anfragen an Dritte):

- **Archivo** – SIL Open Font License 1.1, [`public/assets/archivo-LICENSE.txt`](./public/assets/archivo-LICENSE.txt).
- **PT Sans** (ParaType) – SIL Open Font License 1.1 mit den Reserved Font Names „PT Sans“ und
  „ParaType“, [`public/assets/pt-sans-LICENSE.txt`](./public/assets/pt-sans-LICENSE.txt)
  (aus google/fonts). Die vier WOFF2-Dateien (latin und latin-ext, 400 und 700) stammen
  unverändert aus `@fontsource/pt-sans@5.3.1`; sie werden weder neu kodiert noch verkleinert,
  sonst wären sie eine „Modified Version“ und dürften den Namen nicht tragen. Kursiv und
  Kyrillisch sind bewusst nicht enthalten (siehe `public/assets/ui-theme.css`).

## Mitarbeit und Sicherheit

Fehlerberichte und Pull Requests sind willkommen, siehe [CONTRIBUTING.md](./CONTRIBUTING.md).
Sicherheitslücken bitte vertraulich melden, siehe [SECURITY.md](./SECURITY.md).
