<?php
/**
 * Unit- und Eigenschaftstests für den Verlauf (api/_lib/history_diff.php und
 * die reinen Teile von api/_lib/history.php), ohne Server, ausgeführt von
 * tests/api/history.test.ts:
 *
 *   php tests/api/history-unit.php [Durchläufe] [Startwert]
 *
 *  A) Vergleich: jede Art von Änderung, lastModified zählt nicht, mehrere
 *     Tage, ein Ziehen = genau ein item.reordered, doppelte IDs, unbekannte
 *     Schlüssel, Listen, Felder (r-Kennzeichen), Budget → edit.bulk
 *  B) Zusammenfassen: Aufheben (10→15→10, hinzufügen+löschen, Link an→aus,
 *     Feld gesetzt+geleert …), Mengen, Begrenzung, nur Anschließendes wird
 *     verrechnet, Rückgängig nach Verschieben/Umsortieren, wann sich
 *     Änderungen verschiedener Personen in die Quere kommen; Eigenschaftstests:
 *     merge(diff(a,b), diff(b,c)) ≙ diff(a,c) (mit Verschieben) und
 *     merge(diff(a,b), diff(b,a)) = nichts für Zufallspläne
 *  C) Protokoll schwärzen: unsichtbare Felder, damals eingeschränkte und
 *     gelöschte Felder, Zähler, Eigentümer*in sieht alles
 *  D) Versionen schwärzen (Eigenschaftstest): Wer nicht Eigentümer*in ist,
 *     sieht keine Definition und keinen Wert eines Feldes, das damals oder
 *     heute für sie unsichtbar ist; auch nicht im Vergleich
 *  E) Wiederherstellen durch andere (Eigenschaftstest): unsichtbare Felder
 *     und ihre Werte bleiben unverändert; kein damals unsichtbarer Wert taucht
 *     auf; die Zugriffsregel greift weiter
 *  F) Inhalts-Hash, G) Live-Hinweise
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
            $vars = get_object_vars($v);
            ksort($vars, SORT_STRING);
            return (object) array_map($sort, $vars);
        }
        if (is_array($v) && !array_is_list($v)) {
            ksort($v, SORT_STRING);
        }
        return is_array($v) ? array_map($sort, $v) : $v;
    };
    return json_encode($sort($value), JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

function same(mixed $expected, mixed $actual, string $what = ''): void
{
    if (canon($expected) !== canon($actual)) {
        throw new RuntimeException(($what !== '' ? $what . ': ' : '') . "\n    expected " . canon($expected) . "\n    got      " . canon($actual));
    }
}

function truthy(bool $value, string $what): void
{
    if (!$value) {
        throw new RuntimeException($what);
    }
}

function decode(string $json): stdClass
{
    $value = json_decode($json, false, 512, JSON_THROW_ON_ERROR);
    if (!$value instanceof stdClass) {
        throw new RuntimeException('kein Objekt');
    }
    return $value;
}

function copy_of(mixed $value): mixed
{
    return json_decode(json_encode($value, JSON_THROW_ON_ERROR), false, 512, JSON_THROW_ON_ERROR);
}

/** Records ohne interne Schlüssel. @param list<array<string,mixed>> $records */
function pub(array $records): array
{
    return array_map('history_record_public', $records);
}

function plan(array $extra = []): stdClass
{
    return decode(json_encode(array_merge([
        'version' => '1.0',
        'workshop' => ['title' => 'Plan', 'description' => '', 'date' => null, 'startTime' => '09:00', 'lastModified' => '2026-01-01T00:00:00Z'],
        'blockTypes' => [['id' => 'motion', 'name' => 'Antrag', 'color' => '#3B82F6'], ['id' => 'vote', 'name' => 'Abstimmung', 'color' => '#059669']],
        'persons' => [],
        'items' => [],
    ], $extra), JSON_THROW_ON_ERROR));
}

function blk(string $id, array $extra = []): array
{
    return array_merge(['id' => $id, 'type' => 'block', 'title' => $id, 'duration' => 10, 'notes' => '', 'blockTypeId' => null], $extra);
}

const ANNA = 11;   // im Publikum von f-team (Team t1) und f-anna
const BEN = 12;    // in keinem Publikum
const OWNER = 1;

$iterations = max(1, (int) ($argv[1] ?? 200));
$seed = (int) ($argv[2] ?? random_int(1, 1_000_000));
mt_srand($seed);
echo "history-unit: $iterations Durchläufe, Startwert $seed\n";

// ── A) Vergleich ─────────────────────────────────────────────────────────────
echo "A) Vergleich\n";

check('nichts geändert, nur lastModified → keine Änderung', function (): void {
    $a = plan(['items' => [blk('a')]]);
    $b = copy_of($a);
    $b->workshop->lastModified = '2026-12-16T10:00:00Z';
    same([], history_diff($a, $b));
});

check('Eintrag hinzugefügt (mit Kindern einzeln), gelöscht, Titel, Dauer, Kategorie, Startzeit', function (): void {
    $a = plan(['items' => [blk('a', ['title' => 'Begrüssung']), blk('x'), blk('g', ['type' => 'group', 'children' => [blk('g1')]])]]);
    $b = plan(['items' => [
        blk('a', ['title' => 'Begrüßung', 'duration' => 15, 'blockTypeId' => 'motion', 'fixedStartTime' => '12:30']),
        blk('n', ['type' => 'group', 'title' => 'Neu', 'children' => [blk('n1', ['title' => 'Kind'])]]),
    ]]);
    same([
        ['type' => 'item.title', 'itemId' => 'a', 'from' => 'Begrüssung', 'to' => 'Begrüßung'],
        ['type' => 'item.duration', 'itemId' => 'a', 'title' => 'Begrüßung', 'from' => 10, 'to' => 15],
        ['type' => 'item.category', 'itemId' => 'a', 'title' => 'Begrüßung', 'from' => null, 'to' => 'Antrag'],
        ['type' => 'item.startTime', 'itemId' => 'a', 'title' => 'Begrüßung', 'from' => null, 'to' => '12:30'],
        ['type' => 'item.added', 'itemId' => 'n', 'itemType' => 'group', 'title' => 'Neu', 'parentTitle' => null],
        ['type' => 'item.added', 'itemId' => 'n1', 'itemType' => 'block', 'title' => 'Kind', 'parentTitle' => 'Neu'],
        ['type' => 'item.removed', 'itemId' => 'x', 'itemType' => 'block', 'title' => 'x'],
        ['type' => 'item.removed', 'itemId' => 'g', 'itemType' => 'group', 'title' => 'g'],
        ['type' => 'item.removed', 'itemId' => 'g1', 'itemType' => 'block', 'title' => 'g1'],
    ], pub(history_diff($a, $b)));
});

