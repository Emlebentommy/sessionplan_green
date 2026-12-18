<?php
/**
 * /api/sessions* – Liste, Anlegen, Lesen, Speichern (optimistisch versioniert),
 * Umbenennen, Löschen, Duplizieren, Übertragen, Favorit/Archiv pro Person.
 */

declare(strict_types=1);

/** Body-Limit für Session-Daten (2 MB data plus Hülle für stats/baseVersion). */
const SP_SESSION_BODY_LIMIT = 2 * 1024 * 1024 + 64 * 1024;

function h_sessions_list(Request $request): ApiResponse
{
    $userId = $request->userId();
    $rows = q_all(session_select_sql(false, '(SELECT my.permission FROM session_shares my WHERE my.session_id = s.id AND my.user_id = ?) AS my_permission, '
            . session_user_columns_sql()) . "
            WHERE s.owner_id = ?
               OR EXISTS (SELECT 1 FROM session_shares x WHERE x.session_id = s.id AND x.user_id = ?)
            ORDER BY s.updated_at DESC, s.id", [$userId, $userId, $userId, $userId, $userId]);
    $sessions = [];
    foreach ($rows as $row) {
        $permission = (int) $row['owner_id'] === $userId ? 'owner' : (string) $row['my_permission'];
        if (!in_array($permission, ['owner', 'edit', 'view'], true)) {
            continue;
        }
        $sessions[] = session_summary_out($row, $permission);
    }
    return ok(['sessions' => $sessions]);
}

/**
 * Soft-Limit für eigene Sessions (SP_MAX_SESSIONS_PER_USER, 0 = keins), damit
 * ein Konto nicht beliebig viel Speicher belegen kann.
 */
function session_quota_check(int $userId): void
{
    $max = session_quota_reached($userId);
    if ($max !== null) {
        fail_validation([], 'Du hast die Höchstzahl von ' . $max
            . ' eigenen Sessions erreicht. Lösche nicht mehr benötigte Sessions, um neue anzulegen.');
    }
}

/** Die Höchstzahl eigener Sessions, wenn $userId sie erreicht hat, sonst null (auch für MCP). */
function session_quota_reached(int $userId): ?int
{
    $max = sp_max_sessions_per_user();
    return $max > 0 && (int) q_val('SELECT COUNT(*) FROM sessions WHERE owner_id = ?', [$userId]) >= $max ? $max : null;
}

/**
 * Gemeinsamer Kern für REST und MCP: legt die Zeile einer neuen Session an
 * (Version 1). Prüfungen (Recht, Kontingent, Daten) macht der Aufrufer.
 *
 * @param array{title: string, date: ?string}                          $meta
 * @param array{itemCount: int, totalDuration: int, dayCount: ?int}    $stats
 */
function session_insert_row(string $id, int $userId, array $meta, string $json, array $stats, string $now): void
{
    q('INSERT INTO sessions (id, owner_id, title, data_json, version, item_count, total_duration, day_count,
                             plan_date, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)', [
        $id, $userId, $meta['title'], $json, $stats['itemCount'], $stats['totalDuration'], $stats['dayCount'],
        $meta['date'], $now, $now, $userId,
    ]);
}

