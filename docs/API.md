# Sessionplan API

JSON-API des Sessionplan-Servers. PHP 8.3, PDO, SQLite (Standard) oder MySQL/MariaDB.
Alle Pfade liegen unter `/api/`. Front-Controller: `api/index.php`.

## Grundregeln

- Request- und Response-Bodies sind JSON (`Content-Type: application/json; charset=utf-8`),
  Feldnamen in camelCase, Zeitstempel als ISO-8601 in UTC mit `Z` (`2026-12-14T10:00:00Z`).
- Jede Antwort trägt `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: same-origin` und `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`.
- Fehler haben immer die Form
  `{ "error": "<code>", "message": "<deutscher Klartext>", "fields"?: { "<feld>": "<meldung>" } }`.
  Ausnahme: 409 `conflict` enthält zusätzlich `session`; 500 enthält nur bei `SP_ENV=development`
  zusätzlich `detail`. Feldnamen in `fields` verschachtelter Objekte sind mit Punkt notiert
  (z. B. `branding.appName`).
- Body-Limits: Standard 64 KB; Session-Endpunkte 2 MB + 64 KB (davon `data` max. 2 MB); Bibliothek
  1 MB (+16 KB Hülle); Einstellungen 512 KB. Größer → 413. Zusätzlich darf ein Body höchstens
  100 000 Objekte und Arrays (`{…}`/`[…]`) enthalten, sonst 413 (Speicherschutz: dekodiert kostet
  jedes davon in PHP ein Vielfaches seiner Länge). Leerer Body zählt als `{}`;
  kein gültiges JSON oder kein JSON-Objekt (z. B. Array) → 400.
- `HEAD` verhält sich wie `GET`. `OPTIONS` antwortet überall mit 204 ohne CORS-Header.
  Unbekannter Pfad → 404, bekannter Pfad mit falscher Methode → 405 mit `Allow`-Header.
  Query-String und abschließende `/` werden beim Routing ignoriert.
- Gespeichertes JSON (`data`, `prefs`, `library`) wird unverändert zurückgegeben; leere Objekte
  bleiben `{}`. Zahlen bleiben wertgleich wie bei `JSON.parse` (64-Bit-Ganzzahlen bzw. Doubles;
  die Schreibweise kann sich ändern, z. B. `1e2` → `100.0`, Ganzzahlen jenseits von 64 Bit werden
  zu Doubles). Zahlen außerhalb des Double-Bereichs (z. B. `1e400`) → 400 `bad_request`.

| HTTP | `error`              | Bedeutung |
|------|----------------------|-----------|
| 400  | `bad_request`        | Body kein JSON-Objekt, ungültiger Pfad-Parameter |
| 401  | `unauthenticated`    | Nicht angemeldet oder Login abgelaufen |
| 403  | `forbidden`          | Angemeldet, aber keine Berechtigung |
| 403  | `csrf`               | CSRF-Header fehlt oder passt nicht |
| 404  | `not_found`          | Ressource existiert nicht oder ist für diese Person unsichtbar |
| 405  | `method_not_allowed` | |
| 409  | `conflict`           | Versionskonflikt beim Speichern einer Session |
| 409  | `setup_done`         | Ersteinrichtung bereits erfolgt |
| 413  | `payload_too_large`  | Body größer als erlaubt oder zu viele Objekte/Arrays |
| 422  | `validation`         | Eingaben ungültig, Details in `fields` |
| 429  | `rate_limited`       | Zu viele Versuche, `Retry-After` in Sekunden |
| 500  | `server_error`       | |

- Ressourcen ohne Leserecht antworten mit 404 statt 403, damit IDs nichts verraten.
  Mit Leserecht, aber zu wenig Rechten → 403 `forbidden`. Formal ungültige Session-/Personen-IDs
  im Pfad → 400; formal ungültige Link-Tokens (`/public/…`, `/join/…`) → 404.
- Reihenfolge der Prüfungen: Route (404/405) → Login (401) → CSRF (403 `csrf`) → Rolle/Recht →
  Body/Validierung.

## Authentifizierung

