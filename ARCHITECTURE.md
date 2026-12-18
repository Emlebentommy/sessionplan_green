# Architektur

Sessionplan besteht aus einer Single-Page-App (React, Vite, PWA) und einer JSON-API in PHP.
Beide laufen auf demselben Origin: Die SPA liegt in der Webroot, die API unter `/api/`.
Personen melden sich mit einem Konto an (Passwort, zusätzlich optional Passkeys); Sessions,
Freigaben, Einstellungen, die Bibliothek und der geteilte Live-Zustand liegen in der Datenbank
des Servers, Anhänge und Profilbilder als Dateien im Datenverzeichnis. KI-Assistenten greifen
über das Model Context Protocol (`POST /api/mcp`, OAuth 2.1 oder persönliche Zugriffstoken) auf
Sessions zu.

- API-Vertrag (Pfade, Statuscodes, JSON-Formen, Datenmodell): [`docs/API.md`](./docs/API.md)
- Aufbau, Konfiguration, Deployment und Backups der API: [`api/README.md`](./api/README.md)

## Verzeichnisse

```
sessionplan/
├── api/                  # PHP-API (Front-Controller index.php, _lib/, cli.php, dev-router.php)
├── docs/API.md           # API-Vertrag
├── public/               # Statische Dateien, werden unverändert nach dist/ kopiert
│   ├── .htaccess         # Apache: SPA-Fallback, /api/ und /.well-known/oauth-* → api/index.php,
│   │                     # Authorization-Header an PHP, HTTPS, Sicherheits-Header
│   ├── assets/           # Schriften (Archivo, PT Sans) mit Lizenzen, Töne, ui-theme.css, pre-paint.js
│   ├── data/             # Standard-Bibliothek (de/en) und JSON-Schema des Plans (prüft MCP-Schreibzugriffe)
│   ├── locales/{de,en}/  # i18next-Namespaces
│   └── pwa/              # Icons
├── scripts/e2e-smoke.cjs # End-to-End-Smoke-Test (Playwright)
├── src/
│   ├── App.tsx           # Provider und Routen
│   ├── components/
│   │   ├── ai/           # „Mit KI verbinden (MCP)“: Dialog, Anleitungen je KI-App
│   │   ├── atoms/        # Kleine Bausteine (Eingaben, Marke, Sprachumschalter, UserAvatar …)
│   │   ├── auth/         # RequireAuth, Formularfelder und Layout der Anmeldeseiten
│   │   ├── dashboard/    # Sessions-Übersicht: Liste, Werkzeugleiste, Favoriten/Archiv, Dialoge, Datenhooks
│   │   ├── layout/       # AppShell (Kopfleiste für Übersicht/Einstellungen), Header, Footer
│   │   ├── primitives/   # shadcn/ui-Komponenten (Radix)
│   │   ├── sections/     # Größere Bereiche (Fehlerseite für Links, Tastenkürzel-Dialog)
│   │   ├── settings/     # Einstellungs-Tabs inkl. admin/ (Profilbild, Passkeys, KI & MCP …); PreferencesSync
│   │   ├── share/        # Teile des Teilen-Dialogs (Personen, Links, Übertragen)
│   │   └── states/       # Planer (WorkshopPlanner), Lade- und Fehlerzustände
│   ├── contexts/         # AuthContext, LocaleContext, LibraryContext
│   ├── hooks/            # Planer-, Sync-, Teilen- und UI-Hooks, Passkey-Autofill
│   ├── lib/
│   │   ├── api/          # Typisierter API-Client und eine Datei je Endpunktgruppe
│   │   ├── webauthn.ts   # Passkeys: Umwandlung der WebAuthn-Optionen, Zeremonien, Fehler
│   │   ├── theme/        # Akzentfarben, Design anwenden, Branding, Gruppen-/Breakout-Farben
│   │   └── …             # Planer-Logik, Snapshot-Links, Zeitberechnung, Export, Routen
│   ├── modules/          # Bereiche des Planers
│   │   ├── agenda/       # Ablauf-Link (`/a/:token`): kompakte Ablauf-Liste, Laden/Polling, Modell
│   │   ├── planner/      # Kopfzeile, Tage, Live-Modus (Leiste, Countdown, Präsentation),
│   │   │                 # Banner, Teilen-Dialog, Kontexte (Teams, Felder, Live, Nur-Lesen)
│   │   ├── tools/        # Werkzeugleiste und ihre Panels: Hinzufügen (add/), Mitwirkende
│   │   │                 # (people/), Session einrichten (setup/); Docks, Dialog, Zustände
│   │   └── timeline/     # Zeitleiste und ihre Bedienelemente; fields/ = Feldwerte und Feldzeile
│   ├── pages/            # Eine Datei je Route (per lazy import geladen)
│   ├── test/             # Vitest (jsdom) inkl. Fake-API
│   └── types/            # Datentypen des Plans
├── tests/
│   ├── api/              # Integrationstests der API (`npm run test:api`), inkl. MCP-SDK-Clients,
│   │                     # WebAuthn-Testvektoren und Upgrade-Test der Migrationen
│   └── e2e/router.php    # Router für `php -S` im End-to-End-Test
├── index.html            # Einstieg; lädt public/assets/pre-paint.js vor dem ersten Rendern
└── vite.config.ts        # Vite, Dev-Proxy /api/ und /.well-known/oauth-*, PWA, Spiegelung von api/ nach dist/api/
```

## Routen

| Route | Zugriff | Inhalt |
|---|---|---|
| `/login`, `/register?invite=…`, `/setup`, `/reset/:token` | öffentlich | Anmeldung, Registrierung (Einladung oder offen), Ersteinrichtung, neues Passwort |
| `/p/:token` | öffentlich | Öffentlicher Lese-Link: Planer nur lesend, Live-Modus möglich |
| `/a/:token` | öffentlich | Ablauf-Link: kompakte Liste der Blöcke mit Uhrzeit, Dauer und Kategorie (`AgendaView`), folgt dem Live-Modus |
| `/snapshot#data=…` | öffentlich | Snapshot mit eingebettetem Plan, nur lesend, „In meine Sessions übernehmen“ |
| `/` | angemeldet | Sessions-Übersicht (Favoriten oben, Filter „Archiv“) |
| `/s/:sessionId` | angemeldet | Planer (Vollbild mit Werkzeugleiste und Panels) |
| `/s/:sessionId/versions/:versionId` | angemeldet (Bearbeitungsrecht, sonst 403/404 der API) | Vorschau einer gespeicherten Version: Planer nur lesend mit Hinweis „Vorschau.“, ohne Live-Modus |
| `/settings/:tab?` | angemeldet | Einstellungen: `profile` (inkl. Profilbild und Passkeys), `design`, `planner`, `library`, `ai` (nur wenn MCP an ist); für Admins `users`, `invites`, `registration`, `branding`, `mail` (E-Mail-Versand) |
| `/join/:token` | angemeldet | Bearbeiten-per-Link einlösen, weiter zu `/s/:id` |
| `/oauth/authorize?…` | angemeldet | Freigabeseite der KI-Verbindung (OAuth-`authorization_endpoint`), ohne AppShell |

`App.tsx` definiert die Routen mit `createBrowserRouter`; jede Seite wird per `lazyPage` erst bei
Bedarf geladen. `RequireAuth` ist eine Layout-Route: Sie zeigt beim Start einen Ladebildschirm,
leitet ohne Konto auf `/setup` und ohne Anmeldung auf `/login?next=<pfad>` um (bei
`/oauth/authorize` samt unverändertem Query-String). `AppShell` ist die
Kopfleiste von Übersicht, Einstellungen und Beitritt; der Planer hat sein eigenes Layout. Alte
Snapshot-Links (`/#data=…`) leitet `RootLayout` auf `/snapshot` um. Es gibt kein Sprachpräfix
in URLs.

Provider-Reihenfolge: `AuthProvider` → `LocaleProvider` → `PreferencesSync` / Tooltip / Toasts →
Router. `LibraryProvider` sitzt innerhalb von `RequireAuth`.

## Anmeldung und API-Client

- `src/lib/api/client.ts` – `apiFetch()` ruft `/api…` mit `credentials: 'same-origin'` auf,
  sendet immer `X-Requested-With: sessionplan` und bei schreibenden Anfragen `X-CSRF-Token`.
  Fehler werden zu `ApiError { status, code, message, fields, retryAfterMs }`; ohne Antwort
  (offline, Timeout, Netzwerk) mit `status 0`. Ein 401 außerhalb von `/auth/` meldet die
  abgelaufene Anmeldung an den `AuthContext`.
- `src/lib/api/{auth,me,users,sessions,shares,publicLinks,admin,attachments,live,passkeys,mcp,avatar}.ts`
  – eine dünne, typisierte Funktion je Endpunkt; Typen in `types.ts`. Uploads (`FormData`) sendet
  `apiFetch` ohne JSON-Content-Type und mit längerem Timeout.
- `AuthContext` lädt beim Start einmal `GET /api/auth/state` (Person, CSRF-Token, Branding,
  Registrierung, `setupRequired`, persönliche Einstellungen, `limits.attachmentMaxBytes` –
  `0` = Uploads aus –, `passkeys.enabled`, `mcp.enabled`) und stellt `login`,
  `loginWithPasskey`, `logout`, `register`, `setup`, `resetPassword` bereit.

### Passkeys

Passkeys sind eine zusätzliche Anmeldemethode; das Passwort bleibt. Der Server
(`api/_lib/webauthn.php`, `passkeys.php`) prüft WebAuthn selbst (ES256, RS256, Ed25519;
`attestation: none`, Benutzerprüfung Pflicht, auffindbare Schlüssel) und ist nur aktiv, wenn
`SP_PUBLIC_URL` gilt – daraus folgen Relying-Party-ID und erlaubter Origin (in
`SP_ENV=development` aus dem `Host`; IP-Adressen gehen nicht, lokal also `localhost`).

- `src/lib/webauthn.ts` wandelt die JSON-Optionen des Servers in die Browser-Formate und zurück,
  startet die Zeremonien und ordnet Browserfehler ein; dazu die Signal-API (bekannte
  Passkeys, geänderter Name), soweit der Browser sie kennt.
- `LoginPage`: Ist Passkey-Autofill (Conditional Mediation) verfügbar, startet
  `usePasskeyAutofill` im Hintergrund eine Anfrage (`autocomplete="username webauthn"` am
  E-Mail-Feld) und erneuert sie alle 8 Minuten; der Knopf „Mit Passkey anmelden“ bricht sie ab
  und fragt ausdrücklich. Ein Passwort-Login bricht sie ebenfalls ab.
