# Sessionplan-API (PHP)

JSON-API für Konten (Passwort und Passkeys, Profilbilder), gespeicherte Sessions, Freigaben,
Anhänge, geteilten Live-Zustand, Administration und die KI-Verbindung (MCP-Server mit OAuth 2.1).
PHP 8.3, nur PDO (keine Composer-Abhängigkeiten), SQLite (Standard) oder MySQL/MariaDB.
Der vollständige Vertrag (Pfade, Statuscodes, Fehlercodes, JSON-Formen) steht in
[`docs/API.md`](../docs/API.md).

## Aufbau

```
api/
├── index.php          Front-Controller: alle Anfragen unter /api/ landen hier
├── .htaccess          Apache: leitet /api/* auf index.php, sperrt Interna, reicht
│                      den Authorization-Header durch (CGIPassAuth)
├── .user.ini          PHP-Upload-Grenzen für PHP-FPM/Shared Hosting (wie im Dockerfile)
├── cli.php            Kommandozeile (create-admin, reset-password, migrate, data-upgrade-report,
│                      gc-attachments, history-cleanup, mcp-revoke, mcp-cleanup, mail-test)
├── dev-router.php     Router für `php -S` (nur Entwicklung, wird nicht deployt)
└── _lib/              Interne Module (per .htaccess gesperrt)
    ├── bootstrap.php  Lädt alles, prüft PHP-Version, liest .env
    ├── env.php        .env-Loader, Konfiguration, Client-IP, HTTPS-Erkennung
    ├── util.php       Zeitstempel (ISO-8601 UTC), IDs (base62), Tokens (base64url)
    ├── http.php       Request (JSON-Body mit Größenlimit), ApiError, Antworten
    ├── db.php         PDO-Verbindung, Transaktionen, Locks, Upsert
    ├── migrations.php Versionierte Migrationen (getrennte SQL für sqlite/mysql)
    ├── validation.php Eingabeprüfungen (Name, E-Mail, Passwort, Domains …)
    ├── ratelimit.php  Fehlversuchs-Zähler in der Tabelle rate_limits
    ├── auth.php       Login-Cookie, Logins, CSRF, require_login/require_admin
    ├── settings.php   Registrierung & Branding (app_settings), Logo-Prüfung
    ├── models.php     Personen/Sessions lesen & darstellen, session_permission(),
    │                  Standardkategorien (SP_DEFAULT_BLOCK_TYPES), Favorit/Archiv pro
    │                  Person (session_user_prefs)
    ├── agenda.php     Ablauf-Link: session_agenda_data() baut die Plandaten als Allowlist
    │                  neu auf (nur Blöcke, Zeiten, Dauer, verwendete Kategorien, Tage, Räume)
    ├── blobs.php      Inhaltsadressierte Dateiablage (SP_DATA_DIR/blobs), Registry der
    │                  Verweis-Tabellen (SP_BLOB_REFERENCES), Freigeben, Abgleich
    ├── attachments.php Anhänge: erlaubte Typen (finfo), Dateinamen, Kontingente,
    │                  Verweisabgleich mit data, Kopieren, Aufräumen (GC)
    ├── live.php       Geteilter Live-Zustand (session_live, eigene Version)
    ├── history_diff.php Verlauf, rein: semantischer Vergleich zweier Stände, Zusammenfassen
    │                  zur Netto-Wirkung, Inhalts-Hash (ohne Datenbank, Unit-Tests)
    ├── history.php    Verlauf: wer handelt (SpActor), history_after_write() im Schreibkern,
    │                  Aktivitätsprotokoll, Versionen (Grenzen, Ausdünnen, Wiederherstellen),
    │                  Schwärzen eingeschränkter Felder, Aufräumen
    ├── member_persons.php Mitwirkende für Konten mit Zugriff: Person anlegen bzw. entfernen bei
    │                  Zugriffs-Ereignissen (nur data.persons, eigene Version), Zusammenlegen
    │                  einer Person mit einem Konto (persons/link), öffentliche Daten ohne
    │                  nirgends eingeplante Personen mit Konto
    ├── avatars.php    Profilbilder: Prüfung ohne GD (Typ, Aufbau, keine Animation/
    │                  Metadaten/Polyglots, Maße), Speichern/Entfernen über blobs.php,
    │                  avatarUrl und UserRef-Darstellung (user_ref_out)
    ├── webauthn.php   WebAuthn-Prüfung ohne Composer: CBOR, Authenticator-Daten, COSE
    │                  (ES256/RS256 über openssl, Ed25519 über sodium), Registrierung, Assertion
    ├── passkeys.php   Passkeys: Challenges (Hash, einmalig, 10 min), Speicherung, Optionen
    ├── secrets.php    Verschlüsselte Geheimnisse (AES-256-GCM): SP_SECRET_KEY oder
    │                  SP_DATA_DIR/secret.key, Schlüsselwahl per kid
    ├── smtp.php       SMTP-Client ohne Composer: STARTTLS/TLS mit Zertifikatsprüfung,
    │                  AUTH PLAIN/LOGIN, Fristen, deutsche Fehlermeldungen
    ├── mail.php       E-Mail-Versand: SMTP-Einstellungen (app_settings "smtp" oder
    │                  SP_SMTP_*), Status, MIME-Aufbau, Versand, mail_log, Limits
    ├── mail_templates.php Texte der E-Mails (Einladung, Passwort-Link, Testmail)
    ├── oauth.php      OAuth-2.1-Server der KI-Verbindung: Metadaten, Scopes,
    │                  Weiterleitungen (inkl. Loopback-Regel), PKCE, CIMD-Abruf mit SSRF-
    │                  Schutz, DCR, Codes, Tokens, Refresh-Rotation, Widerruf, PATs, Aufräumen
    ├── mcp/           MCP-Server: server.php (Protokoll, beide Ären, Header, Fehler),
    │                  tools.php (sechs Werkzeuge, Audit), session_validator.php
    │                  (Normalisieren, JSON-Schema-Prüfung gegen sessionplan.schema.json,
    │                  Semantik)
    ├── router.php     Routing-Tabelle und Request-Lebenszyklus
    └── handlers/      Ein Handler pro Bereich: auth, me, sessions, shares, public, admin,
                       attachments, live, passkeys, oauth, mcp, me_mcp, avatars, mail, history
```

