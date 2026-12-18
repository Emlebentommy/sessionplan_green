<?php
/**
 * E-Mail-Versand: SMTP-Einstellungen (app_settings-Schlüssel "smtp" oder
 * SP_SMTP_* aus der Umgebung), Status, MIME-Aufbau, Versand mit Protokoll
 * (Tabelle mail_log) und Rate-Limits.
 *
 * Grundsätze (docs/API.md „E-Mail-Versand“):
 * - Das SMTP-Passwort wird nur verschlüsselt gespeichert (secrets.php) und
 *   nie ausgegeben (passwordSet). Ändert sich Server, Port, Verschlüsselung
 *   oder Benutzername ohne neues Passwort, wird das gespeicherte gelöscht –
 *   sonst könnte eine gestohlene Admin-Sitzung es an einen fremden Server
 *   schicken lassen.
 * - SMTP-Daten stehen nie in settings_get() (öffentlich über /auth/state).
 * - Versand synchron im Request, nie innerhalb einer DB-Transaktion.
 * - Links in E-Mails entstehen nur aus SP_PUBLIC_URL (sp_public_url()).
 */

declare(strict_types=1);

const SP_SMTP_ENCRYPTIONS = ['starttls', 'tls', 'none'];
const SP_SMTP_DEFAULT_PORTS = ['starttls' => 587, 'tls' => 465, 'none' => 25];
const SP_MAIL_KINDS = ['invite', 'reset', 'test'];
const SP_MAIL_LOG_TTL = 90 * 86400;
const SP_MAIL_RECENT_LIMIT = 20;
const SP_MAIL_LIMIT_WINDOW = 900;
const SP_MAIL_LIMIT_PER_ADMIN = 30;
const SP_MAIL_LIMIT_PER_RECIPIENT = 5;
const SP_MAIL_LIMIT_TESTS = 10;
const SP_SMTP_PASSWORD_MAX = 512;
/** Probleme, die den Versand nicht verhindern (nur Hinweise). */
const SP_MAIL_NONBLOCKING_PROBLEMS = ['public_url_missing', 'secret_unavailable'];

// ── Adressen und Kopfzeilen ──────────────────────────────────────────────────

/**
 * Adresse, an die bzw. von der gesendet werden kann: druckbares ASCII ohne
 * Leerzeichen, gültig, höchstens 254 Zeichen. Umlaute (SMTPUTF8) werden
 * nicht unterstützt.
 */
function mail_address_ok(string $email): bool
{
    return smtp_envelope_address_ok($email);
}

/** Wirft bei Steuerzeichen (CR, LF, NUL …) in einem Kopfzeilenwert. */
function mail_assert_header_safe(string $value): void
{
    if (preg_match('/[\x00-\x1F\x7F]/', $value) === 1) {
        throw new InvalidArgumentException('Steuerzeichen in einer Kopfzeile.');
    }
}

/**
 * RFC 2047: base64-Encoded-Words, an UTF-8-Zeichengrenzen geteilt und mit
 * CRLF + Leerzeichen gefaltet. Das erste Wort ist kürzer ($firstBytes), damit
 * „Subject: “ bzw. „Reply-To: “ plus Wort in 78 Zeichen passt.
 */
function mail_encode_words(string $text, int $firstBytes = 39): string
{
    $words = [];
    $chunk = '';
    $limit = $firstBytes;
    foreach (mb_str_split($text, 1, 'UTF-8') as $char) {
        if ($chunk !== '' && strlen($chunk . $char) > $limit) {
            $words[] = '=?UTF-8?B?' . base64_encode($chunk) . '?=';
            $chunk = '';
            $limit = 45; // 12 + 60 Zeichen + Faltungsleerzeichen ≤ 78
        }
        $chunk .= $char;
    }
    if ($chunk !== '' || $words === []) {
        $words[] = '=?UTF-8?B?' . base64_encode($chunk) . '?=';
    }
    return implode("\r\n ", $words);
}

/** Unstrukturierter Kopfzeilenwert (Subject): ASCII roh (gefaltet), sonst Encoded-Words. */
function mail_header_text(string $name, string $value): string
{
    mail_assert_header_safe($value);
    if (preg_match('/^[\x20-\x7E]*$/D', $value) === 1 && !str_contains($value, '=?')) {
        $line = $name . ': ' . $value;
        if (strlen($line) <= 78) {
            return $line;
        }
        // An Leerzeichen falten; das Leerzeichen bleibt als Faltungs-WSP erhalten.
        return wordwrap($line, 76, "\r\n ", false);
    }
    return $name . ': ' . mail_encode_words($value);
}

/**
 * Adresse mit optionalem Anzeigenamen für From/To/Reply-To. Namen aus
 * atext bleiben roh, sonstiges ASCII wird zum quoted-string, alles andere
 * zu Encoded-Words. Wird die Zeile zu lang, steht <adresse> in der
 * Folgezeile.
 */