/**
 * Gemeinsamer Kern für REST (PUT) und MCP (update_session): speichert $json
 * als neuen Stand, aber nur, wenn die Version noch $baseVersion ist
 * (optimistisches Locking in einem Statement). false = Versionskonflikt,
 * nichts gespeichert. $json wird geleert, sobald es geschrieben ist.
 *
 * Mit Anhängen laufen Daten und Verweisabgleich in einer Transaktion unter
 * dem Blob-Lock. Sonst könnte ein gespeicherter Stand Anhänge erwähnen, die
 * noch als unbenutzt gelten (für `view` unsichtbar, vom Aufräumen bedroht),
 * wenn der Abgleich danach scheitert. Scheitert das Lock, wird nichts
 * gespeichert. Ohne Anhänge genügt eine Transaktion um Lesen und UPDATE
 * (ein Upload legt seine Zeile an, bevor der Client die ID kennt).
 *
 * Schreibt jemand, der nicht Eigentümer*in ist, führt session_prepare_write()
 * in derselben Transaktion die für diese Person unsichtbaren Felder wieder
 * ein und lehnt Änderungen daran ab, wer eingeschränkte Felder sieht
 * (ApiError 403 visibility_owner_only, 422 bei mehr als 20 Feldern). Mit
 * eingeschränkten Feldern merkt es sich außerdem deren Werte entfernter
 * Einträge (sessions.removed_hidden_values), damit Rückgängig sie nicht verliert.
 *
 * Verlauf (history.php): In derselben Transaktion vergleicht
 * history_after_write() den gespeicherten mit dem neuen Stand, schreibt das
 * Aktivitätsprotokoll (wer: $actor, auch über welche App) und legt die
 * tägliche automatische Version (bzw. mit $options['beforeAi'] die Version
 * „Vor KI-Änderung“) an. Scheitert das, wird nichts gespeichert.
 *
 * @param array{title: string, date: ?string}                          $meta
 * @param array{itemCount: int, totalDuration: int, dayCount: ?int}    $stats
 * @param array{beforeAi?: bool}                                       $options
 */
function session_store_versioned(string $id, SpActor $actor, ?string &$json, array $meta, array $stats, int $baseVersion,
    ?string $commitId, string $now, array $options = []): bool
{
    $userId = $actor->userId;
    $write = static function () use (&$json, $meta, $stats, $now, $userId, $actor, $commitId, $id, $baseVersion, $options): bool {
        // Wer nicht Eigentümer*in ist: unsichtbare Felder wieder einführen und
        // die Zugriffsregel prüfen, auf dem Stand $baseVersion (field_visibility.php).
        // $removed: gemerkte Werte entfernter Einträge (null = unverändert, '' = leeren).
        $removed = null;
        $stored = null;
        if ($json === null || !session_prepare_write($id, $userId, $json, $baseVersion, $removed, $stored)) {
            return false;
        }
        // Datenformat-Umstellung: Für andere als die Eigentümer*in mit unsichtbaren Feldern hat
        // session_prepare_write() sie schon vor dem Zusammenführen gemacht (unsichtbare Felder sind
        // nie Ziel); hier für alle übrigen Fälle (und gespeicherte unsichtbare Felder vom Typ "text").
        $upgraded = plan_upgrade_json($json);
        if ($upgraded !== null) {
            if (strlen($upgraded) > SP_SESSION_DATA_MAX) {
                throw payload_too_large(SP_SESSION_DATA_MAX);
            }
            $json = $upgraded;
        }
        unset($upgraded);
        // Neue oder geänderte Texte höchstens 100 000 Zeichen; gespeicherte, unveränderte bleiben
        // (z. B. umgestelltes altes Material). Der Vorfilter erspart fast immer das Dekodieren.
        if (json_has_long_string($json, SP_MAX_LONGTEXT_LENGTH)) {
            $new = json_decode_stored($json);
            if ($new instanceof stdClass) {
                $old = plan_data_decoded((string) q_val('SELECT data_json FROM sessions WHERE id = ?', [$id]));
                session_long_texts_check($new, $old instanceof stdClass ? $old : null);
            }
            unset($new, $old);
        }
        $changed = q('UPDATE sessions
                      SET data_json = ?, title = ?, plan_date = ?, item_count = ?, total_duration = ?, day_count = ?,
                          version = version + 1, updated_at = ?, updated_by = ?, commit_id = ?'
                      . ($removed !== null ? ', removed_hidden_values = ?' : '') . '
                      WHERE id = ? AND version = ?', [
            $json, $meta['title'], $meta['date'], $stats['itemCount'], $stats['totalDuration'], $stats['dayCount'],
            $now, $userId, $commitId, ...($removed !== null ? [$removed === '' ? null : $removed] : []), $id, $baseVersion,
        ])->rowCount();
        if ($changed !== 1) {
            return false;
        }
        // Verlauf in derselben Transaktion (alter Stand = gesperrte Zeile vor dem UPDATE).
        history_after_write($id, $actor, $stored + ['version' => $baseVersion], $json, $now, $options);
        $json = null; // der Abgleich liest die Daten neu
        return true;
    };
    return attachments_exist($id)
        ? blob_locked(static function () use ($write, $id): bool {
            if (!$write()) {
                return false;
            }
            attachments_sync_references($id);
            return true;
        })
        : db_tx($write);
}

