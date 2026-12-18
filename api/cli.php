<?php
/**
 * Kommandozeile für Betrieb und Ersteinrichtung.
 *
 *   php api/cli.php create-admin --email=… --name=… [--password=…]
 *   php api/cli.php reset-password --email=… [--password=…]
 *   php api/cli.php migrate
 *   php api/cli.php data-upgrade-report
 *   php api/cli.php gc-attachments [--full]
 *   php api/cli.php history-cleanup
 *   php api/cli.php mcp-revoke --email=…
 *   php api/cli.php mcp-cleanup
 *   php api/cli.php mail-test --to=…
 *
 * Ohne --password wird im Terminal nach dem Passwort gefragt; ohne Terminal
 * wird ein zufälliges Passwort erzeugt und ausgegeben.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli' && PHP_SAPI !== 'phpdbg') {
    http_response_code(404);
    exit;
}

require __DIR__ . '/_lib/bootstrap.php';

/**
 * @param list<string> $argv
 * @return array{0: string, 1: array<string,string>}
 */
function cli_parse(array $argv): array
{
    $command = $argv[1] ?? 'help';
    $options = [];
    foreach (array_slice($argv, 2) as $arg) {
        if (preg_match('/^--([a-z-]+)=(.*)$/s', $arg, $m)) {
            $options[$m[1]] = $m[2];
        } elseif (preg_match('/^--([a-z-]+)$/', $arg, $m)) {
            $options[$m[1]] = '';
        } else {
            cli_fail('Unbekanntes Argument: ' . $arg);
        }
    }
    return [$command, $options];
}

function cli_fail(string $message, int $code = 1): never
{
    fwrite(STDERR, 'Fehler: ' . $message . PHP_EOL);
    exit($code);
}

function cli_out(string $message): void
{
    fwrite(STDOUT, $message . PHP_EOL);
}

function cli_prompt_hidden(string $label): string
{
    fwrite(STDOUT, $label);
    $sttyAvailable = function_exists('shell_exec') && stream_isatty(STDIN);
    if ($sttyAvailable) {
        shell_exec('stty -echo');
    }
    $line = fgets(STDIN);
    if ($sttyAvailable) {
        shell_exec('stty echo');
    }
    fwrite(STDOUT, PHP_EOL);
    return $line === false ? '' : rtrim($line, "\r\n");
}

/**
 * Passwort aus --password, interaktiv oder generiert.
 *
 * @param array<string,string> $options
 * @return array{0: string, 1: bool} Passwort und ob es generiert wurde
 */
function cli_password(array $options): array
{
    if (isset($options['password'])) {
        $password = $options['password'];
        $generated = false;
    } elseif (stream_isatty(STDIN)) {
        $password = cli_prompt_hidden('Neues Passwort (leer = generieren): ');
        $generated = $password === '';
        if (!$generated && cli_prompt_hidden('Passwort wiederholen: ') !== $password) {
            cli_fail('Die Passwörter stimmen nicht überein.');
        }
    } else {
        $generated = true;
        $password = '';
    }
    if ($generated) {
        $password = substr(b64url_encode(random_bytes(18)), 0, 20);
    }
    $errors = [];
    if (v_password($password, 'password', $errors) === null) {
        cli_fail($errors['password']);
    }
    return [$password, $generated];
}

