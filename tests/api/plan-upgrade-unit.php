<?php
/**
 * Unit- und Eigenschaftstests der Datenformat-Umstellung
 * (api/_lib/plan_upgrade.php), ohne Server, ausgeführt von
 * tests/api/plan-upgrade.test.ts:
 *
 *   php tests/api/plan-upgrade-unit.php
 *      A) Goldene Fixtures (tests/api/fixtures/plan-upgrade/*.json, dieselben
 *         prüft src/test/planUpgrade.test.ts für TypeScript): Ergebnis und Bericht
 *      B) Idempotenz und unabhängige Prüfung (plan_upgrade_verify) der Fixtures
 *      C) Zahlen wie String(n) in JavaScript
 *      D) Schneller Weg (plan_upgrade_needed / plan_upgrade_json)
 *      E) Bibliothekstexte = die Material-Texte der Dateien v1/v2
 *      F) Verlauf: beide Seiten umgestellt → keine Einträge (keine Flut)
 *
 *   php tests/api/plan-upgrade-unit.php --batch <datei.json>
 *      Liest [{input, options}], gibt [{data, report, problem}] als JSON aus
 *      (problem = Verstoß gegen Invarianten oder Idempotenz, sonst null) –
 *      für den Eigenschaftstest über beide Sprachen.
 *
 * Exit-Code 0 = alles bestanden.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    exit(1);
}

require __DIR__ . '/../../api/_lib/bootstrap.php';

set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    throw new ErrorException($message, 0, $severity, $file, $line);
});

function canon(mixed $value): string
{
    $sort = static function (mixed $v) use (&$sort): mixed {
        if ($v instanceof stdClass) {
            $v = get_object_vars($v);
            ksort($v, SORT_STRING);
            return (object) array_map($sort, $v);
        }
        if (is_array($v)) {
            if (array_is_list($v)) {
                return array_map($sort, $v);
            }
            ksort($v, SORT_STRING);
            return (object) array_map($sort, $v);
        }
        return $v;
    };
    return json_encode($sort($value), SP_JSON_FLAGS);
}

/** Alle Material-Werte (Pfad → Text) und Invarianten nach der Umstellung; null = in Ordnung. */
function invariant_problem(stdClass $before, stdClass $after, array $report, int $maxFields, bool $drop): ?string
{
    $beforeJson = json_encode_stored($before);
    $afterJson = json_encode_stored($after);
    if (str_contains($afterJson, '"material":') && plan_upgrade_needed($afterJson)) {
        // "material" als Schlüssel von fieldValues ist erlaubt; als Eintrags-Schlüssel nicht.
        $stray = false;
        plan_upgrade_walk_items($after, static function (stdClass $item) use (&$stray): void {
            $stray = $stray || property_exists($item, 'material');
        });
        if ($stray) {
            return 'material übrig';
        }
    }
    if (($after->builtinFields ?? null) instanceof stdClass && property_exists($after->builtinFields, 'material')) {
        return 'builtinFields.material übrig';
    }
    foreach (is_array($after->fields ?? null) ? $after->fields : [] as $field) {
        if ($field instanceof stdClass && ($field->type ?? null) === 'text') {
            return 'Feldtyp text übrig';
        }
    }
    $countBefore = is_array($before->fields ?? null) ? count($before->fields) : 0;
    $countAfter = is_array($after->fields ?? null) ? count($after->fields) : 0;
    if ($countAfter > max($countBefore, $maxFields)) {
        return 'zu viele Felder';
    }
    if ($drop) {
        $problem = plan_upgrade_verify($beforeJson, $afterJson, $report);
        if ($problem !== null) {
            return $problem;
        }
    }
    $again = json_decode_stored($afterJson);
    $second = plan_upgrade($again, $maxFields, $drop);
    if ($second['changed'] || canon($again) !== canon($after)) {
        return 'nicht idempotent';
    }
    return null;
}

