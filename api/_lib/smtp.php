<?php
/**
 * Minimaler SMTP-Client (RFC 5321) ohne Abhängigkeiten außer ext-openssl.
 *
 * - Verschlüsselung: "starttls" (Port 587, nie Rückfall auf Klartext),
 *   "tls" (implizit, Port 465) oder "none" (nur ohne Anmeldung bzw. lokal).
 * - Zertifikate werden immer geprüft (verify_peer, verify_peer_name). Eigene
 *   CAs bzw. selbst signierte Zertifikate über SP_SMTP_CA_FILE.
 * - AUTH PLAIN oder LOGIN, nur über TLS (außer bei localhost).
 * - Feste Gesamtfrist (Wanduhr) für Verbindung, TLS-Handshake, Antworten und
 *   Daten: Gelesen und geschrieben wird nicht blockierend (stream_select), die
 *   Frist wird nach jedem Stück geprüft – ein Server, der Byte für Byte
 *   tröpfelt, hält einen PHP-Prozess so nicht länger als die Frist fest.
 * - Antworten, die kein SMTP sind, werden nie wiedergegeben (sonst ließe
 *   sich das Testmail-Formular als Banner-Leser für interne Dienste nutzen).
 * - Fehler als SmtpError mit Stufe, Grund (stabiler Code) und deutscher
 *   Meldung für Admins. Zugangsdaten erscheinen nie im Protokoll.
 */

declare(strict_types=1);

final class SmtpError extends RuntimeException
{
    /**
     * @param string $stage  connect|tls|greeting|ehlo|starttls|auth|mail_from|rcpt_to|data|data_end|write|config
     * @param string $reason stabiler Fehlercode (MailErrorCode in docs/API.md)
     */
    public function __construct(
        public readonly string $stage,
        public readonly string $reason,
        string $message,
        public readonly ?int $smtpCode = null,
    ) {
        parent::__construct($message);
    }
}

/** Host ist die lokale Maschine (Klartext-Anmeldung dort erlaubt)? */
function smtp_host_is_loopback(string $host): bool
{
    return in_array(strtolower($host), ['localhost', '127.0.0.1', '::1'], true);
}

/** Entfernt Steuerzeichen und ungültiges UTF-8 aus Text vom Mailserver. */
function smtp_clean_text(string $text, int $max = 200): string
{
    $text = mb_scrub($text, 'UTF-8');
    $text = (string) preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $text);
    return mb_strimwidth(trim($text), 0, $max, '…', 'UTF-8');
}

/**
 * Ordnet eine Verbindungs- bzw. TLS-Fehlermeldung (PHP-Warnung, OpenSSL,
 * errno) einem Fehlercode mit deutscher Meldung zu. Reine Funktion.
 */
