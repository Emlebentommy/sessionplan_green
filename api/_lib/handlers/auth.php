<?php
/**
 * /api/auth/* – Startzustand, Ersteinrichtung, Login/Logout, Registrierung,
 * Passwort-Reset.
 */

declare(strict_types=1);

const SP_AUTH_BODY_LIMIT = 16 * 1024;
const SP_LOGIN_FAILED_MESSAGE = 'E-Mail oder Passwort ist falsch.';

function h_auth_state(Request $request): ApiResponse
{
    $settings = settings_get();
    $current = current_login();
    return ok([
        'setupRequired' => !users_exist(),
        'setupTokenRequired' => sp_setup_token() !== '',
        'registration' => $settings['registration'],
        'branding' => $settings['branding'],
        'user' => $current !== null ? user_out($current['user']) : null,
        'csrfToken' => $current !== null ? (string) $current['login']['csrf_token'] : null,
        'prefs' => $current !== null ? user_prefs_out($current['user']) : null,
        // Größte erlaubte Datei für Anhänge in Byte (0 = Uploads aus).
        'limits' => ['attachmentMaxBytes' => attachment_max_bytes()],
        // Passkey-Anmeldung möglich (SP_PUBLIC_URL gesetzt, nicht abgeschaltet).
        'passkeys' => ['enabled' => sp_passkeys_enabled()],
        // KI-Verbindung (MCP/OAuth) möglich (SP_PUBLIC_URL gesetzt, SP_MCP_ENABLED nicht 0).
        'mcp' => ['enabled' => sp_mcp_enabled()],
        // Funktionen dieses Servers, nach denen der Client Einstiege zeigt (Verlauf und Versionen).
        'features' => ['history' => true],
    ]);
}

function h_auth_setup(Request $request): ApiResponse
{
    $userId = rl_guard([rl_ip_bucket('setup')], static function () use ($request): int {
        if (users_exist()) {
            fail(409, 'setup_done', 'Die Ersteinrichtung ist bereits abgeschlossen.');
        }
        $body = $request->json(SP_AUTH_BODY_LIMIT);

        $expected = sp_setup_token();
        if ($expected !== '') {
            $given = prop($body, 'setupToken');
            if (!is_string($given) || !hash_equals($expected, $given)) {
                fail(403, 'forbidden', 'Das Setup-Token ist falsch.');
            }
        }

        $errors = [];
        $name = v_name(prop($body, 'name'), 'name', $errors);
        $email = v_email(prop($body, 'email'), 'email', $errors);
        $password = v_password(prop($body, 'password'), 'password', $errors);
        throw_if_errors($errors);

        return db_locked('users', static function () use ($name, $email, $password): int {
            if (users_exist()) {
                fail(409, 'setup_done', 'Die Ersteinrichtung ist bereits abgeschlossen.');
            }
            return user_insert($name, $email, $password, 'admin');
        });
    });

    $csrf = login_create($userId);
    return ok(['user' => user_out(find_user($userId)), 'csrfToken' => $csrf]);
}

function h_auth_login(Request $request): ApiResponse
{
    $body = $request->json(SP_AUTH_BODY_LIMIT);
    $email = normalize_email(prop($body, 'email'));
    $password = prop($body, 'password');

    $errors = [];
    if ($email === '') {
        $errors['email'] = 'Bitte gib deine E-Mail-Adresse an.';
    }
    if (!is_string($password) || $password === '') {
        $errors['password'] = 'Bitte gib dein Passwort an.';
    }
    throw_if_errors($errors);

    // Der Versuch wird vor der (langsamen) Passwortprüfung gezählt, damit auch
    // parallele Anfragen höchstens RL_MAX Prüfungen pro Fenster erreichen.
    $emailBucket = rl_bucket('login', 'email', $email);
    $user = rl_guard([rl_ip_bucket('login'), $emailBucket], static function () use ($email, $password): array {
        $user = mb_strlen($email) <= SP_EMAIL_MAX ? find_user_by_email($email) : null;
        // Auch für unbekannte E-Mails gleich viel rechnen (keine Zeitunterschiede).
        $valid = sp_password_verify($password, $user !== null ? (string) $user['password_hash'] : null);
        if ($user === null || !$valid || !(int) $user['is_active']) {
            fail(401, 'unauthenticated', SP_LOGIN_FAILED_MESSAGE);
        }
        return $user;
    });

    if (sp_password_needs_rehash((string) $user['password_hash'])) {
        q('UPDATE users SET password_hash = ? WHERE id = ?', [sp_password_hash($password), $user['id']]);
    }
    rl_clear([$emailBucket]);

    $csrf = login_create((int) $user['id']);
    return ok(['user' => user_out(find_user((int) $user['id'])), 'csrfToken' => $csrf]);
}

function h_auth_logout(Request $request): ApiResponse
{
    q('DELETE FROM logins WHERE token_hash = ?', [$request->login['token_hash']]);
    clear_login_cookies();
    return ok(['ok' => true]);
}

/**
 * @return array<string,mixed>|null gültige, unbenutzte Einladung
 */
function invite_find_valid(string $token): ?array
{
    if (!is_token_format($token)) {
        return null;
    }
    $invite = q_one('SELECT * FROM invites WHERE token_hash = ?', [token_hash($token)]);
    if ($invite === null || $invite['used_at'] !== null || (string) $invite['expires_at'] <= now_iso()) {
        return null;
    }
    return $invite;
}

