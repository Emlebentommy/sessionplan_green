# Architektur

Sessionplan besteht aus einer Single-Page-App (React, Vite, PWA) und einer JSON-API in PHP.
Beide laufen auf demselben Origin: Die SPA liegt in der Webroot, die API unter `/api/`.
Personen melden sich mit einem Konto an; Sessions, Freigaben, Einstellungen, die Bibliothek und
der geteilte Live-Zustand liegen in der Datenbank des Servers, Anhänge als Dateien im
Datenverzeichnis.

- API-Vertrag (Pfade, Statuscodes, JSON-Formen, Datenmodell): [`docs/API.md`](./docs/API.md)
- Aufbau, Konfiguration, Deployment und Backups der API: [`api/README.md`](./api/README.md)

## Verzeichnisse

```
sessionplan/
├── api/                  # PHP-API (Front-Controller index.php, _lib/, cli.php, dev-router.php)
├── docs/API.md           # API-Vertrag
├── public/               # Statische Dateien, werden unverändert nach dist/ kopiert
│   ├── .htaccess         # Apache: SPA-Fallback, /api/ → api/index.php, HTTPS, Sicherheits-Header
│   ├── assets/           # Schrift, Töne, ui-theme.css (Design-Tokens), pre-paint.js
│   ├── data/             # Standard-Bibliothek (de/en) und JSON-Schema für den KI-Import
│   ├── locales/{de,en}/  # i18next-Namespaces
│   └── pwa/              # Icons
├── scripts/e2e-smoke.cjs # End-to-End-Smoke-Test (Playwright)
├── src/
│   ├── App.tsx           # Provider und Routen
│   ├── components/
│   │   ├── atoms/        # Kleine Bausteine (Eingaben, Marke, Sprachumschalter …)
│   │   ├── auth/         # RequireAuth, Formularfelder und Layout der Anmeldeseiten
│   │   ├── dashboard/    # Sessions-Übersicht: Liste, Werkzeugleiste, Dialoge, Datenhooks
│   │   ├── layout/       # AppShell (Kopfleiste für Übersicht/Einstellungen), Header, Footer
│   │   ├── primitives/   # shadcn/ui-Komponenten (Radix)
│   │   ├── sections/     # Größere Bereiche (Fehlerseite für Links, Tastenkürzel-Dialog)
│   │   ├── settings/     # Einstellungs-Tabs inkl. admin/; PreferencesSync
│   │   ├── share/        # Teile des Teilen-Dialogs (Personen, Links, Übertragen)
│   │   └── states/       # Planer (WorkshopPlanner), Lade- und Fehlerzustände
│   ├── contexts/         # AuthContext, LocaleContext, LibraryContext
│   ├── hooks/            # Planer-, Sync-, Teilen- und UI-Hooks
│   ├── lib/
│   │   ├── api/          # Typisierter API-Client und eine Datei je Endpunktgruppe
│   │   ├── theme/        # Akzentfarben, Design anwenden, Branding, Gruppen-/Breakout-Farben
│   │   └── …             # Planer-Logik, Snapshot-Links, Zeitberechnung, Export, Routen
│   ├── modules/          # Bereiche des Planers
│   │   ├── planner/      # Kopfzeile, Tage, Live-Modus (Leiste, Countdown, Präsentation),
│   │   │                 # Banner, Teilen-Dialog, Kontexte (Teams, Felder, Live, Nur-Lesen)
│   │   ├── sidebar/      # Blocktypen, Mitwirkende und Teams, Felder, Bibliothek,
│   │   │                 # Planer-Einstellungen, KI-Import
│   │   └── timeline/     # Zeitleiste und ihre Bedienelemente; fields/ = Feldwerte und Feldzeile
│   ├── pages/            # Eine Datei je Route (per lazy import geladen)
│   ├── test/             # Vitest (jsdom) inkl. Fake-API
│   └── types/            # Datentypen des Plans
├── tests/
│   ├── api/              # Integrationstests der API (`npm run test:api`)
│   └── e2e/router.php    # Router für `php -S` im End-to-End-Test
├── index.html            # Einstieg; lädt public/assets/pre-paint.js vor dem ersten Rendern
└── vite.config.ts        # Vite, Dev-Proxy /api/, PWA, Spiegelung von api/ nach dist/api/
```

## Routen

