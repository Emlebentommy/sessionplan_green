<?php
/**
 * Routing und Request-Lebenszyklus.
 *
 * Jede Route hat eine Zugriffsstufe:
 *   public – ohne Login; schreibende Methoden brauchen X-Requested-With: sessionplan
 *   user   – Login nötig; schreibende Methoden brauchen X-CSRF-Token
 *   admin  – wie user, zusätzlich Rolle admin
 *   wellknown/oauth/mcp – KI-Verbindung: keine Prüfung hier, der Handler prüft
 *            selbst (Bearer-Token bzw. OAuth-Regeln, eigenes Fehlerformat, CORS)
 */

declare(strict_types=1);

/**
 * @return list<array{0: string, 1: string, 2: callable-string, 3: string}>
 */
function sp_routes(): array
{
    return [
        ['GET', 'auth/state', 'h_auth_state', 'public'],
        ['POST', 'auth/setup', 'h_auth_setup', 'public'],
        ['POST', 'auth/login', 'h_auth_login', 'public'],
        ['POST', 'auth/logout', 'h_auth_logout', 'user'],
        ['POST', 'auth/register', 'h_auth_register', 'public'],
        ['GET', 'auth/invite/{token}', 'h_auth_invite_info', 'public'],
        ['GET', 'auth/reset/{token}', 'h_auth_reset_info', 'public'],
        ['POST', 'auth/reset', 'h_auth_reset', 'public'],

        ['GET', 'me', 'h_me_get', 'user'],
        ['PATCH', 'me', 'h_me_patch', 'user'],
        ['POST', 'me/password', 'h_me_password', 'user'],
        ['PUT', 'me/prefs', 'h_me_prefs_put', 'user'],
        ['GET', 'me/library', 'h_me_library_get', 'user'],
        ['PUT', 'me/library', 'h_me_library_put', 'user'],
        ['GET', 'users', 'h_users_search', 'user'],

        ['GET', 'sessions', 'h_sessions_list', 'user'],
        ['POST', 'sessions', 'h_sessions_create', 'user'],
        ['GET', 'sessions/{id}', 'h_session_get', 'user'],
        ['PUT', 'sessions/{id}', 'h_session_put', 'user'],
        ['PATCH', 'sessions/{id}', 'h_session_patch', 'user'],
        ['DELETE', 'sessions/{id}', 'h_session_delete', 'user'],
        ['GET', 'sessions/{id}/version', 'h_session_version', 'user'],
        ['POST', 'sessions/{id}/duplicate', 'h_session_duplicate', 'user'],
        ['POST', 'sessions/{id}/transfer', 'h_session_transfer', 'user'],
        ['GET', 'sessions/{id}/shares', 'h_shares_list', 'user'],
        ['DELETE', 'sessions/{id}/shares/me', 'h_share_delete_me', 'user'],
        ['PUT', 'sessions/{id}/shares/{userId}', 'h_share_put', 'user'],
        ['DELETE', 'sessions/{id}/shares/{userId}', 'h_share_delete', 'user'],
        ['POST', 'sessions/{id}/public-link', 'h_session_public_link', 'user'],
        ['POST', 'sessions/{id}/edit-link', 'h_session_edit_link', 'user'],
        ['GET', 'sessions/{id}/attachments', 'h_attachments_list', 'user'],
        ['POST', 'sessions/{id}/attachments', 'h_attachment_upload', 'user'],
        ['GET', 'sessions/{id}/attachments/{attachmentId}', 'h_attachment_get', 'user'],
        ['DELETE', 'sessions/{id}/attachments/{attachmentId}', 'h_attachment_delete', 'user'],
        ['GET', 'sessions/{id}/live', 'h_session_live_get', 'user'],
        ['PUT', 'sessions/{id}/live', 'h_session_live_put', 'user'],

        ['GET', 'public/{token}', 'h_public_get', 'public'],
        ['GET', 'public/{token}/version', 'h_public_version', 'public'],
        ['GET', 'public/{token}/live', 'h_public_live', 'public'],
        ['GET', 'public/{token}/attachments/{attachmentId}', 'h_public_attachment_get', 'public'],
        ['POST', 'join/{token}', 'h_join', 'user'],

        ['GET', 'admin/users', 'h_admin_users_list', 'admin'],
        ['POST', 'admin/users', 'h_admin_users_create', 'admin'],
        ['PATCH', 'admin/users/{id}', 'h_admin_users_patch', 'admin'],
        ['DELETE', 'admin/users/{id}', 'h_admin_users_delete', 'admin'],
        ['POST', 'admin/users/{id}/reset-link', 'h_admin_users_reset_link', 'admin'],
        ['GET', 'admin/invites', 'h_admin_invites_list', 'admin'],
        ['POST', 'admin/invites', 'h_admin_invites_create', 'admin'],
        ['DELETE', 'admin/invites/{id}', 'h_admin_invites_delete', 'admin'],
        ['GET', 'admin/settings', 'h_admin_settings_get', 'admin'],
        ['PUT', 'admin/settings', 'h_admin_settings_put', 'admin'],
        ['POST', 'auth/passkey/options', 'h_passkey_login_options', 'public'],
        ['POST', 'auth/passkey/login', 'h_passkey_login', 'public'],
        ['GET', 'me/passkeys', 'h_me_passkeys_list', 'user'],
        ['POST', 'me/passkeys/options', 'h_me_passkeys_options', 'user'],
        ['POST', 'me/passkeys', 'h_me_passkeys_create', 'user'],
        ['PATCH', 'me/passkeys/{id}', 'h_me_passkeys_patch', 'user'],
        ['DELETE', 'me/passkeys/{id}', 'h_me_passkeys_delete', 'user'],
        ['DELETE', 'admin/users/{id}/passkeys', 'h_admin_users_passkeys_delete', 'admin'],
        // MCP/OAuth (docs/API.md „KI-Verbindung (MCP)“). Zugriffsstufen
        // wellknown/oauth/mcp: kein Login, kein X-Requested-With; die Handler
        // prüfen selbst (Bearer-Token, eigenes Fehlerformat, CORS).
        ['GET', '.well-known/oauth-protected-resource/api/mcp', 'h_wk_protected_resource', 'wellknown'],
        ['GET', '.well-known/oauth-protected-resource', 'h_wk_protected_resource', 'wellknown'],
        ['GET', '.well-known/oauth-authorization-server', 'h_wk_as_metadata', 'wellknown'],
        ['POST', 'oauth/register', 'h_oauth_register', 'oauth'],
        ['POST', 'oauth/token', 'h_oauth_token', 'oauth'],
        ['POST', 'oauth/revoke', 'h_oauth_revoke', 'oauth'],
        ['GET', 'oauth/consent', 'h_oauth_consent_get', 'user'],
        ['POST', 'oauth/consent', 'h_oauth_consent_post', 'user'],
        ['POST', 'mcp', 'h_mcp_post', 'mcp'],
        ['GET', 'me/mcp', 'h_me_mcp_get', 'user'],
        ['DELETE', 'me/mcp/connections/{id}', 'h_me_mcp_connection_delete', 'user'],
        ['POST', 'me/mcp/tokens', 'h_me_mcp_token_create', 'user'],
        ['DELETE', 'me/mcp/tokens/{id}', 'h_me_mcp_token_delete', 'user'],
        // Profilbilder (docs/API.md „Profilbilder“)
        ['POST', 'me/avatar', 'h_me_avatar_upload', 'user'],
        ['DELETE', 'me/avatar', 'h_me_avatar_delete', 'user'],
        ['GET', 'users/{id}/avatar', 'h_user_avatar_get', 'user'],
        ['DELETE', 'admin/users/{id}/avatar', 'h_admin_user_avatar_delete', 'admin'],
        // Ablauf-Link (docs/API.md „Ablauf-Link“) sowie Favoriten und Archiv
        ['POST', 'sessions/{id}/agenda-link', 'h_session_agenda_link', 'user'],
        ['GET', 'agenda/{token}', 'h_agenda_get', 'public'],
        ['GET', 'agenda/{token}/version', 'h_agenda_version', 'public'],
        ['GET', 'agenda/{token}/live', 'h_agenda_live', 'public'],
        ['PATCH', 'sessions/{id}/prefs', 'h_session_prefs_patch', 'user'],
        // E-Mail-Versand (docs/API.md „E-Mail-Versand (SMTP)“)
        ['GET', 'admin/mail', 'h_admin_mail_get', 'admin'],
        ['PUT', 'admin/mail', 'h_admin_mail_put', 'admin'],
        ['POST', 'admin/mail/test', 'h_admin_mail_test', 'admin'],
        ['POST', 'admin/invites/{id}/send', 'h_admin_invites_send', 'admin'],
        // Personen mit Zugriff (docs/API.md „Mitglieder einer Session“)
        ['GET', 'sessions/{id}/members', 'h_session_members', 'user'],
        ['POST', 'sessions/{id}/persons/link', 'h_session_person_link', 'user'],
        // Verlauf: Aktivität und Versionen (docs/API.md „Verlauf und Versionen“); nur edit/owner.
        // Nicht verwechseln: sessions/{id}/version (Einzahl) ist die Abfrage des Stands.
        ['GET', 'sessions/{id}/activity', 'h_activity_list', 'user'],
        ['GET', 'sessions/{id}/versions', 'h_versions_list', 'user'],
        ['POST', 'sessions/{id}/versions', 'h_version_create', 'user'],
        ['GET', 'sessions/{id}/versions/{versionId}', 'h_version_get', 'user'],
        ['PATCH', 'sessions/{id}/versions/{versionId}', 'h_version_patch', 'user'],
        ['DELETE', 'sessions/{id}/versions/{versionId}', 'h_version_delete', 'user'],
        ['GET', 'sessions/{id}/versions/{versionId}/compare', 'h_version_compare', 'user'],
        ['POST', 'sessions/{id}/versions/{versionId}/restore', 'h_version_restore', 'user'],
        ['GET', 'sessions/{id}/versions/{versionId}/attachments/{attachmentId}', 'h_version_attachment_get', 'user'],
    ];
}