check('Notizen, Material, Farbe, Räume nur „geändert“; nie Werte', function (): void {
    $a = plan(['items' => [blk('a', ['notes' => 'alt']), blk('r', ['type' => 'breakout', 'lanes' => 2, 'children' => []])]]);
    $b = plan(['items' => [blk('a', ['notes' => 'GEHEIM', 'material' => 'Stifte', 'color' => '#ff0000']),
        blk('r', ['type' => 'breakout', 'lanes' => 3, 'laneNames' => ['0' => 'Saal'], 'sameInAllBreakouts' => true, 'children' => []])]]);
    $records = history_diff($a, $b);
    same([
        ['type' => 'item.notes', 'itemId' => 'a', 'title' => 'a'],
        ['type' => 'item.material', 'itemId' => 'a', 'title' => 'a'],
        ['type' => 'item.color', 'itemId' => 'a', 'title' => 'a'],
        ['type' => 'item.roomNames', 'itemId' => 'r', 'title' => 'r'],
        ['type' => 'item.rooms', 'itemId' => 'r', 'title' => 'r', 'from' => 2, 'to' => 3],
        ['type' => 'item.sameInAllRooms', 'itemId' => 'r', 'title' => 'r', 'to' => true],
    ], pub($records));
    truthy(!str_contains(json_encode($records, JSON_THROW_ON_ERROR), 'GEHEIM') && !str_contains(json_encode($records, JSON_THROW_ON_ERROR), 'Stifte'), 'Werte gespeichert');
});

check('ein Ziehen ergibt genau ein item.reordered; Verschieben in eine Gruppe und an einen anderen Tag', function (): void {
    $ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    $a = plan(['items' => array_map(static fn ($id) => blk($id), $ids)]);
    $b = plan(['items' => array_map(static fn ($id) => blk($id), ['a', 'e', 'b', 'c', 'd', 'f'])]);
    same([['type' => 'item.reordered', 'itemId' => 'e', 'title' => 'e']], pub(history_diff($a, $b)));
    $days = [['id' => 'd1', 'title' => 'Montag'], ['id' => 'd2', 'title' => 'Dienstag', 'items' => []]];
    $a = plan(['items' => [blk('a'), blk('g', ['type' => 'group', 'title' => 'Anträge', 'children' => []])], 'days' => $days]);
    $days2 = $days;
    $days2[1]['items'] = [blk('a')];
    $b = plan(['items' => [blk('g', ['type' => 'group', 'title' => 'Anträge', 'children' => []])], 'days' => $days2]);
    same([['type' => 'item.moved', 'itemId' => 'a', 'title' => 'a', 'fromParentTitle' => null, 'toParentTitle' => null,
        'toDay' => ['id' => 'd2', 'index' => 2, 'title' => 'Dienstag']]], pub(history_diff($a, $b)));
    $c = plan(['items' => [blk('g', ['type' => 'group', 'title' => 'Anträge', 'children' => [blk('a')]])], 'days' => $days]);
    same([['type' => 'item.moved', 'itemId' => 'a', 'title' => 'a', 'fromParentTitle' => null, 'toParentTitle' => 'Anträge',
        'toDay' => ['id' => 'd1', 'index' => 1, 'title' => 'Montag']]], pub(history_diff($b, $c)));
});

check('Raumwechsel im Breakout, Mitwirkende, unbekannte Schlüssel, doppelte IDs', function (): void {
    $persons = [['id' => 'p1', 'name' => 'Anna', 'color' => '#111111'], ['id' => 'p2', 'name' => 'Ben', 'color' => '#222222']];
    $a = plan(['persons' => $persons, 'items' => [
        blk('r', ['type' => 'breakout', 'title' => 'Foren', 'lanes' => 2, 'children' => [blk('c', ['laneIndex' => 0])]]),
        blk('x', ['personIds' => ['p1']]), blk('x', ['title' => 'Duplikat']),
    ]]);
    $b = plan(['persons' => $persons, 'items' => [
        blk('r', ['type' => 'breakout', 'title' => 'Foren', 'lanes' => 2, 'children' => [blk('c', ['laneIndex' => 1])]]),
        blk('x', ['personIds' => ['p2'], 'futureKey' => 1]),
    ]]);
    same([
        ['type' => 'item.moved', 'itemId' => 'c', 'title' => 'c', 'fromParentTitle' => 'Foren', 'toParentTitle' => 'Foren', 'toRoom' => 2],
        ['type' => 'item.persons', 'itemId' => 'x', 'title' => 'x', 'added' => ['Ben'], 'removed' => ['Anna']],
        ['type' => 'item.other', 'itemId' => 'x', 'title' => 'x'],
    ], pub(history_diff($a, $b)));
});

check('Session, Tage, Listen, Einstellungen', function (): void {
    $a = plan([
        'persons' => [['id' => 'p1', 'name' => 'Anna', 'color' => '#111111', 'teamId' => 't1'], ['id' => 'p2', 'name' => 'Ben', 'color' => '#222222']],
        'teams' => [['id' => 't1', 'name' => 'Technik', 'color' => '#000000'], ['id' => 't2', 'name' => 'Regie', 'color' => '#000000']],
        'days' => [['id' => 'd1', 'title' => 'Tag A'], ['id' => 'd2', 'title' => 'Tag B', 'startTime' => '09:00', 'items' => []]],
    ]);
    $b = copy_of($a);
    $b->workshop->title = 'Neuer Titel';
    $b->workshop->startTime = '09:30';
    $b->workshop->description = 'GEHEIME BESCHREIBUNG';
    $b->days[1]->startTime = '10:00';
    $b->days[1]->title = 'Dienstag';
    $b->days[] = decode('{"id":"d3","title":"","items":[]}');
    $b->persons[0]->teamId = 't2';
    $b->persons[0]->userId = 5;
    $b->persons[1]->name = 'Benedikt';
    $b->blockTypes[0]->defaultDuration = 30;
    $b->builtinFields = decode('{"material":{"enabled":true},"notes":{"width":"half"}}');
    $b->layout = decode('{"wide":true}');
    $day1 = ['id' => 'd1', 'index' => 1, 'title' => 'Tag A'];
    same([
        ['type' => 'session.title', 'from' => 'Plan', 'to' => 'Neuer Titel'],
        ['type' => 'session.description', 'day' => $day1],
        ['type' => 'session.startTime', 'from' => '09:00', 'to' => '09:30', 'day' => $day1],
        ['type' => 'day.renamed', 'from' => 'Tag B', 'to' => 'Dienstag'],
        ['type' => 'session.startTime', 'from' => '09:00', 'to' => '10:00', 'day' => ['id' => 'd2', 'index' => 2, 'title' => 'Dienstag']],
        ['type' => 'day.added', 'day' => ['id' => 'd3', 'index' => 3, 'title' => null]],
        ['type' => 'category.defaultDuration', 'name' => 'Antrag', 'from' => null, 'to' => 30],
        ['type' => 'person.team', 'name' => 'Anna', 'from' => 'Technik', 'to' => 'Regie'],
        ['type' => 'person.linked', 'name' => 'Anna', 'account' => null],
        ['type' => 'person.renamed', 'from' => 'Ben', 'to' => 'Benedikt'],
        ['type' => 'builtin.material', 'to' => true],
        ['type' => 'builtin.width', 'field' => 'notes'],
        ['type' => 'layout.wide', 'to' => true],
    ], pub(history_diff($a, $b)));
});