Ablauf einer Anfrage (`router.php`): Basis-Header setzen → Pfad nach `/api/` bestimmen →
Route suchen (404/405) → Migrationen prüfen (eine billige Abfrage; nur bei Bedarf unter Lock
migrieren) → Zugriffsstufe prüfen (`public`: `X-Requested-With: sessionplan` für schreibende
Methoden; `user`/`admin`: Login, `X-CSRF-Token`, ggf. Rolle; `wellknown`/`oauth`/`mcp`: keine
Prüfung im Router – die Handler prüfen Bearer-Token bzw. OAuth-Regeln selbst und antworten im
jeweiligen Protokollformat) → Handler. Fehler werden als
`ApiError` geworfen und einheitlich als JSON ausgegeben; alle anderen Exceptions werden
geloggt und als 500 beantwortet (Details nur mit `SP_ENV=development`). Gibt ein Handler eine
`FileResponse` zurück (Anhänge), ersetzt `send_file()` die JSON-Header durch Download-Header,
beantwortet `If-None-Match` mit 304 und streamt die Datei.

Wichtige Regeln im Code:

- **Berechtigungen** entscheidet ausschließlich `session_permission()` (`owner`/`edit`/`view`/
  `none`); `session_require()` übersetzt das in 404 (kein Zugriff) bzw. 403 (zu wenig Rechte).
  Admins haben keinen automatischen Zugriff auf fremde Sessions.
- **Speichern** ist optimistisch versioniert in einem Statement
  (`UPDATE … SET version = version + 1 … WHERE id = ? AND version = ?`).
- **Feldsichtbarkeit** (`fields[].visibleTo`) setzt ausschließlich `field_visibility.php` durch:
  Jeder Weg, der Session-Daten an andere als die Owner-Person ausliefert (auch Kopien, Anhänge,
  Links, MCP), muss `session_data_for_reader()` bzw. `session_public_data()` und für Anhänge
  `attachment_access_filter()` verwenden. Schreiben läuft nur über `session_store_versioned()`,
  das für andere als die Owner-Person unsichtbare Felder wieder einführt und die Zugriffsregel
  prüft (403 `visibility_owner_only`). Ein neuer Schreib- oder Leseweg ohne diese Funktionen ist
  ein Datenleck. `sessions.removed_hidden_values` (Werte eingeschränkter Felder entfernter
  Einträge, für Rückgängig) liest nur `session_prepare_write()`; nie in eine Antwort übernehmen.
- **Verlauf** (`history.php`): Jeder neue Weg, der `sessions.data_json` ändert, muss durch den
  Schreibkern gehen (oder `history_after_write()` in seiner Transaktion aufrufen), sonst fehlt er
  im Aktivitätsprotokoll und in der täglichen Version. Wer handelt, bestimmt der Server
  (`SpActor::web()`/`mcp()`/`system()`), nie der Body. Versionen und Vergleiche gehen an andere
  als die Owner-Person nur über `version_data_for_reader()`/`history_redact_fields()` mit
  `history_hidden_field_ids()` (damals ∪ heute); Records im Protokoll tragen nie Feldwerte,
  interne Schlüssel (`_…`) verlassen den Server nie (`history_record_public()`). Binärdaten
  (`session_versions.data_blob`) nur über `q_lob()` schreiben.
- **Tokens:** Login-, Einladungs- und Reset-Tokens sowie OAuth-Codes, Zugriffs-, Refresh- und
  persönliche Zugriffstoken (MCP) liegen nur als SHA-256 in der Datenbank.
- **KI-Verbindung (MCP):** `/api/mcp` nimmt nur `Authorization: Bearer`, nie Cookies; REST nimmt
  nie Bearer-Tokens. Schreibende Werkzeuge nutzen dieselben Kernfunktionen wie REST
  (`session_insert_row()`, `session_store_versioned()`, `session_rename()` in
  `handlers/sessions.php`) und dieselbe Rechteprüfung. Neue Felder im Datenmodell gehören in
  `public/data/sessionplan.schema.json` – der MCP-Validator liest das Schema zur Laufzeit und
  scheitert laut an unbekannten Schema-Schlüsselwörtern (Test `tests/api/mcp.test.ts`).
- **SQL** nur als Prepared Statements mit `?`; Tabellen-/Spaltennamen kommen nur aus dem Code.
- **Zeitstempel** sind Strings `YYYY-MM-DDTHH:MM:SSZ` (sortierbar, identisch in SQLite/MySQL);
  `serverTime` in Antworten trägt Millisekunden.