if (($argv[1] ?? '') === '--batch') {
    $cases = json_decode((string) file_get_contents((string) ($argv[2] ?? '')), false, 512, JSON_THROW_ON_ERROR);
    $out = [];
    foreach ($cases as $case) {
        $before = json_decode(json_encode($case->input, SP_JSON_FLAGS), false, 512, JSON_THROW_ON_ERROR);
        $data = json_decode(json_encode($case->input, SP_JSON_FLAGS), false, 512, JSON_THROW_ON_ERROR);
        $maxFields = (int) $case->options->maxFields;
        $drop = (bool) $case->options->dropLibraryMaterial;
        $report = plan_upgrade($data, $maxFields, $drop, (array) ($case->options->reservedIds ?? []));
        $out[] = ['data' => $data, 'report' => $report, 'problem' => invariant_problem($before, $data, $report, $maxFields, $drop)];
    }
    echo json_encode($out, SP_JSON_FLAGS);
    exit(0);
}

$pass = 0;
$fail = 0;
function check(string $name, callable $fn): void
{
    global $pass, $fail;
    try {
        $fn();
        $pass++;
        echo "  ok   $name\n";
    } catch (Throwable $e) {
        $fail++;
        echo "  FAIL $name: " . $e->getMessage() . ' (' . basename($e->getFile()) . ':' . $e->getLine() . ")\n";
    }
}

function same(mixed $expected, mixed $actual, string $what = ''): void
{
    if (canon($expected) !== canon($actual)) {
        throw new RuntimeException("$what\n    erwartet: " . canon($expected) . "\n    erhalten: " . canon($actual));
    }
}

$files = glob(__DIR__ . '/fixtures/plan-upgrade/*.json') ?: [];
echo "A) Goldene Fixtures\n";
check('es gibt Fixtures', static function () use ($files): void {
    if (count($files) < 15) {
        throw new RuntimeException('nur ' . count($files) . ' Fixtures');
    }
});
foreach ($files as $file) {
    $fx = json_decode((string) file_get_contents($file), false, 512, JSON_THROW_ON_ERROR);
    check((string) $fx->name, static function () use ($fx): void {
        $data = json_decode(json_encode($fx->input, SP_JSON_FLAGS), false, 512, JSON_THROW_ON_ERROR);
        $options = $fx->options ?? new stdClass();
        $report = plan_upgrade($data, (int) ($options->maxFields ?? 20), (bool) ($options->dropLibraryMaterial ?? true),
            (array) ($options->reservedIds ?? []));
        same($fx->expected, $data, 'Daten');
        same($fx->report, $report, 'Bericht');
    });
}

echo "B) Idempotenz und Prüfung\n";
foreach ($files as $file) {
    $fx = json_decode((string) file_get_contents($file), false, 512, JSON_THROW_ON_ERROR);
    check($fx->name . ' (zweimal = einmal, Prüfung)', static function () use ($fx): void {
        $options = $fx->options ?? new stdClass();
        $maxFields = (int) ($options->maxFields ?? 20);
        $drop = (bool) ($options->dropLibraryMaterial ?? true);
        $before = json_decode(json_encode($fx->input, SP_JSON_FLAGS), false, 512, JSON_THROW_ON_ERROR);
        $data = json_decode(json_encode($fx->input, SP_JSON_FLAGS), false, 512, JSON_THROW_ON_ERROR);
        $report = plan_upgrade($data, $maxFields, $drop, (array) ($options->reservedIds ?? []));
        $problem = invariant_problem($before, $data, $report, $maxFields, $drop);
        if ($problem !== null) {
            throw new RuntimeException($problem);
        }
    });
}
check('plan_upgrade_verify erkennt verlorenes Material', static function (): void {
    $before = '{"items":[{"id":"a","notes":"","material":"Beamer"}]}';
    $data = json_decode_stored($before);
    $report = plan_upgrade($data);
    $data->items[0]->fieldValues->{'material-field'} = 'anders';
    if (plan_upgrade_verify($before, json_encode_stored($data), $report) === null) {
        throw new RuntimeException('Verlust nicht erkannt');
    }
    $data2 = json_decode_stored($before);
    $report2 = plan_upgrade($data2);
    if (plan_upgrade_verify($before, json_encode_stored($data2), $report2) !== null) {
        throw new RuntimeException('richtige Umstellung abgelehnt');
    }
    unset($data2->items[0]);
    $data2->items = array_values($data2->items);
    if (plan_upgrade_verify($before, json_encode_stored($data2), $report2) === null) {
        throw new RuntimeException('fehlender Eintrag nicht erkannt');
    }
});