check('Felder: hinzugefügt, umbenannt, Sichtbarkeit; Werte nur gesetzt/geändert/geleert mit Feld-ID und r', function (): void {
    $a = plan(['fields' => [['id' => 'f1', 'name' => 'Raum', 'type' => 'longtext'], ['id' => 'f2', 'name' => 'Regie', 'type' => 'longtext', 'visibleTo' => ['teamIds' => ['t1']]]],
        'items' => [blk('a', ['fieldValues' => ['f1' => 'Saal 1', 'f2' => 'GEHEIM']]), blk('b', ['fieldValues' => ['f1' => 'Foyer']])]]);
    $b = copy_of($a);
    $b->fields[0]->name = 'Ort';
    $b->fields[1]->visibleTo = decode('{"teamIds":["t1","t2"]}');
    $b->fields[] = decode('{"id":"f3","name":"Link","type":"link"}');
    $b->items[0]->fieldValues->f2 = 'NOCH GEHEIMER';
    unset($b->items[0]->fieldValues->f1);
    $b->items[1]->fieldValues->f3 = [decode('{"url":"https://example.org"}')];
    $records = history_diff($a, $b);
    same([
        ['type' => 'item.field', 'itemId' => 'a', 'title' => 'a', 'field' => 'Ort', 'change' => 'cleared', '_f' => 'f1', '_r' => 0],
        ['type' => 'item.field', 'itemId' => 'a', 'title' => 'a', 'field' => 'Regie', 'change' => 'changed', '_f' => 'f2', '_r' => 1],
        ['type' => 'item.field', 'itemId' => 'b', 'title' => 'b', 'field' => 'Link', 'change' => 'set', '_f' => 'f3', '_r' => 0],
        ['type' => 'field.renamed', 'from' => 'Raum', 'to' => 'Ort', '_f' => 'f1', '_r' => 0],
        ['type' => 'field.visibility', 'name' => 'Regie', '_f' => 'f2', '_r' => 1],
        ['type' => 'field.added', 'name' => 'Link', '_f' => 'f3', '_r' => 0],
    ], array_map(static fn (array $r): array => array_diff_key($r, ['_h' => 1, '_id' => 1]), $records));
    truthy(!str_contains(json_encode($records, JSON_THROW_ON_ERROR), 'GEHEIM'), 'Feldwert gespeichert');
});

check('Plan bekommt einen zweiten Tag: Einträge des ersten Tags gelten nicht als verschoben', function (): void {
    $a = plan(['items' => [blk('a'), blk('b')]]);
    $b = plan(['items' => [blk('a'), blk('b')], 'days' => [['id' => 'd1', 'title' => ''], ['id' => 'd2', 'title' => '', 'items' => []]]]);
    same(['day.renamed', 'day.added'], array_column(history_diff($a, $b), 'type'));
});

check('Budget überschritten → eine Sammeländerung edit.bulk', function (): void {
    $items = [];
    for ($i = 0; $i < 600; $i++) {
        $items[] = blk('i' . $i);
    }
    $a = plan(['items' => $items]);
    $b = copy_of($a);
    foreach ($b->items as $item) {
        $item->duration = 11;
    }
    same([['type' => 'edit.bulk', 'itemsFrom' => 600, 'itemsTo' => 600]], history_diff($a, $b, 0.0));
    same(600, count(history_diff($a, $b)));
});

// ── B) Zusammenfassen ────────────────────────────────────────────────────────
echo "B) Zusammenfassen\n";

/** Fasst eine Folge von Ständen zusammen (wie nacheinander gespeichert). */
function merged_chain(stdClass ...$states): array
{
    $records = [];
    for ($i = 1; $i < count($states); $i++) {
        $records = history_records_merge($records, history_diff($states[$i - 1], $states[$i]));
    }
    return $records;
}

check('10 → 15 → 20 wird 10 → 20; 10 → 15 → 10 verschwindet', function (): void {
    $a = plan(['items' => [blk('a')]]);
    $b = plan(['items' => [blk('a', ['duration' => 15])]]);
    $c = plan(['items' => [blk('a', ['duration' => 20])]]);
    same([['type' => 'item.duration', 'itemId' => 'a', 'title' => 'a', 'from' => 10, 'to' => 20]], pub(merged_chain($a, $b, $c)));
    same([], merged_chain($a, $b, $a));
});

check('hinzugefügt + geändert = hinzugefügt (mit neuem Titel); hinzugefügt + gelöscht = nichts', function (): void {
    $a = plan();
    $b = plan(['items' => [blk('n', ['title' => 'Neuer Block'])]]);
    $c = plan(['items' => [blk('n', ['title' => 'Begrüßung', 'duration' => 30, 'notes' => 'x'])]]);
    same([['type' => 'item.added', 'itemId' => 'n', 'itemType' => 'block', 'title' => 'Begrüßung', 'parentTitle' => null]], pub(merged_chain($a, $b, $c)));
    same([], merged_chain($a, $b, $c, $a));
});

check('gelöscht + wiederhergestellt (Rückgängig) hebt sich auf', function (): void {
    $a = plan(['items' => [blk('a'), blk('g', ['type' => 'group', 'children' => [blk('g1')]])]]);
    $b = plan(['items' => [blk('a')]]);
    same([], merged_chain($a, $b, $a));
});

check('Mitwirkende: Mengen werden verrechnet', function (): void {
    $persons = [['id' => '1', 'name' => 'Anna', 'color' => '#1'], ['id' => '2', 'name' => 'Ben', 'color' => '#2'], ['id' => 'p3', 'name' => 'Cleo', 'color' => '#3']];
    $a = plan(['persons' => $persons, 'items' => [blk('a', ['personIds' => ['1']])]]);
    $b = plan(['persons' => $persons, 'items' => [blk('a', ['personIds' => ['1', '2']])]]);
    $c = plan(['persons' => $persons, 'items' => [blk('a', ['personIds' => ['2', 'p3']])]]);
    same([['type' => 'item.persons', 'itemId' => 'a', 'title' => 'a', 'added' => ['Ben', 'Cleo'], 'removed' => ['Anna']]], pub(merged_chain($a, $b, $c)));
    same([], merged_chain($a, $b, $a));
});

check('Feldwert gesetzt + geleert = nichts; geleert + gesetzt = geändert', function (): void {
    $fields = [['id' => 'f1', 'name' => 'Raum', 'type' => 'longtext']];
    $a = plan(['fields' => $fields, 'items' => [blk('a')]]);
    $b = plan(['fields' => $fields, 'items' => [blk('a', ['fieldValues' => ['f1' => 'Saal']])]]);
    same([], merged_chain($a, $b, $a));
    same(['changed'], array_column(merged_chain($b, $a, plan(['fields' => $fields, 'items' => [blk('a', ['fieldValues' => ['f1' => 'Foyer']])]])), 'change'));
});

