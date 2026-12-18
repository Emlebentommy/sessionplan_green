# Sessionplan API

JSON-API des Sessionplan-Servers. PHP 8.3, PDO, SQLite (Standard) oder MySQL/MariaDB.
Alle Pfade liegen unter `/api/`. Front-Controller: `api/index.php`.

## Grundregeln

- Request- und Response-Bodies sind JSON (`Content-Type: application/json; charset=utf-8`),
  Feldnamen in camelCase, Zeitstempel als ISO-8601 in UTC mit `Z` (`2026-12-14T10:00:00Z`).
- Jede Antwort trägt `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: same-origin` und `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`.
  Ausnahme: Datei-Downloads (Anhänge) haben eigene Header, siehe „Anhänge“. Uploads sind
  `multipart/form-data`.
- Fehler haben immer die Form
  `{ "error": "<code>", "message": "<deutscher Klartext>", "fields"?: { "<feld>": "<meldung>" } }`.
  Ausnahme: 409 `conflict` enthält zusätzlich `session` (bzw. beim Live-Zustand `live` und
  `serverTime`); die Passkey-Endpunkte ergänzen bei 401/422 das Feld `passkey` (Grund, siehe
  „Passkeys“); 500 enthält nur bei `SP_ENV=development` zusätzlich `detail`. Feldnamen in
  `fields` verschachtelter Objekte sind mit Punkt notiert (z. B. `branding.appName`).
  Weitere Ausnahmen: `/api/oauth/register|token|revoke` antworten im OAuth-Format
  `{ error, error_description }`, `/api/mcp` mit JSON-RPC 2.0, die Freigabe-Endpunkte
  ergänzen `oauthError`/`redirectTo` (siehe „KI-Verbindung (MCP)“).
- Body-Limits: Standard 64 KB; Session-Endpunkte 2 MB + 64 KB (davon `data` max. 2 MB); Bibliothek
  1 MB (+16 KB Hülle); Einstellungen 512 KB; Live-Zustand 16 KB (davon `state` max. 8 KB);
  Datei-Uploads siehe „Anhänge“. Größer → 413. Zusätzlich darf ein Body höchstens
  100 000 Objekte und Arrays (`{…}`/`[…]`) enthalten, sonst 413 (Speicherschutz: dekodiert kostet
  jedes davon in PHP ein Vielfaches seiner Länge). Leerer Body zählt als `{}`;
  kein gültiges JSON oder kein JSON-Objekt (z. B. Array) → 400.
- `HEAD` verhält sich wie `GET`. `OPTIONS` antwortet überall mit 204 ohne CORS-Header
  (Ausnahmen: OAuth-Metadaten/-Endpunkte und `/api/mcp`, siehe „KI-Verbindung (MCP)“).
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
| 409  | `conflict`           | Versionskonflikt beim Speichern einer Session oder des Live-Zustands |
| 409  | `in_use`             | Anhang wird im Plan verwendet und kann nicht gelöscht werden |
| 409  | `setup_done`         | Ersteinrichtung bereits erfolgt |
| 409  | `mail_unavailable`   | E-Mail-Versand nicht bereit (Feld `problem` nennt den Grund), siehe „E-Mail-Versand (SMTP)“ |
| 409  | `mail_locked`        | SMTP-Einstellungen kommen aus der Server-Konfiguration (`SP_SMTP_*`) oder `SP_MAIL_ENABLED=0` |
| 409  | `mail_secret_unavailable` | Das SMTP-Passwort kann nicht verschlüsselt gespeichert werden (kein Schlüssel) |
| 413  | `payload_too_large`  | Body bzw. Datei größer als erlaubt oder zu viele Objekte/Arrays |
| 422  | `validation`         | Eingaben ungültig, Details in `fields` |
| 429  | `rate_limited`       | Zu viele Versuche, `Retry-After` in Sekunden |
| 500  | `server_error`       | |
| 400  | `invalid_client`, `invalid_redirect_uri` | Freigabeseite (OAuth): App unbekannt bzw. Weiterleitung nicht registriert – keine Weiterleitung |
| 422  | `oauth_request`      | Freigabeseite (OAuth): Anfrage fehlerhaft, `oauthError` + `redirectTo` |
| 503  | `client_metadata_unavailable` | Freigabeseite (OAuth): Metadaten der App gerade nicht abrufbar |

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
  Passwortwechsel, Passwort-Reset (Link), CLI-Reset und Deaktivierung widerrufen zusätzlich alle
  KI-Verbindungen und persönlichen Zugriffstoken (MCP) samt offener Autorisierungscodes.
- **CSRF:** Jeder Login hat ein eigenes `csrfToken`. Alle Anfragen außer `GET`/`HEAD`/`OPTIONS`
  an angemeldete Endpunkte brauchen den Header `X-CSRF-Token: <csrfToken>`. Öffentliche
  Endpunkte ohne Login (Login, Registrierung, Setup, Passwort-Reset) brauchen stattdessen
  `X-Requested-With: sessionplan` (erzwingt einen CORS-Preflight bei fremden Origins).
- Passwörter: `password_hash(PASSWORD_DEFAULT)`, Länge 10–200 Zeichen.
- **Passkeys** (WebAuthn) sind eine zusätzliche Anmeldemethode; das Passwort bleibt Pflicht.
  Eine Passkey-Anmeldung erzeugt einen ganz normalen Login (Cookie + `csrfToken`), siehe
  „Passkeys“. Nur verfügbar, wenn `SP_PUBLIC_URL` gesetzt ist (Konfiguration).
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
  den Vite-Proxy). Ausnahmen nur für die KI-Verbindung (OAuth-Metadaten, `/api/oauth/*`,
  `/api/mcp`, siehe „KI-Verbindung (MCP)“).
- **KI-Verbindung:** `/api/mcp` akzeptiert ausschließlich `Authorization: Bearer` (OAuth-Token oder
  persönliches Zugriffstoken), nie das Login-Cookie; alle anderen Endpunkte akzeptieren nie
  Bearer-Tokens.

## Datenmodell

```
users          id, email (unique, lowercase), name, password_hash, role ('admin'|'user'),
               is_active, prefs_json, created_at, updated_at, last_login_at,
               webauthn_user_id (unique, null), avatar_sha256 (null), avatar_mime (null)
logins         token_hash (PK), user_id, csrf_token, created_at, last_seen_at, expires_at,
               user_agent, ip
sessions       id (PK, 12 Zeichen base62), owner_id, title, data_json, version,
               item_count, total_duration, day_count, plan_date, created_at, updated_at,
               updated_by, public_token (unique, null), agenda_token (unique, null),
               edit_token (unique, null), commit_id (null), removed_hidden_values (null),
               auto_version_day (null), last_restore (null)
session_shares session_id, user_id, permission ('view'|'edit'), created_at, created_by
               PK (session_id, user_id)
session_user_prefs session_id, user_id, favorite_at (null), archived_at (null), updated_at
               PK (session_id, user_id)
user_library   user_id (PK), data_json, updated_at
invites        id, token_hash (unique), email (null), role, created_by, created_at,
               expires_at, used_at, used_by
password_resets token_hash (PK), user_id, created_by, created_at, expires_at, used_at
app_settings   key (PK), value_json, updated_at
rate_limits    bucket (PK), hits, window_start
attachments    session_id, id (16 Zeichen base62), blob_sha256, name, mime, size, created_at,
               created_by (null), unreferenced_since (null)          PK (session_id, id)
session_live   session_id (PK), state_json (null), version, updated_at, updated_by (null)
passkeys       id, user_id, credential_id (base64url), credential_hash (unique, sha256 der ID),
               rp_id, public_key (COSE, base64url), alg, sign_count, uv_initialized,
               backup_eligible, backup_state, transports (JSON, null), aaguid (hex, null), name,
               created_at, last_used_at (null)
webauthn_challenges challenge_hash (PK, sha256), purpose ('register'|'login'), user_id (null),
               login_hash (null), created_at, expires_at
oauth_clients  id, client_id (bis 2048), client_id_hash (unique, sha256), kind ('dcr'|'cimd'), name,
               client_uri (null), redirect_uris_json, metadata_json, created_at,
               last_used_at (null), fetched_at (null), refresh_after (null)
mcp_grants     id, user_id, kind ('oauth'|'pat'), client_ref (null), name, scope, resource,
               redirect_host (null), token_hint (null), created_at, expires_at (null),
               last_used_at (null), last_used_ip (null)
mcp_tokens     token_hash (PK, sha256), grant_id, kind ('access'|'refresh'|'pat'), created_at,
               expires_at (null), used_at (null)
oauth_codes    code_hash (PK, sha256), client_ref, user_id, redirect_uri, scope, resource,
               code_challenge, created_at, expires_at, used_at (null), grant_id (null)
mcp_audit      id, user_id, grant_id (null), client_name, tool, session_id (null), outcome,
               created_at
mail_log       id, kind ('invite'|'reset'|'test'), recipient, invite_id (null), user_id (null),
               created_by (null), status ('sent'|'failed'), error_code (null), error_stage (null),
               error_message (null), smtp_reply (null), message_id (null), created_at
session_versions id, session_id, kind ('manual'|'auto'|'before_restore'|'before_ai'), name (null),
               session_version, title, item_count, total_duration, day_count (null), plan_date (null),
               data_encoding ('deflate'|'json'), data_blob (BLOB, gzdeflate des JSON), data_hash,
               data_bytes, stored_bytes, has_restrictions, content_at, created_at, created_by (null),
               via ('web'|'mcp'|'system'), app_kind (null), app_name (null), restored_from (null)
session_version_attachments version_id, session_id, attachment_id   PK (version_id, attachment_id)
session_activity id, session_id, kind ('edit'|'live'|'share'|'version'|'session'), actor_id (null),
               actor_key, via ('web'|'mcp'|'system'), app_kind (null), app_name (null), changes_json,
               change_count, mergeable, created_at, updated_at
schema_migrations version (PK), applied_at
```

Fremdschlüssel mit `ON DELETE CASCADE` für logins, session_shares, user_library,
password_resets, attachments und session_live (beide an der Session). Migrationen laufen beim
ersten Request automatisch (mit Lock); Version 3 legt `attachments`, Version 4 `session_live` an,
Version 6 `passkeys`, `webauthn_challenges` und `users.webauthn_user_id` (zufälliges WebAuthn-
`user.id`, 64 Byte base64url, unique, beim ersten Passkey angelegt). `passkeys` und
`webauthn_challenges` hängen per `ON DELETE CASCADE` an der Person, Registrierungs-Challenges
zusätzlich am Login (`login_hash` → `logins.token_hash`).
Version 7 legt die Tabellen der KI-Verbindung an (`oauth_clients`, `mcp_grants`, `mcp_tokens`,
`oauth_codes`, `mcp_audit`): Grants, Codes und Audit hängen per `ON DELETE CASCADE` an der Person,
Tokens am Grant, Grants und Codes am Client; `oauth_codes.grant_id` und `mcp_audit.grant_id`
werden beim Löschen des Grants `NULL`. Tokens und Codes liegen nur als SHA-256-Hash vor.
Version 8 ergänzt `users.avatar_sha256` (Verweis auf die Datei des Profilbilds, siehe unten) und
`users.avatar_mime` (vom Server erkannter Typ `image/png|jpeg|webp`), beide `NULL` ohne Bild.
Version 9 ergänzt `sessions.agenda_token` (Token des Ablauf-Links, unique, `NULL` = aus; siehe
„Ablauf-Link“). Version 10 legt `session_user_prefs` an (Favorit und Archiv der Übersicht, pro
Person und Session, siehe „Favoriten und Archiv“): eine Zeile nur, solange mindestens eine
Markierung gesetzt ist; sie hängt per `ON DELETE CASCADE` an Session und Person und wird gelöscht,
wenn die Person den Zugriff verliert (Freigabe entzogen oder selbst entfernt).
Version 11 legt `mail_log` an (Protokoll des E-Mail-Versands, 90 Tage aufbewahrt, siehe
„E-Mail-Versand (SMTP)“); `invite_id`, `user_id` und `created_by` werden beim Löschen der
Einladung bzw. Person `NULL`. Bestehende Tabellen ändert sie nicht.
Version 12 ergänzt `sessions.removed_hidden_values` (JSON, `NULL` = keine): Werte eingeschränkter
Felder von Einträgen, die ein Speichern entfernt hat, damit Rückgängig sie nicht verliert (siehe
„Sichtbarkeit eigener Felder“). Nie ausgeliefert.
Version 13 legt den Verlauf an (siehe „Verlauf und Versionen“): `session_versions` (gespeicherte
Stände, je Zeile vollständig, mit `gzdeflate` komprimiert als BLOB), `session_version_attachments`
(Anhänge, die eine Version festhält; das Aufräumen lässt sie liegen, solange es die Version gibt)
und `session_activity` (Aktivitätsprotokoll); dazu `sessions.auto_version_day` (Kalendertag in
`SP_TIMEZONE`, an dem über die tägliche automatische Version entschieden wurde) und
`sessions.last_restore` (letzte Wiederherstellung als JSON, für `Session.lastRestore`). Versionen,
ihre Anhang-Verweise und das Protokoll hängen per `ON DELETE CASCADE` an der Session;
`created_by` und `actor_id` werden beim Löschen der Person `NULL`. Keine Rückfüllung: Bestehende
Sessions beginnen mit einem leeren Verlauf. **Kein Zurückgehen auf eine ältere App-Version über
die Karenzzeit der Anhänge hinaus:** deren Aufräumen kennt `session_version_attachments` nicht und
löschte Dateien, die nur noch Versionen erwähnen.
Version 14 ändert kein Schema, sondern stellt die Pläne aller Sessions auf das neue Datenformat
um (siehe „Datenformat-Umstellung (Version 14)“). Unter SQLite legt sie vorher eine Sicherung der
Datenbank an; misslingt die, läuft die Umstellung nicht und wird beim nächsten Request erneut
versucht.

Dateien von Anhängen liegen nicht in der Datenbank, sondern inhaltsadressiert unter
`SP_DATA_DIR/blobs/<erste 2 Hex-Zeichen>/<sha256>` (Verzeichnisse `0700`, Dateien `0600`,
Nutzer-Dateinamen kommen in Pfaden nie vor; `blobs/tmp/` nimmt laufende Uploads auf). Gleicher
Inhalt wird nur einmal gespeichert; eine Datei wird gelöscht, sobald keine Zeile mehr auf ihren
Hash verweist (`api/_lib/blobs.php`, Verweis-Tabellen als Registry `SP_BLOB_REFERENCES`).
`attachments.created_by` und `session_live.updated_by` werden beim Löschen der Person `NULL`.
Profilbilder liegen in derselben Ablage (`users.avatar_sha256` steht in der Registry, der
Abgleich `gc-attachments --full` löscht sie also nie); Ersetzen, Entfernen und das Löschen der
Person geben die alte Datei frei, sobald nichts anderes mehr auf sie verweist. Backups müssen
deshalb neben der Datenbank auch `SP_DATA_DIR/blobs` enthalten.

Details: `sessions.owner_id` hat kein Cascade (beim Löschen einer Person werden ihre Sessions
vorher übertragen); `updated_by`, `invites.created_by/used_by`, `password_resets.created_by` und
`session_shares.created_by` werden beim Löschen der Person `NULL`. `public_token`, `agenda_token`
und `edit_token` liegen im Klartext (der Owner muss sie wieder abrufen können); Login-, Einladungs- und
Reset-Tokens nur als SHA-256. `rate_limits.bucket` enthält nur Hashes von IP/E-Mail.
`app_settings` nutzt die Schlüssel `registration`, `branding` und `smtp` (SMTP-Einstellungen; nie
öffentlich, das Passwort nur verschlüsselt, siehe „E-Mail-Versand (SMTP)“). In MySQL/MariaDB sind IDs und
Tokens `ascii_bin` (Groß-/Kleinschreibung zählt), E-Mails `utf8mb4_bin`, `data_json`
`MEDIUMTEXT`. Voraussetzung: SQLite ≥ 3.24, MySQL ≥ 8.0.16 oder MariaDB ≥ 10.2.

## Objekte

### User
```json
{ "id": 1, "name": "Tom", "email": "tom@example.org", "role": "admin",
  "isActive": true, "createdAt": "…", "lastLoginAt": "…",
  "avatarUrl": "/api/users/1/avatar?v=3f9a0c1b2d4e5f60" }   // null ohne Profilbild
```

### UserRef (Kurzreferenz auf eine Person)
```json
{ "id": 2, "name": "Alex", "avatarUrl": null }
```
Steht in `owner`/`updatedBy` von Sessions (auch in `/version` und im 409-Body), in
`LiveEnvelope.updatedBy`, `AttachmentInfo.createdBy` und `Invite.createdBy/usedBy`. Die
Personensuche (`/api/users`) und Freigaben (`shares[].user`) liefern `{ id, name, email,
avatarUrl }`. Die Mitglieder einer Session (`GET /api/sessions/{id}/members`) sind UserRefs, für
Aufrufende mit `edit`/`owner` plus `permission` – nie mit E-Mail.

`avatarUrl` ist der Pfad des Profilbilds (`GET /api/users/{id}/avatar`, siehe „Profilbilder“)
mit der Version als `?v=` (die ersten 16 Hex-Zeichen des SHA-256 der Datei; ändert sich mit dem
Bild, daher lange cachebar), oder `null`. Clients verwenden ihn unverändert als `<img src>`
(gleiche Origin, das Login-Cookie authentifiziert) und zeigen sonst Initialen. Öffentliche
Endpunkte (`/api/public/*`) und Snapshot-Links enthalten nie Personen und damit nie Profilbilder;
`GET /api/public/{token}` entfernt außerdem `persons[].userId` (die Verknüpfung von Mitwirkenden
mit Konten, siehe „Mitglieder einer Session“), Snapshot-Links baut das Frontend ohne sie.

### SessionSummary (Listeneintrag)
```json
{
  "id": "a1B2c3D4e5F6",
  "title": "Klausurtagung",
  "permission": "owner",            // "owner" | "edit" | "view"
  "owner": { "id": 1, "name": "Tom", "avatarUrl": null },   // UserRef
  "createdAt": "…", "updatedAt": "…",
  "updatedBy": { "id": 2, "name": "Alex", "avatarUrl": null },   // UserRef, null, wenn unbekannt
  "version": 7,
  "date": "2027-01-20",             // workshop.date der Session oder null
  "itemCount": 12, "totalDuration": 360, "dayCount": 2,   // dayCount null bei einem Tag
  "isPublic": true,                 // öffentlicher Lese-Link aktiv
  "hasAgendaLink": false,           // Ablauf-Link aktiv
  "hasEditLink": false,             // Bearbeiten-per-Link aktiv
  "shareCount": 3,                  // Anzahl Personen in session_shares
  "favorite": false,                // von der aufrufenden Person als Favorit markiert
  "archivedAt": null                // von ihr archiviert (Zeitpunkt) oder null
}
```
`favorite` und `archivedAt` gelten nur für die aufrufende Person (siehe „Favoriten und Archiv“)
und stehen in jeder Antwort mit einer Session (Liste, Detail, Anlegen, Duplizieren, Umbenennen,
Übertragen, 409).

### Session (Detail) = SessionSummary plus
```json
{
  "data": { /* WorkshopData, siehe src/types/workshop.ts */ },
  "commitId": "…",      // commitId des PUT, der diesen Stand erzeugt hat, sonst null
  "publicToken": "…",   // nur für owner, sonst null
  "agendaToken": "…",   // Ablauf-Link, nur für owner, sonst null
  "editToken": "…",     // nur für owner, sonst null
  "hiddenFieldCount": 0, // eigene Felder, die diese Person nicht sieht (owner: 0), siehe „Sichtbarkeit eigener Felder“
  "hiddenFieldAudiences": [], // nur für edit: je unsichtbarem Feld { personIds, teamIds } (nur IDs), sonst []
  "lastRestore": null,  // nur für edit/owner: letzte Wiederherstellung (LastRestore, siehe „Verlauf und Versionen“), sonst null
  "live": LiveEnvelope, // geteilter Live-Zustand, siehe unten
  "serverTime": "2026-12-14T10:00:00.123Z"   // Serveruhr beim Antworten (mit Millisekunden)
}
```
Gilt für jede Antwort mit einer Session im Detail (GET, Anlegen, Duplizieren, Umbenennen,
Übertragen, 409 beim Speichern). `data` ist dabei immer der Stand, den die aufrufende Person lesen
darf: ohne die eigenen Felder, die auf andere eingeschränkt sind (siehe „Sichtbarkeit eigener
Felder“).

### LiveEnvelope
```json
{
  "version": 3,                     // 0 = noch nie gesetzt
  "updatedAt": "…",                 // null bei version 0
  "updatedBy": { "id": 2, "name": "Alex", "avatarUrl": null },  // null bei version 0 oder gelöschter Person
  "state": { /* LiveRunState (src/lib/liveRun.ts) */ }   // oder null
}
```
Öffentliche Endpunkte liefern `LiveEnvelope` **ohne** `updatedBy`. Wo `live` vorkommt, steht
immer `serverTime` daneben (Uhrabgleich der Clients: Zeitstempel im Live-Zustand sind
Server-Millisekunden).

### AttachmentRef / AttachmentInfo
```json
{ "attachmentId": "a1B2c3D4e5F6g7H8", "name": "Antrag.pdf", "size": 48213,
  "mime": "application/pdf" }
```
`AttachmentRef` ist genau die Form, die der Client als Wert eines Datei-Feldes in `data`
speichert (`WorkshopItem.fieldValues[<feldId>]: AttachmentRef[]`). `AttachmentInfo` (Liste) =
`AttachmentRef` plus `createdAt`, `createdBy` (UserRef oder null), `referenced`
(Boolean: `data` erwähnt den Anhang gerade) und `inVersions` (Boolean: eine gespeicherte Version
hält ihn fest, siehe „Verlauf und Versionen“).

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
                "loginMessage": "", "fontFamily": null },   // fontFamily: "archivo"|"ptsans"|"system"|null
  "user": null,                     // oder User
  "csrfToken": null,                // oder Token des aktuellen Logins
  "prefs": null,                    // oder gespeicherte prefs der Person (Objekt)
  "limits": { "attachmentMaxBytes": 10485760 },  // größte erlaubte Datei, 0 = Uploads aus
  "passkeys": { "enabled": true },                // Passkey-Anmeldung möglich (SP_PUBLIC_URL)
  "mcp": { "enabled": true },                     // KI-Verbindung (MCP/OAuth) möglich (SP_PUBLIC_URL)
  "features": { "history": true }                 // Server kann Verlauf und Versionen (siehe dort)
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
| POST  | `/api/me/password` | `{ currentPassword, newPassword }` → `{ ok: true }`, andere Logins, offene Reset-Links, KI-Verbindungen und Zugriffstoken (MCP) werden beendet |
| PUT   | `/api/me/prefs` | Beliebiges JSON-Objekt ≤ 64 KB (der Body selbst, nicht umhüllt) → `{ prefs }` |
| GET   | `/api/me/library` | `{ library, updatedAt }`, `library` ist `null`, solange nie gespeichert |
| PUT   | `/api/me/library` | `{ library }` (JSON-Objekt ≤ 1 MB) → `{ updatedAt }` |
| GET   | `/api/users?q=` | Aktive Personen für die Freigabe-Auswahl: `{ users: [{ id, name, email, avatarUrl }] }`, max. 20, Suche in Name und E-Mail |
| POST  | `/api/me/avatar` | Eigenes Profilbild setzen/ersetzen (multipart, Feld `file`) → `{ user }` (siehe „Profilbilder“) |
| DELETE | `/api/me/avatar` | Eigenes Profilbild entfernen (idempotent) → `{ user }` |
| GET   | `/api/users/{id}/avatar?v=…` | Profilbild einer Person (Datei, siehe „Profilbilder“) |

