<?php
/**
 * Unit-Tests für den Ablauf-Link-Filter session_agenda_data()
 * (api/_lib/agenda.php), ohne Server, ausgeführt von tests/api/agenda.test.ts:
 *
 *   php tests/api/agenda-unit.php
 *
 *  A) Beispiel mit Geheimnis-Markern in jedem verborgenen Feld: nichts davon
 *     in der Ausgabe, die gezeigten Werte exakt
 *  B) Allowlist: genau die erlaubten Schlüssel, auch für künftige Schlüssel
 *  C) Robustheit: kaputte Daten, Tiefe, Raumnamen, Tage
 *  D) Ausgabe gültig nach Schema und Semantik des MCP-Validators
 *
 * Exit-Code 0 = alles bestanden.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    exit(1);
}

require __DIR__ . '/../../api/_lib/bootstrap.php';

// Wie api/_lib/router.php: jede PHP-Warnung wird zur Exception.
set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    throw new ErrorException($message, 0, $severity, $file, $line);
});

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
        echo "  FAIL $name: " . $e->getMessage() . "\n";
    }
}

function same(mixed $expected, mixed $actual, string $what = ''): void
{
    if ($expected !== $actual) {
        throw new RuntimeException(($what !== '' ? $what . ': ' : '') . 'expected ' . json_encode($expected, JSON_UNESCAPED_UNICODE)
            . ', got ' . json_encode($actual, JSON_UNESCAPED_UNICODE));
    }
}

function truthy(bool $value, string $what): void
{
    if (!$value) {
        throw new RuntimeException($what);
    }
}

function decode(string $json): mixed
{
    return json_decode($json, false, 512, JSON_THROW_ON_ERROR);
}

function encode(mixed $value): string
{
    return json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

/** @return list<string> */
function keys_of(stdClass $object): array
{
    return array_map('strval', array_keys(get_object_vars($object)));
}

/** Alle Einträge (Tage und Verschachtelung) der Ausgabe. @return list<stdClass> */
function all_items(stdClass $agenda): array
{
    $out = [];
    $walk = static function (array $items) use (&$walk, &$out): void {
        foreach ($items as $item) {
            $out[] = $item;
            if (isset($item->children)) {
                $walk($item->children);
            }
        }
    };
    $walk($agenda->items);
    foreach ($agenda->days ?? [] as $day) {
        $walk($day->items ?? []);
    }
    return $out;
}

const ITEM_KEYS = ['id', 'type', 'title', 'blockTypeId', 'duration', 'notes', 'material', 'durationLocked', 'parallel',
    'sameInAllBreakouts', 'lanes', 'laneIndex', 'fixedStartTime', 'laneNames', 'children'];

