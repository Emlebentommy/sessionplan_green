<?php
/**
 * /api/me* – eigenes Konto, Einstellungen (prefs), Bibliothek, Personensuche.
 */

declare(strict_types=1);

const SP_PREFS_MAX = 64 * 1024;
const SP_LIBRARY_MAX = 1024 * 1024;

function h_me_get(Request $request): ApiResponse
{
    return ok(['user' => user_out($request->user), 'prefs' => user_prefs_out($request->user)]);
}

function h_me_patch(Request $request): ApiResponse
{
    $body = $request->json();
    $userId = $request->userId();
    $errors = [];
    $updates = [];
    if (has_prop($body, 'name')) {
        $name = v_name(prop($body, 'name'), 'name', $errors);
        if ($name !== null) {
            $updates['name'] = $name;
        }
    }
    if (has_prop($body, 'email')) {
        $email = v_email(prop($body, 'email'), 'email', $errors);
        if ($email !== null) {
            if (email_taken($email, $userId)) {
                $errors['email'] = 'Diese E-Mail-Adresse ist bereits vergeben.';
            } else {
                $updates['email'] = $email;
            }
        }
    }
    throw_if_errors($errors);

    if ($updates !== []) {
        user_update($userId, $updates);
    }
    return ok(['user' => user_out(find_user($userId))]);
}

/**
 * Aktualisiert erlaubte Spalten einer Person.
 *
 * @param array<string,mixed> $updates Spalte => Wert (Spalten aus dem Code)
 */
function user_update(int $userId, array $updates): void
{
    $allowed = ['name', 'email', 'role', 'is_active', 'password_hash', 'prefs_json'];
    $sets = [];
    $params = [];
    foreach ($updates as $column => $value) {
        if (!in_array($column, $allowed, true)) {
            throw new LogicException('Spalte nicht erlaubt: ' . $column);
        }
        $sets[] = $column . ' = ?';
        $params[] = $value;
    }
    $sets[] = 'updated_at = ?';
    $params[] = now_iso();
    $params[] = $userId;
    try {
        q('UPDATE users SET ' . implode(', ', $sets) . ' WHERE id = ?', $params);
    } catch (PDOException $e) {
        if (is_unique_violation($e)) {
            fail_validation(['email' => 'Diese E-Mail-Adresse ist bereits vergeben.']);
        }
        throw $e;
    }
}

function h_me_password(Request $request): ApiResponse
{
    $userId = $request->userId();
    $buckets = [rl_bucket('password', 'user', (string) $userId)];
    rl_guard($buckets, static function () use ($request, $userId): void {
        $body = $request->json(SP_AUTH_BODY_LIMIT);
        $current = prop($body, 'currentPassword');
        $errors = [];
        if (!is_string($current) || !password_verify($current, (string) $request->user['password_hash'])) {
            $errors['currentPassword'] = 'Das aktuelle Passwort ist falsch.';
        }
        $new = v_password(prop($body, 'newPassword'), 'newPassword', $errors);
        throw_if_errors($errors);

        db_tx(static function () use ($request, $userId, $new): void {
            user_update($userId, ['password_hash' => sp_password_hash($new)]);
            logins_delete_for_user($userId, (string) $request->login['token_hash']);
            // Offene Reset-Links (z. B. von einer Admin-Person erzeugt) verfallen.
            q('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL', [$userId]);
            // Wie andere Anmeldungen enden auch KI-Verbindungen und
            // Zugriffstoken – sonst überlebt ein entwendetes Token den
            // Passwortwechsel, den man nach einem Verdacht vornimmt.
            mcp_grants_delete_for_user($userId);
        });
    });
    return ok(['ok' => true]);
}

function h_me_prefs_put(Request $request): ApiResponse
{
    $prefs = $request->json(SP_PREFS_MAX);
    $json = json_encode_input($prefs);
    if (strlen($json) > SP_PREFS_MAX) {
        throw payload_too_large(SP_PREFS_MAX);
    }
    user_update($request->userId(), ['prefs_json' => $json]);
    return ok(['prefs' => json_decode_stored($json)]);
}

function h_me_library_get(Request $request): ApiResponse
{
    $row = q_one('SELECT data_json, updated_at FROM user_library WHERE user_id = ?', [$request->userId()]);
    return ok([
        'library' => $row !== null ? json_decode_stored((string) $row['data_json']) : null,
        'updatedAt' => $row !== null ? (string) $row['updated_at'] : null,
    ]);
}

function h_me_library_put(Request $request): ApiResponse
{
    $body = $request->json(SP_LIBRARY_MAX + 16 * 1024);
    $library = prop($body, 'library');
    if (!$library instanceof stdClass) {
        fail_validation(['library' => 'library muss ein JSON-Objekt sein.']);
    }
    $json = json_encode_input($library);
    if (strlen($json) > SP_LIBRARY_MAX) {
        throw payload_too_large(SP_LIBRARY_MAX);
    }
    $now = now_iso();
    db_upsert('user_library', ['user_id'], [
        'user_id' => $request->userId(),
        'data_json' => $json,
        'updated_at' => $now,
    ], ['data_json', 'updated_at']);
    return ok(['updatedAt' => $now]);
}

/** Escaped %, _ und das Escape-Zeichen ! für LIKE … ESCAPE '!'. */
function like_escape(string $value): string
{
    return strtr($value, ['!' => '!!', '%' => '!%', '_' => '!_']);
}

function h_users_search(Request $request): ApiResponse
{
    $q = mb_strtolower(trim((string) ($request->query('q') ?? '')));
    $q = str_clip($q, 100);
    $params = [$request->userId()];
    $sql = 'SELECT id, name, email, avatar_sha256 FROM users WHERE is_active = 1 AND id <> ?';
    if ($q !== '') {
        $pattern = '%' . like_escape($q) . '%';
        $sql .= ' AND (' . sql_lower('name') . " LIKE ? ESCAPE '!' OR email LIKE ? ESCAPE '!')";
        $params[] = $pattern;
        $params[] = $pattern;
    }
    $sql .= ' ORDER BY ' . sql_lower('name') . ', id LIMIT 20';
    $users = array_map(static fn (array $u): array => [
        'id' => (int) $u['id'],
        'name' => (string) $u['name'],
        'email' => (string) $u['email'],
        'avatarUrl' => avatar_url((int) $u['id'], $u['avatar_sha256']),
    ], q_all($sql, $params));
    return ok(['users' => $users]);
}
