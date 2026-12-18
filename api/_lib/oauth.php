<?php
/**
 * OAuth 2.1-Autorisierungsserver und Token-Verwaltung für die MCP-Verbindung.
 *
 * - Issuer = sp_public_url() (ohne / am Ende), geschützte Ressource =
 *   Issuer + "/api/mcp" (RFC 8707: Tokens gelten nur dafür).
 * - Clients: CIMD (client_id ist eine https-URL mit Metadatendokument, primär)
 *   oder DCR (RFC 7591, Fallback). Nur öffentliche Clients
 *   (token_endpoint_auth_method "none"), PKCE S256 ist Pflicht.
 * - Tokens: Präfix + 43 Zeichen base64url; gespeichert wird nur der SHA-256-
 *   Hash. sp_ac_ = Autorisierungscode (120 s, einmalig), sp_at_ = Zugriffstoken
 *   (1 h), sp_rt_ = Refresh-Token (30 Tage, rotiert bei jeder Nutzung),
 *   sp_pat_ = persönliches Zugriffstoken (30–365 Tage).
 * - Grants (mcp_grants): eine OAuth-Verbindung oder ein PAT einer Person.
 *   Löschen eines Grants widerruft alle seine Tokens (Fremdschlüssel).
 *
 * Fehler der OAuth-Endpunkte haben das OAuth-Format { error, error_description }
 * (OAuthError); die Freigabe-Endpunkte für das Frontend das API-Format.
 */

declare(strict_types=1);

const OAUTH_SCOPES = ['sessions:read', 'sessions:write'];
const OAUTH_CODE_TTL = 120;
const OAUTH_ACCESS_TTL = 3600;
const OAUTH_REFRESH_TTL = 30 * 86400;
/** Parallele Refreshes desselben Tokens innerhalb dieser Sekunden gelten nicht als Missbrauch. */
const OAUTH_REFRESH_REUSE_GRACE = 30;
/** OAuth-Verbindungen ohne Nutzung werden nach so vielen Sekunden entfernt. */
const OAUTH_GRANT_IDLE_TTL = 90 * 86400;
/** DCR-Clients ohne Verbindung werden nach so vielen Sekunden ohne Nutzung entfernt. */
const OAUTH_DCR_IDLE_TTL = 30 * 86400;
/** DCR-Clients, die nie einen Code eingelöst haben, werden nach einem Tag entfernt. */
const OAUTH_DCR_UNUSED_TTL = 86400;
/** Höchstzahl nie genutzter DCR-Clients insgesamt (Speicherschutz; Registrierung ist offen). */
const OAUTH_DCR_UNUSED_MAX = 2000;
const OAUTH_AUDIT_TTL = 90 * 86400;
const OAUTH_BODY_LIMIT = 16 * 1024;
const OAUTH_CIMD_MAX_BYTES = 5120;
const OAUTH_CIMD_TTL_DEFAULT = 3600;
const OAUTH_CIMD_TTL_MIN = 300;
const OAUTH_CIMD_TTL_MAX = 86400;
/** Bei vorübergehenden Abruffehlern darf ein CIMD-Dokument so lange alt sein. */
const OAUTH_CIMD_STALE_MAX = 7 * 86400;
const OAUTH_REDIRECT_URI_MAX = 512;
/** Alle Weiterleitungen eines DCR-Clients zusammen (Zeichen). */
const OAUTH_REDIRECT_URIS_TOTAL_MAX = 4096;
const OAUTH_REDIRECT_URIS_MAX = 10;
const OAUTH_STATE_MAX = 2048;
const OAUTH_CLIENT_NAME_MAX = 100;
/** Letzte Nutzung (Grant) höchstens so oft in die Datenbank schreiben. */
const MCP_TOUCH_INTERVAL = 300;
const MCP_PAT_MAX_ACTIVE = 20;
const MCP_PAT_EXPIRY_DAYS = [30, 90, 180, 365];
const MCP_PAT_DEFAULT_DAYS = 90;
/** Aufräumen bei etwa jeder n-ten OAuth-/MCP-Anfrage. */
const OAUTH_CLEANUP_CHANCE = 50;

/**
 * Bekannte CIMD-Clients (Client-ID → angezeigter, geprüfter Name). Der Name im
 * Dokument selbst ist frei wählbar und gilt nie als geprüft.
 */
const OAUTH_KNOWN_CIMD_CLIENTS = [
    'https://claude.ai/oauth/mcp-oauth-client-metadata' => 'Claude (Anthropic)',
    'https://claude.ai/oauth/claude-code-client-metadata' => 'Claude Code (Anthropic)',
    'https://chatgpt.com/oauth/client.json' => 'ChatGPT (OpenAI)',
];
/** Weiterleitungen, an denen DCR-Clients als Claude bzw. ChatGPT erkannt werden. */
const OAUTH_CLAUDE_CALLBACKS = ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'];

/** Fehler im OAuth-Format (RFC 6749 §5.2): { error, error_description }. */
final class OAuthError extends RuntimeException
{
    /** @param array<string,string> $headers */
    public function __construct(
        public readonly int $status,
        public readonly string $error,
        string $description,
        public readonly array $headers = [],
    ) {
        parent::__construct($description);
    }
}

function oauth_fail(int $status, string $error, string $description, array $headers = []): never
{
    throw new OAuthError($status, $error, $description, $headers);
}

function oauth_log(string $message): void
{
    error_log('[sessionplan] oauth: ' . $message);
}

/** 404, wenn MCP/OAuth aus ist (SP_MCP_ENABLED=0 oder keine gültige SP_PUBLIC_URL). */
function mcp_require_enabled(): void
{
    if (!sp_mcp_enabled()) {
        fail_not_found('Die KI-Verbindung (MCP) ist auf diesem Server nicht aktiviert.');
    }
}

/** Issuer des Autorisierungsservers = SP_PUBLIC_URL (nur bei aktivem MCP aufrufen). */
function oauth_issuer(): string
{
    $url = sp_public_url();
    if ($url === null) {
        throw new LogicException('oauth_issuer() ohne gültige SP_PUBLIC_URL.');
    }
    return $url;
}

/** Kanonische URL der geschützten Ressource (MCP-Endpunkt). */
function mcp_resource_url(): string
{
    return oauth_issuer() . '/api/mcp';
}

/** URL des Protected-Resource-Metadata-Dokuments (RFC 9728) für /api/mcp. */
function mcp_resource_metadata_url(): string
{
    return oauth_issuer() . '/.well-known/oauth-protected-resource/api/mcp';
}

// ── Metadaten ────────────────────────────────────────────────────────────────

/** @return array<string,mixed> */
function oauth_protected_resource_metadata(): array
{
    return [
        'resource' => mcp_resource_url(),
        'authorization_servers' => [oauth_issuer()],
        'scopes_supported' => OAUTH_SCOPES,
        'bearer_methods_supported' => ['header'],
        'resource_name' => (string) (settings_get()['branding']['appName'] ?? 'Sessionplan'),
        'resource_documentation' => oauth_issuer() . '/settings/ai',
    ];
}

/** @return array<string,mixed> */
function oauth_authorization_server_metadata(): array
{
    $issuer = oauth_issuer();
    $metadata = [
        'issuer' => $issuer,
        'authorization_endpoint' => $issuer . '/oauth/authorize',
        'token_endpoint' => $issuer . '/api/oauth/token',
    ];
    if (sp_oauth_dcr_enabled()) {
        $metadata['registration_endpoint'] = $issuer . '/api/oauth/register';
    }
    $metadata += [
        'revocation_endpoint' => $issuer . '/api/oauth/revoke',
        'scopes_supported' => OAUTH_SCOPES,
        'response_types_supported' => ['code'],
        'response_modes_supported' => ['query'],
        'grant_types_supported' => ['authorization_code', 'refresh_token'],
        'token_endpoint_auth_methods_supported' => ['none'],
        'revocation_endpoint_auth_methods_supported' => ['none'],
        'code_challenge_methods_supported' => ['S256'],
        'client_id_metadata_document_supported' => sp_oauth_cimd_enabled(),
        'authorization_response_iss_parameter_supported' => true,
        'service_documentation' => $issuer . '/settings/ai',
    ];
    return $metadata;
}

// ── Scopes ───────────────────────────────────────────────────────────────────

/**
 * Bekannte Scopes in fester Reihenfolge; sessions:write schließt
 * sessions:read ein. Unbekannte Werte fallen weg.
 *
 * @param list<string> $scopes
 * @return list<string>
 */
