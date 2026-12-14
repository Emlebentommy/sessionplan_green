# Sessionplan-API (PHP)

JSON-API für Konten, gespeicherte Sessions, Freigaben und Administration.
PHP 8.3, nur PDO (keine Composer-Abhängigkeiten), SQLite (Standard) oder MySQL/MariaDB.
Der vollständige Vertrag (Pfade, Statuscodes, Fehlercodes, JSON-Formen) steht in
[`docs/API.md`](../docs/API.md).

## Aufbau

```
api/
├── index.php          Front-Controller: alle Anfragen unter /api/ landen hier
├── .htaccess          Apache: leitet /api/* auf index.php, sperrt Interna
├── cli.php            Kommandozeile (create-admin, reset-password, migrate)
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
    ├── models.php     Personen/Sessions lesen & darstellen, session_permission()
    ├── router.php     Routing-Tabelle und Request-Lebenszyklus
    └── handlers/      Ein Handler pro Bereich: auth, me, sessions, shares, public, admin
```

Ablauf einer Anfrage (`router.php`): Basis-Header setzen → Pfad nach `/api/` bestimmen →
Route suchen (404/405) → Migrationen prüfen (eine billige Abfrage; nur bei Bedarf unter Lock
migrieren) → Zugriffsstufe prüfen (`public`: `X-Requested-With: sessionplan` für schreibende
Methoden; `user`/`admin`: Login, `X-CSRF-Token`, ggf. Rolle) → Handler. Fehler werden als
`ApiError` geworfen und einheitlich als JSON ausgegeben; alle anderen Exceptions werden
geloggt und als 500 beantwortet (Details nur mit `SP_ENV=development`).

Wichtige Regeln im Code:

- **Berechtigungen** entscheidet ausschließlich `session_permission()` (`owner`/`edit`/`view`/
  `none`); `session_require()` übersetzt das in 404 (kein Zugriff) bzw. 403 (zu wenig Rechte).
  Admins haben keinen automatischen Zugriff auf fremde Sessions.
- **Speichern** ist optimistisch versioniert in einem Statement
  (`UPDATE … SET version = version + 1 … WHERE id = ? AND version = ?`).
- **Tokens:** Login-, Einladungs- und Reset-Tokens liegen nur als SHA-256 in der Datenbank.
- **SQL** nur als Prepared Statements mit `?`; Tabellen-/Spaltennamen kommen nur aus dem Code.
- **Zeitstempel** sind Strings `YYYY-MM-DDTHH:MM:SSZ` (sortierbar, identisch in SQLite/MySQL).

## Lokal entwickeln

```bash
npm install
npm run dev:full      # Vite (Port 8080) + API (Port 8081), Vite leitet /api/ weiter
# oder getrennt:
npm run dev           # Frontend
npm run dev:api       # API: php -S 127.0.0.1:8081 api/dev-router.php
```

`dev:api` setzt `SP_ENV=development` und `SP_DATA_DIR=./.dev-data` (SQLite im Repo, per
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
   ```

   Aus der App heraus immer `127.0.0.1` (oder `localhost`) verwenden, nicht den externen
   Datenbank-Hostnamen. Ohne `SP_DB_DSN` wird SQLite in `../sessionplan-data/` neben dem
   Webroot angelegt (das Verzeichnis muss für PHP beschreibbar sein).
5. PHP-Version im Panel auf 8.3 stellen; `pdo_mysql` (bzw. `pdo_sqlite`) muss aktiv sein.
6. HTTPS: `public_html/.htaccess` leitet HTTP auf HTTPS um (außer `localhost`) und sendet über
   HTTPS `Strict-Transport-Security`; dafür muss das Zertifikat im Panel aktiv sein.
7. Seite öffnen und die Ersteinrichtung mit dem `SP_SETUP_TOKEN` durchführen – oder per SSH:
   `php public_html/api/cli.php create-admin --email=… --name=…`.

Die Tabellen werden beim ersten Request automatisch angelegt (oder vorab mit
`php public_html/api/cli.php migrate`). Bei Updates einfach den neuen `dist/`-Inhalt hochladen;
Daten liegen in der Datenbank bzw. außerhalb des Webroots und bleiben erhalten.

## Deployment mit Docker

```bash
echo "SP_SETUP_TOKEN=$(openssl rand -hex 24)" >> .env   # einmalig; compose liest .env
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
(inkl. `-wal`/`-shm`) nicht root gehören.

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

## Backups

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
  ```
- **MySQL/MariaDB:** `mysqldump --single-transaction --default-character-set=utf8mb4 -u USER -p DBNAME > sessionplan.sql`
  (bei Hostinger auch über phpMyAdmin → Export).
- Wiederherstellen: Datei zurückkopieren bzw. `mysql -u USER -p DBNAME < sessionplan.sql`.
