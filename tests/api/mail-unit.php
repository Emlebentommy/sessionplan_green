<?php
/**
 * Unit-Tests für den E-Mail-Versand ohne Server (api/_lib/secrets.php,
 * smtp.php, mail.php, mail_templates.php), ausgeführt von
 * tests/api/mail.test.ts:
 *
 *   php tests/api/mail-unit.php
 *
 *  A) Kopfzeilen: RFC 2047, Adressen, Header-Injection
 *  B) quoted-printable, Nachrichtenaufbau, Punkt-Verdopplung
 *  C) Verschlüsselung (AES-256-GCM), Schlüsselwahl per kid, Schlüsseldatei
 *  D) Fehlerzuordnung (Verbindung, TLS, SMTP-Antworten)
 *  E) Datum, Akzentfarbe, Vorlagen
 *  F) Einstellungen: Host/Port/Verschlüsselung, Passwort-Bindung, Umgebung
 *
 * Exit-Code 0 = alles bestanden.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    exit(1);
}

define('SP_API_DIR', dirname(__DIR__, 2) . '/api');
define('SP_WEBROOT', dirname(SP_API_DIR));

// Kind-Prozess für den Schlüsseldatei-Wettlauf: legt secret.key an und gibt die kid aus.
if (($argv[1] ?? '') === '--create-key') {
    require SP_API_DIR . '/_lib/env.php';
    require SP_API_DIR . '/_lib/util.php';
    require SP_API_DIR . '/_lib/db.php';
    require SP_API_DIR . '/_lib/secrets.php';
    $keys = secret_keys(true);
    echo $keys === [] ? 'none' : array_key_first($keys);
    exit(0);
}

require SP_API_DIR . '/_lib/env.php';
require SP_API_DIR . '/_lib/util.php';
require SP_API_DIR . '/_lib/http.php';
require SP_API_DIR . '/_lib/db.php';
require SP_API_DIR . '/_lib/validation.php';
require SP_API_DIR . '/_lib/secrets.php';
require SP_API_DIR . '/_lib/smtp.php';
require SP_API_DIR . '/_lib/mail.php';
require SP_API_DIR . '/_lib/mail_templates.php';

// Wie api/_lib/router.php: jede nicht mit @ unterdrückte PHP-Warnung wird zur Exception.
set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    if (!(error_reporting() & $severity)) {
        return false;
    }
    throw new ErrorException($message, 0, $severity, $file, $line);
});

$pass = 0;
$fail = 0;
function check(string $name, callable $fn): void
{
    global $pass, $fail;
    try {
        $result = $fn();
        if ($result === false) {
            $fail++;
            echo "  FAIL $name\n";
            return;
        }
        $pass++;
        echo "  ok   $name\n";
    } catch (Throwable $e) {
        $fail++;
        echo "  FAIL $name: " . get_class($e) . ': ' . $e->getMessage() . "\n";
    }
}

function same(mixed $expected, mixed $actual, string $what = ''): void
{
    if ($expected !== $actual) {
        throw new RuntimeException(($what !== '' ? $what . ': ' : '') . 'expected ' . var_export($expected, true) . ', got ' . var_export($actual, true));
    }
}

function throws(callable $fn, string $class = InvalidArgumentException::class): void
{
    try {
        $fn();
    } catch (Throwable $e) {
        if ($e instanceof $class) {
            return;
        }
        throw new RuntimeException('expected ' . $class . ', got ' . get_class($e) . ': ' . $e->getMessage());
    }
    throw new RuntimeException('expected ' . $class . ', nothing thrown');
}

/** @return list<string> */
function lines_of(string $data): array
{
    return explode("\r\n", $data);
}

function sp_set_env(string $key, ?string $value): void
{
    if ($value === null) {
        putenv($key);
        unset($_ENV[$key]);
    } else {
        putenv($key . '=' . $value);
    }
}

echo "A) Kopfzeilen\n";

check('RFC 2047: Umlaute werden kodiert und dekodieren verlustfrei, Zeilen ≤ 78', static function (): void {
    $subject = 'Einladung zu Sessionplan – Klausurtagung für Mitwirkende mit sehr langem Betreff, Ümläute ✓ und noch mehr Text 🎉';
    $header = mail_header_text('Subject', $subject);
    foreach (lines_of($header) as $line) {
        if (strlen($line) > 78) {
            throw new RuntimeException('Zeile zu lang (' . strlen($line) . '): ' . $line);
        }
    }
    same($subject, iconv_mime_decode($header, ICONV_MIME_DECODE_CONTINUE_ON_ERROR, 'UTF-8') === 'Subject: ' . $subject ? $subject : null, 'round trip');
});