function oauth_scopes_normalize(array $scopes): array
{
    $set = array_flip(array_filter($scopes, 'is_string'));
    if (isset($set['sessions:write'])) {
        $set['sessions:read'] = true;
    }
    return array_values(array_filter(OAUTH_SCOPES, static fn (string $s): bool => isset($set[$s])));
}

/** @return list<string> */
function oauth_scope_list(string $scope): array
{
    return array_values(array_filter(explode(' ', $scope), static fn (string $s): bool => $s !== ''));
}

/** @param list<string> $scopes */
function oauth_scope_string(array $scopes): string
{
    return implode(' ', oauth_scopes_normalize($scopes));
}

// ── Weiterleitungs-URIs ──────────────────────────────────────────────────────

function oauth_is_loopback_host(string $host): bool
{
    return in_array(strtolower($host), ['127.0.0.1', '[::1]', 'localhost'], true);
}

/**
 * Erlaubte Weiterleitung: nur Zeichen aus RFC 3986 (kein Leerzeichen, kein
 * Backslash, keine < > " { } | ^ `), ≤ 512 Zeichen, absolut, ohne Fragment und
 * Zugangsdaten; https (beliebiger Host) oder http nur für 127.0.0.1, [::1]
 * und localhost (RFC 8252). Eigene Schemata (cursor://…) sind nicht erlaubt
 * (MCP: „HTTPS oder localhost“). Der Host muss ein DNS-Name, eine
 * IPv4-Adresse in Punktschreibweise oder eine IPv6-Adresse in [] sein – so
 * lesen PHP und Browser (WHATWG-URL) denselben Host, und die Freigabeseite
 * zeigt den Host, zu dem der Browser wirklich geht.
 */
function oauth_redirect_uri_valid(mixed $uri): bool
{
    if (!is_string($uri) || $uri === '' || strlen($uri) > OAUTH_REDIRECT_URI_MAX
        || !preg_match("/^[A-Za-z0-9\\-._~:\\/?\\[\\]@!$&'()*+,;=%]+$/D", $uri) || str_contains($uri, '#')) {
        return false;
    }
    if (!preg_match('#^[A-Za-z][A-Za-z0-9+.-]*://([^/?]*)#', $uri, $m) || oauth_uri_authority_host($m[1]) === null) {
        return false;
    }
    $parts = parse_url($uri);
    if (!is_array($parts) || !isset($parts['scheme'], $parts['host']) || isset($parts['user']) || isset($parts['pass'])
        || str_contains(explode('/', substr($uri, strpos($uri, '://') + 3), 2)[0], '@')) {
        return false;
    }
    $scheme = strtolower($parts['scheme']);
    $host = strtolower($parts['host']);
    if ($host === '') {
        return false;
    }
    if ($scheme === 'https') {
        return true;
    }
    return $scheme === 'http' && oauth_is_loopback_host($host);
}

/**
 * Passt die tatsächliche Weiterleitung zur registrierten? Exakter Vergleich,
 * außer bei Loopback (RFC 8252 §7.3): http, gleicher Loopback-Host, gleicher
 * Pfad und Query – der Port ist egal (Claude Code öffnet einen zufälligen).
 */
function oauth_redirect_uri_matches(string $registered, string $actual): bool
{
    if ($registered === $actual) {
        return true;
    }
    $a = parse_url($registered);
    $b = parse_url($actual);
    if (!is_array($a) || !is_array($b)) {
        return false;
    }
    if (strtolower($a['scheme'] ?? '') !== 'http' || strtolower($b['scheme'] ?? '') !== 'http') {
        return false;
    }
    $hostA = strtolower($a['host'] ?? '');
    $hostB = strtolower($b['host'] ?? '');
    return $hostA === $hostB && oauth_is_loopback_host($hostA)
        && ($a['path'] ?? '') === ($b['path'] ?? '')
        && ($a['query'] ?? null) === ($b['query'] ?? null)
        && !isset($a['user'], $b['user']) && !isset($a['fragment']) && !isset($b['fragment']);
}

/**
 * Host aus dem Authority-Teil einer URI (ohne Zugangsdaten): DNS-Name aus
 * Buchstaben, Ziffern, "-" und "_" (Punycode für IDN), IPv4 in kanonischer
 * Punktschreibweise oder IPv6 in []; optional ":Port". Endet der letzte
 * Label auf eine Zahl (0x1f, 2130706433), liest der Browser eine
 * IPv4-Adresse daraus – solche Hosts sind nur als echte Punktschreibweise
 * erlaubt. Liefert den Host kleingeschrieben oder null.
 */