`PATCH /api/me`: vergebene E-Mail → 422 `fields.email`. `POST /api/me/password`: falsches
aktuelles Passwort → 422 `fields.currentPassword`, neues Passwort ungültig → 422
`fields.newPassword`. `PUT /api/me/library`: `library` kein Objekt → 422 `fields.library`.
`prefs` ist `null`, solange nie gespeichert. `/api/users` schließt die aufrufende Person aus,
sucht ohne Beachtung der Groß-/Kleinschreibung (Unicode, also auch „Ö“/„ö“; Teilstring, `%`/`_`
werden wörtlich genommen) und liefert ohne `q` die ersten 20 nach Name. Hinweis: Damit sieht
jede angemeldete Person Namen und E-Mail-Adressen aller aktiven Personen – bei offener
Registrierung sollte `allowedDomains` gesetzt sein.

### Profilbilder

Jede Person kann ein Profilbild hinterlegen. Das Frontend schneidet das gewählte Bild im Browser
quadratisch zu, verkleinert es auf 256 × 256 Pixel und kodiert es neu (WebP, PNG wo der Browser
kein WebP erzeugen kann) – dabei fallen alle Metadaten weg. Der Server vertraut dem nicht und
prüft jede Datei selbst; es wird nichts dekodiert (keine Dekompressionsbomben, kein GD nötig).

- `POST /api/me/avatar` (Login, CSRF): `multipart/form-data` mit dem Feld `file` (Dateiname und
  Content-Type des Clients werden ignoriert) → 200 `{ user }` mit neuem `avatarUrl`. Ein
  vorhandenes Bild wird ersetzt und seine Datei freigegeben.
  - Erlaubt sind nur PNG, JPEG und WebP bis **512 KB** und mit **16–1024 px** je Seite
    (quadratisch wird nicht erzwungen). Typ per `finfo` und `getimagesizefromstring` (müssen
    übereinstimmen) plus Signatur.
  - Der Aufbau muss sauber sein: PNG mit gültigen Chunks und CRCs, `IHDR` zuerst, nichts nach
    `IEND`; JPEG mit gültigen Segmenten und `EOI` genau am Dateiende; WebP mit passender
    RIFF-Größe und lückenlosen Chunks. Abgelehnt werden außerdem animierte Bilder (APNG
    `acTL`/`fcTL`/`fdAT`, WebP-Animation), EXIF/XMP-Metadaten (PNG `eXIf`/XMP-`iTXt`, JPEG
    APP1 `Exif`/XMP, WebP `EXIF`/`XMP `-Chunks bzw. VP8X-Flags) und Dateien mit HTML-/Skript-
    Markern (`<script`, `<html`, `<svg`, `<?php`, `javascript:` …), also Polyglot-Dateien. SVG,
    GIF, HTML usw. werden nie angenommen.
  - Fehler: 413 `payload_too_large` mit `fields.file` (über 512 KB bzw. über `post_max_size`),
    422 `validation` mit `fields.file` (keine Datei, falscher Typ, beschädigt/zusätzliche Daten,
    animiert, Metadaten, Maße), 400 bei unvollständigem Upload, 429 nach 30 Uploads je Person in
    15 Minuten.
- `DELETE /api/me/avatar` (Login, CSRF) → 200 `{ user }` (`avatarUrl: null`), idempotent.
- `GET` (und `HEAD`) `/api/users/{id}/avatar?v=<Version>` – jede angemeldete Person (wie die
  Personensuche; ohne Login 401). Ungültige ID → 400, Person unbekannt oder ohne Bild → 404.
  Deaktivierte Personen behalten ihr Bild (ihr Name erscheint weiter als Owner).
  Antwort: die Datei mit `Content-Type` des erkannten Typs, `Content-Disposition: inline;
  filename="avatar.webp|png|jpg"`, `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox; frame-ancestors 'none'`,
  `Cross-Origin-Resource-Policy: same-origin`, `ETag: "<sha256>"` (304 bei passendem
  `If-None-Match`). `Cache-Control: private, max-age=31536000, immutable`, wenn `v` der
  aktuellen Version entspricht (so wie `avatarUrl` sie liefert), sonst `private, no-cache`.
- `DELETE /api/admin/users/{id}/avatar` (Admin, CSRF) → 200 `{ user }` (AdminUser), idempotent;
  unbekannte Person → 404. Zum Entfernen unpassender Bilder; die Person wird nicht benachrichtigt.
- Beim Löschen einer Person (`DELETE /api/admin/users/{id}`) wird ihr Bild freigegeben.

Datenschutz: Profilbilder sind freiwillig und jederzeit löschbar. Sichtbar sind sie nur für
angemeldete Personen derselben Instanz (dieselbe Reichweite wie die Personensuche, d. h. jede
angemeldete Person kann sie abrufen), nie über öffentliche Links, Snapshot-Links oder die
KI-Verbindung (MCP). Im Planer zeigen Mitwirkende, die mit einem Konto verknüpft sind
(`persons[].userId`), dessen Bild nur, solange das Konto Zugriff auf die Session hat (Liste aus
`GET /api/sessions/{id}/members`); sonst Initialen.

### Passkeys

Passkeys (WebAuthn Level 3) sind eine zusätzliche Anmeldemethode. Ablauf im Browser:
Optionen holen → `navigator.credentials.create()`/`get()` → Antwort (alle Binärfelder base64url,
manuell serialisiert wie `PublicKeyCredential.toJSON()`) an den Server.

| Methode | Pfad | Auth | Beschreibung |
|---|---|---|---|
| POST   | `/api/auth/passkey/options` | – | `{}` → Anmelde-Optionen (ohne E-Mail, „usernameless“) |
| POST   | `/api/auth/passkey/login` | – | `{ credential }` → `{ user, csrfToken }` + Cookie |
| GET    | `/api/me/passkeys` | Login | eigene Passkeys und was die Einstellungen brauchen |
| POST   | `/api/me/passkeys/options` | Login | `{ currentPassword? }` → Registrierungs-Optionen |
| POST   | `/api/me/passkeys` | Login | `{ credential, name? }` → 201 `{ passkey }` |
| PATCH  | `/api/me/passkeys/{id}` | Login | `{ name }` → `{ passkey }` |
| DELETE | `/api/me/passkeys/{id}` | Login | → `{ ok: true }` |
| DELETE | `/api/admin/users/{id}/passkeys` | Admin | siehe Administration |

Passkey-Objekt:
```json
{ "id": 3, "name": "iCloud-Schlüsselbund", "credentialId": "q83v…", "createdAt": "…",
  "lastUsedAt": null, "backupEligible": true, "synced": true,
  "transports": ["internal", "hybrid"], "aaguid": "fbfc3007154e4ecc8c0b6e020557d7bd" }
```
`synced` = Backup-State (z. B. iCloud-Schlüsselbund, Google Passwortmanager), `aaguid` = Modell
des Authenticators (hex) oder `null`. Ohne `name` wird der Name aus einer kleinen AAGUID-Liste
bekannter Passwortmanager genommen, sonst „Passkey“.

**Verfügbarkeit.** Passkeys sind nur an, wenn `SP_PUBLIC_URL` gültig ist (bzw. in
`SP_ENV=development` aus dem `Host` abgeleitet), ihr Host ein Hostname (keine IP) ist, ext-openssl
und ext-sodium vorhanden sind und `SP_PASSKEYS` nicht `0` ist. Sonst: `auth/state.passkeys.enabled`
ist `false`, `POST /api/auth/passkey/*`, `POST /api/me/passkeys/options` und `POST /api/me/passkeys`
antworten 404 `not_found`. `GET`, `PATCH` und `DELETE` unter `/api/me/passkeys` funktionieren
immer (Passkeys lassen sich auch dann verwalten und entfernen).

**Optionen.** `POST /api/auth/passkey/options` (öffentlich, `X-Requested-With`) →
```json
{ "publicKey": { "challenge": "<base64url, 32 Byte>", "rpId": "sessionplan.example.org",
                 "timeout": 300000, "userVerification": "required", "allowCredentials": [] },
  "expiresAt": "…" }
```
`POST /api/me/passkeys/options` →
```json
{ "publicKey": {
    "rp": { "id": "sessionplan.example.org", "name": "<branding.appName>" },
    "user": { "id": "<base64url, 64 Byte>", "name": "<E-Mail>", "displayName": "<Name>" },
    "challenge": "<base64url, 32 Byte>",
    "pubKeyCredParams": [{ "type": "public-key", "alg": -8 }, { "type": "public-key", "alg": -7 },
                         { "type": "public-key", "alg": -257 }],
    "timeout": 300000,
    "excludeCredentials": [{ "type": "public-key", "id": "…", "transports": ["internal"] }],
    "authenticatorSelection": { "residentKey": "required", "requireResidentKey": true,
                                "userVerification": "required" },
    "attestation": "none", "extensions": { "credProps": true } },
  "expiresAt": "…" }
```
- Hinzufügen braucht eine **frische Anmeldung** (Login jünger als 10 Minuten, egal ob per Passwort,
  Passkey, Setup, Registrierung oder Reset) oder das aktuelle Passwort in `currentPassword`. Sonst
  422 `fields.currentPassword` („Bitte bestätige dein Passwort.“ bzw. „Das Passwort ist
  falsch.“); Fehlversuche zählen im Bucket von `POST /api/me/password` (10 je 15 Minuten je
  Person).
- Höchstens 20 Passkeys je Person; der 21. → 422 ohne `fields`.
- `user.id` ist zufällig (keine personenbezogenen Daten) und bleibt für die Person gleich.

**Antworten.** `credential` hat die Form von `RegistrationResponseJSON` bzw.
`AuthenticationResponseJSON`:
```json
{ "id": "…", "rawId": "…", "type": "public-key",
  "response": { "clientDataJSON": "…", "attestationObject": "…", "transports": ["internal"] },
  "authenticatorAttachment": "platform", "clientExtensionResults": {} }
{ "id": "…", "rawId": "…", "type": "public-key",
  "response": { "clientDataJSON": "…", "authenticatorData": "…", "signature": "…",
                "userHandle": "…" },
  "authenticatorAttachment": "platform", "clientExtensionResults": {} }
```
Body-Limit 16 KB. Strenges base64url (ohne Padding), `id` muss `rawId` entsprechen,
Credential-ID ≤ 1023 Byte, `clientDataJSON` ≤ 8 KB.

**Fehler.** 401 (Anmeldung) bzw. 422 (Registrierung, mit `fields.credential`) tragen zusätzlich
`passkey`:

| `passkey` | Bedeutung |
|---|---|
| `malformed` | Struktur oder base64url ungültig (immer 422) |
| `challenge_invalid` | Challenge unbekannt, abgelaufen, schon benutzt oder von einer anderen Person bzw. einem anderen Login |
| `unknown_credential` | Passkey hier nicht (mehr) hinterlegt (nur Anmeldung; der Client meldet das per `PublicKeyCredential.signalUnknownCredential()` dem Passwortmanager) |
| `duplicate` | Passkey bereits registriert (nur Registrierung) |
| `rejected` | Prüfung fehlgeschlagen: Signatur, Origin, RP-ID, User Verification/Presence, `userHandle` fehlt oder passt nicht, Passkey für eine andere RP-ID gespeichert, Zähler-Rückschritt, **deaktiviertes Konto** |

**Prüfung (Server).** Challenges: 32 Zufallsbytes, gespeichert nur als SHA-256, 10 Minuten
gültig, genau einmal verwendbar (atomares `DELETE`, **vor** der Signaturprüfung – auch ein
gescheiterter Versuch verbraucht sie), Registrierungen gebunden an Person und Login; je Person
höchstens 5 offene Registrierungen, abgelaufene werden bei jedem Options-Aufruf gelöscht.
`clientDataJSON`: `type`, `challenge`, `origin` exakt gleich `SP_PUBLIC_URL`, `crossOrigin` fehlt
oder `false`, kein `topOrigin`. Authenticator-Daten: RP-ID-Hash, UP und UV gesetzt (User
Verification ist Pflicht), BS nur mit BE. Algorithmen nur EdDSA (Ed25519), ES256 und RS256
(2048–8192 Bit); EC-Punkte werden auf der Kurve geprüft. Attestation-Richtlinie „none“: `attStmt`
wird für kein `fmt` geprüft. Signaturzähler: Ist der neue oder gespeicherte Wert > 0, muss der neue
größer sein (atomar geprüft), sonst `rejected`; synchronisierte Passkeys senden immer 0.
CBOR-Parser ohne indefinite Längen, Tags, doppelte Schlüssel; Längen werden gegen die Eingabe
geprüft.

**Rate-Limits.** `POST /api/auth/passkey/options`: jede Anfrage zählt, 60 je 15 Minuten je IP.
`POST /api/auth/passkey/login`: 10 Fehlversuche je 15 Minuten je IP. `POST /api/me/passkeys`:
10 Fehlversuche je 15 Minuten je Person. Passkey-Anmeldungen unterliegen **nicht** der Sperre je
E-Mail-Adresse; eine erfolgreiche Passkey-Anmeldung setzt den E-Mail-Zähler des Passwort-Logins
zurück. Als Fehlversuch zählen 4xx außer 409/413/429 (wie bei den übrigen Auth-Endpunkten).

**Lebenszyklus.** Deaktivieren: Passkeys bleiben, die Anmeldung scheitert mit `rejected`,
nach der Reaktivierung funktionieren sie wieder. Löschen der Person: Passkeys und Challenges
werden mitgelöscht. Passwortwechsel und Passwort-Reset (Link, CLI) lassen Passkeys unverändert
– bei Verdacht auf Missbrauch entfernt eine Admin-Person sie über
`DELETE /api/admin/users/{id}/passkeys` (die Person kann sie auch selbst entfernen). Logout
löscht die offenen Registrierungs-Challenges dieses Logins. Ein Wechsel der Domain bzw. RP-ID
macht vorhandene Passkeys unbrauchbar (`rejected`).

- `PATCH`/`DELETE /api/me/passkeys/{id}`: ungültige ID → 400, Passkey einer anderen Person oder
  unbekannt → 404. Name: getrimmt 1–100 Zeichen, keine Steuerzeichen → sonst 422 `fields.name`.
- `GET /api/me/passkeys` →
  `{ passkeys: Passkey[], enabled, rpId, userHandle, reauthRequired, max: 20 }`. `rpId` ist `null`,
  wenn Passkeys aus sind; `userHandle` (base64url, für die Signal-API) ist `null`, solange die
  Person nie Optionen zum Hinzufügen angefordert hat; `reauthRequired` = Hinzufügen braucht
  `currentPassword`.

### KI-Verbindung (MCP)

KI-Assistenten (Claude, ChatGPT, Claude Code, MCP Inspector …) greifen über das Model Context
Protocol auf Sessions zu: `POST /api/mcp` (kanonische Ressource `<SP_PUBLIC_URL>/api/mcp`).
Authentifizierung **nur** per `Authorization: Bearer <token>` – ein OAuth-Zugriffstoken (`sp_at_…`)
oder ein persönliches Zugriffstoken (PAT, `sp_pat_…`). `/api/mcp` wertet nie Cookies aus, die
übrigen `/api/*`-Endpunkte nie Bearer-Tokens. Aktiv nur mit gültiger `SP_PUBLIC_URL` (in
`SP_ENV=development` aus dem `Host` abgeleitet) und ohne `SP_MCP_ENABLED=0`; sonst antworten alle
Endpunkte dieses Abschnitts 404 und `auth/state.mcp.enabled` ist `false`. Die App muss an der
Wurzel der Domain liegen (Metadaten unter `/.well-known/`).

| Methode | Pfad | Auth | Beschreibung |
|---|---|---|---|
| GET    | `/.well-known/oauth-protected-resource/api/mcp` | – | Protected Resource Metadata (RFC 9728) |
| GET    | `/.well-known/oauth-protected-resource` | – | dasselbe Dokument (Rückfall für Clients) |
| GET    | `/.well-known/oauth-authorization-server` | – | Authorization Server Metadata (RFC 8414) |
| GET    | `/.well-known/openid-configuration` | – | immer 404 (JSON, kein OIDC) |
| POST   | `/api/oauth/register` | – | Dynamische Client-Registrierung (RFC 7591), abschaltbar |
| POST   | `/api/oauth/token` | – | Code-Tausch und Refresh (Formular) |
| POST   | `/api/oauth/revoke` | – | Widerruf (RFC 7009, Formular) |
| GET    | `/oauth/authorize` | (SPA) | `authorization_endpoint`: Freigabeseite im Frontend |
| GET    | `/api/oauth/consent?<Anfrage>` | Login | Anfrage prüfen, Angaben für die Freigabeseite |
| POST   | `/api/oauth/consent` | Login | `{ query, decision, scopes, currentPassword? }` → `{ redirectTo }` |
| POST   | `/api/mcp` | Bearer | MCP-Endpunkt (Streamable HTTP, nur JSON) |
| GET    | `/api/me/mcp` | Login | Server-Adresse, verbundene Apps, eigene PATs |
| DELETE | `/api/me/mcp/connections/{id}` | Login | Verbindung (OAuth) trennen → `{ ok: true }` |
| POST   | `/api/me/mcp/tokens` | Login | PAT anlegen → 201 `{ token, secret }` |
| DELETE | `/api/me/mcp/tokens/{id}` | Login | PAT widerrufen → `{ ok: true }` |

**Fehlerformate (Ausnahmen von den Grundregeln).** `/api/oauth/register|token|revoke` antworten
im OAuth-Format `{ "error": "<code>", "error_description": "<englisch>" }` (Codes:
`invalid_request`, `invalid_client` (401), `invalid_grant`, `unsupported_grant_type`,
`invalid_scope`, `invalid_target`, `invalid_redirect_uri`, `invalid_client_metadata`,
`rate_limited` (429 + `Retry-After`)), `/api/mcp` mit JSON-RPC 2.0 (siehe unten). Die
`consent`-Endpunkte und `/api/me/mcp*` nutzen das normale API-Format.

**CORS.** `/.well-known/oauth-*` und `/api/oauth/{register,token,revoke}`:
`Access-Control-Allow-Origin: *` (ohne Credentials), Preflight mit
`Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type,
Authorization`, `Max-Age: 600`. `/api/mcp`: nur für erlaubte Origins (siehe unten), gespiegelt
mit `Vary: Origin` und `Access-Control-Expose-Headers: WWW-Authenticate, Retry-After`; Preflight
erlaubt `Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name,
Mcp-Session-Id, Last-Event-ID`. Alle anderen Pfade bleiben ohne CORS.

#### Metadaten

`GET /.well-known/oauth-protected-resource/api/mcp` (Header `Access-Control-Allow-Origin: *`,
`Cache-Control: public, max-age=300`):
```json
{ "resource": "https://sessionplan.example.org/api/mcp",
  "authorization_servers": ["https://sessionplan.example.org"],
  "scopes_supported": ["sessions:read", "sessions:write"],
  "bearer_methods_supported": ["header"],
  "resource_name": "<branding.appName>",
  "resource_documentation": "https://sessionplan.example.org/settings/ai" }
```
`GET /.well-known/oauth-authorization-server`:
```json
{ "issuer": "https://sessionplan.example.org",
  "authorization_endpoint": "https://sessionplan.example.org/oauth/authorize",
  "token_endpoint": "https://sessionplan.example.org/api/oauth/token",
  "registration_endpoint": "https://sessionplan.example.org/api/oauth/register",
  "revocation_endpoint": "https://sessionplan.example.org/api/oauth/revoke",
  "scopes_supported": ["sessions:read", "sessions:write"],
  "response_types_supported": ["code"], "response_modes_supported": ["query"],
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "token_endpoint_auth_methods_supported": ["none"],
  "revocation_endpoint_auth_methods_supported": ["none"],
  "code_challenge_methods_supported": ["S256"],
  "client_id_metadata_document_supported": true,
  "authorization_response_iss_parameter_supported": true,
  "service_documentation": "https://sessionplan.example.org/settings/ai" }
```
`issuer`, `authorization_servers[0]` und der `iss`-Parameter der Weiterleitungen sind
zeichengleich `SP_PUBLIC_URL` (ohne `/` am Ende). Ohne DCR (`SP_OAUTH_DCR=0`) fehlt
`registration_endpoint`; ohne CIMD (`SP_OAUTH_CIMD=0` oder ohne ext-curl) ist
`client_id_metadata_document_supported` `false`. Kein `offline_access`, keine OIDC-Scopes.

**Scopes.** `sessions:read` (lesen: eigene und geteilte Sessions) und `sessions:write`
(anlegen, überschreiben, umbenennen – schließt `sessions:read` ein). Gespeichert und ausgegeben
sortiert und leerzeichengetrennt.

#### Clients

Nur öffentliche Clients (`token_endpoint_auth_method: "none"`), PKCE S256 ist Pflicht.

