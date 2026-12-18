<?php
/**
 * Verlauf, reiner Teil (keine Datenbank): semantischer Vergleich zweier
 * Plan-Stände (history_diff()), Zusammenfassen von Änderungen derselben
 * Person (history_records_merge()) und der Inhalts-Hash eines Stands
 * (history_content_hash()). tests/api/history-unit.php prüft das ohne Server.
 *
 * Eine Änderung („Record“) ist ein Array mit `type` (Vokabular in
 * docs/API.md „Verlauf und Versionen“, z. B. item.duration) und Parametern.
 * Schlüssel mit Unterstrich sind intern und verlassen den Server nie
 * (history_record_public()):
 *   _h  [Hash vorher, Hash nachher] des geänderten Werts (kurz, nur zum
 *       Erkennen von Hin-und-zurück beim Zusammenfassen; null = leer/fehlt)
 *   _id ID des Mitwirkenden, Teams, der Kategorie, des Feldes oder Tages
 *   _f  Feld-ID (item.field, field.*), _r 1 = Feld war eingeschränkt
 *   _fp/_tp Eltern vorher/nachher (item.moved), _add/_rem/_n (item.persons)
 *   _o  [Reihenfolge vorher, nachher] als kurzer Hash: bei item.moved die der
 *       alten bzw. neuen Eltern, bei item.reordered/day.moved/field.moved die
 *       der Liste _P (Eltern-Schlüssel, 'days' bzw. 'fields'); erkennt beim
 *       Zusammenfassen, dass etwas wieder an seinem alten Platz steht
 *   _a  verknüpftes Konto (person.linked, person.merged), _u Konto (share.*), _k Schlüssel
 * Werte von Notizen, Material (bis Welle 5), Beschreibungen und eigenen
 * Feldern werden nie gespeichert, nur dass sie sich geändert haben; Titel und
 * Namen gekürzt. Material und builtinFields.material gibt es seit Welle 6
 * nicht mehr (plan_upgrade.php); die Zweige dafür bleiben für ältere Stände
 * und ihre Einträge (item.material, builtin.material, builtin.width).
 */

declare(strict_types=1);

/** Höchstlänge gespeicherter Titel und Namen. */
const HISTORY_CLIP = 80;
/** Höchstzahl Änderungen je Eintrag; weitere werden nur gezählt. */
const HISTORY_RECORDS_MAX = 50;
/** Zeit- und Speicherbudget des Vergleichs; darüber eine Sammeländerung (edit.bulk). */
const HISTORY_DIFF_BUDGET_MS = 250.0;
const HISTORY_DIFF_BUDGET_BYTES = 64 * 1024 * 1024;

/** Bekannte Eigenschaften eines Eintrags (alles andere zählt als item.other). */
const HISTORY_ITEM_KNOWN = ['id', 'type', 'title', 'duration', 'blockTypeId', 'fixedStartTime', 'notes', 'material',
    'personIds', 'color', 'lanes', 'laneNames', 'lanePersons', 'durationLocked', 'sameInAllBreakouts', 'laneIndex',
    'children', 'fieldValues'];

/** Abbruch des Vergleichs, wenn das Budget überschritten ist. */
final class HistoryBudgetExceeded extends RuntimeException
{
}

/** Text gekürzt und ohne Steuerzeichen; kein Text → null. */
function history_clip(mixed $value, int $max = HISTORY_CLIP): ?string
{
    if (!is_string($value)) {
        return null;
    }
    $value = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $value) ?? '';
    return mb_strlen($value) > $max ? mb_substr($value, 0, $max - 1) . '…' : $value;
}

/** Ganze Zahlen als int (10.0 → 10), sonst unverändert; für Vergleiche und Hashes. */
function history_norm(mixed $value): mixed
{
    if (is_float($value) && is_finite($value) && floor($value) === $value && abs($value) < 9e15) {
        return (int) $value;
    }
    if ($value instanceof stdClass) {
        $out = new stdClass();
        foreach (get_object_vars($value) as $key => $item) {
            $out->{$key} = history_norm($item);
        }
        return $out;
    }
    if (is_array($value)) {
        return array_map('history_norm', $value);
    }
    return $value;
}

/** Tiefer Vergleich zweier dekodierter JSON-Werte (10 und 10.0 sind gleich). */
function history_equal(mixed $a, mixed $b): bool
{
    if ($a === $b) {
        return true;
    }
    if ((is_int($a) || is_float($a)) && (is_int($b) || is_float($b))) {
        return $a == $b;
    }
    if ($a instanceof stdClass) {
        if (!$b instanceof stdClass) {
            return false;
        }
        $x = get_object_vars($a);
        $y = get_object_vars($b);
        if (count($x) !== count($y)) {
            return false;
        }
        foreach ($x as $key => $value) {
            if (!array_key_exists($key, $y) || !history_equal($value, $y[$key])) {
                return false;
            }
        }
        return true;
    }
    if (is_array($a)) {
        if (!is_array($b) || count($a) !== count($b)) {
            return false;
        }
        foreach ($a as $index => $value) {
            if (!array_key_exists($index, $b) || !history_equal($value, $b[$index])) {
                return false;
            }
        }
        return true;
    }
    return false;
}

/** Ob ein Wert „leer“ ist (fehlt, null, '', leere Liste oder leeres Objekt). */
function history_empty(mixed $value): bool
{
    return $value === null || $value === '' || $value === []
        || ($value instanceof stdClass && get_object_vars($value) === []);
}

/** Kurzer Hash eines Werts (nur zum Vergleichen); leer → null. */
function history_value_hash(mixed $value): ?string
{
    if (history_empty($value)) {
        return null;
    }
    return substr(sha1(json_encode(history_norm($value), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR)), 0, 12);
}

/**
 * Inhalts-Hash eines Stands: SHA-256 der gespeicherten Kodierung ohne
 * workshop.lastModified (das ändert der Client bei jeder Änderung).
 */
function history_content_hash(mixed $data): string
{
    if ($data instanceof stdClass && ($data->workshop ?? null) instanceof stdClass
        && property_exists($data->workshop, 'lastModified')) {
        $copy = clone $data;
        $copy->workshop = clone $data->workshop;
        unset($copy->workshop->lastModified);
        $data = $copy;
    }
    return hash('sha256', json_encode_stored($data));
}

/** Zahl oder null (für Dauern, Raumzahlen). */
function history_number(mixed $value): int|float|null
{
    if (is_int($value)) {
        return $value;
    }
    if (is_float($value) && is_finite($value)) {
        return floor($value) === $value && abs($value) < 9e15 ? (int) $value : round($value, 2);
    }
    return null;
}

/** Datum/Uhrzeit-Text (kurz) oder null. */
function history_scalar_text(mixed $value): ?string
{
    return is_string($value) && $value !== '' ? history_clip($value, 20) : null;
}

/**
 * Indexiert die Einträge aller Tage: ID → Eintrag, Eltern-Schlüssel
 * (d:<Tag> oder i:<Eintrag>), Tag; Reihenfolge je Eltern-Schlüssel. Doppelte
 * IDs: das erste Vorkommen zählt; Einträge ohne Text-ID werden ignoriert.
 *
 * @return array{items: array<string,array{item: stdClass, parent: string, day: string}>, order: array<string,list<string>>, days: list<array{id: string, obj: stdClass}>, firstDay: string}
 */
function history_index(stdClass $data, string $firstDayId): array
{
    $items = [];
    $order = [];
    $walk = static function (mixed $list, string $parent, string $day) use (&$walk, &$items, &$order): void {
        $ids = [];
        foreach (is_array($list) ? $list : [] as $item) {
            if (!$item instanceof stdClass || !is_string($item->id ?? null) || isset($items[$item->id])) {
                continue;
            }
            $items[$item->id] = ['item' => $item, 'parent' => $parent, 'day' => $day];
            $ids[] = $item->id;
            if (is_array($item->children ?? null)) {
                $walk($item->children, 'i:' . $item->id, $day);
            }
        }
        $order[$parent] = $ids;
    };
    $days = history_days($data, $firstDayId);
    $walk($data->items ?? null, 'd:' . $days[0]['id'], $days[0]['id']);
    foreach (array_slice($days, 1) as $day) {
        $walk($day['obj']->items ?? null, 'd:' . $day['id'], $day['id']);
    }
    return ['items' => $items, 'order' => $order, 'days' => $days, 'firstDay' => $days[0]['id']];
}

/**
 * Die Tage eines Stands (mindestens einer). Ohne `days` hat der einzige Tag
 * die ID $firstDayId (die des anderen Stands, damit ein Plan, der einen
 * zweiten Tag bekommt, seine Einträge nicht „verschiebt“).
 *
 * @return list<array{id: string, obj: stdClass}>
 */
