<?php
/**
 * MCP-Server (Streamable HTTP, zustandslos, nur JSON, kein SSE) für
 * POST /api/mcp. „Dual-era“: dieselbe URL bedient
 *   - ältere Clients (2025-03-26, 2025-06-18, 2025-11-25) mit initialize und
 *     MCP-Protocol-Version-Header (fehlt er: 2025-03-26), sowie
 *   - 2026-07-28 ohne initialize: Version und Fähigkeiten in params._meta,
 *     Pflicht-Header Mcp-Method/Mcp-Name, server/discover, resultType.
 * Es wird nie eine Mcp-Session-Id vergeben.
 *
 * Reihenfolge: Origin (403) → Bearer-Token (401/429) → Rate-Limit (429) →
 * Body (413/-32700/-32600) → Benachrichtigung/Antwort (202) → Ära und
 * Header-Prüfungen → Methode.
 */

declare(strict_types=1);

const MCP_MODERN_VERSIONS = ['2026-07-28'];
const MCP_LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MCP_LEGACY_DEFAULT = '2025-11-25';
const MCP_LEGACY_NO_HEADER = '2025-03-26';
const MCP_SERVER_VERSION = '1.0.0';
const MCP_BODY_LIMIT = 2 * 1024 * 1024 + 64 * 1024;
const MCP_REQUESTS_PER_MINUTE = 120;       // je Verbindung/Token
const MCP_UNAUTHORIZED_PER_MINUTE = 120;   // 401-Antworten je IP
const MCP_META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const MCP_META_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';
const MCP_META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';
const MCP_BUILTIN_ORIGINS = ['https://claude.ai', 'https://claude.com', 'https://chatgpt.com'];

const MCP_ERR_PARSE = -32700;
const MCP_ERR_INVALID_REQUEST = -32600;
const MCP_ERR_METHOD_NOT_FOUND = -32601;
const MCP_ERR_INVALID_PARAMS = -32602;
const MCP_ERR_INTERNAL = -32603;
const MCP_ERR_HEADER_MISMATCH = -32020;
const MCP_ERR_UNSUPPORTED_VERSION = -32022;
/** Anwendungsfehler außerhalb des reservierten Bereichs. */
const MCP_ERR_INSUFFICIENT_SCOPE = -31003;
const MCP_ERR_RATE_LIMITED = -31029;

const MCP_INSTRUCTIONS = 'Sessionplan stores agendas ("sessions") for workshops and events in the user\'s account. '
    . 'Use list_sessions/get_session to read. Use create_session for new plans; call get_session_format first if unsure about '
    . 'the JSON format. To change an existing session, call get_session, modify the returned data and send it back complete '
    . 'with update_session and the returned version as baseVersion. Never invent session IDs. Durations are minutes. '
    . 'Write titles and notes in the user\'s language. After creating or updating, show the user the returned link.';

/** Abbruch mit HTTP-Status und JSON-RPC-Fehler (bzw. OAuth-Body bei 401/403). */
final class McpHttpError extends RuntimeException
{
    /**
     * @param array<string,mixed>|null $body    eigener Body statt JSON-RPC-Fehler
     * @param array<string,string>     $headers
     */
    public function __construct(
        public readonly int $status,
        public readonly int $rpcCode,
        string $message,
        public readonly mixed $id = null,
        public readonly mixed $data = null,
        public readonly array $headers = [],
        public readonly ?array $body = null,
    ) {
        parent::__construct($message);
    }
}

/** Origin-Header oder null. */
function mcp_request_origin(): ?string
{
    $origin = $_SERVER['HTTP_ORIGIN'] ?? null;
    return is_string($origin) && $origin !== '' ? $origin : null;
}

/**
 * Erlaubt: der eigene Origin, Claude (claude.ai, claude.com), ChatGPT
 * (chatgpt.com) und SP_MCP_ALLOWED_ORIGINS. "null" und alles andere nicht.
 */