| Route | Zugriff | Inhalt |
|---|---|---|
| `/login`, `/register?invite=…`, `/setup`, `/reset/:token` | öffentlich | Anmeldung, Registrierung (Einladung oder offen), Ersteinrichtung, neues Passwort |
| `/p/:token` | öffentlich | Öffentlicher Lese-Link: Planer nur lesend, Live-Modus möglich |
| `/snapshot#data=…` | öffentlich | Snapshot mit eingebettetem Plan, nur lesend, „In meine Sessions übernehmen“ |
| `/` | angemeldet | Sessions-Übersicht |
| `/s/:sessionId` | angemeldet | Planer (Vollbild mit Seitenleiste) |
| `/settings/:tab?` | angemeldet | Einstellungen: `profile`, `design`, `planner`, `library`; für Admins `users`, `invites`, `registration`, `branding` |
| `/join/:token` | angemeldet | Bearbeiten-per-Link einlösen, weiter zu `/s/:id` |

`App.tsx` definiert die Routen mit `createBrowserRouter`; jede Seite wird per `lazyPage` erst bei
Bedarf geladen. `RequireAuth` ist eine Layout-Route: Sie zeigt beim Start einen Ladebildschirm,
leitet ohne Konto auf `/setup` und ohne Anmeldung auf `/login?next=<pfad>` um. `AppShell` ist die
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
- `src/lib/api/{auth,me,users,sessions,shares,publicLinks,admin,attachments,live}.ts` – eine
  dünne, typisierte Funktion je Endpunkt; Typen in `types.ts`. Uploads (`FormData`) sendet
  `apiFetch` ohne JSON-Content-Type und mit längerem Timeout.
- `AuthContext` lädt beim Start einmal `GET /api/auth/state` (Person, CSRF-Token, Branding,
  Registrierung, `setupRequired`, persönliche Einstellungen, `limits.attachmentMaxBytes` –
  `0` = Uploads aus) und stellt `login`, `logout`, `register`, `setup`, `resetPassword` bereit.

## Datenmodell (Kurzfassung)

Die vollständige Beschreibung steht in [`docs/API.md`](./docs/API.md#datenmodell).

- **Personen** (`users`) mit Rolle `admin` oder `user`, persönlichen Einstellungen (`prefs`)
  und einer Bibliothek (`user_library`). Anmeldungen sind Cookies mit serverseitigem Token.
- **Sessions** gehören einer Person. `data` ist der Plan als JSON (`WorkshopData`, siehe
  unten), dazu Titel, Kennzahlen für die Übersicht, `version` (optimistisches Speichern) und
  `commitId` (Kennung des letzten Schreibvorgangs).
- **Freigaben**: `session_shares` mit `view` oder `edit`; `public_token` (öffentlicher Lese-Link)
  und `edit_token` (Bearbeiten per Link) je Session.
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
- **Administration**: Einladungen, Reset-Links, `app_settings` mit `registration` und `branding`.

### Der Plan (`WorkshopData`)

- **Metadaten** – Titel, Beschreibung, Startzeit, Datum
- **Einträge** – geordnete Liste aus `block` (Titel, Dauer, Notizen, Material, Moderation),
  `group` (aufklappbarer Container) und `breakout` (parallele Räume mit eigenen Spuren);
  Gruppen und Breakouts haben optional eine eigene Farbe (`color`, Kontrast über
  `src/lib/theme/containerColor.ts`)
- **Blocktypen** (Name, Farbe; neue Pläne bekommen `DEFAULT_BLOCK_TYPES`: Antrag, Wahl,
  Abstimmung, Einbringung, Gegenrede, Pause, Inszenierung, Anweisung – der Server legt Sessions
  ohne `data` mit denselben Kategorien an, `SP_DEFAULT_BLOCK_TYPES`), **Personen** (Initialen,
  Farbe, optional ein Team über `teamId`) und optional **Teams** (`teams`: Name, Farbe)
- **Eigene Felder** (`fields`, höchstens 20, planweit): zusätzliche Spalten neben Notizen und
  Material für alle Einträge aller Tage – Text, langer Text, Links oder Dateien; Werte stehen in
  `item.fieldValues[<feldId>]`. Dateien liegen als Anhänge an der Session auf dem Server
  (`AttachmentRef`); JSON-Import, Vorlagen und Bibliothek tragen keine Dateien, „Als Kopie
  speichern“ kopiert sie serverseitig (`attachmentsFrom`), Snapshots zeigen nur Dateinamen.
  Logik: `src/lib/plan-fields.ts`, Karten und Dialog lesen Felder und Dateizugriff aus
  `PlanFieldsContext`. Auf Karten zeigt eine Feldzeile beim Überfahren oder Fokus die leeren
  Felder als Platzhalter (`[data-field-slots]`, nicht im Nur-Lesen-Modus, beim Ziehen und im
  Druck verborgen).
- **Mehrere Tage**: bis zu 14. Der erste Tag nutzt weiter `workshop` und `items`; das optionale
  Array `days` gibt es erst ab zwei Tagen. Nur `src/lib/workshop-days.ts` kennt diese Form,
  alles andere liest Tage über `getDays()` und `projectDay()`. Der aktive Tag steht in `?day=<n>`.

## Planer und Synchronisation

- `WorkshopPlanner({ source })` mit `source = {kind:'session', id} | {kind:'public', token} |
  {kind:'snapshot', data}`; die Seiten `SessionPage`, `PublicSessionPage` und `SnapshotPage`
  wählen die Quelle.
- `useWorkshop(source)` hält den Plan, alle Änderungen und Rückgängig/Wiederholen.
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
  - 409 mit fremder Version → Konflikt-Banner (übernehmen oder eigene Fassung als Kopie
    speichern); 403 → nur noch lesend mit Hinweis; 401 → Anmeldung, offene Änderungen werden in
    `sessionStorage` (`sp:unsaved:<id>`) aufbewahrt und beim nächsten Öffnen wiederhergestellt.
- **Nur lesend** (Freigabe `view`, `/p/`, `/snapshot`, nach 403): `PlannerReadOnlyContext`
  schaltet Bearbeitung, Drag & drop, Mutations-Tastenkürzel, Datei-Drop, leere Feld-Platzhalter
  und „+ Block“ ab; Live-Modus (folgen oder auf dem eigenen Gerät), Tageswechsel, Druck und
  Export bleiben.
- Import (Datei, Drop, KI-Text), Vorlage und „Als Kopie speichern“ legen immer eine neue Session
  an (`useCreateSessionFromPlan`) und öffnen sie.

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
  verhindern Doppelzählung). Personen mit Leserecht und der öffentliche Lese-Link folgen ihm
  („Live · gesteuert von …“); ohne geteilten Lauf dürfen sie lokal starten. Snapshots laufen nur
  lokal. Ohne Lauf startet ein Tag in seinem geplanten Zeitfenster von selbst (impliziter Lauf).
  Lokale Läufe stehen in `localStorage` (`sp:live:<quelle>`). Stopp zeigt einen
  Rückgängig-Toast (Live-Toasts erscheinen unten, nicht über der Leiste); die Leertaste startet
  den Live-Modus, beendet aber keinen geteilten Lauf.