function history_days(stdClass $data, string $firstDayId): array
{
    $days = [];
    $seen = [];
    foreach (is_array($data->days ?? null) ? array_values($data->days) : [] as $index => $day) {
        if (!$day instanceof stdClass) {
            continue;
        }
        $id = is_string($day->id ?? null) && $day->id !== '' ? $day->id : '#' . $index;
        if (isset($seen[$id])) {
            continue;
        }
        $seen[$id] = true;
        $days[] = ['id' => $id, 'obj' => $day];
    }
    if ($days === []) {
        $days[] = ['id' => $firstDayId, 'obj' => new stdClass()];
    }
    return $days;
}

/** ID des ersten Tags eines Stands oder null ohne `days`. */
function history_first_day_id(stdClass $data): ?string
{
    foreach (is_array($data->days ?? null) ? array_values($data->days) : [] as $index => $day) {
        if ($day instanceof stdClass) {
            return is_string($day->id ?? null) && $day->id !== '' ? $day->id : '#' . $index;
        }
    }
    return null;
}

/**
 * DayRef { id, index (ab 1), title } eines Tags, nur bei mehreren Tagen.
 *
 * @param list<array{id: string, obj: stdClass}> $days
 * @return array{id: string, index: int, title: ?string}|null
 */
function history_day_ref(array $days, string $dayId): ?array
{
    if (count($days) < 2) {
        return null;
    }
    foreach ($days as $index => $day) {
        if ($day['id'] === $dayId) {
            $title = history_clip($day['obj']->title ?? null);
            return ['id' => $dayId, 'index' => $index + 1, 'title' => $title === '' ? null : $title];
        }
    }
    return null;
}

/** Kurzer Hash einer Reihenfolge (Liste von IDs) für _o. @param list<string> $ids */
function history_order_hash(array $ids): string
{
    return substr(sha1(implode("\n", $ids)), 0, 12);
}

/** Eltern-Schlüssel aus _fp/_tp („<Eltern>#<Raum>“) oder null. */
function history_parent_of(mixed $position): ?string
{
    if (!is_string($position)) {
        return null;
    }
    $cut = strrpos($position, '#');
    return $cut === false ? $position : substr($position, 0, $cut);
}

/**
 * IDs, die nicht in der längsten aufsteigenden Teilfolge liegen: genau die
 * Einträge, die beim Umsortieren wirklich bewegt wurden (O(n log n)).
 *
 * @param list<string> $old
 * @param list<string> $new
 * @return list<string>
 */
function history_moved_ids(array $old, array $new): array
{
    $posNew = array_flip($new);
    $seq = [];
    foreach ($old as $id) {
        if (isset($posNew[$id])) {
            $seq[] = [$id, $posNew[$id]];
        }
    }
    $tails = [];
    $tailIndex = [];
    $prev = [];
    foreach ($seq as $i => [, $pos]) {
        $lo = 0;
        $hi = count($tails);
        while ($lo < $hi) {
            $mid = ($lo + $hi) >> 1;
            if ($tails[$mid] < $pos) {
                $lo = $mid + 1;
            } else {
                $hi = $mid;
            }
        }
        $tails[$lo] = $pos;
        $tailIndex[$lo] = $i;
        $prev[$i] = $lo > 0 ? $tailIndex[$lo - 1] : -1;
    }
    $keep = [];
    $k = $tails !== [] ? $tailIndex[count($tails) - 1] : -1;
    while ($k >= 0) {
        $keep[$seq[$k][0]] = true;
        $k = $prev[$k];
    }
    $moved = [];
    foreach ($seq as [$id]) {
        if (!isset($keep[$id])) {
            $moved[] = $id;
        }
    }
    // In der neuen Reihenfolge melden.
    usort($moved, static fn (string $a, string $b): int => $posNew[$a] <=> $posNew[$b]);
    return $moved;
}

/**
 * Einträge einer Liste (persons, teams, blockTypes, fields) nach ID; das
 * erste Vorkommen zählt.
 *
 * @return array<string,stdClass>
 */
function history_collection(mixed $list): array
{
    $byId = [];
    foreach (is_array($list) ? $list : [] as $entry) {
        if ($entry instanceof stdClass && is_string($entry->id ?? null) && !isset($byId[$entry->id])) {
            $byId[$entry->id] = $entry;
        }
    }
    return $byId;
}

/** Typ eines Eintrags (block, group, breakout). */
function history_item_type(stdClass $item): string
{
    $type = $item->type ?? 'block';
    return in_array($type, ['block', 'group', 'breakout'], true) ? $type : 'block';
}

/** Titel eines Eintrags (gekürzt, '' ohne Titel). */
function history_item_title(stdClass $item): string
{
    return history_clip($item->title ?? '') ?? '';
}

/**
 * Semantischer Vergleich zweier Stände: was sich von $old zu $new geändert
 * hat, als Liste von Records (siehe Dateikopf). Überschreitet der Vergleich
 * das Budget (Zeit oder Speicher), kommt eine Sammeländerung edit.bulk.
 *
 * @return list<array<string,mixed>>
 */
function history_diff(stdClass $old, stdClass $new, float $budgetMs = HISTORY_DIFF_BUDGET_MS,
    int $budgetBytes = HISTORY_DIFF_BUDGET_BYTES): array
{
    $started = hrtime(true);
    $check = static function () use ($started, $budgetMs, $budgetBytes): void {
        if ((hrtime(true) - $started) / 1e6 > $budgetMs || memory_get_usage() > $budgetBytes) {
            throw new HistoryBudgetExceeded();
        }
    };
    try {
        return history_diff_unbounded($old, $new, $check);
    } catch (HistoryBudgetExceeded) {
        return [history_bulk_record($old, $new)];
    }
}

/** Sammeländerung, wenn der genaue Vergleich zu teuer wäre. @return array<string,mixed> */
function history_bulk_record(stdClass $old, stdClass $new): array
{
    $count = static function (stdClass $data): int {
        $n = 0;
        field_visibility_walk_items($data, static function () use (&$n): void {
            $n++;
        });
        return $n;
    };
    return ['type' => 'edit.bulk', 'itemsFrom' => $count($old), 'itemsTo' => $count($new)];
}

/**
 * @param callable():void $check Budgetprüfung (wirft HistoryBudgetExceeded)
 * @return list<array<string,mixed>>
 */