- **Dateien** (Anhänge, Profilbilder) liegen nur in der Blob-Ablage
  (`blobs.php`): gespeichert unter ihrem SHA-256, nie unter Nutzer-Dateinamen. Wer Blobs
  referenziert, trägt Tabelle und Spalte in `SP_BLOB_REFERENCES` ein; Anlegen von Verweisen und
  Freigeben laufen unter demselben Lock (`blob_locked()`), Freigeben erst nach dem Commit.
- **Live-Zustand** liegt in `session_live` mit eigener Version und ändert nie `version` oder
  `updated_at` der Session.
- **Zugriffs-Ereignisse ändern den Plan:** Freigabe hinzufügen/entziehen, Verlassen, Beitritt per
  Link, Übertragen sowie Deaktivieren, Reaktivieren und Löschen eines Kontos gleichen
  `data.persons` ab (`member_persons_sync()` in `member_persons.php`, in der Transaktion des
  Ereignisses; Admin-Ereignisse danach je Session). Das erhöht dann die Version der Session,
  ändert aber nur `persons` – nie `updated_at`, nie andere Plandaten. Neue Zugriffswege müssen
  `member_persons_sync()` aufrufen, neue Wege, Sessions anzulegen,
  `session_data_with_owner_person()`. Plandaten lassen ein Zugriffs-Ereignis nie scheitern
  (unlesbar, zu groß → unverändert, Fehlerprotokoll `[sessionplan] Mitwirkende: …`).

## Lokal entwickeln

```bash
npm install
npm run dev:full      # Vite (Port 8080) + API (Port 8081), Vite leitet /api/ weiter
# oder getrennt:
npm run dev           # Frontend
npm run dev:api       # API: php -S 127.0.0.1:8081 api/dev-router.php
```

`dev:api` setzt `SP_ENV=development`, die Upload-Grenzen wie im Dockerfile (`-d
upload_max_filesize=12M -d post_max_size=16M -d max_file_uploads=5`) und
`SP_DATA_DIR=./.dev-data` (SQLite und Anhänge im Repo, per
`.gitignore` ausgeschlossen; der Vite-Dev-Server liefert `.dev-data/` und `*.sqlite*` per
`server.fs.deny` nicht aus, obwohl er auf allen Schnittstellen lauscht). Beim ersten Aufruf zeigt `/api/auth/state` `setupRequired: true`;
das Frontend führt dann durch die Ersteinrichtung – oder:

```bash
SP_DATA_DIR=./.dev-data php api/cli.php create-admin --email=du@example.org --name="Dein Name"
```

Tests (startet eigene PHP-Server mit frischen Temp-Verzeichnissen):

```bash
npm run test:api
# gegen MySQL/MariaDB (pro Testserver wird <dbname>_t<n> neu angelegt):
SP_DB_DSN='mysql:host=127.0.0.1;dbname=sp_test' SP_DB_USER=… SP_DB_PASSWORD=… npm run test:api
```

Darunter: `mcp-sdk.test.ts` verbindet die offiziellen MCP-SDKs (`@modelcontextprotocol/sdk`,
Ära mit `initialize`, und `@modelcontextprotocol/client`, Aushandlung → 2026-07-28) mit
`/api/mcp` – per Zugriffstoken, über den OAuth-Ablauf des SDKs (DCR, PKCE) und ohne Token (401
mit `resource_metadata`); `migrations.test.ts` bringt mit `tests/api/migrate-to.php` eine
Datenbank auf Stand 5 (vor Passkeys, MCP und Profilbildern, mit Daten) und prüft das automatische Upgrade auf die
neueste Version (bei MySQL auch das Wiederholen nach einem abgebrochenen Lauf).

## Konfiguration

Über Umgebungsvariablen oder eine `.env`-Datei (gesucht wird zuerst **ein Verzeichnis über dem
Webroot**, dann `api/.env`; echte Umgebungsvariablen gewinnen). Vorlage: `.env.example`.

