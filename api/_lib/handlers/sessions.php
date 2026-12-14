<?php
/**
 * /api/sessions* – Liste, Anlegen, Lesen, Speichern (optimistisch versioniert),
 * Umbenennen, Löschen, Duplizieren, Übertragen.
 */

declare(strict_types=1);

/** Body-Limit für Session-Daten (2 MB data plus Hülle für stats/baseVersion). */
const SP_SESSION_BODY_LIMIT = 2 * 1024 * 1024 + 64 * 1024;

function h_sessions_list(Request $request): ApiResponse
{
    $userId = $request->userId();
    $rows = q_all(session_select_sql(false, '(SELECT my.permission FROM session_shares my WHERE my.session_id = s.id AND my.user_id = ?) AS my_permission') . "
            WHERE s.owner_id = ?
               OR EXISTS (SELECT 1 FROM session_shares x WHERE x.session_id = s.id AND x.user_id = ?)
            ORDER BY s.updated_at DESC, s.id", [$userId, $userId, $userId]);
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
    $max = sp_max_sessions_per_user();
    if ($max > 0 && (int) q_val('SELECT COUNT(*) FROM sessions WHERE owner_id = ?', [$userId]) >= $max) {
        fail_validation([], 'Du hast die Höchstzahl von ' . $max
            . ' eigenen Sessions erreicht. Lösche nicht mehr benötigte Sessions, um neue anzulegen.');
    }
}

function h_sessions_create(Request $request): ApiResponse
{
    session_quota_check($request->userId());
    $body = $request->json(SP_SESSION_BODY_LIMIT);
    $errors = [];
    $data = has_prop($body, 'data') && prop($body, 'data') !== null ? prop($body, 'data') : empty_session_data();
    $json = session_data_json($data, $errors);
    $stats = $data instanceof stdClass ? session_stats(prop($body, 'stats'), $data, $errors) : null;
    throw_if_errors($errors);

    $meta = session_meta_from_data($data);
    $userId = $request->userId();
    $now = now_iso();
    $id = new_session_id();
    q('INSERT INTO sessions (id, owner_id, title, data_json, version, item_count, total_duration, day_count,
                             plan_date, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)', [
        $id, $userId, $meta['title'], $json, $stats['itemCount'], $stats['totalDuration'], $stats['dayCount'],
        $meta['date'], $now, $now, $userId,
    ]);
    // Dekodierte Daten freigeben, bevor session_detail_for() sie erneut dekodiert.
    unset($body, $data, $json);
    return ok(['session' => session_detail_for($id, $userId)], 201);
}

function h_session_get(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'view', true);
    return ok(['session' => session_detail_out($session, $permission)]);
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

    $meta = session_meta_from_data($data);
    $userId = $request->userId();
    $now = now_iso();
    // Optimistisches Locking in einem Statement: nur wenn die Version noch passt.
    $changed = q('UPDATE sessions
                  SET data_json = ?, title = ?, plan_date = ?, item_count = ?, total_duration = ?, day_count = ?,
                      version = version + 1, updated_at = ?, updated_by = ?, commit_id = ?
                  WHERE id = ? AND version = ?', [
        $json, $meta['title'], $meta['date'], $stats['itemCount'], $stats['totalDuration'], $stats['dayCount'],
        $now, $userId, $commitId, $session['id'], $baseVersion,
    ])->rowCount();
    if ($changed !== 1) {
        unset($body, $data, $json); // vor dem erneuten Dekodieren im 409-Body freigeben
        session_conflict((string) $session['id'], $userId);
    }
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
    for ($attempt = 0; $attempt < 5; $attempt++) {
        $row = q_one('SELECT data_json, version FROM sessions WHERE id = ?', [$id]);
        if ($row === null) {
            fail_not_found('Session nicht gefunden.');
        }
        $data = json_decode_stored((string) $row['data_json']);
        if (!$data instanceof stdClass) {
            $data = empty_session_data();
        }
        if (!($data->workshop ?? null) instanceof stdClass) {
            $data->workshop = new stdClass();
        }
        $data->workshop->title = $title;
        $json = json_encode_stored($data);
        $changed = q('UPDATE sessions SET data_json = ?, title = ?, version = version + 1, updated_at = ?, updated_by = ?,
                             commit_id = NULL
                      WHERE id = ? AND version = ?', [$json, $title, now_iso(), $userId, $id, (int) $row['version']])->rowCount();
        unset($data, $json, $row); // nicht zwei dekodierte Kopien gleichzeitig halten
        if ($changed === 1) {
            return ok(['session' => session_detail_for($id, $userId)]);
        }
    }
    session_conflict($id, $userId);
}

function h_session_delete(Request $request): ApiResponse
{
    [$session] = session_require($request, 'owner');
    q('DELETE FROM sessions WHERE id = ?', [$session['id']]);
    return ok(['ok' => true]);
}

function h_session_duplicate(Request $request): ApiResponse
{
    [$session] = session_require($request, 'view', true);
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

    $data = json_decode_stored((string) $session['data_json']);
    unset($session['data_json']);
    if (!$data instanceof stdClass) {
        $data = empty_session_data();
    }
    if (!($data->workshop ?? null) instanceof stdClass) {
        $data->workshop = new stdClass();
    }
    $data->workshop->title = $title;

    $userId = $request->userId();
    $now = now_iso();
    $id = new_session_id();
    $json = json_encode_stored($data);
    unset($data);
    q('INSERT INTO sessions (id, owner_id, title, data_json, version, item_count, total_duration, day_count,
                             plan_date, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)', [
        $id, $userId, $title, $json, $session['item_count'], $session['total_duration'],
        $session['day_count'], $session['plan_date'], $now, $now, $userId,
    ]);
    unset($json, $session);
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
    db_tx(static function () use ($id, $me, $targetId): void {
        $moved = q('UPDATE sessions SET owner_id = ? WHERE id = ? AND owner_id = ?', [$targetId, $id, $me])->rowCount();
        if ($moved !== 1) {
            fail_not_found('Session nicht gefunden.');
        }
        q('DELETE FROM session_shares WHERE session_id = ? AND user_id = ?', [$id, $targetId]);
        db_upsert('session_shares', ['session_id', 'user_id'], [
            'session_id' => $id,
            'user_id' => $me,
            'permission' => 'edit',
            'created_at' => now_iso(),
            'created_by' => $targetId,
        ], ['permission']);
    });
    return ok(['session' => session_detail_for($id, $me)]);
}
