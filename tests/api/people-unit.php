<?php
/**
 * Unit- und Eigenschaftstests der Mitwirkenden für Konten mit Zugriff
 * (api/_lib/member_persons.php), ohne Server, ausgeführt von
 * tests/api/member-persons.test.ts:
 *
 *   php tests/api/people-unit.php [Anzahl Zufallsfälle]
 *      A) Fixtures Zusammenlegen (tests/api/fixtures/person-link/*.json; dieselben
 *         prüft der TypeScript-Spiegel in src/lib/personAccounts.ts)
 *      B) Fixtures Entfernen bei Zugriffsverlust (tests/api/fixtures/member-persons/*.json)
 *      C) Hilfsfunktionen: Farbe wie im Frontend, Name, neue IDs
 *      D) Anlegen: Reihenfolge, schon verknüpfte Konten, fehlerhaftes persons
 *      E) Öffentliche Daten ohne nirgends eingeplante Personen mit Konto
 *      F) Verlauf: person.merged steht immer für sich
 *      G) Eigenschaft: Anlegen und Entfernen ändern nie, wer eingeschränkte Felder liest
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
        echo "  FAIL $name: " . $e->getMessage() . ' (' . basename($e->getFile()) . ':' . $e->getLine() . ")\n";
    }
}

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

function same(mixed $expected, mixed $actual, string $what = ''): void
{
    if (canon($expected) !== canon($actual)) {
        throw new RuntimeException("$what\n    erwartet: " . canon($expected) . "\n    erhalten: " . canon($actual));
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

/** Tiefe Kopie über JSON (wie ein gespeicherter Stand). */
function copy_data(mixed $value): mixed
{
    return decode(json_encode($value, SP_JSON_FLAGS));
}

// ── A) Zusammenlegen ──────────────────────────────────────────────────────────

$linkFiles = glob(__DIR__ . '/fixtures/person-link/*.json') ?: [];
echo "A) Fixtures Zusammenlegen\n";
check('es gibt Fixtures', static function () use ($linkFiles): void {
    truthy(count($linkFiles) >= 15, 'nur ' . count($linkFiles) . ' Fixtures');
});
foreach ($linkFiles as $file) {
    $fx = decode((string) file_get_contents($file));
    check((string) $fx->name, static function () use ($fx): void {
        $data = copy_data($fx->input);
        $args = $fx->args;
        $ownerId = (int) $args->ownerId;
        $before = $data instanceof stdClass ? session_restricted_field_readers($data, $ownerId) : [];
        try {
            $result = session_data_link_person($data, (string) $args->personId, (int) $args->userId, (string) $args->accountName,
                (bool) $args->useAccountName);
        } catch (PersonLinkError $e) {
            truthy(isset($fx->error), 'unerwarteter Fehler ' . $e->getMessage());
            same($fx->error, $e->getMessage(), 'Fehler');
            same($fx->input, $data, 'Daten nach einem Fehler unverändert');
            return;
        }
        truthy(!isset($fx->error), 'Fehler ' . ($fx->error ?? '') . ' erwartet');
        same($fx->expected->data, $data, 'Daten');
        same($fx->expected->result, $result, 'Ergebnis');
        same($fx->expected->visibilityChanged, session_restricted_field_readers($data, $ownerId) !== $before, 'Sichtbarkeit geändert');
        // Ein zweiter Aufruf ändert nichts mehr.
        $again = copy_data($data);
        $second = session_data_link_person($again, (string) $args->personId, (int) $args->userId, (string) $args->accountName,
            (bool) $args->useAccountName);
        same(false, $second['changed'], 'zweiter Aufruf: changed');
        same($data, $again, 'zweiter Aufruf: Daten');
    });
}

// ── B) Entfernen bei Zugriffsverlust ──────────────────────────────────────────

$pruneFiles = glob(__DIR__ . '/fixtures/member-persons/*.json') ?: [];
echo "B) Fixtures Entfernen\n";
check('es gibt Fixtures', static function () use ($pruneFiles): void {
    truthy(count($pruneFiles) >= 8, 'nur ' . count($pruneFiles) . ' Fixtures');
});
foreach ($pruneFiles as $file) {
    $fx = decode((string) file_get_contents($file));
    check((string) $fx->name, static function () use ($fx): void {
        $data = copy_data($fx->input);
        $removed = session_data_prune_member_persons($data, array_map('intval', $fx->lost));
        same($fx->expected->data, $data, 'Daten');
        same($fx->expected->removed, $removed, 'entfernt');
    });
}