/**
 * Pfad relativ zu /api/ ohne Query-String und ohne Schrägstriche am Rand.
 * Liegt die App in einem Unterverzeichnis, wird alles bis einschließlich
 * des ersten "/api/" abgeschnitten.
 */
function sp_request_path(): string
{
    $uri = $_SERVER['REQUEST_URI'] ?? '/';
    $path = (string) (parse_url(is_string($uri) ? $uri : '/', PHP_URL_PATH) ?? '');
    $path = preg_replace('#/{2,}#', '/', $path) ?? $path;

    // OAuth-/MCP-Metadaten liegen an der Wurzel des Hosts (RFC 8414/9728) und
    // werden per Rewrite hierher geleitet. Vor der /api/-Logik prüfen: aus
    // "/.well-known/oauth-protected-resource/api/mcp" würde sonst "mcp".
    if (preg_match('#^/\.well-known/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(/.*)?$#D', $path, $m)) {
        return trim('.well-known/' . $m[1] . ($m[2] ?? ''), '/');
    }

    $script = $_SERVER['SCRIPT_NAME'] ?? '';
    $base = is_string($script) && str_ends_with($script, '/api/index.php') ? substr($script, 0, -strlen('/index.php')) : null;
    if ($base !== null && $base !== '' && ($path === $base || str_starts_with($path, $base . '/'))) {
        $path = substr($path, strlen($base));
    } else {
        $pos = strpos($path . '/', '/api/');
        $path = $pos === false ? '' : substr($path, $pos + 4);
    }
    return trim($path, '/');
}