// Jeder verborgene Platz trägt einen Marker GEHEIM…; dazu Namen von Personen,
// Teams, Feldern, Dateien und einer unbenutzten Kategorie.
$sample = <<<'JSON'
{"version":"1.0","secretTop":"GEHEIM-top",
 "workshop":{"title":"Parteitag","description":"GEHEIM-workshop-description","date":"2027-03-01","startTime":"09:00",
   "targetDuration":480,"durationLocked":true,"lastModified":"2026-12-01T10:00:00.000Z","secretWorkshop":"GEHEIM-ws"},
 "blockTypes":[
   {"id":"motion","name":"Antrag","color":"#3B82F6","defaultDuration":25},
   {"id":"secret-cat","name":"Geheimkategorie","color":"#123456"},
   {"id":"vote","name":"Abstimmung","color":"#059669"},
   {"id":"group-only","name":"Nur-Gruppe-Kategorie","color":"#654321"}],
 "persons":[{"id":"p1","name":"Alex Geheimname","color":"#111111","teamId":"t1","userId":7}],
 "teams":[{"id":"t1","name":"Technikteam-Geheim","color":"#222222"}],
 "fields":[{"id":"f1","name":"Antragstext-Feldname","type":"longtext"},{"id":"f2","name":"Datei-Feldname","type":"file"},
   {"id":"f3","name":"Link-Feldname","type":"link","visibleTo":{"personIds":["p1"]}}],
 "builtinFields":{"material":{"enabled":true,"width":"half"}},
 "layout":{"wide":true},
 "items":[
  {"id":"b1","type":"block","blockTypeId":"motion","title":"Begrüßung","duration":15,"notes":"GEHEIM-notes",
   "material":"GEHEIM-material","personIds":["p1"],"fixedStartTime":"09:05","secretItem":"GEHEIM-item",
   "fieldValues":{"f1":"GEHEIM-field-text","f2":[{"attachmentId":"abcdefghijklmnop","name":"geheim-datei.pdf","size":1,"mime":"application/pdf"}],
     "f3":[{"url":"https://geheim.example/x","label":"GEHEIM-link-label"}]}},
  {"id":"g1","type":"group","blockTypeId":"group-only","title":"Gruppentitel-GEHEIM","duration":30,"durationLocked":false,"notes":"GEHEIM-group-notes","material":"","color":"#7C3AED",
   "personIds":["p1"],"children":[
     {"id":"b2","type":"block","blockTypeId":"vote","title":"Rede","duration":30,"notes":"GEHEIM-child-notes","material":"","personIds":["p1"]}]},
  {"id":"r1","type":"breakout","blockTypeId":null,"title":"Breakouttitel-GEHEIM","duration":45,"notes":"","material":"","lanes":2,
   "color":"#DB2777","laneNames":{"0":"Saal A","1":"Saal B","abc":"GEHEIM-lane-key","2":7},"lanePersons":{"0":["p1"]},"children":[
     {"id":"b3","type":"block","blockTypeId":"motion","title":"Forum 1","duration":45,"notes":"GEHEIM-lane","material":"","laneIndex":0},
     {"id":"b4","type":"block","blockTypeId":null,"title":"Forum 2","duration":40,"notes":"","material":"","laneIndex":1}]}],
 "days":[{"id":"d1","title":"Tag 1","secretDay":"GEHEIM-day0"},
   {"id":"d2","title":"Tag 2","description":"GEHEIM-day-description","date":"2027-03-02","startTime":"10:00","targetDuration":120,"durationLocked":true,
    "items":[{"id":"b5","type":"block","blockTypeId":"motion","title":"Abschluss","duration":20,"notes":"GEHEIM-day-notes","material":"GEHEIM-day-material","parallel":true,"durationLocked":true}]}]}
JSON;

$input = decode($sample);
$agenda = session_agenda_data(decode($sample));
$json = encode($agenda);