function smtp_map_connect_error(string $detail, int $errno, string $host, int $port, string $stage = 'connect'): SmtpError
{
    $d = strtolower($detail);
    $hostPort = $host . ':' . $port;
    if (str_contains($d, 'certificate verify failed') || str_contains($d, 'peer certificate cn')
        || str_contains($d, 'did not match expected') || str_contains($d, 'certificate has expired')
        || str_contains($d, 'self signed') || str_contains($d, 'self-signed') || str_contains($d, 'unable to get local issuer')) {
        return new SmtpError('tls', 'tls_certificate', 'Das TLS-Zertifikat von ' . $host
            . ' ist ungültig oder passt nicht zum Hostnamen. Bei einer eigenen Zertifizierungsstelle SP_SMTP_CA_FILE setzen.');
    }
    if (str_contains($d, 'wrong version number') || str_contains($d, 'unknown protocol')
        || str_contains($d, 'packet length too long') || str_contains($d, 'record layer failure')
        || str_contains($d, 'http request') || str_contains($d, 'record_layer')) {
        return new SmtpError('tls', 'tls_mismatch', 'Port ' . $port
            . ' spricht kein direktes SSL/TLS. Für Port 587 „STARTTLS“ wählen, für 465 „SSL/TLS“.');
    }
    if (str_contains($d, 'getaddrinfo') || str_contains($d, 'name or service not known')
        || str_contains($d, 'no address associated') || str_contains($d, 'temporary failure in name resolution')
        || str_contains($d, 'nodename nor servname')) {
        return new SmtpError('connect', 'dns', 'Der Mailserver „' . $host . '“ wurde nicht gefunden (DNS).');
    }
    if ($errno === 111 || str_contains($d, 'refused')) {
        return new SmtpError('connect', 'refused', 'Verbindung zu ' . $hostPort . ' abgelehnt. Stimmen Host und Port?');
    }
    if ($errno === 101 || $errno === 113 || str_contains($d, 'network is unreachable') || str_contains($d, 'no route to host')) {
        return new SmtpError('connect', 'unreachable', 'Keine Verbindung zu ' . $hostPort
            . ' (Netz nicht erreichbar). Häufige Ursache: Der Hosting-Anbieter sperrt ausgehende Mail-Ports (25/465/587).');
    }
    if ($errno === 110 || str_contains($d, 'timed out') || str_contains($d, 'timeout')) {
        return new SmtpError($stage === 'tls' ? 'tls' : 'connect', 'timeout', 'Keine Verbindung zu ' . $hostPort
            . ' (Zeitüberschreitung). Häufige Ursache: Der Hosting-Anbieter sperrt ausgehende Mail-Ports (25/465/587).');
    }
    if ($stage === 'tls') {
        // Sonstige Handshake-Fehler (z. B. nur veraltete TLS-Versionen beim Server).
        return new SmtpError('tls', 'protocol', 'Die verschlüsselte Verbindung zu ' . $hostPort
            . ' ist fehlgeschlagen (TLS-Handshake). Stimmen Verschlüsselung und Port? Unterstützt werden TLS 1.2 und 1.3.');
    }
    return new SmtpError('connect', 'connection_lost', 'Keine Verbindung zu ' . $hostPort . '.');
}

final class SmtpClient
{
    /** @var resource|null */
    private $socket = null;
    /** @var list<string> bereinigtes Protokoll ("C: …", "S: …", "… TLS aktiv") ohne Zugangsdaten */
    public array $transcript = [];
    /** @var array<string,string> EHLO-Fähigkeiten (Schlüsselwort groß => Parameter) */
    private array $caps = [];
    private float $deadline = 0.0;
    private bool $secure = false;
    /** Empfangene, noch nicht verarbeitete Bytes (nicht blockierendes Lesen). */
    private string $buffer = '';

    /**
     * @param array{host: string, port: int, encryption: string, username: string, password: string,
     *              heloName: string, cafile: ?string, connectTimeout: int, readTimeout: int, totalTimeout: int} $c
     */
    public function __construct(private readonly array $c)
    {
    }

    /**
     * Sendet $data (fertige Nachricht mit CRLF) an alle Empfänger. Liefert die
     * (bereinigte) Antwort des Servers auf das Nachrichtenende.
     *
     * @param list<string> $recipients
     */
    public function send(string $envelopeFrom, array $recipients, string $data): string
    {
        foreach ([$envelopeFrom, ...$recipients] as $address) {
            if (!smtp_envelope_address_ok($address)) {
                throw new SmtpError('mail_from', 'invalid_recipient',
                    'An diese Adresse kann nicht gesendet werden (Sonderzeichen werden nicht unterstützt).');
            }
        }
        $this->deadline = microtime(true) + max(1, $this->c['totalTimeout']);
        $this->buffer = '';
        try {
            $this->connect();
            $this->expect('greeting', [220]);
            $this->ehlo();
            if ($this->c['encryption'] === 'starttls') {
                if (!isset($this->caps['STARTTLS'])) {
                    throw new SmtpError('starttls', 'starttls_unsupported',
                        'Der Mailserver bietet kein STARTTLS an. Bitte „SSL/TLS“ (meist Port 465) wählen oder den Port prüfen.');
                }
                $this->command('STARTTLS', 'starttls', [220]);
                $this->enableTls();
                $this->ehlo();
            }
            if ($this->c['username'] !== '') {
                $this->auth();
            }
            $this->command('MAIL FROM:<' . $envelopeFrom . '>', 'mail_from', [250]);
            foreach ($recipients as $rcpt) {
                $this->command('RCPT TO:<' . $rcpt . '>', 'rcpt_to', [250, 251]);
            }
            $this->command('DATA', 'data', [354]);
            $normalized = (string) preg_replace('/\r\n|\r|\n/', "\r\n", $data);
            $stuffed = (string) preg_replace('/^\./m', '..', $normalized);
            if (!str_ends_with($stuffed, "\r\n")) {
                $stuffed .= "\r\n";
            }
            $this->write($stuffed . ".\r\n", '[Nachricht, ' . strlen($data) . ' Byte]');
            $reply = $this->expect('data_end', [250]);
            try {
                $this->command('QUIT', 'quit', [221]);
            } catch (SmtpError) {
                // Die Nachricht ist bereits angenommen.
            }
            return $reply;
        } finally {
            if (is_resource($this->socket)) {
                @fclose($this->socket);
            }
            $this->socket = null;
        }
    }