function mail_header_address(string $name, string $email, ?string $displayName = null): string
{
    mail_assert_header_safe($email);
    if (!mail_address_ok($email)) {
        throw new InvalidArgumentException('Ungültige E-Mail-Adresse in einer Kopfzeile.');
    }
    $displayName = $displayName !== null ? trim($displayName) : '';
    if ($displayName === '') {
        return $name . ': ' . $email;
    }
    mail_assert_header_safe($displayName);
    if (!str_contains($displayName, '=?')
        && preg_match('/^[A-Za-z0-9!#$%&\'*+\/=?^_`{|}~-]+( [A-Za-z0-9!#$%&\'*+\/=?^_`{|}~-]+)*$/D', $displayName) === 1) {
        $phrase = $displayName;
    } elseif (preg_match('/^[\x20-\x7E]*$/D', $displayName) === 1 && !str_contains($displayName, '=?')) {
        $phrase = '"' . addcslashes($displayName, '"\\') . '"';
    } else {
        $phrase = mail_encode_words($displayName);
    }
    $lastLine = strrchr("\n" . $name . ': ' . $phrase, "\n");
    $lastLength = strlen((string) $lastLine) - 1;
    $separator = $lastLength + strlen($email) + 3 > 78 ? "\r\n " : ' ';
    return $name . ': ' . $phrase . $separator . '<' . $email . '>';
}

/**
 * Quoted-printable (RFC 2045) für Text mit beliebigen Zeilenenden: Zeilen
 * einzeln kodiert (kein =0A), Leerzeichen am Zeilenende als =20, Zeilen
 * ≤ 76 Zeichen, verbunden mit CRLF.
 */
function mail_qp(string $text): string
{
    $text = str_replace(["\r\n", "\r"], "\n", $text);
    $out = [];
    foreach (explode("\n", $text) as $line) {
        $encoded = quoted_printable_encode($line);
        // PHP lässt Leerzeichen/Tab am Zeilenende roh – RFC 2045 verbietet das.
        $last = substr($encoded, -1);
        if ($last === ' ' || $last === "\t") {
            $encoded = substr($encoded, 0, -1) . ($last === ' ' ? '=20' : '=09');
            // Die Ersetzung kann die Zeile über 76 Zeichen bringen: weich umbrechen.
            $tail = strrchr("\n" . $encoded, "\n");
            if (strlen((string) $tail) - 1 > 76) {
                $encoded = substr($encoded, 0, -3) . "=\r\n" . substr($encoded, -3);
            }
        }
        $out[] = $encoded;
    }
    return implode("\r\n", $out);
}

/**
 * Baut eine multipart/alternative-Nachricht (Text + HTML, beides UTF-8 und
 * quoted-printable). Kopfzeilenwerte werden auf Steuerzeichen geprüft,
 * Adressen erneut validiert (zweite Schicht nach der Eingabeprüfung).
 *
 * @param array{fromEmail: string, fromName: ?string, to: string, toName?: ?string, replyTo?: ?string,
 *              subject: string, text: string, html: string, messageIdDomain: string} $m
 * @return array{data: string, messageId: string}
 */
function mail_build(array $m): array
{
    $domain = strtolower($m['messageIdDomain']);
    if (!preg_match('/^[a-z0-9.-]{1,253}$/D', $domain)) {
        $domain = 'localhost';
    }
    $boundary = '=_sp_' . bin2hex(random_bytes(12));
    $messageId = '<' . bin2hex(random_bytes(16)) . '@' . $domain . '>';
    $headers = [
        'Date: ' . gmdate('D, d M Y H:i:s') . ' +0000',
        mail_header_address('From', $m['fromEmail'], $m['fromName']),
        mail_header_address('To', $m['to'], $m['toName'] ?? null),
    ];
    if (($m['replyTo'] ?? null) !== null && $m['replyTo'] !== '') {
        $headers[] = mail_header_address('Reply-To', $m['replyTo']);
    }
    $headers[] = mail_header_text('Subject', $m['subject']);
    $headers[] = 'Message-ID: ' . $messageId;
    $headers[] = 'MIME-Version: 1.0';
    $headers[] = 'Content-Language: de';
    $headers[] = 'Auto-Submitted: auto-generated';
    $headers[] = 'X-Auto-Response-Suppress: All';
    $headers[] = 'Content-Type: multipart/alternative; boundary="' . $boundary . '"';
    $body = "This is a multi-part message in MIME format.\r\n\r\n"
        . '--' . $boundary . "\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n"
        . mail_qp($m['text']) . "\r\n"
        . '--' . $boundary . "\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n"
        . mail_qp($m['html']) . "\r\n"
        . '--' . $boundary . "--\r\n";
    return ['data' => implode("\r\n", $headers) . "\r\n\r\n" . $body, 'messageId' => $messageId];
}

// ── Links und Namen ──────────────────────────────────────────────────────────

/**
 * Absolute App-URL für Links in E-Mails, nur aus SP_PUBLIC_URL (in
 * Entwicklung aus dem Host-Header, siehe sp_public_url()). Pfade wie im
 * Frontend: registerPath() → /register?invite=…, resetPath() → /reset/….
 */
function sp_app_url(string $path): ?string
{
    $base = sp_public_url();
    return $base !== null ? $base . $path : null;
}