function oauth_uri_authority_host(string $authority): ?string
{
    if (!preg_match('/^(\[[0-9A-Fa-f:.]{2,45}\]|[A-Za-z0-9_.-]{1,253})(?::[0-9]{1,5})?$/D', $authority, $m)) {
        return null;
    }
    $host = strtolower($m[1]);
    if ($host[0] === '[') {
        return filter_var(substr($host, 1, -1), FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false ? $host : null;
    }
    $labels = explode('.', $host);
    foreach ($labels as $label) {
        if ($label === '' || strlen($label) > 63 || str_starts_with($label, '-') || str_ends_with($label, '-')) {
            return null;
        }
    }
    $last = $labels[count($labels) - 1];
    if (ctype_digit($last) || preg_match('/^0x[0-9a-f]*$/D', $last)) {
        return filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false ? $host : null;
    }
    return $host;
}

/** Host einer Weiterleitung (ohne Port), kleingeschrieben. */
function oauth_uri_host(string $uri): string
{
    return strtolower((string) (parse_url($uri, PHP_URL_HOST) ?? ''));
}

/**
 * Hängt Parameter an eine (registrierte) Weiterleitung an; eine vorhandene
 * Query bleibt erhalten. `iss` (RFC 9207) ist immer dabei.
 *
 * @param array<string,string|null> $params
 */
function oauth_redirect_with(string $uri, array $params): string
{
    $params = array_filter($params, static fn (?string $v): bool => $v !== null);
    $params['iss'] = oauth_issuer();
    return $uri . (str_contains($uri, '?') ? '&' : '?') . http_build_query($params, '', '&', PHP_QUERY_RFC3986);
}

// ── Ressource und PKCE ───────────────────────────────────────────────────────

/**
 * RFC 8707: Erlaubt sind die kanonische Ressource (…/api/mcp) und – weil
 * manche Clients nur den Origin senden – die Basis-URL. Schema und Host
 * werden kleingeschrieben, ein "/" am Ende entfernt. Liefert die kanonische
 * Ressource oder null.
 */
function oauth_resource_normalize(string $value): ?string
{
    if (!preg_match('#^(https?)://([^/?\#]+)(/[^?\#]*)?$#iD', $value, $m)) {
        return null;
    }
    $path = $m[3] ?? '';
    if (str_ends_with($path, '/')) {
        $path = substr($path, 0, -1);
    }
    $origin = sp_origin_normalize(strtolower($m[1]) . '://' . strtolower($m[2]));
    if ($origin === null || $origin !== oauth_issuer()) {
        return null;
    }
    return in_array($path, ['', '/api/mcp'], true) ? mcp_resource_url() : null;
}

/** PKCE-Werte (Challenge und Verifier): 43–128 Zeichen [A-Za-z0-9._~-] (RFC 7636). */
function oauth_is_pkce_value(mixed $value): bool
{
    return is_string($value) && preg_match('/^[A-Za-z0-9._~-]{43,128}$/D', $value) === 1;
}

function oauth_pkce_s256(string $verifier): string
{
    return b64url_encode(hash('sha256', $verifier, true));
}

// ── Clients ──────────────────────────────────────────────────────────────────

/** @return array<string,mixed>|null */
function oauth_client_find(string $clientId): ?array
{
    if ($clientId === '' || strlen($clientId) > 2048) {
        return null;
    }
    return q_one('SELECT * FROM oauth_clients WHERE client_id_hash = ?', [hash('sha256', $clientId)]);
}

/** @return array<string,mixed>|null */
function oauth_client_by_ref(int $id): ?array
{
    return q_one('SELECT * FROM oauth_clients WHERE id = ?', [$id]);
}

function oauth_is_dcr_client_id(string $clientId): bool
{
    return preg_match('/^dcr_[A-Za-z0-9]{24}$/D', $clientId) === 1;
}

/**
 * @param array<string,mixed> $client
 * @return list<string>
 */
function oauth_client_redirect_uris(array $client): array
{
    $uris = json_decode((string) $client['redirect_uris_json'], true);
    return is_array($uris) ? array_values(array_filter($uris, 'is_string')) : [];
}

/** Freitext (Name) aus fremden Metadaten: ohne Steuerzeichen, getrimmt, gekürzt. */
function oauth_clean_text(mixed $value, int $max): string
{
    if (!is_string($value) || !mb_check_encoding($value, 'UTF-8')) {
        return '';
    }
    $value = preg_replace('/[\x00-\x1F\x7F\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2066}-\x{2069}]/u', '', $value) ?? '';
    return str_clip(trim($value), $max);
}

/**
 * Geprüfter Anzeigename eines Clients oder null. CIMD: anhand der Client-ID
 * (bekannte Apps). DCR: nur anhand der Weiterleitungen (der Name ist frei
 * wählbar): alle an Claude bzw. ChatGPT.
 *
 * @param array<string,mixed> $client
 */
function oauth_client_verified_label(array $client): ?string
{
    $clientId = (string) $client['client_id'];
    if ($client['kind'] === 'cimd') {
        if (isset(OAUTH_KNOWN_CIMD_CLIENTS[$clientId])) {
            return OAUTH_KNOWN_CIMD_CLIENTS[$clientId];
        }
        return preg_match('#^https://chatgpt\.com/oauth/[A-Za-z0-9_-]+/client\.json$#D', $clientId) ? 'ChatGPT (OpenAI)' : null;
    }
    $uris = oauth_client_redirect_uris($client);
    if ($uris === []) {
        return null;
    }
    if (array_diff($uris, OAUTH_CLAUDE_CALLBACKS) === []) {
        return 'Claude (Anthropic)';
    }
    $chatgpt = array_filter($uris, static fn (string $u): bool => $u === 'https://chatgpt.com/connector_platform_oauth_redirect'
        || preg_match('#^https://chatgpt\.com/connector/oauth/[A-Za-z0-9_-]+$#D', $u) === 1);
    return count($chatgpt) === count($uris) ? 'ChatGPT (OpenAI)' : null;
}

/**
 * Client einer Autorisierungsanfrage: DCR aus der Datenbank, CIMD aus dem
 * Cache oder frisch abgerufen. Fehler: OAuthError invalid_client (400) oder
 * client_metadata_unavailable (503, vorübergehend).
 *
 * @return array<string,mixed>
 */
function oauth_client_resolve(string $clientId): array
{
    if (oauth_is_dcr_client_id($clientId)) {
        $client = oauth_client_find($clientId);
        if ($client === null || $client['kind'] !== 'dcr') {
            oauth_fail(400, 'invalid_client', 'Unknown client_id.');
        }
        return $client;
    }
    if (!sp_oauth_cimd_enabled() || oauth_cimd_url_parts($clientId) === null) {
        oauth_fail(400, 'invalid_client', 'Unknown or invalid client_id.');
    }
    $cached = oauth_client_find($clientId);
    if ($cached !== null && $cached['kind'] !== 'cimd') {
        oauth_fail(400, 'invalid_client', 'Unknown or invalid client_id.');
    }
    $now = time();
    if ($cached !== null && iso_to_ts((string) $cached['refresh_after']) > $now) {
        return $cached;
    }
    try {
        $fetched = oauth_cimd_fetch($clientId);
    } catch (OAuthCimdTransient $e) {
        oauth_log('client metadata fetch failed (' . oauth_uri_host($clientId) . '): ' . $e->getMessage());
        if ($cached !== null && iso_to_ts((string) $cached['fetched_at']) > $now - OAUTH_CIMD_STALE_MAX) {
            return $cached;
        }
        oauth_fail(503, 'client_metadata_unavailable', 'The client metadata document could not be fetched. Please try again later.');
    } catch (OAuthCimdInvalid $e) {
        oauth_log('client metadata rejected (' . oauth_uri_host($clientId) . '): ' . $e->getMessage());
        oauth_fail(400, 'invalid_client', 'The client metadata document is invalid: ' . $e->getMessage());
    }
    $nowIso = now_iso($now);
    db_upsert('oauth_clients', ['client_id_hash'], [
        'client_id' => $clientId,
        'client_id_hash' => hash('sha256', $clientId),
        'kind' => 'cimd',
        'name' => $fetched['name'],
        'client_uri' => $fetched['clientUri'],
        'redirect_uris_json' => json_encode_stored($fetched['redirectUris']),
        'metadata_json' => json_encode_stored($fetched['metadata']),
        'created_at' => $nowIso,
        'last_used_at' => null,
        'fetched_at' => $nowIso,
        'refresh_after' => now_iso($now + $fetched['ttl']),
    ], ['name', 'client_uri', 'redirect_uris_json', 'metadata_json', 'fetched_at', 'refresh_after']);
    $client = oauth_client_find($clientId);
    if ($client === null) {
        throw new RuntimeException('CIMD-Client konnte nicht gespeichert werden.');
    }
    return $client;
}

/** Vorübergehender CIMD-Abruffehler (Netz, Zeitüberschreitung, 5xx): veraltete Kopie darf genutzt werden. */
final class OAuthCimdTransient extends RuntimeException
{
}

/** Ungültiges CIMD-Dokument oder unzulässige URL: nie zwischenspeichern. */
final class OAuthCimdInvalid extends RuntimeException
{
}

/**
 * Prüft eine CIMD-Client-ID (draft-ietf-oauth-client-id-metadata-document):
 * https, Host kleingeschrieben, Port leer oder 443, Pfad nicht leer und nicht
 * "/", keine Punkt-Segmente, kein Fragment, keine Zugangsdaten, ASCII,
 * ≤ 2048 Zeichen, optional nur Hosts aus SP_OAUTH_CIMD_HOSTS. Im Test-Modus
 * (sp_oauth_dev_insecure_cimd()) auch http://127.0.0.1:<port>/….
 *
 * @return array{scheme: string, host: string, port: int, insecure: bool}|null
 */
function oauth_cimd_url_parts(string $url): ?array
{
    if (strlen($url) > 2048 || !preg_match('/^[\x21-\x7E]+$/D', $url) || str_contains($url, '#')) {
        return null;
    }
    if (!preg_match('#^(https?)://([a-z0-9.-]+|\[[0-9a-f:.]+\])(?::([0-9]{1,5}))?(/[^?]*)(\?.*)?$#D', $url, $m)) {
        return null;
    }
    [, $scheme, $host] = $m;
    $port = isset($m[3]) && $m[3] !== '' ? (int) $m[3] : null;
    $path = $m[4];
    if ($path === '/' || preg_match('#(^|/)\.\.?(/|$)#', $path)) {
        return null;
    }
    $insecure = false;
    if ($scheme === 'http' || ($port !== null && $port !== 443)) {
        if (!sp_oauth_dev_insecure_cimd() || !oauth_is_loopback_host($host)) {
            return null;
        }
        $insecure = true;
    }
    if (!$insecure) {
        // Nur DNS-Namen: IP-Literale und Hosts ohne Punkt (intern) sind keine öffentlichen Client-IDs.
        if ($host[0] === '[' || filter_var($host, FILTER_VALIDATE_IP) !== false || !str_contains($host, '.')) {
            return null;
        }
        $allowed = sp_oauth_cimd_hosts();
        if ($allowed !== [] && !in_array($host, $allowed, true)) {
            return null;
        }
    }
    return ['scheme' => $scheme, 'host' => $host, 'port' => $port ?? ($scheme === 'https' ? 443 : 80), 'insecure' => $insecure];
}

/**
 * Alle Adressen eines Hosts; jede muss öffentlich routbar sein
 * (FILTER_FLAG_GLOBAL_RANGE: keine privaten, Loopback-, Link-Local-, CGNAT-,
 * Dokumentations- oder reservierten Netze). Liefert die Adresse, an die der
 * Abruf gebunden wird (gegen DNS-Rebinding).
 */
function oauth_cimd_pinned_ip(string $host): string
{
    $ips = [];
    $records = @dns_get_record($host, DNS_A | DNS_AAAA);
    foreach (is_array($records) ? $records : [] as $record) {
        if (isset($record['ip']) && is_string($record['ip'])) {
            $ips[] = $record['ip'];
        } elseif (isset($record['ipv6']) && is_string($record['ipv6'])) {
            $ips[] = $record['ipv6'];
        }
    }
    if ($ips === []) {
        // Systemresolver (/etc/hosts u. a.) als Rückfall.
        $fallback = @gethostbynamel($host);
        $ips = is_array($fallback) ? $fallback : [];
    }
    if ($ips === []) {
        throw new OAuthCimdTransient('host could not be resolved');
    }
    foreach ($ips as $ip) {
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_GLOBAL_RANGE) === false) {
            throw new OAuthCimdInvalid('host resolves to a non-public address');
        }
    }
    $v4 = array_values(array_filter($ips, static fn (string $ip): bool => filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false));
    return $v4[0] ?? '[' . $ips[0] . ']';
}

