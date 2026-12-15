<?php
/**
 * Passkeys (WebAuthn):
 *   POST   /api/auth/passkey/options     Challenge für die Anmeldung (öffentlich)
 *   POST   /api/auth/passkey/login       Anmeldung mit Passkey (öffentlich)
 *   GET    /api/me/passkeys              eigene Passkeys
 *   POST   /api/me/passkeys/options      Optionen zum Hinzufügen (frische Anmeldung oder Passwort)
 *   POST   /api/me/passkeys              Passkey hinzufügen
 *   PATCH  /api/me/passkeys/{id}         umbenennen
 *   DELETE /api/me/passkeys/{id}         entfernen
 *   DELETE /api/admin/users/{id}/passkeys  alle Passkeys einer Person entfernen (Admin)
 *
 * Passkeys sind eine zusätzliche Anmeldemethode, das Passwort bleibt.
 */

declare(strict_types=1);

const SP_PASSKEY_LOGIN_FAILED = 'Die Anmeldung mit dem Passkey ist fehlgeschlagen.';

function h_passkey_login_options(Request $request): ApiResponse
{
    passkeys_require_enabled();
    rl_count_request([rl_ip_bucket('passkey-options')], SP_PASSKEY_OPTIONS_PER_WINDOW);
    $challenge = passkey_challenge_create('login');
    return ok([
        'publicKey' => [
            'challenge' => b64url_encode($challenge['challenge']),
            'rpId' => sp_webauthn_rp_id(),
            'timeout' => SP_PASSKEY_TIMEOUT_MS,
            'userVerification' => 'required',
            'allowCredentials' => [],
        ],
        'expiresAt' => $challenge['expiresAt'],
    ]);
}

