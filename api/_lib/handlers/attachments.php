<?php
/**
 * /api/sessions/{id}/attachments* – Anhänge hochladen (edit), auflisten und
 * herunterladen (view) – sowie /api/public/{token}/attachments/{attachmentId}
 * für den öffentlichen Lese-Link. Logik: attachments.php, Ablage: blobs.php.
 */

declare(strict_types=1);

function h_attachments_list(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'view');
    $id = (string) $session['id'];
    $viewOnly = $permission === 'view';
    $rows = q_all('SELECT a.id, a.name, a.mime, a.size, a.created_at, a.created_by, a.unreferenced_since,
                          u.name AS created_by_name
                   FROM attachments a LEFT JOIN users u ON u.id = a.created_by
                   WHERE a.session_id = ?' . ($viewOnly ? ' AND a.unreferenced_since IS NULL' : '') . '
                   ORDER BY a.created_at, a.id', [$id]);
    return ok([
        'attachments' => array_map('attachment_info_out', $rows),
        'usage' => [
            'sessionBytes' => attachment_session_bytes($id),
            'ownerBytes' => $viewOnly ? null : attachment_owner_bytes((int) $session['owner_id']),
        ],
        'limits' => attachment_limits_out(),
    ]);
}

function h_attachment_upload(Request $request): ApiResponse
{
    [$session] = session_require($request, 'edit');
    $maxBytes = attachment_max_bytes();
    if ($maxBytes <= 0) {
        fail_file('Datei-Uploads sind auf diesem Server deaktiviert.');
    }
    $file = $request->uploadedFile('file', $maxBytes);
    $name = attachment_sanitize_name($file['name']);
    $mime = attachment_detect_type($file['tmp_name'], $name);

    $sessionId = (string) $session['id'];
    $ownerId = (int) $session['owner_id'];
    $userId = $request->userId();
    // Vorprüfung ohne Lock (spart das Kopieren). Reicht der Platz nicht, erst
    // abgelaufene Anhänge aufräumen – deren Platz wird dann frei. Endgültig
    // geprüft wird unter dem Lock (gleichzeitige Uploads).
    if (attachment_quota_error($sessionId, $ownerId, $file['size'], null) !== null) {
        attachments_gc();
        $hash = hash_file('sha256', $file['tmp_name']); // gleicher Inhalt kostet beim Owner nichts
        $error = attachment_quota_error($sessionId, $ownerId, $file['size'], $hash !== false ? $hash : null);
        if ($error !== null) {
            fail_file($error);
        }
    }

    $staged = blob_stage_upload($file['tmp_name']);
    try {
        $row = blob_locked(static function () use ($staged, $sessionId, $ownerId, $userId, $name, $mime): array {
            $error = attachment_quota_error($sessionId, $ownerId, $staged['size'], $staged['sha256']);
            if ($error !== null) {
                fail_file($error);
            }
            blob_commit($staged);
            $row = [
                'id' => new_attachment_id($sessionId),
                'name' => $name,
                'mime' => $mime,
                'size' => $staged['size'],
            ];
            // Bis das nächste Speichern den Anhang in `data` erwähnt, gilt er als unbenutzt.
            $now = now_iso();
            q('INSERT INTO attachments (session_id, id, blob_sha256, name, mime, size, created_at, created_by, unreferenced_since)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [$sessionId, $row['id'], $staged['sha256'], $name, $mime, $staged['size'], $now, $userId, $now]);
            return $row;
        });
    } catch (Throwable $e) {
        blob_discard($staged);
        try {
            blob_release([$staged['sha256']]); // falls die Datei schon abgelegt war
        } catch (Throwable $cleanup) {
            error_log('[sessionplan] Aufräumen nach Upload-Fehler fehlgeschlagen: ' . $cleanup->getMessage());
        }
        throw $e;
    }
    return ok(['attachment' => attachment_ref_out($row)], 201);
}

function h_attachment_get(Request $request): FileResponse
{
    [$session, $permission] = session_require($request, 'view');
    // Bearbeitende brauchen auch frisch hochgeladene, noch nicht gespeicherte Anhänge.
    $row = attachment_find((string) $session['id'], $request->params['attachmentId'] ?? '', $permission === 'view');
    if ($row === null) {
        fail_not_found('Anhang nicht gefunden.');
    }
    return attachment_file_response($row);
}

function h_public_attachment_get(Request $request): FileResponse
{
    $session = session_by_link_token('public_token', $request->params['token'] ?? '', 'id');
    $row = $session !== null ? attachment_find((string) $session['id'], $request->params['attachmentId'] ?? '', true) : null;
    if ($row === null) {
        fail_not_found('Anhang nicht gefunden oder der Link ist ungültig.');
    }
    return attachment_file_response($row);
}