    /** @return resource */
    private function context()
    {
        $ssl = [
            'verify_peer' => true,
            'verify_peer_name' => true,
            'allow_self_signed' => false,
            'peer_name' => $this->c['host'],
            'SNI_enabled' => true,
            'disable_compression' => true,
            'crypto_method' => STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT,
        ];
        if ($this->c['cafile'] !== null && $this->c['cafile'] !== '') {
            $ssl['cafile'] = $this->c['cafile'];
        }
        return stream_context_create(['ssl' => $ssl]);
    }

    private function remaining(): float
    {
        return $this->deadline - microtime(true);
    }

    private function connect(): void
    {
        $host = $this->c['host'];
        $port = $this->c['port'];
        $target = (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false ? '[' . $host . ']' : $host) . ':' . $port;
        $scheme = $this->c['encryption'] === 'tls' ? 'tls://' : 'tcp://';
        $this->transcript[] = '… Verbindung zu ' . $scheme . $target;
        $timeout = max(1.0, min((float) $this->c['connectTimeout'], $this->remaining()));
        $errno = 0;
        $errstr = '';
        $warnings = [];
        set_error_handler(static function (int $no, string $msg) use (&$warnings): bool {
            $warnings[] = $msg;
            return true;
        });
        try {
            $socket = stream_socket_client($scheme . $target, $errno, $errstr, $timeout, STREAM_CLIENT_CONNECT, $this->context());
        } finally {
            restore_error_handler();
        }
        if ($socket === false) {
            $detail = trim($errstr . ' ' . implode(' ', $warnings));
            throw smtp_map_connect_error($detail, (int) $errno, $host, $port, $this->c['encryption'] === 'tls' && $errno === 0 ? 'tls' : 'connect');
        }
        // Ab hier nicht blockierend: Jede Wartezeit begrenzt stream_select() auf
        // die Restfrist (blockierendes fgets/fwrite warten je Stück neu).
        stream_set_blocking($socket, false);
        $this->socket = $socket;
        $this->secure = $this->c['encryption'] === 'tls';
        if ($this->secure) {
            $this->transcript[] = '… TLS aktiv';
        }
    }

