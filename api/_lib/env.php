<?php
/**
 * Konfiguration: minimaler .env-Loader ohne Abhängigkeiten plus Getter.
 *
 * Suchreihenfolge (die erste gefundene Datei gewinnt):
 *   1. <Verzeichnis über dem Webroot>/.env   (deployt: neben public_html)
 *   2. api/.env                               (Fallback, z. B. lokal)
 *
 * Echte Umgebungsvariablen (getenv) haben immer Vorrang und werden nicht
 * überschrieben.
 */

declare(strict_types=1);

/**
 * @param list<string>|null $searchPaths Override für Tests.
 */
function sp_env_load(?array $searchPaths = null): void
{
    static $loaded = false;
    if ($loaded) {
        return;
    }
    $loaded = true;

    $searchPaths ??= [
        dirname(SP_WEBROOT) . '/.env',
        SP_API_DIR . '/.env',
    ];

    foreach ($searchPaths as $file) {
        if (!is_file($file) || !is_readable($file)) {
            continue;
        }
        $lines = file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
        if (!is_array($lines)) {
            continue;
        }
        foreach ($lines as $line) {
            $line = trim($line);
            if ($line === '' || $line[0] === '#') {
                continue;
            }
            if (str_starts_with($line, 'export ')) {
                $line = ltrim(substr($line, 7));
            }
            $eq = strpos($line, '=');
            if ($eq === false) {
                continue;
            }
            $key = trim(substr($line, 0, $eq));
            $value = trim(substr($line, $eq + 1));
            if (strlen($value) >= 2 && ($value[0] === '"' || $value[0] === "'") && substr($value, -1) === $value[0]) {
                $value = substr($value, 1, -1);
            }
            if ($key === '' || !preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/', $key) || getenv($key) !== false) {
                continue;
            }
            putenv($key . '=' . $value);
            $_ENV[$key] = $value;
        }
        break;
    }
}

function sp_env(string $key, string $default = ''): string
{
    $value = getenv($key);
    if ($value === false) {
        $value = $_ENV[$key] ?? null;
    }
    return is_string($value) && $value !== '' ? $value : $default;
}

function sp_is_dev(): bool
{
    return sp_env('SP_ENV', 'production') === 'development';
}

/** Absoluter Pfad des Datenverzeichnisses (SQLite, Lock-Dateien). */
function sp_data_dir(): string
{
    $configured = sp_env('SP_DATA_DIR');
    if ($configured === '') {
        return dirname(SP_WEBROOT) . '/sessionplan-data';
    }
    if ($configured[0] === '/' || preg_match('#^[A-Za-z]:[\\\\/]#', $configured)) {
        return rtrim($configured, '/\\') ?: '/';
    }
    // Relative Angaben beziehen sich auf das Verzeichnis über api/ (lokal die
    // Repo-Wurzel), unabhängig vom Arbeitsverzeichnis des PHP-Prozesses.
    $relative = preg_replace('#^\./#', '', $configured) ?? $configured;
    return rtrim(SP_WEBROOT . '/' . $relative, '/');
}

function sp_setup_token(): string
{
    return sp_env('SP_SETUP_TOKEN');
}

/** true, wenn Cookies mit Secure/__Host- gesetzt werden. */
function sp_secure_cookies(): bool
{
    if (sp_env('SP_FORCE_SECURE_COOKIE') === '1') {
        return true;
    }
    $https = $_SERVER['HTTPS'] ?? '';
    return is_string($https) && $https !== '' && strtolower($https) !== 'off';
}

/**
 * Client-IP für Rate-Limits und die Login-Liste. Standard ist REMOTE_ADDR.
 *
 * Ist SP_TRUSTED_PROXY_HEADER gesetzt (z. B. X-Forwarded-For), zählt der
 * Eintrag, den der eigene Proxy angehängt hat: bei SP_TRUSTED_PROXY_HOPS = 1
 * (Standard) der letzte, bei 2 der vorletzte usw. Weiter links stehende
 * Einträge kommen vom Client und sind frei fälschbar. Header mit nur einem
 * Wert (CF-Connecting-IP, X-Real-IP) funktionieren genauso.
 */
function sp_client_ip(): string
{
    $remote = $_SERVER['REMOTE_ADDR'] ?? '';
    $remote = is_string($remote) && $remote !== '' ? $remote : 'unknown';
    $header = sp_env('SP_TRUSTED_PROXY_HEADER');
    if ($header === '' || !preg_match('/^[A-Za-z0-9-]{1,64}$/', $header)) {
        return $remote;
    }
    $value = $_SERVER['HTTP_' . strtoupper(str_replace('-', '_', $header))] ?? '';
    if (!is_string($value)) {
        return $remote;
    }
    $entries = array_values(array_filter(array_map('trim', explode(',', $value)), static fn (string $e): bool => $e !== ''));
    if ($entries === []) {
        return $remote;
    }
    $entry = $entries[max(0, count($entries) - sp_trusted_proxy_hops())];
    return sp_parse_ip($entry) ?? $remote;
}