| Variable | Zweck |
|---|---|
| `SP_DB_DSN` | PDO-DSN; leer = SQLite in `SP_DATA_DIR/sessionplan.sqlite` |
| `SP_DB_USER`, `SP_DB_PASSWORD` | Zugangsdaten für MySQL/MariaDB |
| `SP_DATA_DIR` | Datenverzeichnis außerhalb des Webroots (Standard: `../sessionplan-data` neben dem Webroot) |
| `SP_SETUP_TOKEN` | Schützt die Ersteinrichtung über das Web |
| `SP_ENV` | `development` liefert Fehlerdetails, Standard `production` |
| `SP_TRUSTED_PROXY_HEADER` | Hinter einem Reverse-Proxy Pflicht: Header, an den der Proxy die Client-IP anhängt (z. B. `X-Forwarded-For`); es zählt der vom Proxy angehängte (letzte) Eintrag |
| `SP_TRUSTED_PROXY_HOPS` | Anzahl eigener Proxys, die an diesen Header anhängen (Standard 1) |
| `SP_FORCE_SECURE_COOKIE` | `1` hinter TLS-terminierendem Proxy ohne `HTTPS=on` |
| `SP_PASSWORD_COST` | bcrypt-Kosten 10–15 (Standard: PHP-Standard) |
| `SP_MAX_SESSIONS_PER_USER` | Höchstzahl eigener Sessions je Person (Standard 1000, `0` = unbegrenzt) |
| `SP_ATTACHMENT_MAX_BYTES` | Höchstgröße je Anhang (Standard `10M`, `0` = Uploads aus; zusätzlich begrenzt durch `upload_max_filesize`/`post_max_size`) |
| `SP_ATTACHMENT_SESSION_QUOTA` | Summe der Anhänge je Session (Standard `100M`, `0` = unbegrenzt) |
| `SP_ATTACHMENT_USER_QUOTA` | Speicher für Anhänge je Owner-Person, gleiche Dateien einmal gezählt (Standard `500M`, `0` = unbegrenzt) |
| `SP_ATTACHMENT_GRACE_HOURS` | Stunden, die nicht mehr verwendete Anhänge erhalten bleiben (Standard 168); nie verwendete Uploads mindestens 1, höchstens 24 Stunden |
| `SP_PUBLIC_URL` | Öffentliche Basis-URL (z. B. `https://sessionplan.example.org`, ohne Pfad); **in Produktion Pflicht** für Passkeys und die KI-Verbindung (MCP/OAuth) – ohne sie sind beide aus, der `Host`-Header wird nur mit `SP_ENV=development` verwendet |
| `SP_WEBAUTHN_RP_ID` | Optional: Relying-Party-ID der Passkeys, nur um sie über Subdomains zu teilen (Host von `SP_PUBLIC_URL` oder eine übergeordnete Domain) |
| `SP_PASSKEYS` | `0` schaltet die Anmeldung per Passkey ab (gespeicherte Passkeys lassen sich weiter verwalten) |
| `SP_MCP_ENABLED` | `0` schaltet die KI-Verbindung ab (MCP, OAuth, persönliche Zugriffstoken) |
| `SP_OAUTH_DCR`, `SP_OAUTH_CIMD` | `0` schaltet die dynamische Client-Registrierung bzw. Client-ID-Metadatendokumente ab |
| `SP_OAUTH_CIMD_HOSTS` | Optionale Liste erlaubter CIMD-Hosts (z. B. `claude.ai,chatgpt.com`) |
| `SP_MCP_ALLOWED_ORIGINS` | Zusätzlich erlaubte `Origin`-Header für `/api/mcp` (z. B. MCP Inspector `http://localhost:6274`) |
| `SP_MAIL_ENABLED` | `0` schaltet den E-Mail-Versand hart ab |
| `SP_SMTP_HOST` … | Gesetzt = SMTP komplett aus der Umgebung (siehe „E-Mail-Versand (SMTP)“ unten), sonst in der Oberfläche |
| `SP_SMTP_CA_FILE` | PEM-Datei mit vertrauenswürdigen Zertifikaten statt der System-CAs |
| `SP_SMTP_TIMEOUT` | Gesamtfrist je E-Mail in Sekunden (Standard 30, 2–120) |
| `SP_MAIL_DAILY_LIMIT` | E-Mails je 24 Stunden für die Instanz (Standard 200, `0` = unbegrenzt) |
| `SP_SECRET_KEY` | Schlüssel (≥ 32 Zeichen) für das gespeicherte SMTP-Passwort; leer = `SP_DATA_DIR/secret.key` |
| `SP_TIMEZONE` | Zeitzone für Datumsangaben in E-Mails und für den Kalendertag der täglichen Version (Standard `Europe/Berlin`) |
| `SP_VERSIONS_SESSION_QUOTA` | Speicher für gespeicherte Versionen je Session, komprimiert (Standard `25M`, `0` = unbegrenzt) |
| `SP_ACTIVITY_RETENTION_DAYS` | Aufbewahrung des Aktivitätsprotokolls in Tagen (Standard 365, mindestens 30, `0` = unbegrenzt) |

PHP-Grenzen für Uploads: `upload_max_filesize = 12M`, `post_max_size = 16M`,
`max_file_uploads = 5`, `max_input_time = 300`. Das Docker-Image setzt sie in der php.ini; unter
PHP-FPM/FastCGI (die meisten Shared-Hosting-Angebote) liest PHP `api/.user.ini` (wird mit
deployt; Änderungen wirken nach bis zu 5 Minuten). Unter mod_php gilt `.user.ini` nicht: dort die
Werte im Hosting-Panel bzw. in der php.ini setzen (oder `php_value` in `api/.htaccess`, sofern
`AllowOverride Options` erlaubt ist – sonst antwortet Apache mit 500). Die wirksame Höchstgröße
meldet `GET /api/auth/state` als `limits.attachmentMaxBytes`. Ein vorgeschalteter nginx braucht
`client_max_body_size 16m;`.

## Deployment auf Shared Hosting (z. B. Hostinger)

1. Lokal bauen: `npm ci && npm run build`. `dist/` enthält danach SPA **und** `dist/api/`
   (ohne Tests und `dev-router.php`).
2. Den **Inhalt** von `dist/` nach `public_html/` hochladen (inkl. der `.htaccess`-Dateien).
3. MySQL-Datenbank und -Benutzer im Hosting-Panel anlegen.
4. Eine `.env` **über** dem Webroot anlegen, also neben `public_html/` (z. B.
   `/home/<konto>/domains/<domain>/.env`), nicht darin:

   ```ini
   SP_DB_DSN=mysql:host=127.0.0.1;port=3306;dbname=u123_sessionplan;charset=utf8mb4
   SP_DB_USER=u123_sessionplan
   SP_DB_PASSWORD=…
   SP_SETUP_TOKEN=<lange Zufallszeichenkette>
   SP_PUBLIC_URL=https://sessionplan.example.org
   ```

   Aus der App heraus immer `127.0.0.1` (oder `localhost`) verwenden, nicht den externen
   Datenbank-Hostnamen. `SP_PUBLIC_URL` ist die Adresse, unter der die App erreichbar ist
   (an der Wurzel der Domain); ohne sie sind Passkeys und die KI-Verbindung aus. Ohne `SP_DB_DSN` wird SQLite in `../sessionplan-data/` neben dem
   Webroot angelegt (das Verzeichnis muss für PHP beschreibbar sein).
