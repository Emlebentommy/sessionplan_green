<?php
/**
 * Passkeys: Speicherung, Challenges, Optionen für navigator.credentials und
 * das Einlesen der Browser-Antworten. Die kryptografische Prüfung liegt in
 * webauthn.php, die HTTP-Handler in handlers/passkeys.php.
 *
 * Challenges: 32 Zufallsbytes, gespeichert als SHA-256-Hash, 10 Minuten
 * gültig, genau einmal verwendbar (atomares DELETE … rowCount() === 1) und an
 * Zweck, Person und Login gebunden. Verbraucht wird die Challenge vor der
 * Signaturprüfung: auch ein gescheiterter Versuch macht sie ungültig.
 */

declare(strict_types=1);

/** Gültigkeit einer Challenge in Sekunden (WebAuthn L3 §13.4.3: obere Grenze des Timeouts). */
const SP_PASSKEY_CHALLENGE_TTL = 600;
/** Timeout-Hinweis an den Browser in Millisekunden (§15: Standard 300 000). */
const SP_PASSKEY_TIMEOUT_MS = 300_000;
/** Höchstzahl Passkeys je Person. */
const SP_PASSKEYS_MAX = 20;
/** Höchstzahl offener Registrierungs-Challenges je Person. */
const SP_PASSKEY_PENDING_REGISTRATIONS = 5;
/** Anmeldung, die höchstens so alt ist (Sekunden), gilt beim Hinzufügen als frisch. */
const SP_PASSKEY_REAUTH_WINDOW = 600;
/** Anfragen an /auth/passkey/options je IP und Fenster (jede Anfrage zählt). */
const SP_PASSKEY_OPTIONS_PER_WINDOW = 60;
/** Bekannte Transport-Werte (AuthenticatorTransport). */
const SP_PASSKEY_TRANSPORTS = ['usb', 'nfc', 'ble', 'smart-card', 'hybrid', 'internal'];

/**
 * Bekannte AAGUIDs von Passwortmanagern/Plattformen für den Standardnamen
 * eines neuen Passkeys (Personen können ihn jederzeit umbenennen).
 */
const SP_PASSKEY_AAGUID_NAMES = [
    'fbfc3007154e4ecc8c0b6e020557d7bd' => 'iCloud-Schlüsselbund',
    'ea9b8d664d011d213ce4b6b48cb575d4' => 'Google Passwortmanager',
    'adce000235bcc60a648b0b25f1f05503' => 'Chrome auf dem Mac',
    '08987058cadc4b81b6e130de50dcbe96' => 'Windows Hello',
    '9ddd1817af5a4672a2b93e3dd95000a9' => 'Windows Hello',
    '6028b017b1d44c02b4b3afcdafc96bb2' => 'Windows Hello',
    'bada5566a7aa401fbd9645619a55120d' => '1Password',
    'd548826e79b4db40a3d811116f7e8349' => 'Bitwarden',
    '531126d6e717415c93203d9aa6981239' => 'Dashlane',
    'b84e404815dc4dd08640f4f60813c8af' => 'NordPass',
    '0ea242b443c44a1b8b17dd6d0b6baec6' => 'Keeper',
    '53414d53554e47000000000000000000' => 'Samsung Pass',
    'fdb141b25d84443e8a354698c205a502' => 'KeePassXC',
    '50726f746f6e5061737350726f746f6e' => 'Proton Pass',
];

// ── Hilfen ───────────────────────────────────────────────────────────────────

/** Wirft 404, wenn Passkeys auf diesem Server aus sind (keine SP_PUBLIC_URL, SP_PASSKEYS=0 …). */
function passkeys_require_enabled(): void
{
    if (!sp_passkeys_enabled()) {
        fail_not_found('Passkeys sind auf diesem Server nicht eingerichtet.');
    }
}

/** Fehler eines Passkey-Endpunkts mit Zusatzfeld "passkey" (Grund für den Client). */
function passkey_fail(int $status, string $reason, string $message, ?array $fields = null): never
{
    $code = $status === 401 ? 'unauthenticated' : 'validation';
    throw new ApiError($status, $code, $message, $fields, ['passkey' => $reason]);
}

/** Ist der aktuelle Login höchstens $seconds alt (frische Anmeldung)? */
function login_is_recent(Request $request, int $seconds = SP_PASSKEY_REAUTH_WINDOW): bool
{
    $created = iso_to_ts(is_string($request->login['created_at'] ?? null) ? $request->login['created_at'] : null);
    return $created > 0 && $created >= time() - $seconds;
}

/**
 * Erneute Bestätigung für sicherheitskritische Aktionen (Passkey hinzufügen,
 * Zugriffstoken erstellen, KI-App freigeben): Liegt die Anmeldung länger als
 * 10 Minuten zurück, muss `currentPassword` im Body stimmen. Fehlversuche
 * zählen wie beim Passwortwechsel je Person (Bucket "password").
 */