/**
 * Gemeinsamer Kern für REST (PATCH) und MCP (rename_session): setzt
 * data.workshop.title und title in einer Transaktion (Zeile gesperrt) und
 * schreibt den Verlauf wie ein Speichern (session.title, tägliche Version).
 * false = Konflikt (kommt unter der Sperre praktisch nicht vor); 404, wenn
 * die Session fehlt.
 */
function session_rename(string $id, SpActor $actor, string $title): bool
{
    $rename = static function () use ($id, $actor, $title): bool {
        $row = q_one('SELECT data_json, version, title, item_count, total_duration, day_count, plan_date, updated_at, auto_version_day
                      FROM sessions WHERE id = ?' . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$id]);
        if ($row === null) {
            fail_not_found('Session nicht gefunden.');
        }
        $data = json_decode_stored((string) $row['data_json']);
        if (!$data instanceof stdClass) {
            $data = empty_session_data();
        }
        plan_upgrade($data);
        if (!($data->workshop ?? null) instanceof stdClass) {
            $data->workshop = new stdClass();
        }
        $data->workshop->title = $title;
        $json = json_encode_stored($data);
        unset($data); // nicht zwei dekodierte Kopien gleichzeitig halten
        $now = now_iso();
        $changed = q('UPDATE sessions SET data_json = ?, title = ?, version = version + 1, updated_at = ?, updated_by = ?,
                             commit_id = NULL
                      WHERE id = ? AND version = ?', [$json, $title, $now, $actor->userId, $id, (int) $row['version']])->rowCount();
        if ($changed !== 1) {
            return false;
        }
        history_after_write($id, $actor, $row, $json, $now);
        return true;
    };
    for ($attempt = 0; $attempt < 3; $attempt++) {
        if (db_retry_on_deadlock(static fn (): bool => db_tx($rename))) {
            return true;
        }
    }
    return false;
}

/**
 * Quelle für `attachmentsFrom` beim Anlegen: `{ sessionId }` (mindestens
 * Leserecht) oder `{ publicToken }` (öffentlicher Lese-Link). Personen mit
 * nur Leserecht und der Link liefern nur verwendete Anhänge.
 *
 * Wer nicht Eigentümer*in ist, bekommt nur Anhänge, die die Person sehen
 * darf, und eigene unbenutzte Uploads (`filter`, siehe attachment_access_filter()).
 *
 * @param array<string,string> $errors
 * @return array{sessionId: string, referencedOnly: bool, filter: ?Closure}|null
 */
function attachments_source_from_body(mixed $value, int $userId, array &$errors): ?array
{
    if ($value === null) {
        return null;
    }
    $invalid = 'Die Quell-Session für die Anhänge gibt es nicht oder du hast keinen Zugriff darauf.';
    if (!$value instanceof stdClass || count(get_object_vars($value)) !== 1) {
        $errors['attachmentsFrom'] = 'attachmentsFrom muss { sessionId } oder { publicToken } sein.';
        return null;
    }
    if (has_prop($value, 'sessionId')) {
        $sourceId = prop($value, 'sessionId');
        $source = is_session_id($sourceId) ? session_find($sourceId) : null;
        $permission = $source !== null ? session_permission($source, $userId) : 'none';
        if ($permission === 'none') {
            $errors['attachmentsFrom'] = $invalid;
            return null;
        }
        return [
            'sessionId' => (string) $sourceId,
            'referencedOnly' => $permission === 'view',
            'filter' => attachment_access_filter((string) $sourceId, $userId, (int) $source['owner_id']),
        ];
    }
    if (has_prop($value, 'publicToken')) {
        $token = prop($value, 'publicToken');
        $source = is_string($token) ? session_by_link_token('public_token', $token, 'id, owner_id') : null;
        if ($source === null) {
            $errors['attachmentsFrom'] = $invalid;
            return null;
        }
        return [
            'sessionId' => (string) $source['id'],
            'referencedOnly' => true,
            'filter' => attachment_access_filter((string) $source['id'], null, (int) $source['owner_id']),
        ];
    }
    $errors['attachmentsFrom'] = 'attachmentsFrom muss { sessionId } oder { publicToken } sein.';
    return null;
}

function h_sessions_create(Request $request): ApiResponse
{
    session_quota_check($request->userId());
    $body = $request->json(SP_SESSION_BODY_LIMIT);
    $errors = [];
    $userId = $request->userId();
    // Ohne data: eine neue Session mit den Standardfeldern; mitgeschickte Daten (Import,
    // Kopie, Vorlage) nur ins aktuelle Format gebracht (plan_upgrade.php), sonst unverändert –
    // bis auf die Person der Eigentümer*in.
    $data = has_prop($body, 'data') && prop($body, 'data') !== null ? prop($body, 'data') : new_session_data();
    if ($data instanceof stdClass) {
        // Höchstens 20 eigene Felder, auch für die Eigentümer*in – vor der Umstellung.
        session_field_limit_check($data);
        plan_upgrade($data);
        // Texte höchstens 100 000 Zeichen (nach der Umstellung: auch altes Material).
        session_long_texts_check($data, null);
        // Die Eigentümer*in steht von Anfang an bei den Mitwirkenden (member_persons.php).
        session_data_with_owner_person($data, $userId, (string) ($request->user['name'] ?? ''));
    }
    $json = session_data_json($data, $errors);
    $stats = $data instanceof stdClass ? session_stats(prop($body, 'stats'), $data, $errors) : null;
    $source = attachments_source_from_body(prop($body, 'attachmentsFrom'), $userId, $errors);
    // Optionaler Hinweis für den Verlauf: neu angelegt, importiert oder kopiert.
    $origin = prop($body, 'origin');
    if ($origin !== null && !in_array($origin, ['new', 'import', 'copy'], true)) {
        $errors['origin'] = 'origin muss "new", "import" oder "copy" sein.';
    }
    throw_if_errors($errors);

    $meta = session_meta_from_data($data);
    $now = now_iso();
    $id = new_session_id();
    $attachmentIds = $source !== null ? attachment_ids_in_json($json) : [];
    if ($attachmentIds !== [] && $source['filter'] !== null) {
        // Nie Dateien eingeschränkter Felder, die die Person nicht sehen darf.
        $attachmentIds = attachment_ids_filtered($source['sessionId'], $attachmentIds, $source['filter']);
    }
    // Verlauf: wie angegeben; ohne Angabe „kopiert“ mit attachmentsFrom, sonst „angelegt“.
    $origin = match ($origin ?? ($source !== null ? 'copy' : 'new')) {
        'import' => 'session.imported',
        'copy' => 'session.copied',
        default => 'session.created',
    };
    $insert = static function () use ($id, $userId, $meta, $json, $stats, $now, $origin): void {
        session_insert_row($id, $userId, $meta, $json, $stats, $now);
        activity_record($id, SpActor::web($userId), 'session', [['type' => $origin]], $now, false);
    };
    // Dekodierte Daten freigeben, bevor session_detail_for() sie erneut dekodiert.
    unset($body, $data);
    if ($attachmentIds === []) {
        db_tx($insert);
    } else {
        // "Als Kopie speichern": nur Anhänge übernehmen, die die neuen Daten erwähnen.
        blob_locked(static function () use ($insert, $source, $id, $attachmentIds, $userId): void {
            $insert();
            if (attachments_copy($source['sessionId'], $id, $attachmentIds, $source['referencedOnly'], $userId) > 0) {
                attachment_quota_check_after_copy($id, $userId, 'attachmentsFrom');
            }
        });
    }
    unset($json);
    return ok(['session' => session_detail_for($id, $userId)], 201);
}

function h_session_get(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'view', true);
    return ok(['session' => session_detail_out($session, $permission, $request->userId())]);
}

function h_session_version(Request $request): ApiResponse
{
    [$session] = session_require($request, 'view');
    $summary = session_summary_out($session, 'view');
    return ok([
        'version' => $summary['version'],
        'updatedAt' => $summary['updatedAt'],
        'updatedBy' => $summary['updatedBy'],
        'commitId' => $session['commit_id'] !== null ? (string) $session['commit_id'] : null,
        'live' => live_envelope((string) $session['id']),
        'serverTime' => now_iso_ms(),
    ]);
}

/** 409 mit dem aktuellen Stand der Session. */
function session_conflict(string $id, int $userId): never
{
    $current = session_detail_for($id, $userId);
    if ($current === null) {
        fail_not_found('Session nicht gefunden.');
    }
    fail(409, 'conflict', 'Die Session wurde inzwischen geändert. Bitte lade den aktuellen Stand.', null, ['session' => $current]);
}

function h_session_put(Request $request): ApiResponse
{
    [$session] = session_require($request, 'edit');
    $body = $request->json(SP_SESSION_BODY_LIMIT);

    $errors = [];
    $data = prop($body, 'data');
    $json = session_data_json($data, $errors);
    $baseVersion = as_int_in_range(prop($body, 'baseVersion'), 1, PHP_INT_MAX);
    if ($baseVersion === null) {
        $errors['baseVersion'] = 'baseVersion muss eine positive ganze Zahl sein.';
    }
    $stats = $data instanceof stdClass ? session_stats(prop($body, 'stats'), $data, $errors) : null;
    $commitId = prop($body, 'commitId');
    if ($commitId !== null && (!is_string($commitId) || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $commitId))) {
        $errors['commitId'] = 'commitId muss aus 1 bis 64 Zeichen A–Z, a–z, 0–9, _ oder - bestehen.';
    }
    throw_if_errors($errors);

    // Höchstens 20 eigene Felder, auch für die Eigentümer*in, vor der Umstellung (Nicht-Eigentümer*innen:
    // mit den unsichtbaren Feldern, session_prepare_write()). Mehr nur, wenn es schon mehr waren.
    if ($data instanceof stdClass && is_array($data->fields ?? null) && count($data->fields) > SP_MAX_PLAN_FIELDS) {
        $stored = json_decode_stored((string) (q_val('SELECT data_json FROM sessions WHERE id = ?', [(string) $session['id']]) ?? ''));
        session_field_limit_check($data, $stored instanceof stdClass && is_array($stored->fields ?? null) ? count($stored->fields) : 0);
        unset($stored);
    }
    $meta = session_meta_from_data($data);
    unset($body, $data); // vor dem erneuten Lesen freigeben
    $userId = $request->userId();
    $id = (string) $session['id'];
    $now = now_iso();
    // Optimistisches Locking in einem Statement: nur wenn die Version noch passt.
    $saved = session_store_versioned($id, SpActor::web($userId), $json, $meta, $stats, $baseVersion, $commitId, $now);
    unset($json);
    if (!$saved) {
        session_conflict($id, $userId);
    }
    attachments_gc_opportunistic();
    history_cleanup_opportunistic();
    return ok(['version' => $baseVersion + 1, 'updatedAt' => $now]);
}