5. PHP-Version im Panel auf 8.3 stellen; `pdo_mysql` (bzw. `pdo_sqlite`) muss aktiv sein, für
   Anhänge außerdem `fileinfo` (ohne sie meldet die API Uploads als deaktiviert), für Passkeys
   `openssl` und `sodium`, für Client-ID-Metadatendokumente der KI-Verbindung `curl`.
6. HTTPS: `public_html/.htaccess` leitet HTTP auf HTTPS um (außer `localhost`) und sendet über
   HTTPS `Strict-Transport-Security`; dafür muss das Zertifikat im Panel aktiv sein.
7. Seite öffnen und die Ersteinrichtung mit dem `SP_SETUP_TOKEN` durchführen – oder per SSH:
   `php public_html/api/cli.php create-admin --email=… --name=…`.

Die Tabellen werden beim ersten Request automatisch angelegt (oder vorab mit
`php public_html/api/cli.php migrate`). Bei Updates einfach den neuen `dist/`-Inhalt hochladen;
Daten liegen in der Datenbank bzw. außerhalb des Webroots und bleiben erhalten.

Anhänge liegen auch bei MySQL im Dateisystem unter `SP_DATA_DIR/blobs/` (Standard
`../sessionplan-data/blobs/` neben dem Webroot) – das Verzeichnis muss für PHP beschreibbar sein.
Nicht mehr verwendete Anhänge räumt die API beim Speichern gelegentlich selbst auf; zuverlässiger
ist ein täglicher Cronjob (Hosting-Panel): `php /home/<konto>/…/public_html/api/cli.php
gc-attachments`. Ebenso räumt sie den Verlauf nebenbei auf (Aktivität älter als
`SP_ACTIVITY_RETENTION_DAYS`, automatische Versionen älter als 90 Tage ausdünnen); vollständig
mit `php …/api/cli.php history-cleanup` – ein Cronjob ist dafür nicht nötig.

## Deployment mit Docker

```bash
echo "SP_SETUP_TOKEN=$(openssl rand -hex 24)" >> .env   # einmalig; compose liest .env
echo "SP_PUBLIC_URL=https://sessionplan.example.org" >> .env   # Passkeys und KI-Verbindung
docker compose up -d --build                             # startet ohne SP_SETUP_TOKEN nicht
# Erstes Admin-Konto alternativ per CLI:
docker compose exec -u www-data sessionplan php /var/www/html/api/cli.php create-admin --email=… --name=…
```

Das Image (`Dockerfile`) baut die SPA mit Node 22 und liefert sie mit `php:8.3-apache` aus
(`mod_rewrite`, `mod_headers`, `pdo_mysql`, `pdo_sqlite`). Die SQLite-Datenbank liegt im Volume
`/var/lib/sessionplan`. Für TLS einen Reverse-Proxy davor setzen und `SP_FORCE_SECURE_COOKIE=1`
sowie `SP_TRUSTED_PROXY_HEADER` (z. B. `X-Forwarded-For`) konfigurieren – ohne Letzteres teilen
sich alle Personen die IP des Proxys, und 10 Fehlversuche sperren alle Logins für 15 Minuten.
Apache leitet HTTP auf HTTPS um, außer für `localhost` und bei `X-Forwarded-Proto: https` (der
Proxy muss diesen Header senden); für eine reine HTTP-Testinstanz im LAN `SP_ALLOW_HTTP=1` setzen.
Für MySQL `SP_DB_DSN`, `SP_DB_USER` und `SP_DB_PASSWORD` setzen. CLI-Befehle im Container
immer als `www-data` ausführen (`docker compose exec -u www-data …`), damit SQLite-Dateien
(inkl. `-wal`/`-shm`) und Anhänge nicht root gehören. Anhänge liegen im selben Volume unter
`/var/lib/sessionplan/blobs`; die Grenzen `SP_ATTACHMENT_*` lassen sich über `.env` setzen
(über 12 MB je Datei nur zusammen mit einer angepassten php.ini). Aufräumen per Cron auf dem Host:
`docker compose exec -T -u www-data sessionplan php /var/www/html/api/cli.php gc-attachments`.
Anhänge und Verlauf räumt die API auch ohne Cron nebenbei auf (Docker/Dokploy haben keinen);
`history-cleanup` erledigt den Verlauf bei Bedarf vollständig.

