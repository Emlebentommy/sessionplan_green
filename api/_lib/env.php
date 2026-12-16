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
 * Anschluss bekommt meist ein ganzes /64 und könnte sonst beliebig wechseln;
 * $v6PrefixBits wählt ein anderes Präfix, z. B. 48),
 * IPv4-gemappte IPv6-Adressen als IPv4.
 */
function sp_rate_limit_ip_key(string $ip, int $v6PrefixBits = 64): string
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
    $bits = max(8, min(128, $v6PrefixBits));
    $bytes = intdiv($bits, 8);
    $prefix = substr($bin, 0, $bytes);
    if ($bits % 8 !== 0) {
        $prefix .= chr(ord($bin[$bytes]) & (0xFF << (8 - $bits % 8)) & 0xFF);
    }
    return (string) inet_ntop(str_pad($prefix, 16, "\0")) . '/' . $bits;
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

/**
 * Öffentliche Basis-URL der App (SP_PUBLIC_URL), z. B.
 * "https://sessionplan.example.org": Schema + Host (+ Port), ohne Pfad und
 * ohne Schrägstrich am Ende. Grundlage für Passkeys (Origin/RP-ID) und
 * MCP/OAuth (Issuer, Ressourcen-URL).
 *
 * - Gesetzt: wird geprüft und normalisiert (siehe sp_normalize_public_url()).
 *   Ungültig → null plus Hinweis im Fehlerprotokoll.
 * - Nicht gesetzt und SP_ENV=development: aus Schema und Host-Header der
 *   Anfrage abgeleitet (lokale Entwicklung, Tests).
 * - Nicht gesetzt in Produktion: null. Der Host-Header ist vom Client
 *   frei wählbar und wird dort nie verwendet.
 *
 * null bedeutet: Passkeys und MCP/OAuth sind aus.
 */
function sp_public_url(): ?string
{
    $configured = sp_env('SP_PUBLIC_URL');
    if ($configured !== '') {
        $url = sp_normalize_public_url($configured);
        if ($url === null) {
            sp_log_config_once('public_url', 'SP_PUBLIC_URL ist ungültig ("' . str_clip($configured, 200) . '"). '
                . 'Erwartet wird z. B. https://sessionplan.example.org (http nur für localhost, ohne Pfad). '
                . 'Passkeys und MCP sind deshalb ausgeschaltet.');
        }
        return $url;
    }
    if (!sp_is_dev()) {
        return null;
    }
    $host = $_SERVER['HTTP_HOST'] ?? '';
    if (!is_string($host) || $host === '') {
        return null;
    }
    return sp_normalize_public_url((sp_secure_cookies() ? 'https' : 'http') . '://' . $host);
}

/**
 * Prüft und normalisiert eine Basis-URL: nur http(s), Host als DNS-Name
 * (ASCII/Punycode) oder IP, optional Port; kein Pfad, keine Query, kein
 * Fragment, keine Zugangsdaten. Ein Schrägstrich am Ende wird entfernt,
 * Schema und Host werden kleingeschrieben, Standardports entfallen. http ist
 * nur für localhost, 127.0.0.1 und [::1] erlaubt (sichere Kontexte im
 * Browser). Sonst null.
 */
function sp_normalize_public_url(string $value): ?string
{
    $value = trim($value);
    if (str_ends_with($value, '/')) {
        $value = substr($value, 0, -1);
    }
    if (!preg_match('#^(https?)://(\[[0-9A-Fa-f:.]{2,45}\]|[A-Za-z0-9.-]{1,253})(?::([0-9]{1,5}))?$#Di', $value, $m)) {
        return null;
    }
    $scheme = strtolower($m[1]);
    $host = strtolower($m[2]);
    if ($host[0] === '[') {
        if (filter_var(substr($host, 1, -1), FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) === false) {
            return null;
        }
    } elseif (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) === false) {
        $label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
        if (!preg_match('/^' . $label . '(?:\.' . $label . ')*$/D', $host) || ctype_digit(str_replace('.', '', $host))) {
            return null; // kein gültiger Hostname (z. B. "1.2.3" oder "-x")
        }
    }
    $port = isset($m[3]) && $m[3] !== '' ? (int) $m[3] : null;
    if ($port !== null && ($port < 1 || $port > 65535)) {
        return null;
    }
    if ($scheme === 'http' && !in_array($host, ['localhost', '127.0.0.1', '[::1]'], true)) {
        return null;
    }
    if ($port === ($scheme === 'https' ? 443 : 80)) {
        $port = null;
    }
    return $scheme . '://' . $host . ($port !== null ? ':' . $port : '');
}

/** Host einer (normalisierten) Basis-URL ohne Port, IPv6 mit Klammern. */
function sp_public_url_host(string $url): string
{
    $host = (string) (parse_url($url, PHP_URL_HOST) ?? '');
    return strtolower($host);
}

