<?php
/**
 * /api/sessions/{id}/activity und /api/sessions/{id}/versions* – Verlauf
 * einer Session (history.php): Aktivitätsprotokoll lesen, Versionen
 * auflisten, festhalten, ansehen, vergleichen, umbenennen/behalten,
 * löschen und wiederherstellen. Alles nur mit Bearbeitungsrecht
 * (Leserecht → 403, kein Zugriff → 404); öffentliche, Ablauf- und
 * Snapshot-Links haben keinen Zugang. Was andere als die Eigentümer*in
 * sehen, ist um eingeschränkte Felder geschwärzt (damals und heute).
 */

declare(strict_types=1);

/** Versionen festhalten je Person und Minute. */
const SP_HISTORY_CAPTURE_PER_MINUTE = 20;
/** Wiederherstellen je Person und Minute. */
const SP_HISTORY_RESTORE_PER_MINUTE = 10;
/** Vergleiche je Person und Minute. */
const SP_HISTORY_COMPARE_PER_MINUTE = 30;
/** Versionen ansehen (mit Daten) je Person und Minute. */
const SP_HISTORY_READ_PER_MINUTE = 60;
/** Versionen umbenennen, behalten und löschen je Person und Minute (zusammen). */
const SP_HISTORY_MANAGE_PER_MINUTE = 30;

/** 429, wenn die Person diese Aktion in der letzten Minute zu oft ausgelöst hat. */
function history_rate_limit(Request $request, string $action, int $max): void
{
    $retry = rl_hit(rl_bucket('history-' . $action, 'user', (string) $request->userId()), $max, 60);
    if ($retry !== null) {
        fail(429, 'rate_limited', 'Zu viele Anfragen in kurzer Zeit. Bitte warte ' . $retry . ' Sekunden und versuche es dann erneut.',
            null, [], ['Retry-After' => (string) $retry]);
    }
}

/** Ganzzahliger Query-Parameter oder null (fehlt); 400 bei ungültigem Wert. */
function history_query_int(Request $request, string $name, int $min, int $max): ?int
{
    $raw = $request->query($name);
    if ($raw === null || $raw === '') {
        return null;
    }
    $value = ctype_digit($raw) && strlen($raw) <= 10 ? as_int_in_range((int) $raw, $min, $max) : null;
    if ($value === null) {
        fail(400, 'bad_request', $name . ' muss eine ganze Zahl von ' . $min . ' bis ' . $max . ' sein.');
    }
    return $value;
}

/**
 * Session mit Bearbeitungsrecht und die Version aus dem Pfad (404, wenn es
 * sie in dieser Session nicht gibt).
 *
 * @return array{0: array<string,mixed>, 1: string, 2: array<string,mixed>}
 */
function history_version_require(Request $request, bool $withSessionData = false, bool $withVersionData = false): array
{
    [$session, $permission] = session_require($request, 'edit', $withSessionData);
    $versionId = parse_id_segment($request->params['versionId'] ?? '');
    $version = $versionId !== null ? version_find((string) $session['id'], $versionId, $withVersionData) : null;
    if ($version === null) {
        fail_not_found(SP_VERSION_NOT_FOUND);
    }
    return [$session, $permission, $version];
}

/** GET /api/sessions/{id}/activity?limit=&before=&actor= */
function h_activity_list(Request $request): ApiResponse
{
    [$session] = session_require($request, 'edit');
    $limit = history_query_int($request, 'limit', 1, 100) ?? 30;
    $before = history_query_int($request, 'before', 1, 2147483647);
    $actor = $request->query('actor');
    if ($actor === '') {
        $actor = null;
    }
    if ($actor !== null && !preg_match('/^(?:u:[1-9][0-9]{0,9}(?::g:[1-9][0-9]{0,9})?|deleted|system)$/D', $actor)) {
        fail(400, 'bad_request', 'actor ist ungültig.');
    }
    return ok(activity_page($session, $request->userId(), $limit, $before, $actor));
}

