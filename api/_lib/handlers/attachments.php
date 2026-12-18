<?php
/**
 * /api/sessions/{id}/attachments* – Anhänge hochladen und unbenutzte löschen
 * (edit), auflisten und herunterladen (view) – sowie
 * /api/public/{token}/attachments/{attachmentId} für den öffentlichen
 * Lese-Link. Logik: attachments.php, Ablage: blobs.php. Was andere als die
 * Eigentümer*in sehen (erwähnte Anhänge ihrer sichtbaren Daten, eigene
 * unbenutzte Uploads), filtert attachment_access_filter() (field_visibility.php).
 */

declare(strict_types=1);

function h_attachments_list(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'view');
    $id = (string) $session['id'];
    $viewOnly = $permission === 'view';
    // ownerBytes ist dedupliziert über alle Sessions der Owner-Person: Für
    // andere verriete die Änderung nach einem Upload, ob sie eine bestimmte
    // Datei in einer anderen (privaten) Session hat.
    $rows = q_all('SELECT a.id, a.name, a.mime, a.size, a.created_at, a.created_by, a.unreferenced_since,
                          u.name AS created_by_name, u.avatar_sha256 AS created_by_avatar,
                          EXISTS (SELECT 1 FROM session_version_attachments h
                                  WHERE h.session_id = a.session_id AND h.attachment_id = a.id) AS in_versions
                   FROM attachments a LEFT JOIN users u ON u.id = a.created_by
                   WHERE a.session_id = ?' . ($viewOnly ? ' AND a.unreferenced_since IS NULL' : '') . '
                   ORDER BY a.created_at, a.id', [$id]);
    // Nicht Eigentümer*in: nur erwähnte Anhänge, die die Person sehen darf,
    // und eigene, noch nicht (mehr) erwähnte Uploads.
    $filter = attachment_access_filter($id, $request->userId(), (int) $session['owner_id']);
    if ($filter !== null) {
        $rows = array_values(array_filter($rows, $filter));
    }
    return ok([
        'attachments' => array_map('attachment_info_out', $rows),
        'usage' => [
            'sessionBytes' => attachment_session_bytes($id),
            'ownerBytes' => $permission === 'owner' ? attachment_owner_bytes((int) $session['owner_id']) : null,
        ],
        'limits' => attachment_limits_out(),
    ]);
}

function h_attachment_upload(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'edit');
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
    $byOwner = $permission === 'owner';
    // Vorprüfung ohne Lock (spart das Kopieren). Reicht der Platz nicht, erst
    // abgelaufene Anhänge aufräumen – deren Platz wird dann frei. Endgültig
    // geprüft wird unter dem Lock (gleichzeitige Uploads).
    if (attachment_quota_error($sessionId, $ownerId, $file['size'], null, $byOwner) !== null) {
        attachments_gc();
        $hash = hash_file('sha256', $file['tmp_name']); // gleicher Inhalt kostet beim Owner nichts
        $error = attachment_quota_error($sessionId, $ownerId, $file['size'], $hash !== false ? $hash : null, $byOwner);
        if ($error !== null) {
            fail_file($error);
        }
    }

    $staged = blob_stage_upload($file['tmp_name']);
    try {
        $row = blob_locked(static function () use ($staged, $sessionId, $ownerId, $userId, $name, $mime, $byOwner): array {
            $error = attachment_quota_error($sessionId, $ownerId, $staged['size'], $staged['sha256'], $byOwner);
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
            // Bis das nächste Speichern den Anhang in `data` erwähnt, gilt er als
            // unbenutzt (ever_referenced = 0: kürzere Karenzzeit).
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

/**
 * Löscht einen unbenutzten Anhang sofort (statt nach der Karenzzeit), etwa
 * um Platz im Kontingent zu schaffen. Die Owner-Person darf jeden unbenutzten
 * Anhang löschen, Bearbeitende nur eigene Uploads, die `data` nie erwähnt hat
 * (Rückgängig bleibt so für alle anderen möglich). Verwendete Anhänge → 409.
 */
function h_attachment_delete(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'edit');
    $sessionId = (string) $session['id'];
    $attachmentId = (string) ($request->params['attachmentId'] ?? '');
    $row = attachment_find($sessionId, $attachmentId, false);
    if ($row === null) {
        fail_not_found('Anhang nicht gefunden.');
    }
    $isOwner = $permission === 'owner';
    if (!$isOwner && ((int) ($row['created_by'] ?? 0) !== $request->userId() || (int) $row['ever_referenced'] === 1)) {
        fail_forbidden('Bearbeitende können nur eigene Uploads löschen, die der Plan nie verwendet hat.');
    }
    $inUse = 'Der Anhang wird im Plan verwendet. Entferne ihn zuerst aus dem Plan.';
    if ($row['unreferenced_since'] === null) {
        fail(409, 'in_use', $inUse);
    }
    $inVersion = 'Der Anhang gehört zu einer gespeicherten Version und bleibt erhalten, solange es diese Version gibt.';
    if (attachments_held_by_versions($sessionId, [$attachmentId]) !== []) {
        fail(409, 'in_version', $inVersion);
    }
    $deleted = attachments_delete_unreferenced($sessionId, $attachmentId, $isOwner ? null : $request->userId(), !$isOwner);
    if ($deleted === []) {
        // `data` erwähnt ihn doch oder eine Version hält ihn fest (Gegenprobe unter dem Lock).
        $held = attachments_held_by_versions($sessionId, [$attachmentId]) !== [];
        fail(409, $held ? 'in_version' : 'in_use', $held ? $inVersion : $inUse);
    }
    return ok(['ok' => true]);
}

function h_attachment_get(Request $request): FileResponse
{
    [$session, $permission] = session_require($request, 'view');
    // Bearbeitende brauchen auch ihre frisch hochgeladenen, noch nicht gespeicherten Anhänge.
    $row = attachment_find((string) $session['id'], $request->params['attachmentId'] ?? '', $permission === 'view');
    $filter = $row !== null ? attachment_access_filter((string) $session['id'], $request->userId(), (int) $session['owner_id']) : null;
    if ($row === null || ($filter !== null && !$filter($row))) {
        fail_not_found('Anhang nicht gefunden.');
    }
    return attachment_file_response($row);
}

function h_public_attachment_get(Request $request): FileResponse
{
    $session = session_by_link_token('public_token', $request->params['token'] ?? '', 'id, owner_id');
    $row = $session !== null ? attachment_find((string) $session['id'], $request->params['attachmentId'] ?? '', true) : null;
    // Dateien eingeschränkter Felder nie über den öffentlichen Link.
    $filter = $row !== null ? attachment_access_filter((string) $session['id'], null, (int) $session['owner_id']) : null;
    if ($row === null || ($filter !== null && !$filter($row))) {
        fail_not_found('Anhang nicht gefunden oder der Link ist ungültig.');
    }
    return attachment_file_response($row);
}