**Dokploy** (Compose-Deployment hinter Traefik): Im Environment des Dienstes mindestens
`SP_SETUP_TOKEN`, `SP_PUBLIC_URL=https://<domain>` (genau die Domain, unter der Traefik die App
ausliefert, ohne `/` am Ende), `SP_FORCE_SECURE_COOKIE=1` und
`SP_TRUSTED_PROXY_HEADER=X-Forwarded-For` setzen; `docker-compose.yml` reicht diese und die
übrigen `SP_*`-Variablen (`SP_WEBAUTHN_RP_ID`, `SP_PASSKEYS`, `SP_MCP_ENABLED`, `SP_OAUTH_*`,
`SP_MCP_ALLOWED_ORIGINS`, `SP_MAIL_*`, `SP_SMTP_*`, `SP_SECRET_KEY`, `SP_TIMEZONE`,
`SP_VERSIONS_SESSION_QUOTA`, `SP_ACTIVITY_RETENTION_DAYS`) durch.
Für den E-Mail-Versand empfiehlt sich `SP_SECRET_KEY` (z. B. `openssl rand -base64 48`) im
Environment: Sonst liegt der Schlüssel als `secret.key` im selben Volume wie die
SQLite-Datenbank. Viele VPS- und Hosting-Anbieter (auch die Server, auf denen Dokploy läuft)
sperren ausgehende Mail-Ports (25, oft auch 465/587): nach dem Deployment im Terminal des
Dienstes `php /var/www/html/api/cli.php mail-test --to=…` als `www-data` ausführen; bei einer
Zeitüberschreitung den Port beim Anbieter freischalten lassen oder Port 2525 des Mail-Dienstes
nutzen (siehe „E-Mail-Versand (SMTP)“). Ohne `SP_PUBLIC_URL` startet die App, aber Passkeys, die
KI-Verbindung und Links in E-Mails bleiben aus (Hinweis im Fehlerprotokoll nur bei ungültigem
Wert). Nach einem Wechsel der Domain sind Passkeys und KI-Verbindungen neu einzurichten.

## Passkeys

Die Anmeldung per Passkey (WebAuthn) ergänzt das Passwort. Voraussetzungen:

- `SP_PUBLIC_URL` gesetzt; Origin der Passkeys ist genau diese Adresse, die Relying-Party-ID
  ihr Host (oder `SP_WEBAUTHN_RP_ID`). IP-Adressen sind als RP-ID nicht möglich – lokal
  `http://localhost:…` verwenden, nicht `127.0.0.1`.
- PHP-Erweiterungen `openssl` (ES256, RS256) und `sodium` (Ed25519); fehlt eine, meldet
  `auth/state` `passkeys.enabled = false`. Das Docker-Image prüft beide beim Build.
- Ein Wechsel der Domain oder der RP-ID macht vorhandene Passkeys unbrauchbar (die Personen
  melden sich mit dem Passwort an und legen neue an). Ein Passwort-Reset löscht keine Passkeys;
  Admins können unter Einstellungen → Nutzer\*innen alle Passkeys einer Person entfernen
  (verlorenes Gerät), deaktivierte Konten können sich auch per Passkey nicht anmelden.

## Erstes Admin-Konto

- **Über das Web:** Solange keine Person existiert, meldet `/api/auth/state`
  `setupRequired: true` und `POST /api/auth/setup` legt das erste Admin-Konto an. Auf
  öffentlich erreichbaren Servern unbedingt `SP_SETUP_TOKEN` setzen – sonst kann die erste
  Person, die die Seite aufruft, Admin werden. Das Token kann nach der Einrichtung entfernt
  werden (außer bei Docker Compose: `docker-compose.yml` verlangt es immer, damit ein Start ohne
  Token nicht versehentlich eine offene Ersteinrichtung bereitstellt).
- **Über die CLI:** `php api/cli.php create-admin --email=… --name=… [--password=…]`. Ohne
  `--password` wird im Terminal gefragt bzw. (ohne Terminal) ein Passwort erzeugt und
  ausgegeben.
- Passwort vergessen (auch das eigene Admin-Passwort): `php api/cli.php reset-password --email=…`
  (beendet alle Logins und offenen Reset-Links) oder ein Reset-Link aus der Administration.

## KI-Verbindung (MCP)

Der MCP-Server läuft unter `<SP_PUBLIC_URL>/api/mcp`, die OAuth-Metadaten unter
`/.well-known/oauth-*` an der Wurzel der Domain (die App muss deshalb an der Domain-Wurzel
liegen, nicht in einem Unterverzeichnis). Voraussetzungen:

- `SP_PUBLIC_URL` gesetzt (z. B. `https://sessionplan.example.org`, ohne `/` am Ende). Ohne
  sie ist die KI-Verbindung in Produktion aus (`auth/state.mcp.enabled = false`). Ein späterer
  Wechsel der Adresse macht alle Tokens ungültig – Verbindungen müssen neu hergestellt werden.
- Apache mit mod_php reicht `Authorization` nur dank `CGIPassAuth On` bzw. der Rewrite-Regel in
  `public/.htaccess`/`api/.htaccess` an PHP weiter; fehlen die `.htaccess`-Dateien, antwortet
  `/api/mcp` immer mit 401. Vor einem nginx/Traefik muss der Header unverändert durchgehen
  (Standard).
- ext-curl für Client-ID-Metadatendokumente (CIMD; im Docker-Image enthalten). Ohne curl
  bleibt nur die dynamische Registrierung (DCR).
- Abgelaufene Codes/Tokens und ungenutzte Verbindungen räumt die API gelegentlich selbst auf;
  zuverlässiger per Cronjob `php …/api/cli.php mcp-cleanup`. Notfall: `php …/api/cli.php
  mcp-revoke --email=…` widerruft alle Verbindungen und Zugriffstoken einer Person.
- Test mit dem MCP Inspector: `SP_MCP_ALLOWED_ORIGINS=http://localhost:6274`, dann
  `npx @modelcontextprotocol/inspector` und die Server-URL eintragen.

## E-Mail-Versand (SMTP)

Einladungen und Links zum Zurücksetzen des Passworts lassen sich direkt per E-Mail senden,
sobald ein Mailserver eingerichtet ist: Einstellungen → „E-Mail-Versand“ (nur Admins). Ohne
Einrichtung bleibt alles wie bisher (Links zum Kopieren). Details und Regeln: `docs/API.md`,
Abschnitt „E-Mail-Versand (SMTP)“.