check('Freigaben und Links: an → aus = nichts, aus → an = erneuert, Stufen netto', function (): void {
    $added = ['type' => 'share.added', 'permission' => 'view', '_u' => 7];
    $changed = ['type' => 'share.changed', 'from' => 'view', 'to' => 'edit', '_u' => 7];
    $removed = ['type' => 'share.removed', '_p' => 'edit', '_u' => 7];
    same([['type' => 'share.added', 'permission' => 'edit', 'name' => null, '_u' => 7]], history_records_merge([$added], [$changed]));
    same([], history_records_merge(history_records_merge([$added], [$changed]), [$removed]));
    same([['type' => 'share.changed', 'from' => 'view', 'to' => 'edit', 'name' => null, '_u' => 7]],
        history_records_merge([['type' => 'share.removed', '_p' => 'view', '_u' => 7]], [['type' => 'share.added', 'permission' => 'edit', '_u' => 7]]));
    $on = ['type' => 'link.public', 'action' => 'enabled', '_h' => [null, 'aaa']];
    $off = ['type' => 'link.public', 'action' => 'disabled', '_h' => ['aaa', null]];
    $onAgain = ['type' => 'link.public', 'action' => 'enabled', '_h' => [null, 'bbb']];
    same([], history_records_merge([$on], [$off]));
    same(['renewed'], array_column(history_records_merge([$off], [$onAgain]), 'action'));
});

check('Konto verknüpft und wieder gelöst = nichts; Live wird angehängt', function (): void {
    $a = plan(['persons' => [['id' => 'p1', 'name' => 'Anna', 'color' => '#1']]]);
    $b = copy_of($a);
    $b->persons[0]->userId = 5;
    $c = copy_of($b);
    $c->persons[0]->userId = 6;
    same([], merged_chain($a, $b, $a));
    same([['type' => 'person.linked', 'name' => 'Anna', 'account' => null]], pub(merged_chain($a, $b, $c)));
    same(2, count(history_records_merge([['type' => 'live.started']], [['type' => 'live.started']])));
});

check('Verrechnet wird nur, was anschließt: fremde Änderung dazwischen → beide Records bleiben (10→15, [15→45], 45→10)', function (): void {
    $a = plan(['items' => [blk('a')]]);
    $b = plan(['items' => [blk('a', ['duration' => 15])]]);
    $c = plan(['items' => [blk('a', ['duration' => 45])]]);
    // Erik: a→b; Olga: b→c (anderer Eintrag); Erik: c→a – Eriks Eintrag darf nicht als „aufgehoben“ verschwinden.
    $erik = history_records_merge(history_diff($a, $b), history_diff($c, $a));
    same([
        ['type' => 'item.duration', 'itemId' => 'a', 'title' => 'a', 'from' => 10, 'to' => 15],
        ['type' => 'item.duration', 'itemId' => 'a', 'title' => 'a', 'from' => 45, 'to' => 10],
    ], pub($erik));
    // Ein weiterer eigener Schritt schließt an den letzten an.
    $d = plan(['items' => [blk('a', ['duration' => 20])]]);
    same([10, 45], array_column(pub(history_records_merge($erik, history_diff($a, $d))), 'from'));
    // Verschieben: Erik legt x in G, Olga holt es heraus, Erik legt es wieder hinein → zwei Records.
    $g = static fn (array $children, array $items = []) => plan(['items' => [blk('g', ['type' => 'group', 'title' => 'G', 'children' => $children]), ...$items]]);
    $moved = history_records_merge(history_diff($g([], [blk('x')]), $g([blk('x')])), history_diff($g([], [blk('x')]), $g([blk('x')])));
    same(['item.moved', 'item.moved'], array_column(pub($moved), 'type'));
});

check('Rückgängig nach Verschieben und Umsortieren hinterlässt nichts (Gruppe, Reihenfolge, Raum, Breakout, Tage, Listen)', function (): void {
    $base = plan([
        'persons' => [['id' => 'p1', 'name' => 'Anna', 'color' => '#1'], ['id' => 'p2', 'name' => 'Ben', 'color' => '#2']],
        'fields' => [['id' => 'f1', 'name' => 'Eins', 'type' => 'longtext'], ['id' => 'f2', 'name' => 'Zwei', 'type' => 'longtext']],
        'days' => [['id' => 'd1', 'title' => 'Mo'], ['id' => 'd2', 'title' => 'Di', 'items' => []], ['id' => 'd3', 'title' => 'Mi', 'items' => []]],
        'items' => [blk('a'), blk('b'), blk('c'), blk('g', ['type' => 'group', 'title' => 'G', 'children' => [blk('x'), blk('y')]]),
            blk('br', ['type' => 'breakout', 'title' => 'BR', 'lanes' => 3, 'children' => [blk('r1', ['laneIndex' => 0]), blk('r2', ['laneIndex' => 1])]])],
    ]);
    $variants = [
        'umsortiert' => static function (stdClass $p): void {
            [$p->items[0], $p->items[1]] = [$p->items[1], $p->items[0]];
        },
        'aus der Gruppe' => static function (stdClass $p): void {
            $p->items[] = array_shift($p->items[3]->children);
        },
        'anderer Raum' => static function (stdClass $p): void {
            $p->items[4]->children[0]->laneIndex = 2;
        },
        'in ein Breakout' => static function (stdClass $p): void {
            $x = array_shift($p->items[3]->children);
            $x->laneIndex = 1;
            $p->items[4]->children[] = $x;
        },
        'an einen anderen Tag' => static function (stdClass $p): void {
            $p->days[1]->items[] = array_shift($p->items);
        },
        'Tage umsortiert' => static function (stdClass $p): void {
            [$p->days[1], $p->days[2]] = [$p->days[2], $p->days[1]];
        },
        'Felder und Mitwirkende umsortiert' => static function (stdClass $p): void {
            $p->fields = array_reverse($p->fields);
            $p->persons = array_reverse($p->persons);
        },
    ];
    foreach ($variants as $name => $change) {
        $changed = copy_of($base);
        $change($changed);
        truthy(history_diff($base, $changed) !== [], "$name: Vergleich meldet die Änderung");
        same([], pub(merged_chain($base, $changed, $base)), $name);
    }
    // Umsortieren, dann (eigenes) Hinzufügen und dessen Rückgängig, dann Zurücksortieren: nichts.
    $sorted = copy_of($base);
    [$sorted->items[0], $sorted->items[2]] = [$sorted->items[2], $sorted->items[0]];
    $added = copy_of($sorted);
    $added->items[] = decode('{"id":"n","type":"block","title":"n","duration":10}');
    same([], pub(merged_chain($base, $sorted, $added, $sorted, $base)), 'umsortiert, hinzugefügt, beides rückgängig');
    // Wirklich anders einsortiert bleibt eine Umsortierung.
    $elsewhere = copy_of($base);
    $x = array_shift($elsewhere->items[3]->children);
    $elsewhere->items[3]->children[] = $x;
    $out = copy_of($base);
    $out->items[] = array_shift($out->items[3]->children);
    same(['item.reordered'], array_column(pub(merged_chain($base, $out, $elsewhere)), 'type'), 'raus und an anderer Stelle zurück');
});

