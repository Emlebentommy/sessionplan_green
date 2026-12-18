<?php
/**
 * Login-Cookies, Logins (Token-Hash in der DB), CSRF und Zugriffsprüfungen.
 */

declare(strict_types=1);

const SP_COOKIE_SECURE = '__Host-sp_session';
const SP_COOKIE_PLAIN = 'sp_session';
const LOGIN_TTL = 30 * 86400;          // 30 Tage, gleitend
const LOGIN_TOUCH_INTERVAL = 3600;     // höchstens einmal pro Stunde verlängern

/**
 * Optionen für password_hash(): PHP-Standard (bcrypt, Kosten 10 bzw. 12 ab
 * PHP 8.4) oder SP_PASSWORD_COST (10–15). Ältere Hashes werden beim Login
 * neu berechnet.
 *
 * @return array<string,int>
 */
function sp_password_options(): array
{
    $cost = sp_env('SP_PASSWORD_COST');
    if ($cost !== '' && ctype_digit($cost) && (int) $cost >= 10 && (int) $cost <= 15 && PASSWORD_DEFAULT === PASSWORD_BCRYPT) {
        return ['cost' => (int) $cost];
    }
    return [];
}

function sp_password_hash(string $password): string
{
    return password_hash($password, PASSWORD_DEFAULT, sp_password_options());
}

function sp_password_needs_rehash(string $hash): bool
{
    return password_needs_rehash($hash, PASSWORD_DEFAULT, sp_password_options());
}

/**
 * Prüft ein Passwort. Ohne Hash (unbekannte E-Mail) wird stattdessen ein Hash
 * mit den aktuellen Parametern berechnet: gleiche Arbeit wie password_verify()
 * gegen einen aktuellen Hash, damit die Antwortzeit nichts über existierende
 * Konten verrät – auch wenn sich die Standardkosten ändern (PHP 8.4: 10 → 12).
 * Gehasht wird ein fester Text: Die Laufzeit von bcrypt hängt nicht vom
 * Passwort ab, und password_hash() würde bei NUL-Bytes eine Exception werfen
 * (password_verify() liefert dort nur false).
 */
function sp_password_verify(string $password, ?string $hash): bool
{
    if ($hash === null) {
        sp_password_hash('sessionplan-timing-dummy');
        return false;
    }
    return password_verify($password, $hash);
}

function login_cookie_name(): string
{
    return sp_secure_cookies() ? SP_COOKIE_SECURE : SP_COOKIE_PLAIN;
}

/**
 * Token aus dem Cookie. Im Secure-Modus nur __Host-sp_session (verhindert,
 * dass ein über eine Subdomain gesetztes sp_session-Cookie einen Login
 * unterschiebt). Ohne HTTPS werden beide Namen gelesen, falls ein Proxy die
 * TLS-Erkennung verdeckt.
 */
function login_cookie_token(): ?string
{
    $names = sp_secure_cookies() ? [SP_COOKIE_SECURE] : [SP_COOKIE_SECURE, SP_COOKIE_PLAIN];
    foreach ($names as $name) {
        $value = $_COOKIE[$name] ?? null;
        if (is_token_format($value)) {
            return $value;
        }
    }
    return null;
}

