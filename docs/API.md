# Sessionplan API

JSON-API des Sessionplan-Servers. PHP 8.3, PDO, SQLite (Standard) oder MySQL/MariaDB.
Alle Pfade liegen unter `/api/`. Front-Controller: `api/index.php`.

## Grundregeln

- Request- und Response-Bodies sind JSON (`Content-Type: application/json; charset=utf-8`),
  Feldnamen in camelCase, Zeitstempel als ISO-8601 in UTC mit `Z` (`2026-12-14T10:00:00Z`).
- Jede Antwort trägt `Cache-Control: no-store` und `X-Content-Type-Options: nosniff`.
- Fehler haben immer die Form
  `{ "error": "<code>", "message": "<deutscher Klartext>", "fields"?: { "<feld>": "<meldung>" } }`.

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
| 413  | `payload_too_large`  | Body größer als erlaubt |
| 422  | `validation`         | Eingaben ungültig, Details in `fields` |
| 429  | `rate_limited`       | Zu viele Versuche, `Retry-After` in Sekunden |
| 500  | `server_error`       | |

- Ressourcen ohne Leserecht antworten mit 404 statt 403, damit IDs nichts verraten.

## Authentifizierung

- Login setzt ein Cookie mit einem zufälligen Token (32 Byte, base64url). Die Datenbank speichert
  nur den SHA-256-Hash. Cookie-Name `__Host-sp_session` über HTTPS, sonst `sp_session`
  (lokale Entwicklung). Attribute: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` über HTTPS.
- Gültigkeit: 30 Tage gleitend (jede Anfrage verlängert, höchstens einmal pro Stunde in die DB
  geschrieben). Logout und Deaktivierung löschen die Logins der Person.
- **CSRF:** Jeder Login hat ein eigenes `csrfToken`. Alle Anfragen außer `GET`/`HEAD`/`OPTIONS`
  an angemeldete Endpunkte brauchen den Header `X-CSRF-Token: <csrfToken>`. Öffentliche
  Endpunkte ohne Login (Login, Registrierung, Setup, Passwort-Reset) brauchen stattdessen
  `X-Requested-With: sessionplan` (erzwingt einen CORS-Preflight bei fremden Origins).
- Passwörter: `password_hash(PASSWORD_DEFAULT)`, Länge 10–200 Zeichen.
- Rate-Limit für Login, Registrierung, Setup und Reset: 10 Fehlversuche pro 15 Minuten je IP
  und je E-Mail-Adresse → 429.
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
               updated_by, public_token (unique, null), edit_token (unique, null)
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

Setup: `{ name, email, password, setupToken? }`. Ist `SP_SETUP_TOKEN` gesetzt, muss
`setupToken` passen (Vergleich mit `hash_equals`).

### Eigenes Konto

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET   | `/api/me` | `{ user, prefs }` |
| PATCH | `/api/me` | `{ name?, email? }` → `{ user }` |
| POST  | `/api/me/password` | `{ currentPassword, newPassword }` → `{ ok: true }`, andere Logins werden beendet |
| PUT   | `/api/me/prefs` | Beliebiges JSON-Objekt ≤ 64 KB → `{ prefs }` |
| GET   | `/api/me/library` | `{ library, updatedAt }`, `library` ist `null`, solange nie gespeichert |
| PUT   | `/api/me/library` | `{ library }` (JSON-Objekt ≤ 1 MB) → `{ updatedAt }` |
| GET   | `/api/users?q=` | Aktive Personen für die Freigabe-Auswahl: `{ users: [{ id, name, email }] }`, max. 20, Suche in Name und E-Mail |

### Sessions

| Methode | Pfad | Recht | Beschreibung |
|---|---|---|---|
| GET    | `/api/sessions` | Login | `{ sessions: SessionSummary[] }` – eigene und geteilte, neueste zuerst |
| POST   | `/api/sessions` | Login | `{ data?, stats? }` → 201 `{ session }` (leere Session, wenn `data` fehlt) |
| GET    | `/api/sessions/{id}` | view | `{ session }` |
| GET    | `/api/sessions/{id}/version` | view | `{ version, updatedAt, updatedBy }` (günstiges Polling) |
| PUT    | `/api/sessions/{id}` | edit | `{ data, baseVersion, stats? }` → `{ version, updatedAt }` oder 409 |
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

### Öffentlich & Beitritt

| Methode | Pfad | Auth | Beschreibung |
|---|---|---|---|
| GET  | `/api/public/{token}` | – | `{ session: { title, data, version, updatedAt } }` – nur lesen |
| GET  | `/api/public/{token}/version` | – | `{ version, updatedAt }` |
| POST | `/api/join/{token}` | Login | Bearbeiten-per-Link einlösen: legt `edit`-Freigabe an (Owner: nichts), → `{ sessionId }` |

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

Branding: `appName` 1–60 Zeichen; `accentColor` `#rrggbb` oder null; `logoDataUrl` null oder
`data:image/(png|jpeg|webp|svg+xml);base64,…` ≤ 256 KB; `loginMessage` ≤ 1000 Zeichen.
Registration: `mode` `"invite"|"open"`; `allowedDomains` max. 20 Domains, kleingeschrieben.

Das Frontend baut Links selbst aus `window.location.origin`:
`/register?invite=<token>`, `/reset/<token>`, `/p/<publicToken>`, `/join/<editToken>`.

## Konfiguration (Umgebung oder `.env`)

| Variable | Standard | Zweck |
|---|---|---|
| `SP_DB_DSN` | `sqlite:<SP_DATA_DIR>/sessionplan.sqlite` | PDO-DSN, z. B. `mysql:host=127.0.0.1;port=3306;dbname=sessionplan;charset=utf8mb4` |
| `SP_DB_USER` / `SP_DB_PASSWORD` | leer | Zugangsdaten für MySQL |
| `SP_DATA_DIR` | `<Verzeichnis über dem Webroot>/sessionplan-data` | Ablage für SQLite, außerhalb des Webroots |
| `SP_SETUP_TOKEN` | leer | Schützt die Ersteinrichtung |
| `SP_ENV` | `production` | `development` liefert ausführlichere Fehler |
| `SP_TRUSTED_PROXY_HEADER` | leer | z. B. `X-Forwarded-For`/`CF-Connecting-IP` für Rate-Limits hinter Proxy |
| `SP_FORCE_SECURE_COOKIE` | leer | `1` erzwingt `Secure`/`__Host-` auch hinter TLS-terminierendem Proxy |

`.env` wird gesucht: ein Verzeichnis über dem Webroot, dann `api/.env`.
