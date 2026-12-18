<?php
/**
 * /api/me/mcp* – KI-Verbindung im eigenen Konto: Server-Adresse, verbundene
 * Apps (OAuth-Grants) und persönliche Zugriffstoken (PATs).
 */

declare(strict_types=1);

const MCP_PAT_CREATE_MAX = 10; // je Person und 15 Minuten

function h_me_mcp_get(Request $request): ApiResponse
{
    mcp_require_enabled();
    $userId = $request->userId();
    $connections = q_all("SELECT g.*, c.kind AS client_kind, c.client_id, c.redirect_uris_json
                          FROM mcp_grants g LEFT JOIN oauth_clients c ON c.id = g.client_ref
                          WHERE g.user_id = ? AND g.kind = 'oauth'
                          ORDER BY g.created_at DESC, g.id DESC", [$userId]);
    $tokens = q_all("SELECT * FROM mcp_grants WHERE user_id = ? AND kind = 'pat' AND expires_at > ?
                     ORDER BY created_at DESC, id DESC", [$userId, now_iso()]);
    return ok([
        'enabled' => true,
        'serverUrl' => mcp_resource_url(),
        'scopes' => OAUTH_SCOPES,
        'connections' => array_map('mcp_connection_out', $connections),
        'tokens' => array_map('mcp_token_out', $tokens),
        'limits' => ['maxTokens' => MCP_PAT_MAX_ACTIVE, 'expiresInDays' => MCP_PAT_EXPIRY_DAYS, 'defaultExpiresInDays' => MCP_PAT_DEFAULT_DAYS],
        // Token erstellen verlangt eine frische Anmeldung (< 10 min) oder currentPassword.
        'reauthRequired' => !login_is_recent($request),
    ]);
}

function h_me_mcp_connection_delete(Request $request): ApiResponse
{
    mcp_require_enabled();
    $id = me_mcp_id($request);
    $deleted = q("DELETE FROM mcp_grants WHERE id = ? AND user_id = ? AND kind = 'oauth'", [$id, $request->userId()])->rowCount();
    if ($deleted !== 1) {
        fail_not_found('Diese Verbindung gibt es nicht (mehr).');
    }
    return ok(['ok' => true]);
}

function h_me_mcp_token_create(Request $request): ApiResponse
{
    mcp_require_enabled();
    $userId = $request->userId();
    rl_count_request([rl_bucket('mcp-pat-create', 'user', (string) $userId)], MCP_PAT_CREATE_MAX);
    $body = $request->json();

    $errors = [];
    $name = prop($body, 'name');
    if (!is_string($name) || trim($name) === '') {
        $errors['name'] = 'Bitte gib dem Token einen Namen, z. B. „Laptop – Claude Code“.';
    } elseif (mb_strlen(trim($name)) > 100) {
        $errors['name'] = 'Der Name darf höchstens 100 Zeichen lang sein.';
    } elseif (has_control_chars($name)) {
        $errors['name'] = 'Der Name enthält ungültige Zeichen.';
    }
    $scopes = prop($body, 'scopes');
    $normalized = is_array($scopes) && array_is_list($scopes) && array_filter($scopes, static fn ($s): bool => !is_string($s) || !in_array($s, OAUTH_SCOPES, true)) === []
        ? oauth_scopes_normalize($scopes) : [];
    if ($normalized === []) {
        $errors['scopes'] = 'Bitte wähle die Berechtigungen: ["sessions:read"] oder ["sessions:read", "sessions:write"].';
    }
    $days = has_prop($body, 'expiresInDays') ? prop($body, 'expiresInDays') : MCP_PAT_DEFAULT_DAYS;
    if (!is_int($days) || !in_array($days, MCP_PAT_EXPIRY_DAYS, true)) {
        $errors['expiresInDays'] = 'Die Gültigkeit muss 30, 90, 180 oder 365 Tage betragen.';
    }
    throw_if_errors($errors);
    // Ein Token gilt bis zu einem Jahr und überlebt das Abmelden: wie beim
    // Hinzufügen eines Passkeys nur mit frischer Anmeldung oder Passwort.
    reauth_require($request, $body);

    $created = db_locked('mcp-pat-' . $userId, static function () use ($userId, $name, $normalized, $days): array {
        if (mcp_pat_active_count($userId) >= MCP_PAT_MAX_ACTIVE) {
            fail_validation([], 'Du hast bereits ' . MCP_PAT_MAX_ACTIVE . ' aktive Zugriffstoken. Widerrufe zuerst nicht mehr benötigte Token.');
        }
        return mcp_pat_create($userId, trim($name), $normalized, $days);
    });
    $row = q_one('SELECT * FROM mcp_grants WHERE id = ?', [$created['grantId']]);
    return ok(['token' => mcp_token_out($row), 'secret' => $created['secret']], 201);
}

function h_me_mcp_token_delete(Request $request): ApiResponse
{
    mcp_require_enabled();
    $id = me_mcp_id($request);
    $deleted = q("DELETE FROM mcp_grants WHERE id = ? AND user_id = ? AND kind = 'pat'", [$id, $request->userId()])->rowCount();
    if ($deleted !== 1) {
        fail_not_found('Dieses Token gibt es nicht (mehr).');
    }
    return ok(['ok' => true]);
}

function me_mcp_id(Request $request): int
{
    $id = parse_id_segment($request->params['id'] ?? '');
    if ($id === null) {
        fail(400, 'bad_request', 'Ungültige ID.');
    }
    return $id;
}