function h_passkey_login(Request $request): ApiResponse
{
    passkeys_require_enabled();
    $userId = rl_guard([rl_ip_bucket('passkey-login')], static function () use ($request): int {
        $body = $request->json(SP_AUTH_BODY_LIMIT);
        $credential = passkey_parse_credential(prop($body, 'credential'), 'login');

        $challenge = wa_client_data_challenge($credential['clientDataJSON']);
        if ($challenge === null || !passkey_challenge_consume($challenge, 'login')) {
            passkey_fail(401, 'challenge_invalid', 'Die Anmeldung hat zu lange gedauert. Bitte versuche es erneut.');
        }

        $passkey = q_one('SELECT p.*, u.webauthn_user_id, u.is_active FROM passkeys p JOIN users u ON u.id = p.user_id
                          WHERE p.credential_hash = ?', [hash('sha256', $credential['rawId'])]);
        if ($passkey === null) {
            passkey_fail(401, 'unknown_credential', 'Dieser Passkey ist hier nicht (mehr) hinterlegt.');
        }
        $passkeyId = (int) $passkey['id'];
        $rpId = (string) sp_webauthn_rp_id();
        $handle = wa_b64url_decode($passkey['webauthn_user_id'], 64);
        $reason = match (true) {
            !(int) $passkey['is_active'] => 'user_inactive',
            $handle === null || $handle === '' || $credential['userHandle'] === null => 'user_handle_missing',
            !hash_equals($handle, $credential['userHandle']) => 'user_handle_mismatch',
            (string) $passkey['rp_id'] !== $rpId => 'rp_id_changed',
            default => null,
        };
        if ($reason !== null) {
            passkey_log_rejection('Anmeldung', $reason, $passkeyId);
            passkey_fail(401, 'rejected', SP_PASSKEY_LOGIN_FAILED);
        }

        $publicKey = wa_b64url_decode($passkey['public_key'], 16 * 1024);
        try {
            $state = wa_verify_assertion(
                $credential['clientDataJSON'],
                $credential['authenticatorData'],
                $credential['signature'],
                ['rpId' => $rpId, 'origins' => sp_webauthn_origins(), 'challenge' => $challenge, 'requireUV' => true],
                ['publicKeyCose' => (string) $publicKey, 'signCount' => (int) $passkey['sign_count']],
            );
        } catch (WebAuthnError $e) {
            passkey_log_rejection('Anmeldung', $e->reason, $passkeyId);
            passkey_fail(401, 'rejected', SP_PASSKEY_LOGIN_FAILED);
        }

        $now = now_iso();
        if ($state['signCount'] > 0) {
            // Vergleich und Speichern in einem Schritt: Zwei gleichzeitige
            // Anmeldungen mit demselben Zähler (geklonter Schlüssel) gelingen
            // nicht beide.
            $updated = q('UPDATE passkeys SET sign_count = ?, backup_state = ?, last_used_at = ? WHERE id = ? AND sign_count < ?',
                [$state['signCount'], $state['backupState'] ? 1 : 0, $now, $passkeyId, $state['signCount']])->rowCount();
            if ($updated !== 1) {
                passkey_log_rejection('Anmeldung', 'sign_count_regression', $passkeyId);
                passkey_fail(401, 'rejected', SP_PASSKEY_LOGIN_FAILED);
            }
        } else {
            q('UPDATE passkeys SET backup_state = ?, last_used_at = ? WHERE id = ?',
                [$state['backupState'] ? 1 : 0, $now, $passkeyId]);
        }
        return (int) $passkey['user_id'];
    });

    $user = find_user($userId);
    // Wie beim Passwort-Login: Eine erfolgreiche Anmeldung hebt die Sperre
    // der E-Mail-Adresse auf (falls jemand sie mit Fehlversuchen blockiert hat).
    rl_clear([rl_bucket('login', 'email', (string) $user['email'])]);
    $csrf = login_create($userId);
    return ok(['user' => user_out(find_user($userId)), 'csrfToken' => $csrf]);
}

function h_me_passkeys_list(Request $request): ApiResponse
{
    $userId = $request->userId();
    $enabled = sp_passkeys_enabled();
    return ok([
        'passkeys' => array_map('passkey_out', passkeys_for_user($userId)),
        'enabled' => $enabled,
        'rpId' => $enabled ? sp_webauthn_rp_id() : null,
        'userHandle' => passkey_user_handle($userId),
        'reauthRequired' => !login_is_recent($request),
        'max' => SP_PASSKEYS_MAX,
    ]);
}

function h_me_passkeys_options(Request $request): ApiResponse
{
    passkeys_require_enabled();
    $userId = $request->userId();
    $body = $request->json(SP_AUTH_BODY_LIMIT);

    if (!login_is_recent($request)) {
        // Wie beim Passwortwechsel: Fehlversuche zählen je Person.
        rl_guard([rl_bucket('password', 'user', (string) $userId)], static function () use ($request, $body): void {
            $password = prop($body, 'currentPassword');
            if (!is_string($password) || $password === '') {
                fail_validation(['currentPassword' => 'Bitte bestätige dein Passwort.'], 'Bitte bestätige dein Passwort.');
            }
            if (!password_verify($password, (string) $request->user['password_hash'])) {
                fail_validation(['currentPassword' => 'Das Passwort ist falsch.'], 'Das Passwort ist falsch.');
            }
        });
    }
    if (passkey_count_for_user($userId) >= SP_PASSKEYS_MAX) {
        fail_validation([], 'Du kannst höchstens ' . SP_PASSKEYS_MAX . ' Passkeys hinterlegen. Bitte entferne zuerst einen.');
    }

    $rpId = (string) sp_webauthn_rp_id();
    $handle = passkey_user_handle($userId, true);
    if ($handle === null) {
        throw new RuntimeException('WebAuthn-User-Handle konnte nicht angelegt werden.');
    }
    $challenge = passkey_challenge_create('register', $userId, (string) $request->login['token_hash']);
    return ok([
        'publicKey' => [
            'rp' => ['id' => $rpId, 'name' => settings_get()['branding']['appName']],
            'user' => [
                'id' => $handle,
                'name' => (string) $request->user['email'],
                'displayName' => (string) $request->user['name'],
            ],
            'challenge' => b64url_encode($challenge['challenge']),
            'pubKeyCredParams' => array_map(static fn (int $alg): array => ['type' => 'public-key', 'alg' => $alg], WA_ALGS),
            'timeout' => SP_PASSKEY_TIMEOUT_MS,
            'excludeCredentials' => passkey_descriptors($userId, $rpId),
            'authenticatorSelection' => [
                'residentKey' => 'required',
                'requireResidentKey' => true,
                'userVerification' => 'required',
            ],
            'attestation' => 'none',
            'extensions' => ['credProps' => true],
        ],
        'expiresAt' => $challenge['expiresAt'],
    ]);
}

function h_me_passkeys_create(Request $request): ApiResponse
{
    passkeys_require_enabled();
    $userId = $request->userId();
    $row = rl_guard([rl_bucket('passkey-register', 'user', (string) $userId)], static function () use ($request, $userId): array {
        $body = $request->json(SP_AUTH_BODY_LIMIT);
        $credential = passkey_parse_credential(prop($body, 'credential'), 'register');
        $errors = [];
        $name = null;
        if (prop($body, 'name') !== null) {
            $name = v_passkey_name(prop($body, 'name'), 'name', $errors);
        }
        throw_if_errors($errors);

        $challenge = wa_client_data_challenge($credential['clientDataJSON']);
        if ($challenge === null || !passkey_challenge_consume($challenge, 'register', $userId, (string) $request->login['token_hash'])) {
            passkey_fail(422, 'challenge_invalid', 'Die Einrichtung ist abgelaufen. Bitte starte sie erneut.',
                ['credential' => 'Die Einrichtung ist abgelaufen. Bitte starte sie erneut.']);
        }

        $rpId = (string) sp_webauthn_rp_id();
        try {
            $record = wa_verify_registration($credential['clientDataJSON'], $credential['attestationObject'],
                ['rpId' => $rpId, 'origins' => sp_webauthn_origins(), 'challenge' => $challenge, 'requireUV' => true]);
            if (!hash_equals($record['credentialId'], $credential['rawId'])) {
                throw new WebAuthnError('credential_id_mismatch');
            }
        } catch (WebAuthnError $e) {
            passkey_log_rejection('Registrierung', $e->reason);
            passkey_fail(422, 'rejected', 'Der Passkey konnte nicht überprüft werden.',
                ['credential' => 'Der Passkey konnte nicht überprüft werden.']);
        }

        $credentialHash = hash('sha256', $record['credentialId']);
        $duplicate = static function (): never {
            passkey_fail(422, 'duplicate', 'Dieser Passkey ist bereits registriert.',
                ['credential' => 'Dieser Passkey ist bereits registriert.']);
        };
        return db_locked('passkeys', static function () use ($userId, $record, $credential, $credentialHash, $name, $rpId, $duplicate): array {
            if (q_val('SELECT id FROM passkeys WHERE credential_hash = ?', [$credentialHash]) !== null) {
                $duplicate();
            }
            if (passkey_count_for_user($userId) >= SP_PASSKEYS_MAX) {
                fail_validation([], 'Du kannst höchstens ' . SP_PASSKEYS_MAX . ' Passkeys hinterlegen. Bitte entferne zuerst einen.');
            }
            $aaguid = $record['aaguid'] !== str_repeat('0', 32) ? $record['aaguid'] : null;
            try {
                q('INSERT INTO passkeys (user_id, credential_id, credential_hash, rp_id, public_key, alg, sign_count, uv_initialized,
                     backup_eligible, backup_state, transports, aaguid, name, created_at, last_used_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)', [
                    $userId, b64url_encode($record['credentialId']), $credentialHash, $rpId, b64url_encode($record['publicKeyCose']),
                    $record['alg'], $record['signCount'], $record['uvInitialized'] ? 1 : 0, $record['backupEligible'] ? 1 : 0,
                    $record['backupState'] ? 1 : 0, passkey_transports_json($credential['transports'] ?? null), $aaguid,
                    $name ?? passkey_default_name($aaguid), now_iso(),
                ]);
            } catch (PDOException $e) {
                if (is_unique_violation($e)) {
                    $duplicate();
                }
                throw $e;
            }
            return q_one('SELECT * FROM passkeys WHERE id = ?', [(int) db()->lastInsertId()]);
        });
    });
    return ok(['passkey' => passkey_out($row)], 201);
}

