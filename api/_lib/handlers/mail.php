<?php
/**
 * /api/admin/mail* – SMTP-Einstellungen und Testmail; Einladung erneut
 * senden (/api/admin/invites/{id}/send). Nur Rolle admin.
 */

declare(strict_types=1);

const SP_MAIL_BODY_LIMIT = 16 * 1024;

/** @return array<string,mixed> MailSettingsResponse */
function mail_settings_response(): array
{
    $effective = mail_effective();
    $stored = $effective['stored'];
    $updatedBy = null;
    if ($stored !== null && $stored['updatedBy'] !== null) {
        $user = find_user((int) $stored['updatedBy']);
        if ($user !== null) {
            $updatedBy = user_ref_out((int) $user['id'], (string) $user['name'], $user['avatar_sha256'] ?? null);
        }
    }
    return [
        'smtp' => $effective['smtp'],
        'source' => $effective['source'],
        'updatedAt' => $stored['updatedAt'] ?? null,
        'updatedBy' => $updatedBy,
        'status' => $effective['status'],
        'lastTest' => mail_last_test(),
        'recent' => mail_recent(),
    ];
}

function h_admin_mail_get(Request $request): ApiResponse
{
    return ok(mail_settings_response());
}

function h_admin_mail_put(Request $request): ApiResponse
{
    if (!sp_mail_enabled()) {
        fail(409, 'mail_locked', 'Der E-Mail-Versand ist auf diesem Server abgeschaltet (SP_MAIL_ENABLED=0).');
    }
    if (smtp_env_config() !== null) {
        fail(409, 'mail_locked', 'Die E-Mail-Einstellungen stammen aus der Server-Konfiguration (SP_SMTP_…) und lassen sich hier nicht ändern.');
    }
    $body = $request->json(SP_MAIL_BODY_LIMIT);
    $patch = prop($body, 'smtp');
    if (!$patch instanceof stdClass) {
        fail_validation(['smtp' => 'smtp muss ein Objekt sein.']);
    }
    $errors = [];
    [$next, $passwordAction] = smtp_settings_apply_patch(smtp_settings_stored(), $patch, $errors);
    throw_if_errors($errors);

    if ($passwordAction !== null && $passwordAction[0] === 'set') {
        $encrypted = secret_encrypt($passwordAction[1], SP_SECRET_CONTEXT_SMTP);
        if ($encrypted === null) {
            fail(409, 'mail_secret_unavailable', 'Das Passwort kann nicht verschlüsselt gespeichert werden. '
                . 'Setze SP_SECRET_KEY oder mache SP_DATA_DIR beschreibbar.');
        }
        $next['passwordEnc'] = $encrypted;
    } elseif ($passwordAction !== null) {
        $next['passwordEnc'] = null;
    }

    settings_put('smtp', [
        'v' => 1,
        'enabled' => $next['enabled'],
        'host' => $next['host'],
        'port' => $next['port'],
        'encryption' => $next['encryption'],
        'username' => $next['username'],
        'passwordEnc' => $next['passwordEnc'],
        'fromAddress' => $next['fromAddress'],
        'fromName' => $next['fromName'],
        'replyTo' => $next['replyTo'],
        'updatedAt' => now_iso(),
        'updatedBy' => $request->userId(),
    ]);
    return ok(mail_settings_response());
}

function h_admin_mail_test(Request $request): ApiResponse
{
    $body = $request->json(SP_MAIL_BODY_LIMIT);
    $rawTo = prop($body, 'to');
    $to = (string) $request->user['email'];
    if ($rawTo !== null && !(is_string($rawTo) && trim($rawTo) === '')) {
        $errors = [];
        $to = v_email($rawTo, 'to', $errors) ?? '';
        throw_if_errors($errors);
    }
    if (!mail_address_ok($to)) {
        fail_validation(['to' => 'An diese Adresse kann nicht gesendet werden (Sonderzeichen werden nicht unterstützt).']);
    }
    $transport = mail_require_ready(false);
    mail_rate_guard('test', $to, $request->userId());

    $branding = settings_get()['branding'];
    $template = mail_template_test([
        'appName' => $branding['appName'],
        'accent' => $branding['accentColor'],
        'host' => $transport['host'],
        'port' => $transport['port'],
        'encryption' => $transport['encryption'],
        'adminName' => (string) $request->user['name'],
        'at' => now_iso(),
    ]);
    $transcript = [];
    $result = mail_send('test', $to, $template, $request->userId(), [], $transcript);
    return ok(['result' => $result, 'transcript' => $transcript]);
}