- `PasskeySettings` (Profil): Liste (synchronisiert / nur ein Gerät), hinzufügen (frische
  Anmeldung < 10 min oder aktuelles Passwort), umbenennen, entfernen. Admins sehen die Zahl je
  Person und können alle Passkeys eines Kontos entfernen.

## Datenmodell (Kurzfassung)

Die vollständige Beschreibung steht in [`docs/API.md`](./docs/API.md#datenmodell).

- **Personen** (`users`) mit Rolle `admin` oder `user`, persönlichen Einstellungen (`prefs`),
  einer Bibliothek (`user_library`) und optional einem Profilbild (`avatar_sha256`, Datei unter
  `SP_DATA_DIR/blobs/`). Anmeldungen sind Cookies mit serverseitigem Token. **Passkeys**
  (`passkeys`: öffentlicher Schlüssel, Zähler, Flags) und einmalige Challenges
  (`webauthn_challenges`, nur als Hash) gehören zu einer Person.
- **KI-Verbindungen**: `oauth_clients` (per Metadatendokument/CIMD oder Registrierung/DCR
  bekannte Apps), `mcp_grants` (eine OAuth-Verbindung oder ein persönliches Zugriffstoken einer
  Person), `mcp_tokens` (nur SHA-256-Hashes), `oauth_codes` und `mcp_audit` (Werkzeugaufrufe ohne
  Inhalte).
- **Sessions** gehören einer Person. `data` ist der Plan als JSON (`WorkshopData`, siehe
  unten), dazu Titel, Kennzahlen für die Übersicht, `version` (optimistisches Speichern) und
  `commitId` (Kennung des letzten Schreibvorgangs).
- **Freigaben**: `session_shares` mit `view` oder `edit`; `public_token` (öffentlicher Lese-Link),
  `agenda_token` (Ablauf-Link, zeigt nur den Ablauf) und `edit_token` (Bearbeiten per Link) je
  Session.
- **Favoriten und Archiv** (`session_user_prefs`): pro Person und Session `favorite_at` und
  `archived_at`; ändern nichts an der Session (keine neue Version) und gelten nur für die
  Übersicht dieser Person.
- **Anhänge** (`attachments`) gehören zu einer Session: Name, MIME-Typ, Größe und der SHA-256 der
  Datei, die inhaltsadressiert unter `SP_DATA_DIR/blobs/` liegt (gleicher Inhalt nur einmal).
  Der Plan verweist über `AttachmentRef` darauf; der Server gleicht die Verweise nach jedem
  Speichern ab (in derselben Transaktion) und löscht nicht mehr verwendete Anhänge nach einer
  Karenzzeit (Standard 7 Tage; nie verwendete Uploads nach höchstens 24 Stunden).
  Personen mit Leserecht und der öffentliche Lese-Link erreichen nur Anhänge, die der Plan
  verwendet.
- **Live-Zustand** (`session_live`): ein `LiveRunState` je Session mit eigener `version`, getrennt
  vom Plan – Live-Aktionen ändern weder `data` noch dessen `version`. Der Server behandelt den
  Zustand als undurchsichtiges JSON (höchstens 8 KB).
- **Verlauf** (Migration 13): `session_versions` (gespeicherte Stände als komprimierter BLOB:
  festgehalten, täglich automatisch, vor einer Wiederherstellung, vor KI-Änderungen),
  `session_version_attachments` (Anhänge, die eine Version vor dem Aufräumen schützt) und
  `session_activity` (strukturiertes Aktivitätsprotokoll, nie Feldwerte); siehe „Verlauf:
  Aktivität und Versionen“.
- **Administration**: Einladungen, Reset-Links, `app_settings` mit `registration` und `branding`
  (inkl. Standardschrift `fontFamily`) sowie `smtp` (E-Mail-Versand; Passwort nur verschlüsselt
  über `api/_lib/secrets.php`, nie öffentlich). Einladungen und Reset-Links lassen sich per
  E-Mail senden (`api/_lib/smtp.php`, `mail.php`, Protokoll in `mail_log`, Migration 11).
- **Migrationen** (`api/_lib/migrations.php`): 1–5 Grundschema bis Live-Zustand, 6 Passkeys,
  7 MCP/OAuth, 8 Profilbilder, 9 Ablauf-Link (`sessions.agenda_token`), 10 Favoriten und Archiv
  (`session_user_prefs`), 11 E-Mail-Protokoll (`mail_log`), 12 Werte eingeschränkter Felder
  entfernter Einträge für Rückgängig (`sessions.removed_hidden_values`), 13 Verlauf (Versionen,
  Aktivität, `sessions.auto_version_day`, `sessions.last_restore`), 14 Datenformat-Umstellung
  aller Sessions (kein Schema; ein `'php'`-Schritt, unter SQLite vorher Sicherung per
  `VACUUM INTO`, siehe „Datenformat-Umstellung“); sie laufen beim ersten Request
  nach einem Update von selbst (`tests/api/migrations.test.ts` prüft das Upgrade einer
  Datenbank auf Stand 5, 12 und 13).

### Der Plan (`WorkshopData`)

- **Metadaten** – Titel, Beschreibung, Startzeit, Datum
- **Einträge** – geordnete Liste aus `block` (Titel, Dauer, Notizen, eigene Felder, Moderation),
  `group` (aufklappbarer Container) und `breakout` (parallele Räume mit eigenen Spuren);
  Gruppen und Breakouts haben optional eine eigene Farbe (`color`, Kontrast über
  `src/lib/theme/containerColor.ts`)
- **Blocktypen** (Name, Farbe; neue Pläne bekommen `DEFAULT_BLOCK_TYPES`: Antrag, Wahl,
  Abstimmung, Einbringung, Gegenrede, Pause, Inszenierung, Anweisung – der Server legt Sessions
  ohne `data` mit denselben Kategorien an, `SP_DEFAULT_BLOCK_TYPES`), **Personen** (Initialen,
  Farbe, optional ein Team über `teamId`) und optional **Teams** (`teams`: Name, Farbe)
- **Standarddauer einer Kategorie** (`blockTypes[].defaultDuration`, ganze Minuten 1–1440,
  ohne = 15): neue Blöcke dieser Kategorie (Klick, Ziffern-Kürzel, Ziehen aus
  „Hinzufügen“ – alle über `createBlockOfType`) starten damit; Bibliotheksbausteine und
  Vorlagen behalten ihre Dauern. Wechselt ein Block die Kategorie und hat noch die Standarddauer
  der alten, folgt die Dauer der neuen (`changeBlockTypeUpdate`, ein Undo-Schritt). Bestehende
  Blöcke ändert eine neue Standarddauer nie. Gelesen wird nur über `getDefaultDuration`
  (`src/lib/workshopUtils.ts`), die ungültige Werte ignoriert.
- **Kategorie-Auswahl** (nur Client): Beide Auswahlen – das Kategorie-Menü auf der Blockkarte
  (`BlockTypeSelector`, Einfachauswahl `menuitemradio`) und das Feld im Detail-Dialog/-Drawer
  (`BlockCategorySelect`) – zeigen die Farbe jeder Kategorie als Streifen am linken Rand der
  Option, wie die Karte selbst (`CategoryStripe`, `.category-stripe`/`.category-option`, Breite
  `--category-stripe-width` wie `.block-type-indicator`); der Dialog zeigt ihn auch im Auslöser.
  „Keine Kategorie“ steht als letzte Option nach einem Trenner und setzt `blockTypeId: null`.
  Eine gelöschte Kategorie, deren ID noch am Block hängt, gilt überall als „keine“
  (`findBlockType`); dieselbe Wahl noch einmal schreibt nichts (kein Undo-Schritt). Gruppen und
  Breakouts haben keine Kategorie, sondern ihre eigene Farbe.
- **Mitwirkende mit Konto** (`persons[].userId`): Eine Person kann für ein Konto mit Zugriff
  auf die Session stehen (Owner oder Freigabe). Der Plan speichert nur die ID; Name, Bild und
  Zugriff kommen zur Laufzeit aus `GET /api/sessions/{id}/members` (`useSessionMembers`,
  `PlanMembersContext` in `src/modules/planner/planMembers.ts`, nur für gespeicherte Sessions).
  Seit Welle 6 legt der Server diese Personen selbst an (nächster Punkt); der Block-Dialog und
  die „+“-Auswahl bieten nur noch Konten ohne verknüpfte Person an (z. B. nachdem jemand die
  Person gelöscht hat) – „Mit Zugriff auf diese Session“, auch „nur lesen“ – und legen beim
  Auswählen eine verknüpfte Person an (Name des
  Kontos, Farbe `avatarColor(id)`); höchstens eine Person je Konto (`addPerson` gibt sonst die
  vorhandene zurück). Das Bild erscheint nur, solange das Konto Mitglied ist
  (`personDisplay` in `src/lib/people.ts`, Tooltip „Name (Konto: …)“), sonst Initialen. Der
  öffentliche Link (Server), Snapshot-Links (`withoutAccountLinks` in `buildSnapshotUrl`) und
  der JSON-Import enthalten `userId` nie. Die Feld-Sichtbarkeit baut auf dieser Verknüpfung auf.
  „Verknüpfung lösen“ (Zeilenmenü und Personenformular in „Mitwirkende“) gibt es nur, solange
  das Konto **keinen** Zugriff (mehr) hat – dann räumt es auf; mit Zugriff (auch „nur lesen“)
  bleibt die Verknüpfung, „Kontonamen übernehmen“ bleibt möglich. Vor dem Laden der Mitglieder
  wird nichts angeboten (`personDisplay(…, members.loaded).inactive` in `PeoplePanel` und
  `PersonView`, `src/modules/tools/people/`). Das ist eine Regel der Oberfläche: Mutation, Server und MCP lassen das
  Lösen weiter zu (es schränkt nur ein).
- **Konten mit Zugriff als Mitwirkende** (Server, `api/_lib/member_persons.php`, Welle 6): Der
  Server legt bei jedem Zugriffs-Ereignis selbst eine verknüpfte Person an – neue Session auf
  jedem Weg (die Owner-Person), neue Freigabe, Beitritt über den Bearbeiten-Link, Übertragen an
  jemanden ohne Zugriff, Reaktivieren eines Kontos – und entfernt sie beim Zugriffsverlust
  (Freigabe entzogen, Verlassen, Konto deaktiviert oder gelöscht), aber nur, wenn sie nirgends
  erwähnt ist (`personIds`, `lanePersons`, `visibleTo.personIds`) und in keinem Team ist; sonst
  bleibt sie (im Client „Inaktiv“) und steht bei erneutem Zugriff wieder für das Konto. Nie über
  den Namen, nie doppelt; eine gelöschte Person bleibt gelöscht bis zum nächsten Zugriffsgewinn.
  Diese Schreibvorgänge ändern nur `data.persons` (Anhängen am Ende, Entfernen) plus `version`
  (ohne `updatedAt`, ohne `commitId`) in der Transaktion des Ereignisses, mit automatischer
  Tagesversion und `person.added`/`person.removed` mit `auto: true` im Protokolleintrag des
  Ereignisses – so übernehmen offene Planer sie ohne Konfliktmeldung (`src/lib/planRebase.ts`,
  Strategie „nur Personen“). Wer eingeschränkte Felder liest, ändert sich dadurch nie. Der
  öffentliche Link lässt nirgends eingeplante Personen mit Konto weg. Neue Sessions (auch Kopien,
  Vorlagen, MCP) behalten von anderen Konten nur eingeplante Personen; Vorlagen der Bibliothek
  speichert das Frontend ohne fremde Verknüpfungen (`templateWithoutAccounts`). Zusammenlegen einer Person
  ohne Konto mit einem Konto: `POST /api/sessions/{id}/persons/link` (Owner und Bearbeitende;
  wer nicht Eigentümer\*in ist, nur ohne Änderung daran, wer eingeschränkte Felder liest – sonst
  403 `visibility_owner_only`); die reine Operation `session_data_link_person()` und ihr
  TypeScript-Spiegel teilen die Fixtures unter `tests/api/fixtures/person-link/`.
- **Inaktive Personen und Zusammenlegen im Client** (Welle 6): `src/lib/personAccounts.ts`
  spiegelt `member_persons.php` (Anlegen, Aufräumen, Zusammenlegen, Leser eingeschränkter
  Felder, öffentlicher/Snapshot-Strip) und liefert die Vorschau (`linkPreview`,
  `memberPersonStatus`, `accountCandidates`). Eine Person mit Konto ohne Zugriff ist
  **inaktiv** (`personDisplay(…, membersLoaded).inactive`, erst nach dem Laden der Mitglieder):
  grau (`.person-avatar--inactive`, `.person-name--inactive`) mit Abzeichen „Inaktiv“ und
  Tooltip/Vorlesetext „Inaktiv – kein Zugriff mehr“ (`InactivePersonBadge`) in „Mitwirkende“,
  auf Karten, in den Zuordnungs-Pickern, im Ziehen und in der Präsentation; sie bleibt
  zuordenbar, löschbar und lösbar. Zusammenlegen: `MergePersonForm`
  (`src/components/share/`) ist von beiden Seiten nutzbar – im Teilen-Dialog ist das Konto
  fest (`MemberPersonStatus` je Konto: Hinweis bei gleichem Namen, „Hinzufügen“,
  „Zusammenlegen …“; Owner in der Personenliste, Bearbeitende in „Bei den Mitwirkenden“), im
  Zeilenmenü von „Mitwirkende“ ist die Person fest (Ansicht `MergeView` im Panel). Wer nicht Owner ist,
  sieht vorab, wenn der Server ablehnen würde (`readersChanged` mit `hiddenFieldAudiences`, deren
  aufgenommene Personen wie auf dem Server auf die bleibende zeigen); jede Ablehnung erscheint im
  Formular. Ein Konto ist nie vorausgewählt (Namen wählen die Konten selbst); die Owner-Person
  sieht die E-Mail-Adressen (`GET …/members` liefert sie nur ihr). Im Planer läuft es über
  `useWorkshop().linkPersonToAccount` (`replacePlanOnServer`: erst speichern, dann schreiben,
  Antwort übernehmen) als **ein** Undo-Schritt mit Toast „Rückgängig“ – außer für
  Nicht-Eigentümer\*innen, wenn ein für sie unsichtbares Feld eine aufgenommene Person nennt (dann
  ohne Undo und mit geleertem Verlauf: Rückgängig nähme dem Konto still das Lesen); auf der Übersicht ruft der
  Dialog den Endpunkt selbst und zeigt die Antwort. Nach Freigabe hinzufügen/entziehen und
  Übertragen fragt der Planer sofort nach (`onSessionDataChanged` → `pollNow`), die Übersicht
  lädt ihre Kopie neu; ändert sich die Menge der verknüpften Konten im Plan, lädt der Planer
  die Mitglieder neu.
- **Ganzes Team als Team-Pill**: Sind alle Mitglieder eines Teams mit mindestens zwei
  Mitgliedern zugeordnet, zeigen Karten eine Blase in der Teamfarbe mit Namen und Bildern
  (`segmentAssignedPersons`, `TeamPill`); abgeleitet, nicht gespeichert. Wie viele Bilder zu
  sehen sind, entscheiden CSS-Container-Queries auf `.item-header` (Name allein unter 20rem,
  zwei Bilder unter 32rem, sonst vier; „+n“ für mehr). Im Nur-Lesen-Modus ist die Pill ein
  Button mit Mitgliederliste (Popover); Dialog (umrandete Teamzeile) und Präsentation
  („Technik (Anna, Ben)“) zeigen dasselbe. Jeder `ItemHeader` muss seine Breite von außen
  bekommen (`flex-1 min-w-0`), sonst bricht `container-type: inline-size` das Layout.
- **Plus-Knopf auf Karten** (`AssignPersonsButton` + `AssignPersonsPopover` in
  `src/modules/timeline/`): ein runder „+“ im `assign`-Slot von `ItemHeader` – fest je
  Kopfvariante: im Personen-Slot vor den Avataren, also direkt rechts der Kategorie (Blöcke,
  verschachtelte Blöcke, Gruppen-Titelkarte, Breakout-Kopf; in „Alle Räume gleich“ rechts vom
  Titel), auch in schmalen Raum-Karten (`stacked`: Titelzeile vor den Avataren; dort teilt sich
  der Titel die Zeile nur mit „+“ und Avataren, die Zeitzeile behält ihren Platz). Der Platz
  bleibt reserviert, der Knopf blendet nur bei Hover/Fokus der Karte (`group/item`) ein; auf
  Touch-Geräten (`hover: none`) immer sichtbar, mit 40 × 44 px Trefferfläche über `::before`
  (Optionen der Auswahl und die Reiter des Verlaufs auf Touch ebenfalls 44 px hoch).
  `useCardPersonAssign` (`src/hooks/useCardPersonAssign.ts`): nicht gerendert im
  Nur-Lesen-Modus, unter 768 px (Telefone nutzen den Detail-Drawer) und ohne Aktionen; im
  Live-Modus `invisible` (Platz bleibt, nicht fokussierbar); Druck und Ziehen
  (`[data-dnd-active]`) blenden ihn aus. Breakout-Köpfe legen ihre Raum-Steuerung zwischen `sm`
  und `lg` in eine eigene Zeile (`extraRow`), sonst bliebe für den Titel kein Platz. Das Popover
  (modal, an der rechten Kante des Kartenkopfs verankert, damit es beim Zuweisen nicht
  springt) ist eine Combobox über einer Mehrfachauswahl-Listbox: je Team „Ganzes Team“ und
  Mitglieder, „Ohne Team“, „Mit Zugriff auf diese Session“ (nicht verknüpfte Konten, erst wenn
  geladen) und „„Name“ neu anlegen“ (nicht bei gleichem Namen, Groß-/Kleinschreibung und
  Akzente egal); Modell rein in `personPickerModel` (`src/lib/people.ts`). Schreiben nur über
  die gemeinsamen Mutationen aus `useWorkshop`, bereitgestellt als
  `PlanPeopleActionsContext` (`src/modules/planner/planPeople.ts`, leer im Nur-Lesen-Modus):
  `assignPersons(itemId, personIds, laneIndex?)`, `unassignPersons(…)`, `assignTeam(itemId,
  teamId, laneIndex?)` und `createPersonOnItem(itemId, { name, color, userId? }, laneIndex?)`
  – jede ein eigener Undo-Schritt mit eindeutigem Schlüssel (`assign:`, `unassign:`,
  `assign-team:`, `assign-new:`; Rückgabe der Schlüssel, `null` wenn sich nichts ändert),
  geprüft am aktuellen Plan und angewendet auf den neuesten Stand. Anlegen + Zuweisen ist ein
  Schritt; ein Konto bekommt höchstens eine Person. Entfernen von einem Breakout nimmt die
  Person auch aus seinen Räumen. **Keine Feld-Sichtbarkeitsprüfung nötig**: Zuweisen ändert
  nur `personIds`/`lanePersons`, neue Personen bekommen nie ein Team und eine frische ID, die
  kein `visibleTo` nennt – so kann kein weiteres Konto ein eingeschränktes Feld lesen
  (`visibilityViolation` bleibt `null`, Server-403 bleibt die Absicherung). Wer Personen in
  Teams verschiebt (Drag-and-drop), muss dagegen wie das Personenformular prüfen.
- **Mitwirkende ziehen** (`src/lib/peopleDrop.ts`): Aus „Mitwirkende“ lassen sich Personen und
  Teams auf Blöcke (jede Tiefe), die Titelkarte einer Gruppe, den Kopf eines Breakouts und
  dessen Räume ziehen, Personen außerdem auf ein Team oder „Ohne Team“ (fehlt die Gruppe, steht
  während des Ziehens eine gestrichelte Zeile „Hierher ziehen: ohne Team“ da). Kein neues
  Datenmodell: Zuordnungen bleiben `personIds` (+ `lanePersons` für Räume); ein Team schreibt
  seine **aktuellen** Mitglieder (wie „Ganzes Team“). Eine `DndContext` für alles: eigene
  Drag-Daten (`{type:'person'|'team'}`, nur IDs), eigene Droppables (`people-target` auf
  `.block-card`/`.group-title-area`/Breakout-Kopf über `usePeopleDropTarget`, `team-target` in
  `TeamDropGroup`, Räume nutzen ihr vorhandenes `breakout-lane`), die nur während eines
  Personen-/Team-Drags aktiv sind; eigener Zweig zuerst in `collisionDetection.ts`
  (nur was wirklich unter dem Zeiger liegt – `document.elementsFromPoint`, also nichts unter
  dem klebenden Kopf, Toasts oder außerhalb der Liste von „Mitwirkende“; Team vor innerster Karte
  vor Raum; Lücken, Kinderbereich einer Gruppe, Drop-Zonen: kein Ziel) und in
  `useDragHandlers` (`isPeopleDragData` vor allen Block-Pfaden; Block-, Gruppen-, Breakout- und
  Raum-Drags bleiben unverändert, die alten Zweige filtern Personenziele zusätzlich heraus).
  Was ein Drop tut, entscheidet `resolvePeopleDrop` – beim Überfahren (Umriss und Chip
  „+ Anna Berg“/„Schon eingetragen“ an der Karte, Badge am Overlay, Teamfarbe im Panel
  „Mitwirkende“) und beim Ablegen gleich. Jeder Drop ist **ein** Undo-Schritt mit Toast
  „Rückgängig“ über die Mutationen des Plus-Knopfs (`assignPersons`, `assignTeam`) bzw.
  `setPersonTeam` (`person-team:`); schon zugeordnet / leeres Team: nur ein Hinweis-Toast, kein
  Schritt. **Feld-Sichtbarkeit**: Person → Team prüft dieselbe Funktion wie das Personenformular
  (`personTeamWarning` → `personTeamViolation` in `plan-fields.ts`, inkl.
  `hiddenFieldAudiences`) beim Überfahren (rot gestrichelt, Grund unter dem Teamkopf) und beim
  Ablegen; `setPersonTeam` prüft noch einmal gegen den zuletzt gespeicherten Stand (wie Undo),
  Server-403 bleibt die Absicherung. Ziehbar nur der Namensteil einer Zeile (`PeopleDragRow`,
  ohne Rolle/Tabstopp/Tastatur-Ziehen – die Tastatur nutzt Plus-Knopf, Dialog und
  Personen-Ansicht) und nur im Panel ab `lg`; darunter (Dock über dem Plan), im
  Nur-Lesen-Modus, für Betrachtende und Links nichts. Touch: `PlannerPointerSensor`
  (`src/lib/plannerSensors.ts`) startet jede Panel-Zeile (`isPanelDragId`: Kategorien,
  Struktur-Kacheln, Vorlagen, Personen, Teams) erst bei einer seitlichen Wischbewegung,
  senkrecht scrollt die Liste (`touch-action: pan-y`); Blöcke unverändert. Das
  Overlay fliegt nicht zurück (`dropAnimation: null`) und nimmt keine Zeigerereignisse an (der
  Cursor kommt von `data-people-drag` am `<html>`); automatisches Scrollen bewegt die
  Panel-Liste (`data-tools-scroll`) nur, solange der Zeiger darüber ist, und nur in einem
  schmalen, langsamen Band am Rand (`PANEL_AUTOSCROLL`, für alle Panel-Zeilen; sonst landete ein
  Team nahe dem Rand im falschen), die Seite nahe dem oberen und unteren Fensterrand
  (`usePanelDragPointer` in `useDragHandlers`); Screenreader hören deutsche
  Ansagen mit Namen (`peopleAnnouncements`, andere Drags behalten die von dnd-kit). Namen
  gehen über `safePeopleT` in Texte (i18next liest sie nie).
- **Eigene Felder** (`fields`, höchstens 20, planweit): zusätzliche Spalten neben den Notizen
  für alle Einträge aller Tage – Text (`longtext`, bis 100 000 Zeichen), Links oder Dateien; Werte stehen in
  `item.fieldValues[<feldId>]`. Dateien liegen als Anhänge an der Session auf dem Server
  (`AttachmentRef`); JSON-Import, Vorlagen und Bibliothek tragen keine Dateien, „Als Kopie
  speichern“ kopiert sie serverseitig (`attachmentsFrom`), Snapshots zeigen nur Dateinamen.
  Logik: `src/lib/plan-fields.ts`, Karten und Dialog lesen Felder und Dateizugriff aus
  `PlanFieldsContext`.
- **Textfelder direkt auf der Karte** (Welle 6, `CardTextField` in
  `src/modules/timeline/fields/`): Notizen und jedes eigene Textfeld werden auf bearbeitbaren
  Karten an Ort und Stelle beschrieben, ohne Dialog. Ein leeres Feld ist der echte Editor mit
  dem Platzhalter „Notizen …“ / „<Feldname> …“ (`data-field-state="ghost"`), unsichtbar
  (`opacity: 0`, Platz bleibt reserviert, nichts springt beim Überfahren), bis die Karte
  (`group/item`) überfahren wird oder den Fokus hat; auf Touch-Geräten immer sichtbar (mit
  größerer Trefferfläche), beim Ziehen und im Druck verborgen. Ein Klick, Tippen oder Tab setzt
  den Cursor hinein; derselbe Editor bleibt beim Tippen (kein Neuaufbau), die Beschriftung
  erscheint erst beim Verlassen. Gefüllte Felder zeigen den formatierten Text mit Beschriftung
  („Notizen“ auch, sobald es eigene Felder gibt), sind Tab-Stopps (`role="textbox"`) und öffnen
  den Editor per Klick an der Klickstelle bzw. per Tastatur am Ende. Nur Leerzeichen werden beim
  Verlassen zu leer. In schmalen Räumen teilen sich leere Felder als kurze Platzhalter eine
  Zeile. Leere Link- und Dateifelder bleiben in der Feldzeile (`[data-field-slots]`, blendet mit
  der Karte ein). Telefone (< 768 px) bearbeiten im Detail-Drawer; Nur-Lesen-Ansichten zeigen nur
  gefüllte Felder. `[data-inline-text]` zählt für die Tastenkürzel als Textfeld (Esc verlässt nur
  das Feld, Leertaste/Enter/Buchstaben bleiben Text); in einem fokussierten, noch unberührten
  Feld (`data-untouched`) wirken Strg+Z/Strg+Y auf den Planer. Leere Editoren kosten nichts:
  keine Messung ohne Text, `ResizeObserver` nur mit Fokus; ändert sich der Wert von außen
  (Rückgängig, Abgleich), bleibt der Cursor stehen. Tippen rendert nur die eigene Karte:
  `TimelineItemRow` ist memoisiert (Zeiten und Lücken rechnet `Timeline` aus, Rückrufe sind
  stabil), `updateItemInTree`/`updateGroupDurations` kopieren nur den Pfad zum geänderten
  Eintrag, Drag-Kontext und Sensoren sind memoisiert (gemessen: 60 Blöcke ≈ 17 ms, 120 ≈ 20 ms
  je Tastendruck statt 72–99 ms bei 60).
- **Breite und eingebaute Felder**: Jedes eigene Feld hat optional `width` (`full`/`half`/
  `third`, ohne = automatisch); die Notizen über `builtinFields.notes.width`.
  Auf der Karte stehen alle gefüllten Felder in einer umbrechenden Zeile (`.field-cell` mit
  `data-width`); der Feldbereich ist ein CSS-Container (`src/index.css`): Hälften ab 22rem
  Kartenbreite nebeneinander, Drittel ab 32rem, darunter eine Spalte (Telefone, schmale
  Karten, Räume, Druck folgen derselben Regel). Im Detaildialog stehen halbe und Drittel-Felder
  ab `sm` zu zweit nebeneinander. Notizen sind immer da; Breiten im Seitenbereich „Felder“.
- **Standardfelder neuer Sessions** (Welle 6): „Neue Session“ in der Übersicht, `POST
  /api/sessions` ohne `data`, MCP `create_session` ohne `fields`/`builtinFields` und die
  eingebauten Vorlagen (Bibliothek v3) bekommen Notizen halb breit und das eigene Feld „Regie“
  (`text-field`, Text, halb; `createNewSessionPlan` in `src/types/workshop.ts`,
  `new_session_data()` in `api/_lib/models.php`). Importe, Kopien, eigene Vorlagen und
  Snapshot-Links nicht; bestehende Sessions bleiben, wie sie sind.
- **Datenformat-Umstellung** (Welle 6): Das eingebaute „Material“ und den Feldtyp „text“ gibt es
  nicht mehr. `src/lib/plan-upgrade.ts` und `api/_lib/plan_upgrade.php` stellen alte Pläne
  deterministisch und idempotent um (Material → eigenes Feld „Material“, bei ausgeschaltetem
  Material ohne die unveränderten Texte der eingebauten Bibliothek, bei 20 Feldern in die
  Notizen; `text` → `longtext`); gemeinsame Fixtures in `tests/api/fixtures/plan-upgrade/` und
  ein Eigenschaftstest über beide Sprachen halten sie gleich. Der Client stellt alles um, was er
  lädt (`normalizeInboundPlan` in `workshopUtils.ts`: Server, öffentlicher Link, Versionen,
  JSON-Import, lokale Sicherungen, Snapshot-Links; `upgradeLibraryItem` für die Bibliothek); der
  Server an allen Ein- und Ausgängen und im Verlauf auf beiden Seiten des Vergleichs (keine
  Protokollflut), Versionen nur beim Lesen. Migration 14 schreibt die gespeicherten Sessions
  einmal um (Stapel, nachgeprüft, fortsetzbar, ohne Versionssprung; je Session mit verschobenem
  Material ein Eintrag des Servers `builtin.converted`). Ein Baustein der Bibliothek mit Material
  in einem Plan ohne Feld „Material“: Hinweis mit Aktion „Feld anlegen“, die Feld und Werte in
  einem Undo-Schritt ergänzt (`addLibraryMaterial` in `useWorkshop`).
- **Breite Ansicht** (`layout: { wide: true }`, planweit, nicht je Tag; aus = kein `layout`):
  eine Einstellung der Session für alle, die sie ansehen – Bearbeitende, Lesende, öffentlicher
  Link, Snapshot-Links; jede bearbeitende Person schaltet sie in „Session einrichten“ →
  „Ansicht“ (`setWideView`, ein Undo-Schritt). Logik in `src/lib/plan-layout.ts` (`isWideView`
  zählt nur `wide === true`; JSON-Import und Snapshot-Import behalten nur `{ wide: true }`).
  Alle Zeilen der Zeitleiste (Beschreibung, Einträge, Lücken, Ablagezonen, Fuß) teilen die
  Spalte `.timeline-column` (`src/index.css`): normal 64rem; mit `data-wide-view` auf dem
  Zeitleisten-Inhalt ab 1024 px Bildschirmbreite der Inhaltsbereich minus 1,5rem je Seite,
  höchstens 150rem. Werkzeugleiste und offenes Panel schieben den Plan über einen Abstandhalter
  (`data-tools-spacer`), die Zeitleiste rechts bekommt Platz reserviert (`data-time-strip`),
  damit beide keine Karten verdecken. Fließtext in ganzer Breite bleibt bei höchstens 120ch.
  Karten nutzen die Breite über die vorhandenen Container-Queries (Titel, Feldhälften und
  -drittel); Breakouts stellen in der breiten Ansicht so viele Räume nebeneinander, wie mit
  mindestens 18rem passen, in ausgeglichenen Reihen (`roomColumns`, gemessen mit
  `useElementWidth`, gesteuert über `PlannerWideContext` = Einstellung an und ≥ lg); Räume ab
  26rem zeigen Felder nebeneinander. Druck, Telefone/Tablets unter 1024 px, der Ablauf-Link
  (Allowlist auf dem Server) und die Präsentation bleiben unverändert. MCP: Schema, Normalisieren
  und Übernehmen beim Weglassen in `update_session` wie bei `builtinFields`.
- **Sichtbarkeit eigener Felder** (`fields[].visibleTo = { personIds?, teamIds? }`): echter
  Schutz auf dem Server (`api/_lib/field_visibility.php`). Ein eingeschränktes Feld lesen nur
  die Owner-Person und Konten, die über `persons[].userId` mit einer genannten Person oder einer
  Person eines genannten Teams verknüpft sind – auch Bearbeitende sonst nicht. Jeder Leseweg
  (Detail, 409, Umbenennen, Duplizieren, `attachmentsFrom`, Anhänge, MCP `get_session`) gibt nur
  lesbare Felder heraus (`session_data_for_reader()`, `hiddenFieldCount`); öffentlicher Link,
  Ablauf-Link und Snapshot-Links (`redactPlanFields(…, PUBLIC_AUDIENCE)` in `buildSnapshotUrl`)
  nie. Schreiben andere als die Owner-Person (REST `PUT`, MCP `update_session`), führt der
  gemeinsame Speicherkern (`session_store_versioned()` → `session_prepare_write()`) die
  unsichtbaren Felder und Werte in derselben Transaktion wieder ein und lehnt mit 403
  `visibility_owner_only` ab, was ändert, wer ein eingeschränktes Feld liest. Das Frontend
  spiegelt die Regeln in `src/lib/plan-fields.ts` (Fake-API, Schlösser, Hinweise): „Sichtbar für“
  (`FieldVisibilityPicker`) nur für die Owner-Person, Schloss mit Publikum (`FieldLockBadge`,
  Text aus `PlanFieldsContext.fieldAudience`), Feldlimit `20 − hiddenFieldCount`, Hinweis im
  Personen-Formular vor einem abgelehnten Team-Wechsel – auch wegen unsichtbarer Felder, deren
  Publikum Bearbeitende als IDs bekommen (`hiddenFieldAudiences`). Rückgängig/Wiederholen
  (`useWorkshop`) lässt keinen Stand zu, den der Server so ablehnen würde. Werte eingeschränkter
  Felder entfernter Einträge merkt sich der Server eine Zeit lang
  (`sessions.removed_hidden_values`), damit Rückgängig nach dem Speichern nichts verliert.
  Der Sync behandelt den 403 wie ein abgelehntes Speichern (lokaler Stand und Schreibrecht
  bleiben, Banner mit Grund, „Rückgängig“ und „Gespeicherten Stand laden“). Nicht (mehr)
  erwähnte Anhänge sehen andere als die Owner-Person nur, wenn sie sie selbst hochgeladen haben.
- **Mehrere Tage**: bis zu 14. Der erste Tag nutzt weiter `workshop` und `items`; das optionale
  Array `days` gibt es erst ab zwei Tagen. Nur `src/lib/workshop-days.ts` kennt diese Form,
  alles andere liest Tage über `getDays()` und `projectDay()`. Der aktive Tag steht in `?day=<n>`.
  Einen zweiten Tag legt man ab `md` neben der Kopfzeile an, auf Telefonen über „Tag
  hinzufügen“ in der Aktionsleiste (das Datum öffnet dort den nativen Picker, kein Popover);
  danach liegt der Fokus auf dem neuen Tag. Am Limit sagt „+“ per Toast, warum nichts passiert.

## Planer und Synchronisation

- `WorkshopPlanner({ source })` mit `source = {kind:'session', id} | {kind:'public', token} |
  {kind:'snapshot', data} | {kind:'version', sessionId, version, data, hiddenFieldCount}`; die
  Seiten `SessionPage`, `PublicSessionPage`, `SnapshotPage` und `VersionPreviewPage` wählen die
  Quelle. `version` hat keinen Server-Abgleich (kein Polling, kein PUT) und keinen Live-Modus
  (`useLiveDay({ enabled: false })`, auch kein automatischer Lauf im Zeitfenster).
- **Ablauf-Link** (`/a/:token`, `AgendaSessionPage`): kein Planer, sondern die eigene, kompakte
  `AgendaView` (`src/modules/agenda/`) mit der Quelle `{kind:'agenda', token}` (`AgendaSource`,
  bewusst kein `WorkshopSource`). Der Server liefert nur den Ablauf (Allowlist
  `session_agenda_data()` in `api/_lib/agenda.php`); `agendaModel` macht daraus eine flache,
  chronologische Liste der Blöcke mit denselben Zeiten wie Planer und Live-Modus
  (`buildLiveSteps`): parallele Breakout-Blöcke mit gleicher Uhrzeit und Raum, Tagesüberschriften
  nur bei mehreren Tagen, keine Gruppen-/Breakout-Titel, Personen, Notizen oder Felder.
  `useAgendaSession` lädt und pollt `/api/agenda/{token}/version` im Takt des öffentlichen Links;
  der Live-Modus folgt über `useLiveDay` („Jetzt“, Restzeit oben, einmaliges Scrollen zum
  laufenden Block, ohne Animation bei reduzierter Bewegung). Wird der Link deaktiviert, bleibt der
  letzte Stand mit dem Hinweis „Link deaktiviert.“ stehen (`LinkRevokedBanner`; ebenso im Planer
  beim öffentlichen Lese-Link). Badge „Ablauf“ und Hinweis nutzen
  `ReadOnlyBadge`/`ReadOnlyNotice`; Drucken ja, Kopie und JSON-Export nicht.
- `useWorkshop(source)` hält den Plan, alle Änderungen und Rückgängig/Wiederholen
  (höchstens 20 Schritte; gleiche Änderungen binnen 500 ms sind ein Schritt). Tippen in ein
  Textfeld eines Eintrags (Kartenfelder, Titel; `PlannerTextBurstContext`) ist ein Schritt je
  Schreibphase: eine Pause von 1,5 s oder 15 s Tippen beginnt einen neuen, Verlassen des Felds
  beendet ihn.
  `useWorkshopServerSync` lädt die Session (`src/lib/workshopServer.ts`) und speichert:
  - Änderungen gehen gebündelt (1 s, höchstens 5 s Verzug) als `PUT /api/sessions/{id}` mit
    `baseVersion` und einer neuen `commitId`, immer nur eine Anfrage gleichzeitig.
  - Polling über `GET …/version` (8 s aktiv, 30 s bzw. 60 s bei Ruhe; 5 s, solange ein
    Live-Lauf läuft oder geteilt ist und von 30 Minuten vor bis 30 Minuten nach dem geplanten
    Zeitfenster eines Tages); eine neue Version wird geladen und ohne eigene offene Änderungen
    direkt übernommen. Eine Version mit der eigenen `commitId` bestätigt einen Schreibvorgang,
    dessen Antwort verloren ging.
  - Jede Antwort mit Plan oder Version bringt auch den Live-Zustand (`live`) und die Serveruhr
    (`serverTime`) mit; beides geht über `liveChannel` (`src/lib/liveSync.ts`) an den
    Live-Modus. Wartet das Plan-Polling (Konflikt, offener PUT), holt der Live-Modus seinen
    Zustand mit `GET …/live`.
  - Neuere Server-Version bei ungespeicherten eigenen Änderungen (409 mit fremder Version oder
    Polling) → erst Abgleich (`src/lib/planRebase.ts`, rein und getestet): (a) hat der Server
    nur Personen mit Konto am Ende angehängt und/oder nirgends erwähnte Personen mit Konto ohne
    Team entfernt (Zugriffsereignisse), wird dasselbe lokal und in allen Rückgängig/Wiederholen-
    Ständen nachgezogen – kein Banner, kein eigener Undo-Schritt; dieselben Daten mit neuer
    Version zählen genauso. Als Ausgangsstand dient der zuletzt bestätigte – oder, wenn der
    Server genau ein eigenes noch unbestätigtes Speichern (Antwort verloren) plus Personen hält,
    dieses (die Übereinstimmung beweist, dass es angekommen ist). (b) Sind die eigenen Änderungen nur Texte (Titel, Notizen, eigene
    Textfelder von Einträgen) und hat der Server genau diese nicht geändert, werden sie auf den
    Serverstand gelegt (ein Undo-Schritt wie beim übernommenen Polling). Danach folgt ein PUT auf
    der neuen Version; die Version wird erst übernommen, wenn der abgeglichene Stand gerendert
    ist. Nie über eine Wiederherstellung und nie bei offenen Dialogeingaben. Sonst →
    Konflikt-Banner (übernehmen oder eigene Fassung als Kopie speichern), nie stilles
    Überschreiben. Ohne eigene Änderungen übernimmt das Polling reine Personenänderungen
    ebenfalls ohne Undo-Schritt. 403 → nur noch lesend mit Hinweis; 401 → Anmeldung, offene
    Änderungen werden in `sessionStorage` (`sp:unsaved:<id>`) aufbewahrt und beim nächsten Öffnen
    wiederhergestellt.
- **Nur lesend** (Freigabe `view`, `/p/`, `/snapshot`, nach 403): `PlannerReadOnlyContext`
  schaltet Bearbeitung, Drag & drop, Mutations-Tastenkürzel, Werkzeugleiste, leere Feld-Platzhalter
  und „+ Block“ ab; Live-Modus (folgen oder auf dem eigenen Gerät), Tageswechsel, Druck und
  Export bleiben. Der Hinweis („Öffentliche Ansicht.“, „Nur ansehen.“, „Snapshot.“) steht nicht
  in der festen Kopfzeile, lässt sich ausblenden und klappt nach 8 s sichtbarer Zeit oder bei der
  ersten Interaktion ein (`useReadOnlyNotice`); das bleibt je Link gespeichert
  (`localStorage['sp:readonly-notice']`, Tokens nur als Hash). Text und „Als Kopie speichern“
  bleiben über das (i) am Badge „Nur lesen“ erreichbar (`ReadOnlyBadge`, Popover).
- Import (Datei oder Drop in der Übersicht), Vorlage und „Als Kopie speichern“ legen immer eine neue Session
  an (`useCreateSessionFromPlan`) und öffnen sie. Änderungen einer KI über MCP kommen wie die
  anderer Personen per Versions-Polling an.
- **Wiederherstellen einer Version** (`replacePlanOnServer`): erst werden offene Änderungen
  gespeichert (`flushPendingSave`; ein abgelehnter Stand wird dabei aufgegeben), dann läuft der
  Schreibvorgang allein – kein PUT, kein Plan-Polling, keine Änderung im Planer – und seine
  Antwort wird direkt als synchroner Stand übernommen (`adoptServerState`, kein Konflikt-Banner).
  Bleibt die Antwort aus, entscheidet nach dem Neuladen die `commitId`. Rückgängig/Wiederholen
  reichen nie über eine Wiederherstellung: Der Planer, der wiederherstellt, leert seine Stapel;
  andere Planer erkennen sie an `Session.lastRestore` (liegt zwischen altem und neuem Stand) und
  leeren ihre ebenfalls, mit dem Hinweis „Olga hat Version „X“ wiederhergestellt.“ – oder, mit
  ungespeicherten Änderungen, mit dem Konflikt-Banner in eigener Fassung. Der Weg zurück ist
  „Rückgängig“ im Toast (stellt „Vor Wiederherstellung“ wieder her) oder die Versionsliste.

## Werkzeugleiste und Panels (`src/modules/tools/`)

Die frühere Seitenleiste ist ersetzt durch eine beschriftete **Werkzeugleiste** mit drei
Werkzeugen – „Hinzufügen“, „Mitwirkende“, abgesetzt „Einrichten“ (= „Session einrichten“) – und
genau einem offenen **Panel** (`PlannerTools`, Zustand in `useToolsState`, eingebunden in
`WorkshopPlanner`, weil die Tastenkürzel ihn brauchen). Nur Bearbeitende eines geladenen Plans
sehen sie; nur lesend, öffentliche, Snapshot- und Versions-Ansichten haben keine.

- **Ab 1024 px** (`lg`): Leiste links (72 px, volle Höhe), das Panel als Karte unter der
  Kopfzeile (296 px, unter 1280 px 272 px). Die Kopfzeile bleibt stehen (`chromeInset`), das Panel
  schiebt den Plan über einen Abstandhalter (`contentInset`, `data-tools-spacer`). Zeilen lassen
  sich mit der Maus auf den Plan ziehen (dieselben Drag-Daten wie früher; `isPanelDragId`).
- **Unter 1024 px**: Leiste unten (60 px + Safe Area); „Hinzufügen“ und „Mitwirkende“ öffnen als
  nicht-modales **Dock** über der Leiste (Normal 45 % der Höhe, 320–560 px, nie weniger als 160 px
  Plan; „Groß“; eine Detailansicht nutzt „Groß“), „Session einrichten“ als Vollbild-Dialog
  (`SetupDialog`, „Fertig“). Bei Bildschirmtastatur weicht die Leiste aus, Dock und Dialog
  richten sich nach dem sichtbaren Viewport (`--planner-vvh`); `--planner-bottom-inset` gibt dem
  Plan unten Platz.
- **Panels**: `add/AddPanel` (Kategorien mit Standarddauer und Ziffern-Hinweis, „Ohne Kategorie“,
  Struktur-Kacheln Gruppe/Breakout, Block-Vorlagen; Suche ab 20 Einträgen; Klick, Enter oder
  Tippen hängt **am Ende des gezeigten Tages** an, das Panel bleibt offen, die neue Karte scrollt
  in Sicht und leuchtet kurz – `appendedItem.ts` –, eine Live-Region sagt es an),
  `people/PeoplePanel` (Teams mit Mitgliedern, „Ohne Team“, Inaktive zuletzt; Suche ab 8 Personen
  über Name, Kontoname und Team; „…“ je Zeile; Ansichten Person, Team, Zusammenlegen; im Dock
  zweispaltig), `setup/SetupPanel` (Kategorien, „Felder auf den Karten“ inkl. Notizen, „Breite
  Ansicht“). Detailansichten (`PanelView`, `usePanelViews`) ersetzen die Liste im selben Panel
  (Zurück-Link, Titel, feste Fußzeile Löschen · Abbrechen · Speichern) und bleiben beim Wechsel
  der Platzierung erhalten. Bausteine in `PanelParts.tsx`, Umgebung eines Panels in `panelEnv.ts`.
- **Tastatur**: Die Leiste ist ein Tabstopp mit Pfeiltasten (`useRovingFocus`, Pos1/Ende), jede
  Liste ebenso (`data-roving-list`; → erreicht das „…“ einer Zeile, `rowFocus.ts` setzt den Fokus
  nach Löschen auf die Nachbarzeile). H/M/S öffnen ein Panel mit dem Fokus darin; noch einmal mit
  dem Fokus darin schließt es und gibt den Fokus dorthin zurück, wo er vorher war.
- **Zustände** (`useToolsState`): ab 1024 px merkt sich das Gerät das zuletzt ausdrücklich
  geöffnete oder geschlossene Panel (`sp:prefs` › `plannerPanel`) und öffnet es wieder; Docks und
  der Dialog werden nie gemerkt. Eine gespeicherte Session ohne Einträge öffnet „Hinzufügen“
  (ab 768 px; auf Tablets hat der Start eines neuen Plans Vorrang), ohne es zu merken. Verlust der
  Schreibrechte schließt alles (Fokus auf „Nur lesen“); beim Überschreiten von 1024 px schließt
  ein Desktop-„Einrichten“, die anderen wechseln die Platzierung.
- **Live-Modus ändert nichts** an Leiste und Panel: Während Live lässt sich weiter hinzufügen,
  zuweisen und einrichten. Die Leiste klappt **nur von Hand** ein („Werkzeugleiste einklappen“
  am Ende der Leiste; ab 1024 px bleibt ein 28 × 44 px-Griff am linken Rand, darunter ein runder
  44-px-Knopf unten links); Einklappen schließt das Panel, gemerkt in `plannerToolsCollapsed`,
  zurückgesetzt mit „Planer-Einstellungen zurücksetzen“; Escape klappt nie ein, H/M/S klappen aus.
- **Kopfzeile**: rechts Live, „Teilen“ (mit Anzahl der Personen bzw. Hinweis auf geteilte Links)
  und „…“ (`PlannerMoreMenu`): Verlauf und Versionen, Ausgeben (Drucken / PDF, CSV, JSON, Als
  Session-Vorlage speichern), „Meine Ansicht“ (Zeitleiste, Beschreibungen kürzen, **Farbschema**
  Hell · Dunkel · System – das Menü bleibt dabei offen), „Weitere Einstellungen …“, „Mit KI
  bearbeiten …“, Tastenkürzel. Der Teilen-Dialog zeigt im Planer keine Exporte mehr.

## KI-Verbindung (MCP)

Statt Prompt kopieren und JSON einfügen verbinden Personen ihre KI-App (Claude, ChatGPT,
Claude Code, MCP Inspector …) mit ihrem Konto. Vertrag: [`docs/API.md`](./docs/API.md#ki-verbindung-mcp).

- **Server** (`api/_lib/mcp/`, `oauth.php`, `handlers/{mcp,oauth,me_mcp}.php`): `POST /api/mcp`
  spricht zustandslos JSON-RPC in beiden Protokoll-Ären (2025-03-26 bis 2025-11-25 mit
  `initialize`, 2026-07-28 mit `server/discover`, nie SSE) und bietet sechs Werkzeuge:
  `get_session_format`, `list_sessions`, `get_session`, `create_session`, `update_session`
  (vollständiges Ersetzen mit `baseVersion`, gleiches optimistisches Speichern wie der Planer),
  `rename_session` – kein Löschen, kein Teilen. Schreibzugriffe prüft
  `mcp/session_validator.php` gegen `public/data/sessionplan.schema.json` plus Semantik
  (IDs, Verweise, Felder, nur vorhandene Anhänge). Rechte wie im Planer (ansehen/bearbeiten).
- **Anmeldung der App** nur per `Authorization: Bearer`: OAuth 2.1 mit PKCE (S256), Client-ID-
  Metadatendokumenten (CIMD) oder dynamischer Registrierung (DCR), Ressourcen-Bindung (RFC 8707),
  rotierenden Refresh-Tokens, oder ein persönliches Zugriffstoken (PAT). Ohne Token antwortet
  `/api/mcp` mit 401 und `WWW-Authenticate: Bearer resource_metadata=…`; die Metadaten liegen
  unter `/.well-known/oauth-*` an der Wurzel der Domain.
- **Frontend**: `OAuthAuthorizePage` (`/oauth/authorize`) zeigt App (geprüfter Name oder
  „Nicht verifiziert“), Weiterleitungsziel und Berechtigung und leitet nach „Erlauben“/„Abbrechen“
  per `window.location.assign` zurück (nur https oder Loopback). `AiSettings` (`/settings/ai`)
  zeigt die Server-Adresse, Anleitungen je App (`components/ai/McpClientInstructions`),
  verbundene Apps (trennen) und PATs (`CreateTokenDialog`: Geheimnis nur einmal sichtbar).
  `AiConnectDialog` öffnet sich aus „Neue Session“ → „Mit KI erstellen …“ und im Planer aus
  „Mit KI bearbeiten …“. Ist MCP aus, ist all das ausgeblendet.

## Live-Modus

Der Live-Modus legt einen **Live-Lauf** über den Plan, statt ihn zu ändern:

- `src/lib/liveSchedule.ts` (rein): Schritte eines Tages (`buildLiveSteps` – Block oben, jedes
  Kind einer Gruppe, ein paralleler Breakout als ein Schritt mit Räumen), Zeitplan aus Lauf und
  Uhr (`computeLiveSchedule`: aktueller und nächster Schritt, Verzug, voraussichtliches Ende),
  Sprungziele, Zustände und voraussichtliche Zeiten der Karten.
- `src/lib/liveRun.ts` (rein): `LiveRunState` v1 (`dayId`, Anker = Schritt und Zeitpunkt,
  Verlängerungen je Schritt, Pause, „Automatisch weiter“, Ende, Op-IDs) und der Reducer
  `applyLiveAction` für start, jump, next, previous, extend (±), pause, resume, stop,
  setAutoAdvance. Alle Zeiten sind Server-Millisekunden; der Zustand bleibt unter 6 KB.
  „Weiter“ tut auf dem letzten Schritt nichts (beendet wird nur über Stopp), −1 beendet nie einen
  Schritt, „Automatisch weiter“ aus heftet den laufenden Schritt an, statt auf einen fertigen
  zurückzufallen. Ein von selbst zu Ende gelaufener Lauf gilt 30 Minuten danach als vorbei
  (ohne schnelles Polling); gestoppte Läufe halten das geplante Zeitfenster 12 Stunden lang aus.
- `useLiveRun` entscheidet, welcher Lauf gilt: Eigentümer\*innen und Bearbeitende steuern einen
  **geteilten Lauf** (`PUT /api/sessions/{id}/live` mit `baseVersion`, optimistisch; bei 409
  werden die noch nicht bestätigten Aktionen auf den neueren Stand neu angewendet, Op-IDs
  verhindern Doppelzählung). Personen mit Leserecht, der öffentliche Lese-Link und der Ablauf-Link folgen ihm
  („Live · gesteuert von …“); ohne geteilten Lauf dürfen sie lokal starten. Snapshots laufen nur
  lokal. Ohne Lauf startet ein Tag in seinem geplanten Zeitfenster von selbst (impliziter Lauf).
  Lokale Läufe stehen in `localStorage` (`sp:live:<quelle>`). Stopp zeigt einen
  Rückgängig-Toast (Live-Toasts erscheinen unten, nicht über der Leiste); die Leertaste startet
  den Live-Modus, beendet aber keinen geteilten Lauf.
- `useLiveDay` / `usePlayMode` liefern `PlayModeState` für die Oberfläche: `PlayModeBar`
  (Restzeit, Weiter/Zurück, +1/+5/−1, Pause, Springen, Folgen), `LivePresenterView`
  (Vollbild, Wake Lock, Publikum/Moderation mit Notizen, eigenen Feldern und Personen;
  `?present=1` öffnet sie), `LiveTabTitle` (Countdown im Tab) und auf den Karten über
  `PlannerLiveContext` „Jetzt“, voraussichtliche Zeiten und „Jetzt hier weitermachen“.
- Tastenkürzel der Gruppe `live` (→/Bild ab, ←/Bild auf, +, −, E, P, J, F) gelten nur im
  Live-Modus; ein Ton erklingt eine Minute vor Ende eines Schritts von mehr als zwei Minuten und
  beim Wechsel (abschaltbar).

## Sessions-Übersicht

`DashboardPage` mit `useDashboardSessions` (Liste, optimistische Aktionen mit Rücknahme) und
`sessionListModel` (Suche, Filter, Sortierung; rein). Favoriten und Archiv gelten pro Person
(`PATCH /api/sessions/{id}/prefs`, ändern die Session nicht): Favoriten stehen in jeder Sortierung
oben unter „Favoriten“ (Stern an der Zeile und im Menü), archivierte Sessions nur unter dem
Filter „Archiv“ (der Chip erscheint erst, wenn etwas archiviert ist); bei einer Suche weist „n
passende Sessions im Archiv“ auf Treffer dort hin. Markierungen werden sofort angezeigt, Anfragen
je Session nacheinander geschickt (der letzte Klick gilt) und eine Listen-Ladung, die vorher
begann, wird verworfen. Archivieren hat „Rückgängig“ im Toast; danach geht der Fokus zur nächsten
Zeile.

## Teilen

`ShareDialog` (Dialog am Desktop, Drawer mobil) wird aus Planer und Übersicht geöffnet.
Eigentümer\*innen verwalten darin Personen (Suche über `GET /api/users?q=`), den öffentlichen
Lese-Link, den Ablauf-Link (nur Blöcke, Uhrzeiten, Dauer und Kategorie; mit „Vorschau“),
Bearbeiten per Link und die Übertragung des Eigentums (`useSessionSharing`, optimistisch
mit Rücknahme bei Fehlern); enthält der Plan Anhänge, weist der Dialog darauf hin, dass der
öffentliche Lese-Link auch sie freigibt. Alle sehen Snapshot-Link und Exporte. Snapshot-Links
tragen den Plan LZ-komprimiert im Fragment (`/snapshot#data=…`, `src/lib/workshopUrl.ts`), aber
keine Dateien. Exporte: JSON (für
den Re-Import), CSV (`src/lib/workshop-csv.ts`, UTF-8 mit BOM; Spalte „Teams“ und eine Spalte
je eigenem Feld, sofern vorhanden) und PDF über die Druckansicht.

## Verlauf: Aktivität und Versionen

Nur für Personen mit Bearbeitungsrecht und die Eigentümer\*in; Lesende, öffentliche, Ablauf- und
Snapshot-Links sehen nichts davon (API: `docs/API.md` „Verlauf und Versionen“).

- **Alles auf dem Server, in der Schreib-Transaktion.** Der gemeinsame Speicherkern
  (`session_store_versioned()`, `session_rename()` in `api/_lib/handlers/sessions.php`) ruft nach
  dem `UPDATE` `history_after_write()` (`api/_lib/history.php`) auf: Vergleich alter ↔ neuer
  Stand (`history_diff()` in `api/_lib/history_diff.php`, rein, mit Zeit-/Speicherbudget),
  Zusammenfassen in den offenen Eintrag der Person (je Person und App, ≤ 10 min Pause, ≤ 60 min),
  tägliche automatische Version und – bei MCP – „Vor KI-Änderung“. So sind REST-`PUT`, `PATCH`,
  der Bearbeiten-Link und MCP gleich abgedeckt, ohne dass Clients etwas mitschicken. Freigaben,
  Links, Übertragen, Live-Modus und Versionen schreiben ihre Einträge in ihren Handlern.
- **Zusammenfassen ohne Verstecken:** Verrechnet wird nur, was anschließt (`_h`: „von“ = letztes
  „nach“), und eine Änderung schließt offene Einträge anderer, die dieselbe Eigenschaft, dieselbe
  Reihenfolge oder das Hinzufügen/Löschen desselben Objekts betreffen
  (`history_touched_overlap()`, `activity_close_overlapping()`) – sonst ließe sich das
  Zurücksetzen oder Löschen fremder Arbeit als „aufgehoben“ verstecken. Verschieben und
  Umsortieren tragen einen Hash der Reihenfolge (`_o`), damit Rückgängig nichts hinterlässt.
  Gegen Fluten: Rate-Limits, zusammengefasstes Umbenennen, höchstens 60 neue Einträge je Person
  und Stunde (danach wird angehängt) und über 5000 Einträgen verliert die Person mit den meisten
  ihre ältesten (`activity_enforce_cap()`).
- **Wer:** `SpActor` (Person, `web`/`mcp`/`system`, App-Art und -Name als Momentaufnahme). Namen
  von Personen kommen beim Lesen aus `users` (gelöschte Person → anonym); Namen persönlicher
  Zugriffstoken sieht nur die Person selbst.
- **Versionen** sind vollständige Stände (`gzdeflate`, BLOB über `q_lob()`), mit Metadaten und
  Inhalts-Hash (ohne `workshop.lastModified`). Grenzen: 200 je Session, 50 festgehaltene,
  `SP_VERSIONS_SESSION_QUOTA`; automatische werden zuerst verdrängt und nach 90 Tagen auf eine je
  Woche ausgedünnt. Anhänge, die eine Version erwähnt, stehen in `session_version_attachments`;
  `attachments_gc()` und das sofortige Löschen lassen sie liegen.
- **Feldsichtbarkeit** gilt überall: Wer nicht Eigentümer\*in ist, sieht in Vorschau, Vergleich
  und Protokoll kein Feld, das er/sie damals oder heute nicht sehen kann
  (`history_hidden_field_ids()`); Wiederherstellen läuft durch `session_prepare_write()` mit
  diesen Feldern als „unsichtbar“, damit nichts Verborgenes verloren geht oder auftaucht, und
  lehnt Ausweitungen mit 403 ab.
- **Wiederherstellen** ohne `baseVersion`: In einer Transaktion wird der aktuelle Stand als „Vor
  Wiederherstellung“ gesichert (außer er gleicht der neuesten, automatischen Version – die darf nur
  die Eigentümer\*in löschen, auch behalten) und die Version wie ein `PUT` geschrieben (neue
  `version`, `commitId`); `Session.lastRestore` sagt anderen Planern, dass eine Wiederherstellung
  dazwischen lag. Behalten (`keep`) macht niemanden zur Ersteller\*in; Nicht-Owner sehen keine
  Größen von Versionen, wenn eingeschränkte Felder im Spiel sind.
- **Aufräumen ohne Cron**: nebenbei bei etwa jedem 50. Schreibzugriff (wie bei Anhängen) und
  `php api/cli.php history-cleanup`; Aufbewahrung des Protokolls `SP_ACTIVITY_RETENTION_DAYS`
  (365 Tage), höchstens 5000 Einträge je Session (siehe oben, wer verliert).
- **Im Planer** (`src/modules/history/`): „Verlauf und Versionen“ (erster Eintrag in „…“ der
  Kopfzeile, Kürzel Umschalt+V; der Fokus kehrt danach auf „…“ zurück) nur mit Bearbeitungsrecht und
  wenn `auth/state.features.history` gesetzt ist (`usePlannerHistory`). Ein seitliches Sheet
  (Phones: Schublade von unten, `HistorySheet`, bei Bedarf nachgeladen) mit den Reitern
  „Aktivität“ und „Versionen“ (gemeinsame `Tabs`-Komponente, ohne neue Abhängigkeit).
  `useSessionHistory` hält die Seiten außerhalb des Sheet-Inhalts, führt neue Seiten nach `id`
  zusammen und lädt nach, solange es offen ist (nach jeder neuen Version höchstens alle 3 s, alle
  30 s, beim Zurückkehren in den Tab). Die Sätze baut `activityText` aus dem geschlossenen
  Vokabular des Servers; Titel und Namen gehen nur als Text hinein (`safeT` maskiert sie vor
  i18next, nie `<Trans>`), unbekannte Typen lauten „Etwas geändert“. „Im Plan zeigen“
  (`lib/itemReveal`) wechselt den Tag, klappt Gruppen und Breakouts auf, scrollt hin, hebt den
  Block kurz hervor und setzt den Fokus in seinen Titel. Wiederherstellen fragt mit einer
  Zusammenfassung („Was sich ändert“, `…/compare`) und den passenden Hinweisen (eigene
  unsichtbare Felder bleiben, Live-Modus läuft, nicht gespeicherte Änderungen); die Vorschau
  (`VersionPreviewPage`) stellt direkt über die API wieder her und kehrt dann zur Session zurück.
- **Was der Client dafür mitschickt** (beides nur fürs Protokoll, optional): `origin` beim
  Anlegen (`useCreateSessionFromPlan`: `import` für JSON-Dateien, `copy` für „Als Kopie
  speichern“ und übernommene Snapshot-Links, sonst `new`) und beim Live-Modus den Hinweis `event`
  zu `PUT …/live` (`liveEventHint()` in `src/lib/liveEventHint.ts`: Springen, Weiter/Zurück mit
  dem Block, bei dem es weitergeht, Pause, Verlängern, automatisch weiter; nur wenn genau eine
  Aktion geschrieben wird, nie beim Rückgängigmachen). Start und Stopp leitet der Server selbst ab.

## Einstellungen, Design und Sprache

- `src/lib/userPrefsStore.ts` hält die persönlichen Einstellungen (`UserPrefs`: Sprache,
  Planer-Schalter, Design), speichert Änderungen gebündelt per `PUT /api/me/prefs` (beim Verlassen
  der Seite mit `keepalive`) und spiegelt sie in `localStorage['sp:prefs-cache']`.
- `PreferencesSync` wendet Design und Branding auf das Dokument an. Akzentfarben leitet
  `src/lib/theme/deriveAccent.ts` so ab, dass Kontraste (WCAG) in Hell und Dunkel stimmen.
  Vorrang (Akzentfarbe und Schrift): Person → Branding der Organisation → Standard. Die
  Design-Tokens stehen in `public/assets/ui-theme.css`.
- Schriften: Archivo (variabel, Standard) und PT Sans (statisch 400/700, latin + latin-ext,
  unverändert aus `@fontsource/pt-sans@5.3.1`, OFL mit Reserved Font Names) liegen mit ihren
  Lizenzen in `public/assets/`; `--font-sans` wählt die aktive Schrift (`FONT_FAMILY_VALUES` in
  `src/lib/theme/design.ts`). PT Sans hat bewusst keine Kursiv-Schnitte: Der Browser neigt die
  aufrechte Schrift dann künstlich, mit denselben Zeichenbreiten, auf die
  `FormattedTextField` angewiesen ist. `font-medium` (500) erscheint in PT Sans wie 400,
  `font-semibold` (600) wie 700.
- `public/assets/pre-paint.js` setzt Farbschema, Design (`sp:design`) und Logo-Favicon
  (`sp:branding`) vor dem ersten Rendern und lädt nur die Dateien der aktiven Schrift vorab
  (`<link rel="preload" as="font" crossorigin>`; Archivo ohne Cache, keine bei der
  Systemschrift; `DesignSnapshot.font`). Es ist eine eigene Datei, weil die
  Content-Security-Policy in `public/.htaccess` keine Inline-Skripte erlaubt.
- Profilbilder: `UserAvatar` (`src/components/atoms/`) zeigt `avatarUrl` aus User-Objekten
  (nur Pfade `/api/users/{id}/avatar?v=…` werden geladen) über den Initialen auf einer festen
  Farbe je Person (`src/lib/userAvatar.ts`); lädt das Bild nicht, bleiben die Initialen.
  `AvatarSettings` und `AvatarCropDialog` (Profil) schneiden zu, `src/lib/imageResize.ts`
  verkleinert auf 256 px und kodiert als WebP bzw. PNG neu (keine Metadaten). Personen eines
  Plans (Mitwirkende/Teams) nutzen `PersonAvatar`; mit einem Konto verknüpfte zeigen dessen
  Bild (gleiche URL-Prüfung), solange das Konto Zugriff auf die Session hat.
- i18next mit den Namespaces `common` (Planer), `app` (Rahmen, Fehlerseiten), `auth`,
  `dashboard`, `share`, `account` (Einstellungen, Administration, Profilbild, Passkeys),
  `fields` (eigene Felder, Anhänge), `live` (Live-Modus) und `ai` (KI-Verbindung, Freigabeseite);
  Deutsch ist Standard, Englisch eine persönliche Einstellung
  (`prefs.locale`, vor der Anmeldung `localStorage['sp:lang']`).
  Deutsch und Englisch haben dieselben Schlüssel (`src/test/localeJsonSanity.test.ts`).

## Bibliothek

`LibraryContext` lädt Bausteine und Vorlagen einmal je Anmeldung von `GET /api/me/library`. Ist
dort noch nichts gespeichert, wird die Standard-Bibliothek aus `public/data/defaultLibrary*.json`
in der aktuellen Sprache übernommen. Ändern sich die Standard-Einträge, steigt `DEFAULTS_VERSION`
(`src/lib/libraryApi.ts`): Eine ältere Bibliothek wird beim Laden einmal migriert, unveränderte
Standard-Einträge werden ersetzt (Vergleich mit `public/data/defaultLibrary.v1*.json` und
`.v2*.json`; aktuell ist v3 ohne Material, Vorlagen mit den Standardfeldern), eigene und
geänderte bleiben; Material in eigenen Bausteinen wandert beim Laden in `fieldValues`
(`upgradeLibraryItem`, nichts wird verworfen). Änderungen erscheinen sofort und werden nacheinander als
Lesen-Ändern-Schreiben gespeichert, damit Änderungen von anderen Geräten erhalten bleiben.

## Lokale Speicherung im Browser

Inhalte liegen auf dem Server; der Browser speichert nur Geräte-Zustand und Caches:
`sp:theme` (Farbschema, next-themes), `sp:lang`, `sp:prefs` (`plannerPanel`: zuletzt offenes Panel ab 1024 px; `plannerToolsCollapsed`: Werkzeugleiste eingeklappt),
`sp:prefs-cache`, `sp:design`, `sp:branding`, `sp:dashboard-sort`, `sp:live:<quelle>` (lokaler
Live-Lauf, lokales Beenden, ausgeblendeter geteilter Lauf; für den Ablauf-Link
`sp:live:a:<Hash des Tokens>`) und `sp:live:autoAdvance`. Daten
früherer Versionen (`sp:sessions`, `sp:lib:*`, `sp:templates:*`) liest die App nur noch, um sie
einmalig in das Konto zu übernehmen (Hinweis in der Übersicht bzw. im Bibliotheks-Tab).

## Tastenkürzel

`src/lib/keyboard-shortcuts.ts` beschreibt jedes Kürzel genau einmal. Hilfedialog, Alt-Overlay,
Tooltips und `aria-keyshortcuts` lesen daraus, die Tastenverarbeitung liegt in
`useKeyboardShortcuts`. Ein Test löst jeden Eintrag an diesem Hook aus. Zeichentasten lassen sich
in den Einstellungen abschalten. Die Gruppe `live` ist nur im Live-Modus aktiv; Einträge können
Zweittasten haben (`altKeys`, z. B. Bild ab neben →). Umschalt+V („Verlauf und Versionen“) gibt es
nur, wo der Verlauf angeboten wird (nicht nur lesend). Die Gruppe `tools` (H, M, S) öffnet die
Panels der Werkzeugleiste – auch im Live-Modus und bei eingeklappter Leiste (sie klappt dann
aus); nur lesend gibt es sie nicht. **Escape schließt nie die Session**: Es verlässt Textfelder,
schließt Menüs, Dialoge und das offene Panel (Detailansicht → Liste → Panel zu), sonst nichts.
Umschalt+C öffnet „Teilen“, in Ansichten ohne Teilen-Dialog „…“ (Drucken, CSV, JSON).

## PWA

`vite-plugin-pwa` erzeugt einen Service Worker, der die App-Hülle, Übersetzungen und die
Standard-Bibliothek vorab speichert. API-Antworten (auch Anhänge und Profilbilder) werden nie
vom Service Worker zwischengespeichert, und Navigationen unter `/api/`, `/data/`,
`/.well-known/` und `/oauth/` bekommen nie die App-Hülle aus dem Cache
(`navigateFallbackDenylist`; die Freigabeseite lädt so immer die aktuelle Hülle vom Server).

## Build und Tests

- `npm run build` → `dist/`: SPA plus Kopie von `api/` unter `dist/api/` (ohne `tests/`,
  `dev-router.php`, `README.md` und `.env*`). Deployment: siehe [README](./README.md#install).
- `npm test` – Vitest; `src/test/fake-api.ts` bildet alle Endpunkte aus `docs/API.md` nach
  (CSRF, Versionen, Fehlerformen, Fehlerinjektion).
- `npm run test:api` – Integrationstests der echten API mit `php -S` (SQLite; mit
  `SP_DB_DSN=mysql:…` gegen MySQL/MariaDB), darunter `mcp-sdk.test.ts` mit den offiziellen
  MCP-SDKs (`@modelcontextprotocol/sdk` und `@modelcontextprotocol/client`, exakte Versionen als
  devDependencies) und `webauthn.test.ts` mit den W3C-Testvektoren.
- `npm run e2e` – Build und `scripts/e2e-smoke.cjs`: Chromium gegen `dist/` und die echte API,
  mit der Content-Security-Policy aus `.htaccess` und den Upload-Grenzen der php.ini – von der
  Ersteinrichtung über Teams, Gruppenfarben, eigene Felder und Anhänge, Profilbild, PT Sans,
  Passkey (virtueller Authenticator über CDP), Zugriffstoken und OAuth-Freigabe mit MCP-Aufrufen
  bis zum Live-Modus, dem der öffentliche Lese-Link folgt; danach Standarddauer, Standardfelder
  einer neuen Session und Material als eigenes Feld,
  Feldbreiten, Konten als Mitwirkende, Feld-Sichtbarkeit (API-Antwort, Merge-back, 403),
  Team-Blase, Handy-Kontext (390 × 844, Touch: „Tag hinzufügen“, Hinweis des öffentlichen Links),
  Snapshot- und Ablauf-Link, Favoriten/Archiv; Welle 5: „Verknüpfung lösen“ nur ohne Zugriff,
  Ziehen aus „Mitwirkende“ mit echter Maus, „+“ auf Karten, „Breite Ansicht“ (Spaltenbreite bei
  1600 und 390 px), Verlauf und Versionen mit zwei Planern, einer lesenden Person und einem
  eingeschränkten Feld; Welle 6: Werkzeugleiste bei 1440 px (Panel unter der Kopfzeile, Anhängen
  am Ende, „…“ mit CSV und Verlauf, Escape bleibt in der Session, gemerktes Panel, leere Session),
  Live-Modus mit offenem Panel (Hinzufügen, Zuweisen, Ein- und Ausklappen), Zusammenlegen über
  „Mitwirkende“, Tastatur (Suche, Pfeile), 390 px (Dock, Dialog „Session einrichten“), Handy quer
  (Dock ≤ 170 px), öffentlicher Link mit Umschalt+C; Welle 6 im Zusammenspiel: „Neue Session“
  mit Notizen und Regie nebeneinander (in Ruhe unsichtbar, beim Überfahren sichtbar, direkt auf
  der Karte beschrieben), jedes Werkzeug öffnet und schließt (Knopf, Escape; Escape im
  Zeilenmenü schließt nur das Menü), Feldtypen ohne einzeiligen Text, Kategorie-Streifen in
  Kartenmenü und Dialog samt „Keine Kategorie“, Block-Vorlage bei offenem Panel ziehen, Teilen
  mit zwei Planern, während die bearbeitende Person tippt (kein Konflikt-Banner, ein
  kreuzendes Speichern wird übernommen), lesende Person ohne Werkzeuge, Zugriff entziehen
  (unbenutzte Person weg, eingeplante grau „Inaktiv“), Zusammenlegen als bearbeitende Person mit
  Rückgängig und die Ablehnung, wenn ein eingeschränktes Feld mehr Leser bekäme, eine im alten
  Format gespeicherte Session (SQL) mit eigenem Feld „Material“; zum Schluss E-Mail-Versand über einen SMTP-Empfänger im Skript (Ablauf:
  siehe [README](./README.md#develop)).