function reauth_require(Request $request, mixed $body): void
{
    if (login_is_recent($request)) {
        return;
    }
    rl_guard([rl_bucket('password', 'user', (string) $request->userId())], static function () use ($request, $body): void {
        $password = $body instanceof stdClass ? prop($body, 'currentPassword') : null;
        if (!is_string($password) || $password === '') {
            fail_validation(['currentPassword' => 'Bitte bestätige dein Passwort.'], 'Bitte bestätige dein Passwort.');
        }
        if (!password_verify($password, (string) $request->user['password_hash'])) {
            fail_validation(['currentPassword' => 'Das Passwort ist falsch.'], 'Das Passwort ist falsch.');
        }
    });
}

// ── Challenges ───────────────────────────────────────────────────────────────

/**
 * Legt eine Challenge an und liefert die Rohbytes plus Ablaufzeit. Räumt
 * abgelaufene Challenges auf; je Person bleiben höchstens
 * SP_PASSKEY_PENDING_REGISTRATIONS Registrierungen offen.
 *
 * @param 'register'|'login' $purpose
 * @return array{challenge: string, expiresAt: string}
 */
function passkey_challenge_create(string $purpose, ?int $userId = null, ?string $loginHash = null): array
{
    $now = time();
    $challenge = random_bytes(32);
    $expiresAt = now_iso($now + SP_PASSKEY_CHALLENGE_TTL);
    db_tx(static function () use ($purpose, $userId, $loginHash, $now, $challenge, $expiresAt): void {
        q('DELETE FROM webauthn_challenges WHERE expires_at <= ?', [now_iso($now)]);
        if ($purpose === 'register' && $userId !== null) {
            $pending = q_all("SELECT challenge_hash FROM webauthn_challenges WHERE user_id = ? AND purpose = 'register'
                              ORDER BY created_at DESC, challenge_hash", [$userId]);
            foreach (array_slice($pending, SP_PASSKEY_PENDING_REGISTRATIONS - 1) as $row) {
                q('DELETE FROM webauthn_challenges WHERE challenge_hash = ?', [$row['challenge_hash']]);
            }
        }
        q('INSERT INTO webauthn_challenges (challenge_hash, purpose, user_id, login_hash, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)', [hash('sha256', $challenge), $purpose, $userId, $loginHash, now_iso($now), $expiresAt]);
    });
    return ['challenge' => $challenge, 'expiresAt' => $expiresAt];
}

/**
 * Verbraucht eine Challenge genau einmal. Registrierungen müssen von
 * derselben Person und demselben Login stammen.
 *
 * @param 'register'|'login' $purpose
 */
function passkey_challenge_consume(string $challenge, string $purpose, ?int $userId = null, ?string $loginHash = null): bool
{
    $sql = 'DELETE FROM webauthn_challenges WHERE challenge_hash = ? AND purpose = ? AND expires_at > ?';
    $params = [hash('sha256', $challenge), $purpose, now_iso()];
    if ($purpose === 'register') {
        if ($userId === null || $loginHash === null) {
            return false;
        }
        $sql .= ' AND user_id = ? AND login_hash = ?';
        $params[] = $userId;
        $params[] = $loginHash;
    } else {
        $sql .= ' AND user_id IS NULL';
    }
    return q($sql, $params)->rowCount() === 1;
}

// ── Personen ─────────────────────────────────────────────────────────────────

/**
 * WebAuthn-user.id (userHandle) der Person: 64 Zufallsbytes als base64url,
 * keine personenbezogenen Daten (§14.6.1). Wird mit $create beim ersten
 * Bedarf angelegt (race-sicher: nur setzen, wenn noch leer, dann neu lesen).
 */
function passkey_user_handle(int $userId, bool $create = false): ?string
{
    $handle = q_val('SELECT webauthn_user_id FROM users WHERE id = ?', [$userId]);
    if (is_string($handle) && $handle !== '') {
        return $handle;
    }
    if (!$create) {
        return null;
    }
    q('UPDATE users SET webauthn_user_id = ? WHERE id = ? AND webauthn_user_id IS NULL', [b64url_encode(random_bytes(64)), $userId]);
    $handle = q_val('SELECT webauthn_user_id FROM users WHERE id = ?', [$userId]);
    return is_string($handle) && $handle !== '' ? $handle : null;
}

// ── Passkeys ─────────────────────────────────────────────────────────────────

/** @return list<array<string,mixed>> */
function passkeys_for_user(int $userId): array
{
    return q_all('SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at, id', [$userId]);
}

function passkey_count_for_user(int $userId): int
{
    return (int) q_val('SELECT COUNT(*) FROM passkeys WHERE user_id = ?', [$userId]);
}

/** @return array<string,mixed>|null */
function passkey_find_for_user(int $id, int $userId): ?array
{
    return q_one('SELECT * FROM passkeys WHERE id = ? AND user_id = ?', [$id, $userId]);
}

/**
 * @param array<string,mixed> $row
 * @return array<string,mixed>
 */
function passkey_out(array $row): array
{
    $transports = json_decode((string) ($row['transports'] ?? ''), true);
    return [
        'id' => (int) $row['id'],
        'name' => (string) $row['name'],
        'credentialId' => (string) $row['credential_id'],
        'createdAt' => (string) $row['created_at'],
        'lastUsedAt' => $row['last_used_at'] !== null ? (string) $row['last_used_at'] : null,
        'backupEligible' => (bool) (int) $row['backup_eligible'],
        'synced' => (bool) (int) $row['backup_state'],
        'transports' => is_array($transports) ? array_values(array_filter($transports, 'is_string')) : [],
        'aaguid' => $row['aaguid'] !== null ? (string) $row['aaguid'] : null,
    ];
}

/** Standardname eines neuen Passkeys aus der AAGUID (sonst "Passkey"). */
function passkey_default_name(?string $aaguidHex): string
{
    return SP_PASSKEY_AAGUID_NAMES[strtolower((string) $aaguidHex)] ?? 'Passkey';
}

/** Gefilterte Transportliste als JSON (nur bekannte Werte) oder null. */
function passkey_transports_json(mixed $value): ?string
{
    if (!is_array($value)) {
        return null;
    }
    $known = array_values(array_unique(array_filter($value, static fn (mixed $t): bool => is_string($t) && in_array($t, SP_PASSKEY_TRANSPORTS, true))));
    return $known === [] ? null : json_encode_stored($known);
}

/**
 * Deskriptoren aller (für die aktuelle RP-ID gültigen) Passkeys einer
 * Person für excludeCredentials.
 *
 * @return list<array{type: string, id: string, transports?: list<string>}>
 */
function passkey_descriptors(int $userId, string $rpId): array
{
    $out = [];
    foreach (passkeys_for_user($userId) as $row) {
        if ((string) $row['rp_id'] !== $rpId) {
            continue;
        }
        $descriptor = ['type' => 'public-key', 'id' => (string) $row['credential_id']];
        $transports = passkey_out($row)['transports'];
        if ($transports !== []) {
            $descriptor['transports'] = $transports;
        }
        $out[] = $descriptor;
    }
    return $out;
}

// ── Browser-Antworten einlesen ───────────────────────────────────────────────

/**
 * Prüft die Struktur einer serialisierten PublicKeyCredential (manuell
 * serialisiert, siehe src/lib/webauthn.ts) und dekodiert die Binärfelder.
 * Fehler → 422 mit passkey "malformed".
 *
 * @param 'register'|'login' $kind
 * @return array{rawId: string, clientDataJSON: string, attestationObject?: string, transports?: mixed,
 *   authenticatorData?: string, signature?: string, userHandle?: ?string}
 */
function passkey_parse_credential(mixed $credential, string $kind): array
{
    $malformed = static function (): never {
        passkey_fail(422, 'malformed', 'Die Antwort des Passkeys ist ungültig.', ['credential' => 'Die Antwort des Passkeys ist ungültig.']);
    };
    if (!$credential instanceof stdClass || prop($credential, 'type') !== 'public-key') {
        $malformed();
    }
    $rawId = wa_b64url_decode(prop($credential, 'rawId'), WA_CREDENTIAL_ID_MAX);
    $id = wa_b64url_decode(prop($credential, 'id'), WA_CREDENTIAL_ID_MAX);
    if ($rawId === null || $rawId === '' || $id === null || !hash_equals($rawId, $id)) {
        $malformed();
    }
    $response = prop($credential, 'response');
    if (!$response instanceof stdClass) {
        $malformed();
    }
    $clientDataJSON = wa_b64url_decode(prop($response, 'clientDataJSON'), WA_CLIENT_DATA_MAX);
    if ($clientDataJSON === null || $clientDataJSON === '') {
        $malformed();
    }
    $out = ['rawId' => $rawId, 'clientDataJSON' => $clientDataJSON];
    if ($kind === 'register') {
        $attestationObject = wa_b64url_decode(prop($response, 'attestationObject'), 12 * 1024);
        if ($attestationObject === null || $attestationObject === '') {
            $malformed();
        }
        $transports = prop($response, 'transports');
        if ($transports !== null && (!is_array($transports) || count($transports) > 10)) {
            $malformed();
        }
        $out['attestationObject'] = $attestationObject;
        $out['transports'] = $transports;
        return $out;
    }
    $authenticatorData = wa_b64url_decode(prop($response, 'authenticatorData'), 4096);
    $signature = wa_b64url_decode(prop($response, 'signature'), 1024);
    if ($authenticatorData === null || $authenticatorData === '' || $signature === null || $signature === '') {
        $malformed();
    }
    $userHandleRaw = prop($response, 'userHandle');
    $userHandle = null;
    if ($userHandleRaw !== null) {
        $userHandle = wa_b64url_decode($userHandleRaw, 64);
        if ($userHandle === null) {
            $malformed();
        }
    }
    $out['authenticatorData'] = $authenticatorData;
    $out['signature'] = $signature;
    $out['userHandle'] = $userHandle;
    return $out;
}

/** Protokolliert einen abgelehnten Passkey-Vorgang (nur Grundcode und Zeilen-ID). */
function passkey_log_rejection(string $context, string $reason, ?int $passkeyId = null): void
{
    error_log('[sessionplan] Passkey-' . $context . ' abgelehnt: ' . $reason . ($passkeyId !== null ? ' (passkey ' . $passkeyId . ')' : ''));
}
