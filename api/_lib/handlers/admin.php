<?php
/**
 * /api/admin/* – Personen, Einladungen, Einstellungen (nur Rolle admin).
 */

declare(strict_types=1);

const SP_RESET_TTL = 7 * 86400;
const SP_SETTINGS_BODY_LIMIT = 512 * 1024;

function admin_target_id(Request $request): int
{
    $id = parse_id_segment($request->params['id'] ?? '');
    if ($id === null) {
        fail(400, 'bad_request', 'Ungültige ID.');
    }
    return $id;
}

/**
 * @param array<string,mixed> $user Zeile inkl. session_count (und passkey_count)
 * @return array<string,mixed>
 */
function admin_user_out(array $user): array
{
    $out = user_out($user);
    $out['sessionCount'] = (int) ($user['session_count'] ?? q_val('SELECT COUNT(*) FROM sessions WHERE owner_id = ?', [$user['id']]));
    $out['passkeyCount'] = (int) ($user['passkey_count'] ?? q_val('SELECT COUNT(*) FROM passkeys WHERE user_id = ?', [$user['id']]));
    return $out;
}

function h_admin_users_list(Request $request): ApiResponse
{
    $rows = q_all('SELECT u.*, (SELECT COUNT(*) FROM sessions s WHERE s.owner_id = u.id) AS session_count,
                   (SELECT COUNT(*) FROM passkeys p WHERE p.user_id = u.id) AS passkey_count
                   FROM users u ORDER BY ' . sql_lower('u.name') . ', u.id');
    return ok(['users' => array_map('admin_user_out', $rows)]);
}

function h_admin_users_create(Request $request): ApiResponse
{
    $body = $request->json(SP_AUTH_BODY_LIMIT);
    $errors = [];
    $name = v_name(prop($body, 'name'), 'name', $errors);
    $email = v_email(prop($body, 'email'), 'email', $errors);
    $role = v_role(prop($body, 'role'), 'role', $errors);
    $password = v_password(prop($body, 'password'), 'password', $errors);
    if ($email !== null && email_taken($email)) {
        $errors['email'] = 'Diese E-Mail-Adresse ist bereits registriert.';
    }
    throw_if_errors($errors);

    $userId = db_locked('users', static fn (): int => user_insert($name, $email, $password, $role));
    return ok(['user' => admin_user_out(find_user($userId))], 201);
}

function h_admin_users_patch(Request $request): ApiResponse
{
    $targetId = admin_target_id($request);
    $me = $request->userId();
    $target = find_user($targetId);
    if ($target === null) {
        fail_not_found('Person nicht gefunden.');
    }
    $body = $request->json();

    $errors = [];
    $updates = [];
    if (has_prop($body, 'name')) {
        $name = v_name(prop($body, 'name'), 'name', $errors);
        if ($name !== null) {
            $updates['name'] = $name;
        }
    }
    if (has_prop($body, 'email')) {
        $email = v_email(prop($body, 'email'), 'email', $errors);
        if ($email !== null) {
            if (email_taken($email, $targetId)) {
                $errors['email'] = 'Diese E-Mail-Adresse ist bereits vergeben.';
            } else {
                $updates['email'] = $email;
            }
        }
    }
    if (has_prop($body, 'role')) {
        $role = v_role(prop($body, 'role'), 'role', $errors);
        if ($role !== null) {
            if ($targetId === $me && $role !== 'admin') {
                $errors['role'] = 'Du kannst dir die Admin-Rolle nicht selbst entziehen.';
            } else {
                $updates['role'] = $role;
            }
        }
    }
    if (has_prop($body, 'isActive')) {
        $isActive = prop($body, 'isActive');
        if (!is_bool($isActive)) {
            $errors['isActive'] = 'isActive muss true oder false sein.';
        } elseif ($targetId === $me && !$isActive) {
            $errors['isActive'] = 'Du kannst dich nicht selbst deaktivieren.';
        } else {
            $updates['is_active'] = $isActive ? 1 : 0;
        }
    }
    throw_if_errors($errors);

    $access = null; // true = reaktiviert, false = deaktiviert (Mitwirkende abgleichen)
    if ($updates !== []) {
        db_locked('users', static function () use ($targetId, $updates, &$access): void {
            $before = find_user($targetId);
            if ($before === null) {
                fail_not_found('Person nicht gefunden.');
            }
            if (array_key_exists('is_active', $updates) && (int) $before['is_active'] !== $updates['is_active']) {
                $access = $updates['is_active'] === 1;
            }
            user_update($targetId, $updates);
            if (active_admin_count() < 1) {
                fail_validation([], 'Es muss mindestens eine aktive Admin-Person geben.');
            }
            $deactivated = ($updates['is_active'] ?? 1) === 0;
            if ($deactivated) {
                logins_delete_for_user($targetId);
                // KI-Verbindungen und Zugriffstoken bleiben auch nach einer Reaktivierung widerrufen.
                mcp_grants_delete_for_user($targetId);
                // Sonst würden alte Reset-Links bei einer Reaktivierung wieder gültig.
                q('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL', [$targetId]);
            }
            if ($before['role'] === 'admin' && ($deactivated || ($updates['role'] ?? 'admin') !== 'admin')) {
                invites_revoke_created_by($targetId);
            }
        });
    }
    if ($access !== null) {
        // Mitwirkende aller Sessions des Kontos (member_persons.php): reaktiviert → Person
        // ergänzen, deaktiviert → nirgends eingeplante Person entfernen. Nach dem Commit, je Session.
        member_persons_account_changed($targetId, SpActor::system($me), $access);
    }
    return ok(['user' => admin_user_out(find_user($targetId))]);
}

function h_admin_users_delete(Request $request): ApiResponse
{
    $targetId = admin_target_id($request);
    $me = $request->userId();
    if ($targetId === $me) {
        fail_validation([], 'Du kannst dich nicht selbst löschen.');
    }
    if (find_user($targetId) === null) {
        fail_not_found('Person nicht gefunden.');
    }

    $avatar = null;
    $affected = [];
    $transferred = db_locked('users', static function () use ($targetId, $me, &$avatar, &$affected): int {
        $target = find_user($targetId);
        if ($target === null) {
            fail_not_found('Person nicht gefunden.');
        }
        // Sessions, auf die das Konto Zugriff hatte (Freigaben verschwinden mit dem Konto).
        $affected = member_persons_account_sessions($targetId);
        if ($target['role'] === 'admin' && (int) $target['is_active']
            && (int) q_val("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id <> ?", [$targetId]) < 1) {
            fail_validation([], 'Es muss mindestens eine aktive Admin-Person geben.');
        }
        // Sessions gehen an die ausführende Admin-Person; deren evtl. vorhandene
        // Freigabe auf diese Sessions wird überflüssig.
        q('DELETE FROM session_shares WHERE user_id = ? AND session_id IN (SELECT id FROM sessions WHERE owner_id = ?)', [$me, $targetId]);
        // Eingeschränkte Felder: offene Planer laden den Stand ihrer neuen Rolle (field_visibility.php).
        session_owner_change_bump('owner_id = ?', [$targetId]);
        // Verlauf (history.php): je übertragener Session ein Eintrag „an <Admin> übertragen“
        // (ausgeführt von der Admin-Person, über das System); Einträge der gelöschten Person
        // werden anonym (Konto-Verweise werden per Fremdschlüssel NULL, Token-Namen gelöscht).
        $now = now_iso();
        q("INSERT INTO session_activity (session_id, kind, actor_id, actor_key, via, app_kind, app_name, changes_json,
                                         change_count, mergeable, created_at, updated_at)
           SELECT id, 'share', ?, ?, 'system', NULL, NULL, ?, 1, 0, ?, ? FROM sessions WHERE owner_id = ?", [
            $me, SpActor::system($me)->key(),
            activity_encode([['type' => 'owner.transferred', 'reason' => 'user_deleted', '_u' => $me]], []), $now, $now, $targetId,
        ]);
        q("UPDATE session_activity SET actor_key = 'deleted', app_name = CASE WHEN app_kind = 'pat' THEN NULL ELSE app_name END
           WHERE actor_id = ?", [$targetId]);
        q("UPDATE session_versions SET app_name = NULL WHERE created_by = ? AND app_kind = 'pat'", [$targetId]);
        $count = q('UPDATE sessions SET owner_id = ? WHERE owner_id = ?', [$me, $targetId])->rowCount();
        invites_revoke_created_by($targetId);
        $avatar = avatar_sha_before_delete($targetId);
        q('DELETE FROM users WHERE id = ?', [$targetId]);
        return $count;
    });
    if ($avatar !== null) {
        blob_release([$avatar]); // Profilbild nach dem Commit freigeben
    }
    // Mitwirkende (member_persons.php): Personen des gelöschten Kontos, die nirgends eingeplant
    // sind, fallen weg; die Admin-Person bekommt für übernommene Sessions keine Person.
    member_persons_account_changed($targetId, SpActor::system($me), false, $affected);
    return ok(['ok' => true, 'transferredSessions' => $transferred]);
}