/**
 * Ruft ein CIMD-Dokument ab und prüft es. Keine Weiterleitungen, kein Proxy,
 * höchstens 5 KB, 3 s Verbindungs- und 5 s Gesamtzeit, keine Cookies; die
 * geprüfte IP wird per CURLOPT_RESOLVE festgelegt.
 *
 * @return array{name: string, clientUri: ?string, redirectUris: list<string>, metadata: array<string,mixed>, ttl: int}
 */
function oauth_cimd_fetch(string $url): array
{
    $parts = oauth_cimd_url_parts($url);
    if ($parts === null) {
        throw new OAuthCimdInvalid('client_id is not an allowed metadata URL');
    }
    $resolve = [];
    if (!$parts['insecure']) {
        $resolve[] = $parts['host'] . ':' . $parts['port'] . ':' . oauth_cimd_pinned_ip($parts['host']);
    }

    $body = '';
    $tooLarge = false;
    $headers = [];
    $curl = curl_init();
    if ($curl === false) {
        throw new OAuthCimdTransient('curl unavailable');
    }
    curl_setopt_array($curl, [
        CURLOPT_URL => $url,
        CURLOPT_PROTOCOLS => $parts['insecure'] ? (CURLPROTO_HTTP | CURLPROTO_HTTPS) : CURLPROTO_HTTPS,
        CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_TIMEOUT => 5,
        CURLOPT_PROXY => '',
        CURLOPT_NOPROXY => '*',
        CURLOPT_RESOLVE => $resolve,
        CURLOPT_HTTPHEADER => ['Accept: application/json'],
        // Komprimierte Antworten entpacken; die 5-KB-Grenze gilt für die entpackten Daten.
        CURLOPT_ENCODING => '',
        CURLOPT_USERAGENT => 'Sessionplan-OAuth/1',
        CURLOPT_MAXFILESIZE => OAUTH_CIMD_MAX_BYTES,
        CURLOPT_HEADERFUNCTION => static function ($ch, string $line) use (&$headers): int {
            $pos = strpos($line, ':');
            if ($pos !== false) {
                $headers[strtolower(trim(substr($line, 0, $pos)))] = trim(substr($line, $pos + 1));
            }
            return strlen($line);
        },
        CURLOPT_WRITEFUNCTION => static function ($ch, string $chunk) use (&$body, &$tooLarge): int {
            if (strlen($body) + strlen($chunk) > OAUTH_CIMD_MAX_BYTES) {
                $tooLarge = true;
                return 0; // bricht den Abruf ab
            }
            $body .= $chunk;
            return strlen($chunk);
        },
    ]);
    $ok = curl_exec($curl);
    $errno = curl_errno($curl);
    $status = (int) curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    curl_close($curl);

    if ($tooLarge || $errno === CURLE_FILESIZE_EXCEEDED) {
        throw new OAuthCimdInvalid('document larger than ' . OAUTH_CIMD_MAX_BYTES . ' bytes');
    }
    if ($ok === false || $errno !== 0) {
        throw new OAuthCimdTransient('network error (curl ' . $errno . ')');
    }
    if ($status >= 300 && $status < 400) {
        throw new OAuthCimdInvalid('redirects are not followed (HTTP ' . $status . ')');
    }
    if ($status >= 500 || in_array($status, [408, 425, 429], true)) {
        throw new OAuthCimdTransient('HTTP ' . $status);
    }
    if ($status !== 200) {
        throw new OAuthCimdInvalid('HTTP ' . $status);
    }
    $type = strtolower(trim(explode(';', $headers['content-type'] ?? '', 2)[0]));
    if ($type !== 'application/json' && !str_ends_with($type, '+json')) {
        throw new OAuthCimdInvalid('content type is not JSON');
    }
    try {
        $doc = json_decode($body, true, 16, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        throw new OAuthCimdInvalid('not valid JSON');
    }
    $validated = oauth_cimd_validate_document($url, $doc);
    $validated['ttl'] = oauth_cache_ttl($headers['cache-control'] ?? '');
    return $validated;
}

/** max-age aus Cache-Control, begrenzt auf 300 s … 24 h (Standard 1 h). */
function oauth_cache_ttl(string $cacheControl): int
{
    if (preg_match('/(?:^|[,\s])max-age\s*=\s*"?(\d{1,10})"?/i', $cacheControl, $m)) {
        return max(OAUTH_CIMD_TTL_MIN, min(OAUTH_CIMD_TTL_MAX, (int) $m[1]));
    }
    return OAUTH_CIMD_TTL_DEFAULT;
}

/**
 * Prüft ein CIMD-Dokument: client_id === URL (exakt), redirect_uris gültig,
 * keine Geheimnisse, öffentlicher Client ("none"), authorization_code
 * erlaubt, response_types mit "code".
 *
 * @return array{name: string, clientUri: ?string, redirectUris: list<string>, metadata: array<string,mixed>}
 */
function oauth_cimd_validate_document(string $url, mixed $doc): array
{
    if (!is_array($doc) || array_is_list($doc)) {
        throw new OAuthCimdInvalid('document is not a JSON object');
    }
    if (($doc['client_id'] ?? null) !== $url) {
        throw new OAuthCimdInvalid('client_id does not match the document URL');
    }
    if (array_key_exists('client_secret', $doc) || array_key_exists('client_secret_expires_at', $doc)) {
        throw new OAuthCimdInvalid('document must not contain a client secret');
    }
    // Ohne Angabe gilt "none". Gemeinsame Geheimnisse sind in CIMD verboten;
    // eine weitere Methode neben "none" (ChatGPT: private_key_jwt) ist erlaubt,
    // genutzt wird immer "none".
    $single = $doc['token_endpoint_auth_method'] ?? null;
    if (in_array($single, ['client_secret_basic', 'client_secret_post', 'client_secret_jwt'], true)) {
        throw new OAuthCimdInvalid('shared-secret authentication is not allowed');
    }
    $methods = $doc['token_endpoint_auth_methods_supported'] ?? ($single !== null ? [$single] : ['none']);
    if (!is_array($methods) || !in_array('none', $methods, true)) {
        throw new OAuthCimdInvalid('client must support token_endpoint_auth_method "none"');
    }
    $uris = $doc['redirect_uris'] ?? null;
    if (!is_array($uris) || $uris === [] || count($uris) > OAUTH_REDIRECT_URIS_MAX || !array_is_list($uris)) {
        throw new OAuthCimdInvalid('redirect_uris must be a list of 1 to ' . OAUTH_REDIRECT_URIS_MAX . ' URIs');
    }
    foreach ($uris as $uri) {
        if (!oauth_redirect_uri_valid($uri)) {
            throw new OAuthCimdInvalid('redirect_uris must use https or a loopback address');
        }
    }
    $grantTypes = $doc['grant_types'] ?? ['authorization_code'];
    if (!is_array($grantTypes) || !in_array('authorization_code', $grantTypes, true)) {
        throw new OAuthCimdInvalid('grant_types must include authorization_code');
    }
    $responseTypes = $doc['response_types'] ?? ['code'];
    if (!is_array($responseTypes) || !in_array('code', $responseTypes, true)) {
        throw new OAuthCimdInvalid('response_types must include code');
    }
    $clientUri = $doc['client_uri'] ?? null;
    $clientUri = is_string($clientUri) && strlen($clientUri) <= 500 && preg_match('#^https://[\x21-\x7E]+$#D', $clientUri) ? $clientUri : null;
    $name = oauth_clean_text($doc['client_name'] ?? null, OAUTH_CLIENT_NAME_MAX);
    return [
        'name' => $name !== '' ? $name : oauth_uri_host($url),
        'clientUri' => $clientUri,
        'redirectUris' => array_values($uris),
        'metadata' => [
            'grant_types' => array_values(array_intersect(['authorization_code', 'refresh_token'], $grantTypes)),
            'application_type' => is_string($doc['application_type'] ?? null) ? str_clip($doc['application_type'], 20) : null,
        ],
    ];
}

// ── DCR ──────────────────────────────────────────────────────────────────────

/**
 * Registriert einen öffentlichen Client (RFC 7591). Jede angefragte
 * Authentifizierungsmethode wird durch "none" ersetzt (§3.2.1).
 *
 * @return array<string,mixed> Antwort (201)
 */
function oauth_dcr_register(stdClass $body): array
{
    $uris = $body->redirect_uris ?? null;
    if (!is_array($uris) || $uris === [] || !array_is_list($uris) || count($uris) > OAUTH_REDIRECT_URIS_MAX) {
        oauth_fail(400, 'invalid_redirect_uri', 'redirect_uris must contain 1 to ' . OAUTH_REDIRECT_URIS_MAX . ' URIs.');
    }
    $total = 0;
    foreach ($uris as $uri) {
        if (!oauth_redirect_uri_valid($uri)) {
            oauth_fail(400, 'invalid_redirect_uri', 'Every redirect URI must be an absolute https URI or http on 127.0.0.1, [::1] or localhost, '
                . 'without fragment, at most ' . OAUTH_REDIRECT_URI_MAX . ' characters long and with a plain host name or IP address.');
        }
        $total += strlen($uri);
    }
    if ($total > OAUTH_REDIRECT_URIS_TOTAL_MAX) {
        oauth_fail(400, 'invalid_redirect_uri', 'redirect_uris may have at most ' . OAUTH_REDIRECT_URIS_TOTAL_MAX . ' characters in total.');
    }
    $uris = array_values(array_unique($uris));
    $grantTypes = $body->grant_types ?? ['authorization_code', 'refresh_token'];
    if (!is_array($grantTypes) || $grantTypes === [] || array_diff($grantTypes, ['authorization_code', 'refresh_token']) !== []
        || !in_array('authorization_code', $grantTypes, true)) {
        oauth_fail(400, 'invalid_client_metadata', 'grant_types must be authorization_code and optionally refresh_token.');
    }
    $responseTypes = $body->response_types ?? ['code'];
    if (!is_array($responseTypes) || $responseTypes !== ['code']) {
        oauth_fail(400, 'invalid_client_metadata', 'response_types must be ["code"].');
    }
    $applicationType = $body->application_type ?? 'web';
    if (!in_array($applicationType, ['web', 'native'], true)) {
        oauth_fail(400, 'invalid_client_metadata', 'application_type must be "web" or "native".');
    }
    $name = oauth_clean_text($body->client_name ?? null, OAUTH_CLIENT_NAME_MAX);
    if ($name === '') {
        $name = oauth_uri_host($uris[0]);
    }
    $clientUri = $body->client_uri ?? null;
    $clientUri = is_string($clientUri) && strlen($clientUri) <= 500 && preg_match('#^https://[\x21-\x7E]+$#D', $clientUri) ? $clientUri : null;
    $logoUri = $body->logo_uri ?? null;
    $logoUri = is_string($logoUri) && strlen($logoUri) <= 500 && preg_match('#^https://[\x21-\x7E]+$#D', $logoUri) ? $logoUri : null;

    $grantTypes = array_values(array_intersect(['authorization_code', 'refresh_token'], $grantTypes));
    oauth_dcr_budget_check();
    $now = time();
    for ($attempt = 0; ; $attempt++) {
        $clientId = 'dcr_' . random_base62(24);
        try {
            q('INSERT INTO oauth_clients (client_id, client_id_hash, kind, name, client_uri, redirect_uris_json, metadata_json,
                                          created_at, last_used_at, fetched_at, refresh_after)
               VALUES (?, ?, \'dcr\', ?, ?, ?, ?, ?, NULL, NULL, NULL)', [
                $clientId, hash('sha256', $clientId), $name, $clientUri, json_encode_stored($uris),
                json_encode_stored(['grant_types' => $grantTypes, 'application_type' => $applicationType, 'logo_uri' => $logoUri]),
                now_iso($now),
            ]);
            break;
        } catch (PDOException $e) {
            if ($attempt >= 3 || !is_unique_violation($e)) {
                throw $e;
            }
        }
    }
    oauth_log('client registered: ' . $clientId . ' redirect hosts: '
        . implode(',', array_unique(array_map('oauth_uri_host', $uris))));

    $out = [
        'client_id' => $clientId,
        'client_id_issued_at' => $now,
        'client_name' => $name,
        'redirect_uris' => $uris,
        'grant_types' => $grantTypes,
        'response_types' => ['code'],
        'token_endpoint_auth_method' => 'none',
        'application_type' => $applicationType,
    ];
    if ($clientUri !== null) {
        $out['client_uri'] = $clientUri;
    }
    if ($logoUri !== null) {
        $out['logo_uri'] = $logoUri;
    }
    return $out;
}

/**
 * Speicherschutz für die offene Registrierung: Gibt es schon
 * OAUTH_DCR_UNUSED_MAX nie genutzte DCR-Clients, werden zuerst die über einen
 * Tag alten entfernt; reicht das nicht, gibt es 429 (bestehende Clients und
 * CIMD funktionieren weiter).
 */
function oauth_dcr_budget_check(): void
{
    $unused = static fn (): int => (int) q_val("SELECT COUNT(*) FROM oauth_clients WHERE kind = 'dcr' AND last_used_at IS NULL");
    if ($unused() < OAUTH_DCR_UNUSED_MAX) {
        return;
    }
    oauth_dcr_purge_unused();
    if ($unused() >= OAUTH_DCR_UNUSED_MAX) {
        oauth_log('client registration refused: ' . OAUTH_DCR_UNUSED_MAX . ' unused registrations');
        oauth_fail(429, 'rate_limited', 'Too many unused client registrations on this server. Retry later.', ['Retry-After' => '3600']);
    }
}

/** Entfernt DCR-Clients, die seit über einem Tag registriert, aber nie genutzt sind (ohne Codes und Verbindungen). */
function oauth_dcr_purge_unused(): int
{
    return q("DELETE FROM oauth_clients
              WHERE kind = 'dcr' AND last_used_at IS NULL AND created_at < ?
                AND NOT EXISTS (SELECT 1 FROM mcp_grants g WHERE g.client_ref = oauth_clients.id)
                AND NOT EXISTS (SELECT 1 FROM oauth_codes c WHERE c.client_ref = oauth_clients.id)",
        [now_iso(time() - OAUTH_DCR_UNUSED_TTL)])->rowCount();
}

// ── Autorisierungsanfrage (Freigabeseite) ────────────────────────────────────

/**
 * Prüft eine Autorisierungsanfrage (Query von /oauth/authorize) in der
 * Reihenfolge von docs/API.md. Client- und Weiterleitungsfehler leiten nie
 * weiter (400); alle späteren Fehler liefern eine Weiterleitung mit error,
 * state und iss (422 oauth_request). Wirft ApiError im API-Format für das
 * Frontend.
 *
 * @param string $rawQuery Query-String von /oauth/authorize (ohne "?"), selbst geparst: doppelte Parameter sind Fehler
 * @return array{client: array<string,mixed>, redirectUri: string, state: ?string, requested: list<string>, resource: string, challenge: string}
 */
function oauth_authorize_request(string $rawQuery): array
{
    $error = null;
    $params = parse_urlencoded($rawQuery, $error);
    $duplicate = null;
    if ($params === null) {
        if ($error === 'malformed') {
            fail(400, 'invalid_request', 'Die Anfrage der App ist fehlerhaft kodiert.');
        }
        // Für die Prüfung von Client und Weiterleitung die Werte trotzdem lesen.
        $duplicate = substr((string) $error, strlen('duplicate:'));
        if (in_array($duplicate, ['client_id', 'redirect_uri'], true)) {
            fail(400, $duplicate === 'client_id' ? 'invalid_client' : 'invalid_redirect_uri',
                'Die Anfrage der App enthält ' . $duplicate . ' mehrfach.');
        }
        $params = oauth_first_values($rawQuery);
    }

    $clientId = $params['client_id'] ?? '';
    if ($clientId === '') {
        fail(400, 'invalid_client', 'Die Anfrage der App enthält keine client_id.');
    }
    try {
        $client = oauth_client_resolve($clientId);
    } catch (OAuthError $e) {
        if ($e->status === 503) {
            fail(503, 'client_metadata_unavailable', 'Die Angaben der App konnten gerade nicht abgerufen werden. Bitte versuche es gleich noch einmal.');
        }
        fail(400, 'invalid_client', 'Diese App ist unbekannt oder ihre Angaben sind ungültig. Bitte verbinde sie neu.');
    }

    $redirectUri = $params['redirect_uri'] ?? '';
    $registered = oauth_client_redirect_uris($client);
    $matches = $redirectUri !== '' && oauth_redirect_uri_valid($redirectUri)
        && array_filter($registered, static fn (string $r): bool => oauth_redirect_uri_matches($r, $redirectUri)) !== [];
    if (!$matches) {
        fail(400, 'invalid_redirect_uri', 'Die Weiterleitungsadresse der App ist nicht registriert. Aus Sicherheitsgründen wird nicht weitergeleitet.');
    }

    $state = $params['state'] ?? null;
    if ($duplicate === 'state' || ($state !== null && strlen($state) > OAUTH_STATE_MAX)) {
        $state = null;
    }
    $requestError = static function (string $oauthError, string $message) use ($redirectUri, $state): never {
        fail(422, 'oauth_request', $message, null, [
            'oauthError' => $oauthError,
            'redirectTo' => oauth_redirect_with($redirectUri, ['error' => $oauthError, 'state' => $state]),
        ]);
    };

    if ($duplicate !== null) {
        $requestError('invalid_request', 'Die Anfrage der App enthält den Parameter „' . $duplicate . '“ mehrfach.');
    }
    if ($duplicate === null && isset($params['state']) && strlen($params['state']) > OAUTH_STATE_MAX) {
        $requestError('invalid_request', 'Der Parameter „state“ der App ist zu lang.');
    }
    if (($params['response_type'] ?? '') !== 'code') {
        $requestError('unsupported_response_type', 'Die App fordert eine nicht unterstützte Antwortart an (nur „code“).');
    }
    $challenge = $params['code_challenge'] ?? '';
    if (!oauth_is_pkce_value($challenge) || ($params['code_challenge_method'] ?? '') !== 'S256') {
        $requestError('invalid_request', 'Die App nutzt kein sicheres PKCE-Verfahren (S256 ist Pflicht).');
    }
    $requested = oauth_scopes_normalize(oauth_scope_list($params['scope'] ?? ''));
    if ($requested === []) {
        $requested = OAUTH_SCOPES;
    }
    $resource = mcp_resource_url();
    if (isset($params['resource'])) {
        $normalized = oauth_resource_normalize($params['resource']);
        if ($normalized === null) {
            $requestError('invalid_target', 'Die App fordert Zugriff auf eine andere Adresse als diesen Sessionplan-Server.');
        }
        $resource = $normalized;
    }
    return [
        'client' => $client,
        'redirectUri' => $redirectUri,
        'state' => $state,
        'requested' => $requested,
        'resource' => $resource,
        'challenge' => $challenge,
    ];
}

/**
 * Erste Werte je Parameter (nur, um bei doppelten Parametern Client und
 * Weiterleitung prüfen und dorthin melden zu können).
 *
 * @return array<string,string>
 */
function oauth_first_values(string $raw): array
{
    $params = [];
    foreach (explode('&', $raw) as $segment) {
        if ($segment === '') {
            continue;
        }
        $eq = strpos($segment, '=');
        $name = urldecode($eq === false ? $segment : substr($segment, 0, $eq));
        if (!array_key_exists($name, $params)) {
            $params[$name] = $eq === false ? '' : urldecode(substr($segment, $eq + 1));
        }
    }
    return $params;
}

/**
 * Darstellung des Clients für die Freigabeseite.
 *
 * @param array<string,mixed> $client
 * @return array<string,mixed>
 */
function oauth_client_out(array $client, string $redirectUri): array
{
    $label = oauth_client_verified_label($client);
    return [
        'clientId' => (string) $client['client_id'],
        'name' => (string) $client['name'],
        'host' => $client['kind'] === 'cimd' ? oauth_uri_host((string) $client['client_id']) : oauth_uri_host($redirectUri),
        'registration' => (string) $client['kind'],
        'verified' => $label !== null,
        'verifiedLabel' => $label,
    ];
}

/**
 * Stellt einen Autorisierungscode aus (nach „Erlauben“).
 *
 * @param array<string,mixed> $client
 * @param list<string>        $scopes
 */
function oauth_code_issue(array $client, int $userId, string $redirectUri, array $scopes, string $resource, string $challenge): string
{
    $code = 'sp_ac_' . random_token();
    $now = time();
    q('INSERT INTO oauth_codes (code_hash, client_ref, user_id, redirect_uri, scope, resource, code_challenge,
                                created_at, expires_at, used_at, grant_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)', [
        token_hash($code), (int) $client['id'], $userId, $redirectUri, oauth_scope_string($scopes), $resource, $challenge,
        now_iso($now), now_iso($now + OAUTH_CODE_TTL),
    ]);
    return $code;
}