- **Voraussetzungen:** `SP_PUBLIC_URL` (Links in E-Mails entstehen nur daraus; Testmails gehen
  auch ohne), PHP-Erweiterung `openssl` (im Docker-Image enthalten), ausgehende Verbindungen zum
  Mailserver (Port 587, 465 oder z. B. 2525).
- **Passwort:** wird nur verschlüsselt gespeichert und nie wieder angezeigt. Schlüssel:
  `SP_SECRET_KEY` oder automatisch `SP_DATA_DIR/secret.key` (`0600`). Ändert man Server, Port,
  Verschlüsselung oder Benutzername, muss das Passwort neu eingegeben werden.
- **Konfiguration per Umgebung** (statt Oberfläche, z. B. mit Docker-Secrets): `SP_SMTP_HOST`,
  `SP_SMTP_PORT`, `SP_SMTP_ENCRYPTION` (`starttls`/`tls`/`none`), `SP_SMTP_USERNAME`,
  `SP_SMTP_PASSWORD` oder `SP_SMTP_PASSWORD_FILE`, `SP_SMTP_FROM` (Pflicht), `SP_SMTP_FROM_NAME`,
  `SP_SMTP_REPLY_TO`. Ist `SP_SMTP_HOST` gesetzt, zeigt die Oberfläche die Werte nur an.
  `SP_MAIL_ENABLED=0` schaltet den Versand ganz ab.
- **Prüfen:** In der Oberfläche „Testmail senden“ (zeigt bei Fehlern ein Protokoll) oder auf dem
  Server: `php api/cli.php mail-test --to=du@example.org` (Docker:
  `docker compose exec -u www-data sessionplan php /var/www/html/api/cli.php mail-test --to=…`).
- **Wenn keine Verbindung zustande kommt:** Viele VPS- und Hosting-Anbieter sperren ausgehende
  Mail-Ports (25, oft auch 465/587) – die Testmail meldet dann eine Zeitüberschreitung. Beim
  Anbieter nachfragen oder Port 2525 nutzen, den viele Mail-Dienste zusätzlich anbieten.
  „Port 587 spricht kein direktes SSL/TLS“ heißt: für 587 „STARTTLS“, für 465 „SSL/TLS“ wählen.
  Gmail braucht ein App-Passwort; Microsoft 365 schaltet die SMTP-Anmeldung mit Passwort ab (ein
  anderer Relay-Dienst ist dann nötig). Interne CA oder selbst signiertes Zertifikat:
  `SP_SMTP_CA_FILE=/pfad/zu/ca.pem` (die Prüfung lässt sich nicht abschalten). Fehlen auf
  Shared Hosting die System-CAs: `SP_SMTP_CA_FILE=/etc/ssl/certs/ca-certificates.crt`.
- **Zustellbarkeit:** Sessionplan signiert nicht selbst (kein DKIM). Die Absenderadresse muss zum
  Mail-Konto bzw. dessen Domain passen (SPF/DKIM/DMARC des Anbieters), sonst landen E-Mails im
  Spam oder werden abgelehnt.
- **Limits:** 30 E-Mails je Admin und 5 je Empfänger*in in 15 Minuten, 10 Testmails je Admin,
  `SP_MAIL_DAILY_LIMIT` (200) je Tag für die Instanz. Jede E-Mail steht 90 Tage in `mail_log`
  (ohne Zugangsdaten); die letzten 20 zeigt die Oberfläche.

## Update mit Datenformat-Umstellung (Migration 14)

Migration 14 ändert kein Schema, sondern schreibt die Pläne aller Sessions in das neue Format um
(eingebautes „Material“ → eigenes Feld „Material“, Feldtyp „text“ → „Text“/`longtext`; Regeln in
`docs/API.md`, „Datenformat-Umstellung (Version 14)“). Sie läuft wie alle Migrationen beim ersten
Request nach dem Update (mit Lock), in Stapeln, ohne Versionssprung der Sessions; bricht sie ab
(Zeitlimit, Neustart), setzt der nächste Request fort. Zeilen, deren Umstellung die Nachprüfung
nicht besteht, bleiben unverändert und stehen im Fehlerprotokoll (`[sessionplan] Migration 14:
…`); sie werden beim Lesen weiter umgestellt.

- **Vorher prüfen (nur lesend):** `php api/cli.php data-upgrade-report` zählt Sessions im alten
  Format, Einträge mit Material, was davon wegfallen bzw. in ein Feld oder die Notizen wandern
  würde, Felder vom Typ „text“ und Bausteine der Bibliotheken mit Material.
- **Große Installationen:** vor dem Freischalten `php api/cli.php migrate` ausführen, dann
  wartet kein Request auf die Umstellung.
- **Speicher:** Für den Datenschritt hebt der Server `memory_limit` kurz auf 256 MB an (falls
  kleiner). Sessions mit mehr als 40 000 Objekten und Listen im Plan (nur über die alte API
  möglich) lässt die Migration aus (Meldung „übersprungen“ im Protokoll); sie werden beim Lesen
  und Speichern umgestellt. Scheitert `php api/cli.php migrate` trotzdem am Speicher (in Docker
  gilt `conf.d/sessionplan.ini` auch für die Kommandozeile), einmalig
  `php -d memory_limit=-1 api/cli.php migrate` ausführen.