function history_diff_unbounded(stdClass $old, stdClass $new, callable $check): array
{
    $records = [];
    $firstOld = history_first_day_id($old);
    $firstNew = history_first_day_id($new);
    $first = $firstNew ?? $firstOld ?? '#first';
    $A = history_index($old, $firstOld ?? $first);
    $B = history_index($new, $firstNew ?? $first);
    $oldFields = history_collection($old->fields ?? null);
    $newFields = history_collection($new->fields ?? null);
    $oldTypes = history_collection($old->blockTypes ?? null);
    $newTypes = history_collection($new->blockTypes ?? null);
    $oldPersons = history_collection($old->persons ?? null);
    $newPersons = history_collection($new->persons ?? null);

    // ── Einträge ──
    $parentTitle = static function (array $index, string $parent): ?string {
        if (str_starts_with($parent, 'i:')) {
            $p = $index['items'][substr($parent, 2)]['item'] ?? null;
            return $p instanceof stdClass ? history_item_title($p) : null;
        }
        return null;
    };
    $room = static function (array $index, string $parent, stdClass $item): ?int {
        if (!str_starts_with($parent, 'i:')) {
            return null;
        }
        $p = $index['items'][substr($parent, 2)]['item'] ?? null;
        if (!$p instanceof stdClass || ($p->type ?? null) !== 'breakout') {
            return null;
        }
        $lane = history_number($item->laneIndex ?? 0);
        return is_int($lane) && $lane >= 0 ? $lane + 1 : 1;
    };
    $categoryName = static function (array $types, mixed $id): ?string {
        if (!is_string($id) || $id === '') {
            return null;
        }
        return isset($types[$id]) ? history_clip($types[$id]->name ?? '') : null;
    };
    $personName = static function (array $persons, string $id): ?string {
        return isset($persons[$id]) ? history_clip($persons[$id]->name ?? '') : null;
    };
    // Reihenfolge der Kinder eines Eltern-Eintrags (IDs mit Raum) als kurzer Hash (_o), je Seite einmal berechnet.
    $orderCache = ['A' => [], 'B' => []];
    $orderHash = static function (string $side, array $index, string $parent) use (&$orderCache, $room): string {
        if (!isset($orderCache[$side][$parent])) {
            $parts = [];
            foreach ($index['order'][$parent] ?? [] as $childId) {
                $parts[] = $childId . '#' . ($room($index, $parent, $index['items'][$childId]['item']) ?? 0);
            }
            $orderCache[$side][$parent] = history_order_hash($parts);
        }
        return $orderCache[$side][$parent];
    };

    $n = 0;
    foreach ($B['items'] as $id => ['item' => $item, 'parent' => $parent, 'day' => $day]) {
        if ((++$n & 255) === 0) {
            $check();
        }
        $id = (string) $id;
        $title = history_item_title($item);
        $prev = $A['items'][$id] ?? null;
        if ($prev === null) {
            // Auch Kinder eines neuen Containers einzeln (so bleibt das Zusammenfassen exakt).
            $record = ['type' => 'item.added', 'itemId' => $id, 'itemType' => history_item_type($item), 'title' => $title,
                'parentTitle' => $parentTitle($B, $parent)];
            $dayRef = history_day_ref($B['days'], $day);
            if ($dayRef !== null) {
                $record['day'] = $dayRef;
            }
            $records[] = $record;
            continue;
        }
        $o = $prev['item'];
        $oldTitle = history_item_title($o);
        // Verschoben (anderer Eltern-Eintrag oder Tag, anderer Raum)
        $fromRoom = $room($A, $prev['parent'], $o);
        $toRoom = $room($B, $parent, $item);
        if ($prev['parent'] !== $parent || $fromRoom !== $toRoom) {
            $record = ['type' => 'item.moved', 'itemId' => $id, 'title' => $title,
                'fromParentTitle' => $parentTitle($A, $prev['parent']), 'toParentTitle' => $parentTitle($B, $parent),
                '_fp' => $prev['parent'] . '#' . ($fromRoom ?? 0), '_tp' => $parent . '#' . ($toRoom ?? 0),
                '_o' => [$orderHash('A', $A, $prev['parent']), $orderHash('B', $B, $parent)]];
            if ($prev['day'] !== $day) {
                $dayRef = history_day_ref($B['days'], $day);
                if ($dayRef !== null) {
                    $record['toDay'] = $dayRef;
                }
            }
            if ($toRoom !== null) {
                $record['toRoom'] = $toRoom;
            }
            $records[] = $record;
        }
        // Typ
        if (history_item_type($o) !== history_item_type($item)) {
            $records[] = ['type' => 'item.type', 'itemId' => $id, 'title' => $title, 'to' => history_item_type($item),
                '_h' => [history_item_type($o), history_item_type($item)]];
        }
        // Titel
        if (!history_equal($o->title ?? null, $item->title ?? null)) {
            $records[] = ['type' => 'item.title', 'itemId' => $id, 'from' => $oldTitle, 'to' => $title,
                '_h' => [history_value_hash($o->title ?? null), history_value_hash($item->title ?? null)]];
        }
        // Dauer
        if (!history_equal($o->duration ?? null, $item->duration ?? null)) {
            $records[] = ['type' => 'item.duration', 'itemId' => $id, 'title' => $title,
                'from' => history_number($o->duration ?? null) ?? 0, 'to' => history_number($item->duration ?? null) ?? 0,
                '_h' => [history_value_hash($o->duration ?? null), history_value_hash($item->duration ?? null)]];
        }
        // Kategorie
        if (!history_equal($o->blockTypeId ?? null, $item->blockTypeId ?? null)) {
            $records[] = ['type' => 'item.category', 'itemId' => $id, 'title' => $title,
                'from' => $categoryName($oldTypes, $o->blockTypeId ?? null), 'to' => $categoryName($newTypes, $item->blockTypeId ?? null),
                '_h' => [history_value_hash($o->blockTypeId ?? null), history_value_hash($item->blockTypeId ?? null)]];
        }
        // Feste Startzeit
        if (!history_equal($o->fixedStartTime ?? null, $item->fixedStartTime ?? null)) {
            $records[] = ['type' => 'item.startTime', 'itemId' => $id, 'title' => $title,
                'from' => history_scalar_text($o->fixedStartTime ?? null), 'to' => history_scalar_text($item->fixedStartTime ?? null),
                '_h' => [history_value_hash($o->fixedStartTime ?? null), history_value_hash($item->fixedStartTime ?? null)]];
        }
        // Nur „geändert“ (ohne Werte)
        foreach (['notes' => 'item.notes', 'material' => 'item.material', 'color' => 'item.color',
            'laneNames' => 'item.roomNames', 'lanePersons' => 'item.roomPersons'] as $prop => $type) {
            if (!history_equal($o->{$prop} ?? null, $item->{$prop} ?? null)) {
                $h0 = history_value_hash($o->{$prop} ?? null);
                $h1 = history_value_hash($item->{$prop} ?? null);
                if ($h0 !== $h1) {
                    $records[] = ['type' => $type, 'itemId' => $id, 'title' => $title, '_h' => [$h0, $h1]];
                }
            }
        }
        // Mitwirkende
        if (!history_equal($o->personIds ?? null, $item->personIds ?? null)) {
            $before = array_values(array_unique(array_filter(is_array($o->personIds ?? null) ? $o->personIds : [], 'is_string')));
            $after = array_values(array_unique(array_filter(is_array($item->personIds ?? null) ? $item->personIds : [], 'is_string')));
            $added = array_values(array_diff($after, $before));
            $removed = array_values(array_diff($before, $after));
            $names = [];
            foreach ($added as $pid) {
                $names[$pid] = $personName($newPersons, $pid) ?? $personName($oldPersons, $pid);
            }
            foreach ($removed as $pid) {
                $names[$pid] = $personName($oldPersons, $pid) ?? $personName($newPersons, $pid);
            }
            $added = array_values(array_filter($added, static fn (string $pid): bool => $names[$pid] !== null));
            $removed = array_values(array_filter($removed, static fn (string $pid): bool => $names[$pid] !== null));
            if ($added !== [] || $removed !== []) {
                $records[] = history_persons_record($id, $title, $added, $removed, array_filter($names, static fn ($v) => $v !== null));
            }
        }
        // Räume
        if (!history_equal($o->lanes ?? null, $item->lanes ?? null)) {
            $records[] = ['type' => 'item.rooms', 'itemId' => $id, 'title' => $title,
                'from' => history_number($o->lanes ?? null) ?? 0, 'to' => history_number($item->lanes ?? null) ?? 0,
                '_h' => [history_value_hash($o->lanes ?? null), history_value_hash($item->lanes ?? null)]];
        }
        foreach (['sameInAllBreakouts' => 'item.sameInAllRooms', 'durationLocked' => 'item.durationLocked'] as $prop => $type) {
            $x = ($o->{$prop} ?? false) === true;
            $y = ($item->{$prop} ?? false) === true;
            if ($x !== $y) {
                $records[] = ['type' => $type, 'itemId' => $id, 'title' => $title, 'to' => $y, '_h' => [$x ? '1' : '0', $y ? '1' : '0']];
            }
        }
        // Eigene Felder: nur „gesetzt / geändert / geleert“
        $va = ($o->fieldValues ?? null) instanceof stdClass ? get_object_vars($o->fieldValues) : [];
        $vb = ($item->fieldValues ?? null) instanceof stdClass ? get_object_vars($item->fieldValues) : [];
        foreach (array_keys($va + $vb) as $fieldId) {
            $fieldId = (string) $fieldId;
            $h0 = history_value_hash($va[$fieldId] ?? null);
            $h1 = history_value_hash($vb[$fieldId] ?? null);
            if ($h0 === $h1) {
                continue;
            }
            $definition = $newFields[$fieldId] ?? $oldFields[$fieldId] ?? null;
            if ($definition === null) {
                continue; // Werte ohne Feld sieht niemand außer der Eigentümer*in
            }
            $restricted = property_exists($newFields[$fieldId] ?? new stdClass(), 'visibleTo')
                || property_exists($oldFields[$fieldId] ?? new stdClass(), 'visibleTo');
            $records[] = ['type' => 'item.field', 'itemId' => $id, 'title' => $title,
                'field' => history_clip($definition->name ?? '') ?? '', 'change' => history_field_change($h0, $h1),
                '_f' => $fieldId, '_r' => $restricted ? 1 : 0, '_h' => [$h0, $h1]];
        }
        // Unbekannte Eigenschaften (vorwärtskompatibel)
        $unknownOld = array_diff_key(get_object_vars($o), array_flip(HISTORY_ITEM_KNOWN));
        $unknownNew = array_diff_key(get_object_vars($item), array_flip(HISTORY_ITEM_KNOWN));
        if (($unknownOld !== [] || $unknownNew !== []) && !history_equal((object) $unknownOld, (object) $unknownNew)) {
            ksort($unknownOld);
            ksort($unknownNew);
            $records[] = ['type' => 'item.other', 'itemId' => $id, 'title' => $title,
                '_h' => [history_value_hash((object) $unknownOld) ?? '-', history_value_hash((object) $unknownNew) ?? '-']];
        }
    }
    foreach ($A['items'] as $id => ['item' => $item, 'parent' => $parent, 'day' => $day]) {
        $id = (string) $id;
        if (isset($B['items'][$id])) {
            continue;
        }
        $record = ['type' => 'item.removed', 'itemId' => $id, 'itemType' => history_item_type($item), 'title' => history_item_title($item)];
        $dayRef = history_day_ref($A['days'], $day);
        if ($dayRef !== null) {
            $record['day'] = $dayRef;
        }
        $records[] = $record;
    }
    $check();
    // Umsortiert innerhalb desselben Eltern-Eintrags
    foreach ($B['order'] as $parent => $ids) {
        $before = $A['order'][$parent] ?? null;
        if ($before === null || $before === $ids) {
            continue;
        }
        $common = array_values(array_filter($before, static fn (string $id): bool => ($B['items'][$id]['parent'] ?? null) === $parent));
        $commonNew = array_values(array_filter($ids, static fn (string $id): bool => ($A['items'][$id]['parent'] ?? null) === $parent));
        foreach (history_moved_ids($common, $commonNew) as $id) {
            $records[] = ['type' => 'item.reordered', 'itemId' => $id, 'title' => history_item_title($B['items'][$id]['item']),
                '_P' => (string) $parent, '_o' => [$orderHash('A', $A, (string) $parent), $orderHash('B', $B, (string) $parent)]];
        }
    }
    $check();

    // ── Session und Tage ──
    array_push($records, ...history_diff_days($old, $new, $A['days'], $B['days']));
    // ── Listen ──
    array_push($records, ...history_diff_categories($oldTypes, $newTypes, $old->blockTypes ?? null, $new->blockTypes ?? null));
    array_push($records, ...history_diff_teams(history_collection($old->teams ?? null), history_collection($new->teams ?? null), $old->teams ?? null, $new->teams ?? null));
    array_push($records, ...history_diff_persons($oldPersons, $newPersons, history_collection($old->teams ?? null),
        history_collection($new->teams ?? null), $old->persons ?? null, $new->persons ?? null));
    array_push($records, ...history_diff_fields($oldFields, $newFields, $old->fields ?? null, $new->fields ?? null));
    array_push($records, ...history_diff_settings($old, $new));
    return $records;
}