- `useLiveDay` / `usePlayMode` liefern `PlayModeState` für die Oberfläche: `PlayModeBar`
  (Restzeit, Weiter/Zurück, +1/+5/−1, Pause, Springen, Folgen), `LivePresenterView`
  (Vollbild, Wake Lock, Publikum/Moderation mit Notizen, Material, eigenen Feldern und Personen;
  `?present=1` öffnet sie), `LiveTabTitle` (Countdown im Tab) und auf den Karten über
  `PlannerLiveContext` „Jetzt“, voraussichtliche Zeiten und „Jetzt hier weitermachen“.
- Tastenkürzel der Gruppe `live` (→/Bild ab, ←/Bild auf, +, −, E, P, J, F) gelten nur im
  Live-Modus; ein Ton erklingt eine Minute vor Ende eines Schritts von mehr als zwei Minuten und
  beim Wechsel (abschaltbar).

## Teilen

`ShareDialog` (Dialog am Desktop, Drawer mobil) wird aus Planer und Übersicht geöffnet.
Eigentümer\*innen verwalten darin Personen (Suche über `GET /api/users?q=`), den öffentlichen
Lese-Link, Bearbeiten per Link und die Übertragung des Eigentums (`useSessionSharing`, optimistisch
mit Rücknahme bei Fehlern); enthält der Plan Anhänge, weist der Dialog darauf hin, dass der
öffentliche Lese-Link auch sie freigibt. Alle sehen Snapshot-Link und Exporte. Snapshot-Links
tragen den Plan LZ-komprimiert im Fragment (`/snapshot#data=…`, `src/lib/workshopUrl.ts`), aber
keine Dateien. Exporte: JSON (für
den Re-Import), CSV (`src/lib/workshop-csv.ts`, UTF-8 mit BOM; Spalte „Teams“ und eine Spalte
je eigenem Feld, sofern vorhanden) und PDF über die Druckansicht.

## Einstellungen, Design und Sprache

- `src/lib/userPrefsStore.ts` hält die persönlichen Einstellungen (`UserPrefs`: Sprache,
  Planer-Schalter, Design), speichert Änderungen gebündelt per `PUT /api/me/prefs` (beim Verlassen
  der Seite mit `keepalive`) und spiegelt sie in `localStorage['sp:prefs-cache']`.
