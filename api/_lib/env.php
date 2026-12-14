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
 * Client-IP für Rate-Limits. Standard ist REMOTE_ADDR; nur wenn
 * SP_TRUSTED_PROXY_HEADER gesetzt ist, wird die erste IP aus diesem Header
 * verwendet (der Proxy muss den Header selbst setzen/überschreiben).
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
    if (!is_string($value) || $value === '') {
        return $remote;
    }
    $first = trim(explode(',', $value)[0]);
    return filter_var($first, FILTER_VALIDATE_IP) !== false ? $first : $remote;
}