/** item.field: set / changed / cleared aus den Hashes vorher/nachher. */
function history_field_change(?string $h0, ?string $h1): string
{
    return $h0 === null ? 'set' : ($h1 === null ? 'cleared' : 'changed');
}

/**
 * @param list<string>          $added
 * @param list<string>          $removed
 * @param array<string,string>  $names
 * @return array<string,mixed>
 */
function history_persons_record(string $itemId, string $title, array $added, array $removed, array $names): array
{
    return [
        'type' => 'item.persons', 'itemId' => $itemId, 'title' => $title,
        'added' => array_map(static fn (string $pid): string => $names[$pid] ?? '', $added),
        'removed' => array_map(static fn (string $pid): string => $names[$pid] ?? '', $removed),
        '_add' => $added, '_rem' => $removed, '_n' => (object) array_intersect_key($names, array_flip([...$added, ...$removed])),
    ];
}

/**
 * Session-Metadaten (workshop.*) und Tage.
 *
 * @param list<array{id: string, obj: stdClass}> $daysA
 * @param list<array{id: string, obj: stdClass}> $daysB
 * @return list<array<string,mixed>>
 */
function history_diff_days(stdClass $old, stdClass $new, array $daysA, array $daysB): array
{
    $records = [];
    $wa = ($old->workshop ?? null) instanceof stdClass ? get_object_vars($old->workshop) : [];
    $wb = ($new->workshop ?? null) instanceof stdClass ? get_object_vars($new->workshop) : [];
    unset($wa['lastModified'], $wb['lastModified']);
    // Tag 1 trägt Datum, Beginn, Beschreibung und Ziel in workshop.*.
    $firstRef = history_day_ref($daysB, $daysB[0]['id']);
    $props = static function (array $a, array $b, ?array $dayRef, bool $isWorkshop, string $dayId) use (&$records): void {
        foreach (array_keys($a + $b) as $key) {
            $key = (string) $key;
            $x = $a[$key] ?? null;
            $y = $b[$key] ?? null;
            if (history_equal($x, $y) || in_array($key, ['id', 'items'], true)) {
                continue;
            }
            $h = [history_value_hash($x), history_value_hash($y)];
            $withDay = static fn (array $r): array => $dayRef !== null ? $r + ['day' => $dayRef] : $r;
            switch ($key) {
                case 'title':
                    if ($isWorkshop) {
                        $records[] = ['type' => 'session.title', 'from' => history_clip($x) ?? '', 'to' => history_clip($y) ?? '', '_h' => $h];
                    } else {
                        $records[] = ['type' => 'day.renamed', 'from' => history_clip($x) ?? '', 'to' => history_clip($y) ?? '', '_id' => $dayId, '_h' => $h];
                    }
                    break;
                case 'description':
                    if ($h[0] !== $h[1]) {
                        $records[] = $withDay(['type' => 'session.description', '_id' => $dayId, '_h' => $h]);
                    }
                    break;
                case 'date':
                case 'startTime':
                    $records[] = $withDay(['type' => 'session.' . $key, 'from' => history_scalar_text($x), 'to' => history_scalar_text($y), '_id' => $dayId, '_h' => $h]);
                    break;
                case 'targetDuration':
                    $records[] = $withDay(['type' => 'session.targetDuration', 'from' => history_number($x), 'to' => history_number($y), '_id' => $dayId, '_h' => $h]);
                    break;
                default:
                    $records[] = ['type' => 'session.other', '_k' => ($isWorkshop ? 'workshop.' : 'day.') . history_clip($key, 40), '_id' => $dayId,
                        '_h' => [$h[0] ?? '-', $h[1] ?? '-']];
            }
        }
    };
    $props($wa, $wb, $firstRef, true, $daysB[0]['id']);

    $byIdA = [];
    foreach ($daysA as $index => $day) {
        $byIdA[$day['id']] = $index;
    }
    $byIdB = [];
    foreach ($daysB as $index => $day) {
        $byIdB[$day['id']] = $index;
    }
    foreach ($daysB as $index => $day) {
        if (!isset($byIdA[$day['id']])) {
            $ref = history_day_ref($daysB, $day['id']) ?? ['id' => $day['id'], 'index' => $index + 1, 'title' => history_clip($day['obj']->title ?? null)];
            $records[] = ['type' => 'day.added', 'day' => $ref, '_id' => $day['id']];
            continue;
        }
        $before = get_object_vars($daysA[$byIdA[$day['id']]]['obj']);
        $after = get_object_vars($day['obj']);
        if ($index === 0 && count($daysB) >= 1) {
            // days[0] trägt nur id und title; der Rest steht in workshop.*.
            $before = array_intersect_key($before, ['title' => true]);
            $after = array_intersect_key($after, ['title' => true]);
        }
        $props($before, $after, history_day_ref($daysB, $day['id']), false, $day['id']);
    }
    foreach ($daysA as $index => $day) {
        if (!isset($byIdB[$day['id']])) {
            $ref = history_day_ref($daysA, $day['id']) ?? ['id' => $day['id'], 'index' => $index + 1, 'title' => history_clip($day['obj']->title ?? null)];
            $records[] = ['type' => 'day.removed', 'day' => $ref, '_id' => $day['id']];
        }
    }
    $common = array_values(array_filter(array_column($daysA, 'id'), static fn (string $id): bool => isset($byIdB[$id])));
    $commonNew = array_values(array_filter(array_column($daysB, 'id'), static fn (string $id): bool => isset($byIdA[$id])));
    $dayOrder = [history_order_hash(array_column($daysA, 'id')), history_order_hash(array_column($daysB, 'id'))];
    foreach (history_moved_ids($common, $commonNew) as $id) {
        $records[] = ['type' => 'day.moved', 'day' => history_day_ref($daysB, $id), '_id' => $id, '_P' => 'days', '_o' => $dayOrder];
    }
    return $records;
}