function h_session_patch(Request $request): ApiResponse
{
    [$session] = session_require($request, 'edit');
    $body = $request->json();
    $title = prop($body, 'title');
    if (!is_string($title) || trim($title) === '') {
        fail_validation(['title' => 'Bitte gib einen Titel an.']);
    }
    $title = trim($title);
    if (mb_strlen($title) > SP_SESSION_TITLE_MAX) {
        fail_validation(['title' => 'Der Titel darf höchstens ' . SP_SESSION_TITLE_MAX . ' Zeichen lang sein.']);
    }

    $userId = $request->userId();
    $id = (string) $session['id'];
    if (session_rename($id, SpActor::web($userId), $title)) {
        return ok(['session' => session_detail_for($id, $userId)]);
    }
    session_conflict($id, $userId);
}

/**
 * PATCH /api/sessions/{id}/prefs – Favorit und Archiv der aufrufenden
 * Person (ab Leserecht). Ändert nichts an der Session selbst.
 */
function h_session_prefs_patch(Request $request): ApiResponse
{
    [$session] = session_require($request, 'view');
    $body = $request->json();
    $hasFavorite = has_prop($body, 'favorite');
    $hasArchived = has_prop($body, 'archived');
    $favorite = prop($body, 'favorite');
    $archived = prop($body, 'archived');
    $errors = [];
    if (!$hasFavorite && !$hasArchived) {
        $errors['favorite'] = 'Gib favorite und/oder archived an.';
    }
    if ($hasFavorite && !is_bool($favorite)) {
        $errors['favorite'] = 'favorite muss true oder false sein.';
    }
    if ($hasArchived && !is_bool($archived)) {
        $errors['archived'] = 'archived muss true oder false sein.';
    }
    throw_if_errors($errors);

    return ok(session_user_prefs_set((string) $session['id'], $request->userId(),
        $hasFavorite ? $favorite : null, $hasArchived ? $archived : null, now_iso()));
}