/** Schreibt einen Konfigurationshinweis höchstens einmal pro Request ins Fehlerprotokoll. */
function sp_log_config_once(string $key, string $message): void
{
    static $logged = [];
    if (isset($logged[$key])) {
        return;
    }
    $logged[$key] = true;
    error_log('[sessionplan] ' . $message);
}

/**
 * WebAuthn Relying-Party-ID: SP_WEBAUTHN_RP_ID oder der Host von
 * sp_public_url(). SP_WEBAUTHN_RP_ID muss der Host selbst oder eine
 * übergeordnete Domain davon sein (Passkeys für mehrere Subdomains). IP-
 * Adressen sind keine gültigen RP-IDs (Browser lehnen sie ab). null =
 * Passkeys nicht möglich.
 */
function sp_webauthn_rp_id(): ?string
{
    $url = sp_public_url();
    if ($url === null) {
        return null;
    }
    $host = sp_public_url_host($url);
    if ($host === '' || $host[0] === '[' || filter_var($host, FILTER_VALIDATE_IP) !== false) {
        sp_log_config_once('rp_id_ip', 'Passkeys brauchen einen Hostnamen statt einer IP-Adresse (' . $host . '). '
            . 'Lokal bitte http://localhost:<port> verwenden.');
        return null;
    }
    $configured = strtolower(trim(sp_env('SP_WEBAUTHN_RP_ID')));
    if ($configured === '') {
        return $host;
    }
    $label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
    $valid = strlen($configured) <= 253
        && preg_match('/^' . $label . '(?:\.' . $label . ')*$/D', $configured) === 1
        && ($host === $configured || (str_contains($configured, '.') && str_ends_with($host, '.' . $configured)));
    if (!$valid) {
        sp_log_config_once('rp_id', 'SP_WEBAUTHN_RP_ID ("' . str_clip($configured, 100) . '") passt nicht zum Host von '
            . 'SP_PUBLIC_URL (' . $host . '). Passkeys sind deshalb ausgeschaltet.');
        return null;
    }
    return $configured;
}

/** Erlaubte Origins für WebAuthn (genau die öffentliche Basis-URL). */
function sp_webauthn_origins(): array
{
    $url = sp_public_url();
    return $url !== null ? [$url] : [];
}

/**
 * Passkeys an? Nur mit gültiger RP-ID, ext-openssl und ext-sodium und wenn
 * nicht per SP_PASSKEYS=0 abgeschaltet.
 */
function sp_passkeys_enabled(): bool
{
    if (in_array(strtolower(sp_env('SP_PASSKEYS', '1')), ['0', 'false', 'off', 'no'], true)) {
        return false;
    }
    if (!function_exists('openssl_verify') || !function_exists('sodium_crypto_sign_verify_detached')) {
        sp_log_config_once('passkey_ext', 'Passkeys brauchen die PHP-Erweiterungen openssl und sodium.');
        return false;
    }
    return sp_webauthn_rp_id() !== null;
}

// ── MCP / OAuth (Konfiguration; Logik in oauth.php und mcp/) ─────────────────

/** Schalter: "0", "false", "off" oder "no" = aus, alles andere (auch leer) = Standard. */
function sp_env_flag(string $key, bool $default): bool
{
    $value = strtolower(trim(sp_env($key)));
    if ($value === '') {
        return $default;
    }
    return !in_array($value, ['0', 'false', 'off', 'no'], true);
}

/**
 * MCP-Server, OAuth und persönliche Zugriffstoken an? Braucht eine gültige
 * öffentliche Basis-URL (sp_public_url(): Issuer und Ressourcen-URL hängen
 * daran) und lässt sich mit SP_MCP_ENABLED=0 abschalten.
 */
function sp_mcp_enabled(): bool
{
    return sp_env_flag('SP_MCP_ENABLED', true) && sp_public_url() !== null;
}

/** Dynamische Client-Registrierung (RFC 7591) erlaubt? SP_OAUTH_DCR=0 schaltet sie ab. */
function sp_oauth_dcr_enabled(): bool
{
    return sp_env_flag('SP_OAUTH_DCR', true);
}

/** Client-ID-Metadatendokumente (CIMD) erlaubt? Braucht ext-curl; SP_OAUTH_CIMD=0 schaltet sie ab. */
function sp_oauth_cimd_enabled(): bool
{
    return sp_env_flag('SP_OAUTH_CIMD', true) && function_exists('curl_init');
}

/**
 * Optionale Liste erlaubter Hosts für CIMD-Client-IDs (SP_OAUTH_CIMD_HOSTS,
 * kommagetrennt, z. B. "claude.ai,chatgpt.com"). Leer = jeder öffentliche Host.
 *
 * @return list<string>
 */
function sp_oauth_cimd_hosts(): array
{
    $hosts = [];
    foreach (explode(',', sp_env('SP_OAUTH_CIMD_HOSTS')) as $host) {
        $host = strtolower(trim($host));
        if ($host !== '') {
            $hosts[] = $host;
        }
    }
    return array_values(array_unique($hosts));
}