/**
 * Gemeinsamer Teil für Listen mit ID und Name: hinzugefügt, entfernt,
 * umbenannt, Farbe; weitere Eigenschaften über $extra.
 *
 * @param array<string,stdClass> $a
 * @param array<string,stdClass> $b
 * @param callable(string, stdClass, stdClass, string): list<array<string,mixed>> $extra
 * @param list<string> $handled
 * @param (callable(stdClass, stdClass): array<string,mixed>)|null $internal interne Schlüssel je Record
 * @return list<array<string,mixed>>
 */
function history_diff_collection(string $prefix, array $a, array $b, mixed $listA, mixed $listB, callable $extra, array $handled,
    ?callable $internal = null): array
{
    $internal ??= static fn (stdClass $before, stdClass $after): array => [];
    $records = [];
    foreach ($b as $id => $entry) {
        $id = (string) $id;
        $name = history_clip($entry->name ?? '') ?? '';
        if (!isset($a[$id])) {
            $records[] = ['type' => $prefix . '.added', 'name' => $name, '_id' => $id] + $internal($entry, $entry);
            continue;
        }
        $before = $a[$id];
        $oldName = history_clip($before->name ?? '') ?? '';
        if (!history_equal($before->name ?? null, $entry->name ?? null)) {
            $records[] = ['type' => $prefix . '.renamed', 'from' => $oldName, 'to' => $name, '_id' => $id,
                '_h' => [history_value_hash($before->name ?? null), history_value_hash($entry->name ?? null)]] + $internal($before, $entry);
        }
        if (in_array('color', $handled, true) && !history_equal($before->color ?? null, $entry->color ?? null)) {
            $records[] = ['type' => $prefix . '.color', 'name' => $name, '_id' => $id,
                '_h' => [history_value_hash($before->color ?? null), history_value_hash($entry->color ?? null)]] + $internal($before, $entry);
        }
        array_push($records, ...$extra($id, $before, $entry, $name));
        $other = array_diff_key(get_object_vars($before) + get_object_vars($entry), array_flip(['id', 'name', ...$handled]));
        foreach (array_keys($other) as $key) {
            if (!history_equal($before->{$key} ?? null, $entry->{$key} ?? null)) {
                $records[] = ['type' => 'session.other', '_k' => $prefix . '.' . history_clip((string) $key, 40), '_id' => $id,
                    '_h' => [history_value_hash($before->{$key} ?? null) ?? '-', history_value_hash($entry->{$key} ?? null) ?? '-']];
            }
        }
    }
    foreach ($a as $id => $entry) {
        $id = (string) $id;
        if (!isset($b[$id])) {
            $records[] = ['type' => $prefix . '.removed', 'name' => history_clip($entry->name ?? '') ?? '', '_id' => $id] + $internal($entry, $entry);
        }
    }
    // Reihenfolge (nur IDs, die es vorher und nachher gibt)
    $order = static function (mixed $list, array $other): array {
        $ids = [];
        foreach (is_array($list) ? $list : [] as $entry) {
            if ($entry instanceof stdClass && is_string($entry->id ?? null) && isset($other[$entry->id]) && !in_array($entry->id, $ids, true)) {
                $ids[] = $entry->id;
            }
        }
        return $ids;
    };
    $moved = history_moved_ids($order($listA, $b), $order($listB, $a));
    if ($moved !== []) {
        // Ganze Reihenfolge vorher/nachher: Zurücksortieren (Rückgängig) hebt sich beim Zusammenfassen auf.
        $full = [history_order_hash($order($listA, $a)), history_order_hash($order($listB, $b))];
        if ($prefix === 'field') {
            foreach ($moved as $id) {
                $records[] = ['type' => 'field.moved', 'name' => history_clip($b[$id]->name ?? '') ?? '', '_id' => $id,
                    '_P' => 'fields', '_o' => $full] + $internal($a[$id], $b[$id]);
            }
        } else {
            $records[] = ['type' => 'session.other', '_k' => $prefix . '.order', '_h' => $full];
        }
    }
    return $records;
}

/** @return list<array<string,mixed>> */
function history_diff_categories(array $a, array $b, mixed $listA, mixed $listB): array
{
    return history_diff_collection('category', $a, $b, $listA, $listB,
        static function (string $id, stdClass $before, stdClass $after, string $name): array {
            if (history_equal($before->defaultDuration ?? null, $after->defaultDuration ?? null)) {
                return [];
            }
            return [['type' => 'category.defaultDuration', 'name' => $name,
                'from' => history_number($before->defaultDuration ?? null), 'to' => history_number($after->defaultDuration ?? null),
                '_id' => $id, '_h' => [history_value_hash($before->defaultDuration ?? null), history_value_hash($after->defaultDuration ?? null)]]];
        }, ['color', 'defaultDuration']);
}

/** @return list<array<string,mixed>> */
function history_diff_teams(array $a, array $b, mixed $listA, mixed $listB): array
{
    return history_diff_collection('team', $a, $b, $listA, $listB, static fn (): array => [], ['color']);
}

/** @return list<array<string,mixed>> */
function history_diff_persons(array $a, array $b, array $teamsA, array $teamsB, mixed $listA, mixed $listB): array
{
    return history_diff_collection('person', $a, $b, $listA, $listB,
        static function (string $id, stdClass $before, stdClass $after, string $name) use ($teamsA, $teamsB): array {
            $records = [];
            $teamA = is_string($before->teamId ?? null) ? $before->teamId : null;
            $teamB = is_string($after->teamId ?? null) ? $after->teamId : null;
            if ($teamA !== $teamB) {
                $records[] = ['type' => 'person.team', 'name' => $name,
                    'from' => $teamA !== null && isset($teamsA[$teamA]) ? history_clip($teamsA[$teamA]->name ?? '') : null,
                    'to' => $teamB !== null && isset($teamsB[$teamB]) ? history_clip($teamsB[$teamB]->name ?? '') : null,
                    '_id' => $id, '_h' => [history_value_hash($teamA), history_value_hash($teamB)]];
            }
            $userA = field_person_account($before);
            $userB = field_person_account($after);
            if ($userA !== $userB) {
                $records[] = $userB === null
                    ? ['type' => 'person.unlinked', 'name' => $name, '_id' => $id, '_h' => [(string) $userA, null]]
                    : ['type' => 'person.linked', 'name' => $name, 'account' => null, '_a' => $userB, '_id' => $id,
                        '_h' => [$userA !== null ? (string) $userA : null, (string) $userB]];
            }
            return $records;
        }, ['color', 'teamId', 'userId']);
}

/** @return list<array<string,mixed>> */
function history_diff_fields(array $a, array $b, mixed $listA, mixed $listB): array
{
    $internal = static fn (stdClass $before, stdClass $after): array => [
        '_f' => (string) ($after->id ?? $before->id ?? ''),
        '_r' => property_exists($before, 'visibleTo') || property_exists($after, 'visibleTo') ? 1 : 0,
    ];
    return history_diff_collection('field', $a, $b, $listA, $listB,
        static function (string $id, stdClass $before, stdClass $after, string $name) use ($internal): array {
            $records = [];
            $extra = $internal($before, $after);
            foreach (['width' => 'field.width', 'visibleTo' => 'field.visibility'] as $prop => $type) {
                if (!history_equal($before->{$prop} ?? null, $after->{$prop} ?? null)) {
                    $records[] = ['type' => $type, 'name' => $name, '_id' => $id,
                        '_h' => [history_value_hash($before->{$prop} ?? null) ?? '-', history_value_hash($after->{$prop} ?? null) ?? '-']] + $extra;
                }
            }
            if (!history_equal($before->type ?? null, $after->type ?? null)) {
                $records[] = ['type' => 'field.type', 'name' => $name, 'to' => is_string($after->type ?? null) ? history_clip($after->type, 20) : null,
                    '_id' => $id, '_h' => [history_value_hash($before->type ?? null), history_value_hash($after->type ?? null)]] + $extra;
            }
            return $records;
        }, ['width', 'visibleTo', 'type'], $internal);
}

/**
 * builtinFields, layout und weitere Schlüssel der obersten Ebene.
 *
 * @return list<array<string,mixed>>
 */
