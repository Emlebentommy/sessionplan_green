<?php
/**
 * Router für den eingebauten PHP-Server (nur Entwicklung):
 *
 *   php -S 127.0.0.1:8081 api/dev-router.php
 *
 * Leitet /api/* an api/index.php weiter und beantwortet alles andere mit 404.
 * Dateien unter api/ (z. B. _lib/*.php) werden nie direkt ausgeliefert.
 */

declare(strict_types=1);

$path = (string) (parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?? '');

if ($path === '/api' || str_starts_with($path, '/api/')) {
    require __DIR__ . '/index.php';
    return true;
}

http_response_code(404);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
echo '{"error":"not_found","message":"Der Entwicklungsserver liefert nur /api/ aus."}';
return true;