- `PreferencesSync` wendet Design und Branding auf das Dokument an. Akzentfarben leitet
  `src/lib/theme/deriveAccent.ts` so ab, dass Kontraste (WCAG) in Hell und Dunkel stimmen.
  Vorrang: Person → Branding der Organisation → Standard. Die Design-Tokens stehen in
  `public/assets/ui-theme.css`.
- `public/assets/pre-paint.js` setzt Farbschema, Design (`sp:design`) und Logo-Favicon
  (`sp:branding`) vor dem ersten Rendern. Es ist eine eigene Datei, weil die
  Content-Security-Policy in `public/.htaccess` keine Inline-Skripte erlaubt.
- i18next mit den Namespaces `common` (Planer), `app` (Rahmen, Fehlerseiten), `auth`,
  `dashboard`, `share`, `account` (Einstellungen, Administration), `fields` (eigene Felder,
  Anhänge) und `live` (Live-Modus); Deutsch ist Standard, Englisch eine persönliche Einstellung
  (`prefs.locale`, vor der Anmeldung `localStorage['sp:lang']`).
  Deutsch und Englisch haben dieselben Schlüssel (`src/test/localeJsonSanity.test.ts`).

## Bibliothek

`LibraryContext` lädt Bausteine und Vorlagen einmal je Anmeldung von `GET /api/me/library`. Ist
dort noch nichts gespeichert, wird die Standard-Bibliothek aus `public/data/defaultLibrary*.json`
in der aktuellen Sprache übernommen. Ändern sich die Standard-Einträge, steigt `DEFAULTS_VERSION`
(`src/lib/libraryApi.ts`): Eine ältere Bibliothek wird beim Laden einmal migriert, unveränderte
Standard-Einträge werden ersetzt (Vergleich mit `public/data/defaultLibrary.v1*.json`), eigene und
geänderte bleiben. Änderungen erscheinen sofort und werden nacheinander als
Lesen-Ändern-Schreiben gespeichert, damit Änderungen von anderen Geräten erhalten bleiben.

## Lokale Speicherung im Browser

Inhalte liegen auf dem Server; der Browser speichert nur Geräte-Zustand und Caches:
`sp:theme` (Farbschema, next-themes), `sp:lang`, `sp:prefs` (eingeklappte Seitenleiste),
`sp:prefs-cache`, `sp:design`, `sp:branding`, `sp:dashboard-sort`, `sp:live:<quelle>` (lokaler
Live-Lauf, lokales Beenden, ausgeblendeter geteilter Lauf) und `sp:live:autoAdvance`. Daten
früherer Versionen (`sp:sessions`, `sp:lib:*`, `sp:templates:*`) liest die App nur noch, um sie
einmalig in das Konto zu übernehmen (Hinweis in der Übersicht bzw. im Bibliotheks-Tab).

## Tastenkürzel

`src/lib/keyboard-shortcuts.ts` beschreibt jedes Kürzel genau einmal. Hilfedialog, Alt-Overlay,
Tooltips und `aria-keyshortcuts` lesen daraus, die Tastenverarbeitung liegt in
`useKeyboardShortcuts`. Ein Test löst jeden Eintrag an diesem Hook aus. Zeichentasten lassen sich
in den Einstellungen abschalten. Die Gruppe `live` ist nur im Live-Modus aktiv; Einträge können
Zweittasten haben (`altKeys`, z. B. Bild ab neben →).

## PWA

`vite-plugin-pwa` erzeugt einen Service Worker, der die App-Hülle, Übersetzungen und die
Standard-Bibliothek vorab speichert. API-Antworten (auch Anhänge) werden nie zwischengespeichert,
und Navigationen unter `/api/` und `/data/` bekommen nie die App-Hülle
(`navigateFallbackDenylist`).

## Build und Tests

- `npm run build` → `dist/`: SPA plus Kopie von `api/` unter `dist/api/` (ohne `tests/`,
  `dev-router.php`, `README.md` und `.env*`). Deployment: siehe [README](./README.md#deployment).
- `npm test` – Vitest; `src/test/fake-api.ts` bildet alle Endpunkte aus `docs/API.md` nach
  (CSRF, Versionen, Fehlerformen, Fehlerinjektion).
- `npm run test:api` – Integrationstests der echten API mit `php -S`.
- `npm run e2e` – Build und `scripts/e2e-smoke.cjs`: Chromium gegen `dist/` und die echte API,
  mit der Content-Security-Policy aus `.htaccess` und den Upload-Grenzen der php.ini – von der
  Ersteinrichtung über Teams, Gruppenfarben, eigene Felder und Anhänge bis zum Live-Modus, dem
  der öffentliche Lese-Link folgt (Ablauf: siehe [README](./README.md#tests-und-prüfungen)).