function history_diff_settings(stdClass $old, stdClass $new): array
{
    $records = [];
    $ba = ($old->builtinFields ?? null) instanceof stdClass ? $old->builtinFields : new stdClass();
    $bb = ($new->builtinFields ?? null) instanceof stdClass ? $new->builtinFields : new stdClass();
    $get = static fn (stdClass $o, string $a, string $b): mixed => ($o->{$a} ?? null) instanceof stdClass ? ($o->{$a}->{$b} ?? null) : null;
    $materialA = $get($ba, 'material', 'enabled') === true;
    $materialB = $get($bb, 'material', 'enabled') === true;
    if ($materialA !== $materialB) {
        $records[] = ['type' => 'builtin.material', 'to' => $materialB, '_h' => [$materialA ? '1' : '0', $materialB ? '1' : '0']];
    }
    foreach (['notes', 'material'] as $field) {
        $x = $get($ba, $field, 'width');
        $y = $get($bb, $field, 'width');
        if (!history_equal($x, $y)) {
            $records[] = ['type' => 'builtin.width', 'field' => $field, '_h' => [history_value_hash($x) ?? '-', history_value_hash($y) ?? '-']];
        }
    }
    // Weitere Einstellungen in builtinFields (vorwärtskompatibel)
    $strip = static function (stdClass $o): stdClass {
        $copy = history_norm($o);
        foreach (['notes' => ['width'], 'material' => ['enabled', 'width']] as $key => $props) {
            if (($copy->{$key} ?? null) instanceof stdClass) {
                foreach ($props as $prop) {
                    unset($copy->{$key}->{$prop});
                }
                if (get_object_vars($copy->{$key}) === []) {
                    unset($copy->{$key});
                }
            }
        }
        return $copy;
    };
    if (!history_equal($strip($ba), $strip($bb))) {
        $records[] = ['type' => 'session.other', '_k' => 'builtinFields', '_h' => [history_value_hash($strip($ba)) ?? '-', history_value_hash($strip($bb)) ?? '-']];
    }
    $la = ($old->layout ?? null) instanceof stdClass ? $old->layout : new stdClass();
    $lb = ($new->layout ?? null) instanceof stdClass ? $new->layout : new stdClass();
    $wideA = ($la->wide ?? null) === true;
    $wideB = ($lb->wide ?? null) === true;
    if ($wideA !== $wideB) {
        $records[] = ['type' => 'layout.wide', 'to' => $wideB, '_h' => [$wideA ? '1' : '0', $wideB ? '1' : '0']];
    }
    $restA = clone $la;
    $restB = clone $lb;
    unset($restA->wide, $restB->wide);
    if (!history_equal($restA, $restB)) {
        $records[] = ['type' => 'session.other', '_k' => 'layout', '_h' => [history_value_hash($restA) ?? '-', history_value_hash($restB) ?? '-']];
    }
    $known = array_flip(['version', 'workshop', 'blockTypes', 'persons', 'teams', 'fields', 'builtinFields', 'layout', 'items', 'days']);
    $va = array_diff_key(get_object_vars($old), $known);
    $vb = array_diff_key(get_object_vars($new), $known);
    foreach (array_keys($va + $vb) as $key) {
        if (!history_equal($va[$key] ?? null, $vb[$key] ?? null)) {
            $records[] = ['type' => 'session.other', '_k' => history_clip((string) $key, 40),
                '_h' => [history_value_hash($va[$key] ?? null) ?? '-', history_value_hash($vb[$key] ?? null) ?? '-']];
        }
    }
    return $records;
}

// ── Zusammenfassen ───────────────────────────────────────────────────────────

/** Präfixe von Objekten, die hinzugefügt und entfernt werden (Entitäten). */
const HISTORY_ENTITY_PREFIXES = ['item', 'day', 'category', 'person', 'team', 'field'];

/** Entität eines Records (item:<id>, person:<id>, share:<konto>, …) oder null. */
function history_record_entity(array $r): ?string
{
    $type = (string) ($r['type'] ?? '');
    $prefix = (string) strstr($type, '.', true);
    if ($prefix === 'item' && isset($r['itemId'])) {
        return 'item:' . $r['itemId'];
    }
    if (in_array($prefix, ['day', 'category', 'person', 'team', 'field'], true) && isset($r['_id'])) {
        return $prefix . ':' . $r['_id'];
    }
    if (in_array($type, ['share.added', 'share.changed', 'share.removed'], true) && isset($r['_u'])) {
        return 'share:' . $r['_u'];
    }
    return null;
}

/** Schlüssel „dieselbe Eigenschaft“ für das Zusammenfassen; null = nie zusammenfassen (anhängen). */
function history_record_merge_key(array $r): ?string
{
    $type = (string) ($r['type'] ?? '');
    if (str_starts_with($type, 'live.') || str_starts_with($type, 'version.') || in_array($type, ['session.created',
        'session.copied', 'session.imported', 'owner.transferred', 'share.left', 'share.joined', 'edit.bulk', 'person.merged'], true)) {
        return null;
    }
    $entity = history_record_entity($r);
    if ($type === 'person.unlinked') {
        $type = 'person.linked'; // Verknüpfen und Lösen sind dieselbe Eigenschaft (userId)
    }
    return $type . '|' . ($entity ?? '') . '|' . ($r['_f'] ?? '') . '|' . ($r['_k'] ?? '') . '|'
        . ($entity === null ? ($r['_id'] ?? '') : '') . '|' . ($type === 'builtin.width' ? ($r['field'] ?? '') : '');
}

/**
 * Was Records betreffen, als Schlüssel: p:<Eigenschaft> (history_record_merge_key()),
 * o:<Liste> (Reihenfolge, die sie ändern), e:<Entität> (item:<id> …),
 * l:<Entität> (hinzugefügt oder entfernt) und '*' = unbekannt, also alles
 * (edit.bulk). Grundlage, um offene Einträge anderer zu schließen, die
 * dasselbe betreffen (history_touched_overlap(), activity_close_overlapping()).
 *
 * @param list<array<string,mixed>> $records
 * @return array<string,true>
 */
function history_records_touched(array $records): array
{
    $touched = [];
    foreach ($records as $r) {
        $type = (string) ($r['type'] ?? '');
        if ($type === 'edit.bulk') {
            $touched['*'] = true;
            continue;
        }
        $key = history_record_merge_key($r);
        if ($key !== null) {
            $touched['p:' . $key] = true;
        }
        $entity = history_record_entity($r);
        if ($entity !== null) {
            $touched['e:' . $entity] = true;
            if (str_ends_with($type, '.added') || str_ends_with($type, '.removed')) {
                $touched['l:' . $entity] = true;
            }
        }
        if (isset($r['_P']) && is_string($r['_P'])) {
            $touched['o:' . $r['_P']] = true;
        }
        foreach (['_fp', '_tp'] as $position) {
            $parent = history_parent_of($r[$position] ?? null);
            if ($parent !== null) {
                $touched['o:' . $parent] = true;
            }
        }
    }
    return $touched;
}

/**
 * Ob sich zwei Änderungsmengen (history_records_touched()) in die Quere
 * kommen: dieselbe Eigenschaft oder Reihenfolge, oder die eine fügt etwas
 * hinzu bzw. entfernt etwas, das die andere überhaupt betrifft. Verschiedene
 * Eigenschaften desselben Eintrags (Titel hier, Dauer dort) nicht.
 *
 * @param array<string,true> $a
 * @param array<string,true> $b
 */
function history_touched_overlap(array $a, array $b): bool
{
    if (($a !== [] && isset($b['*'])) || ($b !== [] && isset($a['*']))) {
        return true;
    }
    foreach ($a as $key => $_) {
        $key = (string) $key;
        $kind = substr($key, 0, 2);
        if (($kind === 'p:' || $kind === 'o:') && isset($b[$key])) {
            return true;
        }
        if ($kind === 'l:' && isset($b['e:' . substr($key, 2)])) {
            return true;
        }
        if ($kind === 'e:' && isset($b['l:' . substr($key, 2)])) {
            return true;
        }
    }
    return false;
}

/**
 * Fasst Änderungen derselben Person zur Netto-Wirkung zusammen: $new wird
 * nacheinander auf $old angewendet. Paare von/nach behalten das erste „von“
 * und das letzte „nach“ und fallen weg, wenn der Wert wieder der alte ist
 * (_h) – nur, wenn das „von“ des neuen Records das „nach“ des alten ist
 * (sonst hat jemand anderes dazwischen geändert; dann stehen beide da);
 * Hinzufügen und Löschen desselben Objekts heben sich auf (auch Löschen
 * und Wiederherstellen, ein anderer Titel bleibt als Umbenennung);
 * Änderungen an etwas gerade Hinzugefügtem gehören zum Hinzufügen; Mengen
 * (Mitwirkende) werden verrechnet; Verschieben und Umsortieren fallen weg,
 * wenn alles wieder an seinem Platz steht (_o); live.* und version.* werden
 * angehängt. Linear in der Zahl der Records (Index je Schlüssel und Entität).
 *
 * @param list<array<string,mixed>> $old
 * @param list<array<string,mixed>> $new
 * @return list<array<string,mixed>>
 */