// ── Token-Endpunkt ───────────────────────────────────────────────────────────

/**
 * @param array<string,string> $params
 * @return array<string,mixed> Token-Antwort (RFC 6749 §5.1)
 */
function oauth_token_request(array $params): array
{
    foreach (['client_secret', 'client_assertion', 'client_assertion_type'] as $key) {
        if (isset($params[$key])) {
            oauth_fail(401, 'invalid_client', 'Only public clients (token_endpoint_auth_method "none") are supported.');
        }
    }
    $grantType = $params['grant_type'] ?? '';
    if ($grantType === '') {
        oauth_fail(400, 'invalid_request', 'grant_type is required.');
    }
    if (!in_array($grantType, ['authorization_code', 'refresh_token'], true)) {
        oauth_fail(400, 'unsupported_grant_type', 'Supported grant types: authorization_code, refresh_token.');
    }
    $clientId = $params['client_id'] ?? '';
    if ($clientId === '') {
        oauth_fail(400, 'invalid_request', 'client_id is required.');
    }
    $client = oauth_client_find($clientId);
    if ($client === null) {
        oauth_fail(401, 'invalid_client', 'Unknown client_id.');
    }
    $resource = null;
    if (isset($params['resource'])) {
        $resource = oauth_resource_normalize($params['resource']);
        if ($resource === null) {
            oauth_fail(400, 'invalid_target', 'The requested resource is not served by this authorization server.');
        }
    }
    return $grantType === 'authorization_code'
        ? oauth_token_from_code($client, $params, $resource)
        : oauth_token_from_refresh($client, $params, $resource);
}