- Login setzt ein Cookie mit einem zufälligen Token (32 Byte, base64url). Die Datenbank speichert
  nur den SHA-256-Hash. Cookie-Name `__Host-sp_session` über HTTPS, sonst `sp_session`
  (lokale Entwicklung). Attribute: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` über HTTPS,
  `Max-Age` 30 Tage. „HTTPS“ heißt: `$_SERVER['HTTPS']` ist gesetzt oder `SP_FORCE_SECURE_COOKIE=1`.
  Im HTTPS-Modus wird **nur** `__Host-sp_session` gelesen (ein über eine Subdomain
  untergeschobenes `sp_session` wird ignoriert); ohne HTTPS werden beide Namen gelesen.
- Jeder Login (auch Setup, Registrierung, Reset) erzeugt ein neues Token und verwirft einen
  evtl. vorhandenen Login desselben Browsers (keine Session-Fixation). Abgelaufene Logins werden
  dabei aufgeräumt; ein ungültiges oder abgelaufenes Cookie wird mit der 401-Antwort gelöscht.
- Gültigkeit: 30 Tage gleitend (jede Anfrage verlängert, höchstens einmal pro Stunde in die DB
  geschrieben; dabei wird auch das Cookie neu gesetzt). Logout löscht den aktuellen Login,
  Deaktivierung, Passwort-Reset und CLI-Reset löschen alle Logins der Person, ein
  Passwortwechsel (`/api/me/password`) alle außer dem aktuellen. Passwortwechsel, Passwort-Reset,
  CLI-Reset und Deaktivierung löschen außerdem alle offenen Reset-Links der Person.
- **CSRF:** Jeder Login hat ein eigenes `csrfToken`. Alle Anfragen außer `GET`/`HEAD`/`OPTIONS`
  an angemeldete Endpunkte brauchen den Header `X-CSRF-Token: <csrfToken>`. Öffentliche
  Endpunkte ohne Login (Login, Registrierung, Setup, Passwort-Reset) brauchen stattdessen
  `X-Requested-With: sessionplan` (erzwingt einen CORS-Preflight bei fremden Origins).
- Passwörter: `password_hash(PASSWORD_DEFAULT)`, Länge 10–200 Zeichen.
- Rate-Limit für Login, Registrierung, Setup und Reset: 10 Fehlversuche pro 15 Minuten je IP
  und je E-Mail-Adresse → 429.
  Details: Login zählt je IP und je E-Mail; Registrierung je IP und je E-Mail; Setup und Reset je
  IP; `POST /api/me/password` je Person. Als Fehlversuch zählen alle 4xx-Antworten
  dieser Endpunkte außer 409/413/429 (beim Login nur falsche Zugangsdaten); bei der Registrierung
  auch ein ungültiger Body (400). Das Fenster beginnt mit dem ersten gezählten Versuch; ab dem
  10. Fehlversuch wird bis zum Fensterende mit 429 und `Retry-After` (Sekunden) geantwortet –
  auch bei richtigen Daten. Ein erfolgreicher Login setzt den E-Mail-Zähler zurück.
- Zählweise: Jeder Versuch wird **vor** der Prüfung atomar gezählt (alle Buckets in einer
  Transaktion; ist einer schon ausgeschöpft, wird nichts gezählt und 429 geantwortet). Endet der
  Versuch nicht als Fehlversuch, wird er wieder abgezogen. Dadurch werden auch bei parallelen
  Anfragen höchstens 10 Versuche je Fenster geprüft; solange 10 Versuche gleichzeitig laufen,
  erhalten weitere ebenfalls 429.
- Client-IP ist `REMOTE_ADDR`, außer `SP_TRUSTED_PROXY_HEADER` ist gesetzt: Dann gilt der Eintrag,
  den der eigene Proxy an den Header angehängt hat – bei `SP_TRUSTED_PROXY_HOPS` = 1 (Standard)
  der letzte, bei 2 der vorletzte usw. (weiter links stehende Einträge kommen vom Client und
  werden ignoriert). Einträge dürfen einen Port tragen (`1.2.3.4:5678`, `[2001:db8::1]:443`);
  ist der Eintrag keine gültige IP, gilt `REMOTE_ADDR`. Für die Rate-Limits zählt IPv6 je
  /64-Präfix, IPv4-gemappte IPv6-Adressen als IPv4. Hinter einem Reverse-Proxy **muss**
  `SP_TRUSTED_PROXY_HEADER` gesetzt sein, sonst teilen sich alle Personen die IP des Proxys
  (die API schreibt dann bei einer IP-Sperre einen Hinweis ins Fehlerprotokoll).
- Login-Fehler (unbekannte E-Mail, falsches Passwort, deaktiviertes Konto) antworten einheitlich
  mit 401 `unauthenticated` und „E-Mail oder Passwort ist falsch.“; für unbekannte E-Mails wird
  ein Hash mit den aktuellen Parametern berechnet (gleiche Laufzeit wie die Prüfung eines
  aktuellen Hashes, auch wenn sich die Standardkosten ändern). Veraltete Hashes werden beim Login
  neu berechnet (`password_needs_rehash`). Kosten: PHP-Standard oder `SP_PASSWORD_COST`.
- Eingaben: Name getrimmt 1–100 Zeichen ohne Steuerzeichen; E-Mail getrimmt, kleingeschrieben,
  gültig, max. 191 Zeichen; Rolle `admin`|`user`.
- Keine CORS-Freigaben: Frontend und API laufen auf demselben Origin (in der Entwicklung über
  den Vite-Proxy).

## Datenmodell

```
users          id, email (unique, lowercase), name, password_hash, role ('admin'|'user'),
               is_active, prefs_json, created_at, updated_at, last_login_at