/**
 * @return array{route: ?array, params: array<string,string>, allowed: list<string>}
 */
function sp_match_route(string $method, string $path): array
{
    $segments = $path === '' ? [] : explode('/', $path);
    $allowed = [];
    foreach (sp_routes() as $route) {
        $pattern = explode('/', $route[1]);
        if (count($pattern) !== count($segments)) {
            continue;
        }
        $params = [];
        foreach ($pattern as $i => $part) {
            if (str_starts_with($part, '{')) {
                if ($segments[$i] === '') {
                    continue 2;
                }
                $params[substr($part, 1, -1)] = $segments[$i];
            } elseif ($part !== $segments[$i]) {
                continue 2;
            }
        }
        if ($route[0] === $method) {
            return ['route' => $route, 'params' => $params, 'allowed' => []];
        }
        $allowed[] = $route[0];
    }
    return ['route' => null, 'params' => [], 'allowed' => array_values(array_unique($allowed))];
}

function sp_handle_request(): void
{
    ini_set('display_errors', '0');
    error_reporting(E_ALL);
    set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
        if (!(error_reporting() & $severity)) {
            return false;
        }
        throw new ErrorException($message, 0, $severity, $file, $line);
    });

    send_base_headers();
    try {
        $method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
        $path = sp_request_path();

        if ($method === 'OPTIONS') {
            // Kein CORS: nur Same-Origin. Preflights fremder Origins erhalten
            // keine Access-Control-Allow-*-Header und scheitern damit.
            // Ausnahmen: OAuth-Metadaten/-Endpunkte (für alle) und /api/mcp
            // (nur erlaubte Origins), siehe mcp_cors_preflight_headers().
            foreach (mcp_cors_preflight_headers($path) as $name => $value) {
                header($name . ': ' . $value);
            }
            http_response_code(204);
            return;
        }

        $match = sp_match_route($method === 'HEAD' ? 'GET' : $method, $path);
        if ($match['route'] === null) {
            if ($match['allowed'] !== []) {
                fail(405, 'method_not_allowed', 'Diese Methode ist hier nicht erlaubt.', null, [],
                    ['Allow' => implode(', ', $match['allowed'])]);
            }
            fail_not_found('Unbekannter API-Pfad.');
        }

        [, , $handler, $access] = $match['route'];
        migrate_if_needed();

        $request = new Request($method, $path, $match['params']);
        $unsafe = !in_array($method, ['GET', 'HEAD', 'OPTIONS'], true);
        if ($access === 'public') {
            if ($unsafe) {
                require_xrw($request);
            }
        } elseif (in_array($access, ['wellknown', 'oauth', 'mcp'], true)) {
            // Fremde Clients (KI-Apps) ohne Cookie: Die Handler prüfen selbst
            // (Bearer-Token bzw. OAuth-Regeln) und antworten im jeweiligen
            // Protokollformat. Cookies werden hier nie ausgewertet.
        } else {
            require_login($request);
            if ($unsafe) {
                require_csrf($request);
            }
            if ($access === 'admin') {
                require_admin($request);
            }
        }

        $result = $handler($request);
        if ($result instanceof FileResponse) {
            send_file($result, $request);
        } else {
            send_response($result);
        }
    } catch (ApiError $e) {
        send_error($e);
    } catch (Throwable $e) {
        error_log('[sessionplan] ' . get_class($e) . ': ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine());
        $body = ['error' => 'server_error', 'message' => 'Interner Serverfehler. Bitte versuche es später erneut.'];
        if (sp_is_dev()) {
            $body['detail'] = get_class($e) . ': ' . $e->getMessage() . ' in ' . $e->getFile() . ':' . $e->getLine();
        }
        send_response(new ApiResponse(500, $body));
    } finally {
        restore_error_handler();
    }
}