function history_records_merge(array $old, array $new): array
{
    $merger = new HistoryMerger($old);
    foreach ($new as $record) {
        $merger->add($record);
    }
    return $merger->result();
}

final class HistoryMerger
{
    /** @var array<int,array<string,mixed>> Records nach Position (Lücken nach dem Entfernen) */
    private array $out = [];
    private int $next = 0;
    /** @var array<string,int> */
    private array $byKey = [];
    /** @var array<string,array<int,true>> */
    private array $byEntity = [];
    /** @var array<string,array<int,true>> Umsortierungen (Records mit _P) je Liste */
    private array $byParent = [];
    /** @var array<string,string> Liste → Reihenfolge, zu der alle Umsortierungen aufgehoben wurden */
    private array $restored = [];

    /** @param list<array<string,mixed>> $records bereits zusammengefasste Records */
    public function __construct(array $records = [])
    {
        foreach ($records as $record) {
            $this->append($record);
        }
    }

    /** @return list<array<string,mixed>> */
    public function result(): array
    {
        ksort($this->out);
        return array_values($this->out);
    }

    private function append(array $r): void
    {
        $this->put($this->next++, $r);
    }

    /**
     * Legt $r an Position $i ab (Reihenfolge stellt result() über die Position
     * her). Gibt es mehrere Records mit demselben Schlüssel (nicht anschließend,
     * siehe add()), wird mit dem neuesten verrechnet.
     */
    private function put(int $i, array $r): void
    {
        $this->out[$i] = $r;
        $key = history_record_merge_key($r);
        if ($key !== null && ($this->byKey[$key] ?? -1) <= $i) {
            $this->byKey[$key] = $i;
        }
        $entity = history_record_entity($r);
        if ($entity !== null) {
            $this->byEntity[$entity][$i] = true;
        }
        if (isset($r['_P']) && is_string($r['_P'])) {
            $this->byParent[$r['_P']][$i] = true;
        }
    }

    /**
     * Steht eine Liste (_P) wieder in der Reihenfolge, die sie vor der ersten
     * Umsortierung dieses Eintrags hatte, heben sich alle Umsortierungen dort
     * auf – auch die übrigen Records desselben Zurücksortierens ($restored).
     */
    private function cancelReorders(array $r): bool
    {
        $parent = isset($r['_P']) && is_string($r['_P']) ? $r['_P'] : null;
        $after = $r['_o'][1] ?? null;
        if ($parent === null || !is_string($after)) {
            return false;
        }
        if (($this->byParent[$parent] ?? []) === []) {
            return ($this->restored[$parent] ?? null) === $after;
        }
        $first = min(array_keys($this->byParent[$parent]));
        if (($this->out[$first]['_o'][0] ?? null) !== $after) {
            return false;
        }
        foreach (array_keys($this->byParent[$parent]) as $i) {
            $this->remove($i);
        }
        $this->restored[$parent] = $after;
        return true;
    }

    private function remove(int $i): void
    {
        $r = $this->out[$i] ?? null;
        if ($r === null) {
            return;
        }
        unset($this->out[$i]);
        $key = history_record_merge_key($r);
        if ($key !== null && ($this->byKey[$key] ?? null) === $i) {
            unset($this->byKey[$key]);
        }
        $entity = history_record_entity($r);
        if ($entity !== null) {
            unset($this->byEntity[$entity][$i]);
            if (($this->byEntity[$entity] ?? []) === []) {
                unset($this->byEntity[$entity]);
            }
        }
        if (isset($r['_P']) && is_string($r['_P'])) {
            unset($this->byParent[$r['_P']][$i]);
            if (($this->byParent[$r['_P']] ?? []) === []) {
                unset($this->byParent[$r['_P']]);
            }
        }
    }

    private function replace(int $i, array $r): void
    {
        $this->remove($i);
        $this->put($i, $r);
    }

    /** Position des ersten Records der Entität mit einem der Typen, sonst null. */
    private function findInEntity(string $entity, array $types): ?int
    {
        foreach (array_keys($this->byEntity[$entity] ?? []) as $i) {
            if (in_array($this->out[$i]['type'] ?? null, $types, true)) {
                return $i;
            }
        }
        return null;
    }

    /** @param array<string,mixed> $r */
    public function add(array $r): void
    {
        $type = (string) ($r['type'] ?? '');
        $entity = history_record_entity($r);
        $prefix = (string) strstr($type, '.', true);
        $suffix = substr($type, strlen($prefix) + 1);

        if ($entity !== null && $prefix === 'share') {
            $this->addShare($r, $entity);
            return;
        }
        if ($type === 'person.merged') {
            // Zusammenlegen (member_persons.php) steht immer für sich: nie in ein Hinzufügen verrechnet.
            $this->append($r);
            return;
        }
        if ($this->cancelReorders($r)) {
            return; // wieder in der alten Reihenfolge: Umsortieren und Zurücksortieren heben sich auf
        }
        if ($entity !== null && in_array($prefix, HISTORY_ENTITY_PREFIXES, true)) {
            if ($suffix === 'added') {
                $this->addAdded($r, $entity, $prefix);
                return;
            }
            if ($suffix === 'removed') {
                $this->addRemoved($r, $entity, $prefix);
                return;
            }
            $added = $this->findInEntity($entity, [$prefix . '.added']);
            if ($added !== null) {
                $this->foldIntoAdded($added, $r, $prefix, $suffix);
                return;
            }
        }

        $key = history_record_merge_key($r);
        if ($key === null) {
            $this->append($r);
            return;
        }
        if ($type === 'item.reordered') {
            $exists = $entity !== null ? $this->findInEntity($entity, ['item.reordered', 'item.moved']) : null;
            if ($exists === null) {
                $this->append($r);
            } else {
                $this->out[$exists]['title'] = $r['title'] ?? ($this->out[$exists]['title'] ?? '');
            }
            return;
        }
        $index = $this->byKey[$key] ?? null;
        if ($type === 'item.moved' && $index === null) {
            // Ein vorher nur umsortierter Eintrag wird jetzt verschoben: Die Reihenfolge der
            // alten Eltern vor dem Umsortieren gilt als Ausgangspunkt (zurück an den Platz = nichts).
            $reordered = $entity !== null ? $this->findInEntity($entity, ['item.reordered']) : null;
            if ($reordered !== null) {
                $was = $this->out[$reordered];
                $this->remove($reordered);
                if (is_string($was['_o'][0] ?? null) && isset($r['_o']) && ($was['_P'] ?? null) === history_parent_of($r['_fp'] ?? null)) {
                    $r['_o'][0] = $was['_o'][0];
                }
            }
            $this->append($r);
            return;
        }
        if ($index === null) {
            $this->append($r);
            return;
        }
        $existing = $this->out[$index];
        if ($type === 'item.persons') {
            $merged = history_merge_persons($existing, $r);
            $merged === null ? $this->remove($index) : $this->replace($index, $merged);
            return;
        }
        if ($type === 'item.moved') {
            if (($existing['_tp'] ?? null) !== ($r['_fp'] ?? null)) {
                // Jemand anderes hat den Eintrag dazwischen bewegt: nicht verrechnen.
                $this->append($r);
                return;
            }
            $merged = $r;
            $merged['fromParentTitle'] = $existing['fromParentTitle'] ?? null;
            $merged['_fp'] = $existing['_fp'] ?? null;
            $merged['_o'] = [$existing['_o'][0] ?? null, $r['_o'][1] ?? null];
            $this->remove($index);
            if ($merged['_fp'] === ($merged['_tp'] ?? null)) {
                // Zurück bei den alten Eltern: an derselben Stelle wie vorher = nichts, sonst umsortiert.
                if (is_string($merged['_o'][0]) && $merged['_o'][0] === $merged['_o'][1]) {
                    return;
                }
                $reordered = ['type' => 'item.reordered', 'itemId' => $r['itemId'], 'title' => $r['title'] ?? ''];
                $parent = history_parent_of($merged['_tp']);
                if ($parent !== null && is_string($merged['_o'][0]) && is_string($merged['_o'][1])) {
                    $reordered += ['_P' => $parent, '_o' => $merged['_o']];
                }
                $this->add($reordered);
                return;
            }
            $this->append($merged);
            return;
        }
        if (!isset($existing['_h'], $r['_h'])) {
            return; // gleiche Meldung ohne Werte: einmal genügt
        }
        if (($existing['_h'][1] ?? null) !== ($r['_h'][0] ?? null) && !str_ends_with((string) ($r['_k'] ?? ''), '.order')) {
            // Das „von“ ist nicht das letzte „nach“: Jemand anderes hat den Wert dazwischen geändert.
            // Nicht verrechnen (sonst verschwände z. B. das Zurücksetzen fremder Arbeit), beide aufführen.
            $this->append($r);
            return;
        }
        $merged = $r;
        if (array_key_exists('from', $existing)) {
            $merged['from'] = $existing['from'];
        }
        $merged['_h'] = [$existing['_h'][0] ?? null, $r['_h'][1] ?? null];
        if ($merged['_h'][0] === $merged['_h'][1]) {
            $this->remove($index);
            return;
        }
        if ($type === 'item.field') {
            $merged['change'] = history_field_change($merged['_h'][0], $merged['_h'][1]);
        }
        if (str_starts_with($type, 'link.')) {
            $merged['action'] = history_link_action($merged['_h'][0], $merged['_h'][1]);
        }
        if ($type === 'person.linked' || $type === 'person.unlinked') {
            $merged = $merged['_h'][1] === null
                ? ['type' => 'person.unlinked', 'name' => $r['name'] ?? '', '_id' => $r['_id'] ?? null, '_h' => $merged['_h']]
                : ['type' => 'person.linked', 'name' => $r['name'] ?? '', 'account' => null, '_a' => (int) $merged['_h'][1],
                    '_id' => $r['_id'] ?? null, '_h' => $merged['_h']];
        }
        $this->replace($index, $merged);
    }