- **CIMD** (bevorzugt): `client_id` ist eine https-URL auf ein Metadatendokument
  (draft-ietf-oauth-client-id-metadata-document). Regeln für die URL: `https`, Host klein
  geschrieben, DNS-Name mit Punkt (keine IP), Port leer oder 443, Pfad nicht leer und nicht `/`,
  keine `.`/`..`-Segmente, kein Fragment, keine Zugangsdaten, ASCII, ≤ 2048 Zeichen; optional
  nur Hosts aus `SP_OAUTH_CIMD_HOSTS`. Abruf: alle Adressen des Hosts müssen öffentlich routbar
  sein (keine privaten, Loopback-, Link-Local-, CGNAT- oder reservierten Netze), die geprüfte IP
  wird für den Abruf fest verwendet (gegen DNS-Rebinding), kein Proxy, keine Weiterleitungen,
  keine Cookies, ≤ 5 KB, 3 s Verbindungs-/5 s Gesamtzeit, Status 200 und JSON-Content-Type.
  Dokument: `client_id` exakt gleich der URL, `redirect_uris` (1–10, Regeln wie bei DCR), kein
  `client_secret`, keine Shared-Secret-Methode, `"none"` muss erlaubt sein (ohne Angabe gilt
  `"none"`), `grant_types` mit `authorization_code`, `response_types` mit `code`. Zwischenspeicher
  in `oauth_clients` nach `Cache-Control: max-age` (300 s – 24 h, Standard 1 h); bei
  vorübergehenden Fehlern (Netz, Zeitüberschreitung, 5xx, 429) wird eine bis zu 7 Tage alte
  Kopie genutzt, sonst 503 `client_metadata_unavailable`. Fehler werden nie zwischengespeichert.
  Nur in `SP_ENV=development` mit `SP_OAUTH_DEV_INSECURE_CIMD=1` sind auch
  `http://127.0.0.1:<port>/…` (bzw. `localhost`, `[::1]`) erlaubt (Tests).
- **DCR** (Rückfall): `POST /api/oauth/register`, JSON ≤ 16 KB:
  `{ client_name?, redirect_uris, grant_types?, response_types?, token_endpoint_auth_method?,
  application_type?, client_uri?, logo_uri? }`. `redirect_uris`: 1–10 absolute URIs (je
  ≤ 512, zusammen ≤ 4096 Zeichen) nur aus Zeichen von RFC 3986 (kein Leerzeichen, kein `\`,
  keine `<>"{}|^` und Backticks), ohne Fragment und Zugangsdaten, `https://` (beliebiger
  Host) oder `http://` nur für `127.0.0.1`, `[::1]`, `localhost`. Der Host muss ein DNS-Name
  (Buchstaben, Ziffern, `-`, `_`; IDN als Punycode), eine IPv4-Adresse in Punktschreibweise
  oder eine IPv6-Adresse in `[]` sein – so lesen Server und Browser denselben Host
  (`https://attacker.example\.claude.ai/…` oder `https://0x7f.1/…` werden abgelehnt).
  Eigene Schemata (`cursor://…`) werden abgelehnt → 400 `invalid_redirect_uri`. `grant_types` ⊆
  {`authorization_code`, `refresh_token`} mit `authorization_code` (Standard: beide),
  `response_types` = `["code"]`, `application_type` `web` (Standard) oder `native`, sonst 400
  `invalid_client_metadata`. Jede angefragte Authentifizierungsmethode wird durch `"none"`
  ersetzt; `client_name` wird von Steuerzeichen befreit und auf 100 Zeichen gekürzt (Standard:
  Host der ersten Weiterleitung); `client_uri`/`logo_uri` nur als https (gespeichert, nie
  angezeigt). Antwort 201:
  ```json
  { "client_id": "dcr_<24 base62>", "client_id_issued_at": 1765800000, "client_name": "…",
    "redirect_uris": ["…"], "grant_types": ["authorization_code", "refresh_token"],
    "response_types": ["code"], "token_endpoint_auth_method": "none", "application_type": "native" }
  ```
  Rate-Limit 10 Registrierungen je IPv4-Adresse bzw. IPv6-/48 und 15 Minuten (jede Anfrage
  zählt). Nie genutzte Clients (kein Code eingelöst) werden nach einem Tag entfernt; gibt es
  danach noch 2000 nie genutzte Clients, antwortet der Endpunkt 429 `rate_limited` mit
  `Retry-After: 3600` (bestehende Clients und CIMD funktionieren weiter). `SP_OAUTH_DCR=0` → 404.
- **Geprüfte Namen.** Der Name eines Clients ist frei wählbar und gilt nie als geprüft.
  `verified`/`verifiedLabel` kommen bei CIMD aus der Client-ID
  (`https://claude.ai/oauth/mcp-oauth-client-metadata` → „Claude (Anthropic)“,
  `https://claude.ai/oauth/claude-code-client-metadata` → „Claude Code (Anthropic)“,
  `https://chatgpt.com/oauth/client.json` und `https://chatgpt.com/oauth/<id>/client.json` →
  „ChatGPT (OpenAI)“), bei DCR nur aus den Weiterleitungen (alle an
  `https://claude.ai|claude.com/api/mcp/auth_callback` → Claude; alle an
  `https://chatgpt.com/connector_platform_oauth_redirect` bzw. `…/connector/oauth/<id>` → ChatGPT).

**Weiterleitungen** müssen exakt einer registrierten entsprechen – mit einer Ausnahme (RFC 8252):
bei `http` mit gleichem Loopback-Host (`127.0.0.1`, `[::1]`, `localhost`), gleichem Pfad und
gleicher Query ist der Port egal (Claude Code öffnet einen zufälligen Port).

#### Autorisierung (Freigabeseite)

Der Client öffnet `GET /oauth/authorize?response_type=code&client_id=…&redirect_uri=…&state=…&
code_challenge=…&code_challenge_method=S256&scope=…&resource=…` im Browser. Das ist eine Seite
des Frontends (Login nötig, sonst `/login?next=…`). Sie ruft `GET /api/oauth/consent` mit genau
diesem Query-String auf. Der Server parst den Query-String selbst; doppelte Parameter sind
Fehler. Prüfreihenfolge:

1. `client_id`: `dcr_…` → Datenbank; `https://…` → CIMD; sonst bzw. unbekannt/ungültig → 400
   `invalid_client`. Vorübergehend nicht abrufbares CIMD-Dokument → 503
   `client_metadata_unavailable`.
2. `redirect_uri` muss passen, sonst 400 `invalid_redirect_uri`. **Bei 1. und 2. wird nie
   weitergeleitet.** Doppelte `client_id`/`redirect_uri` → ebenfalls 400.
3. Alle weiteren Fehler → 422 `{ error: "oauth_request", message, oauthError, redirectTo }`;
   `redirectTo` = Weiterleitung mit `error`, `state` (falls vorhanden) und `iss`. `oauthError`:
   `invalid_request` (doppelter Parameter, `state` > 2048 Zeichen, `code_challenge` nicht 43–128
   Zeichen `[A-Za-z0-9._~-]`, `code_challenge_method` nicht genau `S256`),
   `unsupported_response_type` (nicht `code`), `invalid_target` (`resource` ist weder
   `<SP_PUBLIC_URL>/api/mcp` noch `<SP_PUBLIC_URL>`; Schema/Host werden kleingeschrieben, ein `/`
   am Ende entfernt).
4. `scope`: unbekannte Werte fallen weg; ohne bekannte Scopes werden alle angeboten.

Ein Query-String über 12 KB oder mit ungültig kodierten Zeichen (kein UTF-8) → 400
`invalid_request` (ohne Weiterleitung).

Antwort 200:
```json
{ "client": { "clientId": "https://claude.ai/oauth/mcp-oauth-client-metadata", "name": "Claude",
              "host": "claude.ai", "registration": "cimd", "verified": true,
              "verifiedLabel": "Claude (Anthropic)" },
  "redirect": { "uri": "https://claude.ai/api/mcp/auth_callback", "host": "claude.ai", "loopback": false },
  "scopes": [{ "scope": "sessions:read", "requested": true }, { "scope": "sessions:write", "requested": true }],
  "resource": "https://sessionplan.example.org/api/mcp",
  "user": { "id": 1, "name": "Tom", "email": "tom@example.org" },
  "reauthRequired": false }
```
`client.host` ist bei CIMD der Host der Client-ID, bei DCR der Host der Weiterleitung;
`verifiedLabel` ist `null`, wenn nicht geprüft; `registration` ist `"cimd"` oder `"dcr"`.
`reauthRequired: true` heißt: Der Login ist älter als 10 Minuten, „Erlauben“ braucht das
aktuelle Passwort.
Rate-Limit 60 Aufrufe je Person und 15 Minuten.

`POST /api/oauth/consent` (Login + CSRF, Body ≤ 16 KB):
`{ "query": "<Query-String von /oauth/authorize, ohne oder mit ?>", "decision": "allow" | "deny",
"scopes": ["sessions:read", "sessions:write"], "currentPassword"?: "…" }`. Alle Prüfungen laufen erneut (nichts aus dem
GET wird übernommen), gleiche Fehler. `decision` ungültig → 422 `fields.decision`.
- `deny` → `{ redirectTo }` mit `error=access_denied`, `state`, `iss`.
- `allow` → gewährte Scopes = angefragte ∩ `scopes` (`sessions:write` schließt
  `sessions:read` ein); leer → 422 `fields.scopes`. Ist der Login älter als 10 Minuten, muss
  `currentPassword` stimmen, sonst 422 `fields.currentPassword` (wie beim Erstellen eines
  PATs). Antwort `{ redirectTo }` mit
  `code=sp_ac_…`, `state` und `iss` (an eine vorhandene Query der Weiterleitung angehängt).
  Der Code gilt 120 Sekunden und einmal.
- Rate-Limit 30 je Person und 15 Minuten.

Das Frontend leitet mit `window.location.assign(redirectTo)` weiter (kein Formular-POST: die
CSP `form-action 'self'` würde die Weiterleitung zu fremden Hosts blockieren). Jede Autorisierung
braucht eine ausdrückliche Freigabe; es gibt keine stille Zustimmung.

#### Token-Endpunkt

`POST /api/oauth/token`, `application/x-www-form-urlencoded` (≤ 16 KB, doppelte Parameter →
`invalid_request`), Antwort-Header `Cache-Control: no-store`, `Pragma: no-cache`,
`Access-Control-Allow-Origin: *`. Ein `Authorization`-Header, `client_secret` oder
`client_assertion` → 401 `invalid_client`; unbekannte `client_id` → 401 `invalid_client`;
anderer Content-Type → 400 `invalid_request`.

- `grant_type=authorization_code`: `code`, `redirect_uri` (zeichengleich wie in der
  Autorisierung), `client_id`, `code_verifier` (43–128 Zeichen), optional `resource`. Unbekannt,
  abgelaufen, anderer Client, andere Weiterleitung, falscher Verifier
  (`BASE64URL(SHA256(verifier))` ≠ Challenge) → 400 `invalid_grant`; ein falscher Verifier
  verbraucht den Code **nicht**. Ein zweites Einlösen desselben Codes widerruft die daraus
  entstandene Verbindung (Protokolleintrag) → `invalid_grant`. `resource` muss zur Anfrage
  passen, sonst `invalid_target`.
- `grant_type=refresh_token`: `refresh_token`, `client_id`, optional `scope` (Teilmenge, sonst
  `invalid_scope`; die Antwort nennt trotzdem die Scopes der Verbindung), optional `resource`.
  **Rotation:** Jedes Refresh-Token gilt einmal und liefert ein neues Paar. Erneute Vorlage
  innerhalb von 30 Sekunden (paralleler Refresh) → `invalid_grant`, sonst gilt das Token als
  gestohlen: Die ganze Verbindung wird widerrufen (Protokolleintrag) → `invalid_grant`.
  Abgelaufen, widerrufen, anderer Client oder Konto deaktiviert → `invalid_grant`.

Antwort 200:
```json
{ "access_token": "sp_at_…", "token_type": "Bearer", "expires_in": 3600,
  "refresh_token": "sp_rt_…", "scope": "sessions:read sessions:write" }
```
Fehlversuche (4xx) zählen je IP: ab 60 in 15 Minuten → 429 `rate_limited` mit `Retry-After`.

**Widerruf.** `POST /api/oauth/revoke` (Formular): `token`, optional `token_type_hint`,
`client_id`. Antwort immer 200 `{}` (auch für unbekannte Tokens). Refresh-Token → die ganze
Verbindung, Zugriffstoken → nur dieses Token; beides nur mit passender `client_id` (sonst
wirkungslos). Ein PAT widerruft sich selbst ohne `client_id`. Unbekannte `client_id` → 401
`invalid_client`, fehlendes `token` → 400 `invalid_request`. Rate-Limit 60 je IP und Minute.

**Tokens.** Präfix + 43 Zeichen base64url (256 Bit); gespeichert wird nur der SHA-256-Hash.
`sp_ac_` Code (120 s, einmalig), `sp_at_` Zugriffstoken (1 h), `sp_rt_` Refresh-Token (30 Tage,
rotiert), `sp_pat_` PAT (30/90/180/365 Tage). Jedes Token ist an die Ressource
`<SP_PUBLIC_URL>/api/mcp` gebunden (RFC 8707): Ein Wechsel von `SP_PUBLIC_URL` macht alle Tokens
ungültig. Verbindungen ohne Nutzung werden nach 90 Tagen entfernt, DCR-Clients ohne Verbindung
nach 30 Tagen (nie genutzte nach einem Tag), Audit-Einträge nach 90 Tagen (Aufräumen bei etwa jeder 50. OAuth-/MCP-Anfrage
oder per `php api/cli.php mcp-cleanup`).

**Kontoereignisse.** Deaktivierung, Passwort-Reset per Link, CLI-`reset-password` und ein
freiwilliger Passwortwechsel (`/api/me/password`) widerrufen alle Verbindungen und PATs der
Person (auch offene Codes); eine Reaktivierung stellt sie nicht wieder her. Löschen
der Person löscht alles (Cascade). `php api/cli.php mcp-revoke --email=…` widerruft gezielt.

#### Eigenes Konto: Verbindungen und Zugriffstoken

`GET /api/me/mcp` →
```json
{ "enabled": true,
  "serverUrl": "https://sessionplan.example.org/api/mcp",
  "scopes": ["sessions:read", "sessions:write"],
  "connections": [{ "id": 12, "name": "Claude (Anthropic)", "clientHost": "claude.ai",
                    "registration": "cimd", "verified": true,
                    "scopes": ["sessions:read", "sessions:write"],
                    "createdAt": "…", "lastUsedAt": "…" }],
  "tokens": [{ "id": 13, "name": "Laptop – Claude Code", "hint": "sp_pat_Ab3x",
               "scopes": ["sessions:read", "sessions:write"], "createdAt": "…",
               "expiresAt": "…", "lastUsedAt": null }],
  "limits": { "maxTokens": 20, "expiresInDays": [30, 90, 180, 365], "defaultExpiresInDays": 90 },
  "reauthRequired": false }
```
`connections` = OAuth-Verbindungen (neueste zuerst; `name` ist der geprüfte Name oder der Name
des Clients, `clientHost` bei CIMD der Host der Client-ID, sonst der Weiterleitung), `tokens` =
nicht abgelaufene PATs (`hint` = die ersten 11 Zeichen). `lastUsedAt` wird höchstens alle
5 Minuten aktualisiert. `reauthRequired: true` heißt: Der Login ist älter als 10 Minuten, zum
Erstellen eines Tokens muss `currentPassword` mitgeschickt werden (siehe unten).

- `DELETE /api/me/mcp/connections/{id}` → `{ ok: true }`; 404, wenn es keine eigene
  OAuth-Verbindung ist; 400 bei ungültiger ID. Die App muss sich danach neu verbinden.
- `POST /api/me/mcp/tokens` `{ name, scopes, expiresInDays?, currentPassword? }`: `name` getrimmt
  1–100 Zeichen ohne Steuerzeichen, `scopes` nicht leer und nur bekannte Scopes, `expiresInDays`
  30, 90 (Standard), 180 oder 365 → 422 `fields.name|scopes|expiresInDays`. Danach wie beim
  Hinzufügen eines Passkeys: Ist der Login älter als 10 Minuten, muss `currentPassword` stimmen,
  sonst 422 `fields.currentPassword` („Bitte bestätige dein Passwort.“ bzw. „Das Passwort ist
  falsch.“; Fehlversuche im Bucket von `POST /api/me/password`). Höchstens 20 aktive PATs → 422
  ohne `fields`. Rate-Limit 10 je Person und 15 Minuten (jede Anfrage zählt). 201
  `{ token: <wie in tokens>, secret: "sp_pat_…" }` – das Geheimnis gibt es nur in dieser Antwort.
- `DELETE /api/me/mcp/tokens/{id}` → `{ ok: true }` oder 404.

#### MCP-Endpunkt `POST /api/mcp`

Streamable HTTP, zustandslos, **nur JSON** (nie SSE, nie `Mcp-Session-Id`). Eine Nachricht je
POST (kein Batch). „Dual-era“: ältere Clients (2025-03-26, 2025-06-18, 2025-11-25) mit
`initialize`, neue (2026-07-28) ohne Handshake mit `_meta` in jeder Anfrage. Prüfreihenfolge:

1. Methode: nur `POST` (und `OPTIONS`), sonst 405 mit `Allow: POST`.
2. `Origin` (falls vorhanden): erlaubt sind der eigene Origin, `https://claude.ai`,
   `https://claude.com`, `https://chatgpt.com` und `SP_MCP_ALLOWED_ORIGINS`; sonst 403
   `{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Origin not allowed"}}`
   (Protokolleintrag).
3. Bearer-Token: fehlt → 401 mit
   `WWW-Authenticate: Bearer resource_metadata="<SP_PUBLIC_URL>/.well-known/oauth-protected-resource/api/mcp", scope="sessions:read sessions:write"`
   (startet bei Claude & Co. die Anmeldung; gilt auch für `initialize` und `server/discover`).
   Ungültig, abgelaufen, widerrufen, andere Ressource oder Konto deaktiviert → 401 mit
   `Bearer error="invalid_token", error_description="The access token is invalid or expired",
   resource_metadata="…", scope="…"`. Body (nur informativ) `{ error, error_description }`. Mehr
   als 120 401-Antworten je IP und Minute → 429.
4. Rate-Limit: 120 Anfragen je Verbindung/PAT und Minute → 429 mit `Retry-After` und
   `{"jsonrpc":"2.0","id":null,"error":{"code":-31029,"message":"Rate limit exceeded","data":{"retryAfter":…}}}`.
5. Body ≤ 2 MB + 64 KB (sonst 413), höchstens 100 000 Objekte/Arrays. Kein JSON → 400 `-32700`;
   Array (Batch) → 400 `-32600` „Batching is not supported“; kein Objekt, `jsonrpc` ≠ `"2.0"`,
   `id` weder String noch Ganzzahl → 400 `-32600`; `params` kein Objekt → 400 `-32602`.
6. Benachrichtigungen (ohne `id`) und Antworten (`result`/`error`) → 202 ohne Body.
7. Ära: `initialize` → alt. Sonst mit `params._meta["io.modelcontextprotocol/protocolVersion"]`
   → neu (2026-07-28). Sonst alt mit der Version aus `MCP-Protocol-Version` (fehlt er:
   2025-03-26).
   - **Neu:** Version ≠ `2026-07-28` → 400 `-32022` mit
     `data: { supported: ["2026-07-28","2025-11-25","2025-06-18","2025-03-26"], requested }`;
     Header `MCP-Protocol-Version` ≠ `_meta`-Version, `Mcp-Method` ≠ `method` oder (bei
     `tools/call`) `Mcp-Name` ≠ `params.name` → 400 `-32020` (Header-Werte der Form
     `=?base64?…?=` werden dekodiert); `_meta["io.modelcontextprotocol/clientCapabilities"]` fehlt
     → 400 `-32602`. Ergebnisse tragen `resultType: "complete"` und
     `_meta["io.modelcontextprotocol/serverInfo"]`. Unbekannte Methode (auch `ping`) → **404**
     `-32601`.
   - **Alt:** Header gesetzt, aber nicht unterstützt → 400 `-32600`; Header `2026-07-28` ohne
     `_meta` → 400 `-32602`. Unbekannte Methode → 200 `-32601`.
8. Jede Antwort ist `application/json`.

Methoden:
- `initialize` (alt) → `{ protocolVersion, capabilities: { tools: { listChanged: false } },
  serverInfo: { name: "sessionplan", title: <appName>, version, websiteUrl, icons }, instructions }`;
  `protocolVersion` = die angefragte, falls unterstützt, sonst `2025-11-25`.
- `ping` (alt) → `{}`.
- `server/discover` (neu) → `{ supportedVersions, capabilities, serverInfo, instructions,
  ttlMs: 3600000, cacheScope: "public" }`.
- `tools/list` → `{ tools }` (neu zusätzlich `ttlMs: 300000, cacheScope: "public"`), feste
  Reihenfolge, für jedes Token gleich.
- `tools/call` `{ name, arguments }`: unbekanntes Werkzeug → 200 `-32602`. `arguments` kein
  Objekt → Werkzeugfehler. Fehlender Scope: OAuth-Token → **403** mit
  `WWW-Authenticate: Bearer error="insufficient_scope", error_description="Writing sessions requires the sessions:write scope", resource_metadata="…", scope="sessions:read sessions:write"`
  und JSON-RPC-Fehler `-31003` (der Client fragt neu nach); PAT → Werkzeugfehler „This personal
  access token is read-only …“.

**Werkzeuge** (Titel deutsch, Beschreibungen englisch; Ergebnis `{ content: [{ type: "text",
text: <JSON> }], structuredContent: <dasselbe Objekt>, isError: false }`; Fehler
`{ content: [{ type: "text", text: <englische Meldung> }], isError: true }`):

| Werkzeug | Scope/Recht | Eingabe | Ergebnis |
|---|---|---|---|
| `get_session_format` | read | `{}` | `{ schema, rules[], defaultBlockTypes[], defaultFields: { fields, builtinFields }, limits: { maxItems: 500, maxDays: 14, maxLanes: 10, maxBytes: 2097152, maxTitleLength: 500 } }` (`schema` = `public/data/sessionplan.schema.json`; `defaultFields` = Standardfelder einer neuen Session) |
| `list_sessions` | read | `{ query?: ≤ 100 Zeichen, limit?: 1–100 (25), cursor?, includeArchived?: boolean }` | `{ sessions: [{ id, title, date, permission, favorite, archived, owner, updatedAt, version, itemCount, totalDuration, url }], nextCursor? }` – eigene und geteilte, neueste zuerst; von der Person archivierte nur mit `includeArchived: true` |
| `get_session` | read, view | `{ session: ID oder Link …/s/<id> }` | `{ id, title, version, permission, owner, updatedAt, updatedBy, url, data, hiddenFieldCount? }` (`data` ohne die Felder, die die Person nicht lesen darf; `hiddenFieldCount` nur, wenn > 0) |
| `create_session` | write | `{ data }` (Objekt oder JSON-String) | `{ sessionId, url, version: 1, title, itemCount, totalDuration, warnings[] }` |
| `update_session` | write, edit | `{ sessionId, baseVersion, data }` | `{ sessionId, url, version, updatedAt, title, itemCount, totalDuration, warnings[] }` |
| `rename_session` | write, edit | `{ sessionId, title: 1–500 }` | `{ sessionId, title, version, url }` |