/** Vorlage für eine Einladungs-E-Mail. */
function mail_invite_template(array $invite, string $token, string $inviterName): array
{
    $branding = settings_get()['branding'];
    $url = sp_app_url('/register?invite=' . rawurlencode($token));
    if ($url === null) {
        fail(409, 'mail_unavailable', 'Für Links in E-Mails muss SP_PUBLIC_URL gesetzt sein.', null, ['problem' => 'public_url_missing']);
    }
    return mail_template_invite([
        'appName' => $branding['appName'],
        'accent' => $branding['accentColor'],
        'inviterName' => $inviterName,
        'url' => $url,
        'expiresAt' => (string) $invite['expires_at'],
        'email' => (string) $invite['email'],
        'role' => (string) $invite['role'],
    ]);
}

/** Einladung mit Versandstatus (invite_out + mail). */
function invite_out_with_mail(array $row): array
{
    $info = mail_invite_info([(int) $row['id']]);
    return invite_out($row, $info[(int) $row['id']] ?? null);
}

function h_admin_invites_send(Request $request): ApiResponse
{
    $id = admin_target_id($request);
    $row = q_one(invite_select_sql() . ' WHERE i.id = ?', [$id]);
    if ($row === null) {
        fail_not_found('Einladung nicht gefunden.');
    }
    if ($row['used_at'] !== null || (string) $row['expires_at'] <= now_iso()) {
        fail(409, 'conflict', 'Die Einladung ist nicht mehr offen.');
    }
    $email = $row['email'] !== null ? (string) $row['email'] : null;
    if ($email === null) {
        fail_validation(['email' => 'Die Einladung hat keine E-Mail-Adresse.'], 'Die Einladung hat keine E-Mail-Adresse.');
    }
    if (!mail_address_ok($email)) {
        $message = 'An diese Adresse kann nicht gesendet werden (Sonderzeichen werden nicht unterstützt).';
        fail_validation(['email' => $message], $message);
    }
    if (email_taken($email)) {
        fail(409, 'conflict', 'Für diese E-Mail-Adresse gibt es inzwischen ein Konto.');
    }
    mail_require_ready(true);
    mail_rate_guard('invite', $email, $request->userId());

    // Neuer Token (nur der Hash ist gespeichert): erst tauschen, dann senden,
    // bei einem Fehler zurücktauschen. Ohne Transaktion um den Versand.
    $oldHash = (string) $row['token_hash'];
    $token = random_token();
    $newHash = token_hash($token);
    $swapped = q('UPDATE invites SET token_hash = ? WHERE id = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ?',
        [$newHash, $id, $oldHash, now_iso()])->rowCount();
    if ($swapped !== 1) {
        fail(409, 'conflict', 'Die Einladung wurde gerade erneut gesendet oder angenommen.');
    }
    try {
        $template = mail_invite_template($row, $token, (string) $request->user['name']);
        $result = mail_send('invite', $email, $template, $request->userId(), ['invite_id' => $id]);
    } catch (Throwable $e) {
        q('UPDATE invites SET token_hash = ? WHERE id = ? AND token_hash = ?', [$oldHash, $id, $newHash]);
        throw $e;
    }
    $sent = $result['status'] === 'sent';
    if (!$sent) {
        // Der bisherige Link bleibt gültig.
        q('UPDATE invites SET token_hash = ? WHERE id = ? AND token_hash = ?', [$oldHash, $id, $newHash]);
    }
    $reloaded = q_one(invite_select_sql() . ' WHERE i.id = ?', [$id]);
    return ok([
        'invite' => $reloaded !== null ? invite_out_with_mail($reloaded) : invite_out_with_mail($row),
        'token' => $sent ? $token : null,
        'mail' => $result,
    ]);
}

/** Liest das optionale Feld sendEmail (bool); 422 bei anderem Typ. */
function body_send_email(stdClass $body): bool
{
    $value = prop($body, 'sendEmail');
    if ($value === null) {
        return false;
    }
    if (!is_bool($value)) {
        fail_validation(['sendEmail' => 'sendEmail muss true oder false sein.']);
    }
    return $value;
}