/** GET /api/sessions/{id}/versions?limit=&before= */
function h_versions_list(Request $request): ApiResponse
{
    [$session] = session_require($request, 'edit', true);
    $id = (string) $session['id'];
    $limit = history_query_int($request, 'limit', 1, 200) ?? 50;
    $before = history_query_int($request, 'before', 1, 2147483647);
    $userId = $request->userId();
    $isOwner = (int) $session['owner_id'] === $userId;
    $currentHash = version_current_hash((string) $session['data_json'], $isOwner);
    $currentRestricted = field_visibility_in_json((string) $session['data_json']);
    unset($session['data_json']);
    $rows = q_all(version_select_sql() . ' WHERE v.session_id = ?' . ($before !== null ? ' AND v.id < ?' : '')
        . ' ORDER BY v.id DESC LIMIT ' . ($limit + 1), $before !== null ? [$id, $before] : [$id]);
    $versions = [];
    foreach (array_slice($rows, 0, $limit) as $row) {
        $versions[] = version_out($row, $session, $userId, $currentHash !== null ? (string) $row['data_hash'] === $currentHash : null,
            $currentRestricted);
    }
    $usage = q_one("SELECT COUNT(*) AS n, COALESCE(SUM(stored_bytes), 0) AS bytes,
                           COALESCE(SUM(CASE WHEN kind = 'manual' THEN 1 ELSE 0 END), 0) AS manual,
                           COALESCE(MAX(has_restrictions), 0) AS restricted
                    FROM session_versions WHERE session_id = ?", [$id]) ?? ['n' => 0, 'bytes' => 0, 'manual' => 0, 'restricted' => 0];
    // Wie sizeBytes: Der belegte Speicher verriete Nicht-Owner die Länge eingeschränkter Werte.
    $bytesHidden = !$isOwner && ($currentRestricted || (int) $usage['restricted'] === 1);
    return ok([
        'versions' => $versions,
        'hasMore' => count($rows) > $limit,
        'limits' => [
            'maxVersions' => SP_VERSIONS_MAX_PER_SESSION,
            'maxManual' => SP_VERSIONS_MAX_MANUAL,
            'quotaBytes' => sp_versions_session_quota(),
        ],
        'usage' => ['versions' => (int) $usage['n'], 'manual' => (int) $usage['manual'], 'storedBytes' => $bytesHidden ? null : (int) $usage['bytes']],
    ]);
}

/** POST /api/sessions/{id}/versions { name?, baseVersion? } – „Version festhalten“. */
function h_version_create(Request $request): ApiResponse
{
    [$session] = session_require($request, 'edit');
    $body = $request->json();
    $name = version_name_from_body(prop($body, 'name'));
    $baseVersion = null;
    if (prop($body, 'baseVersion') !== null) {
        $baseVersion = as_int_in_range(prop($body, 'baseVersion'), 1, PHP_INT_MAX);
        if ($baseVersion === null) {
            fail_validation(['baseVersion' => 'baseVersion muss eine positive ganze Zahl sein.']);
        }
    }
    history_rate_limit($request, 'capture', SP_HISTORY_CAPTURE_PER_MINUTE);
    $id = (string) $session['id'];
    $versionId = version_capture($id, SpActor::web($request->userId()), $name, $baseVersion);
    return ok(['version' => version_out(version_find($id, $versionId) ?? [], $session, $request->userId(), true)], 201);
}

/** GET /api/sessions/{id}/versions/{versionId} – Daten der Version, geschwärzt für die Person. */
function h_version_get(Request $request): ApiResponse
{
    [$session, , $version] = history_version_require($request, true, true);
    history_rate_limit($request, 'read', SP_HISTORY_READ_PER_MINUTE);
    $userId = $request->userId();
    $isOwner = (int) $session['owner_id'] === $userId;
    $view = version_data_for_reader(version_json($version), (string) $session['data_json'], $isOwner, $userId);
    $currentHash = version_current_hash((string) $session['data_json'], $isOwner);
    $currentRestricted = field_visibility_in_json((string) $session['data_json']);
    unset($session['data_json'], $version['data_blob']);
    return ok([
        'version' => version_out($version, $session, $userId, $currentHash !== null ? (string) $version['data_hash'] === $currentHash : null,
            $currentRestricted),
        'data' => $view['data'],
        'hiddenFieldCount' => $view['hiddenFieldCount'],
    ]);
}

/** GET /api/sessions/{id}/versions/{versionId}/compare – was eine Wiederherstellung ändern würde. */
function h_version_compare(Request $request): ApiResponse
{
    [$session, , $version] = history_version_require($request, true, true);
    history_rate_limit($request, 'compare', SP_HISTORY_COMPARE_PER_MINUTE);
    return ok(history_version_compare($session, $version, $request->userId()));
}

/**
 * PATCH /api/sessions/{id}/versions/{versionId} { name?, keep? } – umbenennen
 * (manuelle Versionen: Ersteller*in und Eigentümer*in) bzw. eine automatische
 * Version dauerhaft behalten (keep: true → manuell; alle mit Bearbeitungsrecht).
 * Wer behält, wird nicht Ersteller*in: Löschen bleibt der Eigentümer*in vorbehalten.
 */
function h_version_patch(Request $request): ApiResponse
{
    [$session, , $version] = history_version_require($request);
    $body = $request->json();
    $hasName = has_prop($body, 'name');
    $keep = prop($body, 'keep');
    if ($keep !== null && $keep !== true) {
        fail_validation(['keep' => 'keep muss true sein.']);
    }
    if (!$hasName && $keep !== true) {
        fail_validation(['name' => 'Gib name und/oder keep an.']);
    }
    $name = $hasName ? version_name_from_body(prop($body, 'name')) : null;
    history_rate_limit($request, 'manage', SP_HISTORY_MANAGE_PER_MINUTE);
    $userId = $request->userId();
    $sessionId = (string) $session['id'];
    $versionId = (int) $version['id'];
    $isOwner = (int) $session['owner_id'] === $userId;
    $actor = SpActor::web($userId);
    history_locked($sessionId, static function () use ($sessionId, $versionId, $keep, $hasName, $name, $isOwner, $userId, $actor): void {
        $row = q_one('SELECT id, kind, name, created_by, created_at FROM session_versions WHERE id = ? AND session_id = ?'
            . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$versionId, $sessionId]);
        if ($row === null) {
            fail_not_found(SP_VERSION_NOT_FOUND);
        }
        $now = now_iso();
        $kind = (string) $row['kind'];
        $records = [];
        $keptNow = false;
        if ($keep === true && $kind !== 'manual') {
            $manual = (int) q_val("SELECT COUNT(*) FROM session_versions WHERE session_id = ? AND kind = 'manual'", [$sessionId]);
            if ($manual >= SP_VERSIONS_MAX_MANUAL) {
                fail(409, 'version_limit', SP_VERSION_LIMIT_MESSAGE);
            }
            // Ersteller*in bleibt, wer sie war (auto: niemand): Behalten gibt kein Recht zu löschen
            // (sonst ließen sich automatische Versionen über „behalten, dann löschen“ entfernen).
            q("UPDATE session_versions SET kind = 'manual' WHERE id = ?", [$versionId]);
            $kind = 'manual';
            $keptNow = true;
            $records[] = ['type' => 'version.kept', 'version' => version_ref_out(['kind' => 'manual'] + $row)];
        } elseif ($hasName && $kind !== 'manual') {
            fail_validation(['name' => 'Nur festgehaltene Versionen haben einen Namen. Behalte die Version dauerhaft, um ihr einen Namen zu geben.']);
        }
        if ($hasName && $name !== $row['name']) {
            $creator = $row['created_by'] !== null ? (int) $row['created_by'] : null;
            // Wer eine automatische Version gerade behält, darf ihr dabei einen Namen geben.
            if (!$isOwner && $creator !== $userId && !$keptNow) {
                fail_forbidden('Nur die Eigentümer*in oder die Person, die die Version festgehalten hat, kann sie umbenennen.');
            }
            q('UPDATE session_versions SET name = ? WHERE id = ?', [$name, $versionId]);
            $ref = version_ref_out(['kind' => $kind, 'name' => $name] + $row);
            if ($records !== []) {
                $records[0]['version'] = $ref; // behalten mit Namen: ein Eintrag
            } else {
                $records[] = ['type' => 'version.renamed', 'version' => $ref, 'from' => $row['name'], 'to' => $name];
            }
        }
        activity_record($sessionId, $actor, 'version', $records, $now, false);
    });
    return ok(['version' => version_out(version_find($sessionId, $versionId) ?? [], $session, $userId)]);
}