/** Name im EHLO: Host von SP_PUBLIC_URL, sonst der Rechnername mit Domain, sonst localhost. */
function mail_helo_name(): string
{
    $url = sp_public_url();
    $host = $url !== null ? trim(sp_public_url_host($url), '[]') : '';
    if ($host === '') {
        $hostname = strtolower((string) gethostname());
        $host = str_contains($hostname, '.') ? $hostname : 'localhost';
    }
    if (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
        return '[' . $host . ']';
    }
    if (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
        return '[IPv6:' . $host . ']';
    }
    return preg_match('/^[a-z0-9.-]{1,253}$/D', $host) === 1 ? $host : 'localhost';
}

/** Domain für Message-IDs: Host von SP_PUBLIC_URL, sonst die Domain der Absenderadresse. */
function mail_message_id_domain(string $fromAddress): string
{
    $url = sp_public_url();
    $host = $url !== null ? trim(sp_public_url_host($url), '[]') : '';
    if ($host === '' || str_contains($host, ':')) {
        $host = strtolower(email_domain($fromAddress));
    }
    return $host !== '' ? $host : 'localhost';
}

// ── Einstellungen ────────────────────────────────────────────────────────────

/**
 * Gespeicherte SMTP-Einstellungen (app_settings "smtp"), ergänzt um
 * Standardwerte. Enthält passwordEnc (Geheimtext) – nie ausgeben.
 *
 * @return array{enabled: bool, host: string, port: int, encryption: string, username: string, passwordEnc: ?string,
 *               fromAddress: string, fromName: string, replyTo: ?string, updatedAt: ?string, updatedBy: ?int, saved: bool}
 */
function smtp_settings_stored(): array
{
    $settings = [
        'enabled' => false, 'host' => '', 'port' => 587, 'encryption' => 'starttls', 'username' => '',
        'passwordEnc' => null, 'fromAddress' => '', 'fromName' => '', 'replyTo' => null,
        'updatedAt' => null, 'updatedBy' => null, 'saved' => false,
    ];
    $raw = q_val("SELECT value_json FROM app_settings WHERE `key` = 'smtp'");
    $value = is_string($raw) ? json_decode($raw, true) : null;
    if (!is_array($value)) {
        return $settings;
    }
    $settings['saved'] = true;
    $settings['enabled'] = ($value['enabled'] ?? false) === true;
    foreach (['host', 'username', 'fromAddress', 'fromName'] as $key) {
        if (is_string($value[$key] ?? null)) {
            $settings[$key] = $value[$key];
        }
    }
    if (is_int($value['port'] ?? null) && $value['port'] >= 1 && $value['port'] <= 65535) {
        $settings['port'] = $value['port'];
    }
    if (in_array($value['encryption'] ?? null, SP_SMTP_ENCRYPTIONS, true)) {
        $settings['encryption'] = $value['encryption'];
    }
    foreach (['passwordEnc', 'replyTo', 'updatedAt'] as $key) {
        if (is_string($value[$key] ?? null) && $value[$key] !== '') {
            $settings[$key] = $value[$key];
        }
    }
    if (is_int($value['updatedBy'] ?? null)) {
        $settings['updatedBy'] = $value['updatedBy'];
    }
    return $settings;
}

/**
 * Prüft und normalisiert einen SMTP-Servernamen: DNS-Name (LDH), IPv4 oder
 * IPv6 ohne Klammern; kein Schema, Port, Pfad. Link-lokale Adressen sind
 * gesperrt. null = ungültig.
 */
function smtp_normalize_host(mixed $value): ?string
{
    if (!is_string($value)) {
        return null;
    }
    $host = strtolower(trim($value));
    if ($host === '' || strlen($host) > 253) {
        return null;
    }
    if (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
        return str_starts_with($host, '169.254.') || $host === '0.0.0.0' ? null : $host;
    }
    if (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
        $bin = inet_pton($host);
        if ($bin === false || (ord($bin[0]) === 0xFE && (ord($bin[1]) & 0xC0) === 0x80) || $bin === str_repeat("\0", 16)) {
            return null;
        }
        return $host;
    }
    $label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
    if (!preg_match('/^' . $label . '(?:\.' . $label . ')*$/D', $host) || ctype_digit(str_replace('.', '', $host))) {
        return null;
    }
    return $host;
}

/** Text ohne Steuerzeichen mit Höchstlänge; null = ungültig. */
function smtp_normalize_text(mixed $value, int $max): ?string
{
    if (!is_string($value)) {
        return null;
    }
    $value = trim($value);
    return mb_strlen($value) > $max || has_control_chars($value) ? null : $value;
}

/**
 * Wendet eine Änderung (Body von PUT /admin/mail, Feld "smtp") auf die
 * gespeicherten Einstellungen an. Fehler landen in $errors (Schlüssel
 * "smtp.<feld>"). Liefert die neuen Einstellungen und die Passwort-Aktion:
 * null (unverändert), ['clear'] oder ['set', Klartext].
 *
 * @param array<string,mixed>  $current smtp_settings_stored()
 * @param array<string,string> $errors
 * @return array{0: array<string,mixed>, 1: ?array{0: string, 1?: string}}
 */
