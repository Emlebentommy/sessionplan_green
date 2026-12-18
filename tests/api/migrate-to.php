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
 *
 * --legacy-plans (mit --seed, Zielversion ≥ 13) legt zusätzlich Sessions im
 * Format bis Welle 5 an (Migration 14 stellt sie um): Material an (Werte auf
 * Tag 2 und in einer Gruppe), Material aus (eigener Text und
 * Bibliothekstext), 20 Felder plus Material, ein Feld vom Typ "text", nur
 * Bibliothekstexte und eine Session im aktuellen Format; dazu eine Version
 * (gzdeflate) mit Material und eine Bibliothek mit Material. Ausgabe:
 * legacy = { name: sessionId }, legacyVersionId, legacyUpdatedAt.
 *
 * --huge-plan (mit --seed, Zielversion ≥ 13) legt eine Session mit 99 990
 * Einträgen {"material":"x"} an (wie sie Welle 5 über REST annahm). Ausgabe:
 * hugeId.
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

    if (in_array('--legacy-plans', $argv, true)) {
        if ($target < 13) {
            fwrite(STDERR, "--legacy-plans braucht Zielversion 13 oder höher.\n");
            exit(1);
        }
        $old = '2026-11-01T10:00:00Z';
        $block = static fn (string $id, array $extra = []): array => array_merge(
            ['id' => $id, 'type' => 'block', 'title' => $id, 'duration' => 10, 'notes' => '', 'material' => '', 'blockTypeId' => null], $extra);
        $plan = static fn (string $title, array $extra): array => array_merge([
            'version' => '1.0',
            'workshop' => ['title' => $title, 'description' => '', 'date' => null, 'startTime' => '09:00'],
            'blockTypes' => [],
            'persons' => [],
            'items' => [],
        ], $extra);
        $plans = [
            'on' => $plan('Material an', [
                'builtinFields' => ['material' => ['enabled' => true]],
                'items' => [
                    $block('a', ['title' => 'Begrüßung', 'notes' => 'Hallo', 'material' => 'Mikrofon, Beamer']),
                    $block('g', ['type' => 'group', 'title' => 'TOP 1', 'children' => [$block('g1', ['material' => "Stimmkarten\nZählliste"])]]),
                ],
                'days' => [['id' => 'd1', 'title' => 'Tag 1'], ['id' => 'd2', 'title' => 'Tag 2', 'items' => [$block('c', ['material' => '  Flipchart  '])]]],
            ]),
            'off' => $plan('Material aus', [
                'items' => [$block('a', ['material' => 'Stimmkarten']), $block('b', ['material' => 'Saalmikrofon für die Rednerliste'])],
            ]),
            'full' => $plan('Zwanzig Felder', [
                'fields' => array_map(static fn (int $i): array => ['id' => 'f' . $i, 'name' => 'F' . $i, 'type' => 'longtext'], range(1, 20)),
                'items' => [$block('a', ['notes' => 'Notiz', 'material' => 'Beamer'])],
            ]),
            'text' => $plan('Textfeld', [
                'fields' => [['id' => 'f-room', 'name' => 'Raum', 'type' => 'text']],
                'items' => [$block('a', ['fieldValues' => ['f-room' => 'Saal 1']])],
            ]),
            'library' => $plan('Nur Bibliothek', [
                'builtinFields' => ['material' => ['enabled' => false, 'width' => 'half'], 'notes' => ['width' => 'third']],
                'items' => [$block('a', ['material' => 'Kaffee, Tee']), $block('b', ['material' => 'Voting cards'])],
            ]),
            'current' => $plan('Aktuell', [
                'fields' => [['id' => 'material-field', 'name' => 'Material', 'type' => 'longtext', 'width' => 'half']],
                'items' => [['id' => 'a', 'type' => 'block', 'title' => 'A', 'duration' => 5, 'notes' => '', 'blockTypeId' => null,
                    'fieldValues' => ['material-field' => 'Kabel']]],
            ]),
        ];
        $legacy = [];
        foreach ($plans as $key => $data) {
            $id = 'lgcy' . substr(bin2hex(random_bytes(4)), 0, 8);
            q('INSERT INTO sessions (id, owner_id, title, data_json, version, item_count, total_duration, day_count, plan_date, created_at, updated_at, updated_by, commit_id)
               VALUES (?, ?, ?, ?, 4, 1, 10, NULL, NULL, ?, ?, ?, NULL)',
                [$id, $adminId, $data['workshop']['title'], json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $old, $old, $userId]);
            $legacy[$key] = $id;
        }
        q("INSERT INTO session_shares (session_id, user_id, permission, created_at, created_by) VALUES (?, ?, 'edit', ?, ?)",
            [$legacy['on'], $userId, $now, $adminId]);
        // Eine festgehaltene Version im alten Format (wie sie Welle 5 gespeichert hätte).
        $versionJson = json_encode($plans['on'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $versionId = version_insert($legacy['on'], 'manual', $versionJson, history_content_hash(json_decode_stored($versionJson)),
            ['version' => 4, 'title' => 'Material an', 'item_count' => 1, 'total_duration' => 10, 'updated_at' => $old],
            SpActor::web($adminId), 'Vor dem Update', null, $now);
        q('INSERT INTO user_library (user_id, data_json, updated_at) VALUES (?, ?, ?)', [$adminId, json_encode([
            'v' => 1, 'seededLocale' => 'de', 'defaultsVersion' => 2,
            'blocks' => [['id' => 'own-1', 'name' => 'Eigener Baustein', 'createdAt' => $old, 'item' => $block('x', ['material' => 'Moderationskoffer'])]],
            'templates' => [],
        ], JSON_UNESCAPED_UNICODE), $now]);
        $out += ['legacy' => $legacy, 'legacyVersionId' => $versionId, 'legacyUpdatedAt' => $old];
    }

    if (in_array('--huge-plan', $argv, true)) {
        // Wie es die REST-API von Welle 5 annahm: 99 990 Einträge {"material":"x"} (1,7 MB, ~100 000
        // Objekte). Migration 14 lässt sie aus (sonst scheiterte jeder Request am memory_limit).
        $json = '{"version":"1.0","workshop":{"title":"Riesig"},"items":['
            . implode(',', array_fill(0, 99990, '{"material":"x"}')) . ']}';
        $hugeId = 'huge' . substr(bin2hex(random_bytes(4)), 0, 8);
        q('INSERT INTO sessions (id, owner_id, title, data_json, version, item_count, total_duration, day_count, plan_date, created_at, updated_at, updated_by, commit_id)
           VALUES (?, ?, ?, ?, 2, 0, 0, NULL, NULL, ?, ?, ?, NULL)',
            [$hugeId, $adminId, 'Riesig', $json, $now, $now, $adminId]);
        $out += ['hugeId' => $hugeId];
    }
}

echo json_encode($out);
