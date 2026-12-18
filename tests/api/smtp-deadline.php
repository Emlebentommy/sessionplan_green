<?php
/**
 * Läuft SmtpClient::send() gegen einen Testserver und gibt das Ergebnis als
 * JSON aus (für tests/api/mail.test.ts, „wall-clock deadline“):
 *
 *   php tests/api/smtp-deadline.php <port> <encryption> <totalTimeout> <readTimeout> [<Nachrichtengröße in Byte>]
 *
 * Ausgabe: {"ok": bool, "stage", "reason", "elapsed", "bytes"}.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli' || $argc < 5) {
    exit(2);
}

require dirname(__DIR__, 2) . '/api/_lib/smtp.php';

// Wie api/_lib/router.php: jede nicht mit @ unterdrückte PHP-Warnung wird zur Exception.
set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    if (!(error_reporting() & $severity)) {
        return false;
    }
    throw new ErrorException($message, 0, $severity, $file, $line);
});

$size = (int) ($argv[5] ?? 0);
$body = "Subject: Frist\r\n\r\n";
$row = str_repeat('0123456789', 7) . "\r\n";
while (strlen($body) < $size) {
    $body .= $row;
}
$client = new SmtpClient([
    'host' => '127.0.0.1',
    'port' => (int) $argv[1],
    'encryption' => $argv[2],
    'username' => '',
    'password' => '',
    'heloName' => 'localhost',
    'cafile' => null,
    'connectTimeout' => 10,
    'readTimeout' => (int) $argv[4],
    'totalTimeout' => (int) $argv[3],
]);
$start = microtime(true);
$out = ['ok' => true, 'stage' => null, 'reason' => null, 'bytes' => strlen($body)];
try {
    $client->send('absender@example.org', ['empfaenger@example.org'], $body);
} catch (SmtpError $e) {
    $out = ['ok' => false, 'stage' => $e->stage, 'reason' => $e->reason, 'bytes' => strlen($body)];
}
$out['elapsed'] = round(microtime(true) - $start, 3);
echo json_encode($out), "\n";