check('Feldsuche linear: 20 000 Felder material-field, material-field-2, … (Typ link) in unter 1 s', static function (): void {
    $fields = [];
    for ($n = 1; $n <= 20000; $n++) {
        $fields[] = (object) ['id' => $n === 1 ? 'material-field' : 'material-field-' . $n, 'name' => 'L', 'type' => 'link'];
    }
    $data = (object) ['fields' => $fields, 'items' => [(object) ['id' => 'a', 'material' => 'Beamer']]];
    $start = microtime(true);
    $report = plan_upgrade($data, 100000);
    $elapsed = microtime(true) - $start;
    if ($report['materialFieldId'] !== 'material-field-20001' || $elapsed > 1.0) {
        throw new RuntimeException('Ziel ' . var_export($report['materialFieldId'], true) . ' nach ' . round($elapsed, 2) . ' s');
    }
});
check('reservierte IDs: nie Ziel, nie neu vergeben', static function (): void {
    $data = json_decode_stored('{"fields":[{"id":"material-field","name":"Geheim","type":"longtext"}],"items":[{"id":"a","material":"Beamer","fieldValues":{"material-field":"x"}}]}');
    $report = plan_upgrade($data, 20, true, ['material-field', 'material-field-2']);
    same('material-field-3', $report['materialFieldId'], 'Ziel');
    same('x', $data->items[0]->fieldValues->{'material-field'}, 'reserviertes Feld unverändert');
    same('Beamer', $data->items[0]->fieldValues->{'material-field-3'}, 'neues Feld');
});
check('Anhängen über 100 000 Zeichen: nächste freie ID statt Wachsen', static function (): void {
    $long = str_repeat('a', 99990);
    $data = (object) ['fields' => [(object) ['id' => 'material-field', 'name' => 'Material', 'type' => 'longtext']],
        'items' => [(object) ['id' => 'a', 'material' => 'Beamer und Kabel', 'fieldValues' => (object) ['material-field' => $long]],
            (object) ['id' => 'b', 'material' => 'Stifte']]];
    $report = plan_upgrade($data);
    same('material-field-2', $report['materialFieldId'], 'Ziel');
    same($long, $data->items[0]->fieldValues->{'material-field'}, 'langer Wert unverändert');
    same('Beamer und Kabel', $data->items[0]->fieldValues->{'material-field-2'}, 'Material im neuen Feld');
    // Genau an der Grenze (Codepunkte, nicht Bytes): passt noch.
    $emoji = str_repeat('🎤', 49999); // 49 999 Zeichen, 199 996 Bytes
    $data2 = (object) ['fields' => [(object) ['id' => 'material-field', 'name' => 'Material', 'type' => 'longtext']],
        'items' => [(object) ['id' => 'a', 'material' => str_repeat('b', 50000 - 1), 'fieldValues' => (object) ['material-field' => $emoji]]]];
    $report2 = plan_upgrade($data2);
    same('material-field', $report2['materialFieldId'], 'Ziel an der Grenze');
    same(100000, mb_strlen($data2->items[0]->fieldValues->{'material-field'}), 'Länge');
});
check('Migration 14: zu viele Objekte → übersprungen, ohne zu dekodieren', static function (): void {
    $json = '{"items":[' . implode(',', array_fill(0, SP_MIGRATION_MAX_CONTAINERS, '{"material":"x"}')) . ']}';
    try {
        plan_upgrade_migration_row($json);
        throw new RuntimeException('nicht übersprungen');
    } catch (PlanUpgradeSkipped $e) {
        if (!str_contains($e->getMessage(), 'Objekte')) {
            throw $e;
        }
    }
    $report = null;
    $after = plan_upgrade_migration_row('{"items":[{"id":"a","material":"Beamer"}]}', $report);
    same('{"items":[{"id":"a","fieldValues":{"material-field":"Beamer"}}],"fields":[{"id":"material-field","name":"Material","type":"longtext","width":"half"}]}', $after, 'umgestellt');
    same('field', $report['materialTarget'] ?? null, 'Bericht');
    if (plan_upgrade_migration_row('{"items":[{"id":"a","fieldValues":{"material-field":"Beamer"}}]}') !== null) {
        throw new RuntimeException('aktuelles Format umgestellt');
    }
    same(128 * 1024 * 1024, plan_upgrade_memory_bytes('128M'), 'memory_limit');
    same(-1, plan_upgrade_memory_bytes('-1'), 'unbegrenzt');
    same(1024 * 1024 * 1024, plan_upgrade_memory_bytes('1g'), 'G');
});
check('plan_upgrade_leftover = plan_upgrade ändert etwas', static function (): void {
    foreach (['{"items":[]}', '{"items":[{"material":null}]}', '{"builtinFields":{"material":1},"items":[]}', '{"fields":[{"type":"text"}],"items":[]}',
        '{"days":[{"items":[{"children":[{"material":""}]}]}]}', '{"fields":[{"type":"longtext","name":"material"}],"items":[{"fieldValues":{"material":"x"}}]}'] as $json) {
        $a = json_decode_stored($json);
        $leftover = plan_upgrade_leftover($a);
        if ($leftover !== plan_upgrade($a)['changed']) {
            throw new RuntimeException($json);
        }
    }
});