function mcp_origin_allowed(string $origin): bool
{
    $normalized = sp_origin_normalize($origin);
    if ($normalized === null) {
        return false;
    }
    $allowed = array_merge([sp_public_url()], MCP_BUILTIN_ORIGINS, sp_mcp_allowed_origins_extra());
    return in_array($normalized, $allowed, true);
}

/** @return array<string,mixed> */
function mcp_server_info(): array
{
    $base = oauth_issuer();
    return [
        'name' => 'sessionplan',
        'title' => (string) (settings_get()['branding']['appName'] ?? 'Sessionplan'),
        'version' => MCP_SERVER_VERSION,
        'websiteUrl' => $base,
        'icons' => [['src' => $base . '/pwa/icon-192.png', 'mimeType' => 'image/png', 'sizes' => ['192x192']]],
    ];
}

/**
 * WWW-Authenticate für 401/403 (RFC 6750, RFC 9728 resource_metadata).
 */
function mcp_www_authenticate(?string $error = null, ?string $description = null): string
{
    $parts = [];
    if ($error !== null) {
        $parts[] = 'error="' . $error . '"';
    }
    if ($description !== null) {
        $parts[] = 'error_description="' . $description . '"';
    }
    $parts[] = 'resource_metadata="' . mcp_resource_metadata_url() . '"';
    $parts[] = 'scope="' . implode(' ', OAUTH_SCOPES) . '"';
    return 'Bearer ' . implode(', ', $parts);
}

/**
 * Prüft das Bearer-Token (nur Header, nie Cookies). 401 mit
 * WWW-Authenticate startet bei Claude & Co. die Anmeldung.
 *
 * @return array{user: array<string,mixed>, grantId: int, kind: string, scopes: list<string>, name: string}
 */
function mcp_authenticate(Request $request): array
{
    $token = $request->bearerToken();
    $auth = $token !== null ? mcp_token_validate($token) : null;
    if ($auth !== null) {
        return $auth;
    }
    $retry = rl_hit(rl_ip_bucket('mcp-401'), MCP_UNAUTHORIZED_PER_MINUTE, 60);
    if ($retry !== null) {
        throw new McpHttpError(429, MCP_ERR_RATE_LIMITED, 'Rate limit exceeded', null, ['retryAfter' => $retry], ['Retry-After' => (string) $retry]);
    }
    if ($token === null && $request->authorization() === null) {
        throw new McpHttpError(401, 0, 'Authentication required', null, null, ['WWW-Authenticate' => mcp_www_authenticate()], [
            'error' => 'invalid_request',
            'error_description' => 'Authentication required: connect via OAuth or send a personal access token as "Authorization: Bearer <token>".',
        ]);
    }
    $description = 'The access token is invalid or expired';
    throw new McpHttpError(401, 0, $description, null, null, ['WWW-Authenticate' => mcp_www_authenticate('invalid_token', $description)], [
        'error' => 'invalid_token',
        'error_description' => $description,
    ]);
}