function smtp_settings_apply_patch(array $current, stdClass $patch, array &$errors): array
{
    $next = $current;
    if (has_prop($patch, 'enabled')) {
        $enabled = prop($patch, 'enabled');
        if (!is_bool($enabled)) {
            $errors['smtp.enabled'] = 'enabled muss true oder false sein.';
        } else {
            $next['enabled'] = $enabled;
        }
    }
    if (has_prop($patch, 'host')) {
        $raw = prop($patch, 'host');
        $host = is_string($raw) && trim($raw) === '' ? '' : smtp_normalize_host($raw);
        if ($host === null) {
            $errors['smtp.host'] = 'Bitte gib nur den Servernamen an, z. B. smtp.example.org (ohne https:// und ohne Port).';
        } else {
            $next['host'] = $host;
        }
    }
    if (has_prop($patch, 'port')) {
        $port = as_int_in_range(prop($patch, 'port'), 1, 65535);
        if ($port === null) {
            $errors['smtp.port'] = 'Der Port muss eine Zahl von 1 bis 65535 sein.';
        } else {
            $next['port'] = $port;
        }
    }
    if (has_prop($patch, 'encryption')) {
        $encryption = prop($patch, 'encryption');
        if (!in_array($encryption, SP_SMTP_ENCRYPTIONS, true)) {
            $errors['smtp.encryption'] = 'Verschlüsselung muss starttls, tls oder none sein.';
        } else {
            $next['encryption'] = $encryption;
        }
    }
    if (has_prop($patch, 'username')) {
        $raw = prop($patch, 'username');
        $username = $raw === null ? '' : smtp_normalize_text($raw, 254);
        if ($username === null) {
            $errors['smtp.username'] = 'Der Benutzername darf höchstens 254 Zeichen lang sein und keine Steuerzeichen enthalten.';
        } else {
            $next['username'] = $username;
        }
    }
    if (has_prop($patch, 'fromAddress')) {
        $raw = prop($patch, 'fromAddress');
        $from = is_string($raw) ? trim($raw) : null;
        if ($from === null || ($from !== '' && !mail_address_ok($from))) {
            $errors['smtp.fromAddress'] = 'Bitte gib eine gültige Absenderadresse ohne Umlaute an.';
        } else {
            $next['fromAddress'] = $from;
        }
    }
    if (has_prop($patch, 'fromName')) {
        $raw = prop($patch, 'fromName');
        $fromName = $raw === null ? '' : smtp_normalize_text($raw, 100);
        if ($fromName === null) {
            $errors['smtp.fromName'] = 'Der Absendername darf höchstens 100 Zeichen lang sein und keine Steuerzeichen enthalten.';
        } else {
            $next['fromName'] = $fromName;
        }
    }
    if (has_prop($patch, 'replyTo')) {
        $raw = prop($patch, 'replyTo');
        $replyTo = $raw === null ? '' : (is_string($raw) ? trim($raw) : null);
        if ($replyTo === null || ($replyTo !== '' && !mail_address_ok($replyTo))) {
            $errors['smtp.replyTo'] = 'Bitte gib eine gültige Antwortadresse ohne Umlaute an.';
        } else {
            $next['replyTo'] = $replyTo !== '' ? $replyTo : null;
        }
    }

    $passwordAction = null;
    if (has_prop($patch, 'password')) {
        $password = prop($patch, 'password');
        if ($password === null || $password === '') {
            $passwordAction = ['clear'];
        } elseif (!is_string($password) || strlen($password) > SP_SMTP_PASSWORD_MAX || str_contains($password, "\0")) {
            $errors['smtp.password'] = 'Das Passwort darf höchstens ' . SP_SMTP_PASSWORD_MAX . ' Zeichen lang sein.';
        } else {
            $passwordAction = ['set', $password];
        }
    }

    // Querprüfungen auf dem Ergebnis.
    if ($next['enabled'] && ($next['host'] === '' || $next['fromAddress'] === '')
        && !isset($errors['smtp.host']) && !isset($errors['smtp.fromAddress'])) {
        $errors['smtp.enabled'] = 'Zum Aktivieren brauchst du Server und Absenderadresse.';
    }
    if ($next['encryption'] === 'none' && $next['username'] !== '' && !smtp_host_is_loopback($next['host'])
        && !isset($errors['smtp.encryption'])) {
        $errors['smtp.encryption'] = 'Ohne Verschlüsselung ist keine Anmeldung möglich – bitte STARTTLS oder SSL/TLS wählen.';
    }

    // Bindung des Passworts an Server und Konto: Ändert sich eines davon ohne
    // neues Passwort, wird das gespeicherte gelöscht.
    $rebound = $next['host'] !== $current['host'] || $next['port'] !== $current['port']
        || $next['encryption'] !== $current['encryption'] || $next['username'] !== $current['username'];
    if ($rebound && $passwordAction === null && $current['passwordEnc'] !== null) {
        $passwordAction = ['clear'];
    }
    return [$next, $passwordAction];
}

/**
 * Konfiguration aus der Umgebung (SP_SMTP_HOST gesetzt = Umgebungsmodus,
 * alles oder nichts). null = kein Umgebungsmodus.
 *
 * @return array{settings: array<string,mixed>, password: string, errors: list<string>}|null
 */
