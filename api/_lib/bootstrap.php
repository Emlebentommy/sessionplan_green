<?php
/**
 * Bootstrap der Sessionplan-API.
 *
 * Lädt alle Bibliotheksdateien und die .env-Konfiguration. Hat keine
 * Seiteneffekte auf die HTTP-Antwort: Header und Ausgabe entstehen erst in
 * sp_handle_request() (router.php). Dadurch kann auch die CLI (api/cli.php)
 * diese Datei laden.
 */

declare(strict_types=1);

if (PHP_VERSION_ID < 80300) {
    if (PHP_SAPI !== 'cli') {
        http_response_code(500);
        header('Content-Type: application/json; charset=utf-8');
        echo '{"error":"server_error","message":"Sessionplan benötigt PHP 8.3 oder neuer."}';
    } else {
        fwrite(STDERR, 'Sessionplan benötigt PHP 8.3 oder neuer (läuft: ' . PHP_VERSION . ").\n");
    }
    exit(1);
}

/** Verzeichnis der API (…/api). */
define('SP_API_DIR', dirname(__DIR__));
/** Webroot, in dem api/ liegt (lokal: Repo-Wurzel, deployt: z. B. public_html). */
define('SP_WEBROOT', dirname(SP_API_DIR));

require_once __DIR__ . '/env.php';
require_once __DIR__ . '/util.php';
require_once __DIR__ . '/http.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/migrations.php';
require_once __DIR__ . '/validation.php';
require_once __DIR__ . '/ratelimit.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/settings.php';
require_once __DIR__ . '/models.php';
require_once __DIR__ . '/blobs.php';
require_once __DIR__ . '/attachments.php';
require_once __DIR__ . '/live.php';
require_once __DIR__ . '/handlers/auth.php';
require_once __DIR__ . '/handlers/me.php';
require_once __DIR__ . '/handlers/sessions.php';
require_once __DIR__ . '/handlers/shares.php';
require_once __DIR__ . '/handlers/public.php';
require_once __DIR__ . '/handlers/admin.php';
require_once __DIR__ . '/handlers/attachments.php';
require_once __DIR__ . '/handlers/live.php';
require_once __DIR__ . '/webauthn.php';
require_once __DIR__ . '/passkeys.php';
require_once __DIR__ . '/handlers/passkeys.php';
require_once __DIR__ . '/oauth.php';
require_once __DIR__ . '/mcp/session_validator.php';
require_once __DIR__ . '/mcp/tools.php';
require_once __DIR__ . '/mcp/server.php';
require_once __DIR__ . '/handlers/oauth.php';
require_once __DIR__ . '/handlers/mcp.php';
require_once __DIR__ . '/handlers/me_mcp.php';
require_once __DIR__ . '/avatars.php';
require_once __DIR__ . '/handlers/avatars.php';
require_once __DIR__ . '/agenda.php';
require_once __DIR__ . '/secrets.php';
require_once __DIR__ . '/smtp.php';
require_once __DIR__ . '/mail.php';
require_once __DIR__ . '/mail_templates.php';
require_once __DIR__ . '/handlers/mail.php';
require_once __DIR__ . '/field_visibility.php';
require_once __DIR__ . '/history_diff.php';
require_once __DIR__ . '/plan_upgrade.php';
require_once __DIR__ . '/history.php';
require_once __DIR__ . '/member_persons.php';
require_once __DIR__ . '/handlers/history.php';
require_once __DIR__ . '/router.php';

sp_env_load();