function h_session_delete(Request $request): ApiResponse
{
    [$session] = session_require($request, 'owner');
    session_delete_with_attachments((string) $session['id']);
    return ok(['ok' => true]);
}

function h_session_duplicate(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'view', true);
    session_quota_check($request->userId());
    $body = $request->json();
    $title = prop($body, 'title');
    if ($title !== null && !is_string($title)) {
        fail_validation(['title' => 'Der Titel muss Text sein.']);
    }
    $title = is_string($title) ? trim($title) : '';
    if (mb_strlen($title) > SP_SESSION_TITLE_MAX) {
        fail_validation(['title' => 'Der Titel darf höchstens ' . SP_SESSION_TITLE_MAX . ' Zeichen lang sein.']);
    }
    if ($title === '') {
        $title = str_clip($session['title'] . ' (Kopie)', SP_SESSION_TITLE_MAX);
    }

    $userId = $request->userId();
    // Die Kopie enthält nur, was die Person sehen darf (ohne die für sie
    // unsichtbaren Felder); Anhänge gehen nur mit, wenn diese Daten sie erwähnen.
    $data = session_data_for_reader((string) $session['data_json'], $permission, $userId, (int) $session['owner_id']);
    unset($session['data_json']);
    if (!$data instanceof stdClass) {
        $data = empty_session_data();
    }
    if (!($data->workshop ?? null) instanceof stdClass) {
        $data->workshop = new stdClass();
    }
    $data->workshop->title = $title;
    // Die neue Eigentümer*in steht bei den Mitwirkenden (member_persons.php) – außer die Kopie
    // würde dadurch zu groß (dann wie bisher ohne).
    $added = session_data_with_owner_person($data, $userId, (string) ($request->user['name'] ?? ''));

    $now = now_iso();
    $id = new_session_id();
    $json = json_encode_stored($data);
    if ($added && strlen($json) > SP_SESSION_DATA_MAX) {
        array_pop($data->persons);
        $json = json_encode_stored($data);
    }
    unset($data);
    $sourceId = (string) $session['id'];
    $attachmentIds = attachment_ids_in_json($json);
    $insert = static function () use ($id, $userId, $title, $json, $session, $now): void {
        q('INSERT INTO sessions (id, owner_id, title, data_json, version, item_count, total_duration, day_count,
                                 plan_date, created_at, updated_at, updated_by)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)', [
            $id, $userId, $title, $json, $session['item_count'], $session['total_duration'],
            $session['day_count'], $session['plan_date'], $now, $now, $userId,
        ]);
        // Der Verlauf der Vorlage geht nicht mit; die Kopie beginnt mit diesem Eintrag.
        activity_record($id, SpActor::web($userId), 'session', [['type' => 'session.copied']], $now, false);
    };
    if ($attachmentIds === []) {
        db_tx($insert);
    } else {
        // Anhänge, die die Daten erwähnen, gehen mit (gleiche IDs und Dateien).
        // Den Live-Zustand übernimmt eine Kopie nicht.
        blob_locked(static function () use ($insert, $sourceId, $id, $attachmentIds, $permission, $userId): void {
            $insert();
            if (attachments_copy($sourceId, $id, $attachmentIds, $permission === 'view', $userId) > 0) {
                attachment_quota_check_after_copy($id, $userId);
            }
        });
    }
    unset($json, $session, $insert);
    return ok(['session' => session_detail_for($id, $userId)], 201);
}