function smtp_env_config(): ?array
{
    $rawHost = sp_env('SP_SMTP_HOST');
    if ($rawHost === '') {
        return null;
    }
    $errors = [];
    $host = smtp_normalize_host($rawHost);
    if ($host === null) {
        $errors[] = 'SP_SMTP_HOST ist kein gültiger Servername (ohne Schema und Port angeben).';
        $host = '';
    }
    $rawPort = sp_env('SP_SMTP_PORT');
    $rawEncryption = strtolower(sp_env('SP_SMTP_ENCRYPTION'));
    $port = null;
    if ($rawPort !== '') {
        $port = ctype_digit($rawPort) && (int) $rawPort >= 1 && (int) $rawPort <= 65535 ? (int) $rawPort : null;
        if ($port === null) {
            $errors[] = 'SP_SMTP_PORT muss eine Zahl von 1 bis 65535 sein.';
        }
    }
    if ($rawEncryption === '') {
        $encryption = $port === 465 ? 'tls' : 'starttls';
    } elseif (in_array($rawEncryption, SP_SMTP_ENCRYPTIONS, true)) {
        $encryption = $rawEncryption;
    } else {
        $errors[] = 'SP_SMTP_ENCRYPTION muss starttls, tls oder none sein.';
        $encryption = 'starttls';
    }
    $port ??= SP_SMTP_DEFAULT_PORTS[$encryption];
    $username = smtp_normalize_text(sp_env('SP_SMTP_USERNAME'), 254);
    if ($username === null) {
        $errors[] = 'SP_SMTP_USERNAME ist ungültig.';
        $username = '';
    }
    $password = sp_env('SP_SMTP_PASSWORD');
    $passwordFile = sp_env('SP_SMTP_PASSWORD_FILE');
    if ($password === '' && $passwordFile !== '') {
        $content = is_file($passwordFile) && is_readable($passwordFile) ? @file_get_contents($passwordFile, false, null, 0, 4096) : false;
        if (!is_string($content)) {
            $errors[] = 'SP_SMTP_PASSWORD_FILE ist nicht lesbar.';
        } else {
            $password = rtrim($content, "\r\n");
        }
    }
    if (strlen($password) > SP_SMTP_PASSWORD_MAX || str_contains($password, "\0")) {
        $errors[] = 'Das SMTP-Passwort aus der Umgebung ist ungültig.';
        $password = '';
    }
    $from = trim(sp_env('SP_SMTP_FROM'));
    if ($from === '' || !mail_address_ok($from)) {
        $errors[] = $from === '' ? 'SP_SMTP_FROM (Absenderadresse) fehlt.' : 'SP_SMTP_FROM ist keine gültige Absenderadresse (ohne Umlaute).';
        $from = $from !== '' && mail_address_ok($from) ? $from : '';
    }
    $fromName = smtp_normalize_text(sp_env('SP_SMTP_FROM_NAME'), 100);
    if ($fromName === null) {
        $errors[] = 'SP_SMTP_FROM_NAME ist ungültig (höchstens 100 Zeichen).';
        $fromName = '';
    }
    $replyTo = trim(sp_env('SP_SMTP_REPLY_TO'));
    if ($replyTo !== '' && !mail_address_ok($replyTo)) {
        $errors[] = 'SP_SMTP_REPLY_TO ist keine gültige Adresse.';
        $replyTo = '';
    }
    if ($encryption === 'none' && $username !== '' && !smtp_host_is_loopback($host)) {
        $errors[] = 'SP_SMTP_ENCRYPTION=none ist mit Anmeldung nur für localhost erlaubt.';
    }
    foreach ($errors as $error) {
        sp_log_config_once('smtp_env:' . $error, 'E-Mail-Versand: ' . $error);
    }
    return [
        'settings' => [
            'enabled' => true, 'host' => $host, 'port' => $port, 'encryption' => $encryption, 'username' => $username,
            'fromAddress' => $from, 'fromName' => $fromName, 'replyTo' => $replyTo !== '' ? $replyTo : null,
        ],
        'password' => $password,
        'errors' => $errors,
    ];
}

function mail_problem(string $code, string $message): array
{
    return ['code' => $code, 'message' => $message];
}

/**
 * Wirksame Konfiguration mit Status. "smtp" ist die öffentliche Sicht (ohne
 * Passwort), "transport" die Konfiguration für den Versand (mit Klartext-
 * Passwort, nur wenn bereit) – nie ausgeben.
 *
 * @return array{source: string, smtp: array<string,mixed>, stored: ?array<string,mixed>,
 *               status: array{ready: bool, linksAvailable: bool, problems: list<array{code: string, message: string}>},
 *               transport: ?array<string,mixed>}
 */