/** Anzahl vertrauenswürdiger Proxys, die den Header ergänzen (1–10, Standard 1). */
function sp_trusted_proxy_hops(): int
{
    $value = sp_env('SP_TRUSTED_PROXY_HOPS', '1');
    return ctype_digit($value) && (int) $value >= 1 && (int) $value <= 10 ? (int) $value : 1;
}

/**
 * IP aus einem Header-Eintrag; akzeptiert auch "1.2.3.4:5678",
 * "[2001:db8::1]:443" und "[2001:db8::1]". Sonst null.
 */
function sp_parse_ip(string $entry): ?string
{
    $entry = trim($entry, " \t\"");
    if (preg_match('/^\[([0-9A-Fa-f:.]+)\](?::[0-9]{1,5})?$/', $entry, $m)) {
        $entry = $m[1];
    } elseif (preg_match('/^([0-9]{1,3}(?:\.[0-9]{1,3}){3}):[0-9]{1,5}$/', $entry, $m)) {
        $entry = $m[1];
    }
    return filter_var($entry, FILTER_VALIDATE_IP) !== false ? $entry : null;
}

/**
 * Schlüssel für IP-Rate-Limits: IPv4 unverändert, IPv6 als /64-Präfix (ein
 * Anschluss bekommt meist ein ganzes /64 und könnte sonst beliebig wechseln),
 * IPv4-gemappte IPv6-Adressen als IPv4.
 */
function sp_rate_limit_ip_key(string $ip): string
{
    if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) === false) {
        return $ip;
    }
    $bin = inet_pton($ip);
    if ($bin === false || strlen($bin) !== 16) {
        return $ip;
    }
    if (str_starts_with($bin, str_repeat("\0", 10) . "\xFF\xFF")) {
        return (string) inet_ntop(substr($bin, 12));
    }
    return inet_ntop(substr($bin, 0, 8) . str_repeat("\0", 8)) . '/64';
}

/** Höchstzahl eigener Sessions je Person (SP_MAX_SESSIONS_PER_USER, 0 = unbegrenzt). */
function sp_max_sessions_per_user(): int
{
    $value = sp_env('SP_MAX_SESSIONS_PER_USER', '1000');
    return ctype_digit($value) && strlen($value) <= 9 ? (int) $value : 1000;
}

/**
 * Bytegröße aus der Konfiguration: ganze Zahl, optional mit K, M oder G
 * (Faktor 1024, z. B. "10M"). Ungültige Angaben → $default.
 */
function sp_env_bytes(string $key, int $default): int
{
    $bytes = sp_parse_bytes(sp_env($key));
    return $bytes ?? $default;
}

/** "12M" → 12582912; null bei ungültiger Angabe. Auch für php.ini-Werte. */
function sp_parse_bytes(string|false|null $value): ?int
{
    if (!is_string($value) || !preg_match('/^\s*(\d{1,15})\s*([KMG]?)B?\s*$/i', $value, $m)) {
        return null;
    }
    $factor = match (strtoupper($m[2])) {
        'K' => 1024,
        'M' => 1024 * 1024,
        'G' => 1024 * 1024 * 1024,
        default => 1,
    };
    return (int) $m[1] * $factor;
}

/** Konfigurierte Höchstgröße je Anhang (SP_ATTACHMENT_MAX_BYTES, 0 = Uploads aus). */
function sp_attachment_max_bytes_setting(): int
{
    return sp_env_bytes('SP_ATTACHMENT_MAX_BYTES', 10 * 1024 * 1024);
}

/** Summe aller Anhänge einer Session (SP_ATTACHMENT_SESSION_QUOTA, 0 = unbegrenzt). */
function sp_attachment_session_quota(): int
{
    return sp_env_bytes('SP_ATTACHMENT_SESSION_QUOTA', 100 * 1024 * 1024);
}

/** Speicher für Anhänge je Owner, dedupliziert (SP_ATTACHMENT_USER_QUOTA, 0 = unbegrenzt). */
function sp_attachment_user_quota(): int
{
    return sp_env_bytes('SP_ATTACHMENT_USER_QUOTA', 500 * 1024 * 1024);
}

/**
 * Karenzzeit in Sekunden, bevor nicht mehr verwendete Anhänge gelöscht
 * werden (SP_ATTACHMENT_GRACE_HOURS, Stunden, auch mit Nachkommastellen).
 */
function sp_attachment_grace_seconds(): int
{
    $value = sp_env('SP_ATTACHMENT_GRACE_HOURS', '168');
    if (!preg_match('/^\d{1,6}(\.\d{1,6})?$/', $value)) {
        $value = '168';
    }
    return (int) round((float) $value * 3600);
}