function h_session_transfer(Request $request): ApiResponse
{
    [$session] = session_require($request, 'owner');
    $body = $request->json();
    $me = $request->userId();
    $targetId = as_int_in_range(prop($body, 'userId'), 1, 2147483647);
    $target = $targetId !== null ? find_user($targetId) : null;
    if ($target === null || !(int) $target['is_active']) {
        fail_validation(['userId' => 'Diese Person gibt es nicht oder sie ist deaktiviert.']);
    }
    if ($targetId === $me) {
        fail_validation(['userId' => 'Die Session gehört dir bereits.']);
    }

    $id = (string) $session['id'];
    // Unter dem Blob-Lock, wenn Anhänge mitwandern: Sie zählen ab jetzt gegen
    // die Kontingente der neuen Owner-Person (und dürfen sie nicht sprengen).
    $hasAttachments = attachments_exist($id);
    $transfer = static function () use ($id, $me, $targetId, $hasAttachments): void {
        $max = sp_max_sessions_per_user();
        if ($max > 0 && (int) q_val('SELECT COUNT(*) FROM sessions WHERE owner_id = ?', [$targetId]) >= $max) {
            fail_validation(['userId' => 'Diese Person hat bereits die Höchstzahl von ' . $max . ' eigenen Sessions.']);
        }
        $before = $hasAttachments ? attachment_owner_usage($targetId) : null;
        $moved = q('UPDATE sessions SET owner_id = ? WHERE id = ? AND owner_id = ?', [$targetId, $id, $me])->rowCount();
        if ($moved !== 1) {
            fail_not_found('Session nicht gefunden.');
        }
        // Eingeschränkte Felder: offene Planer laden den Stand ihrer neuen Rolle (field_visibility.php).
        session_owner_change_bump('id = ?', [$id]);
        if ($before !== null) {
            attachment_quota_check_after_transfer($targetId, $before);
        }
        $wasMember = q('DELETE FROM session_shares WHERE session_id = ? AND user_id = ?', [$id, $targetId])->rowCount() > 0;
        db_upsert('session_shares', ['session_id', 'user_id'], [
            'session_id' => $id,
            'user_id' => $me,
            'permission' => 'edit',
            'created_at' => now_iso(),
            'created_by' => $targetId,
        ], ['permission']);
        // Der Verlauf bleibt bei der Session; die neue Eigentümer*in sieht alles. Hatte sie
        // vorher keinen Zugriff, steht sie danach bei den Mitwirkenden (member_persons.php);
        // die bisherige Eigentümer*in behält als Bearbeiter*in Zugriff (nichts zu entfernen).
        $actor = SpActor::web($me);
        activity_record($id, $actor, 'share', [
            ['type' => 'owner.transferred', '_u' => $targetId],
            ...($wasMember ? [] : member_persons_sync($id, $actor, [$targetId], [])),
        ], null, false);
    };
    $hasAttachments ? blob_locked($transfer) : db_tx($transfer);
    return ok(['session' => session_detail_for($id, $me)]);
}