- Unbekannte Argumente → Werkzeugfehler. Unsichtbare Sessions → „Session not found or no
  access.“; nur Leserecht → „You only have view access …“. Es gibt kein Löschen und kein Teilen.
- `create_session` zählt gegen `SP_MAX_SESSIONS_PER_USER`. `update_session` ersetzt `data`
  vollständig, aber nur, wenn die Version noch `baseVersion` ist (dasselbe optimistische
  `UPDATE … WHERE version = ?` wie `PUT /api/sessions/{id}`), sonst Werkzeugfehler „Version
  conflict: the session is now at version N (changed by X at T) …“ ohne Schreiben. MCP-Schreibvorgänge
  setzen `commitId = null`, `updatedBy` = Person des Tokens und berechnen `itemCount`,
  `totalDuration`, `dayCount` selbst (wie das Frontend: oberste Ebene aller Tage). Offene Planer
  sehen die Änderung über das normale Versions-Polling.
- Feldsichtbarkeit: `update_session` läuft durch denselben Speicherkern wie `PUT` – unsichtbare
  Felder und Werte bleiben erhalten (Zusammenführen), über 20 Felder inklusive unsichtbarer →
  Werkzeugfehler „Too many fields …“, Änderungen daran, wer ein eingeschränktes Feld liest, von
  anderen als der Owner-Person → Werkzeugfehler „Only the owner of this session may change who can
  see restricted fields …“ (Kategorie `denied`), jeweils ohne Schreiben.
- Verlauf (siehe „Verlauf und Versionen“): `create_session`, `update_session` und `rename_session`
  stehen im Aktivitätsprotokoll unter der Person „über“ die App (OAuth-App mit Namen, ein
  Zugriffstoken ohne Namen für andere). Vor der ersten `update_session` einer App an einer Session
  innerhalb von 60 Minuten speichert der Server den Stand als Version `before_ai` (wenn er von der
  neuesten Version abweicht). Es gibt keine Werkzeuge für Versionen; Wiederherstellen bleibt eine
  Aktion in Sessionplan.
- Schreibende Werkzeuge: höchstens 30 je Person und Minute (sonst Werkzeugfehler).
- `url` = `<SP_PUBLIC_URL>/s/<id>`.

**Prüfung der Daten (create/update).** `api/_lib/mcp/session_validator.php`:
1. Ergänzen wie der JSON-Import des Frontends: fehlende `version` (`"1.0"`),
   `workshop.description` (`""`), `workshop.date`/`startTime` (`null`), `blockTypes`
   (Standardkategorien, mit Hinweis in `warnings`), `persons` (`[]`), je Eintrag `id`
   (`mcp-<8 base62>`, Hinweis in `warnings`), `blockTypeId` (`null`), `notes` (`""`);
   `workshop.lastModified` = jetzt; `teams`/`fields`/`builtinFields`/`layout`/`days: null`
   entfallen; Breiten `"auto"`/`null` (`fields[].width`, `builtinFields.notes.width`) und
   leere Einstellungen von `notes` entfallen; `layout.wide: false`/`null` entfällt
   (gespeichert wird nur `layout: { "wide": true }`, sonst kein `layout`); `color` an Blöcken
   entfällt; leere Feldwerte (`""`, `[]`) entfallen. Fehlt bei `update_session` der Schlüssel
   `builtinFields`, bleiben die gespeicherten Einstellungen erhalten (Hinweis in `warnings`);
   `builtinFields: null` setzt sie zurück. Ebenso `layout` („Breite Ansicht“): Fehlt der
   Schlüssel, bleibt ein gespeichertes `layout: { "wide": true }` (Hinweis in `warnings`);
   `layout: null` schaltet sie aus. Ebenso `fields[].visibleTo`: Fehlt der Schlüssel an einem Feld, dessen gespeicherte
   Fassung (gleiche ID) eingeschränkt ist, bleibt die Einschränkung (Hinweis in `warnings`) – ein
   Modell, das den Plan neu aufbaut, macht so kein vertrauliches Feld öffentlich;
   `visibleTo: null` hebt sie auf (Hinweis in `warnings`; nur die Owner-Person darf, siehe
   „Sichtbarkeit eigener Felder“).
2. JSON Schema 2020-12 gegen `public/data/sessionplan.schema.json` (gelesen zur Laufzeit:
   deployt `<Webroot>/data/…`, im Repository `public/data/…`). Unterstützt: `$ref` (lokal),
   `type`, `enum`, `const`, `minLength`, `maxLength`, `pattern`, `format` (`date`,
   `date-time`), `minimum`, `maximum`, `minItems`, `maxItems`, `items`, `required`,
   `properties`, `additionalProperties`, `propertyNames`, `allOf`, `anyOf`, `oneOf`,
   `if`/`then`/`else`, `not`. Ein anderes Schlüsselwort im Schema ist ein Serverfehler (alle
   Schreibwerkzeuge melden dann „schema problem“) – eine Schema-Änderung kann die Prüfung so
   nicht still abschwächen.
3. Semantik: eindeutige IDs (Einträge über alle Tage und Ebenen, Tage, Kategorien, Personen,
   Teams, Felder); höchstens eine Person je Konto (`persons[].userId`, ohne Prüfung, ob das Konto
   Zugriff hat); `blockTypeId`, `personIds`, `lanePersons`, `teamId` und
   `fields[].visibleTo.personIds|teamIds` verweisen auf Deklariertes;
   `laneIndex < lanes` (Standard 2) in Breakouts, bei `sameInAllBreakouts` nur 0; höchstens 500
   Einträge insgesamt; `days[0]` ohne `items`; `fieldValues`-Schlüssel nur für deklarierte Felder,
   Wert passend zum Feldtyp (`longtext` String bis 100 000 Zeichen, `link` Liste von `{ url, label? }`, `file`
   Liste von Anhang-Verweisen). Dateien: nur Anhänge, die es in dieser Session schon gibt (über MCP
   lassen sich keine Dateien hinzufügen); `name`, `size` und `mime` werden aus der Datenbank
   übernommen. Bei `update_session` gelten Verstöße, die schon im gespeicherten Stand stecken
   (z. B. Verweise auf gelöschte Kategorien), nicht als Fehler – neue schon.
4. Fehler kommen gesammelt (höchstens 25) mit Pfad zurück, z. B.
   `data.items[2].children[0].laneIndex: must be less than lanes (2) of breakout "br"`. Nichts
   wird gespeichert. Größe ≤ 2 MB wie bei REST.
5. Altes Format: Vor allen Schritten stellt der Server gespeicherten Stand und `data` um wie
   in „Datenformat-Umstellung (Version 14)“ – mit einem Unterschied: Material, das ein Modell
   ausdrücklich schickt, wird nie verworfen, auch nicht der Text eines Bausteins der
   Standardbibliothek. `item.material` landet im eigenen Feld „Material“ (`fieldValues`), bei
   schon 20 Feldern (inklusive der für die Person unsichtbaren) in den Notizen („Material: …“);
   `builtinFields.material` entfällt; `fields[].type: "text"` wird `"longtext"`. Jede Umstellung
   steht als Hinweis (kein Fehler) in `warnings`.
6. `create_session` ohne die Schlüssel `fields` und `builtinFields` bekommt die Standardfelder
   einer neuen Session (`defaultFields`: Notizen halb breit, eigenes Feld „Regie“), mit Hinweis in
   `warnings`. Wer einen der beiden Schlüssel schickt, bekommt genau das Geschickte.
7. `create_session` hängt die Person der Owner-Person an `persons` an (mit `userId`), falls noch
   keine mit ihrem Konto verknüpft ist (siehe „Mitwirkende für Konten mit Zugriff“; ohne Hinweis).

Für das Modell erzeugt `tools/list` das `inputSchema` von `create_session`/`update_session` aus
demselben Schema (`$defs` an der Wurzel, ohne `allOf`/`if`/`then`/`not`/`propertyNames`/
`pattern`/`format`, Pflichtfelder gelockert, die der Server ergänzt).

**Audit.** Jeder Werkzeugaufruf schreibt `mcp_audit` (Person, Verbindung, Client-Name,
Werkzeug, Session, Ergebnis `ok` | `tool_error` | `conflict` | `denied`, Zeit) – nie Argumente
oder Inhalte. Sicherheitsrelevantes landet mit Präfix `[sessionplan] oauth:` bzw. `mcp:` im
Fehlerprotokoll (Code-Wiederholung, Refresh-Missbrauch, CIMD-Fehler mit Host und Grund,
DCR-Registrierungen, abgewiesene Origins) – nie Tokens, Codes oder Bodies.

**Hinweis.** Die KI handelt mit den Rechten der Person: Sie kann auch Sessions lesen, die andere
mit ihr geteilt haben. Deren Inhalte sind fremde Daten (das Werkzeug `get_session` weist das
Modell darauf hin).

### Sessions

| Methode | Pfad | Recht | Beschreibung |
|---|---|---|---|
| GET    | `/api/sessions` | Login | `{ sessions: SessionSummary[] }` – eigene und geteilte, neueste zuerst |
| POST   | `/api/sessions` | Login | `{ data?, stats?, attachmentsFrom?, origin? }` → 201 `{ session }` (leere Session, wenn `data` fehlt; die Owner-Person steht immer bei den Mitwirkenden) |
| GET    | `/api/sessions/{id}` | view | `{ session }` |
| GET    | `/api/sessions/{id}/version` | view | `{ version, updatedAt, updatedBy, commitId, live, serverTime }` (günstiges Polling) |
| PUT    | `/api/sessions/{id}` | edit | `{ data, baseVersion, stats?, commitId? }` → `{ version, updatedAt }` oder 409 |
| PATCH  | `/api/sessions/{id}` | edit | `{ title }` setzt `data.workshop.title` → `{ session }` |
| DELETE | `/api/sessions/{id}` | owner | Löscht die Session endgültig |
| POST   | `/api/sessions/{id}/duplicate` | view | `{ title? }` → 201 `{ session }` (Kopie gehört der aufrufenden Person) |
| POST   | `/api/sessions/{id}/transfer` | owner | `{ userId }` – neue Person wird Owner, bisheriger Owner erhält `edit`; hatte die neue Person keinen Zugriff, kommt sie zu den Mitwirkenden (Version + 1) |
| GET    | `/api/sessions/{id}/members` | view | `{ members: SessionMember[] }` – Personen mit Zugriff (siehe „Mitglieder einer Session“) |
| POST   | `/api/sessions/{id}/persons/link` | edit | `{ userId, personId?, useAccountName?, commitId? }` → `{ session, person, mergedPersonIds, changed }` – Mitwirkende Person mit einem Konto zusammenlegen (siehe „Mitwirkende für Konten mit Zugriff“) |
| PATCH  | `/api/sessions/{id}/prefs` | view | `{ favorite?, archived? }` → `{ favorite, archivedAt }` – eigene Markierungen (siehe „Favoriten und Archiv“) |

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
- `POST /api/sessions` ohne `data` legt eine leere Session („Neue Session“) an, mit den
  Standardkategorien (`blockTypes`, wie `DEFAULT_BLOCK_TYPES` im Frontend, gespeicherte Namen
  deutsch): `motion` Antrag `#3B82F6`, `election` Wahl `#C026D3`, `vote` Abstimmung `#059669`,
  `introduction` Einbringung `#0891B2`, `counter-speech` Gegenrede `#E11D48`, `break` Pause
  `#6B7280`, `staging` Inszenierung `#D97706`, `instruction` Anweisung `#C2410C`. Dazu die
  Standardfelder einer neuen Session: `builtinFields: { "notes": { "width": "half" } }` und das
  eigene Feld `{ "id": "text-field", "name": "Regie", "type": "longtext", "width": "half" }`
  (`SP_DEFAULT_TEXT_FIELD`; das Frontend legt dasselbe an, mit dem Namen in der Sprache der Person,
  englisch „Direction“). Mit `data` (Import, Kopie, eigene Vorlage) kommen keine Standardfelder
  dazu; `data` im alten Format wird beim Anlegen umgestellt (siehe „Datenformat-Umstellung“).
- `attachmentsFrom` (optional, „Als Kopie speichern“): `{ sessionId }` (mindestens Leserecht)
  oder `{ publicToken }` (öffentlicher Lese-Link). Kopiert werden die Anhänge der Quelle, die
  die neuen `data` erwähnen (gleiche IDs, gleiche Dateien); mit nur Leserecht bzw. über den
  Link nur solche, die die Quelle gerade verwendet, mit `edit` zusätzlich eigene unbenutzte
  Uploads (die Owner-Person der Quelle bekommt alle). Unbekannte Quelle, kein Zugriff oder falsche
  Form → 422 `fields.attachmentsFrom`; würden die Kopien ein Kontingent überschreiten → 422
  `fields.attachmentsFrom`, und die Session wird nicht angelegt.
- `origin` (optional, `"new"` | `"import"` | `"copy"`, sonst 422 `fields.origin`) sagt nur dem
  Aktivitätsprotokoll, wie die Session entstand (`session.created`, `session.imported`,
  `session.copied`); ohne Angabe gilt `copy` mit `attachmentsFrom`, sonst `new`. `duplicate`
  protokolliert immer `session.copied`, MCP `create_session` `session.created` (über die App).
- `DELETE` → `{ ok: true }`; löscht auch die Anhänge (Dateien, auf die nichts mehr verweist,
  werden entfernt), den Live-Zustand, alle Versionen und das Aktivitätsprotokoll.
- Höchstens `SP_MAX_SESSIONS_PER_USER` (Standard 1000, `0` = unbegrenzt) eigene Sessions je
  Person: `POST /api/sessions` und `duplicate` antworten darüber mit 422 `validation` (ohne
  `fields`). Weiche Grenze (parallele Anfragen können sie knapp überschreiten); Übertragungen und
  das Löschen von Personen zählen nicht dagegen.
- `duplicate`: Standardtitel `„<Titel> (Kopie)“`; die Kopie hat Version 1, keine Freigaben,
  keine Links (auch keinen Ablauf-Link), keine Favoriten-/Archiv-Markierung und keinen Live-Zustand. Auch Personen mit `view` dürfen duplizieren. Anhänge, die
  `data` erwähnt, werden mitkopiert (mit `view` nur verwendete); sie zählen gegen das
  Kontingent der neuen Owner-Person (über dem Kontingent → 422 ohne `fields`).
- Nach jedem erfolgreichen `PUT` gleicht der Server die Anhänge mit `data` ab (siehe „Anhänge“).
  `PUT` und `PATCH` ändern den Live-Zustand nicht und umgekehrt.
- Jeder erfolgreiche `PUT` und `PATCH` (auch über den Bearbeiten-Link und MCP) schreibt in
  derselben Transaktion den Verlauf: die Änderungen ins Aktivitätsprotokoll und, beim ersten
  Speichern eines Kalendertags, die automatische Version (siehe „Verlauf und Versionen“).
  Scheitert das, wird nichts gespeichert.
- `transfer` → `{ session }` aus Sicht der aufrufenden Person (danach `edit`). Ziel muss eine
  andere, aktive Person sein, sonst 422 `fields.userId`. Ebenso 422 `fields.userId`, wenn die
  Zielperson schon `SP_MAX_SESSIONS_PER_USER` eigene Sessions hat oder die mitwandernden Anhänge
  ihre Anhang-Kontingente sprengen würden (siehe „Anhänge“, Kontingente). Eine bestehende
  Freigabe der neuen Owner-Person wird entfernt; Links bleiben gültig. Mit eingeschränkten
  Feldern erhöht `transfer` die Version (siehe „Sichtbarkeit eigener Felder“), sonst nicht.
- Die Liste sortiert nach `updatedAt` absteigend (sekundengenau, bei Gleichstand nach `id`).

**Plandaten, die der Server kennt.** `data` ist für REST undurchsichtiges JSON (Form siehe
`src/types/workshop.ts` und `public/data/sessionplan.schema.json`); zwei Schlüssel haben
Bedeutung außerhalb des Frontends:

- `blockTypes[].defaultDuration` (optional, ganze Minuten 1–1440): Dauer, mit der der Planer
  neue Blöcke dieser Kategorie anlegt (ohne Angabe 15). Bestehende Blöcke ändert sie nie.
- `persons[].userId` (optional, Konto-ID ≥ 1): Diese Mitwirkende Person steht für ein Konto mit
  Zugriff (Owner oder Freigabe). Der Plan speichert nur die ID; Name, Bild und Zugriff kommen zur
  Laufzeit aus `GET /api/sessions/{id}/members`. Höchstens eine Person je Konto (MCP prüft das,
  REST nicht; Leser nehmen den ersten Treffer). Angemeldete Lesende (`view` und mehr) erhalten
  den Schlüssel, `GET /api/public/{token}` entfernt ihn; der JSON-Import und Snapshot-Links des
  Frontends lassen ihn weg. Die Feld-Sichtbarkeit leitet daraus ab, welche Konten ein
  eingeschränktes Feld sehen. Seit Welle 6 legt der Server solche Personen selbst an und entfernt
  sie wieder (siehe „Mitwirkende für Konten mit Zugriff“).
- `fields[].visibleTo` (optional): schränkt ein, wer ein eigenes Feld und seine Werte lesen darf
  – siehe „Sichtbarkeit eigener Felder“. Der Server setzt das auf allen Lese- und Schreibwegen
  durch.

Weitere Schlüssel sind reine Darstellung und für REST ohne Bedeutung, z. B. `layout`
(„Breite Ansicht“, `{ "wide": true }` oder fehlt): eine Einstellung der Session für alle, die
sie ansehen. Ändern darf sie, wer schreiben darf (`PUT` mit `edit`); `GET /api/public/{token}`
liefert sie unverändert mit, der Ablauf-Link nie. MCP prüft und normalisiert sie (siehe oben).

#### Datenformat-Umstellung (Version 14)

Seit Version 14 gibt es das eingebaute Feld „Material“ (`item.material`,
`builtinFields.material`) und den Feldtyp `"text"` (einzeilig) nicht mehr. Eigene Felder sind
`longtext` (in der App „Text“, bis 100 000 Zeichen), `link` oder `file`; eingebaut sind nur noch
die Notizen (`builtinFields.notes.width`). Ältere Pläne stellt eine deterministische Funktion um,
die es gleich zweimal gibt: `api/_lib/plan_upgrade.php` und `src/lib/plan-upgrade.ts` (gemeinsame
Beispiele in `tests/api/fixtures/plan-upgrade/`, Eigenschaftstest über beide Sprachen). Regeln:

- `fields[].type: "text"` → `"longtext"`; ohne gültige Breite bekommt das Feld `"half"`.
- War Material eingeschaltet (`builtinFields.material.enabled: true`), wandern alle nicht leeren
  Material-Werte in das eigene Feld „Material“ (`longtext`, ID `material-field`; ist die ID von
  einem Feld anderen Typs belegt, `material-field-2`, …; ein vorhandenes `longtext`-Feld mit der
  ID wird verwendet, ein vorhandener anderer Wert bleibt davor stehen, getrennt durch eine
  Leerzeile). Breite = die alte Material-Breite, sonst `"half"`; hatte Material keine Breite,
  bekommen die Notizen `"half"`, wenn sie keine haben (sie standen bisher nebeneinander).
- War Material ausgeschaltet (der Normalfall seit Welle 4) oder fehlt die Einstellung, entfallen
  nur Werte, die genau einem Material-Text der eingebauten Bibliothek v1/v2 (de/en) entsprechen
  (Leerraum am Rand und mehrfacher Leerraum zählen nicht): übernommene Bausteine, kein eigener
  Text. Alle anderen Werte wandern wie oben in das Feld „Material“.
- Hat die Session schon 20 eigene Felder, kommt das Material stattdessen an die Notizen des
  Eintrags („Material: …“, nach einer Leerzeile).
- Ein vorhandenes `longtext`-Feld ist nur Ziel, wenn dabei kein Wert länger als 100 000 Zeichen
  würde; sonst kommt die nächste freie ID dran. Felder, die die schreibende Person nicht sehen
  kann (Speichern, MCP, Wiederherstellen durch Nicht-Eigentümer*innen), sind nie Ziel und ihre
  IDs werden nie neu vergeben: Altes Material landet dann in einem neuen, sichtbaren Feld.
- `item.material` und `builtinFields.material` entfallen immer. Die Standardfelder neuer Sessions
  sind nie Teil der Umstellung.

Der Server stellt an jedem Ein- und Ausgang um: Anlegen, Speichern (`PUT`, nach dem
Zusammenführen unsichtbarer Felder), Umbenennen, MCP (vor der Prüfung), Lesen (`GET`, öffentlicher
Link, Bearbeiten-Link, Versionen, Vergleich, Wiederherstellen) und im Verlauf auf beiden Seiten
des Vergleichs – die Umstellung selbst erzeugt also keine Protokolleinträge. Gespeicherte
Versionen werden nie umgeschrieben, sondern beim Lesen umgestellt. Das Frontend stellt alles
um, was es lädt (Server, JSON-Import, lokale Sicherungen, Snapshot-Links, Bibliothek).

**Grenzen beim Schreiben (REST und MCP, auch für die Eigentümer*in):** höchstens 20 eigene
Felder, geprüft vor der Umstellung (422 `validation`, `reason: "field_limit"`; hatte die
gespeicherte Session schon mehr, darf `PUT` es nicht mehr werden); neue oder geänderte Texte in
`fieldValues` höchstens 100 000 Zeichen (Unicode-Zeichen, nach der Umstellung, also auch altes
Material; 422 `validation`, `reason: "text_too_long"`). Ein gespeicherter, unveränderter längerer
Wert (gleicher Eintrag, gleiches Feld, gleicher Text) bleibt erlaubt, auch für `update_session`.

Migration 14 stellt die gespeicherten Sessions einmalig um: in Stapeln nach ID, je bis zu 20
Zeilen in einer Transaktion (`UPDATE … WHERE id = ? AND version = ?`; wer gleichzeitig speichert,
gewinnt, seine Daten stellt das Speichern selbst um), ohne `version`/`updated_at` zu ändern und
ohne Verlaufs-Einträge des Vergleichs. Vor dem Schreiben prüft sie jede Zeile unabhängig nach
(kein Wert verloren, zweiter Lauf ändert nichts); Zeilen, die das nicht bestehen oder sich nicht
lesen lassen, bleiben unverändert und werden protokolliert (sie werden beim Lesen weiter
umgestellt) – ebenso Zeilen mit mehr als 40 000 Objekten und Listen (Speicherschutz; der
Datenschritt hebt `memory_limit` dafür auf 256 MB an, falls kleiner). Wurde Material einer Session verschoben, steht im Aktivitätsprotokoll ein Eintrag
des Servers selbst (`actor.key = "system"`, `builtin.converted`). Abgebrochene Läufe setzen beim
nächsten Request fort; ein zweiter Lauf ändert nichts. Unter SQLite sichert der Server die
Datenbank vorher mit `VACUUM INTO` (siehe `api/README.md`). `php api/cli.php
data-upgrade-report` zählt, was noch umzustellen ist, ohne etwas zu ändern.