logins         token_hash (PK), user_id, csrf_token, created_at, last_seen_at, expires_at,
               user_agent, ip
sessions       id (PK, 12 Zeichen base62), owner_id, title, data_json, version,
               item_count, total_duration, day_count, plan_date, created_at, updated_at,
               updated_by, public_token (unique, null), edit_token (unique, null), commit_id (null)
session_shares session_id, user_id, permission ('view'|'edit'), created_at, created_by
               PK (session_id, user_id)
user_library   user_id (PK), data_json, updated_at
invites        id, token_hash (unique), email (null), role, created_by, created_at,
               expires_at, used_at, used_by
password_resets token_hash (PK), user_id, created_by, created_at, expires_at, used_at
app_settings   key (PK), value_json, updated_at
rate_limits    bucket (PK), hits, window_start
schema_migrations version (PK), applied_at
```

Fremdschlüssel mit `ON DELETE CASCADE` für logins, session_shares, user_library,
password_resets. Migrationen laufen beim ersten Request automatisch (mit Lock).

Details: `sessions.owner_id` hat kein Cascade (beim Löschen einer Person werden ihre Sessions
vorher übertragen); `updated_by`, `invites.created_by/used_by`, `password_resets.created_by` und
`session_shares.created_by` werden beim Löschen der Person `NULL`. `public_token` und `edit_token`
liegen im Klartext (der Owner muss sie wieder abrufen können); Login-, Einladungs- und
Reset-Tokens nur als SHA-256. `rate_limits.bucket` enthält nur Hashes von IP/E-Mail.
`app_settings` nutzt die Schlüssel `registration` und `branding`. In MySQL/MariaDB sind IDs und
Tokens `ascii_bin` (Groß-/Kleinschreibung zählt), E-Mails `utf8mb4_bin`, `data_json`
`MEDIUMTEXT`. Voraussetzung: SQLite ≥ 3.24, MySQL ≥ 8.0.16 oder MariaDB ≥ 10.2.

## Objekte

### User
```json
{ "id": 1, "name": "Tom", "email": "tom@example.org", "role": "admin",
  "isActive": true, "createdAt": "…", "lastLoginAt": "…" }
