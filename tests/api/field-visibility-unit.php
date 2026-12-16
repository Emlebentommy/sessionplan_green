<?php
/**
 * Unit- und Eigenschaftstests für die Feldsichtbarkeit
 * (api/_lib/field_visibility.php), ohne Server, ausgeführt von
 * tests/api/field-visibility.test.ts:
 *
 *   php tests/api/field-visibility-unit.php [Durchläufe] [Startwert]
 *
 *  A) Sichtbarkeit und Publikum (fail closed)
 *  B) Schwärzen: Definitionen und Werte auf allen Tagen und Ebenen
 *  C) Zusammenführen beim Schreiben (Positionen, Werte, Löschungen)
 *  D) Zugriffsregel (nur die Eigentümer*in ändert, wer etwas sieht)
 *  E) Eigenschaftstest mit Zufallsdaten: Das Zusammenführen verliert nie
 *     einen unsichtbaren Wert eines Eintrags, den es noch gibt, nimmt nie
 *     einen unsichtbaren Wert eines gelöschten Eintrags mit, und die
 *     schreibende Person sieht danach genau das, was sie geschickt hat.
 *  F) Werte entfernter Einträge (sessions.removed_hidden_values): Wer einen
 *     Eintrag löscht und das rückgängig macht, verliert nichts, was er nicht
 *     sehen konnte – auch als Eigenschaftstest.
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

/** JSON mit sortierten Objektschlüsseln (Reihenfolge der Schlüssel egal, Listen nicht). */
function canon(mixed $value): string
{
    $sort = static function (mixed $v) use (&$sort): mixed {
        if ($v instanceof stdClass) {
            $vars = get_object_vars($v);
            ksort($vars, SORT_STRING);
            return (object) array_map($sort, $vars);
        }
        return is_array($v) ? array_map($sort, $v) : $v;
    };
    return json_encode($sort($value), JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

function same(mixed $expected, mixed $actual, string $what = ''): void
{
    if (canon($expected) !== canon($actual)) {
        throw new RuntimeException(($what !== '' ? $what . ': ' : '') . 'expected ' . canon($expected) . ', got ' . canon($actual));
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

function copy_of(mixed $value): mixed
{
    return decode(json_encode($value, JSON_THROW_ON_ERROR | JSON_PRESERVE_ZERO_FRACTION));
}

/** Alle Einträge (alle Tage, alle Ebenen) nach ID. @return array<string,stdClass> */
function items_by_id(stdClass $data): array
{
    $out = [];
    field_visibility_walk_items($data, static function (stdClass $item) use (&$out): void {
        if (is_string($item->id ?? null) && !isset($out[$item->id])) {
            $out[$item->id] = $item;
        }
    });
    return $out;
}

/** @return list<string> */
function field_ids(stdClass $data): array
{
    return array_map(static fn ($f) => $f->id, is_array($data->fields ?? null) ? $data->fields : []);
}

const OWNER = 1;
const ANNA = 2;   // verknüpft mit p-anna (Team Technik)
const BEN = 3;    // verknüpft mit p-ben (kein Team)
const CARL = 4;   // kein Mitwirkender

function sample(): stdClass
{
    return decode(json_encode([
        'version' => '1.0',
        'workshop' => ['title' => 'Probe', 'description' => '', 'date' => null, 'startTime' => '09:00'],
        'blockTypes' => [],
        'persons' => [
            ['id' => 'p-anna', 'name' => 'Anna', 'color' => '#111111', 'teamId' => 't-tech', 'userId' => ANNA],
            ['id' => 'p-ben', 'name' => 'Ben', 'color' => '#222222', 'userId' => BEN],
            ['id' => 'p-cleo', 'name' => 'Cleo', 'color' => '#333333', 'teamId' => 't-tech'],
        ],
        'teams' => [['id' => 't-tech', 'name' => 'Technik', 'color' => '#0891B2']],
        'fields' => [
            ['id' => 'f-pub', 'name' => 'Öffentlich', 'type' => 'text'],
            ['id' => 'f-tech', 'name' => 'Regie', 'type' => 'longtext', 'visibleTo' => ['teamIds' => ['t-tech']]],
            ['id' => 'f-ben', 'name' => 'Ben', 'type' => 'text', 'visibleTo' => ['personIds' => ['p-ben']]],
            ['id' => 'f-owner', 'name' => 'Nur ich', 'type' => 'file', 'visibleTo' => new stdClass()],
        ],
        'items' => [
            ['id' => 'a', 'type' => 'block', 'title' => 'A', 'duration' => 10, 'notes' => '', 'material' => '', 'blockTypeId' => null,
                'fieldValues' => ['f-pub' => 'pub-a', 'f-tech' => 'GEHEIM-tech-a', 'f-ben' => 'GEHEIM-ben-a',
                    'f-owner' => [['attachmentId' => 'AAAAAAAAAAAAAAA1', 'name' => 'x.pdf', 'size' => 1, 'mime' => 'application/pdf']],
                    'f-gone' => 'GEHEIM-orphan-a']],
            ['id' => 'g', 'type' => 'group', 'title' => 'G', 'duration' => 10, 'notes' => '', 'material' => '', 'blockTypeId' => null,
                'children' => [
                    ['id' => 'g1', 'type' => 'block', 'title' => 'G1', 'duration' => 10, 'notes' => '', 'material' => '', 'blockTypeId' => null,
                        'fieldValues' => ['f-tech' => 'GEHEIM-tech-g1']],
                ]],
        ],
        'days' => [
            ['id' => 'd1', 'title' => 'Tag 1'],
            ['id' => 'd2', 'title' => 'Tag 2', 'items' => [
                ['id' => 'b', 'type' => 'block', 'title' => 'B', 'duration' => 5, 'notes' => '', 'material' => '', 'blockTypeId' => null,
                    'fieldValues' => ['f-ben' => 'GEHEIM-ben-b', 'f-pub' => 'pub-b']],
            ]],
        ],
    ], JSON_THROW_ON_ERROR));
}

function reader(stdClass $data, ?int $userId): stdClass
{
    return session_data_redact(copy_of($data), field_audience($data, $userId));
}

echo "A) Sichtbarkeit und Publikum\n";
check('ohne visibleTo für alle sichtbar, auch anonym', static function (): void {
    truthy(field_visible_for(decode('{"id":"f","name":"x","type":"text"}'), field_audience(null, null)), 'sichtbar');
});
check('{} und leere Listen: niemand (außer Eigentümer*in)', static function (): void {
    $audience = field_audience(sample(), ANNA);
    foreach (['{}', '{"personIds":[]}', '{"personIds":[],"teamIds":[]}'] as $v) {
        truthy(!field_visible_for(decode('{"id":"f","visibleTo":' . $v . '}'), $audience), $v);
    }
});
check('Person und Team treffen', static function (): void {
    $data = sample();
    truthy(field_visible_for($data->fields[1], field_audience($data, ANNA)), 'Anna über Team');
    truthy(!field_visible_for($data->fields[1], field_audience($data, BEN)), 'Ben nicht im Team');
    truthy(field_visible_for($data->fields[2], field_audience($data, BEN)), 'Ben als Person');
    truthy(!field_visible_for($data->fields[2], field_audience($data, CARL)), 'Carl nicht verknüpft');
    truthy(!field_visible_for($data->fields[1], field_audience($data, null)), 'anonym nie');
});
check('fehlerhaftes visibleTo: niemand (fail closed)', static function (): void {
    $audience = field_audience(sample(), ANNA);
    foreach (['null', '"t-tech"', '[]', '{"teamIds":"t-tech"}', '{"teamIds":["t-tech",1]}', '{"teamIds":["t-tech"],"x":1}',
        '{"teamIds":{"0":"t-tech"}}'] as $v) {
        truthy(!field_visible_for(decode('{"id":"f","visibleTo":' . $v . '}'), $audience), $v);
    }
    truthy(!field_visible_for('kaputt', $audience), 'kein Objekt');
});
check('Publikum: alle verknüpften Personen eines Kontos, 5.0 zählt als 5', static function (): void {
    $data = decode('{"persons":[{"id":"p1","userId":5,"teamId":"t1"},{"id":"p2","userId":5.0},{"id":"p3","userId":"5"},{"id":"p4","userId":6,"teamId":"t2"}]}');
    same(['persons' => ['p1' => true, 'p2' => true], 'teams' => ['t1' => true]], field_audience($data, 5));
    same(['persons' => [], 'teams' => []], field_audience($data, null));
});

echo "B) Schwärzen\n";
check('Eigentümer*in: alles unverändert (auch Werte ohne Feld)', static function (): void {
    $json = json_encode(sample(), JSON_THROW_ON_ERROR);
    same(decode($json), session_data_for_reader($json, 'owner', OWNER, OWNER));
});
check('Anna (Technik): Regie sichtbar mit visibleTo, Ben- und Eigentümer-Feld nicht', static function (): void {
    $count = 0;
    $json = json_encode(sample(), JSON_THROW_ON_ERROR);
    $data = session_data_for_reader($json, 'edit', ANNA, OWNER, $count);
    same(['f-pub', 'f-tech'], field_ids($data));
    same(2, $count, 'hiddenFieldCount');
    same(['teamIds' => ['t-tech']], $data->fields[1]->visibleTo);
    same(['f-pub' => 'pub-a', 'f-tech' => 'GEHEIM-tech-a'], $data->items[0]->fieldValues);
    same(['f-tech' => 'GEHEIM-tech-g1'], $data->items[1]->children[0]->fieldValues);
    same(['f-pub' => 'pub-b'], $data->days[1]->items[0]->fieldValues);
});
check('Carl (nicht verknüpft) und Lese-Recht: nur das öffentliche Feld', static function (): void {
    $data = session_data_for_reader(json_encode(sample(), JSON_THROW_ON_ERROR), 'view', CARL, OWNER);
    same(['f-pub'], field_ids($data));
    truthy(!property_exists($data->items[1]->children[0], 'fieldValues'), 'leere fieldValues entfallen');
    truthy(!str_contains(json_encode($data, JSON_THROW_ON_ERROR), 'GEHEIM'), 'kein Geheimnis');
});
check('öffentlich: ohne Einschränkungen und ohne userId', static function (): void {
    $json = json_encode(sample(), JSON_THROW_ON_ERROR);
    $data = session_public_data($json);
    same(['f-pub'], field_ids($data));
    $text = json_encode($data, JSON_THROW_ON_ERROR);
    truthy(!str_contains($text, 'GEHEIM') && !str_contains($text, 'userId') && !str_contains($text, 'visibleTo'), 'nichts Eingeschränktes');
    same(['pub-a', 'pub-b'], [$data->items[0]->fieldValues->{'f-pub'}, $data->days[1]->items[0]->fieldValues->{'f-pub'}]);
});
check('alle Felder unsichtbar: fields entfällt', static function (): void {
    $data = decode('{"fields":[{"id":"x","visibleTo":{}}],"items":[{"id":"i","fieldValues":{"x":"GEHEIM"}}]}');
    $out = session_data_redact($data, field_audience($data, CARL));
    truthy(!property_exists($out, 'fields') && !property_exists($out->items[0], 'fieldValues'), 'weg');
});
check('doppelte Feld-ID: eine unsichtbare Definition verbirgt alle (fail closed)', static function (): void {
    $data = decode('{"fields":[{"id":"x","name":"a"},{"id":"x","name":"b","visibleTo":{}}],"items":[{"id":"i","fieldValues":{"x":"GEHEIM"}}]}');
    $count = 0;
    $out = session_data_redact($data, field_audience($data, CARL), $count);
    same(2, $count);
    truthy(!str_contains(json_encode($out, JSON_THROW_ON_ERROR), 'GEHEIM'), 'kein Wert');
});
check('schneller Weg: ohne visibleTo byte-gleich (auch Werte ohne Feld)', static function (): void {
    $json = '{"fields":[{"id":"x","name":"a","type":"text"}],"items":[{"id":"i","fieldValues":{"x":"1","y":"2"}}]}';
    same(decode($json), session_data_for_reader($json, 'view', CARL, OWNER));
    same(decode($json), session_public_data($json));
});
check('Anhänge: nur erwähnte sichtbare', static function (): void {
    $json = json_encode(sample(), JSON_THROW_ON_ERROR);
    same([], session_visible_attachment_ids($json, ANNA, OWNER));
    same(null, session_visible_attachment_ids($json, OWNER, OWNER));
});

echo "C) Zusammenführen\n";
check('Anna bearbeitet sichtbare Werte: unsichtbare bleiben, Positionen stimmen', static function (): void {
    $stored = sample();
    $incoming = reader($stored, ANNA);
    $incoming->items[0]->fieldValues->{'f-pub'} = 'neu';
    $incoming->fields[] = decode('{"id":"f-new","name":"Neu","type":"text"}');
    session_merge_hidden_fields($stored, $incoming, ANNA);
    same(['f-pub', 'f-tech', 'f-ben', 'f-owner', 'f-new'], field_ids($incoming));
    same((object) (['f-pub' => 'neu'] + (array) sample()->items[0]->fieldValues), $incoming->items[0]->fieldValues, 'alle Werte von a');
    same('neu', $incoming->items[0]->fieldValues->{'f-pub'});
    same('GEHEIM-ben-a', $incoming->items[0]->fieldValues->{'f-ben'});
    same('GEHEIM-orphan-a', $incoming->items[0]->fieldValues->{'f-gone'}, 'Wert ohne Feld bleibt');
    same('GEHEIM-ben-b', $incoming->days[1]->items[0]->fieldValues->{'f-ben'});
    same(null, session_visibility_violation(sample(), $incoming));
});
check('verschobener Eintrag behält, gelöschter verliert seine Werte', static function (): void {
    $stored = sample();
    $incoming = reader($stored, CARL);
    $moved = $incoming->days[1]->items[0];          // b: von Tag 2 in die Gruppe
    $incoming->days[1]->items = [];
    $incoming->items[1]->children[] = $moved;
    array_shift($incoming->items);                  // a gelöscht
    session_merge_hidden_fields($stored, $incoming, CARL);
    same('GEHEIM-ben-b', $incoming->items[0]->children[1]->fieldValues->{'f-ben'});
    truthy(!str_contains(json_encode($incoming, JSON_THROW_ON_ERROR), 'GEHEIM-ben-a'), 'Werte von a weg');
    same(['f-pub', 'f-tech', 'f-ben', 'f-owner'], field_ids($incoming));
});
check('eingehende Definition/Werte mit unsichtbarer ID werden ignoriert', static function (): void {
    $stored = sample();
    $incoming = reader($stored, CARL);
    $incoming->fields[] = decode('{"id":"f-tech","name":"Gekapert","type":"text"}');
    $incoming->items[0]->fieldValues->{'f-tech'} = 'überschrieben';
    $incoming->items[] = decode('{"id":"neu","type":"block","fieldValues":{"f-ben":"untergeschoben"}}');
    session_merge_hidden_fields($stored, $incoming, CARL);
    same(sample()->fields, $incoming->fields);
    same('GEHEIM-tech-a', $incoming->items[0]->fieldValues->{'f-tech'});
    truthy(!property_exists($incoming->items[2], 'fieldValues'), 'neuer Eintrag ohne unsichtbaren Wert');
});
check('Positionen begrenzt aufs Listenende; fields fehlt eingehend', static function (): void {
    $stored = decode('{"fields":[{"id":"a"},{"id":"h1","visibleTo":{}},{"id":"b"},{"id":"h2","visibleTo":{}}],"items":[]}');
    $incoming = decode('{"fields":[{"id":"b"}],"items":[]}');
    session_merge_hidden_fields($stored, $incoming, CARL);
    same(['b', 'h1', 'h2'], field_ids($incoming));
    $incoming = decode('{"items":[]}');
    session_merge_hidden_fields($stored, $incoming, CARL);
    same(['h1', 'h2'], field_ids($incoming));
    $incoming = decode('{"items":[]}');
    session_merge_hidden_fields(decode('{"fields":[{"id":"a"}],"items":[]}'), $incoming, CARL);
    truthy(!property_exists($incoming, 'fields'), 'nichts erfunden');
});
check('doppelte Eintrags-IDs: Reihenfolge des Vorkommens', static function (): void {
    $stored = decode('{"fields":[{"id":"h","visibleTo":{}}],"items":[{"id":"x","fieldValues":{"h":"1"}},{"id":"x","fieldValues":{"h":"2"}}]}');
    $incoming = decode('{"items":[{"id":"x"},{"id":"x"},{"id":"x"}]}');
    session_merge_hidden_fields($stored, $incoming, CARL);
    same(['1', '2'], [$incoming->items[0]->fieldValues->h, $incoming->items[1]->fieldValues->h]);
    truthy(!property_exists($incoming->items[2], 'fieldValues'), 'drittes Vorkommen ohne Wert');
});

echo "D) Zugriffsregel\n";
$violation = static function (callable $edit, int $writer = ANNA): ?string {
    $stored = sample();
    $incoming = reader($stored, $writer);
    $edit($incoming);
    session_merge_hidden_fields($stored, $incoming, $writer);
    return session_visibility_violation($stored, $incoming);
};
check('erlaubt: unverändert, neues offenes Feld, sichtbares Feld löschen, Verknüpfung lösen', static function () use ($violation): void {
    same(null, $violation(static function (stdClass $d): void {}));
    same(null, $violation(static function (stdClass $d): void {
        $d->fields[] = decode('{"id":"neu","name":"Neu","type":"text"}');
    }));
    same(null, $violation(static function (stdClass $d): void {
        array_splice($d->fields, 1, 1); // Regie (für Anna sichtbar) löschen
    }));
    same(null, $violation(static function (stdClass $d): void {
        unset($d->persons[0]->userId);
    }));
    same(null, $violation(static function (stdClass $d): void {
        $d->fields[1]->visibleTo = decode('{"teamIds":["t-tech","t-tech"],"personIds":[]}'); // kanonisch gleich
    }));
});
check('verboten: visibleTo ändern, entfernen, hinzufügen', static function () use ($violation): void {
    same('changed', $violation(static function (stdClass $d): void {
        $d->fields[1]->visibleTo = decode('{"teamIds":["t-tech"],"personIds":["p-ben"]}');
    }));
    same('changed', $violation(static function (stdClass $d): void {
        unset($d->fields[1]->visibleTo);
    }));
    same('changed', $violation(static function (stdClass $d): void {
        $d->fields[0]->visibleTo = new stdClass();
    }));
    same('added', $violation(static function (stdClass $d): void {
        $d->fields[] = decode('{"id":"neu","name":"Neu","type":"text","visibleTo":{}}');
    }));
});
check('verboten: mehr Konten lesen (eigenes Konto verknüpfen, Team wechseln, neue Person)', static function () use ($violation): void {
    same('widened', $violation(static function (stdClass $d): void {
        $d->persons[2]->userId = CARL; // Cleo (Technik) mit Carl verknüpfen
    }, CARL));
    same('widened', $violation(static function (stdClass $d): void {
        $d->persons[1]->teamId = 't-tech'; // Ben ins Team Technik
    }, BEN));
    same('widened', $violation(static function (stdClass $d): void {
        $d->persons[] = decode('{"id":"p-carl","name":"Carl","color":"#444444","teamId":"t-tech","userId":4}');
    }, CARL));
    // Auch für Felder, die die schreibende Person gar nicht sieht:
    same('widened', $violation(static function (stdClass $d): void {
        $d->persons[0]->userId = CARL; // Anna-Person (für f-tech und Ben-Feld?) auf Carl umhängen
    }, CARL));
});
check('das Konto der Eigentümer*in zählt nicht als neues Publikum', static function (): void {
    $stored = sample();
    $incoming = reader($stored, CARL);
    $incoming->persons[2]->userId = OWNER; // Cleo (Technik) mit der Eigentümer*in verknüpfen
    session_merge_hidden_fields($stored, $incoming, CARL);
    same(null, session_visibility_violation($stored, $incoming, OWNER));
    same('widened', session_visibility_violation($stored, $incoming), 'ohne Eigentümer*in-ID streng');
});
check('Konten nur verlieren ist erlaubt (Team löschen, Person entfernen)', static function () use ($violation): void {
    same(null, $violation(static function (stdClass $d): void {
        $d->teams = [];
        foreach ($d->persons as $p) {
            unset($p->teamId);
        }
    }));
    same(null, $violation(static function (stdClass $d): void {
        array_pop($d->persons);
    }));
});
check('Feld-Limit zählt unsichtbare Felder', static function (): void {
    $stored = sample();
    $incoming = reader($stored, CARL);
    for ($i = 0; $i < 18; $i++) {
        $incoming->fields[] = decode('{"id":"n' . $i . '","name":"N","type":"text"}');
    }
    session_merge_hidden_fields($stored, $incoming, CARL);
    same(22, count($incoming->fields));
});

echo "F) Werte entfernter Einträge\n";
check('gemerkt werden nur eingeschränkte Werte und Werte ohne Feld entfernter Einträge', static function (): void {
    $stored = sample();
    $result = copy_of($stored);
    array_shift($result->items);                  // a entfernt
    $result->days[1]->items = [];                 // b entfernt
    $entries = removed_hidden_values_after_write([], $stored, $result, 1000);
    same(['a', 'b'], array_keys($entries));
    same((object) ['f-tech' => 'GEHEIM-tech-a', 'f-ben' => 'GEHEIM-ben-a', 'f-owner' => sample()->items[0]->fieldValues->{'f-owner'},
        'f-gone' => 'GEHEIM-orphan-a'], $entries['a']['v'], 'ohne f-pub');
    same((object) ['f-ben' => 'GEHEIM-ben-b'], $entries['b']['v']);
    same(1000, $entries['a']['at']);
    // Was wieder da ist, braucht niemand mehr; offene Werte allein werden nicht gemerkt.
    $back = removed_hidden_values_after_write($entries, $result, sample(), 2000);
    same([], array_keys($back));
    $open = decode('{"fields":[{"id":"o"}],"items":[{"id":"x","fieldValues":{"o":"1"}}]}');
    same([], removed_hidden_values_after_write([], $open, decode('{"items":[]}'), 1));
});
check('Rückgängig nach dem Löschen: Ben und Carl bekommen die unsichtbaren Werte zurück', static function (): void {
    foreach ([BEN, CARL] as $writer) {
        $stored = sample();
        $undoState = reader($stored, $writer);    // so steht es im Rückgängig-Stapel der Person
        $deleted = copy_of($undoState);
        array_shift($deleted->items);             // a gelöscht (mit Gruppe g bleibt)
        $deleted->items[0]->children = [];        // g1 gelöscht
        session_merge_hidden_fields($stored, $deleted, $writer);
        $entries = removed_hidden_values_after_write([], $stored, $deleted, 1000);
        $restored = copy_of($undoState);
        session_merge_hidden_fields($deleted, $restored, $writer, $entries);
        same(sample(), $restored, "Schreibende $writer");
        same([], array_keys(removed_hidden_values_after_write($entries, $deleted, $restored, 1001)), 'verbraucht');
    }
});
check('wer ein Feld sieht, entscheidet selbst über dessen Werte; Fremdes wird nicht untergeschoben', static function (): void {
    $stored = sample();
    $deleted = copy_of($stored);
    array_shift($deleted->items);
    $entries = removed_hidden_values_after_write([], $stored, $deleted, 1000);
    // Anna sieht f-tech und stellt a ohne f-tech-Wert wieder her: bleibt leer; f-ben/f-owner/f-gone kommen zurück.
    $restored = reader($stored, ANNA);
    unset($restored->items[0]->fieldValues->{'f-tech'});
    session_merge_hidden_fields($deleted, $restored, ANNA, $entries);
    truthy(!property_exists($restored->items[0]->fieldValues, 'f-tech'), 'f-tech bleibt gelöscht');
    same('GEHEIM-ben-a', $restored->items[0]->fieldValues->{'f-ben'});
    same('GEHEIM-orphan-a', $restored->items[0]->fieldValues->{'f-gone'});
    // Ein anderer neuer Eintrag bekommt nichts.
    $other = reader($stored, CARL);
    $other->items[0]->id = 'neu';
    session_merge_hidden_fields($deleted, $other, CARL, $entries);
    same((object) ['f-pub' => 'pub-a'], $other->items[0]->fieldValues);
});
check('abgelaufene, kaputte und zu viele Einträge fallen weg', static function (): void {
    $grace = sp_attachment_grace_seconds();
    $json = removed_hidden_values_encode([
        'alt' => ['at' => 1000, 'v' => (object) ['h' => 'x']],
        'neu' => ['at' => 1000 + $grace, 'v' => (object) ['h' => 'y']],
    ]);
    same(['neu'], array_keys(removed_hidden_values_decode($json, 1001 + $grace)));
    same(['alt', 'neu'], array_keys(removed_hidden_values_decode($json, 1000 + $grace)));
    same([], removed_hidden_values_decode('{kaputt', 1));
    same([], removed_hidden_values_decode('[1,2]', 1));
    same([], removed_hidden_values_decode('{"x":{"at":"1","v":{}}}', 1));
    same(null, removed_hidden_values_encode([]));
    $many = [];
    for ($i = 0; $i < SP_REMOVED_HIDDEN_MAX_ITEMS + 5; $i++) {
        $many['i' . $i] = ['at' => $i, 'v' => (object) ['h' => $i]];
    }
    $kept = removed_hidden_values_decode(removed_hidden_values_encode($many), 0);
    same(SP_REMOVED_HIDDEN_MAX_ITEMS, count($kept));
    truthy(!isset($kept['i0']) && isset($kept['i' . (SP_REMOVED_HIDDEN_MAX_ITEMS + 4)]), 'die ältesten fallen weg');
    $big = ['a' => ['at' => 1, 'v' => (object) ['h' => str_repeat('x', SP_SESSION_DATA_MAX)]], 'b' => ['at' => 2, 'v' => (object) ['h' => 'y']]];
    same(['b'], array_keys(removed_hidden_values_decode(removed_hidden_values_encode($big), 0)), 'Größe begrenzt');
});
$undoRuns = max(50, intdiv((int) ($argv[1] ?? 400), 2));
check("Eigenschaft: Löschen und Rückgängig stellt den Stand wieder her ($undoRuns Durchläufe)", static function () use ($undoRuns): void {
    mt_srand(((int) ($GLOBALS['argv'][2] ?? 20261216)) + 1);
    for ($run = 0; $run < $undoRuns; $run++) {
        [$stored, $writer] = random_session($run);
        $undoState = reader($stored, $writer);
        $deleted = copy_of($undoState);
        foreach (item_lists($deleted) as [$owner, $key]) {
            $list = $owner->{$key} ?? [];
            if ($list !== [] && mt_rand(0, 1) === 1) {
                array_splice($list, mt_rand(0, count($list) - 1), 1);
                $owner->{$key} = $list;
            }
        }
        session_merge_hidden_fields($stored, $deleted, $writer);
        $entries = removed_hidden_values_after_write([], $stored, $deleted, 1000);
        // Die gemerkten Werte reisen durch die Datenbank (JSON).
        $entries = removed_hidden_values_decode(removed_hidden_values_encode($entries), 1000);
        $restored = copy_of($undoState);
        session_merge_hidden_fields($deleted, $restored, $writer, $entries);
        same($stored, $restored, "run $run (Konto $writer)");
    }
});

echo "E) Eigenschaftstest (Zufallsdaten)\n";
$runs = (int) ($argv[1] ?? 400);
$seed = (int) ($argv[2] ?? 20261216);
check("$runs Durchläufe, Startwert $seed", static function () use ($runs, $seed): void {
    mt_srand($seed);
    for ($run = 0; $run < $runs; $run++) {
        [$stored, $writer] = random_session($run);
        $before = copy_of($stored);
        $incoming = reader($stored, $writer);
        $sent = random_edit($incoming, $run);
        $merged = copy_of($incoming);
        session_merge_hidden_fields($stored, $merged, $writer);
        same($before, $stored, "run $run: gespeicherte Daten unverändert");
        check_merge($stored, $sent, $merged, $writer, $run);
    }
});

/** @return array{0: stdClass, 1: int} */
function random_session(int $run): array
{
    $persons = [];
    $teams = [['id' => 't0', 'name' => 'T0', 'color' => '#000000'], ['id' => 't1', 'name' => 'T1', 'color' => '#000000']];
    for ($i = 0; $i < 5; $i++) {
        $person = ['id' => 'p' . $i, 'name' => 'P' . $i, 'color' => '#000000'];
        if (mt_rand(0, 2) > 0) {
            $person['teamId'] = 't' . mt_rand(0, 1);
        }
        if (mt_rand(0, 2) > 0) {
            $person['userId'] = 10 + $i;
        }
        $persons[] = $person;
    }
    $fields = [];
    for ($i = 0, $n = mt_rand(0, 8); $i < $n; $i++) {
        $field = ['id' => 'f' . $i, 'name' => 'F' . $i, 'type' => 'text'];
        $kind = mt_rand(0, 5);
        if ($kind === 1) {
            $field['visibleTo'] = ['personIds' => ['p' . mt_rand(0, 4)]];
        } elseif ($kind === 2) {
            $field['visibleTo'] = ['teamIds' => ['t' . mt_rand(0, 1)]];
        } elseif ($kind === 3) {
            $field['visibleTo'] = new stdClass();
        } elseif ($kind === 4) {
            $field['visibleTo'] = 'kaputt';
        }
        $fields[] = $field;
    }
    $ids = 0;
    $makeItems = static function (int $depth) use (&$makeItems, &$ids, $fields, $run): array {
        $items = [];
        for ($i = 0, $n = mt_rand(0, $depth === 0 ? 5 : 3); $i < $n; $i++) {
            $id = 'i' . ($ids++);
            $item = ['id' => $id, 'type' => 'block', 'title' => $id, 'duration' => 5, 'notes' => '', 'material' => '', 'blockTypeId' => null];
            $values = [];
            foreach ($fields as $field) {
                if (mt_rand(0, 1) === 1) {
                    $values[$field['id']] = 'v-' . $run . '-' . $id . '-' . $field['id'];
                }
            }
            if (mt_rand(0, 6) === 0) {
                $values['orphan'] = 'o-' . $id;
            }
            if ($values !== []) {
                $item['fieldValues'] = $values;
            }
            if ($depth < 2 && mt_rand(0, 3) === 0) {
                $item['type'] = 'group';
                $item['children'] = $makeItems($depth + 1);
            }
            $items[] = $item;
        }
        return $items;
    };
    $data = ['version' => '1.0', 'workshop' => ['title' => 'R'], 'blockTypes' => [], 'persons' => $persons, 'teams' => $teams,
        'items' => $makeItems(0)];
    if ($fields !== []) {
        $data['fields'] = $fields;
    }
    if (mt_rand(0, 1) === 1) {
        $data['days'] = [['id' => 'd0'], ['id' => 'd1', 'items' => $makeItems(0)]];
    }
    return [decode(json_encode($data, JSON_THROW_ON_ERROR)), 10 + mt_rand(0, 5)]; // Konto 15 ist mit niemandem verknüpft
}

/** Alle Listen von Einträgen (Wurzel, Tage, children) als Referenzen. @return list<array{0: stdClass, 1: string}> */
function item_lists(stdClass $data): array
{
    $lists = [[$data, 'items']];
    field_visibility_walk_items($data, static function (stdClass $item) use (&$lists): void {
        if (is_array($item->children ?? null)) {
            $lists[] = [$item, 'children'];
        }
    });
    foreach (is_array($data->days ?? null) ? $data->days : [] as $day) {
        if ($day instanceof stdClass && is_array($day->items ?? null)) {
            $lists[] = [$day, 'items'];
        }
    }
    return $lists;
}

/** Zufällige Änderungen wie im Planer (und ein paar unerlaubte Werte); liefert die gesendete Kopie. */
function random_edit(stdClass $data, int $run): stdClass
{
    for ($step = 0, $n = mt_rand(1, 6); $step < $n; $step++) {
        $lists = item_lists($data);
        [$owner, $key] = $lists[mt_rand(0, count($lists) - 1)];
        $list = $owner->{$key} ?? [];
        switch (mt_rand(0, 6)) {
            case 0: // Eintrag löschen
                if ($list !== []) {
                    array_splice($list, mt_rand(0, count($list) - 1), 1);
                }
                break;
            case 1: // Eintrag in eine andere Liste verschieben
                if ($list !== []) {
                    [$moved] = array_splice($list, mt_rand(0, count($list) - 1), 1);
                    $owner->{$key} = $list;
                    [$target, $targetKey] = $lists[mt_rand(0, count($lists) - 1)];
                    if ($target !== $moved) {
                        $targetList = $target->{$targetKey} ?? [];
                        array_splice($targetList, mt_rand(0, count($targetList)), 0, [$moved]);
                        $target->{$targetKey} = $targetList;
                        continue 2;
                    }
                    $list[] = $moved;
                }
                break;
            case 2: // neuer Eintrag
                $list[] = decode('{"id":"n' . $run . '-' . $step . '","type":"block","title":"neu","duration":1,"notes":"","material":"","blockTypeId":null}');
                break;
            case 3: // sichtbaren Wert ändern oder löschen
                $visible = field_ids($data);
                if ($list !== [] && $visible !== []) {
                    $item = $list[mt_rand(0, count($list) - 1)];
                    $fieldId = $visible[mt_rand(0, count($visible) - 1)];
                    if (!($item->fieldValues ?? null) instanceof stdClass) {
                        $item->fieldValues = new stdClass();
                    }
                    if (mt_rand(0, 1) === 1) {
                        $item->fieldValues->{$fieldId} = 'edit-' . $step;
                    } else {
                        unset($item->fieldValues->{$fieldId});
                    }
                }
                break;
            case 4: // neues offenes Feld oder sichtbares Feld löschen/umsortieren
                $fields = is_array($data->fields ?? null) ? $data->fields : [];
                $r = mt_rand(0, 2);
                if ($r === 0) {
                    $fields[] = decode('{"id":"nf' . $run . '-' . $step . '","name":"N","type":"text"}');
                } elseif ($fields !== [] && $r === 1) {
                    array_splice($fields, mt_rand(0, count($fields) - 1), 1);
                } elseif ($fields !== []) {
                    shuffle($fields);
                }
                $data->fields = $fields;
                break;
            case 5: // unerlaubt: Wert für ein Feld, das die Person nicht sieht
                if ($list !== []) {
                    $item = $list[mt_rand(0, count($list) - 1)];
                    if (!($item->fieldValues ?? null) instanceof stdClass) {
                        $item->fieldValues = new stdClass();
                    }
                    $item->fieldValues->{'f' . mt_rand(0, 7)} = 'eingeschmuggelt';
                }
                break;
            case 6: // Titel ändern
                if ($list !== []) {
                    $list[mt_rand(0, count($list) - 1)]->title = 't' . $step;
                }
                break;
        }
        $owner->{$key} = $list;
    }
    return copy_of($data);
}

function check_merge(stdClass $stored, stdClass $sent, stdClass $merged, int $writer, int $run): void
{
    $audience = field_audience($stored, $writer);
    $hiddenInfo = field_hidden_entries($stored->fields ?? null, $audience);
    $hidden = $hiddenInfo['ids'];
    $storedFields = is_array($stored->fields ?? null) ? array_values($stored->fields) : [];
    $storedIds = array_fill_keys(field_ids($stored), true);
    $visibleIds = array_diff_key($storedIds, $hidden);
    $newIds = array_diff_key(array_fill_keys(is_array($sent->fields ?? null) ? field_ids($sent) : [], true), $storedIds);

    // 1. Jede unsichtbare Definition ist unverändert da, in gespeicherter Reihenfolge.
    $mergedFields = is_array($merged->fields ?? null) ? $merged->fields : [];
    $hiddenDefs = array_values(array_intersect_key($storedFields, $hiddenInfo['indexes']));
    $mergedHidden = array_values(array_filter($mergedFields, static fn ($f) => isset($hidden[$f->id])));
    same($hiddenDefs, $mergedHidden, "run $run: unsichtbare Definitionen");
    // 2. Sichtbare Definitionen genau wie gesendet (ohne untergeschobene unsichtbare IDs).
    $sentVisible = array_values(array_filter(is_array($sent->fields ?? null) ? $sent->fields : [], static fn ($f) => !isset($hidden[$f->id])));
    same($sentVisible, array_values(array_filter($mergedFields, static fn ($f) => !isset($hidden[$f->id]))), "run $run: sichtbare Definitionen");

    $storedItems = items_by_id($stored);
    $sentItems = items_by_id($sent);
    $mergedItems = items_by_id($merged);
    same(array_keys($sentItems), array_keys($mergedItems), "run $run: dieselben Einträge");
    foreach ($mergedItems as $id => $item) {
        $values = ($item->fieldValues ?? null) instanceof stdClass ? get_object_vars($item->fieldValues) : [];
        $old = isset($storedItems[$id]) && ($storedItems[$id]->fieldValues ?? null) instanceof stdClass ? get_object_vars($storedItems[$id]->fieldValues) : [];
        $sentValues = ($sentItems[$id]->fieldValues ?? null) instanceof stdClass ? get_object_vars($sentItems[$id]->fieldValues) : [];
        foreach ($values + $old + $sentValues as $key => $_) {
            $key = (string) $key;
            if (isset($hidden[$key])) {
                // 3. Unsichtbare Werte: genau die gespeicherten (nie verloren, nie untergeschoben).
                same($old[$key] ?? null, $values[$key] ?? null, "run $run: $id.$key (unsichtbar)");
            } elseif (isset($visibleIds[$key]) || isset($newIds[$key])) {
                // 4. Sichtbare Werte: genau die gesendeten.
                same($sentValues[$key] ?? null, $values[$key] ?? null, "run $run: $id.$key (sichtbar)");
            } else {
                // 5. Werte ohne Feld: gesendet vor gespeichert.
                same($sentValues[$key] ?? $old[$key] ?? null, $values[$key] ?? null, "run $run: $id.$key (ohne Feld)");
            }
        }
    }
    // 6. Gelöschte Einträge nehmen keinen unsichtbaren Wert in andere mit.
    foreach ($storedItems as $id => $item) {
        if (!isset($mergedItems[$id]) && ($item->fieldValues ?? null) instanceof stdClass) {
            foreach (get_object_vars($item->fieldValues) as $key => $value) {
                if (isset($hidden[(string) $key])) {
                    truthy(!str_contains(json_encode($merged, JSON_THROW_ON_ERROR), json_encode($value, JSON_THROW_ON_ERROR)),
                        "run $run: Wert des gelöschten Eintrags $id bleibt weg");
                }
            }
        }
    }
    // 7. Danach sieht die schreibende Person genau das, was sie geschickt hat (ohne Untergeschobenes).
    $expected = copy_of($sent);
    field_visibility_walk_items($expected, static function (stdClass $item) use ($hidden): void {
        if (($item->fieldValues ?? null) instanceof stdClass) {
            foreach (array_keys(get_object_vars($item->fieldValues)) as $key) {
                if (isset($hidden[(string) $key])) {
                    unset($item->fieldValues->{$key});
                }
            }
            if (get_object_vars($item->fieldValues) === []) {
                unset($item->fieldValues);
            }
        }
    });
    // Ein leeres `fields` und ein fehlendes bedeuten dasselbe (keine eigenen Felder).
    $withoutEmptyFields = static function (mixed $data): mixed {
        if ($data instanceof stdClass && ($data->fields ?? null) === []) {
            unset($data->fields);
        }
        return $data;
    };
    same($withoutEmptyFields(session_data_redact($expected, $audience)),
        $withoutEmptyFields(session_data_redact(copy_of($merged), $audience)), "run $run: Rundreise");
    // 8. Ohne Änderung an Sichtbarkeit, Personen oder Teams: keine Verletzung der Zugriffsregel.
    same(null, session_visibility_violation($stored, $merged), "run $run: Zugriffsregel");
}

echo "\n$pass passed, $fail failed\n";
exit($fail === 0 ? 0 : 1);