/**
 * @param array<string,mixed>  $client
 * @param array<string,string> $params
 * @return array<string,mixed>
 */
function oauth_token_from_code(array $client, array $params, ?string $resource): array
{
    $code = $params['code'] ?? '';
    $redirectUri = $params['redirect_uri'] ?? '';
    $verifier = $params['code_verifier'] ?? '';
    if ($code === '' || $redirectUri === '' || $verifier === '') {
        oauth_fail(400, 'invalid_request', 'code, redirect_uri and code_verifier are required.');
    }
    if (!preg_match('/^sp_ac_[A-Za-z0-9_-]{43}$/D', $code)) {
        oauth_fail(400, 'invalid_grant', 'The authorization code is invalid or expired.');
    }
    $hash = token_hash($code);
    $row = q_one('SELECT c.*, u.is_active FROM oauth_codes c JOIN users u ON u.id = c.user_id WHERE c.code_hash = ?', [$hash]);
    $invalid = 'The authorization code is invalid or expired.';
    if ($row === null) {
        oauth_fail(400, 'invalid_grant', $invalid);
    }
    if ($row['used_at'] !== null) {
        oauth_code_replayed($hash, (string) $client['client_id']);
        oauth_fail(400, 'invalid_grant', $invalid);
    }
    if ((int) $row['client_ref'] !== (int) $client['id'] || (string) $row['expires_at'] <= now_iso()
        || $row['redirect_uri'] !== $redirectUri || !(int) $row['is_active']) {
        oauth_fail(400, 'invalid_grant', $invalid);
    }
    // Ein falscher Verifier verbraucht den Code nicht (der echte Client kann ihn noch einlösen).
    if (!oauth_is_pkce_value($verifier) || !hash_equals((string) $row['code_challenge'], oauth_pkce_s256($verifier))) {
        oauth_fail(400, 'invalid_grant', 'PKCE verification failed.');
    }
    if ($resource !== null && $resource !== $row['resource']) {
        oauth_fail(400, 'invalid_target', 'The resource does not match the authorization request.');
    }

    $result = db_tx(static function () use ($hash, $row, $client): ?array {
        $now = time();
        $used = q('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL', [now_iso($now), $hash])->rowCount();
        if ($used !== 1) {
            return null;
        }
        $label = oauth_client_verified_label($client);
        q('INSERT INTO mcp_grants (user_id, kind, client_ref, name, scope, resource, redirect_host, token_hint,
                                   created_at, expires_at, last_used_at, last_used_ip)
           VALUES (?, \'oauth\', ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL)', [
            (int) $row['user_id'], (int) $client['id'], str_clip($label ?? (string) $client['name'], OAUTH_CLIENT_NAME_MAX),
            (string) $row['scope'], (string) $row['resource'], str_clip(oauth_uri_host((string) $row['redirect_uri']), 255), now_iso($now),
        ]);
        $grantId = (int) db()->lastInsertId();
        q('UPDATE oauth_codes SET grant_id = ? WHERE code_hash = ?', [$grantId, $hash]);
        q('UPDATE oauth_clients SET last_used_at = ? WHERE id = ?', [now_iso($now), (int) $client['id']]);
        return oauth_tokens_issue($grantId, (string) $row['scope']);
    });
    if ($result === null) {
        // Gleichzeitig eingelöst: wie eine Wiederholung behandeln.
        oauth_code_replayed($hash, (string) $client['client_id']);
        oauth_fail(400, 'invalid_grant', $invalid);
    }
    return $result;
}