#### Sichtbarkeit eigener Felder

Ein eigenes Feld (`data.fields[]`) kann `visibleTo: { personIds?: string[], teamIds?: string[] }`
tragen (IDs aus `persons` bzw. `teams`; höchstens 500 bzw. 200). Fehlt der Schlüssel, sehen alle
mit Zugriff das Feld (wie bisher, auch der öffentliche Link und Snapshot-Links). Mit `visibleTo`
ist das Feld **eingeschränkt** und nur lesbar für

- die **Owner-Person** (immer alles) und
- Konten, die über `persons[].userId` mit einer genannten Person verknüpft sind oder mit einer
  Person, deren `teamId` ein genanntes Team ist – egal ob mit `edit` oder `view`, über einen
  Bearbeiten-Link beigetreten oder per MCP. Mehrere Personen desselben Kontos zählen zusammen.

`{}` bzw. leere Listen = nur die Owner-Person; unbekannte IDs zählen nicht. Fehlerhaftes
`visibleTo` (kein Objekt, andere Schlüssel, keine Listen von Texten) sieht niemand außer der
Owner-Person (fail closed). Umgesetzt in `api/_lib/field_visibility.php`; jeder neue Leseweg für
Session-Daten muss `session_data_for_reader()` bzw. `session_public_data()` verwenden.

**Lesen.** Für alle außer der Owner-Person entfernt der Server die nicht lesbaren Felder:
ihre Definition in `fields` (wird `fields` leer, fehlt der Schlüssel) und an jedem Eintrag aller
Tage und Ebenen jeden Wert in `fieldValues`, der nicht zu einem lesbaren Feld gehört (auch Werte
ohne Feld). Lesbare eingeschränkte Felder behalten `visibleTo` (Schloss im Frontend). Das gilt für

- `GET /api/sessions/{id}` und jede andere Antwort mit Session-Detail (Anlegen, Umbenennen,
  Übertragen, 409 beim Speichern) – mit `hiddenFieldCount` = Anzahl der Felder, die die Person
  nicht sieht, und für Personen mit `edit` `hiddenFieldAudiences`: je unsichtbarem
  eingeschränkten Feld dessen Publikum als `{ personIds, teamIds }` (sortierte IDs der Personen und
  Teams aus `data`; fehlerhaftes `visibleTo` → leere Listen), ohne Name, Typ, ID oder Werte des
  Feldes. Damit warnt der Planer vor Änderungen, die die Zugriffsregel unten ablehnen würde
  (etwa eine verknüpfte Person in ein Team verschieben, das ein unsichtbares Feld liest), und
  lässt solche Schritte auch über Rückgängig nicht zu. Dieselbe Auskunft gäben abgelehnte
  Speicherversuche (`reason: "widened"`); Owner-Person und `view` bekommen `[]`;
- `POST /api/sessions/{id}/duplicate`: Die Kopie enthält nur, was die Person lesen darf (danach
  gehört sie ihr); Anhänge gehen nur mit, wenn diese Daten sie erwähnen;
- `POST /api/sessions` mit `attachmentsFrom`: Dateien, die in der Quelle nur nicht lesbare Felder
  erwähnen, werden nie kopiert (auch wenn die neuen `data` ihre ID nennen);
- Anhänge: Liste und Download (`view` und `edit`) sowie der öffentliche Download antworten für
  solche Dateien mit 404 bzw. lassen sie in der Liste weg. Nicht (mehr) erwähnte Anhänge sehen
  Personen außer der Owner-Person nur, wenn sie sie selbst hochgeladen haben – auch nachdem das
  letzte eingeschränkte Feld gelöscht ist (dessen Dateien liegen noch die Karenzzeit lang);
- MCP `get_session` (mit `hiddenFieldCount`, wenn > 0);
- `GET /api/public/{token}`, der Ablauf-Link (`/api/agenda/{token}`, Allowlist ohne Felder) und
  Snapshot-Links (vom Frontend gebaut): **nie** eingeschränkte Felder, nie `persons[].userId`.

Listen (`GET /api/sessions`, MCP `list_sessions`), `/version` und der Live-Zustand enthalten keine
Felder. Ohne `"visibleTo"` im gespeicherten JSON (der Normalfall) gehen die Daten unverändert
hinaus. Exporte (JSON, CSV, Druck) baut das Frontend aus dem, was die Person hat – sie sind also
automatisch ebenso eingeschränkt.

**Schreiben.** Wer nicht Owner-Person ist, sieht nur einen Teil der Felder und schickt beim
Speichern (`PUT`, MCP `update_session`) auch nur diesen Teil. Der gemeinsame Speicherkern führt in
derselben Transaktion und Versionsprüfung zusammen:

1. Das Publikum der schreibenden Person wird aus den **gespeicherten** Daten bestimmt.
2. Eingehende Definitionen mit der ID eines für sie unsichtbaren Feldes und eingehende Werte
   dieser Felder werden verworfen (nichts lässt sich „unterschieben“).
3. Die unsichtbaren Definitionen kommen an ihre gespeicherten Positionen zurück (begrenzt auf das
   Listenende).
4. Jeder eingehende Eintrag (alle Tage, alle Ebenen), dessen ID es gespeichert gibt, erhält seine
   gespeicherten unsichtbaren Werte zurück (ebenso Werte ohne Feld, sofern die Daten den Schlüssel
   nicht selbst belegen). Verschobene Einträge behalten sie; gelöschte Einträge verlieren sie –
   das ist eine Löschung. Kommt ein entfernter Eintrag mit derselben ID zurück (Rückgängig, auch
   das einer Änderung anderer), erhält er die Werte, die die Person nicht sieht, aus
   `sessions.removed_hidden_values` zurück: Jedes Speichern (auch der Owner-Person) merkt sich dort
   für entfernte Einträge die Werte eingeschränkter Felder und Werte ohne Feld, je Eintrag höchstens
   `SP_ATTACHMENT_GRACE_HOURS` lang (Standard 168 h, wie Anhänge; höchstens 1000 Einträge). Werte
   von Feldern, die die Person sieht, setzt sie selbst. Ohne eingeschränkte Felder wird nichts
   gemerkt.
5. Höchstens 20 eigene Felder, **unsichtbare mitgezählt**: darüber → 422 `validation` mit
   `fields.fields` („Eine Session kann höchstens 20 eigene Felder haben – mitgezählt die, die du
   nicht sehen kannst.“) und `reason: "field_limit"`.

Danach prüft der Server die **Zugriffsregel** (nur die Owner-Person bestimmt, wer eingeschränkte
Felder liest). Abgelehnt mit `403 { "error": "visibility_owner_only", "message": "Nur die
Eigentümer*in kann ändern, wer eingeschränkte Felder sieht.", "reason": … }`, nichts wird
gespeichert, wenn

- `visibleTo` eines Feldes hinzukommt, wegfällt oder sich ändert (verglichen nach Normalisierung:
  sortierte, eindeutige IDs, leere Listen entfallen) oder ein neues Feld eingeschränkt ist
  (`reason` `changed` bzw. `added`), oder
- ein eingeschränktes Feld, das vorher und nachher existiert, für ein weiteres Konto lesbar würde
  – etwa weil jemand das eigene Konto mit einer genannten Person verknüpft, eine verknüpfte Person
  in ein genanntes Team verschiebt oder eine neue verknüpfte Person darin anlegt (`reason`
  `widened`; das Konto der Owner-Person zählt nicht).

**Wechsel der Owner-Person** (`transfer`, Löschen einer Person durch Admins): Sessions mit
eingeschränkten Feldern erhalten dabei eine neue Version (`commitId` null, Daten und `updatedAt`
unverändert). Offene Planer laden so den Stand ihrer neuen Rolle bzw. bekommen beim Speichern
409 – sonst könnte die neue Owner-Person ihren gekürzten Stand ohne Zusammenführen speichern.

Erlaubt bleibt: ein eingeschränktes Feld, das man sieht, zu löschen; offene Felder anzulegen;
Verknüpfungen zu lösen, Personen oder Teams zu entfernen (das verengt nur). Der 403 ist kein
Rechteverlust: Die Schreibberechtigung bleibt, ein geänderter Stand kann wieder gespeichert werden.
Das Frontend zeigt die Auswahl „Sichtbar für“ nur der Owner-Person, Schlösser mit dem Publikum für
alle, die ein eingeschränktes Feld sehen, und warnt vor Team-Wechseln, die abgelehnt würden.

#### Favoriten und Archiv

`PATCH /api/sessions/{id}/prefs` (Login + CSRF, ab Leserecht) setzt die Markierungen der
**aufrufenden Person** für diese Session: `{ "favorite"?: boolean, "archived"?: boolean }`, mindestens
einer der Schlüssel. Antwort: `{ "favorite": true, "archivedAt": "2026-12-16T09:00:00Z" | null }`
(der Stand danach).

- Pro Person: Andere Personen, Links, Live-Modus, Bearbeiten und das Session-Kontingent
  (`SP_MAX_SESSIONS_PER_USER` zählt archivierte Sessions mit) bleiben unberührt. Die Anfrage ändert
  weder `version` noch `updatedAt`/`updatedBy`, `commitId` oder den Live-Zustand – also keine
  Plan-Konflikte und kein neues Sortieren nach „Zuletzt geändert“.
- Idempotent: Eine schon gesetzte Markierung behält ihren ersten Zeitpunkt. Sind beide aus,
  wird die Zeile gelöscht.
- Fehler: kein Schlüssel → 422 `fields.favorite` („Gib favorite und/oder archived an.“), kein
  Boolean → 422 `fields.favorite` bzw. `fields.archived`; ohne Zugriff 404, ungültige ID 400.
- Wer den Zugriff verliert (`DELETE …/shares/{userId}`, `DELETE …/shares/me`), verliert auch die
  Markierungen; nach erneutem Teilen ist die Session nicht archiviert. Übertragen behält sie;
  Löschen der Session oder der Person entfernt sie (Cascade).
- `GET /api/sessions` liefert alle Sessions mit `favorite`/`archivedAt`; Filtern und Anheften
  übernimmt das Frontend. Das MCP-Werkzeug `list_sessions` lässt archivierte Sessions weg (außer mit
  `includeArchived: true`).

#### Mitglieder einer Session

`GET /api/sessions/{id}/members` (Login, mindestens `view`) → 200
```json
{ "members": [
  { "id": 1, "name": "Tom", "avatarUrl": "/api/users/1/avatar?v=3f9a0c1b2d4e5f60", "permission": "owner" },
  { "id": 4, "name": "Alex", "avatarUrl": null, "permission": "edit" },
  { "id": 7, "name": "Bea",  "avatarUrl": null, "permission": "view" }
] }
```
- Reihenfolge: zuerst die Owner-Person, dann die Freigaben nach Name (ohne Groß-/Kleinschreibung),
  dann ID. Edit-Link-Beitritte sind Freigaben (`edit`) und erscheinen ebenso.
- Nur aktive Konten (`is_active = 1`), auch beim Owner; deaktivierte Konten fehlen, bis sie
  wieder aktiv sind. Entzogene Freigaben und gelöschte Konten fehlen sofort.
- `email` nur für die Owner-Person (sie sieht die Adressen ohnehin unter „Freigaben“; Namen wählen
  die Konten selbst, beim Zusammenlegen unterscheidet die Adresse gleichnamige Konten), sonst nie.
  `permission` (`"owner" | "edit" | "view"`) nur, wenn die aufrufende Person `edit` oder `owner`
  hat; Personen mit `view` erhalten `{ id, name, avatarUrl }`.
- Fehler wie bei `GET /api/sessions/{id}`: 401 ohne Login, 400 bei ungültiger ID, 404 ohne
  Zugriff.
- Nicht Teil des Session-Details: `get_session` (MCP), die 409-Antwort und `/version` bleiben
  unverändert, Profilbilder erreichen MCP nie.

#### Mitwirkende für Konten mit Zugriff

Konten mit Zugriff stehen von selbst bei den Mitwirkenden (`data.persons`), verknüpft über
`persons[].userId` (`api/_lib/member_persons.php`). Es gibt keine eigene Route dafür; der Server
gleicht die Personen bei jedem Zugriffs-Ereignis in derselben Transaktion ab. Sessions, die vor
Version 14 entstanden sind, werden nicht nachträglich abgeglichen: Wer dort schon Zugriff hatte,
erscheint erst mit dem nächsten Zugriffs-Ereignis für dieses Konto (die Owner-Person also nicht von
selbst).

**Zugriff bekommen** – der Server hängt `{ id, name, color, userId }` am Ende von `persons` an,
falls noch keine Person mit dem Konto verknüpft ist (nie über den Namen):
- neue Session auf jedem Weg (`POST /api/sessions` mit oder ohne `data`, Import, Kopie, Vorlage,
  `POST …/duplicate`, MCP `create_session`): die Owner-Person, schon in Version 1;
- neue Freigabe (`PUT …/shares/{userId}` ohne bisherige Freigabe; eine geänderte Stufe zählt nicht);
- Beitritt über den Bearbeiten-Link ohne bisherige Freigabe (`POST /api/join/{token}`);
- Übertragen an ein Konto ohne Zugriff (`POST …/transfer`);
- Reaktivieren eines Kontos (`PATCH /api/admin/users/{id}` `isActive` false → true): in jeder
  Session, auf die das Konto Zugriff hat.

`id` hat das Format des Frontends (`"<ms>-<9 Zeichen 0-9a-z>"`) und ist nie eine schon
erwähnte ID (auch nicht die einer gelöschten Person); `name` ist der Kontoname (Leerraum
zusammengefasst, höchstens 100 Zeichen); `color` die Initialen-Farbe des Kontos (wie
`avatarColor()` im Frontend); kein `teamId`. Eine gelöschte Person bleibt gelöscht, bis das
Konto erneut Zugriff bekommt. Die Admin-Person, die beim Löschen eines Kontos dessen Sessions
übernimmt, bekommt keine Person.

**Zugriff verlieren** – Personen, die mit dem Konto verknüpft sind, **nirgends erwähnt** werden
(`personIds` und `lanePersons` aller Einträge aller Tage und Ebenen, `fields[].visibleTo.personIds`)
und **in keinem Team** sind (`teamId` fehlt, `null` oder `""`), fallen weg:
- Freigabe entzogen (`DELETE …/shares/{userId}`), Session verlassen (`DELETE …/shares/me`);
- Konto deaktiviert (`isActive` true → false) oder gelöscht (`DELETE /api/admin/users/{id}`): in
  jeder Session, auf die es Zugriff hatte (auch den eigenen);
- neue Session auf jedem Weg (wie oben, auch Kopie, Vorlage und MCP): dort hat nur die
  Owner-Person Zugriff, also gilt die Regel für die Personen aller anderen Konten. Speichert das
  Frontend einen Plan als Vorlage der eigenen Bibliothek, lässt es diese Personen ebenso weg und
  löst bei den übrigen die Verknüpfung mit fremden Konten.

Alle anderen bleiben mit ihren Zuordnungen und ihrem `userId` (das Frontend zeigt sie als
„Inaktiv – kein Zugriff mehr“). Bekommt das Konto wieder Zugriff, steht dieselbe Person wieder
für es – ohne Doppel. Übertragen nimmt niemandem den Zugriff (die bisherige Owner-Person behält
`edit`).

**Was sich dabei ändert.** Nur `data.persons` (Anhängen am Ende, Entfernen; nichts sonst, auch
nicht `workshop.lastModified`), `version + 1` und `commitId = null`; `updatedAt`/`updatedBy`
bleiben. Offene Planer übernehmen solche Änderungen ohne Konfliktmeldung, auch mit ungespeicherten
Eingaben; ein `PUT` mit der alten `baseVersion` bekommt wie immer 409. Die tägliche automatische
Version entsteht wie bei jedem Speichern. Das Protokoll führt die Änderungen im Eintrag des
Ereignisses (`share.added`, `share.joined`, `share.removed`, `share.left`, `owner.transferred`)
als `person.added` / `person.removed` mit `auto: true`; bei Admin-Ereignissen in einem eigenen
Eintrag der Admin-Person über `via: "system"`. Wer ein eingeschränktes Feld lesen kann, ändert
sich dadurch nie (neue Personen: frische ID, kein Team; entfernte: nirgends erwähnt, kein Team).
Ein Zugriffs-Ereignis scheitert nie an den Plandaten: Unlesbare Daten, ein `persons`, das keine
Liste ist, oder Daten, die mit der Person größer als 2 MB wären, bleiben unverändert (Eintrag im
Fehlerprotokoll des Servers).

**Öffentlicher Link.** `GET /api/public/{token}` lässt Personen mit Konto weg, die nirgends
eingeplant sind (`personIds`, `lanePersons`) und in keinem Team sind; die übrigen kommen ohne
`userId`. Der Ablauf-Link enthält ohnehin keine Personen.

**Zusammenlegen** – `POST /api/sessions/{id}/persons/link` (Login + CSRF, ab `edit`):
```json
{ "userId": 7, "personId": "1702900000000-ab12cd34e", "useAccountName": false, "commitId": "k2J…" }
```
- `userId` (Pflicht, ganze Zahl ≥ 1): ein Konto mit Zugriff (Owner oder Freigabe, aktiv).
- `personId` (optional, 1–200 Zeichen): Diese Person steht danach für das Konto. Alle **anderen**
  mit dem Konto verknüpften Personen (meist die automatisch angelegte) gehen in ihr auf: ihre
  Zuordnungen (`personIds`, `lanePersons`) und Freigaben (wohlgeformtes `visibleTo.personIds`,
  auch in Feldern, die die aufrufende Person nicht sieht) zeigen auf sie, ohne Doppelte (das
  erste Vorkommen bleibt); sie selbst fallen weg. Die Person behält ID, Platz, Farbe, Team und
  Namen; hat sie kein Team, übernimmt sie das erste Team der aufgehenden Personen.
  Ohne `personId`: Das Konto bekommt eine Person, falls noch keine verknüpft ist („Hinzufügen“).
- `useAccountName` (optional, Standard `false`): Die Person bekommt den Kontonamen.
- `commitId` (optional, wie bei `PUT`): wird mit dem Stand gespeichert.

Antwort 200:
```json
{ "session": { "…": "Session wie GET /api/sessions/{id}, für die eigene Rolle" },
  "person": { "id": "1702900000000-ab12cd34e", "name": "Anna Berg", "userId": 7 },
  "mergedPersonIds": ["1734512345678-k3j9x0a2b"],
  "changed": true }
```
`changed: false` (nichts zu tun, z. B. schon verknüpft): nichts gespeichert, Version unverändert.
Sonst `version + 1`, `updatedAt`/`updatedBy` = aufrufende Person, ein eigener (nie
zusammengefasster) Protokolleintrag: `person.merged` (mit aufgegangenen Personen),
`person.linked` (ohne) bzw. `person.added` (ohne `personId`), dazu `person.renamed` /
`person.team`, wenn sich Name oder Team ändern. Dieselbe reine Operation spiegelt das Frontend
(`src/lib/personAccounts.ts`); gemeinsame Fixtures unter `tests/api/fixtures/person-link/`.

Fehler: 403 `visibility_owner_only` „Diese Person ist für eingeschränkte Felder freigegeben.
Zusammenlegen kann hier nur die Eigentümer*in.“ – wer nicht Eigentümer*in ist, darf nur
zusammenlegen, wenn sich dadurch für **kein** eingeschränktes Feld ändert, welche Konten es lesen
(weder mehr noch weniger; der Server prüft alle Felder). 422 `fields.userId` „Dieses Konto hat
keinen Zugriff auf diese Session.“ (auch deaktivierte Konten) oder ungültig; 422
`fields.personId` „Diese Person gibt es in der Session nicht (mehr).“, „Diese Person ist schon
mit einem anderen Konto verknüpft.“, „Die Mitwirkenden dieser Session lassen sich nicht
ändern.“ (`persons` ist keine Liste) oder ungültig; 422 `fields.useAccountName` /
`fields.commitId`; 403 für `view`, 404 ohne Zugriff, 413 über 2 MB.

### Verlauf und Versionen

Je Session ein **Aktivitätsprotokoll** (wer hat was geändert) und **gespeicherte Versionen**
(Stände, die sich wiederherstellen lassen). Nur für Personen mit `edit` und die Owner-Person:
`view` → 403 `forbidden`, kein Zugriff → 404, ohne Login 401. Öffentliche Links, Ablauf-Links,
Snapshot-Links und MCP haben keinen Zugang (es gibt keine Routen dafür). Ob ein Server das kann,
steht in `auth/state.features.history`. Implementierung: `api/_lib/history.php`,
`api/_lib/history_diff.php`, `api/_lib/handlers/history.php`.

| Methode | Pfad | Recht | Beschreibung |
|---|---|---|---|
| GET    | `/api/sessions/{id}/activity` | edit | `?limit=30&before=<entryId>&actor=<key>` → `ActivityPage` |
| GET    | `/api/sessions/{id}/versions` | edit | `?limit=50&before=<versionId>` → `{ versions: SavedVersion[], hasMore, limits: { maxVersions, maxManual, quotaBytes }, usage: { versions, manual, storedBytes } }` (`storedBytes` null für Nicht-Owner, wenn Einschränkungen im Spiel sind, wie `sizeBytes`) |
| POST   | `/api/sessions/{id}/versions` | edit | `{ name?, baseVersion? }` → 201 `{ version: SavedVersion }` („Version festhalten“) |
| GET    | `/api/sessions/{id}/versions/{vid}` | edit | `{ version: SavedVersion, data, hiddenFieldCount }` (Vorschau) |
| GET    | `/api/sessions/{id}/versions/{vid}/compare` | edit | `VersionCompare` – was eine Wiederherstellung ändern würde |
| PATCH  | `/api/sessions/{id}/versions/{vid}` | edit | `{ name?, keep? }` → `{ version: SavedVersion }` (umbenennen, dauerhaft behalten) |
| DELETE | `/api/sessions/{id}/versions/{vid}` | edit | → `{ ok: true }` |
| POST   | `/api/sessions/{id}/versions/{vid}/restore` | edit | `{ commitId? }` → `RestoreResult` |
| GET    | `/api/sessions/{id}/versions/{vid}/attachments/{attachmentId}` | edit | Datei eines Anhangs, den die Version erwähnt (für die Vorschau) |