// ── C) Hilfsfunktionen ────────────────────────────────────────────────────────

echo "C) Hilfsfunktionen\n";
check('Farben wie AVATAR_COLORS in src/lib/userAvatar.ts', static function (): void {
    $source = (string) file_get_contents(__DIR__ . '/../../src/lib/userAvatar.ts');
    truthy(preg_match('/AVATAR_COLORS = \[(.*?)\] as const/s', $source, $m) === 1, 'AVATAR_COLORS nicht gefunden');
    preg_match_all("/'(#[0-9a-f]{6})'/", $m[1], $colors);
    same($colors[1], SP_AVATAR_COLORS, 'Farben');
    same('#1d4ed8', avatar_color(12), 'Farbe 12');
    same('#047857', avatar_color(13), 'Farbe 13');
    same('#be185d', avatar_color(11), 'Farbe 11');
});
check('Name aus dem Kontonamen: Leerraum zusammengefasst, höchstens 100 Zeichen', static function (): void {
    same('Anna Berg', person_name_from_account("  Anna \t  Berg \n"), 'Name');
    same(100, mb_strlen(person_name_from_account(str_repeat('ä', 150))), 'Länge');
    same(str_repeat('a', 99), person_name_from_account(str_repeat('a', 99) . '   b'), 'kein Leerraum am Ende nach dem Kürzen');
});
check('neue IDs: Format des Frontends, nie eine vergebene', static function (): void {
    $taken = [];
    for ($i = 0; $i < 200; $i++) {
        $id = person_new_id($taken);
        truthy(preg_match('/^\d{13}-[0-9a-z]{9}$/', $id) === 1, 'Format ' . $id);
        truthy(!isset($taken[$id]), 'doppelt ' . $id);
        $taken[$id] = true;
    }
});
check('vergebene IDs: Personen und alle Erwähnungen (auch gelöschter Personen)', static function (): void {
    $data = decode('{"persons":[{"id":"p1","name":"A","color":"#000"}],"items":[{"id":"i","personIds":["gone"],'
        . '"lanePersons":{"0":["lane"]},"children":[{"id":"c","personIds":["child"]}]}],'
        . '"days":[{"id":"d","items":[{"id":"j","personIds":["day2"]}]}],'
        . '"fields":[{"id":"f","visibleTo":{"personIds":["vis"]}},{"id":"g","visibleTo":"kaputt"}]}');
    $taken = array_keys(session_person_ids_taken($data));
    sort($taken);
    same(['child', 'day2', 'gone', 'lane', 'p1', 'vis'], $taken, 'vergeben');
});

// ── D) Anlegen ────────────────────────────────────────────────────────────────

echo "D) Anlegen\n";
check('hängt in der Reihenfolge an, überspringt verknüpfte Konten und Doppelte', static function (): void {
    $data = decode('{"persons":[{"id":"p","name":"Bea (Plan)","color":"#000","userId":7}],"items":[]}');
    $added = session_data_add_member_persons($data, [['id' => 9, 'name' => 'Zoe'], ['id' => 7, 'name' => 'Bea'],
        ['id' => 3, 'name' => ' Carl  Kurz '], ['id' => 9, 'name' => 'Zoe']]);
    same(['Zoe', 'Carl Kurz'], array_column($added, 'name'), 'angelegt');
    same([9, 3], array_column($added, 'userId'), 'Konten');
    same(3, count($data->persons), 'Anzahl');
    same((object) ['id' => $added[0]['id'], 'name' => 'Zoe', 'color' => avatar_color(9), 'userId' => 9], $data->persons[1], 'Person');
    same('p', $data->persons[0]->id, 'bestehende Person bleibt vorne');
});
check('legt persons an, wenn es fehlt; fehlerhaftes persons bleibt unverändert', static function (): void {
    $data = decode('{"items":[]}');
    same(1, count(session_data_add_member_persons($data, [['id' => 5, 'name' => 'Eva']])), 'angelegt');
    same(5, $data->persons[0]->userId, 'Konto');
    $bad = decode('{"persons":"x","items":[]}');
    same([], session_data_add_member_persons($bad, [['id' => 5, 'name' => 'Eva']]), 'nichts angelegt');
    same('x', $bad->persons, 'persons unverändert');
});
check('neue Person bekommt keine ID, die schon erwähnt ist', static function (): void {
    $data = decode('{"persons":[],"items":[{"id":"i","personIds":["x"]}]}');
    $added = session_data_add_member_persons($data, [['id' => 5, 'name' => 'Eva']]);
    truthy($added[0]['id'] !== 'x', 'ID wiederverwendet');
});
check('Eigentümer*in einer neuen Session', static function (): void {
    $data = new_session_data();
    truthy(session_data_with_owner_person($data, 4, 'Olga Owner'), 'nicht angelegt');
    same(['Olga Owner'], array_map(static fn (stdClass $p): string => $p->name, $data->persons), 'Personen');
    truthy(!session_data_with_owner_person($data, 4, 'Olga Owner'), 'doppelt angelegt');
    truthy(!session_data_with_owner_person('kaputt', 4, 'Olga'), 'kein Objekt');
});