check('RFC 2047: ASCII mit "=?" wird kodiert, normales ASCII bleibt roh', static function (): void {
    same('Subject: Einladung zu Sessionplan', mail_header_text('Subject', 'Einladung zu Sessionplan'));
    $encoded = mail_header_text('Subject', 'Test =?UTF-8?B?eA==?= Trick');
    same(true, str_starts_with($encoded, 'Subject: =?UTF-8?B?'), 'encoded');
    same('Subject: Test =?UTF-8?B?eA==?= Trick', iconv_mime_decode($encoded, 0, 'UTF-8'));
});

check('Lange ASCII-Betreffs werden an Leerzeichen gefaltet', static function (): void {
    $subject = str_repeat('Wort ', 30) . 'Ende';
    $header = mail_header_text('Subject', $subject);
    foreach (lines_of($header) as $line) {
        same(true, strlen($line) <= 78, 'Zeilenlänge');
    }
    same('Subject: ' . $subject, (string) preg_replace('/\r\n /', ' ', $header));
});

check('Adressen: atext roh, Sonderzeichen als quoted-string, Umlaute als Encoded-Word', static function (): void {
    same('From: Sessionplan <noreply@example.org>', mail_header_address('From', 'noreply@example.org', 'Sessionplan'));
    same('From: noreply@example.org', mail_header_address('From', 'noreply@example.org', ''));
    same('From: "Team \\"Nord\\", Berlin" <a@example.org>', mail_header_address('From', 'a@example.org', 'Team "Nord", Berlin'));
    $encoded = mail_header_address('From', 'noreply@example.org', 'Grüne Fraktion – Sessionplan für alle Mitwirkenden');
    foreach (lines_of($encoded) as $line) {
        same(true, strlen($line) <= 78, 'Zeilenlänge ' . $line);
    }
    same('From: Grüne Fraktion – Sessionplan für alle Mitwirkenden <noreply@example.org>',
        iconv_mime_decode((string) preg_replace('/\r\n /', ' ', $encoded), 0, 'UTF-8'));
});

check('Header-Injection: CR/LF/NUL in Namen, Betreff und Adressen werden abgelehnt', static function (): void {
    throws(static fn () => mail_header_address('To', "a@example.org\r\nBcc: x@example.org"));
    throws(static fn () => mail_header_address('To', 'a@example.org', "Name\r\nBcc: x@example.org"));
    throws(static fn () => mail_header_text('Subject', "Hallo\nBcc: x@example.org"));
    throws(static fn () => mail_header_text('Subject', "Hallo\0"));
    throws(static fn () => mail_header_address('To', 'jürgen@example.org'));
    throws(static fn () => mail_header_address('To', 'a b@example.org'));
});

check('mail_address_ok: nur druckbares ASCII, gültig, ≤ 254', static function (): void {
    same(true, mail_address_ok('a.b+c@example.org'));
    same(false, mail_address_ok('jürgen@example.org'));
    same(false, mail_address_ok('<a@example.org>'));
    same(false, mail_address_ok('a@example.org>'));
    same(false, mail_address_ok(str_repeat('a', 250) . '@example.org'));
    same(false, mail_address_ok(''));
});

echo "B) quoted-printable und Nachrichtenaufbau\n";

check('QP: Zeilen ≤ 76, kein =0A, nur CRLF, kein Leerzeichen am Zeilenende, verlustfrei', static function (): void {
    $text = "Hallo Jürgen,\n\n" . str_repeat('Langer Text ohne Umbruch mit Ümlauten ', 8) . "\nZeile mit Leerzeichen am Ende   \n-- \nEnde\tTab\t\r\nCR\rLF";
    $qp = mail_qp($text);
    same(false, str_contains($qp, '=0A'), '=0A');
    same(0, preg_match('/(?<!\r)\n|\r(?!\n)/', $qp), 'nackte Zeilenenden');
    foreach (lines_of($qp) as $line) {
        same(true, strlen($line) <= 76, 'Zeilenlänge ' . strlen($line));
        same(0, preg_match('/[ \t]$/', $line), 'Leerzeichen am Ende: "' . $line . '"');
    }
    $decoded = quoted_printable_decode($qp);
    same(str_replace(["\r\n", "\r"], "\n", $text), str_replace("\r\n", "\n", $decoded), 'round trip');
});