function h_admin_users_reset_link(Request $request): ApiResponse
{
    $targetId = admin_target_id($request);
    $target = find_user($targetId);
    if ($target === null) {
        fail_not_found('Person nicht gefunden.');
    }
    // Optional { sendEmail: true }: den Link zusätzlich per E-Mail senden
    // (docs/API.md „E-Mail-Versand (SMTP)“). Ein leerer Body bleibt gültig.
    $sendEmail = body_send_email($request->json());
    $email = (string) $target['email'];
    if ($sendEmail) {
        if (!(int) $target['is_active']) {
            fail(409, 'conflict', 'Das Konto ist deaktiviert.');
        }
        if (!mail_address_ok($email)) {
            $message = 'An diese Adresse kann nicht gesendet werden (Sonderzeichen werden nicht unterstützt).';
            fail_validation(['email' => $message], $message);
        }
        mail_require_ready(true);
        mail_rate_guard('reset', $email, $request->userId());
    }
    $token = random_token();
    $now = time();
    $expiresAt = now_iso($now + SP_RESET_TTL);
    db_tx(static function () use ($targetId, $token, $now, $expiresAt, $request): void {
        q('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL', [$targetId]);
        q('INSERT INTO password_resets (token_hash, user_id, created_by, created_at, expires_at, used_at)
           VALUES (?, ?, ?, ?, ?, NULL)', [token_hash($token), $targetId, $request->userId(), now_iso($now), $expiresAt]);
    });
    $out = ['token' => $token, 'expiresAt' => $expiresAt];
    if ($sendEmail) {
        $url = sp_app_url('/reset/' . rawurlencode($token));
        $branding = settings_get()['branding'];
        // Außerhalb der Transaktion: Der Link existiert auch, wenn der Versand scheitert.
        $out['mail'] = mail_send('reset', $email, mail_template_reset([
            'appName' => $branding['appName'],
            'accent' => $branding['accentColor'],
            'name' => (string) $target['name'],
            'adminName' => (string) $request->user['name'],
            'url' => (string) $url,
            'expiresAt' => $expiresAt,
        ]), $request->userId(), ['user_id' => $targetId]);
    }
    return ok($out);
}

// ── Einladungen ──────────────────────────────────────────────────────────────

/**
 * Widerruft die offenen Einladungen einer Person, die keine (aktive)
 * Admin-Person mehr ist – sonst blieben z. B. Admin-Einladungen gültig.
 */
function invites_revoke_created_by(int $userId): void
{
    q('DELETE FROM invites WHERE created_by = ? AND used_at IS NULL', [$userId]);
}

/**
 * @param array<string,mixed> $row
 * @param array<string,mixed>|null $mail Versandstatus aus mail_invite_info() (null = nie per E-Mail gesendet)
 * @return array<string,mixed>
 */
function invite_out(array $row, ?array $mail = null): array
{
    return [
        'id' => (int) $row['id'],
        'email' => $row['email'] !== null ? (string) $row['email'] : null,
        'role' => (string) $row['role'],
        'createdAt' => (string) $row['created_at'],
        'expiresAt' => (string) $row['expires_at'],
        'usedAt' => $row['used_at'] !== null ? (string) $row['used_at'] : null,
        'createdBy' => $row['created_by'] !== null && $row['created_by_name'] !== null
            ? user_ref_out((int) $row['created_by'], (string) $row['created_by_name'], $row['created_by_avatar']) : null,
        'usedBy' => $row['used_by'] !== null && $row['used_by_name'] !== null
            ? user_ref_out((int) $row['used_by'], (string) $row['used_by_name'], $row['used_by_avatar']) : null,
        'mail' => $mail,
    ];
}

/** Abfrage für Einladungen (token_hash nur für den Tausch beim erneuten Senden, nie ausgeben). */
function invite_select_sql(): string
{
    return 'SELECT i.id, i.email, i.role, i.created_at, i.expires_at, i.used_at, i.created_by, i.used_by, i.token_hash,
                   cb.name AS created_by_name, ub.name AS used_by_name,
                   cb.avatar_sha256 AS created_by_avatar, ub.avatar_sha256 AS used_by_avatar
            FROM invites i
            LEFT JOIN users cb ON cb.id = i.created_by
            LEFT JOIN users ub ON ub.id = i.used_by';
}

function h_admin_invites_list(Request $request): ApiResponse
{
    $rows = q_all(invite_select_sql() . ' ORDER BY i.created_at DESC, i.id DESC');
    $mail = mail_invite_info(array_map(static fn (array $row): int => (int) $row['id'], $rows));
    return ok(['invites' => array_map(static fn (array $row): array => invite_out($row, $mail[(int) $row['id']] ?? null), $rows)]);
}

function h_admin_invites_create(Request $request): ApiResponse
{
    $body = $request->json();
    $errors = [];
    $email = null;
    $rawEmail = prop($body, 'email');
    if ($rawEmail !== null && !(is_string($rawEmail) && trim($rawEmail) === '')) {
        $email = v_email($rawEmail, 'email', $errors);
        if ($email !== null && email_taken($email)) {
            $errors['email'] = 'Für diese E-Mail-Adresse gibt es bereits ein Konto.';
        }
    }
    $role = v_role(prop($body, 'role'), 'role', $errors);
    $days = 14;
    if (prop($body, 'expiresInDays') !== null) {
        $days = as_int_in_range(prop($body, 'expiresInDays'), 1, 90);
        if ($days === null) {
            $errors['expiresInDays'] = 'expiresInDays muss eine ganze Zahl von 1 bis 90 sein.';
        }
    }
    // Optional { sendEmail: true }: die Einladung per E-Mail senden (nur mit
    // E-Mail-Adresse, docs/API.md „E-Mail-Versand (SMTP)“).
    $sendEmail = body_send_email($body);
    if ($sendEmail && !isset($errors['email'])) {
        if ($email === null) {
            $errors['email'] = 'Zum Senden per E-Mail brauchst du eine E-Mail-Adresse.';
        } elseif (!mail_address_ok($email)) {
            $errors['email'] = 'An diese Adresse kann nicht gesendet werden (Sonderzeichen werden nicht unterstützt).';
        }
    }
    throw_if_errors($errors);
    if ($sendEmail) {
        // Vor dem Anlegen: Ist der Versand nicht möglich, entsteht keine Einladung.
        mail_require_ready(true);
        mail_rate_guard('invite', (string) $email, $request->userId());
    }

    $token = random_token();
    $now = time();
    q('INSERT INTO invites (token_hash, email, role, created_by, created_at, expires_at, used_at, used_by)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)', [
        token_hash($token), $email, $role, $request->userId(), now_iso($now), now_iso($now + $days * 86400),
    ]);
    $id = (int) db()->lastInsertId();
    $row = q_one(invite_select_sql() . ' WHERE i.id = ?', [$id]);
    if (!$sendEmail) {
        return ok(['invite' => invite_out($row), 'token' => $token], 201);
    }
    // Außerhalb jeder Transaktion; scheitert der Versand, bleibt die Einladung bestehen.
    $result = mail_send('invite', (string) $email, mail_invite_template($row, $token, (string) $request->user['name']),
        $request->userId(), ['invite_id' => $id]);
    return ok(['invite' => invite_out_with_mail($row), 'token' => $token, 'mail' => $result], 201);
}

function h_admin_invites_delete(Request $request): ApiResponse
{
    $id = admin_target_id($request);
    if (q('DELETE FROM invites WHERE id = ?', [$id])->rowCount() !== 1) {
        fail_not_found('Einladung nicht gefunden.');
    }
    return ok(['ok' => true]);
}

// ── Einstellungen ────────────────────────────────────────────────────────────

function h_admin_settings_get(Request $request): ApiResponse
{
    return ok(settings_get());
}

function h_admin_settings_put(Request $request): ApiResponse
{
    $body = $request->json(SP_SETTINGS_BODY_LIMIT);
    $current = settings_get();
    $registration = $current['registration'];
    $branding = $current['branding'];
    $errors = [];

    $regInput = prop($body, 'registration');
    if ($regInput !== null) {
        if (!$regInput instanceof stdClass) {
            $errors['registration'] = 'registration muss ein Objekt sein.';
        } else {
            if (has_prop($regInput, 'mode')) {
                $mode = prop($regInput, 'mode');
                if (!in_array($mode, ['invite', 'open'], true)) {
                    $errors['registration.mode'] = 'mode muss "invite" oder "open" sein.';
                } else {
                    $registration['mode'] = $mode;
                }
            }
            if (has_prop($regInput, 'allowedDomains')) {
                $domains = prop($regInput, 'allowedDomains');
                if (!is_array($domains)) {
                    $errors['registration.allowedDomains'] = 'allowedDomains muss eine Liste sein.';
                } else {
                    $normalized = [];
                    foreach ($domains as $domain) {
                        $d = normalize_domain($domain);
                        if ($d === null) {
                            $errors['registration.allowedDomains'] = 'Ungültige Domain: ' . (is_string($domain) ? str_clip($domain, 100) : 'kein Text') . '.';
                            break;
                        }
                        $normalized[$d] = true;
                    }
                    if (!isset($errors['registration.allowedDomains'])) {
                        if (count($normalized) > SP_ALLOWED_DOMAINS_MAX) {
                            $errors['registration.allowedDomains'] = 'Höchstens ' . SP_ALLOWED_DOMAINS_MAX . ' Domains.';
                        } else {
                            $registration['allowedDomains'] = array_keys($normalized);
                        }
                    }
                }
            }
        }
    }

    $brandInput = prop($body, 'branding');
    if ($brandInput !== null) {
        if (!$brandInput instanceof stdClass) {
            $errors['branding'] = 'branding muss ein Objekt sein.';
        } else {
            if (has_prop($brandInput, 'appName')) {
                $appName = prop($brandInput, 'appName');
                $appName = is_string($appName) ? trim($appName) : null;
                if ($appName === null || $appName === '' || mb_strlen($appName) > 60 || has_control_chars($appName)) {
                    $errors['branding.appName'] = 'Der App-Name muss 1 bis 60 Zeichen lang sein.';
                } else {
                    $branding['appName'] = $appName;
                }
            }
            if (has_prop($brandInput, 'accentColor')) {
                $color = prop($brandInput, 'accentColor');
                if ($color === null) {
                    $branding['accentColor'] = null;
                } elseif (is_string($color) && preg_match('/^#[0-9a-fA-F]{6}$/', $color)) {
                    $branding['accentColor'] = strtolower($color);
                } else {
                    $errors['branding.accentColor'] = 'Die Akzentfarbe muss das Format #rrggbb haben.';
                }
            }
            if (has_prop($brandInput, 'logoDataUrl')) {
                $logo = prop($brandInput, 'logoDataUrl');
                if ($logo === null) {
                    $branding['logoDataUrl'] = null;
                } elseif (!is_string($logo)) {
                    $errors['branding.logoDataUrl'] = 'Das Logo muss eine data:-URL oder null sein.';
                } else {
                    $problem = validate_logo_data_url($logo);
                    if ($problem !== null) {
                        $errors['branding.logoDataUrl'] = $problem;
                    } else {
                        $branding['logoDataUrl'] = $logo;
                    }
                }
            }
            if (has_prop($brandInput, 'fontFamily')) {
                $font = prop($brandInput, 'fontFamily');
                if ($font === null || in_array($font, SP_BRANDING_FONT_FAMILIES, true)) {
                    $branding['fontFamily'] = $font;
                } else {
                    $errors['branding.fontFamily'] = 'Die Schriftart muss "archivo", "ptsans", "system" oder null sein.';
                }
            }
            if (has_prop($brandInput, 'loginMessage')) {
                $message = prop($brandInput, 'loginMessage');
                if ($message === null) {
                    $message = '';
                }
                if (!is_string($message) || mb_strlen(trim($message)) > 1000 || has_control_chars($message, true)) {
                    $errors['branding.loginMessage'] = 'Der Hinweistext darf höchstens 1000 Zeichen lang sein.';
                } else {
                    $branding['loginMessage'] = trim($message);
                }
            }
        }
    }
    throw_if_errors($errors);

    db_tx(static function () use ($regInput, $brandInput, $registration, $branding): void {
        if ($regInput !== null) {
            settings_put('registration', $registration);
        }
        if ($brandInput !== null) {
            settings_put('branding', $branding);
        }
    });
    return ok(settings_get());
}