echo "A) Beispiel\n";
check('kein Geheimnis-Marker in der Ausgabe', static function () use ($json): void {
    foreach (['GEHEIM', 'Alex', 'Technikteam', 'Feldname', 'abcdefghijklmnop', 'geheim-datei', 'geheim.example', 'Geheimkategorie',
        'Nur-Gruppe-Kategorie', 'targetDuration', 'lastModified', 'userId', 'teamId', 'fieldValues', 'personIds', 'lanePersons',
        'visibleTo', 'builtinFields', '"layout"', 'defaultDuration', '#7C3AED', '#DB2777', '"teams"', '"fields"', '"color":"#123456"'] as $needle) {
        truthy(!str_contains($json, $needle), 'leaks ' . $needle . ': ' . $json);
    }
});
check('Kopf: Titel, Datum, Startzeit; Beschreibung leer', static function () use ($agenda): void {
    same(['title' => 'Parteitag', 'description' => '', 'date' => '2027-03-01', 'startTime' => '09:00'], (array) $agenda->workshop);
    same('1.0', $agenda->version);
    same([], $agenda->persons);
});
check('nur verwendete Kategorien, in gespeicherter Reihenfolge, nur id/name/color', static function () use ($agenda): void {
    same([
        ['id' => 'motion', 'name' => 'Antrag', 'color' => '#3B82F6'],
        ['id' => 'vote', 'name' => 'Abstimmung', 'color' => '#059669'],
    ], array_map(static fn (stdClass $t): array => (array) $t, $agenda->blockTypes));
});
check('Blöcke: Titel, Dauer, Kategorie, feste Startzeit; Notizen und Material leer', static function () use ($agenda): void {
    $b1 = $agenda->items[0];
    same(['id' => 'b1', 'type' => 'block', 'title' => 'Begrüßung', 'blockTypeId' => 'motion', 'duration' => 15, 'notes' => '',
        'material' => '', 'fixedStartTime' => '09:05'], (array) $b1);
    $b5 = $agenda->days[1]->items[0];
    same(['id' => 'b5', 'type' => 'block', 'title' => 'Abschluss', 'blockTypeId' => 'motion', 'duration' => 20, 'notes' => '',
        'material' => '', 'durationLocked' => true, 'parallel' => true], (array) $b5);
});
check('Gruppen und Breakouts: Struktur ja, Titel/Farbe/Kategorie nein', static function () use ($agenda): void {
    $g1 = $agenda->items[1];
    same('', $g1->title);
    same(null, $g1->blockTypeId);
    truthy(!property_exists($g1, 'color'), 'group color kept');
    same(false, $g1->durationLocked);
    same(30, $g1->duration);
    same('Rede', $g1->children[0]->title);
    $r1 = $agenda->items[2];
    same('', $r1->title);
    truthy(!property_exists($r1, 'color'), 'breakout color kept');
    same(2, $r1->lanes);
    same(['0' => 'Saal A', '1' => 'Saal B'], array_map('strval', (array) $r1->laneNames));
    same([0, 1], [$r1->children[0]->laneIndex, $r1->children[1]->laneIndex]);
    same(['Forum 1', 'Forum 2'], [$r1->children[0]->title, $r1->children[1]->title]);
});
check('Tage: IDs, Titel, Datum, Startzeit; sonst nichts', static function () use ($agenda): void {
    same(['id' => 'd1', 'title' => 'Tag 1'], (array) $agenda->days[0]);
    same(['id', 'title', 'date', 'startTime', 'items'], keys_of($agenda->days[1]));
    same(['d2', 'Tag 2', '2027-03-02', '10:00'], [$agenda->days[1]->id, $agenda->days[1]->title, $agenda->days[1]->date, $agenda->days[1]->startTime]);
});
check('Eingabe bleibt unverändert (neues Objekt)', static function () use ($input, $sample): void {
    session_agenda_data($input);
    same(encode(decode($sample)), encode($input));
});

echo "B) Allowlist\n";
check('genaue Schlüssel oben, im Kopf, in Kategorien, Tagen und Einträgen', static function () use ($agenda): void {
    same(['version', 'workshop', 'blockTypes', 'persons', 'items', 'days'], keys_of($agenda));
    same(['title', 'description', 'date', 'startTime'], keys_of($agenda->workshop));
    foreach ($agenda->blockTypes as $type) {
        same(['id', 'name', 'color'], keys_of($type));
    }
    foreach ($agenda->days as $index => $day) {
        same([], array_values(array_diff(keys_of($day), $index === 0 ? ['id', 'title'] : ['id', 'title', 'date', 'startTime', 'items'])), 'day keys');
    }
    foreach (all_items($agenda) as $item) {
        same([], array_values(array_diff(keys_of($item), ITEM_KEYS)), 'item keys of ' . $item->id);
    }
});
check('künftige Schlüssel fehlen überall', static function (): void {
    $data = decode('{"version":"1.0","futureTop":{"x":"FUTURE"},"workshop":{"title":"T","description":"","date":null,"startTime":null,"futureWs":"FUTURE"},'
        . '"blockTypes":[{"id":"a","name":"A","color":"#000000","futureType":"FUTURE"}],"persons":[],"futureList":["FUTURE"],'
        . '"items":[{"id":"x","type":"block","blockTypeId":"a","title":"X","duration":5,"notes":"","material":"","futureItem":"FUTURE",'
        . '"visibleTo":{"personIds":["p"]},"children":[{"id":"y","type":"block","blockTypeId":null,"title":"Y","duration":1,"notes":"","material":"","futureChild":"FUTURE"}]}],'
        . '"days":[{"id":"r","futureDay":"FUTURE"},{"id":"s","items":[],"futureDay":"FUTURE","futureObject":{"FUTURE":1}}]}');
    $out = encode(session_agenda_data($data));
    truthy(!str_contains($out, 'FUTURE') && !str_contains($out, 'future'), 'future key leaked: ' . $out);
});