check('mail_build: Kopfzeilen, beide Teile, Message-ID, keine Zeile > 998', static function (): void {
    $built = mail_build([
        'fromEmail' => 'noreply@example.org', 'fromName' => 'Sessionplan', 'to' => 'neu@example.org',
        'replyTo' => 'team@example.org', 'subject' => 'Einladung zu Sessionplan', 'text' => "Hallo\n.\n.Punkt", 'html' => '<p>Hallo</p>',
        'messageIdDomain' => 'sessionplan.example.org',
    ]);
    $data = $built['data'];
    same(1, preg_match('/^<[0-9a-f]{32}@sessionplan\.example\.org>$/', $built['messageId']), 'Message-ID');
    foreach (['Date: ', 'From: Sessionplan <noreply@example.org>', 'To: neu@example.org', 'Reply-To: team@example.org',
        'Subject: Einladung zu Sessionplan', 'Message-ID: ' . $built['messageId'], 'MIME-Version: 1.0', 'Auto-Submitted: auto-generated',
        'Content-Language: de', 'Content-Type: multipart/alternative; boundary="=_sp_'] as $needle) {
        same(true, str_contains($data, "\r\n" . $needle) || str_starts_with($data, $needle), $needle);
    }
    same(2, substr_count($data, 'Content-Transfer-Encoding: quoted-printable'), 'Teile');
    same(true, str_contains($data, 'Content-Type: text/plain; charset=UTF-8') && str_contains($data, 'Content-Type: text/html; charset=UTF-8'));
    foreach (lines_of($data) as $line) {
        same(true, strlen($line) <= 998, 'Zeilenlänge');
    }
    same(0, preg_match('/(?<!\r)\n/', $data), 'nackte LF');
});

check('mail_build ohne Reply-To und mit ungültigem Message-ID-Host', static function (): void {
    $built = mail_build(['fromEmail' => 'a@example.org', 'fromName' => null, 'to' => 'b@example.org', 'subject' => 'x',
        'text' => 'x', 'html' => 'x', 'messageIdDomain' => 'bad host!']);
    same(false, str_contains($built['data'], 'Reply-To:'));
    same(true, str_ends_with($built['messageId'], '@localhost>'));
});

echo "C) Verschlüsselung\n";

check('secret_encrypt_with/decrypt_with: Rundweg, falscher Schlüssel, falscher Kontext, Manipulation', static function (): void {
    $k1 = secret_key_derive(random_bytes(32));
    $k2 = secret_key_derive('ein anderer Schlüssel mit mindestens 32 Zeichen');
    $enc = secret_encrypt_with('pä$$:w0rd', $k1, SP_SECRET_CONTEXT_SMTP);
    same(1, preg_match('/^v1\.[0-9a-f]{8}\.[A-Za-z0-9_-]+$/', $enc), 'Format');
    same(false, str_contains($enc, 'w0rd'));
    same('pä$$:w0rd', secret_decrypt_with($enc, [secret_kid($k1) => $k1], SP_SECRET_CONTEXT_SMTP));
    same(null, secret_decrypt_with($enc, [secret_kid($k2) => $k2], SP_SECRET_CONTEXT_SMTP), 'falscher Schlüssel');
    same(null, secret_decrypt_with('v1.' . secret_kid($k1) . substr($enc, 11), [secret_kid($k1) => $k2], SP_SECRET_CONTEXT_SMTP), 'kid passt, Schlüssel nicht');
    same(null, secret_decrypt_with($enc, [secret_kid($k1) => $k1], 'sessionplan:other'), 'falscher Kontext');
    $last = substr($enc, -2, 1);
    $tampered = substr($enc, 0, -2) . ($last === 'A' ? 'B' : 'A') . substr($enc, -1);
    same(null, secret_decrypt_with($tampered, [secret_kid($k1) => $k1], SP_SECRET_CONTEXT_SMTP), 'manipuliert');
    same(null, secret_decrypt_with('v1.zzzzzzzz.abc', [secret_kid($k1) => $k1], SP_SECRET_CONTEXT_SMTP), 'kaputtes Format');
    // Zwei Schlüssel: der passende wird per kid gewählt.
    $enc2 = secret_encrypt_with('zweites', $k2, SP_SECRET_CONTEXT_SMTP);
    $keys = [secret_kid($k1) => $k1, secret_kid($k2) => $k2];
    same('pä$$:w0rd', secret_decrypt_with($enc, $keys, SP_SECRET_CONTEXT_SMTP));
    same('zweites', secret_decrypt_with($enc2, $keys, SP_SECRET_CONTEXT_SMTP));
});