/** Liest und dekodiert den JSON-RPC-Body (eine Nachricht, kein Batch). */
function mcp_parse_body(Request $request): stdClass
{
    try {
        $raw = $request->rawBody(MCP_BODY_LIMIT);
    } catch (ApiError $e) {
        throw new McpHttpError($e->status === 413 ? 413 : 400, MCP_ERR_INVALID_REQUEST, $e->status === 413 ? 'Request body too large' : 'Request body could not be read');
    }
    if (strlen($raw) > 2 * SP_JSON_MAX_CONTAINERS && json_container_count($raw, SP_JSON_MAX_CONTAINERS + 1) > SP_JSON_MAX_CONTAINERS) {
        throw new McpHttpError(413, MCP_ERR_INVALID_REQUEST, 'Request body too deeply structured');
    }
    try {
        $message = json_decode($raw, false, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        throw new McpHttpError(400, MCP_ERR_PARSE, 'Parse error');
    }
    if (is_array($message)) {
        throw new McpHttpError(400, MCP_ERR_INVALID_REQUEST, 'Batching is not supported');
    }
    if (!$message instanceof stdClass || ($message->jsonrpc ?? null) !== '2.0') {
        throw new McpHttpError(400, MCP_ERR_INVALID_REQUEST, 'Invalid Request: expected a JSON-RPC 2.0 object');
    }
    return $message;
}

/** Wert eines Mcp-Name-Headers; "=?base64?…?=" wird dekodiert (Nicht-ASCII-Namen). */
function mcp_decode_header_value(?string $value): ?string
{
    if ($value === null) {
        return null;
    }
    if (preg_match('/^=\?base64\?([A-Za-z0-9+\/=]*)\?=$/D', $value, $m)) {
        $decoded = base64_decode($m[1], true);
        return $decoded === false ? null : $decoded;
    }
    return $value;
}

/**
 * Bearbeitet POST /api/mcp vollständig und liefert immer JSON (oder 202 ohne
 * Body). Fehler der Protokollschicht werden zu HTTP-Status + JSON-RPC-Fehler.
 */
function mcp_handle(Request $request): ApiResponse
{
    $origin = mcp_request_origin();
    $cors = [];
    if ($origin !== null) {
        if (!mcp_origin_allowed($origin)) {
            error_log('[sessionplan] mcp: origin rejected: ' . str_clip(preg_replace('/[^\x20-\x7E]/', '?', $origin) ?? '', 200));
            return new ApiResponse(403, ['jsonrpc' => '2.0', 'id' => null, 'error' => ['code' => MCP_ERR_INVALID_REQUEST, 'message' => 'Origin not allowed']]);
        }
        $cors = mcp_cors_headers($origin);
    }
    try {
        $auth = mcp_authenticate($request);
        $retry = rl_hit(rl_bucket('mcp', 'grant', (string) $auth['grantId']), MCP_REQUESTS_PER_MINUTE, 60);
        if ($retry !== null) {
            throw new McpHttpError(429, MCP_ERR_RATE_LIMITED, 'Rate limit exceeded', null, ['retryAfter' => $retry], ['Retry-After' => (string) $retry]);
        }
        $message = mcp_parse_body($request);
        $response = mcp_dispatch_message($request, $auth, $message);
        oauth_cleanup_opportunistic();
        return new ApiResponse($response->status, $response->body, $cors + $response->headers);
    } catch (McpHttpError $e) {
        $body = $e->body ?? ['jsonrpc' => '2.0', 'id' => $e->id, 'error' => array_filter([
            'code' => $e->rpcCode,
            'message' => $e->getMessage(),
            'data' => $e->data,
        ], static fn ($v): bool => $v !== null)];
        return new ApiResponse($e->status, $body, $cors + $e->headers);
    }
}

/**
 * @param array{user: array<string,mixed>, grantId: int, kind: string, scopes: list<string>, name: string} $auth
 */
function mcp_dispatch_message(Request $request, array $auth, stdClass $message): ApiResponse
{
    // Antworten und Benachrichtigungen (ohne id): 202 ohne Body.
    if (property_exists($message, 'result') || property_exists($message, 'error')) {
        return new ApiResponse(202, null);
    }
    if (!property_exists($message, 'id')) {
        if (!is_string($message->method ?? null)) {
            throw new McpHttpError(400, MCP_ERR_INVALID_REQUEST, 'Invalid Request: method missing');
        }
        return new ApiResponse(202, null);
    }
    $id = $message->id;
    if (!is_string($id) && !is_int($id)) {
        throw new McpHttpError(400, MCP_ERR_INVALID_REQUEST, 'Invalid Request: id must be a string or an integer');
    }
    $method = $message->method ?? null;
    if (!is_string($method) || $method === '') {
        throw new McpHttpError(400, MCP_ERR_INVALID_REQUEST, 'Invalid Request: method missing', $id);
    }
    $params = property_exists($message, 'params') ? $message->params : new stdClass();
    if (!$params instanceof stdClass) {
        throw new McpHttpError(400, MCP_ERR_INVALID_PARAMS, 'Invalid params: params must be an object', $id);
    }

    $meta = $params->_meta ?? null;
    $header = $request->header('MCP-Protocol-Version');
    if ($method === 'initialize') {
        return mcp_result($id, mcp_initialize_result($params), false);
    }
    if ($meta instanceof stdClass && property_exists($meta, MCP_META_VERSION)) {
        return mcp_dispatch_modern($request, $auth, $id, $method, $params, $meta, $header);
    }
    if ($header !== null && !in_array($header, MCP_LEGACY_VERSIONS, true)) {
        if (in_array($header, MCP_MODERN_VERSIONS, true)) {
            throw new McpHttpError(400, MCP_ERR_INVALID_PARAMS, 'Invalid params: _meta["' . MCP_META_VERSION . '"] is required for protocol version ' . $header, $id);
        }
        throw new McpHttpError(400, MCP_ERR_INVALID_REQUEST, 'Unsupported MCP-Protocol-Version: ' . str_clip($header, 40)
            . ' (supported: ' . implode(', ', array_merge(MCP_MODERN_VERSIONS, MCP_LEGACY_VERSIONS)) . ')', $id);
    }
    return match ($method) {
        'ping' => mcp_result($id, new stdClass(), false),
        'tools/list' => mcp_result($id, ['tools' => mcp_tool_definitions_checked($id)], false),
        'tools/call' => mcp_tools_call($auth, $id, $params, false),
        default => throw new McpHttpError(200, MCP_ERR_METHOD_NOT_FOUND, 'Method not found: ' . str_clip($method, 100), $id),
    };
}

/**
 * Anfrage im Format 2026-07-28 (zustandslos).
 *
 * @param array{user: array<string,mixed>, grantId: int, kind: string, scopes: list<string>, name: string} $auth
 */
function mcp_dispatch_modern(Request $request, array $auth, int|string $id, string $method, stdClass $params, stdClass $meta, ?string $header): ApiResponse
{
    $version = $meta->{MCP_META_VERSION};
    if (!is_string($version) || !in_array($version, MCP_MODERN_VERSIONS, true)) {
        throw new McpHttpError(400, MCP_ERR_UNSUPPORTED_VERSION, 'Unsupported protocol version', $id, [
            'supported' => array_merge(MCP_MODERN_VERSIONS, MCP_LEGACY_VERSIONS),
            'requested' => is_string($version) ? str_clip($version, 40) : null,
        ]);
    }
    if ($header !== $version) {
        throw new McpHttpError(400, MCP_ERR_HEADER_MISMATCH, 'Header mismatch: MCP-Protocol-Version must equal _meta["' . MCP_META_VERSION . '"]', $id);
    }
    if ($request->header('Mcp-Method') !== $method) {
        throw new McpHttpError(400, MCP_ERR_HEADER_MISMATCH, 'Header mismatch: Mcp-Method must equal the request method', $id);
    }
    if (in_array($method, ['tools/call', 'resources/read', 'prompts/get'], true)) {
        $name = mcp_decode_header_value($request->header('Mcp-Name'));
        $expected = $method === 'resources/read' ? ($params->uri ?? null) : ($params->name ?? null);
        if ($name === null || $name !== $expected) {
            throw new McpHttpError(400, MCP_ERR_HEADER_MISMATCH, 'Header mismatch: Mcp-Name must equal params.' . ($method === 'resources/read' ? 'uri' : 'name'), $id);
        }
    }
    if (!property_exists($meta, MCP_META_CAPABILITIES)) {
        throw new McpHttpError(400, MCP_ERR_INVALID_PARAMS, 'Invalid params: _meta["' . MCP_META_CAPABILITIES . '"] is required', $id);
    }
    return match ($method) {
        'server/discover' => mcp_result($id, [
            'supportedVersions' => array_merge(MCP_MODERN_VERSIONS, MCP_LEGACY_VERSIONS),
            'capabilities' => ['tools' => ['listChanged' => false]],
            'serverInfo' => mcp_server_info(),
            'instructions' => MCP_INSTRUCTIONS,
            'ttlMs' => 3_600_000,
            'cacheScope' => 'public',
        ], true),
        'tools/list' => mcp_result($id, ['tools' => mcp_tool_definitions_checked($id), 'ttlMs' => 300_000, 'cacheScope' => 'public'], true),
        'tools/call' => mcp_tools_call($auth, $id, $params, true),
        default => throw new McpHttpError(404, MCP_ERR_METHOD_NOT_FOUND, 'Method not found: ' . str_clip($method, 100), $id),
    };
}

/** @return array<string,mixed> */
function mcp_initialize_result(stdClass $params): array
{
    $requested = $params->protocolVersion ?? null;
    return [
        'protocolVersion' => is_string($requested) && in_array($requested, MCP_LEGACY_VERSIONS, true) ? $requested : MCP_LEGACY_DEFAULT,
        'capabilities' => ['tools' => ['listChanged' => false]],
        'serverInfo' => mcp_server_info(),
        'instructions' => MCP_INSTRUCTIONS,
    ];
}

/**
 * JSON-RPC-Erfolg. Im Format 2026-07-28 mit resultType und serverInfo in _meta.
 *
 * @param array<string,mixed>|stdClass $result
 */
function mcp_result(int|string $id, array|stdClass $result, bool $modern): ApiResponse
{
    if ($modern) {
        $result = (array) $result;
        $result['resultType'] = 'complete';
        $result['_meta'] = [MCP_META_SERVER_INFO => mcp_server_info()];
    }
    return new ApiResponse(200, ['jsonrpc' => '2.0', 'id' => $id, 'result' => $result]);
}

/** @return list<array<string,mixed>> */
function mcp_tool_definitions_checked(int|string $id): array
{
    try {
        return mcp_tool_definitions();
    } catch (McpSchemaError $e) {
        error_log('[sessionplan] mcp: schema problem: ' . $e->getMessage());
        throw new McpHttpError(500, MCP_ERR_INTERNAL, 'Server configuration error', $id);
    }
}

/**
 * tools/call: Name prüfen, Scope prüfen, ausführen.
 *
 * @param array{user: array<string,mixed>, grantId: int, kind: string, scopes: list<string>, name: string} $auth
 */
function mcp_tools_call(array $auth, int|string $id, stdClass $params, bool $modern): ApiResponse
{
    $name = $params->name ?? null;
    if (!is_string($name) || !mcp_tool_exists($name)) {
        throw new McpHttpError(200, MCP_ERR_INVALID_PARAMS, 'Unknown tool: ' . (is_string($name) ? str_clip($name, 64) : '(none)'), $id);
    }
    $args = property_exists($params, 'arguments') && $params->arguments !== null ? $params->arguments : new stdClass();
    if (!$args instanceof stdClass) {
        return mcp_result($id, mcp_tool_error_result('arguments must be an object.'), $modern);
    }
    $required = mcp_tool_is_write($name) ? 'sessions:write' : 'sessions:read';
    if (!in_array($required, $auth['scopes'], true)) {
        mcp_audit($auth, $name, null, 'denied');
        if ($auth['kind'] === 'oauth') {
            // Schritt-für-Schritt-Freigabe: der Client fragt nach mehr Rechten.
            $description = $required === 'sessions:write'
                ? 'Writing sessions requires the sessions:write scope'
                : 'Reading sessions requires the sessions:read scope';
            throw new McpHttpError(403, MCP_ERR_INSUFFICIENT_SCOPE, 'Insufficient scope: ' . $description, $id, null, [
                'WWW-Authenticate' => mcp_www_authenticate('insufficient_scope', $description),
            ]);
        }
        return mcp_result($id, mcp_tool_error_result($required === 'sessions:write'
            ? 'This personal access token is read-only (sessions:read). Create a token with write access in the Sessionplan settings (KI & MCP).'
            : 'This personal access token cannot read sessions.'), $modern);
    }
    try {
        return mcp_result($id, mcp_tool_call($auth, $name, $args), $modern);
    } catch (McpSchemaError $e) {
        error_log('[sessionplan] mcp: schema problem: ' . $e->getMessage());
        throw new McpHttpError(500, MCP_ERR_INTERNAL, 'Server configuration error', $id);
    }
}