- **SQLite:** Bevor die Umstellung etwas schreibt, sichert der Server die Datenbank mit
  `VACUUM INTO` nach `SP_DATA_DIR/sessionplan-before-m14-<UTC-Zeit>.sqlite` (Rechte `0600`,
  die neuesten 3 solcher Sicherungen bleiben, Pfad im Fehlerprotokoll). Gibt es schon eine
  Sicherung für Migration 14 (z. B. nach einem abgebrochenen Lauf), nimmt er keine neue. Prüft
  vorher, ob im Verzeichnis Platz für die doppelte Datenbankgröße ist. Misslingt die Sicherung
  (kein Platz, keine Schreibrechte), läuft die Umstellung nicht – ebenso keine spätere Migration
  –, der Fehler steht im Protokoll, und der nächste Request versucht es erneut; die App läuft
  solange mit den alten Daten weiter (sie stellt beim Lesen um). Braucht SQLite ≥ 3.27 (PHP 8.3
  bringt das mit). Die Sicherung nach erfolgreichem Update von Hand löschen, wenn sie nicht mehr
  gebraucht wird.
- **MySQL/MariaDB:** Der Server legt **keine** Sicherung an. Vor dem Update ein Backup machen
  (siehe „Backups“, `mysqldump --single-transaction --hex-blob …`).
- Gespeicherte Versionen werden nicht umgeschrieben; die App stellt sie beim Anzeigen,
  Vergleichen und Wiederherstellen um. Wurde Material einer Session verschoben, steht im
  Aktivitätsprotokoll ein Eintrag „Automatisch“ (der Server selbst).

## Backups

Zu sichern sind **die Datenbank und das Verzeichnis `SP_DATA_DIR/blobs/`** (Dateien der
Anhänge und Profilbilder, auch bei MySQL). Erst die Datenbank sichern, dann `blobs/` kopieren (z. B. `rsync -a`
oder `tar`): Dateien sind unveränderlich und werden nur hinzugefügt oder (nach Ablauf der
Karenzzeit) gelöscht, so passt die Kopie zur Datenbank. Temporäre Dateien in `blobs/tmp/`
müssen nicht mit. Beim Wiederherstellen beides zurückspielen; danach entfernt
`php api/cli.php gc-attachments --full` Dateien, auf die die wiederhergestellte Datenbank nicht
mehr verweist.

- **SQLite:** Die Datenbank im laufenden Betrieb konsistent kopieren (WAL-Modus, daher nicht
  einfach die Datei kopieren, solange geschrieben wird):

  ```bash
  php -r '$p = new PDO("sqlite:/pfad/zu/sessionplan-data/sessionplan.sqlite");
          $p->exec("VACUUM INTO " . $p->quote("/pfad/zu/backup-" . date("Ymd") . ".sqlite"));'
  ```

  Alternativ `sqlite3 sessionplan.sqlite ".backup backup.sqlite"` oder bei gestopptem Server
  alle Dateien `sessionplan.sqlite*` kopieren. Docker:

  ```bash
  docker compose exec -u www-data sessionplan php -r '$p = new PDO("sqlite:/var/lib/sessionplan/sessionplan.sqlite"); $p->exec("VACUUM INTO " . $p->quote("/var/lib/sessionplan/backup.sqlite"));'
  docker compose cp sessionplan:/var/lib/sessionplan/backup.sqlite ./sessionplan-backup.sqlite
  docker compose cp sessionplan:/var/lib/sessionplan/blobs ./sessionplan-blobs
  ```
- **MySQL/MariaDB:** `mysqldump --single-transaction --hex-blob --default-character-set=utf8mb4 -u USER -p DBNAME > sessionplan.sql`
  (bei Hostinger auch über phpMyAdmin → Export). `--hex-blob`, weil gespeicherte Versionen
  komprimiert als BLOB in `session_versions` liegen; `max_allowed_packet` sollte mindestens 4 MB
  betragen.
- **Verlauf und Speicherbedarf:** Versionen sind vollständige Stände (komprimiert etwa 15 % des
  JSON, z. B. 16 KB für einen typischen, 270 KB für einen 2-MB-Plan), höchstens 200 bzw.
  `SP_VERSIONS_SESSION_QUOTA` je Session. Die SQLite-Datei wächst damit; frei gewordene Seiten
  nutzt sie wieder, `VACUUM INTO` (oben) schreibt kompakte Backups. Anhänge, die nur noch
  Versionen erwähnen, bleiben erhalten, solange es diese Versionen gibt.
- **Kein Zurückspielen einer älteren App-Version** über die Karenzzeit der Anhänge
  (`SP_ATTACHMENT_GRACE_HOURS`) hinaus: Deren Aufräumen kennt die Versionen nicht und löschte
  Dateien, die nur noch Versionen erwähnen.
- **Anhänge:** `SP_DATA_DIR/blobs/` als Verzeichnis kopieren (siehe oben).
- **SMTP-Schlüssel:** `SP_DATA_DIR/secret.key` (nur ohne `SP_SECRET_KEY`) getrennt von
  Datenbank-Backups aufbewahren – zusammen entschlüsseln sie das SMTP-Passwort. Fehlt der
  Schlüssel nach einer Wiederherstellung, meldet „E-Mail-Versand“, dass das Passwort neu
  einzugeben ist; sonst geht nichts verloren.
- Wiederherstellen: Datei zurückkopieren bzw. `mysql -u USER -p DBNAME < sessionplan.sql`, dazu
  `blobs/` (Rechte: Verzeichnisse `0700`, Dateien `0600`, Eigentümer der PHP-Prozess).