check('Wann sich Änderungen verschiedener Personen in die Quere kommen (history_touched_overlap)', function (): void {
    $a = plan(['items' => [blk('a'), blk('b')]]);
    $touch = static fn (stdClass $from, stdClass $to): array => history_records_touched(history_diff($from, $to));
    $duration = $touch($a, plan(['items' => [blk('a', ['duration' => 15]), blk('b')]]));
    $title = $touch($a, plan(['items' => [blk('a', ['title' => 'Neu']), blk('b')]]));
    $duration2 = $touch($a, plan(['items' => [blk('a', ['duration' => 45]), blk('b')]]));
    $removeA = $touch($a, plan(['items' => [blk('b')]]));
    $addX = $touch($a, plan(['items' => [blk('a'), blk('b'), blk('x')]]));
    $editX = $touch(plan(['items' => [blk('a'), blk('b'), blk('x')]]), plan(['items' => [blk('a'), blk('b'), blk('x', ['notes' => 'n'])]]));
    $reorder = $touch($a, plan(['items' => [blk('b'), blk('a')]]));
    $moveB = $touch($a, plan(['items' => [blk('a', ['type' => 'group', 'children' => [blk('b')]])]]));
    truthy(!history_touched_overlap($duration, $title), 'Titel und Dauer desselben Blocks: unabhängig');
    truthy(history_touched_overlap($duration, $duration2), 'zweimal die Dauer');
    truthy(history_touched_overlap($removeA, $duration) && history_touched_overlap($duration, $removeA), 'Löschen gegen Bearbeiten');
    truthy(history_touched_overlap($addX, $editX) && history_touched_overlap($editX, $addX), 'Hinzufügen gegen Bearbeiten');
    truthy(!history_touched_overlap($addX, $duration), 'Hinzufügen von x gegen Dauer von a: unabhängig');
    truthy(history_touched_overlap($reorder, $moveB), 'Umsortieren gegen Verschieben aus derselben Liste');
    truthy(history_touched_overlap(['*' => true], $title) && !history_touched_overlap(['*' => true], []), 'edit.bulk = alles');
    same(['*' => true], history_records_touched([['type' => 'edit.bulk', 'itemsFrom' => 1, 'itemsTo' => 2]]));
});

check('Begrenzung: höchstens 50 Records, Rest gezählt (Feld-Änderungen mit Feld-ID)', function (): void {
    $records = [];
    for ($i = 0; $i < 60; $i++) {
        $records[] = ['type' => 'item.field', 'itemId' => 'i' . $i, '_f' => 'f-geheim', '_r' => 1];
    }
    [$kept, $more] = history_records_cap($records, []);
    same(50, count($kept));
    same(['["item.field","f-geheim",1]' => 10], $more);
});

// Zufallspläne für die Eigenschaftstests
function rnd(int $max): int
{
    return mt_rand(0, $max);
}

function pick(array $list): mixed
{
    return $list[array_rand($list)];
}

$counter = 0;
function fresh(string $prefix): string
{
    global $counter;
    return $prefix . (++$counter);
}

function random_plan(): stdClass
{
    $persons = [];
    foreach (['p1', 'p2', 'p3', 'p4'] as $i => $id) {
        $persons[] = ['id' => $id, 'name' => 'P' . $id, 'color' => '#00000' . $i] + ($i % 2 === 0 ? ['teamId' => 't1'] : [])
            + ($id === 'p1' ? ['userId' => ANNA] : []) + ($id === 'p2' ? ['userId' => BEN] : []);
    }
    $fields = [
        ['id' => 'f-open', 'name' => 'Raum', 'type' => 'longtext'],
        ['id' => 'f-team', 'name' => 'Regie', 'type' => 'longtext', 'visibleTo' => ['teamIds' => ['t1']]],
        ['id' => 'f-anna', 'name' => 'Anna', 'type' => 'longtext', 'visibleTo' => ['personIds' => ['p1']]],
        ['id' => 'f-owner', 'name' => 'Intern', 'type' => 'longtext', 'visibleTo' => (object) []],
    ];
    $fields = array_values(array_filter($fields, static fn () => rnd(3) > 0));
    $items = [];
    $n = rnd(5) + 1;
    for ($i = 0; $i < $n; $i++) {
        $items[] = random_item(rnd(3) === 0 ? 'group' : 'block', $fields);
    }
    return decode(json_encode([
        'version' => '1.0',
        'workshop' => ['title' => 'Zufall', 'description' => '', 'date' => null, 'startTime' => '09:00'],
        'blockTypes' => [['id' => 'motion', 'name' => 'Antrag', 'color' => '#3B82F6']],
        'persons' => $persons,
        'teams' => [['id' => 't1', 'name' => 'Team', 'color' => '#000000']],
        'fields' => $fields,
        'items' => $items,
    ], JSON_THROW_ON_ERROR));
}

function random_item(string $type, array $fields): array
{
    $item = blk(fresh('i'), ['type' => $type, 'duration' => rnd(3) * 5, 'personIds' => rnd(1) ? ['p' . (rnd(3) + 1)] : []]);
    $values = [];
    foreach ($fields as $field) {
        if (rnd(1)) {
            $values[$field['id']] = 'v' . rnd(3);
        }
    }
    if ($values !== []) {
        $item['fieldValues'] = $values;
    }
    if ($type === 'group') {
        $item['children'] = [];
        for ($i = rnd(2); $i > 0; $i--) {
            $item['children'][] = random_item('block', $fields);
        }
    }
    return $item;
}

/** @return list<stdClass> alle Einträge (Referenzen) */
function all_items(stdClass $plan): array
{
    $out = [];
    field_visibility_walk_items($plan, static function (stdClass $item) use (&$out): void {
        $out[] = $item;
    });
    return $out;
}

/** Entfernt einen Eintrag (an Ort und Stelle). */
function remove_item(stdClass $plan, string $id): ?stdClass
{
    $found = null;
    $walk = static function (array &$list) use (&$walk, $id, &$found): void {
        foreach ($list as $index => $item) {
            if ($item->id === $id) {
                $found = $item;
                array_splice($list, $index, 1);
                return;
            }
            if (is_array($item->children ?? null)) {
                $walk($item->children);
            }
        }
    };
    $walk($plan->items);
    return $found;
}

