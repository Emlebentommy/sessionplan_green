<?php
/**
 * OAuth-2.1-Endpunkte für die MCP-Verbindung:
 *   GET  /.well-known/oauth-protected-resource[/api/mcp]  (RFC 9728)
 *   GET  /.well-known/oauth-authorization-server          (RFC 8414)
 *   POST /api/oauth/register  (RFC 7591, abschaltbar)
 *   POST /api/oauth/token     (Code-Tausch, Refresh mit Rotation)
 *   POST /api/oauth/revoke    (RFC 7009)
 *   GET/POST /api/oauth/consent (Freigabeseite /oauth/authorize im Frontend)
 *
 * register/token/revoke antworten im OAuth-Format { error, error_description }
 * mit CORS für alle Origins; consent im API-Format (Login + CSRF).
 */

declare(strict_types=1);

/** Fehlversuche am Token-Endpunkt je IP und 15 Minuten. */
const OAUTH_TOKEN_FAILURES_MAX = 60;
const OAUTH_REGISTER_MAX = 10;        // je IPv4-Adresse bzw. IPv6-/48 und 15 Minuten, jede Anfrage zählt
const OAUTH_REVOKE_MAX = 60;          // je IP und Minute
const OAUTH_CONSENT_GET_MAX = 60;     // je Person und 15 Minuten (CIMD-Abrufe)
const OAUTH_CONSENT_POST_MAX = 30;    // je Person und 15 Minuten
const OAUTH_CONSENT_QUERY_MAX = 12 * 1024;

function h_wk_protected_resource(Request $request): ApiResponse
{
    mcp_require_enabled();
    return new ApiResponse(200, oauth_protected_resource_metadata(), oauth_metadata_headers());
}

function h_wk_as_metadata(Request $request): ApiResponse
{
    mcp_require_enabled();
    return new ApiResponse(200, oauth_authorization_server_metadata(), oauth_metadata_headers());
}

/** @return array<string,string> */
function oauth_metadata_headers(): array
{
    return oauth_public_cors_headers() + ['Cache-Control' => 'public, max-age=300'];
}

/**
 * Führt einen OAuth-Endpunkt aus: OAuthError → { error, error_description };
 * Body-Fehler des API-Formats (400/413) → invalid_request. Jede Antwort hat
 * CORS für alle Origins und Cache-Control: no-store.
 *
 * @param callable(): ApiResponse $fn
 */
function oauth_endpoint(callable $fn): ApiResponse
{
    $headers = oauth_public_cors_headers() + ['Cache-Control' => 'no-store', 'Pragma' => 'no-cache'];
    try {
        $response = $fn();
        oauth_cleanup_opportunistic();
        return new ApiResponse($response->status, $response->body, $headers + $response->headers);
    } catch (OAuthError $e) {
        return new ApiResponse($e->status, ['error' => $e->error, 'error_description' => $e->getMessage()], $headers + $e->headers);
    } catch (ApiError $e) {
        if (in_array($e->status, [400, 413, 415], true)) {
            return new ApiResponse($e->status === 413 ? 413 : 400, ['error' => 'invalid_request', 'error_description' => 'The request body is invalid or too large.'], $headers);
        }
        throw $e;
    }
}

/** 429 im OAuth-Format. */
function oauth_rate_limited(int $retryAfter): never
{
    oauth_fail(429, 'rate_limited', 'Too many requests. Retry after ' . $retryAfter . ' seconds.', ['Retry-After' => (string) $retryAfter]);
}

/**
 * Liest einen application/x-www-form-urlencoded-Body (≤ 16 KB) ohne doppelte
 * Parameter.
 *
 * @return array<string,string>
 */
function oauth_form(Request $request): array
{
    if ($request->contentType() !== 'application/x-www-form-urlencoded') {
        oauth_fail(400, 'invalid_request', 'The request must be application/x-www-form-urlencoded.');
    }
    $error = null;
    $params = $request->form(OAUTH_BODY_LIMIT, $error);
    if ($params === null) {
        oauth_fail(400, 'invalid_request', str_starts_with((string) $error, 'duplicate:')
            ? 'Parameter ' . substr((string) $error, 10) . ' must not be repeated.'
            : 'The request body is not valid form data.');
    }
    return $params;
}

function h_oauth_register(Request $request): ApiResponse
{
    mcp_require_enabled();
    if (!sp_oauth_dcr_enabled()) {
        fail_not_found('Die dynamische Client-Registrierung ist auf diesem Server abgeschaltet.');
    }
    return oauth_endpoint(static function () use ($request): ApiResponse {
        // IPv6 je /48 (statt /64): Ein Anschluss hat meist ein ganzes /48 oder /56.
        $retry = rl_hit(rl_bucket('oauth-register', 'ip', sp_rate_limit_ip_key(sp_client_ip(), 48)), OAUTH_REGISTER_MAX, RL_WINDOW);
        if ($retry !== null) {
            oauth_rate_limited($retry);
        }
        $body = $request->json(OAUTH_BODY_LIMIT);
        return new ApiResponse(201, oauth_dcr_register($body));
    });
}

