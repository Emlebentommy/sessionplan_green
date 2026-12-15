<?php
/**
 * POST /api/mcp – MCP-Endpunkt (Streamable HTTP, nur JSON) sowie die
 * CORS-Regeln für /api/mcp, /api/oauth/* und /.well-known/*.
 * Ablauf und Protokoll: mcp/server.php; Vertrag: docs/API.md „KI-Verbindung (MCP)“.
 */

declare(strict_types=1);

function h_mcp_post(Request $request): ApiResponse
{
    if (!sp_mcp_enabled()) {
        fail_not_found('MCP ist auf diesem Server nicht aktiviert.');
    }
    return mcp_handle($request);
}

/**
 * Header für Preflights (OPTIONS):
 * - /.well-known/oauth-* und /api/oauth/{register,token,revoke}: für alle
 *   Origins ohne Credentials (browserbasierte Clients wie der MCP Inspector).
 * - /api/mcp: nur für erlaubte Origins (mcp_origin_allowed()), gespiegelt.
 * - alles andere: keine CORS-Header (nur Same-Origin).
 *
 * @return array<string,string>
 */
function mcp_cors_preflight_headers(string $path): array
{
    if (!sp_mcp_enabled()) {
        return [];
    }
    if (oauth_is_public_cors_path($path)) {
        return oauth_public_cors_headers() + [
            'Access-Control-Allow-Methods' => 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers' => 'Content-Type, Authorization',
            'Access-Control-Max-Age' => '600',
        ];
    }
    if ($path === 'mcp') {
        $origin = mcp_request_origin();
        if ($origin === null || !mcp_origin_allowed($origin)) {
            return [];
        }
        return mcp_cors_headers($origin) + [
            'Access-Control-Allow-Methods' => 'POST, OPTIONS',
            'Access-Control-Allow-Headers' => 'Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Session-Id, Last-Event-ID',
            'Access-Control-Max-Age' => '600',
        ];
    }
    return [];
}

/** Pfade (relativ zu /api bzw. .well-known/…), die CORS für alle Origins erlauben. */
function oauth_is_public_cors_path(string $path): bool
{
    return str_starts_with($path, '.well-known/')
        || in_array($path, ['oauth/register', 'oauth/token', 'oauth/revoke'], true);
}

/** @return array<string,string> */
function oauth_public_cors_headers(): array
{
    return ['Access-Control-Allow-Origin' => '*'];
}

/**
 * CORS-Header einer Antwort von /api/mcp für einen erlaubten Origin.
 *
 * @return array<string,string>
 */
function mcp_cors_headers(string $origin): array
{
    return [
        'Access-Control-Allow-Origin' => $origin,
        'Vary' => 'Origin',
        'Access-Control-Expose-Headers' => 'WWW-Authenticate, Retry-After',
    ];
}