/** Code wurde ein zweites Mal eingelöst: die daraus entstandene Verbindung widerrufen (RFC 6749 §4.1.2). */
function oauth_code_replayed(string $codeHash, string $clientId): void
{
    $grantId = q_val('SELECT grant_id FROM oauth_codes WHERE code_hash = ?', [$codeHash]);
    if ($grantId !== null) {
        q('DELETE FROM mcp_grants WHERE id = ?', [(int) $grantId]);
    }
    oauth_log('authorization code replay, grant=' . ($grantId ?? 'none') . ' client=' . str_clip($clientId, 200));
}

/**
 * Neues Paar aus Zugriffs- und Refresh-Token für einen Grant.
 *
 * @return array<string,mixed>
 */
function oauth_tokens_issue(int $grantId, string $scope): array
{
    $access = 'sp_at_' . random_token();
    $refresh = 'sp_rt_' . random_token();
    $now = time();
    q('INSERT INTO mcp_tokens (token_hash, grant_id, kind, created_at, expires_at, used_at) VALUES (?, ?, \'access\', ?, ?, NULL)',
        [token_hash($access), $grantId, now_iso($now), now_iso($now + OAUTH_ACCESS_TTL)]);
    q('INSERT INTO mcp_tokens (token_hash, grant_id, kind, created_at, expires_at, used_at) VALUES (?, ?, \'refresh\', ?, ?, NULL)',
        [token_hash($refresh), $grantId, now_iso($now), now_iso($now + OAUTH_REFRESH_TTL)]);
    return [
        'access_token' => $access,
        'token_type' => 'Bearer',
        'expires_in' => OAUTH_ACCESS_TTL,
        'refresh_token' => $refresh,
        'scope' => $scope,
    ];
}

/**
 * Refresh mit Rotation: Jedes Refresh-Token gilt einmal. Wird ein bereits
 * benutztes Token nach mehr als OAUTH_REFRESH_REUSE_GRACE Sekunden erneut
 * vorgelegt, gilt es als gestohlen: Die ganze Verbindung wird widerrufen.
 *
 * @param array<string,mixed>  $client
 * @param array<string,string> $params
 * @return array<string,mixed>
 */