$dataDir = sys_get_temp_dir() . '/sp-mail-unit-' . bin2hex(random_bytes(4));
mkdir($dataDir, 0700);
sp_set_env('SP_DATA_DIR', $dataDir);
sp_set_env('SP_SECRET_KEY', null);

check('secret.key: wird erst beim Verschlüsseln angelegt, Modus 0600, Rundweg', static function () use ($dataDir): void {
    same([], secret_keys(), 'ohne Datei keine Schlüssel');
    same(false, is_file($dataDir . '/secret.key'), 'nicht beim Lesen anlegen');
    same(null, secret_decrypt('v1.00000000.abc', SP_SECRET_CONTEXT_SMTP));
    $enc = secret_encrypt('geheim', SP_SECRET_CONTEXT_SMTP);
    same(true, is_string($enc));
    same(true, is_file($dataDir . '/secret.key'));
    same('600', sprintf('%o', fileperms($dataDir . '/secret.key') & 0777), 'Modus');
    same('geheim', secret_decrypt((string) $enc, SP_SECRET_CONTEXT_SMTP));
    same([], glob($dataDir . '/*.tmp') ?: [], 'keine temporären Dateien');
});

check('SP_SECRET_KEY: wird primärer Schlüssel, alter Geheimtext der Datei bleibt lesbar', static function () use ($dataDir): void {
    $old = secret_encrypt('alt', SP_SECRET_CONTEXT_SMTP);
    sp_set_env('SP_SECRET_KEY', str_repeat('k', 40));
    try {
        $new = (string) secret_encrypt('neu', SP_SECRET_CONTEXT_SMTP);
        same(secret_kid(secret_key_derive(str_repeat('k', 40))), substr($new, 3, 8), 'primärer Schlüssel');
        same('alt', secret_decrypt((string) $old, SP_SECRET_CONTEXT_SMTP));
        same('neu', secret_decrypt($new, SP_SECRET_CONTEXT_SMTP));
        // Zu kurz: ignoriert.
        sp_set_env('SP_SECRET_KEY', 'kurz');
        same(null, secret_env_key());
    } finally {
        sp_set_env('SP_SECRET_KEY', null);
    }
    unlink($dataDir . '/secret.key');
    same(null, secret_decrypt((string) $old, SP_SECRET_CONTEXT_SMTP), 'Schlüssel weg = unlesbar');
});

check('secret.key: Mit SP_SECRET_KEY wird keine Datei angelegt', static function () use ($dataDir): void {
    sp_set_env('SP_SECRET_KEY', str_repeat('x', 32));
    try {
        same(true, is_string(secret_encrypt('a', SP_SECRET_CONTEXT_SMTP)));
        same(false, is_file($dataDir . '/secret.key'));
    } finally {
        sp_set_env('SP_SECRET_KEY', null);
    }
});