function h_oauth_token(Request $request): ApiResponse
{
    mcp_require_enabled();
    return oauth_endpoint(static function () use ($request): ApiResponse {
        $bucket = rl_ip_bucket('oauth-token');
        $retry = rl_peek($bucket, OAUTH_TOKEN_FAILURES_MAX, RL_WINDOW);
        if ($retry !== null) {
            oauth_rate_limited($retry);
        }
        try {
            if ($request->authorization() !== null) {
                oauth_fail(401, 'invalid_client', 'Client authentication is not supported; send client_id in the body (token_endpoint_auth_method "none").',
                    ['WWW-Authenticate' => 'Basic realm="sessionplan"']);
            }
            return new ApiResponse(200, oauth_token_request(oauth_form($request)));
        } catch (OAuthError $e) {
            rl_hit($bucket, OAUTH_TOKEN_FAILURES_MAX, RL_WINDOW);
            throw $e;
        }
    });
}

function h_oauth_revoke(Request $request): ApiResponse
{
    mcp_require_enabled();
    return oauth_endpoint(static function () use ($request): ApiResponse {
        $retry = rl_hit(rl_ip_bucket('oauth-revoke'), OAUTH_REVOKE_MAX, 60);
        if ($retry !== null) {
            oauth_rate_limited($retry);
        }
        oauth_revoke_request(oauth_form($request));
        return new ApiResponse(200, new stdClass());
    });
}

function h_oauth_consent_get(Request $request): ApiResponse
{
    mcp_require_enabled();
    rl_count_request([rl_bucket('oauth-consent', 'user', (string) $request->userId())], OAUTH_CONSENT_GET_MAX);
    $query = $_SERVER['QUERY_STRING'] ?? '';
    $query = is_string($query) ? $query : '';
    if (strlen($query) > OAUTH_CONSENT_QUERY_MAX) {
        fail(400, 'invalid_request', 'Die Anfrage der App ist zu lang.');
    }
    $authz = oauth_authorize_request($query);
    $user = $request->user;
    return ok([
        'client' => oauth_client_out($authz['client'], $authz['redirectUri']),
        'redirect' => [
            'uri' => $authz['redirectUri'],
            'host' => oauth_uri_host($authz['redirectUri']),
            'loopback' => oauth_is_loopback_host(oauth_uri_host($authz['redirectUri'])),
        ],
        'scopes' => array_map(static fn (string $scope): array => [
            'scope' => $scope,
            'requested' => in_array($scope, $authz['requested'], true),
        ], OAUTH_SCOPES),
        'resource' => $authz['resource'],
        'user' => ['id' => (int) $user['id'], 'name' => (string) $user['name'], 'email' => (string) $user['email']],
        // Erlauben verlangt eine frische Anmeldung (< 10 min) oder currentPassword.
        'reauthRequired' => !login_is_recent($request),
    ]);
}

function h_oauth_consent_post(Request $request): ApiResponse
{
    mcp_require_enabled();
    rl_count_request([rl_bucket('oauth-consent-post', 'user', (string) $request->userId())], OAUTH_CONSENT_POST_MAX);
    $body = $request->json(OAUTH_BODY_LIMIT);
    $query = prop($body, 'query');
    if (!is_string($query) || strlen($query) > OAUTH_CONSENT_QUERY_MAX) {
        fail_validation(['query' => 'query muss die Anfrage der App (Query-String) enthalten.']);
    }
    if (str_starts_with($query, '?')) {
        $query = substr($query, 1);
    }
    $decision = prop($body, 'decision');
    if (!in_array($decision, ['allow', 'deny'], true)) {
        fail_validation(['decision' => 'decision muss "allow" oder "deny" sein.']);
    }
    // Alle Prüfungen erneut: aus der GET-Anfrage wird nichts übernommen.
    $authz = oauth_authorize_request($query);
    if ($decision === 'deny') {
        return ok(['redirectTo' => oauth_redirect_with($authz['redirectUri'], ['error' => 'access_denied', 'state' => $authz['state']])]);
    }

    $given = prop($body, 'scopes');
    if (!is_array($given) || !array_is_list($given)) {
        fail_validation(['scopes' => 'Bitte wähle mindestens eine Berechtigung aus.']);
    }
    $granted = oauth_scopes_normalize(array_values(array_intersect(oauth_scopes_normalize($given), $authz['requested'])));
    if ($granted === []) {
        fail_validation(['scopes' => 'Bitte wähle mindestens eine Berechtigung aus.']);
    }
    // Eine Freigabe wirkt wie ein langlebiges Token (Refresh-Rotation, 90 Tage
    // ungenutzt): nur mit frischer Anmeldung oder Passwort.
    reauth_require($request, $body);
    $code = oauth_code_issue($authz['client'], $request->userId(), $authz['redirectUri'], $granted, $authz['resource'], $authz['challenge']);
    oauth_cleanup_opportunistic();
    return ok(['redirectTo' => oauth_redirect_with($authz['redirectUri'], ['code' => $code, 'state' => $authz['state']])]);
}