/**
 * Nur mit SP_ENV=development: erlaubt CIMD-URLs der Form
 * http://127.0.0.1:<port>/… (bzw. localhost, [::1]) für Tests.
 */
function sp_oauth_dev_insecure_cimd(): bool
{
    return sp_is_dev() && sp_env_flag('SP_OAUTH_DEV_INSECURE_CIMD', false);
}

/**
 * Zusätzlich erlaubte Origin-Header für /api/mcp (SP_MCP_ALLOWED_ORIGINS,
 * kommagetrennt, z. B. "http://localhost:6274" für den MCP Inspector).
 * Ungültige Einträge werden ignoriert.
 *
 * @return list<string>
 */
function sp_mcp_allowed_origins_extra(): array
{
    $origins = [];
    foreach (explode(',', sp_env('SP_MCP_ALLOWED_ORIGINS')) as $origin) {
        $normalized = sp_origin_normalize(trim($origin));
        if ($normalized !== null) {
            $origins[] = $normalized;
        }
    }
    return array_values(array_unique($origins));
}

/** "HTTPS://Example.org:443/" → "https://example.org"; null, wenn kein Origin (Schema + Host [+ Port]). */
function sp_origin_normalize(string $value): ?string
{
    if (str_ends_with($value, '/')) {
        $value = substr($value, 0, -1);
    }
    if (!preg_match('#^(https?)://(\[[0-9A-Fa-f:.]{2,45}\]|[A-Za-z0-9.-]{1,253})(?::([0-9]{1,5}))?$#Di', $value, $m)) {
        return null;
    }
    $scheme = strtolower($m[1]);
    $port = isset($m[3]) && $m[3] !== '' ? (int) $m[3] : null;
    if ($port !== null && ($port < 1 || $port > 65535)) {
        return null;
    }
    if ($port === ($scheme === 'https' ? 443 : 80)) {
        $port = null;
    }
    return $scheme . '://' . strtolower($m[2]) . ($port !== null ? ':' . $port : '');
}

// ── E-Mail-Versand (Konfiguration; Logik in mail.php und smtp.php) ───────────

/** E-Mail-Versand grundsätzlich erlaubt? SP_MAIL_ENABLED=0 schaltet ihn hart ab. */
function sp_mail_enabled(): bool
{
    return sp_env_flag('SP_MAIL_ENABLED', true);
}

/** PEM-Datei mit vertrauenswürdigen Zertifikaten für SMTP (SP_SMTP_CA_FILE), sonst null (System-CAs). */
function sp_smtp_ca_file(): ?string
{
    $file = sp_env('SP_SMTP_CA_FILE');
    return $file !== '' ? $file : null;
}

/** Gesamtfrist je E-Mail in Sekunden (SP_SMTP_TIMEOUT, 2–120, Standard 30). */
function sp_smtp_timeout(): int
{
    $value = sp_env('SP_SMTP_TIMEOUT', '30');
    return ctype_digit($value) && (int) $value >= 2 && (int) $value <= 120 ? (int) $value : 30;
}

/** Höchstzahl E-Mails je 24 Stunden für die ganze Instanz (SP_MAIL_DAILY_LIMIT, 0 = unbegrenzt). */
function sp_mail_daily_limit(): int
{
    $value = sp_env('SP_MAIL_DAILY_LIMIT', '200');
    return ctype_digit($value) && strlen($value) <= 9 ? (int) $value : 200;
}

/**
 * Speicher für gespeicherte Versionen je Session, komprimiert
 * (SP_VERSIONS_SESSION_QUOTA, Standard 25M, 0 = unbegrenzt; history.php).
 */
function sp_versions_session_quota(): int
{
    return sp_env_bytes('SP_VERSIONS_SESSION_QUOTA', 25 * 1024 * 1024);
}

/**
 * Aufbewahrung des Aktivitätsprotokolls in Tagen (SP_ACTIVITY_RETENTION_DAYS,
 * Standard 365, mindestens 30; 0 = unbegrenzt aufbewahren).
 */
function sp_activity_retention_days(): int
{
    $value = sp_env('SP_ACTIVITY_RETENTION_DAYS', '365');
    if (!ctype_digit($value) || strlen($value) > 6) {
        return 365;
    }
    $days = (int) $value;
    return $days === 0 ? 0 : max(30, $days);
}

/** Zeitzone für Datumsangaben in E-Mails (SP_TIMEZONE, Standard Europe/Berlin). */
function sp_timezone(): string
{
    $value = sp_env('SP_TIMEZONE', 'Europe/Berlin');
    if (!in_array($value, timezone_identifiers_list(), true)) {
        sp_log_config_once('timezone', 'SP_TIMEZONE ("' . str_clip($value, 60) . '") ist keine gültige Zeitzone; verwendet wird Europe/Berlin.');
        return 'Europe/Berlin';
    }
    return $value;
}