function set_login_cookie(string $token): void
{
    setcookie(login_cookie_name(), $token, [
        'expires' => time() + LOGIN_TTL,
        'path' => '/',
        'secure' => sp_secure_cookies(),
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}

function clear_login_cookies(): void
{
    $names = [login_cookie_name()];
    foreach ([SP_COOKIE_SECURE, SP_COOKIE_PLAIN] as $name) {
        if (isset($_COOKIE[$name])) {
            $names[] = $name;
        }
    }
    foreach (array_unique($names) as $name) {
        setcookie($name, '', [
            'expires' => 1,
            'path' => '/',
            'secure' => $name === SP_COOKIE_SECURE || sp_secure_cookies(),
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
    }
}

/**
 * Legt einen neuen Login an, setzt das Cookie und liefert das CSRF-Token.
 * Ein evtl. vorhandener Login dieses Browsers wird verworfen (keine Fixation).
 */
function login_create(int $userId): string
{
    $old = login_cookie_token();
    if ($old !== null) {
        q('DELETE FROM logins WHERE token_hash = ?', [token_hash($old)]);
    }

    $token = random_token();
    $csrf = random_token();
    $now = time();
    $userAgent = $_SERVER['HTTP_USER_AGENT'] ?? '';
    $userAgent = is_string($userAgent) ? str_clip(preg_replace('/[\x00-\x1F\x7F]/', '', mb_scrub($userAgent, 'UTF-8')) ?? '', 255) : '';

    q('INSERT INTO logins (token_hash, user_id, csrf_token, created_at, last_seen_at, expires_at, user_agent, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        token_hash($token), $userId, $csrf, now_iso($now), now_iso($now), now_iso($now + LOGIN_TTL),
        $userAgent === '' ? null : $userAgent, substr(sp_client_ip(), 0, 45),
    ]);
    q('UPDATE users SET last_login_at = ? WHERE id = ?', [now_iso($now), $userId]);
    q('DELETE FROM logins WHERE expires_at < ?', [now_iso($now)]);

    set_login_cookie($token);
    return $csrf;
}

/**
 * Aktueller Login inkl. Person oder null. Verlängert die Gültigkeit
 * höchstens einmal pro Stunde.
 *
 * @return array{login: array<string,mixed>, user: array<string,mixed>}|null
 */
function current_login(): ?array
{
    static $resolved = false;
    static $result = null;
    if ($resolved) {
        return $result;
    }
    $resolved = true;

    $token = login_cookie_token();
    if ($token === null) {
        if (isset($_COOKIE[SP_COOKIE_SECURE]) || isset($_COOKIE[SP_COOKIE_PLAIN])) {
            clear_login_cookies(); // unbrauchbares Cookie entfernen
        }
        return null;
    }
    $hash = token_hash($token);
    $row = q_one('SELECT l.token_hash, l.csrf_token, l.created_at, l.last_seen_at, l.expires_at, l.user_id
                  FROM logins l WHERE l.token_hash = ?', [$hash]);
    $now = time();
    if ($row === null || (string) $row['expires_at'] <= now_iso($now)) {
        if ($row !== null) {
            q('DELETE FROM logins WHERE token_hash = ?', [$hash]);
        }
        clear_login_cookies();
        return null;
    }
    $user = find_user((int) $row['user_id']);
    if ($user === null || !(int) $user['is_active']) {
        q('DELETE FROM logins WHERE token_hash = ?', [$hash]);
        clear_login_cookies();
        return null;
    }

    if (iso_to_ts((string) $row['last_seen_at']) < $now - LOGIN_TOUCH_INTERVAL) {
        q('UPDATE logins SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?',
            [now_iso($now), now_iso($now + LOGIN_TTL), $hash]);
        set_login_cookie($token);
    }

    $result = ['login' => $row, 'user' => $user];
    return $result;
}

/** 401, wenn nicht angemeldet; setzt sonst $request->user/login. */
function require_login(Request $request): void
{
    $current = current_login();
    if ($current === null) {
        fail(401, 'unauthenticated', 'Bitte melde dich an.');
    }
    $request->login = $current['login'];
    $request->user = $current['user'];
}

function require_csrf(Request $request): void
{
    $header = $request->header('X-CSRF-Token');
    $expected = (string) ($request->login['csrf_token'] ?? '');
    if ($header === null || $expected === '' || !hash_equals($expected, $header)) {
        fail(403, 'csrf', 'Sicherheitsprüfung fehlgeschlagen. Bitte lade die Seite neu.');
    }
}

function require_xrw(Request $request): void
{
    $header = $request->header('X-Requested-With');
    if ($header === null || strtolower(trim($header)) !== 'sessionplan') {
        fail(403, 'csrf', 'Sicherheitsprüfung fehlgeschlagen. Bitte lade die Seite neu.');
    }
}

function require_admin(Request $request): void
{
    if (($request->user['role'] ?? '') !== 'admin') {
        fail_forbidden('Nur für Admins.');
    }
}

/** Beendet alle Logins einer Person, optional außer einem. */
function logins_delete_for_user(int $userId, ?string $exceptTokenHash = null): void
{
    if ($exceptTokenHash === null) {
        q('DELETE FROM logins WHERE user_id = ?', [$userId]);
    } else {
        q('DELETE FROM logins WHERE user_id = ? AND token_hash <> ?', [$userId, $exceptTokenHash]);
    }
}
