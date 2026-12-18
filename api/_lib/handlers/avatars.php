<?php
/**
 * Profilbilder (docs/API.md „Profilbilder“):
 *   POST   /api/me/avatar                – eigenes Bild hochladen/ersetzen
 *   DELETE /api/me/avatar                – eigenes Bild entfernen
 *   GET    /api/users/{id}/avatar?v=…    – Bild ausliefern (nur angemeldet)
 *   DELETE /api/admin/users/{id}/avatar  – Bild einer Person entfernen (Admin)
 * Logik und Prüfung: avatars.php, Ablage: blobs.php.
 */

declare(strict_types=1);

function h_me_avatar_upload(Request $request): ApiResponse
{
    $userId = $request->userId();
    rl_count_request([rl_bucket('avatar', 'user', (string) $userId)], SP_AVATAR_UPLOADS_PER_WINDOW);
    $file = $request->uploadedFile('file', SP_AVATAR_MAX_BYTES);
    // Dateiname und Content-Type des Clients werden ignoriert: Typ und Maße
    // ermittelt avatar_validate() aus dem Inhalt der übernommenen Datei.
    $staged = blob_stage_upload($file['tmp_name']);
    try {
        $bytes = file_get_contents($staged['path']);
        if ($bytes === false) {
            throw new RuntimeException('Hochgeladene Datei nicht lesbar.');
        }
        $image = avatar_validate($bytes);
    } catch (Throwable $e) {
        blob_discard($staged);
        throw $e;
    }
    avatar_store($userId, $staged, $image['mime']);
    return ok(['user' => user_out(find_user($userId))]);
}

function h_me_avatar_delete(Request $request): ApiResponse
{
    $userId = $request->userId();
    avatar_remove($userId);
    return ok(['user' => user_out(find_user($userId))]);
}

function h_user_avatar_get(Request $request): FileResponse
{
    $id = parse_id_segment($request->params['id'] ?? '');
    if ($id === null) {
        fail(400, 'bad_request', 'Ungültige Personen-ID.');
    }
    $row = q_one('SELECT avatar_sha256, avatar_mime FROM users WHERE id = ?', [$id]);
    $sha = $row['avatar_sha256'] ?? null;
    $mime = $row['avatar_mime'] ?? null;
    if ($row === null || !blob_is_hash($sha) || !is_string($mime) || !isset(SP_AVATAR_TYPES[$mime])) {
        fail_not_found('Kein Profilbild vorhanden.');
    }
    $path = blob_path($sha);
    $size = is_file($path) ? filesize($path) : false;
    if ($size === false) {
        error_log('[sessionplan] Profilbild-Datei fehlt: ' . $sha);
        fail_not_found('Kein Profilbild vorhanden.');
    }
    // Nur eine Anfrage mit der aktuellen Version darf lange gecacht werden;
    // ohne oder mit alter Version immer neu prüfen (ETag → 304).
    $version = $request->query('v');
    $cacheControl = is_string($version) && hash_equals(avatar_version($sha), $version)
        ? SP_AVATAR_CACHE_IMMUTABLE
        : null;
    return new FileResponse($path, $size, $mime, 'avatar.' . SP_AVATAR_TYPES[$mime], $sha, 'inline', $cacheControl);
}

function h_admin_user_avatar_delete(Request $request): ApiResponse
{
    $targetId = admin_target_id($request);
    if (!avatar_remove($targetId)) {
        fail_not_found('Person nicht gefunden.');
    }
    return ok(['user' => admin_user_out(find_user($targetId))]);
}
