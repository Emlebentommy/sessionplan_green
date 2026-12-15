<?php
/**
 * Test-Helfer für Upgrade-Tests: bringt die konfigurierte Datenbank (gleiche
 * Umgebungsvariablen wie der Testserver) auf Schema-Version <n> und legt
 * optional Daten an, wie sie eine Installation auf diesem Stand hätte.
 *
 *   php tests/api/migrate-to.php 5 [--seed]
 *
 * --seed legt (nur mit Spalten bis Migration 5) an: eine Admin-Person
 * admin@example.org und eine Person user@example.org (Passwort jeweils
 * "upgrade-pass-1234"), eine Session „Vor dem Upgrade“ der Admin-Person, mit
 * Bearbeitungsrecht für die zweite Person geteilt, persönliche Einstellungen
 * und Branding ohne fontFamily. Ausgabe: JSON mit den IDs.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    exit(1);
}

require __DIR__ . '/../../api/_lib/bootstrap.php';

$target = (int) ($argv[1] ?? 0);
if ($target < 1 || $target > sp_latest_schema_version()) {
    fwrite(STDERR, "Zielversion 1–" . sp_latest_schema_version() . " angeben.\n");
    exit(1);
}
$version = sp_run_migrations($target);
if ($version !== $target) {
    fwrite(STDERR, "Datenbank steht auf Version $version, erwartet $target.\n");
    exit(1);
}

$out = ['version' => $version];
if (in_array('--seed', $argv, true)) {
    $now = now_iso();
    $hash = password_hash('upgrade-pass-1234', PASSWORD_DEFAULT);
    $insertUser = static function (string $email, string $name, string $role, ?string $prefs) use ($hash, $now): int {
        q(
            'INSERT INTO users (email, name, password_hash, role, is_active, prefs_json, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
            [$email, $name, $hash, $role, $prefs, $now, $now],
        );
        return (int) db()->lastInsertId();
    };
    $adminId = $insertUser('admin@example.org', 'Ada Admin', 'admin', '{"fontFamily":"archivo","theme":"dark"}');
    $userId = $insertUser('user@example.org', 'Uli User', 'user', null);

    $data = [
        'version' => '1.0',
        'workshop' => ['title' => 'Vor dem Upgrade', 'description' => '', 'date' => null, 'startTime' => '09:00'],
        'blockTypes' => [],
        'persons' => [],
        'items' => [
            ['id' => 'b1', 'type' => 'block', 'title' => 'Begrüßung', 'duration' => 15, 'description' => '', 'blockTypeId' => null, 'personIds' => []],
        ],
    ];
    $sessionId = 'upgr' . substr(bin2hex(random_bytes(4)), 0, 8);
    q(
        'INSERT INTO sessions (id, owner_id, title, data_json, version, item_count, total_duration, day_count, plan_date, created_at, updated_at, updated_by, commit_id)
         VALUES (?, ?, ?, ?, 3, 1, 15, NULL, NULL, ?, ?, ?, NULL)',
        [$sessionId, $adminId, 'Vor dem Upgrade', json_encode($data, JSON_UNESCAPED_UNICODE), $now, $now, $userId],
    );
    q(
        "INSERT INTO session_shares (session_id, user_id, permission, created_at, created_by) VALUES (?, ?, 'edit', ?, ?)",
        [$sessionId, $userId, $now, $adminId],
    );
    q(
        "INSERT INTO app_settings (`key`, value_json, updated_at) VALUES ('branding', ?, ?)",
        [json_encode(['appName' => 'Upgrade-Test'], JSON_UNESCAPED_UNICODE), $now],
    );
    $out += ['adminId' => $adminId, 'userId' => $userId, 'sessionId' => $sessionId];
}

echo json_encode($out);