Nicht verwechseln: `GET /api/sessions/{id}/version` (Einzahl) ist das günstige Polling des Stands.
Versions-IDs sind ganze Zahlen; eine ID, die es in dieser Session nicht gibt (auch die einer
anderen Session), → 404 „Version nicht gefunden.“. Rate-Limits je Person und Minute: Festhalten
20, Wiederherstellen 10, Vergleichen 30, Version ansehen 60, Umbenennen/Behalten/Löschen zusammen 30
→ 429 `rate_limited` mit `Retry-After`.

#### Objekte

```ts
type UserRef = { id: number; name: string; avatarUrl: string | null };
type Via = 'web' | 'mcp' | 'system';
/** MCP-App: OAuth-App mit ihrem Namen oder persönliches Zugriffstoken. Den Namen eines
 *  Zugriffstokens sieht nur die Person selbst; alle anderen bekommen name: null
 *  („über ein Zugriffstoken“). */
type App = { kind: 'oauth' | 'token'; name: string | null } | null;

type ActivityActor = {
  key: string;            // "u:<kontoId>" (Web), "u:<kontoId>:g:<n>" (je App), "deleted" (gelöschte Person),
                          // "system" (der Server selbst, z. B. die Datenformat-Umstellung)
  user: UserRef | null;   // null: gelöschte Person oder der Server selbst
  via: Via;               // system: vom Server (im Auftrag einer Admin-Person oder selbst)
  app: App;
};
type ActivityEntry = {
  id: number;             // aufsteigend je Session; bleibt beim Zusammenfassen gleich
  kind: 'edit' | 'live' | 'share' | 'version' | 'session';
  actor: ActivityActor;
  startedAt: string;      // erste Änderung des Eintrags
  endedAt: string;        // letzte Änderung (zusammengefasst)
  changes: ActivityChange[];  // höchstens 50, nur was die lesende Person sehen darf
  changeCount: number;        // alle sichtbaren Änderungen (≥ changes.length)
};
type ActivityPage = {
  entries: ActivityEntry[];   // neueste zuerst (nach id)
  hasMore: boolean;
  nextBefore: number | null;  // für die nächste Seite als ?before= verwenden
  since: string | null;       // ältester gespeicherter Eintrag (Aufzeichnung seit …), null = keiner
  actors?: ActivityActor[];   // alle im Protokoll (für den Filter), nur ohne ?before
};

type VersionKind = 'manual' | 'auto' | 'before_restore' | 'before_ai';
type VersionRef = { id: number; name: string | null; kind: VersionKind; createdAt: string };
type SavedVersion = VersionRef & {
  contentAt: string;          // wann dieser Stand gespeichert wurde (auto: der Vortag o. ä.)
  createdBy: UserRef | null;  // null bei auto und bei gelöschter Person
  via: Via; app: App;
  sessionVersion: number;     // Session.version dieses Stands
  title: string; date: string | null;
  stats: { itemCount: number; totalDuration: number; dayCount: number | null };
  sizeBytes: number | null;   // unkomprimiert; null für Nicht-Owner, wenn die Version oder der aktuelle
                              // Stand eingeschränkte Felder hat (die Größe verriete deren Länge)
  restoredFrom: VersionRef | null;   // before_restore: die damals wiederhergestellte Version (null, wenn gelöscht)
  isCurrent?: boolean;        // Inhalt = aktueller Stand (fehlt bei Nicht-Owner, wenn Felder eingeschränkt sind)
  can: { restore: boolean; rename: boolean; keep: boolean; delete: boolean };
};
type VersionCompare = {
  changes: ActivityChange[];  // aktueller Stand → Version, höchstens 200
  changeCount: number;
  restore: { allowed: boolean; reason: 'visibility_owner_only' | null };
};
type RestoreResult = {
  session: Session;           // Detail wie GET /api/sessions/{id} (data, version, commitId, lastRestore …)
  beforeRestore: SavedVersion;// Stand vor der Wiederherstellung: neu angelegt oder die gleiche neueste automatische Version; bei unchanged die Version selbst
  restored: SavedVersion;
  unchanged: boolean;         // true: Inhalt war schon gleich, nichts geschrieben
  skippedFields: number;      // nur Nicht-Owner: eingeschränkte Felder der Version, die es nicht mehr gibt
};
type LastRestore = {          // Session.lastRestore (nur edit/owner, sonst null)
  sessionVersion: number;     // Version, die die Wiederherstellung erzeugt hat
  at: string; by: UserRef | null; via: Via; app: App;
  version: VersionRef | null; // null, wenn die Version inzwischen gelöscht ist
  commitId: string | null;    // commitId der Wiederherstellung (eigene, verlorene Antwort erkennen)
};
```

#### Änderungen (`ActivityChange`)

Strukturierte Einträge mit `type`, nie Freitext; der Client formuliert sie (de/en). **Werte von
Notizen, Material, Beschreibungen und eigenen Feldern speichert der Server nie**, nur dass sie sich
geändert haben. Titel und Namen sind zum Zeitpunkt festgehalten und auf 80 Zeichen gekürzt
(Steuerzeichen entfernt). `day` (DayRef `{ id, index (ab 1), title | null }`) steht nur, wenn der
Plan damals mehrere Tage hatte. Unbekannte `type`-Werte sollen Clients als „Etwas geändert“ zeigen.

| type | Felder |
|---|---|
| `item.added` / `item.removed` | `itemId, itemType ('block'\|'group'\|'breakout'), title, parentTitle?, day?` (Kinder eines Containers erscheinen einzeln) |
| `item.moved` | `itemId, title, fromParentTitle, toParentTitle, toDay?, toRoom?` (`toRoom` ab 1, bei Blöcken in Breakouts) |
| `item.reordered` | `itemId, title` (nur wirklich verschobene Einträge) |
| `item.title` | `itemId, from, to` |
| `item.duration` / `item.rooms` | `itemId, title, from, to` (Minuten bzw. Anzahl Räume) |
| `item.category` / `item.startTime` | `itemId, title, from, to` (Kategorienamen bzw. `HH:MM`, jeweils oder null) |
| `item.notes`, `item.color`, `item.roomNames`, `item.roomPersons`, `item.other` | `itemId, title` |
| `item.persons` | `itemId, title, added: string[], removed: string[]` (Namen) |
| `item.sameInAllRooms` / `item.durationLocked` | `itemId, title, to: boolean` |
| `item.type` | `itemId, title, to` |
| `item.field` | `itemId, title, field (Name), change ('set'\|'changed'\|'cleared')` |
| `session.title` | `from, to` |
| `session.description` | `day?` |
| `session.date` / `session.startTime` / `session.targetDuration` | `from, to, day?` |
| `session.other` | – (andere Einstellungen, Reihenfolge von Listen) |
| `session.created` / `session.imported` / `session.copied` | – (Art `session`) |
| `day.added` / `day.removed` / `day.moved` | `day` |
| `day.renamed` | `from, to` |
| `category.added` / `.removed` / `.color` | `name` |
| `category.renamed` | `from, to` |
| `category.defaultDuration` | `name, from, to` |
| `person.added` / `.removed` | `name, auto?` (`auto: true`: vom Server bei einem Zugriffs-Ereignis, siehe „Mitwirkende für Konten mit Zugriff“; steht dann im Eintrag des Ereignisses) |
| `person.color` / `.unlinked` | `name` |
| `person.renamed` | `from, to` |
| `person.team` | `name, from, to` (Teamnamen oder null) |
| `person.linked` | `name, account` (Kontoname nur, wenn das Konto Zugriff auf die Session hat, sonst null) |
| `person.merged` | `name, account, from: string[]` – `POST …/persons/link`: die Person `name` steht jetzt für das Konto `account` (wie bei `person.linked` nur mit Zugriff, sonst null); `from` = Namen der Personen, die in ihr aufgegangen sind. Eigener Eintrag, nie zusammengefasst |
| `team.added` / `.removed` / `.color`, `team.renamed` | `name` bzw. `from, to` |
| `field.added` / `.removed` / `.width` / `.visibility` / `.moved` | `name` |
| `field.renamed` | `from, to` |
| `field.type` | `name, to` |
| `builtin.width` | `field ('notes')` |
| `builtin.converted` | `field ('material'), to ('field'\|'notes'), name ('Material')` – nur vom Server selbst (`actor.key = "system"`, Art `session`): die Datenformat-Umstellung hat das Material der Session in das eigene Feld „Material“ bzw. in die Notizen verschoben |
| `layout.wide` | `to: boolean` („Breite Ansicht“) |
| `edit.bulk` | `itemsFrom, itemsTo` (Vergleich zu aufwendig, nur die Zahl der Einträge) |
| `share.added` | `name, permission` (Art `share`) |
| `share.changed` | `name, from, to` |
| `share.removed` | `name` |
| `owner.transferred` | `name` (neue Owner-Person), `reason?: 'user_deleted'` |
| `share.joined` / `share.left` | – (die handelnde Person ist beigetreten bzw. gegangen) |
| `link.public` / `link.agenda` / `link.edit` | `action ('enabled'\|'disabled'\|'renewed')` |
| `live.started` / `live.stopped` | `day?` (Art `live`) |
| `live.step` | `how ('jump'\|'next'\|'previous'), itemId, title` (aus dem Hinweis `event`, siehe „Live-Zustand“) |
| `live.paused` / `live.resumed` | – |
| `live.extended` | `ms` (negativ = verkürzt) |
| `live.autoAdvance` | `to: boolean` |
| `version.created` / `.restored` / `.deleted` / `.kept` | `version: VersionRef` (Art `version`) |
| `version.renamed` | `version, from, to` |

`name` in `share.*`/`owner.transferred` ist der aktuelle Name des Kontos (null, wenn gelöscht).

Alte Einträge aus der Zeit vor Version 14 können noch `item.material`, `builtin.material`
(`to: boolean`), `builtin.width` mit `field: 'material'` und `field.type` mit `to: 'text'`
enthalten; der Server schreibt sie nicht mehr, Clients zeigen sie weiter an („Material“, „Text“).

#### Protokoll: was, wann, zusammengefasst

- Geschrieben wird serverseitig in derselben Transaktion wie die Änderung: Plan-Änderungen
  (`PUT`, `PATCH`, Bearbeiten-Link, MCP `update_session`/`rename_session`/`create_session`) aus dem
  Vergleich gespeicherter ↔ neuer Stand, dazu Freigaben, Links, Beitritt/Verlassen, Übertragen,
  Live-Modus und Versionen. Clients schicken dafür nichts.
- **Zusammenfassen:** Änderungen derselben Person über denselben Weg (Web bzw. dieselbe App)
  derselben Art (`edit`, `share`, `live`) kommen in den offenen Eintrag, solange dessen letzte
  Änderung höchstens 10 Minuten und sein Beginn höchstens 60 Minuten zurückliegt – auch wenn
  andere dazwischen etwas ändern. Zusammengefasst wird die Netto-Wirkung: 10 → 15 → 20 wird
  10 → 20, 10 → 15 → 10 und Hinzufügen + Löschen verschwinden, Rückgängig hebt auf (auch
  Verschieben, Umsortieren und Raumwechsel: steht alles wieder an seinem Platz, bleibt nichts);
  ein Eintrag, der dadurch leer wird, verschwindet. `live.*` wird angehängt. Ein Eintrag behält
  ID und Platz in der Liste.
- **Nie über fremde Änderungen hinweg:** Ändert jemand anderes dieselbe Eigenschaft (z. B. die
  Dauer desselben Blocks) oder dieselbe Reihenfolge, oder fügt etwas hinzu bzw. löscht etwas, das
  der offene Eintrag betrifft (oder umgekehrt), wird dieser Eintrag geschlossen; die nächste
  Änderung steht in einem neuen. Verrechnet wird außerdem nur, was anschließt (das „von“ ist das
  letzte „nach“). So bleibt sichtbar, wer fremde Arbeit zurückgesetzt oder gelöscht hat
  (10 → 15, jemand anderes 15 → 45, dann 45 → 10 sind drei Änderungen). Andere Eigenschaften
  desselben Blocks (Titel hier, Dauer dort) schließen nichts.
- **Versionen:** Festhalten und Wiederherstellen beenden alle offenen Einträge der Session: Was
  danach geändert wird, steht in neuen Einträgen. Umbenennen derselben Version durch dieselbe
  Person kurz hintereinander (Fenster wie oben) ist ein Eintrag (erstes „von“, letztes „nach“;
  zurück zum alten Namen = kein Eintrag), solange niemand anderes dazwischen umbenennt.
- **Schutz vor Fluten:** Legt eine Person in einer Session mehr als 60 Einträge in einer Stunde an
  (z. B. durch Festhalten und Löschen, Verlassen und Beitreten), kommen weitere Änderungen
  unverrechnet in ihren neuesten Eintrag derselben Art aus dieser Stunde.
- Automatische Versionen erscheinen nicht im Protokoll.
- **Schwärzen beim Lesen** (wer nicht Owner ist): Änderungen eines Feldes, das die Person heute
  nicht sehen kann, und Änderungen eines damals eingeschränkten Feldes, das es nicht mehr gibt,
  fallen weg (auch aus `changeCount`); Einträge ohne sichtbare Änderung fallen ganz weg.
- `?actor=` filtert nach `ActivityActor.key` (`system` = Einträge des Servers selbst; ungültig → 400). `limit` 1–100 (Standard 30),
  `before` = Eintrags-ID; weiterlesen mit `nextBefore` (Einträge, die nach dem Schwärzen leer
  sind, überspringt das). Ungültige Werte → 400 `bad_request`.
- Aufbewahrung: Einträge, deren letzte Änderung älter als `SP_ACTIVITY_RETENTION_DAYS` (Standard
  365) ist, werden gelöscht. Mehr als 5000 Einträge je Session: Die Person mit den meisten
  Einträgen (gelöschte Personen zählen zusammen) verliert ihre ältesten – wer flutet, verdrängt nur
  eigene Einträge, nie die anderer mit weniger Einträgen.

#### Versionen

- **Arten:** `manual` (festgehalten), `auto` (täglich), `before_restore` (vor jeder
  Wiederherstellung), `before_ai` (vor der ersten MCP-Änderung `update_session` einer App an der
  Session innerhalb von 60 Minuten, wenn der Stand von der neuesten Version abweicht).
- **Tägliche Version:** Beim ersten inhaltlichen Speichern eines Kalendertags (`SP_TIMEZONE`)
  speichert der Server den Stand **vor** diesem Speichern als `auto` – nur, wenn der Plan Einträge
  hat und sich der Stand von der neuesten Version unterscheidet (Inhalts-Hash ohne
  `workshop.lastModified`). An Tagen ohne Änderung entsteht nichts.
- **Festhalten** (`POST`): speichert den gespeicherten Stand (Clients speichern vorher ausstehende
  Änderungen). Mit `baseVersion` muss er diesem Stand entsprechen, sonst 409 `conflict` mit der
  aktuellen `session`. `name` getrimmt, höchstens 100 Zeichen, ohne Steuerzeichen (sonst 422
  `fields.name`), leer → null (Clients zeigen „Version vom …“). Höchstens 50 festgehaltene
  Versionen → darüber 409 `version_limit` („Diese Session hat bereits 50 festgehaltene Versionen.
  Lösche ältere, um eine neue festzuhalten.“); passt die Version auch nach dem Verdrängen
  automatischer Versionen nicht in den Speicher → 409 `version_quota`.
- **Grenzen:** höchstens 200 Versionen und `SP_VERSIONS_SESSION_QUOTA` (Standard 25 MB,
  komprimiert) je Session. Darüber werden die ältesten automatischen Versionen verdrängt; passt
  eine automatische Version dann noch nicht, entfällt sie (das Speichern gelingt trotzdem);
  `before_restore` wird immer gespeichert.
- **Ausdünnen:** `auto` und `before_ai` älter als 90 Tage: höchstens eine je ISO-Woche (die
  neueste). Festgehaltene und `before_restore` bleiben, bis sie gelöscht werden.
- **Rechte** (`can`): Ansehen, Vergleichen, Festhalten, Wiederherstellen und Behalten (`keep`)
  dürfen alle mit `edit`. Umbenennen (nur `manual`): die Person, die sie festgehalten hat, und die
  Owner-Person; sonst 403. Löschen: Owner-Person jede Version, andere nur Versionen, die sie
  selbst festgehalten haben – nie automatische, auch nicht behaltene; sonst 403 („Automatische
  Versionen kann nur die Eigentümer*in löschen.“).
- **PATCH:** `name` (string \| null) benennt um (nur `manual`, sonst 422 `fields.name`);
  `keep: true` macht eine automatische Version zu `manual` (zählt dann zu den 50, sonst 409
  `version_limit`) und darf im selben Aufruf einen Namen setzen; wer behält, wird nicht
  Ersteller*in (kein Recht zu löschen oder später umzubenennen). Fehlt beides → 422.
- **Vorschau und Vergleich** sind für Nicht-Owner geschwärzt, nach dem strengeren Stand von damals
  und heute: Felder, die die Person in der Version **oder** heute nicht sehen kann, und damals
  eingeschränkte Felder, die es heute nicht mehr gibt, fehlen samt Werten (`hiddenFieldCount` =
  Zahl der entfernten Definitionen). `compare` vergleicht beide geschwärzten Seiten und meldet in
  `restore.allowed`, ob die Person wiederherstellen dürfte.
- **Anhänge:** Eine Version hält die Anhänge fest, die sie erwähnt und die es beim Speichern gab
  (`AttachmentInfo.inVersions`). Das Aufräumen (`gc-attachments`, nebenbei) lässt sie liegen, bis
  die letzte solche Version gelöscht ist (danach gilt die normale Karenzzeit ab
  `unreferenced_since`); sofortiges Löschen → 409 `in_version`. Kontingente zählen sie weiter.
  `GET …/versions/{vid}/attachments/{attachmentId}` liefert die Datei, wenn die Version sie in
  der für die Person geschwärzten Fassung erwähnt (sonst 404), Header wie beim normalen Download.

#### Wiederherstellen

`POST …/versions/{vid}/restore { commitId? }` (ohne `baseVersion`). In einer Transaktion:

1. Session und Version werden gesperrt; der aktuelle Stand ist die Grundlage.
2. Eingehende Daten: für die Owner-Person die Version; für andere die Version ohne die für sie
   (damals oder heute) unsichtbaren Felder, übrige Felder mit dem **heutigen** `visibleTo`.
3. Zusammenführen und Prüfen wie bei einem `PUT` einer Person, die nicht Owner ist: unsichtbare
   Felder und ihre heutigen Werte bleiben unverändert, auch Felder, die die Person nur damals nicht
   sehen konnte; Werte, die damals verborgen waren, kommen nie aus der Version zurück. Würde die
   Version ändern, wer eingeschränkte Felder sieht (z. B. Personen/Teams der Version) → 403
   `visibility_owner_only` mit `reason` und der Meldung „Diese Version kann nur die Eigentümer*in
   wiederherstellen: Sie würde ändern, wer eingeschränkte Felder sieht.“ – nichts wird gespeichert,
   auch keine Version. Mehr als 20 Felder → 422 `field_limit`, zu groß → 413.
4. Gleicht das Ergebnis dem aktuellen Stand → `unchanged: true`, nichts wird geschrieben.
5. Sonst wird der aktuelle Stand als `before_restore` gespeichert (`restoredFrom` = die Version;
   entfällt, wenn er der neuesten Version gleicht und diese automatisch ist – dann ist diese
   `beforeRestore`; eine festgehaltene zählt nicht, weil ihre Ersteller*in sie löschen könnte),
   dann wie ein
   `PUT` geschrieben: `version + 1`, `commitId` gespeichert (auch für `lastRestore.commitId`),
   `updatedBy`, Statistik der Version. Protokoll `version.restored`; offene Einträge werden
   geschlossen; Anhänge der Version gelten wieder als verwendet. Der Live-Zustand bleibt.

„Rückgängig“ einer Wiederherstellung = die `beforeRestore`-Version wiederherstellen (legt selbst
wieder eine `before_restore` an). Andere Planer erkennen eine Wiederherstellung an
`Session.lastRestore` (`sessionVersion` liegt zwischen ihrem alten und neuen Stand); `view`
bekommt `lastRestore: null`.

#### Aufräumen (ohne Cron)

Etwa jeder 50. Schreibzugriff (`PUT`, MCP `update_session`) räumt nebenbei eine kleine Runde auf
(wie bei Anhängen): Aufbewahrung des Protokolls und Ausdünnen einiger Sessions. Vollständig:
`php api/cli.php history-cleanup` (Aufbewahrung, 5000 je Session, Ausdünnen aller Sessions). Mit
`SP_ENV=development` und `SP_DEV_HISTORY_CLEANUP_EVERY_WRITE=1` läuft es bei jedem Schreibzugriff
(nur für Tests).

### Anhänge

Dateien für Felder vom Typ „Datei“. Eine Datei gehört zu genau einer Session; `data` verweist
per `attachmentId` auf sie (beliebig tief, z. B. `items[].fieldValues.<feldId>[]`, auch in
`days`).

| Methode | Pfad | Recht | Beschreibung |
|---|---|---|---|
| GET  | `/api/sessions/{id}/attachments` | view | `{ attachments: AttachmentInfo[], usage: { sessionBytes, ownerBytes }, limits }` |
| POST | `/api/sessions/{id}/attachments` | edit | `multipart/form-data`, Feld `file` → 201 `{ attachment: AttachmentRef }` |
| GET  | `/api/sessions/{id}/attachments/{attachmentId}` | view | Datei |
| DELETE | `/api/sessions/{id}/attachments/{attachmentId}` | edit | Unbenutzten Anhang sofort löschen → `{ ok: true }` |
| GET  | `/api/public/{token}/attachments/{attachmentId}` | – | Datei (öffentlicher Lese-Link) |

Der normale Weg: Wer einen Anhang aus `data` entfernt und speichert, gibt ihn frei (siehe
Aufräumen); so funktionieren Rückgängig und Konfliktkopien. `DELETE` ist nur für unbenutzte
Anhänge (`referenced: false`) gedacht, etwa um Platz im Kontingent zu schaffen: Die Owner-Person
darf jeden unbenutzten Anhang löschen, Personen mit `edit` nur eigene Uploads, die `data` nie
erwähnt hat (sonst 403 `forbidden`). Erwähnt `data` den Anhang (auch nach erneuter Prüfung der
gespeicherten Daten) → 409 `in_use`; hält ihn eine gespeicherte Version fest (`inVersions`) → 409
`in_version` („Der Anhang gehört zu einer gespeicherten Version und bleibt erhalten, solange es
diese Version gibt.“); unbekannt → 404. Die Datei wird gelöscht, sobald nichts mehr auf sie
verweist.