function cli_main(array $argv): int
{
    [$command, $options] = cli_parse($argv);

    switch ($command) {
        case 'migrate':
            $version = sp_run_migrations();
            if ($version < sp_latest_schema_version()) {
                cli_fail('Migrationen ab Version ' . ($version + 1) . ' warten: Die Sicherung vor der Datenumstellung ist gescheitert'
                    . ' (Grund im PHP-Fehlerprotokoll). Datenbank-Schema: Version ' . $version . '.');
            }
            cli_out('Datenbank-Schema ist aktuell (Version ' . $version . ', Treiber ' . db_driver() . ').');
            return 0;

        case 'data-upgrade-report':
            // Nur lesend und ohne Migrationen: auf einer KOPIE der Produktionsdatenbank vor dem Update ausführen.
            $report = plan_upgrade_report_scan();
            cli_out("Datenformat-Umstellung (Welle 6) – was Migration 14 umstellen würde bzw. was noch im alten Format ist:\n"
                . '  Sessions insgesamt:                         ' . $report['sessions'] . "\n"
                . '  Sessions im alten Format:                   ' . $report['sessionsLegacy'] . "\n"
                . '  … mit Material, Material eingeschaltet:     ' . $report['sessionsMaterialOn'] . "\n"
                . '  … mit Material, Material ausgeschaltet:     ' . $report['sessionsMaterialOff'] . "\n"
                . '      davon nur Bibliothekstexte (entfallen): ' . $report['sessionsOnlyLibraryMaterial'] . "\n"
                . '  Einträge, deren Material umzieht:           ' . $report['itemsWithMaterial'] . "\n"
                . '  Bibliothekstexte, die entfallen:            ' . $report['materialValuesDropped'] . "\n"
                . '  Sessions mit 20 Feldern (→ Notizen):        ' . $report['sessionsToNotes'] . "\n"
                . '  Längster Material-Wert (Zeichen):           ' . $report['longestMaterial'] . "\n"
                . '  Sessions mit Feldtyp "text":                ' . $report['sessionsWithTextFields'] . "\n"
                . '  Felder vom Typ "text":                      ' . $report['textFields'] . "\n"
                . '  Bibliotheken mit "material":                ' . $report['libraryRowsWithMaterial'] . "\n"
                . '  Nicht lesbare Sessions (bleiben, wie sie sind): ' . $report['unreadable']);
            return 0;

        case 'create-admin':
            sp_run_migrations();
            $errors = [];
            $email = v_email($options['email'] ?? '', 'email', $errors);
            $name = v_name($options['name'] ?? '', 'name', $errors);
            if ($errors !== []) {
                cli_fail(implode(' ', $errors) . ' (Aufruf: create-admin --email=… --name=… [--password=…])');
            }
            if (email_taken($email)) {
                cli_fail('Es gibt bereits ein Konto mit ' . $email . '.');
            }
            [$password, $generated] = cli_password($options);
            db_locked('users', static fn (): int => user_insert($name, $email, $password, 'admin'));
            cli_out('Admin-Konto angelegt: ' . $email);
            if ($generated) {
                cli_out('Generiertes Passwort: ' . $password);
            }
            return 0;

        case 'reset-password':
            sp_run_migrations();
            $email = normalize_email($options['email'] ?? '');
            $user = $email !== '' ? find_user_by_email($email) : null;
            if ($user === null) {
                cli_fail('Kein Konto mit dieser E-Mail-Adresse gefunden (Aufruf: reset-password --email=…).');
            }
            [$password, $generated] = cli_password($options);
            db_tx(static function () use ($user, $password): void {
                q('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?',
                    [sp_password_hash($password), now_iso(), $user['id']]);
                q('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL', [$user['id']]);
                logins_delete_for_user((int) $user['id']);
                mcp_grants_delete_for_user((int) $user['id']);
            });
            cli_out('Passwort für ' . $user['email'] . ' gesetzt; alle Logins, KI-Verbindungen und Zugriffstoken wurden beendet.');
            if (!(int) $user['is_active']) {
                cli_out('Hinweis: Das Konto ist deaktiviert.');
            }
            if ($generated) {
                cli_out('Generiertes Passwort: ' . $password);
            }
            return 0;

        case 'gc-attachments':
            sp_run_migrations();
            $attachments = 0;
            $blobs = 0;
            do {
                $result = attachments_gc(SP_ATTACHMENT_GC_BATCH);
                $attachments += $result['attachments'];
                $blobs += $result['blobs'];
            } while ($result['more']);
            cli_out('Abgelaufene Anhänge gelöscht: ' . $attachments . ', freigegebene Dateien: ' . $blobs . '.');
            if (isset($options['full'])) {
                $reconciled = blob_reconcile();
                cli_out('Abgleich: ' . $reconciled['blobs'] . ' Dateien ohne Verweis und '
                    . $reconciled['staging'] . ' verwaiste temporäre Dateien gelöscht.');
            }
            return 0;

        case 'history-cleanup':
            sp_run_migrations();
            $counts = history_cleanup(true);
            cli_out('Verlauf aufgeräumt: ' . $counts['activity'] . ' Aktivitätseinträge, '
                . $counts['versions'] . ' automatische Versionen ausgedünnt.');
            return 0;

        case 'mcp-revoke':
            sp_run_migrations();
            $email = normalize_email($options['email'] ?? '');
            $user = $email !== '' ? find_user_by_email($email) : null;
            if ($user === null) {
                cli_fail('Kein Konto mit dieser E-Mail-Adresse gefunden (Aufruf: mcp-revoke --email=…).');
            }
            $count = db_tx(static fn (): int => mcp_grants_delete_for_user((int) $user['id']));
            cli_out('KI-Verbindungen und Zugriffstoken von ' . $user['email'] . ' widerrufen: ' . $count . '.');
            return 0;

        case 'mcp-cleanup':
            sp_run_migrations();
            $counts = oauth_cleanup();
            cli_out('Aufgeräumt: ' . $counts['codes'] . ' Autorisierungscodes, ' . $counts['tokens'] . ' Tokens, '
                . $counts['pats'] . ' abgelaufene Zugriffstoken, ' . $counts['connections'] . ' ungenutzte Verbindungen, '
                . $counts['clients'] . ' Clients, ' . $counts['audit'] . ' Protokolleinträge.');
            return 0;

        case 'mail-test':
            sp_run_migrations();
            $to = trim($options['to'] ?? '');
            if ($to === '' || !mail_address_ok($to)) {
                cli_fail('Bitte eine gültige Empfängeradresse ohne Umlaute angeben (Aufruf: mail-test --to=…).');
            }
            $effective = mail_effective();
            cli_out('Konfiguration: ' . ($effective['source'] === 'environment' ? 'Umgebung (SP_SMTP_…)' : 'Admin-Einstellungen')
                . ', ' . ($effective['smtp']['host'] !== '' ? $effective['smtp']['host'] . ':' . $effective['smtp']['port']
                    . ' (' . $effective['smtp']['encryption'] . ')' : 'kein Server'));
            foreach ($effective['status']['problems'] as $problem) {
                cli_out('Hinweis: ' . $problem['message']);
            }
            $transport = $effective['transport'];
            if ($transport === null) {
                cli_fail('Der E-Mail-Versand ist nicht bereit.');
            }
            $branding = settings_get()['branding'];
            $transcript = [];
            $result = mail_send('test', $to, mail_template_test([
                'appName' => $branding['appName'],
                'accent' => $branding['accentColor'],
                'host' => $transport['host'],
                'port' => $transport['port'],
                'encryption' => $transport['encryption'],
                'adminName' => null,
                'at' => now_iso(),
            ]), null, [], $transcript);
            cli_out("Protokoll:\n  " . implode("\n  ", $transcript));
            if ($result['status'] !== 'sent') {
                cli_fail('Testmail nicht gesendet (' . $result['error']['code'] . '): ' . $result['error']['message']);
            }
            cli_out('Testmail an ' . $to . ' gesendet. Antwort des Servers: ' . $result['reply']);
            return 0;

        case 'help':
        case '--help':
        case '-h':
            cli_out("Sessionplan CLI\n\n"
                . "  php api/cli.php create-admin --email=… --name=… [--password=…]\n"
                . "  php api/cli.php reset-password --email=… [--password=…]\n"
                . "  php api/cli.php migrate\n"
                . "  php api/cli.php data-upgrade-report       Nur lesend: was die Datenformat-Umstellung (Migration 14) umstellen würde\n"
                . "  php api/cli.php gc-attachments [--full]   Abgelaufene Anhänge löschen (--full: auch Dateien ohne Verweis)\n"
                . "  php api/cli.php history-cleanup           Verlauf aufräumen (alte Aktivität, automatische Versionen ausdünnen)\n"
                . "  php api/cli.php mcp-revoke --email=…      Alle KI-Verbindungen und Zugriffstoken einer Person widerrufen\n"
                . "  php api/cli.php mcp-cleanup               Abgelaufene OAuth-Codes, Tokens und ungenutzte Verbindungen löschen\n"
                . "  php api/cli.php mail-test --to=…          Testmail mit der wirksamen SMTP-Konfiguration senden (mit Protokoll)\n");
            return 0;

        default:
            cli_fail('Unbekannter Befehl: ' . $command . ' (siehe: php api/cli.php help)');
    }
}

try {
    exit(cli_main($argv));
} catch (ApiError $e) {
    cli_fail($e->getMessage() . ($e->fields ? ' ' . implode(' ', $e->fields) : ''));
} catch (Throwable $e) {
    cli_fail(get_class($e) . ': ' . $e->getMessage());
}