// ── E) Öffentliche Daten ──────────────────────────────────────────────────────

echo "E) Öffentliche Daten\n";
check('ohne nirgends eingeplante Personen mit Konto; eingeplante, Team-Mitglieder und Personen ohne Konto bleiben', static function (): void {
    $data = decode('{"persons":['
        . '{"id":"a","name":"Eingeplant","color":"#000","userId":1},'
        . '{"id":"b","name":"Raum","color":"#000","userId":2},'
        . '{"id":"c","name":"Team","color":"#000","userId":3,"teamId":"t"},'
        . '{"id":"d","name":"Ohne Konto","color":"#000"},'
        . '{"id":"e","name":"Nirgends","color":"#000","userId":5},'
        . '{"id":"f","name":"Nur Freigabe","color":"#000","userId":6}],'
        . '"fields":[{"id":"x","visibleTo":{"personIds":["f"]}}],'
        . '"items":[{"id":"i","personIds":["a"],"children":[{"id":"r","lanePersons":{"1":["b"]}}]}]}');
    session_data_without_unassigned_accounts($data);
    same(['a', 'b', 'c', 'd'], array_map(static fn (stdClass $p): string => $p->id, $data->persons), 'Personen');
    $plain = decode('{"persons":[{"id":"d","name":"Ohne Konto","color":"#000"}],"items":[]}');
    $before = canon($plain);
    session_data_without_unassigned_accounts($plain);
    same($before, canon($plain), 'unverändert');
});

// ── F) Verlauf ────────────────────────────────────────────────────────────────

echo "F) Verlauf\n";
check('person.merged wird nie in ein Hinzufügen derselben Person verrechnet', static function (): void {
    $added = ['type' => 'person.added', 'name' => 'Anna', '_id' => 'p'];
    $merged = ['type' => 'person.merged', 'name' => 'Anna', 'account' => null, 'from' => ['Anna Berg'], '_a' => 7, '_id' => 'p'];
    $records = history_records_merge([$added], [$merged]);
    same(['person.added', 'person.merged'], array_column($records, 'type'), 'Records');
    same(null, history_record_merge_key($merged), 'Schlüssel');
    same(2, count(history_records_merge([$merged], [$merged])), 'zwei Zusammenlegungen bleiben zwei');
});
check('automatisch angelegt und wieder entfernt heben sich auf', static function (): void {
    $records = history_records_merge(member_person_records([['id' => 'p', 'name' => 'Bea']], []),
        member_person_records([], [['id' => 'p', 'name' => 'Bea']]));
    same([], $records, 'Records');
});
check('person.merged nennt das Konto nur für Mitglieder', static function (): void {
    $r = ['type' => 'person.merged', 'name' => 'Anna', 'account' => null, 'from' => ['Anna Berg'], '_a' => 7, '_id' => 'p'];
    $users = [7 => ['name' => 'Anna Berg', 'avatar' => null]];
    same('Anna Berg', history_record_resolve($r, $users, [7 => true])['account'], 'Mitglied');
    same(null, history_record_resolve($r, $users, [])['account'], 'kein Mitglied');
    same(['type', 'name', 'account', 'from'], array_keys(history_record_resolve($r, $users, [])), 'öffentliche Schlüssel');
});