/**
 * DELETE /api/sessions/{id}/versions/{versionId} – Eigentümer*in jede
 * Version, andere nur eigene festgehaltene. Festgehaltene Anhänge werden
 * danach wie andere unbenutzte nach ihrer Karenzzeit aufgeräumt.
 */
function h_version_delete(Request $request): ApiResponse
{
    [$session, , $version] = history_version_require($request);
    $userId = $request->userId();
    $isOwner = (int) $session['owner_id'] === $userId;
    if (!$isOwner && !version_captured_by($version, $userId)) {
        fail_forbidden($version['kind'] !== 'manual' || !version_captured_manually($version)
            ? 'Automatische Versionen kann nur die Eigentümer*in löschen.'
            : 'Nur die Eigentümer*in oder die Person, die die Version festgehalten hat, kann sie löschen.');
    }
    history_rate_limit($request, 'manage', SP_HISTORY_MANAGE_PER_MINUTE);
    $sessionId = (string) $session['id'];
    $versionId = (int) $version['id'];
    $actor = SpActor::web($userId);
    history_locked($sessionId, static function () use ($sessionId, $versionId, $actor, $version): void {
        $deleted = q('DELETE FROM session_versions WHERE id = ? AND session_id = ?', [$versionId, $sessionId])->rowCount();
        if ($deleted !== 1) {
            fail_not_found(SP_VERSION_NOT_FOUND);
        }
        activity_record($sessionId, $actor, 'version', [['type' => 'version.deleted', 'version' => version_ref_out($version)]], null, false);
    });
    return ok(['ok' => true]);
}