function mail_effective(): array
{
    $problems = [];
    $env = smtp_env_config();
    $stored = null;
    $password = '';
    if ($env !== null) {
        $source = 'environment';
        $settings = $env['settings'];
        $password = $env['password'];
        $passwordSet = $password !== '';
        if ($env['errors'] !== []) {
            $problems[] = mail_problem('env_invalid', 'Die SMTP-Konfiguration aus der Umgebung ist ungültig: ' . implode(' ', $env['errors']));
        }
    } else {
        $source = 'settings';
        $stored = smtp_settings_stored();
        $settings = array_intersect_key($stored, array_flip(['enabled', 'host', 'port', 'encryption', 'username', 'fromAddress', 'fromName', 'replyTo']));
        $passwordSet = $stored['passwordEnc'] !== null;
        if (!$stored['saved'] || ($stored['host'] === '' && $stored['fromAddress'] === '')) {
            $problems[] = mail_problem('not_configured', 'Es ist noch kein Mailserver eingerichtet.');
        } elseif (!$stored['enabled']) {
            $problems[] = mail_problem('not_enabled', 'Der E-Mail-Versand ist ausgeschaltet.');
        } elseif ($stored['host'] === '' || $stored['fromAddress'] === '') {
            $problems[] = mail_problem('incomplete', 'Es fehlen Server oder Absenderadresse.');
        }
        if ($stored['passwordEnc'] !== null) {
            $decrypted = secret_decrypt($stored['passwordEnc'], SP_SECRET_CONTEXT_SMTP);
            if ($decrypted === null) {
                $problems[] = mail_problem('password_unreadable', 'Das gespeicherte SMTP-Passwort lässt sich nicht mehr entschlüsseln '
                    . '(Schlüssel geändert oder secret.key fehlt). Bitte gib es neu ein.');
            } else {
                $password = $decrypted;
            }
        }
    }
    if ($settings['username'] !== '' && !$passwordSet) {
        $problems[] = mail_problem('password_missing', 'Für den Benutzernamen ist kein Passwort gespeichert. Bitte gib das Passwort ein.');
        if ($source === 'settings' && !secret_storage_possible()) {
            $problems[] = mail_problem('secret_unavailable', 'Das Passwort kann nicht verschlüsselt gespeichert werden. '
                . 'Setze SP_SECRET_KEY oder mache SP_DATA_DIR beschreibbar.');
        }
    }
    if ($settings['encryption'] !== 'none' && !extension_loaded('openssl')) {
        $problems[] = mail_problem('openssl_missing', 'Für verschlüsselte Verbindungen fehlt die PHP-Erweiterung openssl.');
    }
    $caFile = sp_smtp_ca_file();
    if ($caFile !== null && (!is_file($caFile) || !is_readable($caFile))) {
        $problems[] = mail_problem('env_invalid', 'SP_SMTP_CA_FILE („' . str_clip($caFile, 200) . '“) ist nicht lesbar.');
    }
    if (!sp_mail_enabled()) {
        $problems = [mail_problem('disabled_by_server', 'Der E-Mail-Versand ist auf diesem Server abgeschaltet (SP_MAIL_ENABLED=0).')];
    }
    $linksAvailable = sp_public_url() !== null;
    if (!$linksAvailable) {
        $problems[] = mail_problem('public_url_missing', 'Für Links in E-Mails muss SP_PUBLIC_URL gesetzt sein. Testmails funktionieren trotzdem.');
    }
    $ready = true;
    foreach ($problems as $problem) {
        if (!in_array($problem['code'], SP_MAIL_NONBLOCKING_PROBLEMS, true)) {
            $ready = false;
        }
    }
    $smtp = $settings + ['passwordSet' => $passwordSet];
    $smtp = [
        'enabled' => (bool) $smtp['enabled'], 'host' => (string) $smtp['host'], 'port' => (int) $smtp['port'],
        'encryption' => (string) $smtp['encryption'], 'username' => (string) $smtp['username'], 'passwordSet' => $passwordSet,
        'fromAddress' => (string) $smtp['fromAddress'], 'fromName' => (string) $smtp['fromName'],
        'replyTo' => $smtp['replyTo'] !== null ? (string) $smtp['replyTo'] : null,
    ];
    $transport = $ready ? $smtp + ['password' => $password] : null;
    return [
        'source' => $source,
        'smtp' => $smtp,
        'stored' => $stored,
        'status' => ['ready' => $ready, 'linksAvailable' => $linksAvailable, 'problems' => $problems],
        'transport' => $transport,
    ];
}

/** Erstes Problem, das den Versand verhindert (für 409-Meldungen). */
function mail_first_blocking_problem(array $status, bool $needLinks): ?array
{
    foreach ($status['problems'] as $problem) {
        if (!in_array($problem['code'], SP_MAIL_NONBLOCKING_PROBLEMS, true)
            || ($needLinks && $problem['code'] === 'public_url_missing')) {
            return $problem;
        }
    }
    return null;
}

/**
 * 409 mail_unavailable, wenn nicht gesendet werden kann ($needLinks: auch
 * Links müssen möglich sein). Liefert sonst die Versandkonfiguration.
 *
 * @return array<string,mixed>
 */
function mail_require_ready(bool $needLinks): array
{
    $effective = mail_effective();
    $problem = mail_first_blocking_problem($effective['status'], $needLinks);
    if ($problem !== null || $effective['transport'] === null) {
        fail(409, 'mail_unavailable', $problem['message'] ?? 'Der E-Mail-Versand ist nicht eingerichtet.', null,
            ['problem' => $problem['code'] ?? 'not_configured']);
    }
    return $effective['transport'];
}

// ── Rate-Limits ──────────────────────────────────────────────────────────────