check('secret.key: Wettlauf zweier Prozesse erzeugt genau einen Schlüssel', static function () use ($dataDir): void {
    $raceDir = $dataDir . '/race';
    mkdir($raceDir, 0700);
    $env = getenv();
    $env['SP_DATA_DIR'] = $raceDir;
    unset($env['SP_SECRET_KEY']);
    $procs = [];
    for ($i = 0; $i < 4; $i++) {
        $procs[] = proc_open([PHP_BINARY, __FILE__, '--create-key'], [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, null, $env);
        $procs[$i] = [$procs[$i], $pipes];
    }
    $kids = [];
    foreach ($procs as [$proc, $pipes]) {
        $kids[] = stream_get_contents($pipes[1]);
        fclose($pipes[1]);
        fclose($pipes[2]);
        proc_close($proc);
    }
    same(1, count(array_unique($kids)), 'kids ' . implode(',', $kids));
    same(true, $kids[0] !== 'none' && strlen($kids[0]) === 8);
    same('600', sprintf('%o', fileperms($raceDir . '/secret.key') & 0777));
    same([], glob($raceDir . '/*.tmp') ?: []);
});

check('Kein beschreibbares Datenverzeichnis: secret_encrypt liefert null (nie Klartext)', static function () use ($dataDir): void {
    if (function_exists('posix_geteuid') && posix_geteuid() === 0) {
        // root darf trotz 0500 schreiben – stattdessen eine Datei als „Verzeichnis“.
        file_put_contents($dataDir . '/blocked', 'x');
        sp_set_env('SP_DATA_DIR', $dataDir . '/blocked/sub');
    } else {
        mkdir($dataDir . '/ro', 0500);
        sp_set_env('SP_DATA_DIR', $dataDir . '/ro');
    }
    try {
        same(null, secret_encrypt('x', SP_SECRET_CONTEXT_SMTP));
        same(false, secret_storage_possible());
    } finally {
        sp_set_env('SP_DATA_DIR', $dataDir);
    }
});

echo "D) Fehlerzuordnung\n";

check('smtp_map_connect_error: OpenSSL- und Netzwerkmeldungen', static function (): void {
    $cases = [
        ['stream_socket_client(): SSL operation failed with code 1. OpenSSL Error messages: error:0A000086:SSL routines::certificate verify failed', 0, 'tls_certificate'],
        ["Peer certificate CN=`mail.example.invalid' did not match expected CN=`localhost'", 0, 'tls_certificate'],
        ['error:0A00010B:SSL routines::wrong version number', 0, 'tls_mismatch'],
        ['error:0A0000C6:SSL routines::packet length too long', 0, 'tls_mismatch'],
        ['php_network_getaddresses: getaddrinfo for x.invalid failed: Name or service not known', 0, 'dns'],
        ['Connection refused', 111, 'refused'],
        ['', 111, 'refused'],
        ['Connection timed out', 110, 'timeout'],
        ['Network is unreachable', 101, 'unreachable'],
        ['No route to host', 113, 'unreachable'],
    ];
    foreach ($cases as [$detail, $errno, $reason]) {
        $e = smtp_map_connect_error($detail, $errno, 'smtp.example.org', 587);
        same($reason, $e->reason, $detail);
        same(false, str_contains($e->getMessage(), 'OpenSSL'), 'keine Rohmeldung');
    }
    same('Der Mailserver „x.invalid“ wurde nicht gefunden (DNS).', smtp_map_connect_error('getaddrinfo failed', 0, 'x.invalid', 25)->getMessage());
    $handshake = smtp_map_connect_error('error:0A000102:SSL routines::unsupported protocol', 0, 'smtp.example.org', 465, 'tls');
    same(['tls', 'protocol'], [$handshake->stage, $handshake->reason], 'sonstiger TLS-Fehler');
    same('refused', smtp_map_connect_error('Connection refused', 111, 'smtp.example.org', 465, 'tls')->reason);
});

check('smtp_reply_error: SMTP-Codes je Stufe', static function (): void {
    same('auth_failed', smtp_reply_error('auth', 535, '5.7.8 bad credentials')->reason);
    same(true, str_contains(smtp_reply_error('auth', 534, 'x')->getMessage(), 'App-Passwort'));
    same('sender_rejected', smtp_reply_error('mail_from', 553, 'x')->reason);
    same('sender_rejected', smtp_reply_error('mail_from', 530, 'x')->reason);
    same('recipient_rejected', smtp_reply_error('rcpt_to', 550, 'User unknown')->reason);
    same('message_rejected', smtp_reply_error('data_end', 554, 'spam')->reason);
    $temp = smtp_reply_error('rcpt_to', 451, 'try later');
    same('temporary', $temp->reason);
    same(451, $temp->smtpCode);
    same(true, str_contains($temp->getMessage(), 'vorübergehender Fehler') && str_contains($temp->getMessage(), 'Antwort: 451 try later'));
    // Steuerzeichen und kaputtes UTF-8 aus Serverantworten werden bereinigt.
    same(true, mb_check_encoding(smtp_reply_error('rcpt_to', 550, "a\x1b[31m\xff\xfe")->getMessage(), 'UTF-8'));
});

check('SmtpClient: Umlaut-Empfänger werden vor dem Verbinden abgelehnt', static function (): void {
    $client = new SmtpClient(['host' => '127.0.0.1', 'port' => 1, 'encryption' => 'none', 'username' => '', 'password' => '',
        'heloName' => 'localhost', 'cafile' => null, 'connectTimeout' => 1, 'readTimeout' => 1, 'totalTimeout' => 1]);
    try {
        $client->send('a@example.org', ['jürgen@example.org'], "x\r\n");
        throw new RuntimeException('kein Fehler');
    } catch (SmtpError $e) {
        same('invalid_recipient', $e->reason);
        same([], $client->transcript, 'keine Verbindung');
    }
});

echo "E) Datum, Farben, Vorlagen\n";

check('mail_format_datetime_de: deutsche Namen, Sommer-/Winterzeit Europe/Berlin', static function (): void {
    same('Mittwoch, 30. Dezember 2026, 14:05 Uhr', mail_format_datetime_de('2026-12-30T13:05:00Z', 'Europe/Berlin'));
    same('Sonntag, 29. März 2026, 01:59 Uhr', mail_format_datetime_de('2026-03-29T00:59:00Z', 'Europe/Berlin'));
    same('Sonntag, 29. März 2026, 03:00 Uhr', mail_format_datetime_de('2026-03-29T01:00:00Z', 'Europe/Berlin'));
    same('Sonntag, 25. Oktober 2026, 02:30 Uhr', mail_format_datetime_de('2026-10-25T01:30:00Z', 'Europe/Berlin'));
    sp_set_env('SP_TIMEZONE', 'Mars/Olympus');
    try {
        same('Europe/Berlin', sp_timezone());
    } finally {
        sp_set_env('SP_TIMEZONE', null);
    }
});

check('mail_accent_colors: Standardblau, Kontrastwahl, ungültige Werte', static function (): void {
    same(['bg' => '#2563eb', 'fg' => '#ffffff'], mail_accent_colors(null));
    same(['bg' => '#fde047', 'fg' => '#111827'], mail_accent_colors('#FDE047'));
    same(['bg' => '#14532d', 'fg' => '#ffffff'], mail_accent_colors('#14532d'));
    same('#2563eb', mail_accent_colors('red')['bg']);
});

check('Vorlagen: Einladung escaped HTML, enthält Link, Gültigkeit und Adresse', static function (): void {
    sp_set_env('SP_PUBLIC_URL', 'https://plan.example.org');
    try {
        $tpl = mail_template_invite(['appName' => 'Plan <b>&</b>', 'accent' => null, 'inviterName' => 'Ada "Admin"',
            'url' => 'https://plan.example.org/register?invite=abc', 'expiresAt' => '2026-12-30T13:05:00Z', 'email' => 'neu@example.org', 'role' => 'admin']);
        same('Einladung zu Plan <b>&</b>', $tpl['subject']);
        same(true, str_contains($tpl['text'], "https://plan.example.org/register?invite=abc\n"));
        same(true, str_contains($tpl['text'], 'Mittwoch, 30. Dezember 2026, 14:05 Uhr'));
        same(true, str_contains($tpl['text'], 'Du erhältst Admin-Rechte.'));
        same(true, str_contains($tpl['text'], "\n-- \nPlan <b>&</b> · https://plan.example.org\n"));
        same(false, str_contains($tpl['html'], '<b>&</b>'), 'HTML escaped');
        same(true, str_contains($tpl['html'], 'Plan &lt;b&gt;&amp;&lt;/b&gt;'));
        same(true, str_contains($tpl['html'], 'href="https://plan.example.org/register?invite=abc"'));
        same(true, str_contains($tpl['html'], 'Konto anlegen'));
        $reset = mail_template_reset(['appName' => 'Plan', 'accent' => '#14532d', 'name' => 'Uli', 'adminName' => 'Ada',
            'url' => 'https://plan.example.org/reset/abc', 'expiresAt' => '2026-12-30T13:05:00Z']);
        same('Neues Passwort für Plan', $reset['subject']);
        same(true, str_contains($reset['text'], 'Hallo Uli,') && str_contains($reset['html'], 'Neues Passwort festlegen'));
        $test = mail_template_test(['appName' => 'Plan', 'accent' => null, 'host' => 'smtp.example.org', 'port' => 587,
            'encryption' => 'starttls', 'adminName' => null, 'at' => '2026-12-30T13:05:00Z']);
        same(true, str_contains($test['text'], 'smtp.example.org:587 (STARTTLS)') && str_contains($test['text'], 'Kommandozeile'));
    } finally {
        sp_set_env('SP_PUBLIC_URL', null);
    }
});

echo "F) Einstellungen\n";

/** @return array<string,mixed> */
function stored_settings(array $overrides = []): array
{
    return $overrides + [
        'enabled' => true, 'host' => 'smtp.example.org', 'port' => 587, 'encryption' => 'starttls', 'username' => 'u@example.org',
        'passwordEnc' => 'v1.00000000.xyz', 'fromAddress' => 'noreply@example.org', 'fromName' => '', 'replyTo' => null,
        'updatedAt' => null, 'updatedBy' => null, 'saved' => true,
    ];
}

function patch(array $values): stdClass
{
    return (object) $values;
}

check('smtp_normalize_host: Namen, IPs, keine URLs/Ports/Link-lokal', static function (): void {
    same('smtp.example.org', smtp_normalize_host(' SMTP.Example.org '));
    same('127.0.0.1', smtp_normalize_host('127.0.0.1'));
    same('::1', smtp_normalize_host('::1'));
    same('localhost', smtp_normalize_host('localhost'));
    foreach (['https://smtp.example.org', 'smtp.example.org:587', 'smtp.example.org/x', 'smtp example', "a\nb", '169.254.169.254',
        'fe80::1', '[::1]', '-bad.example.org', '1.2.3', '', 'ü.example.org'] as $bad) {
        same(null, smtp_normalize_host($bad), $bad);
    }
});

check('PUT-Validierung: Felder und Querprüfungen', static function (): void {
    $errors = [];
    smtp_settings_apply_patch(stored_settings(), patch(['port' => '587', 'encryption' => 'ssl', 'enabled' => 'yes',
        'fromAddress' => 'jürgen@example.org', 'replyTo' => 'kein', 'fromName' => "a\nb", 'host' => 'http://x', 'password' => str_repeat('p', 513)]), $errors);
    foreach (['smtp.port', 'smtp.encryption', 'smtp.enabled', 'smtp.fromAddress', 'smtp.replyTo', 'smtp.fromName', 'smtp.host', 'smtp.password'] as $key) {
        same(true, isset($errors[$key]), $key);
    }
    $errors = [];
    smtp_settings_apply_patch(stored_settings(['enabled' => false, 'host' => '', 'fromAddress' => '']), patch(['enabled' => true]), $errors);
    same(['smtp.enabled' => 'Zum Aktivieren brauchst du Server und Absenderadresse.'], $errors);
    $errors = [];
    smtp_settings_apply_patch(stored_settings(), patch(['encryption' => 'none']), $errors);
    same(true, isset($errors['smtp.encryption']), 'keine Anmeldung ohne TLS');
    $errors = [];
    [$next] = smtp_settings_apply_patch(stored_settings(), patch(['encryption' => 'none', 'host' => '127.0.0.1', 'port' => 25]), $errors);
    same([], $errors, 'lokal erlaubt');
    same('none', $next['encryption']);
    $errors = [];
    [$next] = smtp_settings_apply_patch(stored_settings(), patch(['replyTo' => '', 'fromName' => '  Team  ', 'password' => "a\0b"]), $errors);
    same(['smtp.password'], array_keys($errors), 'NUL im Passwort');
});

check('Passwort-Bindung: Server/Port/Verschlüsselung/Benutzername ohne Passwort löschen es', static function (): void {
    $cases = [
        [['host' => 'evil.example.org'], ['clear']],
        [['port' => 2525], ['clear']],
        [['encryption' => 'tls'], ['clear']],
        [['username' => 'other@example.org'], ['clear']],
        [['host' => 'evil.example.org', 'password' => 'neu'], ['set', 'neu']],
        [['host' => 'smtp.example.org'], null],
        [['fromName' => 'Team', 'enabled' => false, 'replyTo' => 'r@example.org'], null],
        [['password' => null], ['clear']],
        [['password' => ''], ['clear']],
        [['password' => 'x'], ['set', 'x']],
    ];
    foreach ($cases as [$values, $expected]) {
        $errors = [];
        [, $action] = smtp_settings_apply_patch(stored_settings(), patch($values), $errors);
        same([], $errors, json_encode($values));
        same($expected, $action, json_encode($values));
    }
    // Ohne gespeichertes Passwort gibt es nichts zu löschen.
    $errors = [];
    [, $action] = smtp_settings_apply_patch(stored_settings(['passwordEnc' => null]), patch(['host' => 'other.example.org']), $errors);
    same(null, $action);
});

check('Umgebung: SP_SMTP_* mit Standardwerten und Fehlern', static function (): void {
    $vars = ['SP_SMTP_HOST', 'SP_SMTP_PORT', 'SP_SMTP_ENCRYPTION', 'SP_SMTP_USERNAME', 'SP_SMTP_PASSWORD', 'SP_SMTP_PASSWORD_FILE',
        'SP_SMTP_FROM', 'SP_SMTP_FROM_NAME', 'SP_SMTP_REPLY_TO'];
    $set = static function (array $values) use ($vars): void {
        foreach ($vars as $var) {
            sp_set_env($var, $values[$var] ?? null);
        }
    };
    try {
        $set([]);
        same(null, smtp_env_config());
        $set(['SP_SMTP_HOST' => 'smtp.example.org', 'SP_SMTP_FROM' => 'noreply@example.org']);
        $env = smtp_env_config();
        same([], $env['errors']);
        same(['starttls', 587], [$env['settings']['encryption'], $env['settings']['port']]);
        $set(['SP_SMTP_HOST' => 'smtp.example.org', 'SP_SMTP_PORT' => '465', 'SP_SMTP_FROM' => 'noreply@example.org']);
        same('tls', smtp_env_config()['settings']['encryption']);
        $set(['SP_SMTP_HOST' => 'smtp.example.org', 'SP_SMTP_ENCRYPTION' => 'tls', 'SP_SMTP_FROM' => 'noreply@example.org']);
        same(465, smtp_env_config()['settings']['port']);
        $file = tempnam(sys_get_temp_dir(), 'smtp-pw');
        file_put_contents($file, "aus-datei\n");
        $set(['SP_SMTP_HOST' => 'smtp.example.org', 'SP_SMTP_USERNAME' => 'u', 'SP_SMTP_PASSWORD_FILE' => $file, 'SP_SMTP_FROM' => 'noreply@example.org']);
        same('aus-datei', smtp_env_config()['password']);
        unlink($file);
        $set(['SP_SMTP_HOST' => 'https://smtp.example.org', 'SP_SMTP_PORT' => 'abc', 'SP_SMTP_ENCRYPTION' => 'ssl', 'SP_SMTP_FROM' => 'jürgen@x.org']);
        $errors = implode(' ', smtp_env_config()['errors']);
        foreach (['SP_SMTP_HOST', 'SP_SMTP_PORT', 'SP_SMTP_ENCRYPTION', 'SP_SMTP_FROM'] as $var) {
            same(true, str_contains($errors, $var), $var);
        }
        $set(['SP_SMTP_HOST' => 'smtp.example.org', 'SP_SMTP_ENCRYPTION' => 'none', 'SP_SMTP_USERNAME' => 'u', 'SP_SMTP_FROM' => 'a@example.org']);
        same(1, count(smtp_env_config()['errors']), 'keine Anmeldung ohne TLS');
    } finally {
        $set([]);
    }
});

check('Konfiguration: Zeitlimit, Tageslimit, Mail-Schalter', static function (): void {
    same(30, sp_smtp_timeout());
    sp_set_env('SP_SMTP_TIMEOUT', '3');
    same(3, sp_smtp_timeout());
    sp_set_env('SP_SMTP_TIMEOUT', '999');
    same(30, sp_smtp_timeout());
    sp_set_env('SP_SMTP_TIMEOUT', null);
    same(200, sp_mail_daily_limit());
    sp_set_env('SP_MAIL_DAILY_LIMIT', '0');
    same(0, sp_mail_daily_limit());
    sp_set_env('SP_MAIL_DAILY_LIMIT', null);
    same(true, sp_mail_enabled());
    sp_set_env('SP_MAIL_ENABLED', '0');
    same(false, sp_mail_enabled());
    sp_set_env('SP_MAIL_ENABLED', null);
});

check('Links und Namen: sp_app_url wie registerPath/resetPath, EHLO-Name, Message-ID-Domain', static function (): void {
    sp_set_env('SP_PUBLIC_URL', 'https://plan.example.org/');
    try {
        same('https://plan.example.org/register?invite=abc', sp_app_url('/register?invite=abc'));
        same('plan.example.org', mail_helo_name());
        same('plan.example.org', mail_message_id_domain('noreply@other.org'));
        sp_set_env('SP_PUBLIC_URL', 'http://127.0.0.1:8080');
        same('[127.0.0.1]', mail_helo_name());
    } finally {
        sp_set_env('SP_PUBLIC_URL', null);
    }
    same(null, sp_app_url('/reset/x'));
    same('other.org', mail_message_id_domain('noreply@other.org'));
});

// Aufräumen
$it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dataDir, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST);
foreach ($it as $file) {
    @chmod($file->getPathname(), 0700);
    $file->isDir() ? @rmdir($file->getPathname()) : @unlink($file->getPathname());
}
@rmdir($dataDir);

echo "\n$pass passed, $fail failed\n";
exit($fail === 0 ? 0 : 1);