echo "C) Robustheit\n";
check('kein Objekt, keine Liste, falsche Typen', static function (): void {
    foreach (['null', '"text"', '[]', '42', '{"items":"x","days":"y","blockTypes":"z","workshop":[]}'] as $raw) {
        $out = session_agenda_data(decode($raw));
        same([], $out->items, $raw);
        same('', $out->workshop->title, $raw);
        truthy(!property_exists($out, 'days'), 'days for ' . $raw);
    }
    $out = session_agenda_data(decode('{"items":[1,"a",null,{"id":5,"type":"weird","title":7,"duration":"15","children":"x",'
        . '"blockTypeId":3,"lanes":"2","laneIndex":1.5,"fixedStartTime":930,"durationLocked":"yes","notes":{"x":"GEHEIM"}}]}'));
    same(1, count($out->items));
    same(['id' => '', 'type' => 'block', 'title' => '', 'blockTypeId' => null, 'duration' => 0, 'notes' => '', 'material' => ''],
        (array) $out->items[0]);
});
check('Tiefe: Verschachtelung jenseits von 32 Ebenen fällt weg', static function (): void {
    $item = ['id' => 'leaf', 'type' => 'block', 'title' => 'GEHEIM-deep', 'duration' => 1];
    for ($i = 0; $i < 40; $i++) {
        $item = ['id' => 'g' . $i, 'type' => 'group', 'title' => 'x', 'duration' => 1, 'children' => [$item]];
    }
    $out = session_agenda_data(decode(encode(['items' => [$item]])));
    $depth = 0;
    $node = $out->items[0];
    while (isset($node->children[0])) {
        $node = $node->children[0];
        $depth++;
    }
    same(31, $depth, 'deepest kept level');
    truthy(!str_contains(encode($out), 'GEHEIM'), 'deep leaf kept');
});
check('Raumnamen: nur Schlüssel 0–99 mit Text, nur an Breakouts', static function (): void {
    $out = session_agenda_data(decode('{"items":[{"id":"r","type":"breakout","title":"","duration":5,"laneNames":{"0":"A","05":"B","100":"C","99":"D","x":"E","1":2},"children":[]},'
        . '{"id":"b","type":"block","title":"","duration":5,"laneNames":{"0":"GEHEIM"}}]}'));
    same(['0' => 'A', '99' => 'D'], array_map('strval', (array) $out->items[0]->laneNames));
    truthy(!property_exists($out->items[1], 'laneNames'), 'laneNames on a block');
});
check('Tage: einzelner Eintrag entfällt, ungültige ab Tag 2 entfallen, Tag 1 bleibt an seinem Platz', static function (): void {
    $single = session_agenda_data(decode('{"items":[],"days":[{"id":"d1","title":"Tag"}]}'));
    truthy(!property_exists($single, 'days'), 'single day kept');
    $out = session_agenda_data(decode('{"items":[],"days":[{"title":"kaputt"},"x",{"id":"d3","date":5,"startTime":null}]}'));
    same([['id' => 'day-1'], ['id' => 'd3', 'date' => null, 'startTime' => null, 'items' => []]],
        array_map(static fn (stdClass $d): array => (array) $d, $out->days));
});
check('doppelte Kategorie-ID nur einmal', static function (): void {
    $out = session_agenda_data(decode('{"blockTypes":[{"id":"a","name":"A","color":"#000000"},{"id":"a","name":"A2","color":"#111111"}],'
        . '"items":[{"id":"x","type":"block","blockTypeId":"a","title":"","duration":1}]}'));
    same([['id' => 'a', 'name' => 'A', 'color' => '#000000']], array_map(static fn (stdClass $t): array => (array) $t, $out->blockTypes));
});

echo "D) Schema und Semantik\n";
check('Beispiel: 0 Schemafehler, 0 Semantik-Verstöße', static function () use ($agenda): void {
    $errors = [];
    $schema = mcp_schema();
    mcp_schema_check(decode(encode($agenda)), $schema, $schema, 'data', $errors);
    same([], $errors, 'schema');
    same([], mcp_session_semantics(decode(encode($agenda)), []), 'semantics');
});
check('leere Daten: gültig', static function (): void {
    $errors = [];
    $schema = mcp_schema();
    $out = decode(encode(session_agenda_data(null)));
    mcp_schema_check($out, $schema, $schema, 'data', $errors);
    same([], $errors, 'schema');
});

echo "\n$pass passed, $fail failed\n";
exit($fail === 0 ? 0 : 1);