function mutate(stdClass $plan): stdClass
{
    $plan = copy_of($plan);
    $fieldIds = array_map(static fn ($f) => $f->id, $plan->fields ?? []);
    for ($step = rnd(3) + 1; $step > 0; $step--) {
        $items = all_items($plan);
        $item = $items !== [] ? pick($items) : null;
        switch (rnd(11)) {
            case 0:
                if ($item) {
                    $item->duration = rnd(4) * 5;
                }
                break;
            case 1:
                if ($item) {
                    $item->title = 'T' . rnd(3);
                }
                break;
            case 2:
                if ($item) {
                    $item->notes = 'n' . rnd(2);
                }
                break;
            case 3:
                $plan->items[] = decode(json_encode(random_item(rnd(2) === 0 ? 'group' : 'block', array_map(static fn ($f) => (array) $f, $plan->fields ?? [])), JSON_THROW_ON_ERROR));
                break;
            case 4:
                if ($item) {
                    remove_item($plan, $item->id);
                }
                break;
            case 5:
                // in eine Gruppe oder auf die oberste Ebene verschieben
                if ($item && ($item->type ?? '') === 'block') {
                    $groups = array_values(array_filter(all_items($plan), static fn ($i) => ($i->type ?? '') === 'group'));
                    $moved = remove_item($plan, $item->id);
                    if ($groups !== [] && rnd(1)) {
                        $target = pick($groups);
                        if ($target->id !== $moved->id) {
                            $target->children[] = $moved;
                            break;
                        }
                    }
                    array_splice($plan->items, rnd(count($plan->items)), 0, [$moved]);
                }
                break;
            case 6:
                if ($item) {
                    $item->personIds = rnd(2) ? ['p' . (rnd(3) + 1), 'p' . (rnd(3) + 1)] : [];
                    $item->personIds = array_values(array_unique($item->personIds));
                }
                break;
            case 7:
                if ($item && $fieldIds !== []) {
                    $fid = pick($fieldIds);
                    if (!($item->fieldValues ?? null) instanceof stdClass) {
                        $item->fieldValues = new stdClass();
                    }
                    if (rnd(2) === 0) {
                        unset($item->fieldValues->{$fid});
                    } else {
                        $item->fieldValues->{$fid} = 'w' . rnd(3);
                    }
                }
                break;
            case 8:
                $person = pick($plan->persons);
                switch (rnd(2)) {
                    case 0:
                        $person->name = 'N' . rnd(3);
                        break;
                    case 1:
                        if (rnd(1)) {
                            $person->teamId = 't1';
                        } else {
                            unset($person->teamId);
                        }
                        break;
                    default:
                        if (rnd(1)) {
                            $person->userId = pick([ANNA, BEN, 99]);
                        } else {
                            unset($person->userId);
                        }
                }
                break;
            case 9:
                $plan->workshop->title = 'W' . rnd(3);
                break;
            case 10:
                if (($plan->fields ?? []) !== []) {
                    pick($plan->fields)->name = 'F' . rnd(3);
                }
                break;
            default:
                $plan->items = array_reverse($plan->items);
        }
    }
    return $plan;
}

/**
 * Netto-Inhalt eines Records ohne beschreibende Titel. Verschieben zählt mit
 * alten und neuen Eltern; welche Einträge beim Umsortieren als bewegt gelten,
 * hängt vom Weg ab (längste aufsteigende Teilfolge) – Umsortierungen prüft der
 * Hin-und-zurück-Test.
 */
function net_of(array $records): array
{
    $out = [];
    foreach ($records as $r) {
        $type = $r['type'];
        if (in_array($type, ['item.reordered', 'day.moved', 'field.moved'], true) || str_ends_with((string) ($r['_k'] ?? ''), '.order')) {
            continue;
        }
        $key = [$type, $r['itemId'] ?? null, $r['_id'] ?? null, $r['_f'] ?? null, $r['_k'] ?? null];
        if ($type === 'item.moved') {
            $key[] = [$r['_fp'] ?? null, $r['_tp'] ?? null];
        } elseif ($type === 'item.persons') {
            $add = array_map('strval', $r['_add']);
            $rem = array_map('strval', $r['_rem']);
            sort($add);
            sort($rem);
            $key[] = $add;
            $key[] = $rem;
        } elseif (isset($r['_h'])) {
            $key[] = $r['_h'];
        }
        $out[] = json_encode($key, JSON_THROW_ON_ERROR);
    }
    sort($out);
    return $out;
}

check("Eigenschaft: merge(diff(a,b), diff(b,c)) ≙ diff(a,c) ($iterations Zufallspläne)", function () use ($iterations): void {
    for ($i = 0; $i < $iterations; $i++) {
        $a = random_plan();
        $b = mutate($a);
        $c = mutate($b);
        $merged = history_records_merge(history_diff($a, $b), history_diff($b, $c));
        $direct = history_diff($a, $c);
        same(net_of($direct), net_of($merged), "Durchlauf $i\n a=" . canon($a) . "\n b=" . canon($b) . "\n c=" . canon($c));
        // Zusammenfassen ist idempotent gegenüber einem leeren Nachtrag.
        same(net_of($merged), net_of(history_records_merge($merged, [])), "leer, Durchlauf $i");
    }
});

check("Eigenschaft: Hin und zurück (Rückgängig) hinterlässt nichts, auch Verschieben und Umsortieren ($iterations Zufallspläne)", function () use ($iterations): void {
    for ($i = 0; $i < $iterations; $i++) {
        $a = random_plan();
        $b = mutate(mutate($a));
        // Auch über die Speicherung (JSON, assoziativ) wie im Protokoll.
        $stored = activity_decode(activity_encode(history_diff($a, $b), []))['r'];
        same([], pub(history_records_merge($stored, history_diff($b, $a))), "Durchlauf $i\n a=" . canon($a) . "\n b=" . canon($b));
    }
});

// ── C) Protokoll schwärzen ───────────────────────────────────────────────────
echo "C) Protokoll schwärzen\n";

check('unsichtbare und damals eingeschränkte, heute gelöschte Felder fallen weg; Zähler auch', function (): void {
    $stored = [
        'r' => [
            ['type' => 'item.field', 'itemId' => 'a', 'title' => 'a', 'field' => 'Regie', 'change' => 'set', '_f' => 'f-team', '_r' => 1],
            ['type' => 'item.field', 'itemId' => 'a', 'title' => 'a', 'field' => 'Raum', 'change' => 'set', '_f' => 'f-open', '_r' => 0],
            ['type' => 'field.renamed', 'from' => 'Alt', 'to' => 'Weg', '_f' => 'f-gone', '_r' => 1, '_id' => 'f-gone'],
            ['type' => 'field.removed', 'name' => 'Offen weg', '_f' => 'f-open-gone', '_r' => 0, '_id' => 'f-open-gone'],
            ['type' => 'item.duration', 'itemId' => 'a', 'title' => 'a', 'from' => 1, 'to' => 2, '_h' => ['x', 'y']],
        ],
        'm' => ['["item.field","f-team",1]' => 3, '["item.field","f-open",0]' => 2, '["item.notes",null,0]' => 1],
    ];
    $context = static fn (): array => ['hidden' => ['f-team' => true], 'existing' => ['f-open' => [], 'f-team' => []]];
    [$changes, $count] = activity_changes_out($stored, $context, [], []);
    same(['item.field', 'field.removed', 'item.duration'], array_column($changes, 'type'));
    same('Raum', $changes[0]['field']);
    same(3 + 2 + 1, $count);
    truthy(!str_contains(json_encode($changes, JSON_THROW_ON_ERROR), '"_'), 'interne Schlüssel ausgeliefert');
    [$all, $allCount] = activity_changes_out($stored, null, [], []);
    same(5, count($all));
    same(5 + 6, $allCount);
});