    private function addAdded(array $r, string $entity, string $prefix): void
    {
        $removed = $this->findInEntity($entity, [$prefix . '.removed']);
        if ($removed === null) {
            $this->append($r);
            return;
        }
        // Gelöscht und wiederhergestellt: hebt sich auf, ein anderer Titel bleibt als Umbenennung.
        $was = $this->out[$removed];
        $this->remove($removed);
        $from = $prefix === 'day' ? ($was['day']['title'] ?? null) : ($prefix === 'item' ? ($was['title'] ?? null) : ($was['name'] ?? null));
        $to = $prefix === 'day' ? ($r['day']['title'] ?? null) : ($prefix === 'item' ? ($r['title'] ?? null) : ($r['name'] ?? null));
        if ($from === $to) {
            return;
        }
        $rename = $prefix === 'item'
            ? ['type' => 'item.title', 'itemId' => $r['itemId'], 'from' => (string) $from, 'to' => (string) $to]
            : ['type' => $prefix . '.renamed', 'from' => (string) ($from ?? ''), 'to' => (string) ($to ?? ''), '_id' => $r['_id'] ?? null];
        foreach (['_f', '_r'] as $key) {
            if (isset($r[$key])) {
                $rename[$key] = $r[$key];
            }
        }
        $rename['_h'] = [history_value_hash($from), history_value_hash($to)];
        $this->add($rename);
    }

    private function addRemoved(array $r, string $entity, string $prefix): void
    {
        $added = $this->findInEntity($entity, [$prefix . '.added']);
        $original = null;
        foreach (array_keys($this->byEntity[$entity] ?? []) as $i) {
            $c = $this->out[$i];
            if ($original === null && in_array($c['type'], ['item.title', $prefix . '.renamed'], true)) {
                $original = $c['from'] ?? null;
            }
        }
        foreach (array_keys($this->byEntity[$entity] ?? []) as $i) {
            $this->remove($i);
        }
        if ($added !== null) {
            return; // hinzugefügt und wieder gelöscht: nichts
        }
        if ($original !== null && $prefix !== 'day') {
            $r[$prefix === 'item' ? 'title' : 'name'] = $original;
        }
        $this->append($r);
    }

    /** Änderungen an etwas gerade Hinzugefügtem gehören zum Hinzufügen. */
    private function foldIntoAdded(int $added, array $r, string $prefix, string $suffix): void
    {
        $record = $this->out[$added];
        $type = (string) $r['type'];
        if ($type === 'item.title') {
            $record['title'] = $r['to'];
        } elseif ($type === 'item.type') {
            $record['itemType'] = $r['to'];
        } elseif ($type === 'item.moved') {
            $record['parentTitle'] = $r['toParentTitle'] ?? null;
            if (isset($r['toDay'])) {
                $record['day'] = $r['toDay'];
            }
        } elseif ($suffix === 'renamed' && $prefix !== 'day') {
            $record['name'] = $r['to'];
        } elseif ($type === 'day.renamed' && is_array($record['day'] ?? null)) {
            $record['day']['title'] = $r['to'] === '' ? null : $r['to'];
        } else {
            return;
        }
        $this->out[$added] = $record;
    }

    /** Freigaben derselben Person: Zustand vor dem ersten und nach dem letzten Record. */
    private function addShare(array $r, string $entity): void
    {
        $index = null;
        foreach (array_keys($this->byEntity[$entity] ?? []) as $i) {
            $index = $i;
        }
        if ($index === null) {
            $this->append($r);
            return;
        }
        $existing = $this->out[$index];
        $this->remove($index);
        $before = match ($existing['type']) {
            'share.added' => null,
            'share.changed' => $existing['from'] ?? null,
            default => $existing['_p'] ?? null,  // share.removed: entzogene Stufe
        };
        $after = match ($r['type']) {
            'share.added' => $r['permission'] ?? null,
            'share.changed' => $r['to'] ?? null,
            default => null,
        };
        if ($before === $after) {
            return;
        }
        $base = ['name' => $r['name'] ?? ($existing['name'] ?? null), '_u' => $r['_u']];
        if ($before === null) {
            $this->append(['type' => 'share.added', 'permission' => $after] + $base);
        } elseif ($after === null) {
            $this->append(['type' => 'share.removed', '_p' => $before] + $base);
        } else {
            $this->append(['type' => 'share.changed', 'from' => $before, 'to' => $after] + $base);
        }
    }
}

/**
 * Aktion eines Links aus den Token-Hashes vorher/nachher (null = aus):
 * eingeschaltet, ausgeschaltet oder erneuert (anderes Token, auch aus und
 * wieder ein – der alte Link gilt dann nicht mehr).
 */
function history_link_action(?string $before, ?string $after): string
{
    if ($before === null) {
        return 'enabled';
    }
    return $after === null ? 'disabled' : 'renewed';
}

/**
 * Mitwirkende eines Eintrags: add = (A1 − R2) ∪ (A2 − R1), rem = (R1 − A2) ∪ (R2 − A1).
 *
 * @param array<string,mixed> $a
 * @param array<string,mixed> $b
 * @return array<string,mixed>|null null = keine Netto-Änderung
 */
function history_merge_persons(array $a, array $b): ?array
{
    $a1 = array_map('strval', $a['_add'] ?? []);
    $r1 = array_map('strval', $a['_rem'] ?? []);
    $a2 = array_map('strval', $b['_add'] ?? []);
    $r2 = array_map('strval', $b['_rem'] ?? []);
    $add = array_values(array_unique([...array_diff($a1, $r2), ...array_diff($a2, $r1)]));
    $rem = array_values(array_unique([...array_diff($r1, $a2), ...array_diff($r2, $a1)]));
    if ($add === [] && $rem === []) {
        return null;
    }
    // `+` statt array_merge(): Personen-IDs wie "1" wären sonst neu nummeriert.
    $names = (array) ($b['_n'] ?? []) + (array) ($a['_n'] ?? []);
    return history_persons_record((string) $b['itemId'], (string) ($b['title'] ?? ''), $add, $rem, $names);
}

/**
 * Begrenzt die Records eines Eintrags auf HISTORY_RECORDS_MAX; weitere werden
 * nur gezählt, je [Typ, Feld-ID, eingeschränkt] (JSON als Schlüssel), damit
 * das Schwärzen beim Lesen auch die Zähler eines unsichtbaren Feldes erkennt.
 *
 * @param list<array<string,mixed>> $records
 * @param array<string,int>         $more
 * @return array{0: list<array<string,mixed>>, 1: array<string,int>}
 */
function history_records_cap(array $records, array $more, int $max = HISTORY_RECORDS_MAX): array
{
    if (count($records) <= $max) {
        return [$records, $more];
    }
    foreach (array_slice($records, $max) as $r) {
        $key = json_encode([(string) $r['type'], isset($r['_f']) ? (string) $r['_f'] : null, empty($r['_r']) ? 0 : 1],
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        $more[$key] = ($more[$key] ?? 0) + 1;
    }
    return [array_slice($records, 0, $max), $more];
}

/** Record ohne interne Schlüssel (für Antworten). @return array<string,mixed> */
function history_record_public(array $r): array
{
    foreach (array_keys($r) as $key) {
        if (is_string($key) && str_starts_with($key, '_')) {
            unset($r[$key]);
        }
    }
    return $r;
}
