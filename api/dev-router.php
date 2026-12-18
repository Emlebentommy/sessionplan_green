<?php
/**
 * Router für den eingebauten PHP-Server (nur Entwicklung):
 *
 *   php -S 127.0.0.1:8081 api/dev-router.php
 *
 * Leitet /api/* und /.well-known/oauth-*, /.well-known/openid-configuration
 * an api/index.php weiter und beantwortet alles andere mit 404.
 * Dateien unter api/ (z. B. _lib/*.php) werden nie direkt ausgeliefert.
 */

declare(strict_types=1);

$path = (string) (parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?? '');

// OAuth-/MCP-Metadaten liegen an der Wurzel des Hosts (RFC 8414/9728); Apache
// leitet sie per public/.htaccess ebenfalls an die API.
if ($path === '/api' || str_starts_with($path, '/api/')
    || preg_match('#^/\.well-known/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(/|$)#', $path)) {
    require __DIR__ . '/index.php';
    return true;
}

http_response_code(404);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
echo '{"error":"not_found","message":"Der Entwicklungsserver liefert nur /api/ aus."}';
return true;