- **Upload:** genau eine Datei im Feld `file` (sonst 422 `fields.file`), Anmeldung und
  `X-CSRF-Token` wie bei allen schreibenden Endpunkten. Größer als `limits.attachmentMaxBytes`,
  über PHPs `upload_max_filesize` oder Body über `post_max_size` → 413 `payload_too_large` mit
  `fields.file`. Uploads deaktiviert (`attachmentMaxBytes` 0) → 422 `fields.file`.
- **Erlaubte Typen** (Endung und Inhalt müssen passen; geprüft wird per `finfo`, nie der vom
  Browser gemeldete Typ; gespeichert und ausgeliefert wird der kanonische Typ):
  `pdf`, `png`, `jpg`/`jpeg`, `gif`, `webp`, `txt`/`csv`/`md` (als `text/plain`), `docx`, `xlsx`,
  `pptx`, `odt`, `ods`, `odp`, `doc`, `xls`, `ppt`, `zip`. Office-/ZIP-Formate müssen mit der
  passenden ZIP- bzw. OLE-Signatur beginnen. Alles andere (u. a. HTML, SVG, XML, JavaScript,
  PHP, ausführbare Dateien, Dateien ohne Endung, leere Dateien, Text mit HTML-/PHP-Inhalt) → 422
  `fields.file`. Die Meldung steht auch in `message`.
- **Dateiname:** letzter Pfadteil, gültiges UTF-8, ohne Steuer- und Formatzeichen (auch keine
  Bidi-Overrides), Leerraum zusammengefasst, ohne Punkte/Leerzeichen am Rand, höchstens 200 Byte
  (Endung bleibt erhalten); leer → `Datei.<endung>`. `%22` (so kodieren Browser `"`) wird zu `"`.
- **Frische Uploads** gelten als unbenutzt (`referenced: false`), bis ein Speichern sie in
  `data` erwähnt.
- **Liste:** sortiert nach `createdAt`. Die Owner-Person sieht alle Anhänge der Session, Personen
  mit `edit` die verwendeten und ihre eigenen unbenutzten Uploads, Personen mit `view` nur
  verwendete.
  `usage.sessionBytes` = Summe aller Anhänge der Session, `usage.ownerBytes` = Speicher aller
  Sessions der Owner-Person (gleiche Dateien einmal) – nur für die Owner-Person, sonst `null`
  (die deduplizierte Summe verriete anderen, ob eine Datei in einer privaten Session liegt).
  `limits` = `{ attachmentMaxBytes, sessionQuotaBytes, ownerQuotaBytes, maxAttachmentsPerSession,
  maxAttachmentsPerOwner }` (Quoten 0 = unbegrenzt).
- **Download:** `owner` erhält jeden noch vorhandenen Anhang (auch frisch hochgeladene und nicht
  mehr verwendete), `edit` verwendete und eigene unbenutzte Uploads, `view` und der öffentliche
  Link nur verwendete. Unbenutzte Anhänge anderer bleiben für `edit` gesperrt, damit Dateien, die
  die Owner-Person aus dem Plan entfernt hat (etwa mit einem eingeschränkten Feld), in der
  Karenzzeit nicht an alle Bearbeitenden gehen. Sonst, bei ungültiger ID oder ungültigem
  Link → 404. Dateien, die nur eingeschränkte Felder erwähnen, die die Person nicht lesen darf,
  sind für sie 404 und fehlen in ihrer Liste (siehe „Sichtbarkeit eigener Felder“). Header:

  ```
  Content-Type: <mime>            (text/plain; charset=utf-8 für Text)
  Content-Length: <Bytes>
  Content-Disposition: attachment; filename="<ASCII-Ersatz>"; filename*=UTF-8''<Name>
  X-Content-Type-Options: nosniff
  Content-Security-Policy: default-src 'none'; sandbox; frame-ancestors 'none'
  Cross-Origin-Resource-Policy: same-origin
  Cache-Control: private, no-cache
  Expires: Thu, 01 Jan 1970 00:00:00 GMT
  ETag: "<sha256 des Inhalts>"
  ```
  `If-None-Match` mit passendem ETag → 304 ohne Body. `HEAD` liefert die Header ohne Body.
  Unter Apache ergänzt `public/.htaccess` eine zweite (SPA-)CSP; Browser wenden beide an, die
  Sandbox bleibt also wirksam. `Expires` verhindert, dass `mod_expires` (z. B. für `image/png`)
  eine lange Cache-Dauer ergänzt.
- **Kontingente** (zählen auch noch nicht aufgeräumte, unbenutzte Anhänge): höchstens 500
  Anhänge je Session, höchstens 10.000 Anhang-Einträge über alle Sessions einer Owner-Person
  (Kopien zählen einzeln, auch wenn sie keinen Speicher kosten), `SP_ATTACHMENT_SESSION_QUOTA` je
  Session (Summe), `SP_ATTACHMENT_USER_QUOTA` je Owner-Person über alle eigenen Sessions (Uploads
  von Personen mit `edit` zählen bei der Owner-Person). Gleiche Dateien zählen beim
  Owner-Kontingent einmal; bei Uploads anderer Personen nur, wenn die Datei schon in derselben
  Session liegt. Überschreitung → 422 `fields.file`; vorher werden abgelaufene Anhänge
  aufgeräumt. Kopien (`duplicate`, `attachmentsFrom`) und Übertragungen (`transfer`) prüfen die
  Kontingente der neuen Owner-Person genauso; eine Übertragung scheitert nur an dem, was sie
  hinzufügt (422 `fields.userId`).
- **Verweisabgleich:** Mit jedem `PUT` (in derselben Transaktion: Daten und Verweise ändern sich
  nur gemeinsam) setzt der Server `unreferenced_since` für Anhänge, die `data` nicht mehr
  erwähnt, und löscht es für erwähnte (Kopien beim Anlegen/Duplizieren gelten sofort als
  verwendet). Erkannt werden Schlüssel `"attachmentId"` mit einer 16-stelligen ID als
  String-Wert, beliebig tief; derselbe Text innerhalb eines Strings zählt nicht.
- **Aufräumen:** Anhänge, die `data` einmal erwähnt hat und die länger als
  `SP_ATTACHMENT_GRACE_HOURS` (Standard 168 h) unbenutzt sind, werden gelöscht. Uploads, die `data`
  nie erwähnt hat, haben eine eigene Karenzzeit: so lang wie `SP_ATTACHMENT_GRACE_HOURS`, aber
  mindestens 1 h (bis zum ersten Speichern verschwindet nichts) und höchstens 24 h. Gelöscht wird
  gelegentlich nebenbei beim Speichern (je PUT mit Wahrscheinlichkeit 1/50, höchstens 200) und mit
  `php api/cli.php gc-attachments` (alle; `--full` entfernt zusätzlich Dateien ohne Verweis und
  verwaiste temporäre Dateien älter als 1 h, z. B. nach Abstürzen). Vor dem Löschen prüft der
  Server die gespeicherten Daten erneut: Erwähnen sie den Anhang doch, gilt er wieder als
  verwendet. Dateien werden gelöscht, sobald keine Zeile mehr auf sie verweist.
- **Rechte entzogen:** Verliert eine Person das Bearbeitungsrecht (Freigabe entfernt, auf `view`
  gesetzt oder Session selbst verlassen), werden ihre Uploads in dieser Session, die `data` nie
  erwähnt hat, sofort gelöscht.

### Live-Zustand

Geteilter Zustand des Live-Modus (z. B. aktueller Block, Verlängerungen, Pause). Getrennt von
`data`: Live-Änderungen ändern weder `version` noch `updatedAt`/`updatedBy` der Session, erzeugen
keine Plan-Konflikte und erscheinen nicht in der Liste.

| Methode | Pfad | Recht | Beschreibung |
|---|---|---|---|
| GET | `/api/sessions/{id}/live` | view | `{ live: LiveEnvelope, serverTime }` |
| PUT | `/api/sessions/{id}/live` | edit | `{ state: object \| null, baseVersion, event? }` → `{ live, serverTime }` oder 409 |
| GET | `/api/public/{token}/live` | – | `{ live: { version, updatedAt, state }, serverTime }` |
| GET | `/api/agenda/{token}/live` | – | wie `/api/public/{token}/live`, für den Ablauf-Link |

- `state` behandelt der Server als undurchsichtiges JSON-Objekt (oder `null`); er prüft nur die
  Form, die Größe (≤ 8 KB als JSON, sonst 413; Body ≤ 16 KB) und die Verschachtelung (höchstens
  32 Ebenen aus Objekten/Listen, sonst 422 `fields.state`). Fehlt `state` oder ist es kein
  Objekt/null → 422 `fields.state`; `baseVersion` keine ganze Zahl ≥ 0 → 422 `fields.baseVersion`.
- Optimistisch versioniert wie Sessions: `baseVersion` ist die Version, auf der die Änderung
  beruht (0 = noch kein Zustand). Passt sie nicht →
  `409 { error: "conflict", message, live: LiveEnvelope, serverTime }`. Von gleichzeitigen
  Schreibvorgängen mit derselben `baseVersion` gewinnt genau einer. Auch `state: null` erhöht die
  Version.
- `live` und `serverTime` stehen zusätzlich in `GET /api/sessions/{id}/version`, in jeder
  Session-Detail-Antwort, in `GET /api/public/{token}` (`session.live`, `session.serverTime`)
  und in `GET /api/public/{token}/version` (ebenso unter `/api/agenda/{token}`) – ein Poll deckt
  Plan und Live-Zustand ab.
- `duplicate` übernimmt den Live-Zustand nicht; `transfer` behält ihn; Löschen der Session
  löscht ihn.
- Aktivitätsprotokoll (siehe „Verlauf und Versionen“): Start und Stopp leitet der Server aus dem
  alten und neuen Zustand ab (neue `runId` ohne `endedAt` bzw. `endedAt` gesetzt/`state: null`).
  Weitere Aktionen protokolliert er nur mit dem optionalen Hinweis
  `event: { type, itemId?, ms?, value? }`, `type` ∈ `jump`, `next`, `previous`, `pause`, `resume`,
  `extend`, `setAutoAdvance`; `itemId` (≤ 64 Zeichen) = Block, bei dem es weitergeht, `ms` ganze
  Zahl ±24 h (`extend`), `value` Boolean (`setAutoAdvance`). Anderes → 422 `fields.event`
  („event ist ungültig.“). Der Titel des Blocks kommt aus dem aktuellen Plan. Live-Einträge einer
  Person werden innerhalb von 10 Minuten zusammengefasst (angehängt).

### Freigaben (nur Owner)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET    | `/api/sessions/{id}/shares` | `{ shares: [{ user: {id,name,email,avatarUrl}, permission, createdAt }], publicToken, agendaToken, editToken }` |
| PUT    | `/api/sessions/{id}/shares/{userId}` | `{ permission: "view"\|"edit" }` → `{ shares… }` (wie GET); eine neue Freigabe setzt das Konto zu den Mitwirkenden (Version + 1) |
| DELETE | `/api/sessions/{id}/shares/{userId}` | Freigabe entziehen → wie GET; die nirgends eingeplante Person des Kontos fällt weg |
| DELETE | `/api/sessions/{id}/shares/me` | **Jede geteilte Person:** Session aus der eigenen Liste entfernen |
| POST   | `/api/sessions/{id}/public-link` | `{ enabled }` → `{ publicToken }` (bei `true` immer neues Token, alter Link wird ungültig; bei `false` null) |
| POST   | `/api/sessions/{id}/agenda-link` | `{ enabled }` → `{ agendaToken }` (gleiche Logik; Ablauf-Link, siehe unten) |
| POST   | `/api/sessions/{id}/edit-link` | `{ enabled }` → `{ editToken }` (gleiche Logik) |

Freigaben an sich selbst oder an den Owner → 422. Inaktive Personen → 422.

- Nicht existierende Person → 422 `fields.userId`; ungültige `permission` → 422
  `fields.permission`; ungültiges `enabled` (kein Boolean) → 422 `fields.enabled`.
- `PUT` auf eine bestehende Freigabe ändert nur `permission`. `DELETE` einer nicht vorhandenen
  Freigabe ist kein Fehler (Antwort wie GET).
- `DELETE …/shares/me` → `{ ok: true }`; für den Owner → 422 (löschen oder übertragen).
- Freigabe entziehen und `DELETE …/shares/me` löschen auch Favorit und Archiv der Person für diese
  Session (siehe „Favoriten und Archiv“).
- Eine neue Freigabe, ein Beitritt ohne vorherige Freigabe, eine entzogene Freigabe und
  `DELETE …/shares/me` gleichen die Mitwirkenden ab und können so die **Version der Session
  erhöhen** (nur `data.persons` ändert sich; siehe „Mitwirkende für Konten mit Zugriff“).
- Die drei Links sind voneinander unabhängig: eigenes Token, eigenes An/Aus und Neu-Erzeugen.
- Personen mit `view`/`edit` erhalten für Owner-Endpunkte 403, Personen ohne Zugriff 404.

### Öffentlich & Beitritt

| Methode | Pfad | Auth | Beschreibung |
|---|---|---|---|
| GET  | `/api/public/{token}` | – | `{ session: { title, data, version, updatedAt, live, serverTime } }` – nur lesen |
| GET  | `/api/public/{token}/version` | – | `{ version, updatedAt, live, serverTime }` |
| GET  | `/api/public/{token}/live` | – | `{ live, serverTime }` (siehe „Live-Zustand“) |
| GET  | `/api/public/{token}/attachments/{attachmentId}` | – | Datei (siehe „Anhänge“) |
| GET  | `/api/agenda/{token}` | – | Ablauf-Link: `{ session: { title, data, version, updatedAt, live, serverTime } }`, `data` nur der Ablauf (siehe unten) |
| GET  | `/api/agenda/{token}/version` | – | `{ version, updatedAt, live, serverTime }` |
| GET  | `/api/agenda/{token}/live` | – | `{ live, serverTime }` |
| POST | `/api/join/{token}` | Login | Bearbeiten-per-Link einlösen: legt `edit`-Freigabe an (Owner: nichts), → `{ sessionId }`; höchstens 30 je Person und Minute (sonst 429); ohne vorherige Freigabe kommt die Person zu den Mitwirkenden |

Ungültige, deaktivierte oder ersetzte Tokens → 404. Öffentliches `live` enthält kein
`updatedBy`. Öffentliches `data` enthält kein `persons[].userId`, keine Personen mit Konto, die
nirgends eingeplant und in keinem Team sind, und keine eingeschränkten
Felder (`fields[].visibleTo`, samt ihren Werten), sonst ist es unverändert. Über den Lese-Link sind auch alle Anhänge abrufbar, die `data` gerade verwendet. Eine bestehende `view`-Freigabe wird beim
Beitritt zu `edit`. Bereits eingelöste Freigaben bleiben bestehen, wenn der Link später
deaktiviert oder neu erzeugt wird. Umgekehrt kann eine Person, deren Freigabe entzogen wurde,
über einen noch aktiven Bearbeiten-Link sofort wieder beitreten – zum dauerhaften Ausschluss den
Link zusätzlich neu erzeugen oder deaktivieren (das Frontend sollte darauf hinweisen).

#### Ablauf-Link

Ein eigener Lese-Link (`sessions.agenda_token`, an/aus/neu wie der öffentliche Link per
`POST /api/sessions/{id}/agenda-link`), der ohne Anmeldung **nur den Ablauf** zeigt: Titel der
Blöcke, Uhrzeit, Dauer und Kategorie. Das Frontend zeigt ihn unter `/a/<agendaToken>` als
kompakte Liste. Die Antworten haben dieselbe Form wie unter `/api/public/{token}`; `live` ohne
`updatedBy`. Der Schutz liegt allein beim Server:

- `data` baut `session_agenda_data()` (`api/_lib/agenda.php`) als **Allowlist** neu auf. Übrig
  bleiben: `version`; `workshop` mit `title`, `date`, `startTime` und `description: ""`;
  `blockTypes` nur der verwendeten Kategorien (`id`, `name`, `color`, gespeicherte Reihenfolge);
  `persons: []`; `items` und – bei mehr als einem Tag – `days` (`days[0]`: `id`, `title`;
  weitere Tage: `id`, `title`, `date`, `startTime`, `items`).
- Je Eintrag (rekursiv über `children`, höchstens 32 Ebenen): `id`, `type`, `title`,
  `blockTypeId`, `duration`, `notes: ""` sowie, wenn vorhanden und vom richtigen
  Typ, `durationLocked`, `parallel`, `sameInAllBreakouts`, `lanes`, `laneIndex`, `fixedStartTime`
  und bei Breakouts `laneNames` (Schlüssel 0–99). Gruppen und Breakouts verlieren Titel,
  Kategorie und Farbe (der Ablauf zeigt sie nicht; ihre Struktur bleibt für die Uhrzeiten).
- Nie enthalten: Notizen, eigene Felder (`fields`, `fieldValues`, auch Links und
  Dateien), Mitwirkende und Teams (`persons`, `teams`, `personIds`, `lanePersons`,
  `persons[].userId`), Beschreibungen, Zielzeiten (`targetDuration`), `lastModified`,
  `builtinFields`, `layout` („Breite Ansicht“) und **jeder andere oder künftige Schlüssel**. Neue Schlüssel kommen nur dazu,
  wenn sie berechnete Uhrzeiten oder Live-Schritte ändern.
- Die Ausgabe ist gültig nach `public/data/sessionplan.schema.json`.
- Das Token öffnet nur `/api/agenda/{token}*`: `/api/public/*` (auch Anhänge),
  `attachmentsFrom.publicToken` und `/api/join/{token}` antworten darauf mit 404 bzw. 422. Es
  gibt keinen Anhang-Endpunkt für den Ablauf-Link. Ungültige, deaktivierte oder ersetzte Tokens
  → 404 „Dieser Link ist ungültig oder wurde deaktiviert.“
- `duplicate` übernimmt den Link nicht, `transfer` behält ihn, Löschen der Session beendet ihn.
- Jede Plan-Änderung erhöht `version` – auch eine reine Notiz-Änderung, die im Ablauf nichts
  ändert; Clients laden dann neu.

### Administration (nur Rolle `admin`)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET    | `/api/admin/users` | `{ users: User[] }` inkl. `sessionCount` und `passkeyCount` |
| POST   | `/api/admin/users` | `{ name, email, role, password }` → 201 `{ user }` |
| PATCH  | `/api/admin/users/{id}` | `{ name?, email?, role?, isActive? }` → `{ user }` |
| DELETE | `/api/admin/users/{id}` | Sessions der Person gehen an die ausführende Admin-Person über |
| POST   | `/api/admin/users/{id}/reset-link` | optional `{ sendEmail?: boolean }` → `{ token, expiresAt, mail?: MailResult }` (gültig 7 Tage, ersetzt ältere; `mail` nur mit `sendEmail`) |
| DELETE | `/api/admin/users/{id}/passkeys` | Alle Passkeys der Person entfernen → `{ ok: true, deleted: <Anzahl> }` |
| DELETE | `/api/admin/users/{id}/avatar` | Profilbild der Person entfernen → `{ user }` (siehe „Profilbilder“) |
| GET    | `/api/admin/invites` | `{ invites: [{ id, email, role, createdAt, expiresAt, usedAt, createdBy: UserRef, usedBy: UserRef, mail: InviteMailInfo \| null }] }` |
| POST   | `/api/admin/invites` | `{ email?, role, expiresInDays? (1–90, Std. 14), sendEmail?: boolean }` → 201 `{ invite, token, mail?: MailResult }` |
| POST   | `/api/admin/invites/{id}/send` | Einladung erneut per E-Mail senden (neuer Token) → `{ invite, token: string \| null, mail: MailResult }` |
| DELETE | `/api/admin/invites/{id}` | Einladung widerrufen |
| GET    | `/api/admin/settings` | `{ registration, branding }` |
| PUT    | `/api/admin/settings` | `{ registration?, branding? }` → `{ registration, branding }` |
| GET    | `/api/admin/mail` | SMTP-Einstellungen (ohne Passwort), Status, letzte Testmail, letzte E-Mails → `MailSettingsResponse` |
| PUT    | `/api/admin/mail` | `{ smtp: { …geänderte Felder, password? } }` → `MailSettingsResponse` |
| POST   | `/api/admin/mail/test` | `{ to? }` (Standard: eigene E-Mail) → `{ result: MailResult, transcript: string[] }` |

Schutzregeln: Die eigene Person kann sich nicht löschen, deaktivieren oder die Admin-Rolle
entziehen. Es muss immer mindestens eine aktive Admin-Person geben.

- Verstöße gegen die Schutzregeln → 422 (`fields.role` bzw. `fields.isActive`; beim Löschen bzw.
  bei der letzten aktiven Admin-Person ohne `fields`). Die Prüfungen laufen unter einem Lock.
- Nicht-Admins erhalten für alle `/api/admin/*`-Pfade 403 `forbidden`. Admins haben **keinen**
  automatischen Zugriff auf Sessions anderer Personen.
- `isActive: false` beendet sofort alle Logins der Person und löscht ihre offenen Reset-Links
  (sie werden bei einer Reaktivierung nicht wieder gültig). Vergebene E-Mail → 422 `fields.email`.
- Deaktivieren, Reaktivieren und Löschen gleichen in allen Sessions des Kontos die Mitwirkenden ab
  (nach dem Speichern, je Session; siehe „Mitwirkende für Konten mit Zugriff“).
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
  `branding.logoDataUrl`, `branding.loginMessage`, `branding.fontFamily`.

Branding: `appName` 1–60 Zeichen; `accentColor` `#rrggbb` oder null; `logoDataUrl` null oder
`data:image/(png|jpeg|webp|svg+xml);base64,…` ≤ 256 KB; `loginMessage` ≤ 1000 Zeichen;
`fontFamily` `"archivo"|"ptsans"|"system"` oder `null` (= eingebaute Standardschrift Archivo).
`fontFamily` ist die Standardschrift der Organisation: Sie gilt für alle, die in ihren
Einstellungen (`prefs.design.fontFamily`) keine eigene Schrift gewählt haben, auch auf der
Anmeldeseite (Reihenfolge: Person → Branding → Archivo, wie bei `accentColor`). Andere Werte
→ 422 `fields["branding.fontFamily"]`; unbekannte gespeicherte Werte werden als `null` gelesen.
Wie das übrige Branding ist sie öffentlich (`GET /api/auth/state`).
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
`/register?invite=<token>`, `/reset/<token>`, `/p/<publicToken>`, `/a/<agendaToken>`, `/join/<editToken>`.
Für E-Mails baut der Server die Links mit denselben Pfaden aus `SP_PUBLIC_URL` (nie aus dem
`Host`-Header in Produktion); ohne `SP_PUBLIC_URL` lassen sich Einladungen und Passwort-Links
nicht per E-Mail senden (Testmails schon).

### E-Mail-Versand (SMTP)