function oauth_token_from_refresh(array $client, array $params, ?string $resource): array
{
    $token = $params['refresh_token'] ?? '';
    if ($token === '') {
        oauth_fail(400, 'invalid_request', 'refresh_token is required.');
    }
    $invalid = 'The refresh token is invalid, expired or revoked.';
    if (!preg_match('/^sp_rt_[A-Za-z0-9_-]{43}$/D', $token)) {
        oauth_fail(400, 'invalid_grant', $invalid);
    }
    $hash = token_hash($token);
    $row = q_one("SELECT t.used_at, t.expires_at, g.id AS grant_id, g.client_ref, g.scope, g.resource, u.is_active
                  FROM mcp_tokens t JOIN mcp_grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id
                  WHERE t.token_hash = ? AND t.kind = 'refresh'", [$hash]);
    if ($row === null || (int) $row['client_ref'] !== (int) $client['id']) {
        oauth_fail(400, 'invalid_grant', $invalid);
    }
    $grantId = (int) $row['grant_id'];
    if (!(int) $row['is_active'] || $row['resource'] !== mcp_resource_url()) {
        oauth_fail(400, 'invalid_grant', $invalid);
    }
    $grantScopes = oauth_scope_list((string) $row['scope']);
    if (isset($params['scope'])) {
        $asked = oauth_scope_list($params['scope']);
        if ($asked === [] || array_diff($asked, $grantScopes) !== []) {
            oauth_fail(400, 'invalid_scope', 'The requested scope exceeds the scope granted by the user.');
        }
    }
    if ($resource !== null && $resource !== $row['resource']) {
        oauth_fail(400, 'invalid_target', 'The resource does not match the grant.');
    }

    $result = db_tx(static function () use ($hash, $grantId, $row, $client): array {
        $now = time();
        $nowIso = now_iso($now);
        $used = q("UPDATE mcp_tokens SET used_at = ? WHERE token_hash = ? AND kind = 'refresh' AND used_at IS NULL AND expires_at > ?",
            [$nowIso, $hash, $nowIso])->rowCount();
        if ($used === 1) {
            q('UPDATE mcp_grants SET last_used_at = ? WHERE id = ?', [$nowIso, $grantId]);
            q('UPDATE oauth_clients SET last_used_at = ? WHERE id = ?', [$nowIso, (int) $client['id']]);
            return ['tokens' => oauth_tokens_issue($grantId, (string) $row['scope'])];
        }
        $current = q_one('SELECT used_at, expires_at FROM mcp_tokens WHERE token_hash = ?', [$hash]);
        if ($current === null || $current['used_at'] === null || (string) $current['expires_at'] <= $nowIso) {
            return ['tokens' => null, 'revoked' => false];
        }
        if (iso_to_ts((string) $current['used_at']) >= $now - OAUTH_REFRESH_REUSE_GRACE) {
            return ['tokens' => null, 'revoked' => false]; // paralleler Refresh desselben Clients
        }
        q('DELETE FROM mcp_grants WHERE id = ?', [$grantId]);
        return ['tokens' => null, 'revoked' => true];
    });
    if (!empty($result['revoked'])) {
        oauth_log('refresh token reuse, grant=' . $grantId . ' client=' . str_clip((string) $client['client_id'], 200) . ' – connection revoked');
    }
    if ($result['tokens'] === null) {
        oauth_fail(400, 'invalid_grant', $invalid);
    }
    return $result['tokens'];
}

/**
 * RFC 7009: Widerruft ein Token. Refresh-Token und PAT löschen den ganzen
 * Grant, ein Zugriffstoken nur sich selbst. OAuth-Tokens nur mit passender
 * client_id; unbekannte Tokens werden still ignoriert (200).
 *
 * @param array<string,string> $params
 */
function oauth_revoke_request(array $params): void
{
    foreach (['client_secret', 'client_assertion'] as $key) {
        if (isset($params[$key])) {
            oauth_fail(401, 'invalid_client', 'Only public clients are supported.');
        }
    }
    $token = $params['token'] ?? '';
    if ($token === '') {
        oauth_fail(400, 'invalid_request', 'token is required.');
    }
    $client = null;
    if (($params['client_id'] ?? '') !== '') {
        $client = oauth_client_find($params['client_id']);
        if ($client === null) {
            oauth_fail(401, 'invalid_client', 'Unknown client_id.');
        }
    }
    if (!preg_match('/^sp_(at|rt|pat)_[A-Za-z0-9_-]{43}$/D', $token)) {
        return;
    }
    $row = q_one('SELECT t.kind, t.grant_id, g.client_ref FROM mcp_tokens t JOIN mcp_grants g ON g.id = t.grant_id WHERE t.token_hash = ?',
        [token_hash($token)]);
    if ($row === null) {
        return;
    }
    if ($row['kind'] === 'pat') {
        q('DELETE FROM mcp_grants WHERE id = ? AND kind = \'pat\'', [(int) $row['grant_id']]);
        return;
    }
    if ($client === null || (int) $row['client_ref'] !== (int) $client['id']) {
        return;
    }
    if ($row['kind'] === 'refresh') {
        q('DELETE FROM mcp_grants WHERE id = ?', [(int) $row['grant_id']]);
    } else {
        q('DELETE FROM mcp_tokens WHERE token_hash = ?', [token_hash($token)]);
    }
}

// ── Tokens prüfen (MCP-Endpunkt) ─────────────────────────────────────────────

/**
 * Prüft ein Bearer-Token für /api/mcp: Zugriffstoken (sp_at_) oder PAT
 * (sp_pat_), nicht abgelaufen, Konto aktiv, Zielgruppe = diese Ressource.
 *
 * @return array{user: array<string,mixed>, grantId: int, kind: string, scopes: list<string>, name: string}|null
 */
function mcp_token_validate(string $token): ?array
{
    if (!preg_match('/^sp_(at|pat)_[A-Za-z0-9_-]{43}$/D', $token)) {
        return null;
    }
    $row = q_one("SELECT t.kind AS token_kind, t.expires_at AS token_expires_at,
                         g.id AS grant_id, g.kind AS grant_kind, g.scope, g.resource, g.name AS grant_name,
                         g.expires_at AS grant_expires_at, g.last_used_at AS grant_last_used_at, g.user_id
                  FROM mcp_tokens t JOIN mcp_grants g ON g.id = t.grant_id
                  WHERE t.token_hash = ? AND t.kind IN ('access', 'pat')", [token_hash($token)]);
    if ($row === null) {
        return null;
    }
    $nowIso = now_iso();
    $expected = str_starts_with($token, 'sp_pat_') ? 'pat' : 'access';
    if ($row['token_kind'] !== $expected
        || ($row['token_expires_at'] !== null && (string) $row['token_expires_at'] <= $nowIso)
        || ($row['grant_expires_at'] !== null && (string) $row['grant_expires_at'] <= $nowIso)
        || $row['resource'] !== mcp_resource_url()) {
        return null;
    }
    $user = find_user((int) $row['user_id']);
    if ($user === null || !(int) $user['is_active']) {
        return null;
    }
    if (iso_to_ts($row['grant_last_used_at'] !== null ? (string) $row['grant_last_used_at'] : null) < time() - MCP_TOUCH_INTERVAL) {
        q('UPDATE mcp_grants SET last_used_at = ?, last_used_ip = ? WHERE id = ?',
            [$nowIso, substr(sp_client_ip(), 0, 45), (int) $row['grant_id']]);
    }
    return [
        'user' => $user,
        'grantId' => (int) $row['grant_id'],
        'kind' => (string) $row['grant_kind'],
        'scopes' => oauth_scopes_normalize(oauth_scope_list((string) $row['scope'])),
        'name' => (string) $row['grant_name'],
    ];
}

// ── Persönliche Zugriffstoken und Verbindungen ───────────────────────────────

/**
 * Legt ein PAT an. Das Geheimnis wird nur hier zurückgegeben.
 *
 * @param list<string> $scopes
 * @return array{grantId: int, secret: string}
 */
function mcp_pat_create(int $userId, string $name, array $scopes, int $days): array
{
    $secret = 'sp_pat_' . random_token();
    $now = time();
    $expires = now_iso($now + $days * 86400);
    $grantId = db_tx(static function () use ($userId, $name, $scopes, $now, $expires, $secret): int {
        q('INSERT INTO mcp_grants (user_id, kind, client_ref, name, scope, resource, redirect_host, token_hint,
                                   created_at, expires_at, last_used_at, last_used_ip)
           VALUES (?, \'pat\', NULL, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL)', [
            $userId, $name, oauth_scope_string($scopes), mcp_resource_url(), substr($secret, 0, 11), now_iso($now), $expires,
        ]);
        $grantId = (int) db()->lastInsertId();
        q('INSERT INTO mcp_tokens (token_hash, grant_id, kind, created_at, expires_at, used_at) VALUES (?, ?, \'pat\', ?, ?, NULL)',
            [token_hash($secret), $grantId, now_iso($now), $expires]);
        return $grantId;
    });
    return ['grantId' => $grantId, 'secret' => $secret];
}

function mcp_pat_active_count(int $userId): int
{
    return (int) q_val("SELECT COUNT(*) FROM mcp_grants WHERE user_id = ? AND kind = 'pat' AND expires_at > ?", [$userId, now_iso()]);
}

/**
 * Widerruft alle OAuth-Verbindungen und PATs einer Person und verwirft offene
 * Autorisierungscodes (Deaktivierung, Passwort-Reset per Link/Admin/CLI).
 * Liefert die Zahl der entfernten Grants.
 */
function mcp_grants_delete_for_user(int $userId): int
{
    q('DELETE FROM oauth_codes WHERE user_id = ?', [$userId]);
    return q('DELETE FROM mcp_grants WHERE user_id = ?', [$userId])->rowCount();
}

/**
 * @param array<string,mixed> $row Grant (oauth) mit Spalten des Clients (client_kind, client_id, client_name, redirect_uris_json)
 * @return array<string,mixed>
 */
function mcp_connection_out(array $row): array
{
    $client = [
        'kind' => (string) ($row['client_kind'] ?? 'dcr'),
        'client_id' => (string) ($row['client_id'] ?? ''),
        'redirect_uris_json' => (string) ($row['redirect_uris_json'] ?? '[]'),
    ];
    $label = $row['client_kind'] !== null ? oauth_client_verified_label($client) : null;
    return [
        'id' => (int) $row['id'],
        'name' => (string) $row['name'],
        'clientHost' => $client['kind'] === 'cimd' ? oauth_uri_host($client['client_id']) : (string) ($row['redirect_host'] ?? ''),
        'registration' => $client['kind'],
        'verified' => $label !== null,
        'scopes' => oauth_scopes_normalize(oauth_scope_list((string) $row['scope'])),
        'createdAt' => (string) $row['created_at'],
        'lastUsedAt' => $row['last_used_at'] !== null ? (string) $row['last_used_at'] : null,
    ];
}

/**
 * @param array<string,mixed> $row Grant (pat)
 * @return array<string,mixed>
 */
function mcp_token_out(array $row): array
{
    return [
        'id' => (int) $row['id'],
        'name' => (string) $row['name'],
        'hint' => (string) ($row['token_hint'] ?? ''),
        'scopes' => oauth_scopes_normalize(oauth_scope_list((string) $row['scope'])),
        'createdAt' => (string) $row['created_at'],
        'expiresAt' => (string) $row['expires_at'],
        'lastUsedAt' => $row['last_used_at'] !== null ? (string) $row['last_used_at'] : null,
    ];
}

// ── Aufräumen ────────────────────────────────────────────────────────────────

/**
 * Entfernt abgelaufene Codes und Tokens, abgelaufene PATs, ungenutzte
 * Verbindungen (90 Tage), Verbindungen ohne gültiges Token, verwaiste
 * DCR-Clients (30 Tage ohne Nutzung, nie genutzte nach einem Tag) und
 * CIMD-Cacheeinträge, alte Audit-Einträge.
 *
 * @return array<string,int>
 */
function oauth_cleanup(): array
{
    $now = time();
    $nowIso = now_iso($now);
    $counts = [];
    $counts['codes'] = q('DELETE FROM oauth_codes WHERE expires_at < ?', [now_iso($now - 3600)])->rowCount();
    $counts['tokens'] = q('DELETE FROM mcp_tokens WHERE expires_at IS NOT NULL AND expires_at < ?', [$nowIso])->rowCount();
    $counts['pats'] = q("DELETE FROM mcp_grants WHERE kind = 'pat' AND expires_at < ?", [$nowIso])->rowCount();
    $counts['connections'] = q("DELETE FROM mcp_grants WHERE kind = 'oauth'
            AND (COALESCE(last_used_at, created_at) < ?
                 OR NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.grant_id = mcp_grants.id))",
        [now_iso($now - OAUTH_GRANT_IDLE_TTL)])->rowCount();
    $counts['clients'] = q("DELETE FROM oauth_clients
            WHERE ((kind = 'dcr' AND COALESCE(last_used_at, created_at) < ?)
                OR (kind = 'cimd' AND COALESCE(fetched_at, created_at) < ?))
              AND NOT EXISTS (SELECT 1 FROM mcp_grants g WHERE g.client_ref = oauth_clients.id)
              AND NOT EXISTS (SELECT 1 FROM oauth_codes c WHERE c.client_ref = oauth_clients.id)",
        [now_iso($now - OAUTH_DCR_IDLE_TTL), now_iso($now - OAUTH_CIMD_STALE_MAX)])->rowCount()
        + oauth_dcr_purge_unused();
    $counts['audit'] = q('DELETE FROM mcp_audit WHERE created_at < ?', [now_iso($now - OAUTH_AUDIT_TTL)])->rowCount();
    return $counts;
}

/** Aufräumen bei etwa jeder 50. Anfrage; Fehler landen nur im Protokoll. */
function oauth_cleanup_opportunistic(): void
{
    if (random_int(1, OAUTH_CLEANUP_CHANCE) !== 1) {
        return;
    }
    try {
        oauth_cleanup();
    } catch (Throwable $e) {
        oauth_log('cleanup failed: ' . $e->getMessage());
    }
}