    private function enableTls(): void
    {
        if ($this->buffer !== '') {
            // Daten nach „220“ auf STARTTLS kämen unverschlüsselt herein und
            // würden sonst als Antworten der TLS-Sitzung gelesen (Befehlseinschleusung).
            throw new SmtpError('starttls', 'protocol', 'Ungültige Antwort des Mailservers (Daten vor dem TLS-Handshake).');
        }
        $warnings = [];
        set_error_handler(static function (int $no, string $msg) use (&$warnings): bool {
            $warnings[] = $msg;
            return true;
        });
        try {
            // Nicht blockierend: 0 = Handshake braucht weitere Daten. Gewartet
            // wird in kurzen Schritten bis zur Restfrist (ob gelesen oder
            // geschrieben werden muss, verrät PHP nicht).
            while (($ok = stream_socket_enable_crypto($this->socket, true, STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT)) === 0) {
                if ($this->remaining() <= 0) {
                    throw new SmtpError('tls', 'timeout', 'Der TLS-Handshake mit dem Mailserver dauert zu lange (Zeitlimit erreicht).');
                }
                $read = [$this->socket];
                $write = null;
                $except = null;
                @stream_select($read, $write, $except, 0, (int) max(1000, min(100000, $this->remaining() * 1e6)));
            }
        } finally {
            restore_error_handler();
        }
        if ($ok !== true) {
            throw smtp_map_connect_error(implode(' ', $warnings) ?: 'TLS handshake failed', 0, $this->c['host'], $this->c['port'], 'tls');
        }
        $this->secure = true;
        $this->transcript[] = '… TLS aktiv';
    }

    private function ehlo(): void
    {
        try {
            $lines = $this->command('EHLO ' . $this->c['heloName'], 'ehlo', [250]);
        } catch (SmtpError $e) {
            // Sehr alte Server kennen nur HELO – dann ohne Erweiterungen
            // (also nur ohne STARTTLS und ohne Anmeldung möglich).
            if (!in_array($e->smtpCode, [500, 502], true)) {
                throw $e;
            }
            $this->command('HELO ' . $this->c['heloName'], 'ehlo', [250]);
            $this->caps = [];
            return;
        }
        $this->caps = [];
        foreach (array_slice($lines, 1) as $line) {
            $parts = preg_split('/[ =]/', strtoupper(trim($line)), 2) ?: [''];
            $this->caps[$parts[0]] = trim($parts[1] ?? '');
        }
    }

    private function auth(): void
    {
        if (!$this->secure && !smtp_host_is_loopback($this->c['host'])) {
            throw new SmtpError('auth', 'auth_plaintext',
                'Ohne Verschlüsselung ist keine Anmeldung möglich – bitte STARTTLS oder SSL/TLS wählen.');
        }
        $methods = preg_split('/\s+/', $this->caps['AUTH'] ?? '', -1, PREG_SPLIT_NO_EMPTY) ?: [];
        $user = $this->c['username'];
        $pass = $this->c['password'];
        if (in_array('PLAIN', $methods, true)) {
            $this->command('AUTH PLAIN ' . base64_encode("\0" . $user . "\0" . $pass), 'auth', [235], 'AUTH PLAIN ***');
        } elseif (in_array('LOGIN', $methods, true)) {
            $this->command('AUTH LOGIN', 'auth', [334]);
            $this->command(base64_encode($user), 'auth', [334], '***');
            $this->command(base64_encode($pass), 'auth', [235], '***');
        } elseif ($methods !== []) {
            throw new SmtpError('auth', 'auth_unsupported', 'Der Mailserver bietet nur Anmeldeverfahren an, die Sessionplan nicht unterstützt ('
                . smtp_clean_text(implode(' ', $methods), 100) . '). Unterstützt werden PLAIN und LOGIN.');
        } else {
            throw new SmtpError('auth', 'auth_unsupported',
                'Der Mailserver bietet keine Anmeldung an. Benutzername leer lassen oder die Verschlüsselung prüfen.');
        }
    }

    /**
     * @param list<int> $expect
     * @return list<string> Textteile der Antwortzeilen
     */
    private function command(string $line, string $stage, array $expect, ?string $logAs = null): array
    {
        $this->write($line . "\r\n", $logAs ?? $line);
        return $this->expectLines($stage, $expect);
    }