Admins können Einladungen und Links zum Zurücksetzen des Passworts direkt per E-Mail senden,
sobald ein Mailserver eingerichtet ist (Einstellungen → „E-Mail-Versand“, `/settings/mail`).
Die Einladung bzw. der Link entsteht immer – scheitert der Versand, bleibt er kopierbar.
Server-Code: `api/_lib/smtp.php` (Client), `mail.php` (Einstellungen, Status, MIME, Versand,
Protokoll), `mail_templates.php` (deutsche Texte), `secrets.php` (Verschlüsselung).

**Einstellungen** (`app_settings` Schlüssel `smtp`, nie in `GET /api/auth/state`):

```ts
type SmtpEncryption = 'starttls' | 'tls' | 'none';
interface SmtpSettings {          // Antwortform – nie mit Passwort
  enabled: boolean; host: string; port: number; encryption: SmtpEncryption;
  username: string; passwordSet: boolean;
  fromAddress: string; fromName: string; replyTo: string | null;
}
type MailProblemCode = 'disabled_by_server' | 'not_configured' | 'not_enabled' | 'incomplete'
  | 'password_missing' | 'password_unreadable' | 'secret_unavailable' | 'openssl_missing'
  | 'env_invalid' | 'public_url_missing';
interface MailStatus { ready: boolean; linksAvailable: boolean; problems: { code: MailProblemCode; message: string }[] }
type MailErrorCode = 'config' | 'invalid_recipient' | 'dns' | 'refused' | 'timeout' | 'unreachable'
  | 'tls_certificate' | 'tls_mismatch' | 'starttls_unsupported' | 'auth_failed' | 'auth_unsupported'
  | 'auth_plaintext' | 'sender_rejected' | 'recipient_rejected' | 'message_rejected' | 'temporary'
  | 'not_smtp' | 'protocol' | 'connection_lost';
type MailResult =
  | { status: 'sent'; to: string; at: string; messageId: string; reply: string }
  | { status: 'failed'; to: string; at: string;
      error: { code: MailErrorCode; stage: string; message: string; smtpCode: number | null } };
interface MailLogEntry { id: number; kind: 'invite' | 'reset' | 'test'; recipient: string;
  status: 'sent' | 'failed'; error: string | null; createdAt: string; createdBy: UserRef | null }
interface MailSettingsResponse {
  smtp: SmtpSettings; source: 'settings' | 'environment';
  updatedAt: string | null; updatedBy: UserRef | null; status: MailStatus;
  lastTest: { at: string; ok: boolean; message: string } | null;   // neueste Testmail
  recent: MailLogEntry[];                                           // neueste 20
}
interface InviteMailInfo { sentAt: string | null; sentCount: number; lastStatus: 'sent' | 'failed';
  lastAttemptAt: string; lastError: string | null }
```

`PUT /api/admin/mail` ändert nur die übergebenen Felder von `smtp`; Feldfehler → 422 mit
`fields["smtp.<feld>"]`:
- `host`: Servername (DNS-Name), IPv4 oder IPv6 ohne Klammern; kein Schema, Port oder Pfad;
  link-lokale Adressen sind gesperrt; wird kleingeschrieben. `port`: Zahl 1–65535 (kein String).
  `encryption`: `starttls` (Port 587, nie Rückfall auf Klartext), `tls` (implizit, Port 465)
  oder `none`. `username` ≤ 254 Zeichen, leer = keine Anmeldung. `fromAddress`/`replyTo`:
  gültige Adresse aus druckbarem ASCII (keine Umlaute), `replyTo` `null`/leer = keine.
  `fromName` ≤ 100 Zeichen, leer = `branding.appName`. `enabled: true` braucht `host` und
  `fromAddress` (sonst `smtp.enabled`). `encryption: none` mit Benutzername nur für
  `localhost`, `127.0.0.1`, `::1` (sonst `smtp.encryption`).
- **Passwort, nur schreibbar:** fehlt `password`, bleibt das gespeicherte; `null` oder `""`
  löscht es; ein String (≤ 512 Zeichen, ohne NUL) wird mit AES-256-GCM verschlüsselt gespeichert
  (`passwordEnc` = `v1.<kid>.<base64url(nonce‖tag‖ciphertext)>`, AAD
  `sessionplan:smtp.password`). Antworten enthalten nur `passwordSet`. Ohne Schlüssel → 409
  `mail_secret_unavailable`; Klartext wird nie gespeichert.
- **Bindung:** Ändert der Request `host`, `port`, `encryption` oder `username` ohne `password`,
  löscht der Server das gespeicherte Passwort (Problem `password_missing`). So kann eine
  gestohlene Admin-Sitzung das Passwort nicht an einen fremden Server schicken lassen.
- **Schlüssel:** `SP_SECRET_KEY` (≥ 32 Zeichen, per HKDF abgeleitet) oder sonst die beim ersten
  Speichern angelegte Datei `SP_DATA_DIR/secret.key` (`0600`). Entschlüsselt wird per `kid` mit
  jedem verfügbaren Schlüssel. Fehlt der Schlüssel (z. B. Backup ohne `secret.key`), meldet der
  Status `password_unreadable` – dann das Passwort neu eingeben. Schützt gegen Datenbank-Backups
  ohne Schlüssel, nicht gegen eine vollständige Übernahme des Servers.
- **Umgebung:** Ist `SP_SMTP_HOST` gesetzt, kommt die ganze Konfiguration aus `SP_SMTP_*`
  (`source: "environment"`, PUT → 409 `mail_locked`, ungültige Werte → Problem `env_invalid`).
  `SP_MAIL_ENABLED=0` schaltet den Versand hart ab (Problem `disabled_by_server`, PUT 409
  `mail_locked`, Senden 409 `mail_unavailable`).

**Status:** `ready` = kein blockierendes Problem (Testmails möglich). `public_url_missing` (keine
`SP_PUBLIC_URL`) macht nur `linksAvailable` falsch; Einladungen und Passwort-Links brauchen
`ready && linksAvailable`. Sonst → 409 `mail_unavailable` mit `problem` (Code) und der Meldung
des ersten Problems.

**Testmail** `POST /api/admin/mail/test` `{ to? }` (Standard: eigene Adresse): nutzt die
gespeicherten Einstellungen und antwortet auch bei einem Fehlschlag mit **200**
`{ result, transcript }`; `transcript` ist das bereinigte SMTP-Gespräch (Anmeldedaten als `***`,
Antworten, die kein SMTP sind, werden nie wiedergegeben). Ungültige oder nicht-ASCII-Adresse →
422 `fields.to`; nicht bereit → 409 `mail_unavailable`.

**Einladungen:** `POST /api/admin/invites` mit `sendEmail: true` braucht `email` (sonst 422
`fields.email`; Adressen mit Umlauten ebenso) und einen bereiten Versand mit Links (409
`mail_unavailable`); bei 422/409/429 wird **nichts** angelegt. Die Einladung entsteht vor dem
Versand; `mail` enthält das Ergebnis, `invite.mail` den Versandstatus aus `mail_log`.
`POST /api/admin/invites/{id}/send` sendet erneut und **erzeugt dabei einen neuen Token** (nur der
Hash ist gespeichert): Erfolg → `token` ist der neue, der alte Link gilt nicht mehr; Fehlschlag →
`token: null`, der bisherige Link bleibt gültig (der Tausch wird zurückgenommen). 404 unbekannt;
409 `conflict` „Die Einladung ist nicht mehr offen.“ (angenommen oder abgelaufen), „Für diese
E-Mail-Adresse gibt es inzwischen ein Konto.“ oder bei gleichzeitigem Senden; 422 ohne
E-Mail-Adresse; 409 `mail_unavailable`; 429. Während des Versands (≤ `SP_SMTP_TIMEOUT`)
funktioniert der alte Link schon nicht mehr.

**Passwort-Link:** `POST /api/admin/users/{id}/reset-link` mit `{ sendEmail: true }` sendet den
neuen Link an die Person (deaktiviert → 409 `conflict` „Das Konto ist deaktiviert.“, Umlaute in
der Adresse → 422, nicht bereit → 409 `mail_unavailable`). Der Link entsteht auch, wenn der
Versand scheitert. Ein leerer Body bleibt gültig (nur Link, wie bisher).

**Limits** (429 `rate_limited` mit `Retry-After`, vor dem Anlegen/Rotieren und vor dem
Verbinden gezählt): 30 E-Mails je Admin und 5 je Empfänger*in in 15 Minuten, Testmails 10 je
Admin in 15 Minuten, dazu `SP_MAIL_DAILY_LIMIT` (Standard 200) je 24 Stunden für die Instanz.

**Versand:** synchron im Request, nie in einer DB-Transaktion, Gesamtfrist `SP_SMTP_TIMEOUT`
(Standard 30 s; das Frontend wartet 45 s). Die Frist ist eine feste Wanduhr-Frist: Der Client liest
und schreibt nicht blockierend und prüft sie nach jedem empfangenen bzw. gesendeten Stück, auch im
TLS-Handshake – ein Server, der Byte für Byte tröpfelt, hält einen PHP-Prozess nicht länger fest.
Daten, die nach der Antwort `220` auf `STARTTLS` noch unverschlüsselt kommen, brechen ab
(`protocol`). Zertifikate werden immer geprüft (eigene CA über
`SP_SMTP_CA_FILE`), Anmeldung nur über TLS (außer localhost), AUTH PLAIN oder LOGIN. Nachrichten:
`multipart/alternative` (Text + HTML, UTF-8, quoted-printable), Betreff und Namen nach RFC 2047,
`Message-ID` mit dem Host von `SP_PUBLIC_URL`, `Auto-Submitted: auto-generated`; Kopfzeilenwerte
werden auf Steuerzeichen geprüft. Texte deutsch, mit App-Name und Akzentfarbe aus dem Branding,
Datumsangaben in `SP_TIMEZONE`.

**Protokoll** `mail_log`: Art, Empfänger*in, Ergebnis, Fehlercode/-stufe/-meldung, Server-Antwort,
Message-ID, auslösende Person – nie Zugangsdaten. Einträge älter als 90 Tage werden bei jedem
Versand gelöscht. Fehler landen zusätzlich (ohne Zugangsdaten) im PHP-Fehlerprotokoll.

## Konfiguration (Umgebung oder `.env`)

| Variable | Standard | Zweck |
|---|---|---|
| `SP_DB_DSN` | `sqlite:<SP_DATA_DIR>/sessionplan.sqlite` | PDO-DSN, z. B. `mysql:host=127.0.0.1;port=3306;dbname=sessionplan;charset=utf8mb4` |
| `SP_DB_USER` / `SP_DB_PASSWORD` | leer | Zugangsdaten für MySQL |
| `SP_DATA_DIR` | `<Verzeichnis über dem Webroot>/sessionplan-data` | Ablage für SQLite und Anhänge (`blobs/`), außerhalb des Webroots; wird mit `0700` angelegt. Relative Pfade gelten relativ zum Verzeichnis, das `api/` enthält |
| `SP_SETUP_TOKEN` | leer | Schützt die Ersteinrichtung |
| `SP_ENV` | `production` | `development` liefert ausführlichere Fehler |
| `SP_TRUSTED_PROXY_HEADER` | leer | Hinter einem Reverse-Proxy Pflicht: Header, an den der Proxy die Client-IP anhängt bzw. in den er sie schreibt (z. B. `X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP`) |
| `SP_TRUSTED_PROXY_HOPS` | `1` | Anzahl eigener Proxys (1–10), die an diesen Header anhängen; der Eintrag an dieser Position von rechts gilt |
| `SP_PASSWORD_COST` | leer | bcrypt-Kosten 10–15; leer = PHP-Standard. Bestehende Hashes werden beim nächsten Login angepasst |
| `SP_MAX_SESSIONS_PER_USER` | `1000` | Höchstzahl eigener Sessions je Person, `0` = unbegrenzt |
| `SP_FORCE_SECURE_COOKIE` | leer | `1` erzwingt `Secure`/`__Host-` auch hinter TLS-terminierendem Proxy |
| `SP_PUBLIC_URL` | leer | Öffentliche Basis-URL der App, z. B. `https://sessionplan.example.org` (Schema + Host + ggf. Port, ohne Pfad; ein `/` am Ende wird entfernt; `http` nur für `localhost`, `127.0.0.1`, `[::1]`). Pflicht für Passkeys (Origin, RP-ID) und MCP/OAuth. Ungültig → beides aus, Hinweis im Fehlerprotokoll. Leer: in `SP_ENV=development` aus Schema und `Host` abgeleitet, in Produktion aus (der `Host`-Header wird dort nie verwendet) |
| `SP_WEBAUTHN_RP_ID` | Host von `SP_PUBLIC_URL` | Nur wenn Passkeys für mehrere Subdomains gelten sollen: der Host selbst oder eine übergeordnete Domain davon (mit Punkt, keine IP). Passt sie nicht → Passkeys aus. Achtung: Ein späterer Wechsel macht vorhandene Passkeys unbrauchbar |
| `SP_PASSKEYS` | `1` | `0` schaltet Passkeys ab (gespeicherte Passkeys bleiben verwaltbar) |
| `SP_MCP_ENABLED` | `1` | `0` schaltet die KI-Verbindung ab: MCP, OAuth und persönliche Zugriffstoken (Endpunkte 404, `auth/state.mcp.enabled` = `false`). Braucht außerdem eine gültige `SP_PUBLIC_URL` (Issuer = `SP_PUBLIC_URL`, Ressource = `SP_PUBLIC_URL/api/mcp`; ein Wechsel macht alle Tokens ungültig) |
| `SP_OAUTH_DCR` | `1` | `0` schaltet die dynamische Client-Registrierung (`/api/oauth/register`) ab; Clients brauchen dann CIMD |
| `SP_OAUTH_CIMD` | `1` | `0` schaltet Client-ID-Metadatendokumente ab (braucht sonst ext-curl) |
| `SP_OAUTH_CIMD_HOSTS` | leer | Kommagetrennte Liste erlaubter Hosts für CIMD-Client-IDs, z. B. `claude.ai,chatgpt.com`; leer = jeder öffentliche Host |
| `SP_MCP_ALLOWED_ORIGINS` | leer | Zusätzlich erlaubte `Origin`-Header für `/api/mcp` (kommagetrennt), z. B. `http://localhost:6274` für den MCP Inspector. Immer erlaubt: der eigene Origin, `https://claude.ai`, `https://claude.com`, `https://chatgpt.com` |
| `SP_OAUTH_DEV_INSECURE_CIMD` | leer | Nur mit `SP_ENV=development`: `1` erlaubt CIMD-URLs `http://127.0.0.1:<port>/…` (Tests) |
| `SP_ATTACHMENT_MAX_BYTES` | `10M` | Höchstgröße je Anhang in Byte (Suffixe `K`/`M`/`G` erlaubt), `0` = Uploads aus. Wirksam ist das Minimum aus diesem Wert, PHPs `upload_max_filesize` und `post_max_size` − 64 KB (`limits.attachmentMaxBytes`); ohne PHP-Erweiterung `fileinfo` oder mit `file_uploads = Off` sind Uploads aus |
| `SP_ATTACHMENT_SESSION_QUOTA` | `100M` | Summe aller Anhänge einer Session, `0` = unbegrenzt |
| `SP_ATTACHMENT_USER_QUOTA` | `500M` | Speicher für Anhänge je Owner-Person (gleiche Dateien einmal gezählt), `0` = unbegrenzt |
| `SP_MAIL_ENABLED` | `1` | `0` schaltet den E-Mail-Versand hart ab (siehe „E-Mail-Versand (SMTP)“) |
| `SP_SMTP_HOST` | leer | Gesetzt = SMTP-Konfiguration komplett aus der Umgebung (in der Oberfläche nur lesbar); dazu `SP_SMTP_PORT` (Standard nach Verschlüsselung 587/465/25), `SP_SMTP_ENCRYPTION` (`starttls`\|`tls`\|`none`, Standard `tls` bei Port 465, sonst `starttls`), `SP_SMTP_USERNAME`, `SP_SMTP_PASSWORD` oder `SP_SMTP_PASSWORD_FILE` (Docker-Secret), `SP_SMTP_FROM` (Pflicht), `SP_SMTP_FROM_NAME`, `SP_SMTP_REPLY_TO` |
| `SP_SMTP_CA_FILE` | leer | PEM-Datei mit vertrauenswürdigen Zertifikaten statt der System-CAs (eigene CA oder selbst signiertes Server-Zertifikat); die Prüfung lässt sich nicht abschalten |
| `SP_SMTP_TIMEOUT` | `30` | Gesamtfrist je E-Mail in Sekunden (2–120); Verbindungsaufbau höchstens 10 s, jede Antwort höchstens 20 s |
| `SP_MAIL_DAILY_LIMIT` | `200` | Höchstzahl E-Mails je 24 Stunden für die ganze Instanz, `0` = unbegrenzt |
| `SP_SECRET_KEY` | leer | Schlüssel (≥ 32 Zeichen, z. B. `openssl rand -base64 48`) für gespeicherte Geheimnisse (SMTP-Passwort). Leer = Datei `SP_DATA_DIR/secret.key`, die beim ersten Speichern angelegt wird. Empfohlen in Docker/Dokploy, damit ein Volume- oder Datenbank-Backup das Passwort nicht preisgibt |
| `SP_TIMEZONE` | `Europe/Berlin` | Zeitzone für Datumsangaben in E-Mails und für den Kalendertag der täglichen automatischen Version (Verlauf) und die Wochen beim Ausdünnen |
| `SP_ATTACHMENT_GRACE_HOURS` | `168` | Stunden (auch mit Nachkommastellen), die ein nicht mehr verwendeter Anhang erhalten bleibt (Rückgängig, Konfliktkopien), bevor das Aufräumen ihn löscht. Nie verwendete Uploads: derselbe Wert, aber mindestens 1 und höchstens 24 Stunden. Anhänge, die eine gespeicherte Version festhält, bleiben, solange es sie gibt |
| `SP_VERSIONS_SESSION_QUOTA` | `25M` | Speicher für gespeicherte Versionen je Session (komprimiert; Suffixe `K`/`M`/`G`), `0` = unbegrenzt. Darüber werden die ältesten automatischen Versionen verdrängt (siehe „Verlauf und Versionen“) |
| `SP_ACTIVITY_RETENTION_DAYS` | `365` | Tage, die Einträge des Aktivitätsprotokolls aufbewahrt werden (mindestens 30), `0` = unbegrenzt; dazu höchstens 5000 Einträge je Session |

**Produktion.** Mindestens `SP_SETUP_TOKEN` und `SP_PUBLIC_URL` (genau die Adresse, unter der die
App an der Wurzel der Domain erreichbar ist) setzen, hinter einem TLS-terminierenden Reverse Proxy
(z. B. Dokploy mit Traefik) außerdem `SP_FORCE_SECURE_COOKIE=1` und
`SP_TRUSTED_PROXY_HEADER=X-Forwarded-For`. Ohne `SP_PUBLIC_URL` laufen Konten, Sessions und
Freigaben normal, aber Passkeys und die KI-Verbindung sind aus (`auth/state`: `enabled: false`),
und E-Mails können keine Links enthalten (keine Einladungen und Passwort-Links per E-Mail;
Testmails gehen). Viele Hosting-Anbieter sperren ausgehende Mail-Ports (25, oft auch 465/587):
nach dem Deployment `php api/cli.php mail-test --to=…` ausführen (siehe „E-Mail-Versand (SMTP)“).

Nur für Apache (`public/.htaccess`, nicht die API): Die Seite leitet HTTP auf HTTPS um, außer
bei `localhost`, bei `X-Forwarded-Proto: https` (TLS-terminierender Proxy) oder wenn die
Server-Umgebung `SP_ALLOW_HTTP=1` setzt; über HTTPS wird `Strict-Transport-Security` gesendet.
`/.well-known/oauth-protected-resource[/…]`, `/.well-known/oauth-authorization-server` und
`/.well-known/openid-configuration` leitet `public/.htaccess` an die API (in der Entwicklung
`api/dev-router.php` bzw. der Vite-Proxy). Damit PHP unter mod_php den `Authorization`-Header
sieht, setzen `public/.htaccess` und `api/.htaccess` `CGIPassAuth On` (Apache ≥ 2.4.13) und
reichen ihn zusätzlich per `RewriteRule … [E=HTTP_AUTHORIZATION:…]` weiter; die API liest ihn aus
`HTTP_AUTHORIZATION`, `REDIRECT_HTTP_AUTHORIZATION` oder `getallheaders()`.

`.env` wird gesucht: ein Verzeichnis über dem Webroot, dann `api/.env`.
„Webroot“ ist das Verzeichnis, das `api/` enthält (deployt z. B. `public_html`, lokal die
Repo-Wurzel). Die erste gefundene Datei wird geladen; echte Umgebungsvariablen haben Vorrang.

Betrieb über die Kommandozeile (nur CLI, nicht per Web erreichbar):
`php api/cli.php create-admin --email=… --name=… [--password=…]`,
`php api/cli.php reset-password --email=… [--password=…]` (beendet alle Logins, offenen
Reset-Links, KI-Verbindungen und Zugriffstoken der Person), `php api/cli.php migrate`,
`php api/cli.php gc-attachments [--full]` (abgelaufene Anhänge löschen; `--full` gleicht
zusätzlich `blobs/` mit der Datenbank ab), `php api/cli.php history-cleanup` (Verlauf aufräumen:
Aufbewahrung des Aktivitätsprotokolls, höchstens 5000 Einträge je Session, automatische Versionen
älter als 90 Tage ausdünnen; läuft sonst nebenbei, ein Cron ist nicht nötig),
`php api/cli.php mcp-revoke --email=…` (alle
KI-Verbindungen und Zugriffstoken einer Person widerrufen), `php api/cli.php mcp-cleanup`
(abgelaufene Codes und Tokens, ungenutzte Verbindungen und Clients, alte Audit-Einträge löschen),
`php api/cli.php mail-test --to=…` (Testmail mit der wirksamen SMTP-Konfiguration samt Protokoll;
Exit-Code 1 bei Fehlschlag – prüft z. B. aus dem Container, ob ein Mail-Port gesperrt ist).

PHP-Einstellungen für Uploads (Dockerfile, `api/.user.ini` für PHP-FPM/Shared Hosting,
`npm run dev:api`): `upload_max_filesize = 12M`, `post_max_size = 16M`, `max_file_uploads = 5`,
`max_input_time = 300`. `post_max_size` muss auch Session-Bodies (2 MB + 64 KB) abdecken. Ein
vorgeschalteter nginx braucht `client_max_body_size` ≥ 16m; Apache (`LimitRequestBody`, Standard
1 GiB) und Traefik begrenzen nicht.