echo "C) Zahlen wie in JavaScript\n";
check('String(n)', static function (): void {
    $table = [
        [0, '0'], [-0.0, '0'], [5, '5'], [-42, '-42'], [1.5, '1.5'], [0.1, '0.1'], [0.1 + 0.2, '0.30000000000000004'],
        [100.0, '100'], [1e21, '1e+21'], [1e20, '100000000000000000000'], [1.5e21, '1.5e+21'], [1e-7, '1e-7'],
        [1.25e-10, '1.25e-10'], [0.000001, '0.000001'], [123456789012345680000, '123456789012345680000'],
        [9007199254740993, '9007199254740992'], [-0.5, '-0.5'], [5e300, '5e+300'], [2.5e-308, '2.5e-308'],
        [PHP_INT_MAX, '9223372036854776000'], [1.7976931348623157e308, '1.7976931348623157e+308'], [5e-324, '5e-324'],
    ];
    foreach ($table as [$n, $expected]) {
        $actual = plan_upgrade_number_string($n);
        if ($actual !== $expected) {
            throw new RuntimeException(var_export($n, true) . ": erwartet $expected, erhalten " . var_export($actual, true));
        }
    }
    if (plan_upgrade_number_string(INF) !== null || plan_upgrade_number_string(NAN) !== null) {
        throw new RuntimeException('INF/NAN');
    }
});

echo "D) Schneller Weg\n";
check('plan_upgrade_needed', static function (): void {
    $current = json_encode_stored((object) [
        'fields' => [(object) ['id' => 'material-field', 'name' => 'Material', 'type' => 'longtext']],
        'items' => [(object) ['id' => 'a', 'notes' => 'Das "material" und "type":"text"', 'fieldValues' => (object) ['material-field' => 'x']]],
    ]);
    if (plan_upgrade_needed($current)) {
        throw new RuntimeException('aktuelles Format gilt als alt: ' . $current);
    }
    if (!plan_upgrade_needed('{"items":[{"material":""}]}') || !plan_upgrade_needed('{"fields":[{"type":"text"}],"items":[]}')) {
        throw new RuntimeException('altes Format nicht erkannt');
    }
    if (plan_upgrade_json($current) !== null) {
        throw new RuntimeException('plan_upgrade_json ändert aktuelles Format');
    }
    $legacy = '{"items":[{"id":"a","notes":"","material":"Beamer"}],"builtinFields":{"material":{"enabled":true}}}';
    $report = null;
    $json = plan_upgrade_json($legacy, 20, $report);
    same(json_decode('{"items":[{"id":"a","notes":"","fieldValues":{"material-field":"Beamer"}}],"builtinFields":{"notes":{"width":"half"}},"fields":[{"id":"material-field","name":"Material","type":"longtext","width":"half"}]}'),
        json_decode((string) $json), 'plan_upgrade_json');
    if (($report['materialTarget'] ?? null) !== 'field') {
        throw new RuntimeException('Bericht fehlt');
    }
    // Ein Material-Wert, der nur aus Leerraum besteht, wird trotzdem entfernt (Umstellung „ändert“).
    if (plan_upgrade_json('{"items":[{"id":"a","material":""}]}') !== '{"items":[{"id":"a"}]}') {
        throw new RuntimeException('leeres Material nicht entfernt');
    }
});
check('plan_data_decoded stellt Lesewege um, ohne Gespeichertes zu ändern', static function (): void {
    $json = '{"items":[{"id":"a","notes":"","material":"Beamer"}]}';
    $data = plan_data_decoded($json);
    same(json_decode('{"items":[{"id":"a","notes":"","fieldValues":{"material-field":"Beamer"}}],"fields":[{"id":"material-field","name":"Material","type":"longtext","width":"half"}]}'), $data);
});