/** Eigener Passkey aus dem Pfad; 400 bei ungültiger ID, 404 wenn er nicht der Person gehört. */
function passkey_from_path(Request $request): array
{
    $id = parse_id_segment($request->params['id'] ?? '');
    if ($id === null) {
        fail(400, 'bad_request', 'Ungültige ID.');
    }
    $row = passkey_find_for_user($id, $request->userId());
    if ($row === null) {
        fail_not_found('Passkey nicht gefunden.');
    }
    return $row;
}

function h_me_passkeys_patch(Request $request): ApiResponse
{
    $row = passkey_from_path($request);
    $body = $request->json(SP_AUTH_BODY_LIMIT);
    $errors = [];
    $name = v_passkey_name(prop($body, 'name'), 'name', $errors);
    throw_if_errors($errors);
    q('UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ?', [$name, $row['id'], $request->userId()]);
    return ok(['passkey' => passkey_out(passkey_find_for_user((int) $row['id'], $request->userId()) ?? $row)]);
}

function h_me_passkeys_delete(Request $request): ApiResponse
{
    $row = passkey_from_path($request);
    q('DELETE FROM passkeys WHERE id = ? AND user_id = ?', [$row['id'], $request->userId()]);
    return ok(['ok' => true]);
}

function h_admin_users_passkeys_delete(Request $request): ApiResponse
{
    $targetId = parse_id_segment($request->params['id'] ?? '');
    if ($targetId === null) {
        fail(400, 'bad_request', 'Ungültige ID.');
    }
    if (find_user($targetId) === null) {
        fail_not_found('Person nicht gefunden.');
    }
    $deleted = db_tx(static function () use ($targetId): int {
        $count = q('DELETE FROM passkeys WHERE user_id = ?', [$targetId])->rowCount();
        q('DELETE FROM webauthn_challenges WHERE user_id = ?', [$targetId]);
        return $count;
    });
    return ok(['ok' => true, 'deleted' => $deleted]);
}