/**
 * Zählt den Versuch und antwortet mit 429, wenn ein Limit erreicht ist –
 * vor dem Anlegen/Rotieren und vor dem Verbinden: 30 je Admin und 5 je
 * Empfänger*in (Testmails: 10 je Admin) in 15 Minuten, dazu das Tageslimit
 * der Instanz (SP_MAIL_DAILY_LIMIT).
 */
function mail_rate_guard(string $kind, string $to, ?int $actorId): void
{
    $daily = sp_mail_daily_limit();
    if ($daily > 0) {
        $since = now_iso(time() - 86400);
        $count = (int) q_val('SELECT COUNT(*) FROM mail_log WHERE created_at > ?', [$since]);
        if ($count >= $daily) {
            $oldest = (string) (q_val('SELECT MIN(created_at) FROM mail_log WHERE created_at > ?', [$since]) ?? now_iso());
            $retry = max(60, iso_to_ts($oldest) + 86400 - time());
            fail(429, 'rate_limited', 'Das Tageslimit für E-Mails ist erreicht (SP_MAIL_DAILY_LIMIT). Bitte versuche es später erneut.',
                null, [], ['Retry-After' => (string) $retry]);
        }
    }
    $actor = (string) ($actorId ?? 0);
    $checks = [[rl_bucket('mail', 'admin', $actor), SP_MAIL_LIMIT_PER_ADMIN]];
    if ($kind === 'test') {
        $checks[] = [rl_bucket('mailtest', 'admin', $actor), SP_MAIL_LIMIT_TESTS];
    } else {
        $checks[] = [rl_bucket('mail', 'to', strtolower($to)), SP_MAIL_LIMIT_PER_RECIPIENT];
    }
    foreach ($checks as [$bucket, $max]) {
        $retryAfter = rl_hit($bucket, $max, SP_MAIL_LIMIT_WINDOW);
        if ($retryAfter !== null) {
            fail(429, 'rate_limited', 'Zu viele E-Mails in kurzer Zeit. Bitte warte ' . (int) ceil($retryAfter / 60)
                . ' Minute(n) und versuche es dann erneut.', null, [], ['Retry-After' => (string) $retryAfter]);
        }
    }
}

// ── Versand und Protokoll ────────────────────────────────────────────────────

/**
 * Sendet eine E-Mail mit der wirksamen Konfiguration. Wirft nie wegen des
 * Mailservers: das Ergebnis (MailResult) wird geliefert und in mail_log
 * protokolliert. Nie innerhalb einer DB-Transaktion aufrufen.
 *
 * @param array{subject: string, text: string, html: string} $tpl
 * @param array{invite_id?: ?int, user_id?: ?int} $refs
 * @param list<string>|null $transcript bereinigtes SMTP-Protokoll (Ausgabe)
 * @return array<string,mixed> MailResult
 */
function mail_send(string $kind, string $to, array $tpl, ?int $actorId, array $refs = [], ?array &$transcript = null): array
{
    $transcript = [];
    $at = now_iso();
    $effective = mail_effective();
    $transport = $effective['transport'];
    try {
        if ($transport === null) {
            $problem = mail_first_blocking_problem($effective['status'], false);
            throw new SmtpError('config', 'config', $problem['message'] ?? 'Der E-Mail-Versand ist nicht eingerichtet.');
        }
        if (!mail_address_ok($to)) {
            throw new SmtpError('rcpt_to', 'invalid_recipient', 'An diese Adresse kann nicht gesendet werden (Sonderzeichen werden nicht unterstützt).');
        }
        $appName = settings_get()['branding']['appName'];
        try {
            $message = mail_build([
                'fromEmail' => $transport['fromAddress'],
                'fromName' => $transport['fromName'] !== '' ? $transport['fromName'] : $appName,
                'to' => $to,
                'replyTo' => $transport['replyTo'],
                'subject' => $tpl['subject'],
                'text' => $tpl['text'],
                'html' => $tpl['html'],
                'messageIdDomain' => mail_message_id_domain($transport['fromAddress']),
            ]);
        } catch (InvalidArgumentException) {
            throw new SmtpError('config', 'invalid_recipient', 'Die E-Mail konnte nicht aufgebaut werden (ungültige Adresse oder ungültiger Name).');
        }
        $timeout = sp_smtp_timeout();
        ignore_user_abort(true);
        if (function_exists('set_time_limit')) {
            @set_time_limit($timeout + 15);
        }
        $client = new SmtpClient([
            'host' => $transport['host'],
            'port' => $transport['port'],
            'encryption' => $transport['encryption'],
            'username' => $transport['username'],
            'password' => $transport['password'],
            'heloName' => mail_helo_name(),
            'cafile' => sp_smtp_ca_file(),
            'connectTimeout' => min(10, $timeout),
            'readTimeout' => min(20, $timeout),
            'totalTimeout' => $timeout,
        ]);
        try {
            $reply = $client->send($transport['fromAddress'], [$to], $message['data']);
        } finally {
            $transcript = $client->transcript;
        }
        $result = ['status' => 'sent', 'to' => $to, 'at' => $at, 'messageId' => $message['messageId'], 'reply' => $reply];
    } catch (SmtpError $e) {
        $message = smtp_clean_text($e->getMessage(), 500);
        $result = ['status' => 'failed', 'to' => $to, 'at' => $at, 'error' => [
            'code' => $e->reason, 'stage' => $e->stage, 'message' => $message, 'smtpCode' => $e->smtpCode,
        ]];
        $where = $transport !== null ? ' ' . $transport['host'] . ':' . $transport['port'] : '';
        error_log('[sessionplan] Mailversand fehlgeschlagen (' . $kind . ', ' . $e->stage . ', ' . $e->reason . $where . ')');
    }
    mail_log_insert($kind, $to, $refs, $actorId, $result);
    return $result;
}