// ── G) Eigenschaft: Sichtbarkeit unverändert ─────────────────────────────────

echo "G) Eigenschaft\n";
$runs = max(1, (int) ($argv[1] ?? 200));
check("Anlegen und Entfernen ändern nie, wer eingeschränkte Felder liest ($runs Fälle)", static function () use ($runs): void {
    mt_srand(4711);
    for ($run = 0; $run < $runs; $run++) {
        $teamIds = ['t1', 't2', 't3'];
        $persons = [];
        $personIds = [];
        $count = mt_rand(0, 7);
        for ($i = 0; $i < $count; $i++) {
            $person = ['id' => 'p' . $i, 'name' => 'P' . $i, 'color' => '#000000'];
            if (mt_rand(0, 2) > 0) {
                $person['userId'] = mt_rand(1, 6);
            }
            if (mt_rand(0, 3) === 0) {
                $person['teamId'] = $teamIds[mt_rand(0, 2)];
            }
            $persons[] = $person;
            $personIds[] = 'p' . $i;
        }
        $pick = static function (array $ids): array {
            $out = [];
            foreach ($ids as $id) {
                if (mt_rand(0, 3) === 0) {
                    $out[] = $id;
                }
            }
            return $out;
        };
        $refs = [...$personIds, 'gone-1'];
        $items = [];
        for ($i = 0; $i < mt_rand(0, 4); $i++) {
            $item = ['id' => 'i' . $i, 'personIds' => $pick($refs)];
            if (mt_rand(0, 2) === 0) {
                $item['lanePersons'] = (object) ['0' => $pick($refs)];
            }
            if (mt_rand(0, 2) === 0) {
                $item['children'] = [['id' => 'c' . $i, 'personIds' => $pick($refs)]];
            }
            $items[] = $item;
        }
        $fields = [];
        for ($i = 0; $i < mt_rand(0, 3); $i++) {
            $field = ['id' => 'f' . $i, 'name' => 'F', 'type' => 'longtext'];
            $mode = mt_rand(0, 3);
            if ($mode === 1) {
                $field['visibleTo'] = (object) ['personIds' => $pick($refs), 'teamIds' => $pick($teamIds)];
            } elseif ($mode === 2) {
                $field['visibleTo'] = (object) ['personIds' => $pick($refs)];
            } elseif ($mode === 3) {
                $field['visibleTo'] = 'kaputt';
            }
            $fields[] = $field;
        }
        $data = copy_data(['persons' => $persons, 'items' => $items, 'fields' => $fields,
            'teams' => array_map(static fn (string $t): array => ['id' => $t, 'name' => $t, 'color' => '#111111'], $teamIds)]);
        $ownerId = mt_rand(1, 6);
        $before = session_restricted_field_readers($data, $ownerId);
        $referenced = session_person_ids_referenced($data);
        $lost = $pick([1, 2, 3, 4, 5, 6]);
        $removed = session_data_prune_member_persons($data, $lost);
        foreach ($removed as $p) {
            truthy(!isset($referenced[$p['id']]), "Fall $run: erwähnte Person entfernt");
            truthy(in_array($p['userId'], $lost, true), "Fall $run: Person eines anderen Kontos entfernt");
        }
        foreach ($data->persons as $p) {
            $account = field_person_account($p);
            truthy(!($account !== null && in_array($account, $lost, true) && !isset($referenced[$p->id]) && person_without_team($p)),
                "Fall $run: entfernbare Person geblieben");
        }
        $gained = array_map(static fn (int $id): array => ['id' => $id, 'name' => 'K' . $id], $pick([1, 2, 3, 4, 5, 6, 7, 8]));
        session_data_add_member_persons($data, $gained);
        $accounts = [];
        foreach ($data->persons as $p) {
            $account = field_person_account($p);
            if ($account !== null && !in_array($account, array_column($persons, 'userId'), true)) {
                truthy(!isset($accounts[$account]), "Fall $run: Konto doppelt verknüpft");
                $accounts[$account] = true;
            }
        }
        same($before, session_restricted_field_readers($data, $ownerId), "Fall $run: Leserechte");
    }
});

echo "\n$pass bestanden, $fail fehlgeschlagen\n";
exit($fail === 0 ? 0 : 1);