check('Konten: person.linked nur für Mitglieder, share.* mit Namen', function (): void {
    $users = [5 => ['name' => 'Mitglied', 'avatar' => null], 6 => ['name' => 'Fremd', 'avatar' => null]];
    $out = history_record_resolve(['type' => 'person.linked', 'name' => 'Anna', 'account' => null, '_a' => 6], $users, [5 => true]);
    same(['type' => 'person.linked', 'name' => 'Anna', 'account' => null], $out);
    $out = history_record_resolve(['type' => 'person.linked', 'name' => 'Anna', 'account' => null, '_a' => 5], $users, [5 => true]);
    same('Mitglied', $out['account']);
    same(['type' => 'share.added', 'permission' => 'edit', 'name' => 'Fremd'], history_record_resolve(['type' => 'share.added', 'permission' => 'edit', '_u' => 6], $users, []));
    same(null, history_record_resolve(['type' => 'share.removed', '_u' => 404, '_p' => 'view'], $users, [])['name']);
});

check('Token-Namen sieht nur die Person selbst', function (): void {
    same(['kind' => 'token', 'name' => null], history_app_out('mcp', 'pat', 'Mein Token', 5, 6));
    same(['kind' => 'token', 'name' => 'Mein Token'], history_app_out('mcp', 'pat', 'Mein Token', 5, 5));
    same(['kind' => 'oauth', 'name' => 'Claude'], history_app_out('mcp', 'oauth', 'Claude', 5, 6));
    same(null, history_app_out('web', null, null, 5, 6));
});

// ── D) Versionen schwärzen ───────────────────────────────────────────────────
echo "D) Versionen schwärzen\n";

/** Feld-IDs und Werte-Schlüssel in einem Stand. @return array{defs: array<string,true>, values: array<string,true>} */
function field_keys(mixed $data): array
{
    $defs = [];
    foreach (is_array($data->fields ?? null) ? $data->fields : [] as $f) {
        $defs[$f->id] = true;
    }
    $values = [];
    if ($data instanceof stdClass) {
        field_visibility_walk_items($data, static function (stdClass $item) use (&$values): void {
            foreach (($item->fieldValues ?? null) instanceof stdClass ? array_keys(get_object_vars($item->fieldValues)) : [] as $key) {
                $values[(string) $key] = true;
            }
        });
    }
    return ['defs' => $defs, 'values' => $values];
}

check('Eigentümer*in bekommt alles, ohne Einschränkungen gibt es nichts zu schwärzen', function (): void {
    $plan = random_plan();
    $json = json_encode_stored($plan);
    same($plan, version_data_for_reader($json, $json, true, OWNER)['data']);
    $open = plan(['fields' => [['id' => 'f', 'name' => 'Raum', 'type' => 'longtext']], 'items' => [blk('a', ['fieldValues' => ['f' => 'x']])]]);
    $view = version_data_for_reader(json_encode_stored($open), json_encode_stored($open), false, BEN);
    same(0, $view['hiddenFieldCount']);
    same($open, $view['data']);
});

check('später eingeschränkt: in alten Versionen nicht offen; damals eingeschränkt, heute offen: bleibt verborgen', function (): void {
    $persons = [['id' => 'p1', 'name' => 'Anna', 'color' => '#1', 'userId' => ANNA]];
    $then = plan(['persons' => $persons, 'fields' => [['id' => 'f1', 'name' => 'A', 'type' => 'longtext'], ['id' => 'f2', 'name' => 'B', 'type' => 'longtext', 'visibleTo' => ['personIds' => ['p1']]]],
        'items' => [blk('a', ['fieldValues' => ['f1' => 'offen-damals', 'f2' => 'geheim-damals']])]]);
    $now = plan(['persons' => $persons, 'fields' => [['id' => 'f1', 'name' => 'A', 'type' => 'longtext', 'visibleTo' => ['personIds' => ['p1']]], ['id' => 'f2', 'name' => 'B', 'type' => 'longtext']],
        'items' => [blk('a')]]);
    $view = version_data_for_reader(json_encode_stored($then), json_encode_stored($now), false, BEN);
    same(2, $view['hiddenFieldCount']);
    same(['defs' => [], 'values' => []], field_keys($view['data']));
    $anna = version_data_for_reader(json_encode_stored($then), json_encode_stored($now), false, ANNA);
    same(0, $anna['hiddenFieldCount']);
    // Damals eingeschränkt und heute gelöscht: auch für das Publikum von damals nicht (fail closed).
    $gone = plan(['persons' => $persons]);
    same(['f1' => true], field_keys(version_data_for_reader(json_encode_stored($then), json_encode_stored($gone), false, ANNA)['data'])['defs']);
});

check("Eigenschaft: keine Definition und kein Wert eines damals oder heute unsichtbaren Feldes ($iterations Zufallspläne)", function () use ($iterations): void {
    for ($i = 0; $i < $iterations; $i++) {
        $then = random_plan();
        $now = mutate(random_plan());
        $reader = pick([ANNA, BEN]);
        $hidden = history_hidden_field_ids(copy_of($then), copy_of($now), $reader);
        $view = version_data_for_reader(json_encode_stored($then), json_encode_stored($now), false, $reader)['data'];
        $keys = field_keys($view);
        same([], array_keys(array_intersect_key($keys['defs'] + $keys['values'], $hidden)), "Durchlauf $i");
        // Werte nur zu sichtbaren Definitionen.
        same([], array_keys(array_diff_key($keys['values'], $keys['defs'])), "Werte ohne Feld, Durchlauf $i");
        // Vergleich auf beiden geschwärzten Seiten nennt kein unsichtbares Feld.
        $current = history_redact_fields(copy_of($now), field_audience($now, $reader), $hidden);
        $records = history_diff($current, $view);
        foreach ($records as $r) {
            truthy(!isset($r['_f']) || !isset($hidden[$r['_f']]), 'Vergleich nennt ein unsichtbares Feld, Durchlauf ' . $i);
        }
    }
});

// ── E) Wiederherstellen durch andere ─────────────────────────────────────────
echo "E) Wiederherstellen durch andere\n";

/** Simuliert das Wiederherstellen durch $user wie version_restore() (ohne Datenbank). */
function simulate_restore(stdClass $version, stdClass $current, int $user, array $tombstones = []): array
{
    $incoming = copy_of($version);
    $stored = copy_of($current);
    $extra = [];
    $skipped = 0;
    version_restore_incoming($incoming, $stored, $user, $skipped, $extra);
    session_merge_hidden_fields($stored, $incoming, $user, $tombstones, $extra);
    return ['result' => $incoming, 'violation' => session_visibility_violation($stored, $incoming, OWNER), 'skipped' => $skipped, 'extra' => $extra];
}