/** @param array<string,mixed> $result MailResult */
function mail_log_insert(string $kind, string $to, array $refs, ?int $actorId, array $result): void
{
    $sent = $result['status'] === 'sent';
    q('INSERT INTO mail_log (kind, recipient, invite_id, user_id, created_by, status, error_code, error_stage, error_message, smtp_reply, message_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        $kind,
        substr($to, 0, 254),
        $refs['invite_id'] ?? null,
        $refs['user_id'] ?? null,
        $actorId,
        $sent ? 'sent' : 'failed',
        $sent ? null : substr((string) $result['error']['code'], 0, 40),
        $sent ? null : substr((string) $result['error']['stage'], 0, 20),
        $sent ? null : mb_substr((string) $result['error']['message'], 0, 500),
        $sent ? mb_substr((string) $result['reply'], 0, 300) : null,
        $sent ? substr((string) $result['messageId'], 0, 200) : null,
        $result['at'],
    ]);
    mail_log_cleanup();
}

/** Löscht Protokolleinträge, die älter als 90 Tage sind; liefert die Anzahl. */
function mail_log_cleanup(): int
{
    return q('DELETE FROM mail_log WHERE created_at < ?', [now_iso(time() - SP_MAIL_LOG_TTL)])->rowCount();
}

/**
 * @param array<string,mixed> $row Zeile aus mail_log mit created_by_name/-avatar
 * @return array<string,mixed> MailLogEntry
 */
function mail_log_out(array $row): array
{
    return [
        'id' => (int) $row['id'],
        'kind' => (string) $row['kind'],
        'recipient' => (string) $row['recipient'],
        'status' => (string) $row['status'],
        'error' => $row['error_message'] !== null ? (string) $row['error_message'] : null,
        'createdAt' => (string) $row['created_at'],
        'createdBy' => $row['created_by'] !== null && $row['created_by_name'] !== null
            ? user_ref_out((int) $row['created_by'], (string) $row['created_by_name'], $row['created_by_avatar']) : null,
    ];
}

/** @return list<array<string,mixed>> die neuesten Einträge */
function mail_recent(int $limit = SP_MAIL_RECENT_LIMIT): array
{
    $rows = q_all('SELECT m.*, u.name AS created_by_name, u.avatar_sha256 AS created_by_avatar
                   FROM mail_log m LEFT JOIN users u ON u.id = m.created_by
                   ORDER BY m.id DESC LIMIT ' . max(1, min(100, $limit)));
    return array_map('mail_log_out', $rows);
}

/** @return array{at: string, ok: bool, message: string}|null die letzte Testmail */
function mail_last_test(): ?array
{
    $row = q_one("SELECT status, error_message, smtp_reply, recipient, created_at FROM mail_log WHERE kind = 'test' ORDER BY id DESC LIMIT 1");
    if ($row === null) {
        return null;
    }
    $ok = $row['status'] === 'sent';
    return [
        'at' => (string) $row['created_at'],
        'ok' => $ok,
        'message' => $ok ? 'An ' . $row['recipient'] . ' gesendet.' : (string) ($row['error_message'] ?? ''),
    ];
}

/**
 * Versandstatus je Einladung aus mail_log.
 *
 * @param list<int> $inviteIds
 * @return array<int, array{sentAt: ?string, sentCount: int, lastStatus: string, lastAttemptAt: string, lastError: ?string}>
 */
function mail_invite_info(array $inviteIds): array
{
    $info = [];
    foreach (array_chunk(array_values(array_unique($inviteIds)), 500) as $chunk) {
        $placeholders = implode(', ', array_fill(0, count($chunk), '?'));
        $rows = q_all("SELECT invite_id, status, error_message, created_at FROM mail_log
                       WHERE kind = 'invite' AND invite_id IN ($placeholders) ORDER BY id", $chunk);
        foreach ($rows as $row) {
            $id = (int) $row['invite_id'];
            $entry = $info[$id] ?? ['sentAt' => null, 'sentCount' => 0, 'lastStatus' => 'sent', 'lastAttemptAt' => '', 'lastError' => null];
            $sent = $row['status'] === 'sent';
            if ($sent) {
                $entry['sentAt'] = (string) $row['created_at'];
                $entry['sentCount']++;
            }
            $entry['lastStatus'] = $sent ? 'sent' : 'failed';
            $entry['lastAttemptAt'] = (string) $row['created_at'];
            $entry['lastError'] = $sent ? null : ($row['error_message'] !== null ? (string) $row['error_message'] : null);
            $info[$id] = $entry;
        }
    }
    return $info;
}