    private function write(string $data, string $logAs): void
    {
        $this->transcript[] = 'C: ' . $logAs;
        $remaining = $data;
        $lastProgress = microtime(true);
        while ($remaining !== '') {
            $this->checkDeadline('write');
            $n = @fwrite($this->socket, $remaining);
            if ($n === false) {
                throw new SmtpError('write', 'connection_lost', 'Die Verbindung zum Mailserver wurde unterbrochen.');
            }
            if ($n > 0) {
                $remaining = substr($remaining, $n);
                $lastProgress = microtime(true);
                continue;
            }
            // Puffer voll: warten, bis wieder geschrieben werden kann – höchstens
            // bis zur Restfrist bzw. readTimeout ohne Fortschritt.
            $wait = $this->waitTime($lastProgress);
            if ($wait <= 0) {
                throw new SmtpError('write', 'timeout', 'Der Mailserver nimmt keine Daten mehr an (Zeitlimit erreicht).');
            }
            $read = null;
            $writable = [$this->socket];
            $except = null;
            if (@stream_select($read, $writable, $except, (int) floor($wait), (int) (($wait - floor($wait)) * 1e6)) === false) {
                throw new SmtpError('write', 'connection_lost', 'Die Verbindung zum Mailserver wurde unterbrochen.');
            }
        }
    }

    /** Sekunden, die höchstens noch gewartet werden darf: Restfrist und readTimeout seit dem letzten Fortschritt. */
    private function waitTime(float $lastProgress): float
    {
        return min($this->remaining(), $lastProgress + (float) $this->c['readTimeout'] - microtime(true));
    }

    private function checkDeadline(string $stage): void
    {
        if ($this->remaining() <= 0) {
            throw new SmtpError($stage, 'timeout', 'Der Mailserver antwortet zu langsam (Zeitlimit erreicht).');
        }
    }

    /**
     * Liest eine Zeile (bis einschließlich "\n", höchstens 4095 Byte davor),
     * nicht blockierend: Nach jedem empfangenen Stück wird die Frist geprüft.
     */
    private function readLine(string $stage): string
    {
        $lastProgress = microtime(true);
        while (true) {
            $newline = strpos($this->buffer, "\n");
            if (($newline === false ? strlen($this->buffer) : $newline) >= 4095) {
                throw new SmtpError($stage, 'protocol', 'Ungültige Antwort des Mailservers (Zeile zu lang).');
            }
            if ($newline !== false) {
                $line = substr($this->buffer, 0, $newline + 1);
                $this->buffer = (string) substr($this->buffer, $newline + 1);
                return $line;
            }
            if ($this->remaining() <= 0) {
                throw $this->readTimeout($stage);
            }
            $chunk = @fread($this->socket, 4096);
            if ($chunk === false) {
                throw new SmtpError($stage, 'connection_lost', 'Der Mailserver hat die Verbindung beendet.');
            }
            if ($chunk !== '') {
                $this->buffer .= $chunk;
                $lastProgress = microtime(true);
                continue;
            }
            if (feof($this->socket)) {
                throw new SmtpError($stage, 'connection_lost', 'Der Mailserver hat die Verbindung beendet.');
            }
            $wait = $this->waitTime($lastProgress);
            if ($wait <= 0) {
                throw $this->readTimeout($stage);
            }
            $readable = [$this->socket];
            $write = null;
            $except = null;
            if (@stream_select($readable, $write, $except, (int) floor($wait), (int) (($wait - floor($wait)) * 1e6)) === false) {
                throw new SmtpError($stage, 'connection_lost', 'Der Mailserver hat die Verbindung beendet.');
            }
        }
    }

    private function readTimeout(string $stage): SmtpError
    {
        $hint = $stage === 'greeting' && $this->c['encryption'] !== 'tls' && $this->c['port'] === 465
            ? ' Port 465 erwartet „SSL/TLS“.' : '';
        return new SmtpError($stage, 'timeout', 'Der Mailserver antwortet nicht (Zeitüberschreitung).' . $hint);
    }

    /**
     * @param list<int> $expect
     */
    private function expect(string $stage, array $expect): string
    {
        return smtp_clean_text(implode(' ', $this->expectLines($stage, $expect)), 300);
    }

