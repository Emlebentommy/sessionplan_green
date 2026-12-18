<?php
/**
 * Router for PHP's built-in server in the end-to-end smoke test
 * (scripts/e2e-smoke.cjs, `npm run e2e`):
 *
 *   php -S 127.0.0.1:8090 -t dist tests/e2e/router.php
 *
 * - /api/* and the OAuth metadata under /.well-known/ (oauth-*,
 *   openid-configuration): the PHP API (the repository's api/, else the copy
 *   the build put into the web root), as public/.htaccess routes them
 * - files that exist in the web root (dist/): served as they are
 * - everything else: the SPA shell (index.html), like Apache's .htaccess does,
 *   with the Content-Security-Policy of that .htaccess, so the test notices
 *   anything the policy would block in production
 *
 * Only for local tests, never for deployment.
 */

declare(strict_types=1);

$root = rtrim((string) ($_SERVER['DOCUMENT_ROOT'] ?? ''), '/');
$path = (string) (parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?? '/');

if ($path === '/api' || str_starts_with($path, '/api/')
    || preg_match('#^/\.well-known/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(/|$)#', $path)) {
    $repoApi = dirname(__DIR__, 2) . '/api/index.php';
    require is_file($repoApi) ? $repoApi : $root . '/api/index.php';
    return true;
}

$isPlainFile = $path !== '/'
    && !str_contains($path, '..')
    && !str_ends_with($path, '.php')
    && is_file($root . $path);
if ($isPlainFile) {
    return false;
}

header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-cache');
$htaccess = @file_get_contents($root . '/.htaccess');
if (is_string($htaccess) && preg_match('/^\s*Header\s+always\s+set\s+Content-Security-Policy\s+"([^"]+)"/mi', $htaccess, $match)) {
    header('Content-Security-Policy: ' . $match[1]);
}
readfile($root . '/index.html');
return true;