/**
 * POST /api/sessions/{id}/versions/{versionId}/restore { commitId } –
 * stellt die Version wieder her (ohne baseVersion: der aktuelle Stand wird
 * vorher als „Vor Wiederherstellung“ gesichert, siehe version_restore()).
 */
function h_version_restore(Request $request): ApiResponse
{
    [$session, , $version] = history_version_require($request);
    $body = $request->json();
    $commitId = prop($body, 'commitId');
    if ($commitId !== null && (!is_string($commitId) || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $commitId))) {
        fail_validation(['commitId' => 'commitId muss aus 1 bis 64 Zeichen A–Z, a–z, 0–9, _ oder - bestehen.']);
    }
    history_rate_limit($request, 'restore', SP_HISTORY_RESTORE_PER_MINUTE);
    $userId = $request->userId();
    $sessionId = (string) $session['id'];
    try {
        $result = version_restore($sessionId, (int) $version['id'], SpActor::web($userId), $commitId);
    } catch (ApiError $e) {
        if ($e->errorCode === 'visibility_owner_only') {
            fail(403, 'visibility_owner_only',
                'Diese Version kann nur die Eigentümer*in wiederherstellen: Sie würde ändern, wer eingeschränkte Felder sieht.',
                null, $e->extra);
        }
        throw $e;
    }
    $restored = version_find($sessionId, (int) $version['id']);
    $before = $result['beforeRestoreId'] !== null ? version_find($sessionId, $result['beforeRestoreId']) : null;
    $restoredOut = version_out($restored ?? $version, $session, $userId);
    return ok([
        'session' => session_detail_for($sessionId, $userId),
        'beforeRestore' => $before !== null ? version_out($before, $session, $userId) : $restoredOut,
        'restored' => $restoredOut,
        'unchanged' => $result['unchanged'],
        'skippedFields' => $result['skippedFields'],
    ]);
}

/**
 * GET /api/sessions/{id}/versions/{versionId}/attachments/{attachmentId} –
 * eine Datei, die die Version erwähnt (in der für die Person geschwärzten
 * Fassung), solange es den Anhang gibt. Für die Vorschau alter Versionen.
 */
function h_version_attachment_get(Request $request): FileResponse
{
    [$session, , $version] = history_version_require($request, true, true);
    $sessionId = (string) $session['id'];
    $attachmentId = (string) ($request->params['attachmentId'] ?? '');
    $userId = $request->userId();
    $isOwner = (int) $session['owner_id'] === $userId;
    $view = version_data_for_reader(version_json($version), (string) $session['data_json'], $isOwner, $userId);
    $mentioned = is_attachment_id($attachmentId)
        && in_array($attachmentId, attachment_ids_in_json(json_encode_stored($view['data'])), true);
    unset($view, $session['data_json'], $version['data_blob']);
    $row = $mentioned ? attachment_find($sessionId, $attachmentId, false) : null;
    if ($row === null) {
        fail_not_found('Anhang nicht gefunden.');
    }
    return attachment_file_response($row);
}