    /**
     * Liest eine (ggf. mehrzeilige) Antwort und prüft den Code.
     *
     * @param list<int> $expect
     * @return list<string>
     */
    private function expectLines(string $stage, array $expect): array
    {
        $lines = [];
        $code = null;
        while (true) {
            $line = rtrim($this->readLine($stage), "\r\n");
            if (!preg_match('/^([2-5][0-9]{2})([ -])(.*)$/s', $line, $m) && !preg_match('/^([2-5][0-9]{2})()$/', $line, $m)) {
                // Kein SMTP: fremde Protokolldaten nie an Admins zurückgeben.
                throw new SmtpError($stage, 'not_smtp', 'Unter dieser Adresse antwortet kein SMTP-Server. Stimmen Host und Port?');
            }
            $this->transcript[] = 'S: ' . smtp_clean_text($line, 300);
            if ($code !== null && (int) $m[1] !== $code) {
                throw new SmtpError($stage, 'protocol', 'Ungültige Antwort des Mailservers.');
            }
            $code = (int) $m[1];
            $lines[] = $m[3] ?? '';
            if (($m[2] ?? ' ') !== '-') {
                break;
            }
            if (count($lines) > 100) {
                throw new SmtpError($stage, 'protocol', 'Ungültige Antwort des Mailservers (zu viele Zeilen).');
            }
        }
        if (!in_array($code, $expect, true)) {
            throw smtp_reply_error($stage, (int) $code, implode(' ', $lines));
        }
        return $lines;
    }
}

/** Erlaubte Umschlag-Adresse: druckbares ASCII ohne Leerzeichen und spitze Klammern, gültig, ≤ 254. */
function smtp_envelope_address_ok(string $address): bool
{
    return strlen($address) <= 254
        && preg_match('/^[\x21-\x7E]+$/D', $address) === 1
        && !str_contains($address, '<') && !str_contains($address, '>')
        && filter_var($address, FILTER_VALIDATE_EMAIL) !== false;
}

/** Fehler für eine unerwartete SMTP-Antwort ($code, Text) in Stufe $stage. */
function smtp_reply_error(string $stage, int $code, string $text): SmtpError
{
    $short = smtp_clean_text($text, 200);
    $temporary = $code >= 400 && $code < 500;
    [$reason, $message] = match (true) {
        $stage === 'auth' && in_array($code, [535, 534], true) => ['auth_failed',
            'Anmeldung am Mailserver fehlgeschlagen: Benutzername oder Passwort falsch'
            . ($code === 534 ? ' oder ein App-Passwort ist nötig' : '') . '.'],
        $stage === 'auth' && $code === 538 => ['auth_plaintext', 'Der Mailserver verlangt für die Anmeldung eine Verschlüsselung.'],
        $stage === 'auth' && in_array($code, [504, 502], true) => ['auth_unsupported', 'Der Mailserver unterstützt dieses Anmeldeverfahren nicht.'],
        $stage === 'auth' => ['auth_failed', 'Anmeldung am Mailserver fehlgeschlagen.'],
        $stage === 'mail_from' && $code === 530 => ['sender_rejected',
            'Der Mailserver verlangt eine Anmeldung oder Verschlüsselung. Bitte Benutzername und Passwort angeben.'],
        $stage === 'mail_from' => ['sender_rejected', 'Der Mailserver lehnt die Absenderadresse ab. Darf dieses Konto mit dieser Adresse senden?'],
        $stage === 'rcpt_to' => ['recipient_rejected', 'Der Mailserver lehnt die Empfängeradresse ab.'],
        $stage === 'data' || $stage === 'data_end' => ['message_rejected', 'Der Mailserver hat die Nachricht nicht angenommen.'],
        $stage === 'starttls' => ['starttls_unsupported', 'Der Mailserver konnte STARTTLS nicht starten.'],
        $stage === 'greeting' => ['not_smtp', 'Der Mailserver nimmt gerade keine Verbindungen an.'],
        default => ['protocol', 'Unerwartete Antwort des Mailservers.'],
    };
    if ($temporary) {
        $reason = 'temporary';
        $message .= ' (vorübergehender Fehler – bitte später erneut versuchen)';
    }
    return new SmtpError($stage, $reason, $message . ' Antwort: ' . $code . ($short !== '' ? ' ' . $short : ''), $code);
}