echo "E) Bibliothekstexte\n";
check('SP_LEGACY_LIBRARY_MATERIAL = Material-Texte der Bibliothek v1 und v2 (de/en)', static function (): void {
    $root = __DIR__ . '/../../public/data/';
    $found = [];
    $walk = static function (mixed $items) use (&$walk, &$found): void {
        foreach (is_array($items) ? $items : [] as $item) {
            if (is_array($item) && is_string($item['material'] ?? null) && trim($item['material']) !== '') {
                $found[plan_upgrade_normalise_space($item['material'])] = true;
            }
            if (is_array($item)) {
                $walk($item['children'] ?? null);
            }
        }
    };
    foreach (['defaultLibrary.v1.json', 'defaultLibrary.v1.en.json', 'defaultLibrary.v2.json', 'defaultLibrary.v2.en.json'] as $name) {
        $lib = json_decode((string) file_get_contents($root . $name), true, 512, JSON_THROW_ON_ERROR);
        foreach ($lib['blocks'] ?? [] as $block) {
            $walk([$block['item'] ?? null]);
        }
        foreach ($lib['templates'] ?? [] as $template) {
            $walk($template['data']['items'] ?? null);
            foreach ($template['data']['days'] ?? [] as $day) {
                $walk($day['items'] ?? null);
            }
        }
    }
    $expected = array_keys($found);
    $actual = SP_LEGACY_LIBRARY_MATERIAL;
    sort($expected);
    sort($actual);
    if ($expected !== $actual) {
        throw new RuntimeException('Abweichung: ' . json_encode(array_values(array_diff($expected, $actual)), SP_JSON_FLAGS) . ' / '
            . json_encode(array_values(array_diff($actual, $expected)), SP_JSON_FLAGS));
    }
});

echo "F) Verlauf: keine Flut\n";
check('beide Seiten umgestellt: der Vergleich findet nichts (history_after_write)', static function (): void {
    $legacy = '{"version":"1.0","workshop":{"title":"T","description":"","date":null,"startTime":null},"blockTypes":[],"persons":[],'
        . '"builtinFields":{"material":{"enabled":true}},"fields":[{"id":"f","name":"Raum","type":"text"}],'
        . '"items":[{"id":"a","type":"block","title":"A","duration":5,"notes":"","material":"Beamer","blockTypeId":null,"fieldValues":{"f":"1"}},'
        . '{"id":"b","type":"block","title":"B","duration":5,"notes":"","material":"Kabel","blockTypeId":null}]}';
    $upgraded = json_decode_stored($legacy);
    plan_upgrade($upgraded);
    // Ohne Umstellung der alten Seite: Material- und Feld-Einträge der schreibenden Person.
    if (count(history_diff(json_decode_stored($legacy), $upgraded)) < 4) {
        throw new RuntimeException('erwartet: viele Einträge ohne Umstellung');
    }
    $old = json_decode_stored($legacy);
    plan_upgrade($old);
    same([], history_diff($old, $upgraded), 'Einträge');
});

echo "\n$pass bestanden, $fail fehlgeschlagen\n";
exit($fail === 0 ? 0 : 1);