function h_auth_register(Request $request): ApiResponse
{
    // Erst die IP, nach dem Lesen des Bodys zusätzlich die E-Mail – so zählen
    // auch Anfragen mit ungültigem Body (400) als Fehlversuch.
    $userId = rl_guard([rl_ip_bucket('register')], static function () use ($request): int {
        $body = $request->json(SP_AUTH_BODY_LIMIT);
        $emailRaw = normalize_email(prop($body, 'email'));
        $emailBuckets = $emailRaw !== '' ? [rl_bucket('register', 'email', $emailRaw)] : [];
        return rl_guard($emailBuckets, static fn (): int => register_user($body));
    });

    $csrf = login_create($userId);
    return ok(['user' => user_out(find_user($userId)), 'csrfToken' => $csrf]);
}

/** Prüft die Registrierungsdaten und legt die Person an; liefert die ID. */
function register_user(stdClass $body): int
{
    $inviteToken = prop($body, 'inviteToken');
    $hasInvite = is_string($inviteToken) && $inviteToken !== '';

    $errors = [];
    $name = v_name(prop($body, 'name'), 'name', $errors);
    $email = v_email(prop($body, 'email'), 'email', $errors);
    $password = v_password(prop($body, 'password'), 'password', $errors);

    $invite = null;
    if ($hasInvite) {
        $invite = invite_find_valid($inviteToken);
        if ($invite === null) {
            $errors['inviteToken'] = 'Die Einladung ist ungültig, abgelaufen oder wurde bereits verwendet.';
        } elseif ($email !== null && $invite['email'] !== null && $invite['email'] !== $email) {
            $errors['email'] = 'Die E-Mail-Adresse passt nicht zur Einladung.';
        }
    } else {
        $registration = settings_get()['registration'];
        if ($registration['mode'] !== 'open') {
            fail_forbidden('Eine Registrierung ist nur mit Einladung möglich.');
        }
        if ($email !== null && $registration['allowedDomains'] !== []
            && !in_array(email_domain($email), $registration['allowedDomains'], true)) {
            $errors['email'] = 'Mit dieser E-Mail-Domain ist keine Registrierung möglich.';
        }
    }
    if ($email !== null && !isset($errors['email']) && email_taken($email)) {
        $errors['email'] = 'Diese E-Mail-Adresse ist bereits registriert.';
    }
    throw_if_errors($errors);

    return db_locked('users', static function () use ($name, $email, $password, $invite): int {
        $userId = user_insert($name, $email, $password, $invite !== null ? (string) $invite['role'] : 'user');
        if ($invite !== null) {
            // Einmalig: nur eine Transaktion kann die Einladung verbrauchen.
            $now = now_iso();
            $used = q('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?',
                [$now, $userId, $invite['id'], $now])->rowCount();
            if ($used !== 1) {
                fail_validation(['inviteToken' => 'Die Einladung ist ungültig, abgelaufen oder wurde bereits verwendet.']);
            }
        }
        return $userId;
    });
}

function h_auth_invite_info(Request $request): ApiResponse
{
    $invite = invite_find_valid($request->params['token'] ?? '');
    return ok([
        'valid' => $invite !== null,
        'email' => $invite['email'] ?? null,
        'role' => $invite['role'] ?? null,
    ]);
}

/**
 * @return array<string,mixed>|null gültiger Reset inkl. email der Person
 */
function reset_find_valid(string $token): ?array
{
    if (!is_token_format($token)) {
        return null;
    }
    $reset = q_one('SELECT r.token_hash, r.user_id, r.expires_at, r.used_at, u.email, u.is_active
                    FROM password_resets r JOIN users u ON u.id = r.user_id
                    WHERE r.token_hash = ?', [token_hash($token)]);
    if ($reset === null || $reset['used_at'] !== null || (string) $reset['expires_at'] <= now_iso() || !(int) $reset['is_active']) {
        return null;
    }
    return $reset;
}

function h_auth_reset_info(Request $request): ApiResponse
{
    $reset = reset_find_valid($request->params['token'] ?? '');
    return ok(['valid' => $reset !== null, 'email' => $reset['email'] ?? null]);
}

function h_auth_reset(Request $request): ApiResponse
{
    $userId = rl_guard([rl_ip_bucket('reset')], static function () use ($request): int {
        $body = $request->json(SP_AUTH_BODY_LIMIT);
        $token = prop($body, 'token');
        $errors = [];
        $reset = is_string($token) ? reset_find_valid($token) : null;
        if ($reset === null) {
            $errors['token'] = 'Der Link ist ungültig, abgelaufen oder wurde bereits verwendet.';
        }
        $password = v_password(prop($body, 'password'), 'password', $errors);
        throw_if_errors($errors);

        return db_locked('users', static function () use ($reset, $password): int {
            $now = now_iso();
            $used = q('UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?',
                [$now, $reset['token_hash'], $now])->rowCount();
            if ($used !== 1) {
                fail_validation(['token' => 'Der Link ist ungültig, abgelaufen oder wurde bereits verwendet.']);
            }
            $userId = (int) $reset['user_id'];
            q('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?',
                [sp_password_hash($password), $now, $userId]);
            q('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL', [$userId]);
            logins_delete_for_user($userId);
            // Ein Reset kann einer Kontoübernahme folgen: KI-Verbindungen und Zugriffstoken widerrufen.
            mcp_grants_delete_for_user($userId);
            return $userId;
        });
    });

    $csrf = login_create($userId);
    return ok(['user' => user_out(find_user($userId)), 'csrfToken' => $csrf]);
}