check('Felder, die die Person damals nicht sah, behalten heutige Definition und Werte; damals Geheimes kommt nicht zurück', function (): void {
    $persons = [['id' => 'p1', 'name' => 'Anna', 'color' => '#1', 'userId' => ANNA], ['id' => 'p2', 'name' => 'Ben', 'color' => '#2', 'userId' => BEN]];
    $then = plan(['persons' => $persons,
        'fields' => [['id' => 'f-open', 'name' => 'Raum', 'type' => 'longtext'], ['id' => 'f-secret', 'name' => 'Regie', 'type' => 'longtext', 'visibleTo' => ['personIds' => ['p1']]]],
        'items' => [blk('a', ['title' => 'Alt', 'fieldValues' => ['f-open' => 'Saal alt', 'f-secret' => 'GEHEIM-ALT']]), blk('old', ['fieldValues' => ['f-secret' => 'GEHEIM-OLD']])]]);
    $now = plan(['persons' => $persons,
        'fields' => [['id' => 'f-open', 'name' => 'Raum', 'type' => 'longtext'], ['id' => 'f-secret', 'name' => 'Regie', 'type' => 'longtext']],
        'items' => [blk('a', ['title' => 'Neu', 'fieldValues' => ['f-open' => 'Saal neu', 'f-secret' => 'heute offen']])]]);
    $out = simulate_restore($then, $now, BEN);
    same(null, $out['violation']);
    same('Alt', $out['result']->items[0]->title);
    same(['f-open' => 'Saal alt', 'f-secret' => 'heute offen'], (array) $out['result']->items[0]->fieldValues);
    same(false, property_exists($out['result']->items[1], 'fieldValues'));
    same(canon($now->fields), canon($out['result']->fields));
    // Mit Grabstein des gelöschten Eintrags (Rückgängig) kommt dessen heutiger Wert zurück.
    $tomb = ['old' => ['at' => time(), 'v' => decode('{"f-secret":"aus Grabstein"}')]];
    same('aus Grabstein', simulate_restore($then, $now, BEN, $tomb)['result']->items[1]->fieldValues->{'f-secret'});
});

check('Ausweitung über Personen der Version → visibility_owner_only (widened); gelöschtes eingeschränktes Feld → übersprungen', function (): void {
    $then = plan(['persons' => [['id' => 'p1', 'name' => 'Anna', 'color' => '#1', 'userId' => ANNA], ['id' => 'p2', 'name' => 'Ben', 'color' => '#2', 'userId' => BEN]],
        'fields' => [['id' => 'f-secret', 'name' => 'Regie', 'type' => 'longtext', 'visibleTo' => ['personIds' => ['p1', 'p2']]], ['id' => 'f-gone', 'name' => 'Weg', 'type' => 'longtext', 'visibleTo' => ['personIds' => ['p1']]]],
        'items' => [blk('a')]]);
    $now = plan(['persons' => [['id' => 'p1', 'name' => 'Anna', 'color' => '#1', 'userId' => ANNA], ['id' => 'p2', 'name' => 'Ben', 'color' => '#2']],
        'fields' => [['id' => 'f-secret', 'name' => 'Regie', 'type' => 'longtext', 'visibleTo' => ['personIds' => ['p1', 'p2']]]],
        'items' => [blk('a')]]);
    // Anna stellt eine Version her, in der Ben mit p2 verknüpft war: Ben würde f-secret lesen.
    $out = simulate_restore($then, $now, ANNA);
    same('widened', $out['violation']);
    same(1, $out['skipped']);
    // Ben sah f-gone nie: nicht als übersprungen gezählt (verrät nichts).
    $nowBen = copy_of($now);
    $nowBen->persons[1]->userId = BEN;
    same(0, simulate_restore($then, $nowBen, BEN)['skipped']);
});

check("Eigenschaft: unsichtbare Felder bleiben, kein damals verborgener Wert taucht auf ($iterations Zufallspläne)", function () use ($iterations): void {
    for ($i = 0; $i < $iterations; $i++) {
        $current = random_plan();
        $version = mutate(rnd(1) ? copy_of($current) : random_plan());
        $user = pick([ANNA, BEN]);
        $hiddenNow = field_hidden_entries($current->fields ?? null, field_audience($current, $user))['ids'];
        $out = simulate_restore($version, $current, $user);
        $protected = $hiddenNow + $out['extra'];
        // 1. Definitionen geschützter Felder exakt wie heute.
        $defs = static function (mixed $data) use ($protected): array {
            return array_values(array_filter(is_array($data->fields ?? null) ? $data->fields : [], static fn ($f) => isset($protected[$f->id])));
        };
        same(canon($defs($current)), canon($defs($out['result'])), "Definitionen, Durchlauf $i");
        // 2. Werte geschützter Felder auf allen verbleibenden Einträgen wie heute.
        $currentItems = [];
        foreach (all_items($current) as $item) {
            $currentItems[$item->id] ??= $item;
        }
        $versionHidden = history_hidden_field_ids(copy_of($version), copy_of($current), $user);
        foreach (all_items($out['result']) as $item) {
            $values = ($item->fieldValues ?? null) instanceof stdClass ? get_object_vars($item->fieldValues) : [];
            if (isset($currentItems[$item->id])) {
                $before = ($currentItems[$item->id]->fieldValues ?? null) instanceof stdClass ? get_object_vars($currentItems[$item->id]->fieldValues) : [];
                same(array_intersect_key($before, $protected), array_intersect_key($values, $protected), "Werte von {$item->id}, Durchlauf $i");
            } else {
                // 3. Neue Einträge (nur in der Version) bekommen keine damals/heute verborgenen Werte.
                same([], array_keys(array_intersect_key($values, $versionHidden)), "neuer Eintrag {$item->id}, Durchlauf $i");
            }
        }
    }
});

// ── F) Inhalts-Hash, G) Live-Hinweise ────────────────────────────────────────
echo "F) Inhalts-Hash, G) Live-Hinweise\n";

check('Hash ignoriert lastModified und ändert das Objekt nicht', function (): void {
    $a = plan(['items' => [blk('a')]]);
    $b = copy_of($a);
    $b->workshop->lastModified = 'anders';
    same(history_content_hash($a), history_content_hash($b));
    same('2026-01-01T00:00:00Z', $a->workshop->lastModified);
    $b->items[0]->duration = 11;
    truthy(history_content_hash($a) !== history_content_hash($b), 'Hash gleich trotz Änderung');
});

check('Live: event wird streng geprüft; laufende Runde erkannt', function (): void {
    $errors = [];
    same(['type' => 'jump', 'itemId' => 'a', 'ms' => null, 'value' => null], live_event_from_body(decode('{"event":{"type":"jump","itemId":"a"}}'), $errors));
    same([], $errors);
    foreach (['{"event":{"type":"stop"}}', '{"event":{"type":"extend","ms":"5"}}', '{"event":{"type":"jump","x":1}}', '{"event":"next"}',
        '{"event":{"type":"setAutoAdvance","value":1}}', '{"event":{"type":"jump","itemId":""}}'] as $json) {
        $errors = [];
        same(null, live_event_from_body(decode($json), $errors), $json);
        same(['event' => 'event ist ungültig.'], $errors, $json);
    }
    same('r1', live_running_run(decode('{"runId":"r1","endedAt":null}')));
    same(null, live_running_run(decode('{"runId":"r1","endedAt":5}')));
    same(null, live_running_run(null));
});

echo "\n$pass passed, $fail failed\n";
exit($fail === 0 ? 0 : 1);