```

### SessionSummary (Listeneintrag)
```json
{
  "id": "a1B2c3D4e5F6",
  "title": "Klausurtagung",
  "permission": "owner",            // "owner" | "edit" | "view"
  "owner": { "id": 1, "name": "Tom" },
  "createdAt": "…", "updatedAt": "…",
  "updatedBy": { "id": 2, "name": "Alex" },   // null, wenn unbekannt
  "version": 7,
  "date": "2027-01-20",             // workshop.date der Session oder null
  "itemCount": 12, "totalDuration": 360, "dayCount": 2,   // dayCount null bei einem Tag
  "isPublic": true,                 // öffentlicher Lese-Link aktiv
  "hasEditLink": false,             // Bearbeiten-per-Link aktiv
  "shareCount": 3                   // Anzahl Personen in session_shares
}
```

### Session (Detail) = SessionSummary plus
```json
{
  "data": { /* WorkshopData, siehe src/types/workshop.ts */ },
  "commitId": "…",      // commitId des PUT, der diesen Stand erzeugt hat, sonst null
  "publicToken": "…",   // nur für owner, sonst null
  "editToken": "…"      // nur für owner, sonst null
}
```

## Endpunkte

### Bootstrap & Auth

| Methode | Pfad | Auth | Beschreibung |
|---|---|---|---|
| GET  | `/api/auth/state` | – | Startzustand fürs Frontend (siehe unten) |
| POST | `/api/auth/setup` | – | Erstes Admin-Konto anlegen, nur solange keine Nutzer existieren |
| POST | `/api/auth/login` | – | `{ email, password }` → `{ user, csrfToken }` + Cookie |
| POST | `/api/auth/logout` | Login | Löscht den aktuellen Login |
| POST | `/api/auth/register` | – | `{ name, email, password, inviteToken? }` → `{ user, csrfToken }` + Cookie |
| GET  | `/api/auth/invite/{token}` | – | `{ valid, email, role }` zum Vorbefüllen |
| GET  | `/api/auth/reset/{token}` | – | `{ valid, email }` |
| POST | `/api/auth/reset` | – | `{ token, password }` → `{ user, csrfToken }` + Cookie |

`GET /api/auth/state`:
```json
{
  "setupRequired": false,
  "setupTokenRequired": true,       // SP_SETUP_TOKEN gesetzt
  "registration": { "mode": "invite", "allowedDomains": [] },  // mode: "invite" | "open"
  "branding": { "appName": "Sessionplan", "logoDataUrl": null, "accentColor": null,
                "loginMessage": "" },
  "user": null,                     // oder User
  "csrfToken": null,                // oder Token des aktuellen Logins
  "prefs": null                     // oder gespeicherte prefs der Person (Objekt)
}
```

Registrierung: Mit gültigem `inviteToken` immer erlaubt (Rolle aus der Einladung, E-Mail muss
passen, falls die Einladung eine vorgibt; Einladung danach verbraucht). Ohne Einladung nur bei
`mode = "open"` und – falls `allowedDomains` nicht leer – passender Domain. Bereits vergebene
E-Mail → 422 `fields.email`.

- Ohne Einladung bei `mode = "invite"` → 403 `forbidden`.
- Einladung ungültig, abgelaufen oder verbraucht → 422 `fields.inviteToken`; E-Mail passt nicht
  zur Einladung → 422 `fields.email`; Domain nicht freigegeben → 422 `fields.email`.
- Die Domain muss exakt passen (`a@sub.example.org` passt nicht zu `example.org`).
- Neue Personen erhalten ohne Einladung die Rolle `user`. Die Einladung wird in derselben
  Transaktion verbraucht, in der die Person angelegt wird (gleichzeitige Einlösungen: nur eine
  gewinnt).
- `GET /api/auth/invite/{token}` und `GET /api/auth/reset/{token}` antworten immer mit 200;
  bei ungültigem Token `{ valid: false, email: null(, role: null) }`. Reset-Links von
  deaktivierten Personen gelten als ungültig.
- `POST /api/auth/reset`: ungültiger Link → 422 `fields.token`. Der Link ist einmalig; danach
  werden alle Logins der Person beendet und weitere offene Reset-Links gelöscht.
- `POST /api/auth/logout` → `{ ok: true }` und löscht das Cookie.

Setup: `{ name, email, password, setupToken? }`. Ist `SP_SETUP_TOKEN` gesetzt, muss
`setupToken` passen (Vergleich mit `hash_equals`). Fehlendes/falsches Token → 403 `forbidden`,
Eingabefehler → 422; die Antwort ist `{ user, csrfToken }` (Rolle `admin`) + Cookie.
Gleichzeitige Setups werden serialisiert, nur das erste gelingt.

### Eigenes Konto

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET   | `/api/me` | `{ user, prefs }` |
| PATCH | `/api/me` | `{ name?, email? }` → `{ user }` |
| POST  | `/api/me/password` | `{ currentPassword, newPassword }` → `{ ok: true }`, andere Logins und offene Reset-Links werden beendet |
| PUT   | `/api/me/prefs` | Beliebiges JSON-Objekt ≤ 64 KB (der Body selbst, nicht umhüllt) → `{ prefs }` |
| GET   | `/api/me/library` | `{ library, updatedAt }`, `library` ist `null`, solange nie gespeichert |
| PUT   | `/api/me/library` | `{ library }` (JSON-Objekt ≤ 1 MB) → `{ updatedAt }` |
| GET   | `/api/users?q=` | Aktive Personen für die Freigabe-Auswahl: `{ users: [{ id, name, email }] }`, max. 20, Suche in Name und E-Mail |

`PATCH /api/me`: vergebene E-Mail → 422 `fields.email`. `POST /api/me/password`: falsches
aktuelles Passwort → 422 `fields.currentPassword`, neues Passwort ungültig → 422
`fields.newPassword`. `PUT /api/me/library`: `library` kein Objekt → 422 `fields.library`.
`prefs` ist `null`, solange nie gespeichert. `/api/users` schließt die aufrufende Person aus,
sucht ohne Beachtung der Groß-/Kleinschreibung (Unicode, also auch „Ö“/„ö“; Teilstring, `%`/`_`
werden wörtlich genommen) und liefert ohne `q` die ersten 20 nach Name. Hinweis: Damit sieht
jede angemeldete Person Namen und E-Mail-Adressen aller aktiven Personen – bei offener
Registrierung sollte `allowedDomains` gesetzt sein.

### Sessions

| Methode | Pfad | Recht | Beschreibung |
|---|---|---|---|
| GET    | `/api/sessions` | Login | `{ sessions: SessionSummary[] }` – eigene und geteilte, neueste zuerst |
| POST   | `/api/sessions` | Login | `{ data?, stats? }` → 201 `{ session }` (leere Session, wenn `data` fehlt) |
| GET    | `/api/sessions/{id}` | view | `{ session }` |
| GET    | `/api/sessions/{id}/version` | view | `{ version, updatedAt, updatedBy, commitId }` (günstiges Polling) |
| PUT    | `/api/sessions/{id}` | edit | `{ data, baseVersion, stats?, commitId? }` → `{ version, updatedAt }` oder 409 |
| PATCH  | `/api/sessions/{id}` | edit | `{ title }` setzt `data.workshop.title` → `{ session }` |
| DELETE | `/api/sessions/{id}` | owner | Löscht die Session endgültig |
| POST   | `/api/sessions/{id}/duplicate` | view | `{ title? }` → 201 `{ session }` (Kopie gehört der aufrufenden Person) |
| POST   | `/api/sessions/{id}/transfer` | owner | `{ userId }` – neue Person wird Owner, bisheriger Owner erhält `edit` |

Speichern (`PUT`): `baseVersion` ist die Version, auf der die Änderung beruht. Stimmt sie nicht
mit der gespeicherten Version überein, antwortet der Server mit
`409 { "error": "conflict", "message": "…", "session": Session }` (aktueller Stand inklusive
`data`). Sonst wird `version` um 1 erhöht. Der Server übernimmt `title` aus
`data.workshop.title` (getrimmt, max. 500 Zeichen, leer → „Neue Session“) und `date` aus
`data.workshop.date` (nur `YYYY-MM-DD`). `stats` = `{ itemCount, totalDuration, dayCount }`,
ganze Zahlen 0…1 000 000, `dayCount` null oder ≥ 2. `data` muss ein Objekt mit Array `items`
sein, maximal 2 MB.

- Fehlt `stats`, berechnet der Server einfache Werte selbst (Anzahl und Summe der `duration` der
  obersten Einträge aller Tage, `dayCount` = Anzahl `days` ab 2). Ungültige `stats` → 422
  `fields.stats`, ungültige `data` → 422 `fields.data`, `data` > 2 MB (als JSON) → 413.
- Speichern ist atomar: `UPDATE … SET version = version + 1 … WHERE id = ? AND version = ?`.
  Von mehreren gleichzeitigen Speichervorgängen mit derselben `baseVersion` gewinnt genau einer.
- `commitId` (optional, 1–64 Zeichen `[A-Za-z0-9_-]`, sonst 422 `fields.commitId`) kennzeichnet
  einen einzelnen Speichervorgang. Der Server speichert ihn mit dem Stand und liefert ihn in
  `Session.commitId`, in der 409-Antwort und unter `/version`. Geht die Antwort auf ein PUT
  verloren, erkennt der Client an einem 409 mit seiner eigenen `commitId`, dass sein Stand
  gespeichert wurde. Ein PUT ohne `commitId` und `PATCH` setzen ihn auf null.
- `PATCH` erhöht ebenfalls die Version; leerer Titel oder > 500 Zeichen → 422 `fields.title`.
- `POST /api/sessions` ohne `data` legt eine leere Session („Neue Session“) an. `DELETE` →
  `{ ok: true }`.
- Höchstens `SP_MAX_SESSIONS_PER_USER` (Standard 1000, `0` = unbegrenzt) eigene Sessions je
  Person: `POST /api/sessions` und `duplicate` antworten darüber mit 422 `validation` (ohne
  `fields`). Weiche Grenze (parallele Anfragen können sie knapp überschreiten); Übertragungen und
  das Löschen von Personen zählen nicht dagegen.
- `duplicate`: Standardtitel `„<Titel> (Kopie)“`; die Kopie hat Version 1, keine Freigaben und
  keine Links. Auch Personen mit `view` dürfen duplizieren.
- `transfer` → `{ session }` aus Sicht der aufrufenden Person (danach `edit`). Ziel muss eine
  andere, aktive Person sein, sonst 422 `fields.userId`. Eine bestehende Freigabe der neuen
  Owner-Person wird entfernt; Links bleiben gültig.
- Die Liste sortiert nach `updatedAt` absteigend (sekundengenau, bei Gleichstand nach `id`).

### Freigaben (nur Owner)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET    | `/api/sessions/{id}/shares` | `{ shares: [{ user: {id,name,email}, permission, createdAt }], publicToken, editToken }` |
| PUT    | `/api/sessions/{id}/shares/{userId}` | `{ permission: "view"\|"edit" }` → `{ shares… }` (wie GET) |
| DELETE | `/api/sessions/{id}/shares/{userId}` | Freigabe entziehen → wie GET |
| DELETE | `/api/sessions/{id}/shares/me` | **Jede geteilte Person:** Session aus der eigenen Liste entfernen |
| POST   | `/api/sessions/{id}/public-link` | `{ enabled }` → `{ publicToken }` (bei `true` immer neues Token, alter Link wird ungültig; bei `false` null) |
| POST   | `/api/sessions/{id}/edit-link` | `{ enabled }` → `{ editToken }` (gleiche Logik) |

Freigaben an sich selbst oder an den Owner → 422. Inaktive Personen → 422.

- Nicht existierende Person → 422 `fields.userId`; ungültige `permission` → 422
  `fields.permission`; ungültiges `enabled` (kein Boolean) → 422 `fields.enabled`.
- `PUT` auf eine bestehende Freigabe ändert nur `permission`. `DELETE` einer nicht vorhandenen
  Freigabe ist kein Fehler (Antwort wie GET).
- `DELETE …/shares/me` → `{ ok: true }`; für den Owner → 422 (löschen oder übertragen).
- Personen mit `view`/`edit` erhalten für Owner-Endpunkte 403, Personen ohne Zugriff 404.

### Öffentlich & Beitritt

| Methode | Pfad | Auth | Beschreibung |
|---|---|---|---|
| GET  | `/api/public/{token}` | – | `{ session: { title, data, version, updatedAt } }` – nur lesen |
| GET  | `/api/public/{token}/version` | – | `{ version, updatedAt }` |
| POST | `/api/join/{token}` | Login | Bearbeiten-per-Link einlösen: legt `edit`-Freigabe an (Owner: nichts), → `{ sessionId }` |

Ungültige, deaktivierte oder ersetzte Tokens → 404. Eine bestehende `view`-Freigabe wird beim
Beitritt zu `edit`. Bereits eingelöste Freigaben bleiben bestehen, wenn der Link später
deaktiviert oder neu erzeugt wird. Umgekehrt kann eine Person, deren Freigabe entzogen wurde,
über einen noch aktiven Bearbeiten-Link sofort wieder beitreten – zum dauerhaften Ausschluss den
Link zusätzlich neu erzeugen oder deaktivieren (das Frontend sollte darauf hinweisen).

### Administration (nur Rolle `admin`)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET    | `/api/admin/users` | `{ users: User[] }` inkl. `sessionCount` |
| POST   | `/api/admin/users` | `{ name, email, role, password }` → 201 `{ user }` |
| PATCH  | `/api/admin/users/{id}` | `{ name?, email?, role?, isActive? }` → `{ user }` |
| DELETE | `/api/admin/users/{id}` | Sessions der Person gehen an die ausführende Admin-Person über |
| POST   | `/api/admin/users/{id}/reset-link` | → `{ token, expiresAt }` (gültig 7 Tage, ersetzt ältere) |
| GET    | `/api/admin/invites` | `{ invites: [{ id, email, role, createdAt, expiresAt, usedAt, createdBy:{id,name}, usedBy }] }` |
| POST   | `/api/admin/invites` | `{ email?, role, expiresInDays? (1–90, Std. 14) }` → 201 `{ invite, token }` |
| DELETE | `/api/admin/invites/{id}` | Einladung widerrufen |
| GET    | `/api/admin/settings` | `{ registration, branding }` |
| PUT    | `/api/admin/settings` | `{ registration?, branding? }` → `{ registration, branding }` |

Schutzregeln: Die eigene Person kann sich nicht löschen, deaktivieren oder die Admin-Rolle
entziehen. Es muss immer mindestens eine aktive Admin-Person geben.

- Verstöße gegen die Schutzregeln → 422 (`fields.role` bzw. `fields.isActive`; beim Löschen bzw.
  bei der letzten aktiven Admin-Person ohne `fields`). Die Prüfungen laufen unter einem Lock.
- Nicht-Admins erhalten für alle `/api/admin/*`-Pfade 403 `forbidden`. Admins haben **keinen**
  automatischen Zugriff auf Sessions anderer Personen.
- `isActive: false` beendet sofort alle Logins der Person und löscht ihre offenen Reset-Links
  (sie werden bei einer Reaktivierung nicht wieder gültig). Vergebene E-Mail → 422 `fields.email`.
- Verliert eine Admin-Person ihre Rechte (Rolle `user`, Deaktivierung oder Löschen), werden ihre
  noch offenen Einladungen widerrufen.
- `DELETE /api/admin/users/{id}` → `{ ok: true, transferredSessions: <Anzahl> }`. Eine
  Freigabe der ausführenden Admin-Person auf diese Sessions entfällt (sie ist jetzt Owner).
- `POST …/reset-link` (200) löscht ältere, unbenutzte Reset-Links der Person.
- Einladungen: `role` ist Pflicht; `email` optional (leer = beliebige E-Mail), für eine bereits
  registrierte E-Mail → 422 `fields.email`. `DELETE /api/admin/invites/{id}` → `{ ok: true }`
  bzw. 404. Das Token wird nur bei der Erstellung zurückgegeben.
- `PUT /api/admin/settings` ändert nur die übergebenen Felder (`null` löscht `logoDataUrl` bzw.
  `accentColor`). Feldfehler stehen in `fields` als `registration.mode`,
  `registration.allowedDomains`, `branding.appName`, `branding.accentColor`,
  `branding.logoDataUrl`, `branding.loginMessage`.

Branding: `appName` 1–60 Zeichen; `accentColor` `#rrggbb` oder null; `logoDataUrl` null oder
`data:image/(png|jpeg|webp|svg+xml);base64,…` ≤ 256 KB; `loginMessage` ≤ 1000 Zeichen.
Registration: `mode` `"invite"|"open"`; `allowedDomains` max. 20 Domains, kleingeschrieben.

Präzisierung: `appName` und `loginMessage` werden getrimmt (`loginMessage` darf Zeilenumbrüche
enthalten); `accentColor` wird kleingeschrieben gespeichert. Die 256 KB gelten für die
dekodierten Bilddaten; der Inhalt muss zum Typ passen (PNG/JPEG/WebP-Signatur).
SVGs werden als XML geparst und nach einer Allowlist geprüft (nicht umgeschrieben):
UTF-8, Wurzel `<svg>` im SVG-Namensraum, keine DTD/`<!ENTITY>` und keine Processing Instructions
außer der XML-Deklaration; nur Grafik-Elemente (Formen, Text, `g`/`defs`/`symbol`/`use`,
Verläufe, Muster, Masken, Filter außer `feImage`, `style`, `image`, `title`/`desc`/`metadata`)
plus Editor-Metadaten (Inkscape, Sodipodi, RDF/CC/DC, Sketch, Illustrator) – also kein `script`,
`a`, `foreignObject`, `animate`/`set`, kein HTML-Namensraum. Keine Event-Handler (`on…`);
`href`/`xlink:href` nur `#…` (bei `image` zusätzlich `data:image/(png|jpeg|gif|webp);base64`);
in allen übrigen Attributwerten und in `<style>` (nach Auflösung von Zeichenreferenzen, ohne
Whitespace) kein `javascript:`, `vbscript:`, `data:`, `@import`, `expression(`, kein Backslash,
und `url(…)` nur als `url(#…)`. Das Frontend darf Logos trotzdem nur per `<img src>` einbinden.
Domains werden getrimmt, kleingeschrieben, ein führendes `@` entfernt und Duplikate
zusammengefasst; jede Domain braucht mindestens einen Punkt.

Das Frontend baut Links selbst aus `window.location.origin`:
`/register?invite=<token>`, `/reset/<token>`, `/p/<publicToken>`, `/join/<editToken>`.

## Konfiguration (Umgebung oder `.env`)

| Variable | Standard | Zweck |
|---|---|---|
| `SP_DB_DSN` | `sqlite:<SP_DATA_DIR>/sessionplan.sqlite` | PDO-DSN, z. B. `mysql:host=127.0.0.1;port=3306;dbname=sessionplan;charset=utf8mb4` |
| `SP_DB_USER` / `SP_DB_PASSWORD` | leer | Zugangsdaten für MySQL |
| `SP_DATA_DIR` | `<Verzeichnis über dem Webroot>/sessionplan-data` | Ablage für SQLite, außerhalb des Webroots; wird mit `0700` angelegt. Relative Pfade gelten relativ zum Verzeichnis, das `api/` enthält |
| `SP_SETUP_TOKEN` | leer | Schützt die Ersteinrichtung |
| `SP_ENV` | `production` | `development` liefert ausführlichere Fehler |
| `SP_TRUSTED_PROXY_HEADER` | leer | Hinter einem Reverse-Proxy Pflicht: Header, an den der Proxy die Client-IP anhängt bzw. in den er sie schreibt (z. B. `X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP`) |
| `SP_TRUSTED_PROXY_HOPS` | `1` | Anzahl eigener Proxys (1–10), die an diesen Header anhängen; der Eintrag an dieser Position von rechts gilt |
| `SP_PASSWORD_COST` | leer | bcrypt-Kosten 10–15; leer = PHP-Standard. Bestehende Hashes werden beim nächsten Login angepasst |
| `SP_MAX_SESSIONS_PER_USER` | `1000` | Höchstzahl eigener Sessions je Person, `0` = unbegrenzt |
| `SP_FORCE_SECURE_COOKIE` | leer | `1` erzwingt `Secure`/`__Host-` auch hinter TLS-terminierendem Proxy |

Nur für Apache (`public/.htaccess`, nicht die API): Die Seite leitet HTTP auf HTTPS um, außer
bei `localhost`, bei `X-Forwarded-Proto: https` (TLS-terminierender Proxy) oder wenn die
Server-Umgebung `SP_ALLOW_HTTP=1` setzt; über HTTPS wird `Strict-Transport-Security` gesendet.

`.env` wird gesucht: ein Verzeichnis über dem Webroot, dann `api/.env`.
„Webroot“ ist das Verzeichnis, das `api/` enthält (deployt z. B. `public_html`, lokal die
Repo-Wurzel). Die erste gefundene Datei wird geladen; echte Umgebungsvariablen haben Vorrang.

Betrieb über die Kommandozeile (nur CLI, nicht per Web erreichbar):
`php api/cli.php create-admin --email=… --name=… [--password=…]`,
`php api/cli.php reset-password --email=… [--password=…]` (beendet alle Logins und offenen
Reset-Links der Person), `php api/cli.php migrate`.
