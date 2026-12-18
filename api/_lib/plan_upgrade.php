<?php
/**
 * Datenformat-Umstellung (Welle 6): bringt Plandaten aus älteren Ständen in
 * das heutige Format. Rein (keine Datenbank, keine Seiteneffekte außer am
 * übergebenen Objekt) bis auf den Abschnitt „Migration 14“ am Ende.
 *
 *  - Das eingebaute Feld „Material“ gibt es nicht mehr: `item.material` wird
 *    entfernt, nicht leere Werte wandern in das eigene Textfeld „Material“
 *    (id "material-field" oder die erste freie Variante "material-field-2", …),
 *    Breite = alte Material-Breite bzw. "half". Bei 20 eigenen Feldern
 *    stattdessen an die Notizen ("Material: …"). `builtinFields.material`
 *    entfällt immer.
 *  - War Material ausgeschaltet (der Normalfall seit Welle 4), entfallen Werte,
 *    die genau einem Material-Text der eingebauten Bibliothek v1/v2 (de/en)
 *    entsprechen (Leerraum am Rand und mehrfacher Leerraum zählen nicht): Das
 *    sind übernommene Bausteine, kein eigener Text; ältere Versionen behalten
 *    sie. Alles andere bleibt erhalten.
 *  - Feldtyp "text" (einzeilig) gibt es nicht mehr: er wird "longtext", eine
 *    automatische Breite wird "half".
 *
 * Deterministisch und idempotent; das TypeScript-Gegenstück
 * src/lib/plan-upgrade.ts liefert für jede Eingabe dasselbe Ergebnis
 * (gemeinsame Fixtures in tests/api/fixtures/plan-upgrade/, Eigenschaftstest
 * über beide Sprachen in tests/api/plan-upgrade.test.ts). Die Standardfelder
 * neuer Sessions (models.php new_session_data()) sind NIE Teil davon, sonst
 * käme ein gelöschtes Standardfeld beim nächsten Speichern zurück.
 *
 * Der Server wendet die Umstellung an jedem Ein- und Ausgang an (Anlegen,
 * Speichern nach dem Zusammenführen unsichtbarer Felder, MCP vor der
 * Schema-Prüfung, Wiederherstellen, Lesen, Versionen, beide Seiten im
 * Verlauf); gespeicherte Versionen werden nie umgeschrieben, sondern beim
 * Lesen umgestellt. Migration 14 stellt die gespeicherten Sessions einmalig um.
 */

declare(strict_types=1);

/** ID des Feldes „Material“, in das alte Material-Werte wandern. */
const SP_MATERIAL_FIELD_ID = 'material-field';
/** Name dieses Feldes (gleich in Deutsch und Englisch). */
const SP_MATERIAL_FIELD_NAME = 'Material';
/** Vorsatz, wenn Material an die Notizen angehängt wird (Session hat schon 20 Felder). */
const SP_MATERIAL_NOTES_PREFIX = 'Material: ';
/** Gültige Feldbreiten (FieldWidth). */
const SP_PLAN_FIELD_WIDTHS = ['full', 'half', 'third'];

/**
 * Material-Texte der eingebauten Bibliothek v1 (public/data/defaultLibrary.v1*.json)
 * und v2 (public/data/defaultLibrary.v2*.json), Deutsch und Englisch, mit
 * normalisiertem Leerraum. Muss LEGACY_LIBRARY_MATERIAL in
 * src/lib/plan-upgrade.ts entsprechen (geprüft in src/test/planUpgrade.test.ts).
 */
const SP_LEGACY_LIBRARY_MATERIAL = [
    'Namensschilder, Moderationskarten',
    'Entweder-Oder-Fragen -> [Generator](https://example.com/check-in)',
    'Kaffee, Tee, Snacks',
    'Flipcharts, Marker, Post-Its',
    'Beamer, Flipcharts',
    'Feedback-Karten',
    'Agenda-Folien',
    'Präsentation',
    'Kaffee, Tee',
    'Arbeitsmaterialien',
    'Flipchart',
    'Feedback-Bögen',
    '[Check-In-Frage](https://example.com/check-in)',
    'Name tags, index cards',
    'Either-Or questions -> [Generator](https://example.com/check-in)',
    'Coffee, tea, snacks',
    'Flipcharts, markers, sticky notes',
    'Projector, flipcharts',
    'Feedback cards',
    'Agenda slides',
    'Presentation',
    'Coffee, tea',
    'Work materials',
    'Feedback forms',
    '[Check-In question](https://example.com/check-in)',
    'Mikrofon, Musik, Präsentation',
    'Stimmkarten',
    'Stimmzettel, Wahlurne, Zählkommission',
    'Kaffee, Tee, Wasser',
    'Stimmzettel, Wahlurne',
    'Musik, Licht, Mikrofone',
    'Microphone, music, slides',
    'Voting cards',
    'Ballot papers, ballot box, counting committee',
    'Coffee, tea, water',
    'Ballot papers, ballot box',
    'Music, lights, microphones',
];

/** Entfernt ASCII-Leerraum (Tab, LF, VT, FF, CR, Leerzeichen) am Rand – wie asciiTrim() im Client. */
function plan_upgrade_ascii_trim(string $value): string
{
    return (string) preg_replace('/^[\x09-\x0D\x20]+|[\x09-\x0D\x20]+$/', '', $value);
}

/** Rand-Leerraum weg, innerer ASCII-Leerraum zu einem Leerzeichen. */
function plan_upgrade_normalise_space(string $value): string
{
    return (string) preg_replace('/[\x09-\x0D\x20]+/', ' ', plan_upgrade_ascii_trim($value));
}

/** Ob $value (normalisiert) ein Material-Text der eingebauten Bibliothek v1/v2 ist. */
function plan_upgrade_is_library_material(string $value): bool
{
    static $set = null;
    $set ??= array_fill_keys(SP_LEGACY_LIBRARY_MATERIAL, true);
    return isset($set[plan_upgrade_normalise_space($value)]);
}

/**
 * Eine Zahl als Text, genau wie String(n) in JavaScript (Number#toString):
 * kürzeste Ziffernfolge, die die Zahl eindeutig wiedergibt; Exponentenschreibweise
 * ab 1e21 und unter 1e-6. Ganze Zahlen über 2^53 werden wie in JavaScript gerundet.
 */
function plan_upgrade_number_string(int|float $n): ?string
{
    if (is_int($n)) {
        if ($n >= -9007199254740992 && $n <= 9007199254740992) {
            return (string) $n;
        }
        $n = (float) $n;
    }
    if (!is_finite($n)) {
        return null;
    }
    if ($n == 0.0) {
        return '0';
    }
    $sign = $n < 0 ? '-' : '';
    $abs = abs($n);
    $digits = '';
    $exp = 0;
    for ($precision = 0; $precision <= 17; $precision++) {
        $s = sprintf('%.' . $precision . 'e', $abs);
        if ((float) $s === $abs || $precision === 17) {
            if (!preg_match('/^(\d)(?:\.(\d+))?e([+-]\d+)$/', $s, $m)) {
                return null;
            }
            $digits = rtrim($m[1] . ($m[2] ?? ''), '0');
            $exp = (int) $m[3];
            break;
        }
    }
    if ($digits === '') {
        $digits = '0';
    }
    $k = strlen($digits);
    $point = $exp + 1; // Wert = 0.digits × 10^point
    if ($k <= $point && $point <= 21) {
        return $sign . $digits . str_repeat('0', $point - $k);
    }
    if (0 < $point && $point <= 21) {
        return $sign . substr($digits, 0, $point) . '.' . substr($digits, $point);
    }
    if (-6 < $point && $point <= 0) {
        return $sign . '0.' . str_repeat('0', -$point) . $digits;
    }
    $e = $point - 1;
    $mantissa = $k === 1 ? $digits : $digits[0] . '.' . substr($digits, 1);
    return $sign . $mantissa . 'e' . ($e < 0 ? '-' : '+') . abs($e);
}

/**
 * Material-Wert eines Eintrags als Text (Zahlen wie in JavaScript), null für
 * alles, was nie angezeigt wurde (null, true/false, Listen, Objekte).
 */
function plan_upgrade_material_text(mixed $raw): ?string
{
    if (is_string($raw)) {
        return $raw;
    }
    if (is_int($raw) || is_float($raw)) {
        return plan_upgrade_number_string($raw);
    }
    return null;
}

/**
 * Ruft $fn für jeden Eintrag (stdClass) in data.items und data.days[*].items
 * auf, in jeder Tiefe (children), in fester Reihenfolge.
 */
function plan_upgrade_walk_items(stdClass $data, callable $fn): void
{
    $walk = static function (mixed $items) use (&$walk, $fn): void {
        if (!is_array($items)) {
            return;
        }
        foreach ($items as $item) {
            if (!$item instanceof stdClass) {
                continue;
            }
            $fn($item);
            if (property_exists($item, 'children')) {
                $walk($item->children);
            }
        }
    };
    if (property_exists($data, 'items')) {
        $walk($data->items);
    }
    if (property_exists($data, 'days') && is_array($data->days)) {
        foreach ($data->days as $day) {
            if ($day instanceof stdClass && property_exists($day, 'items')) {
                $walk($day->items);
            }
        }
    }
}

/**
 * Stellt $data an Ort und Stelle um (siehe Dateikopf) und berichtet, was
 * geschah. $maxFields = höchstens so viele eigene Felder darf das Ergebnis
 * haben, bevor Material an die Notizen geht (für Nicht-Eigentümer*innen:
 * 20 minus die für sie unsichtbaren Felder). $dropLibraryMaterial = false
 * behält auch Bibliothekstexte (MCP: ausdrücklich geschickte Werte).
 * $reservedIds = Feld-IDs, die nie Ziel sind und nie neu vergeben werden
 * (die für die schreibende Person unsichtbaren Felder: Material landet nie
 * in einem Feld, das sie nicht sehen darf).
 *
 * Ein vorhandenes Textfeld ist nur Ziel, wenn kein Wert durch das Anhängen
 * länger als SP_MAX_LONGTEXT_LENGTH Zeichen würde; sonst kommt die nächste
 * freie ID dran. Ein einzelner alter Material-Text, der schon allein länger
 * ist, zieht unverändert um (gespeicherte, unveränderte Werte dulden REST
 * und MCP).
 *
 * @param list<string> $reservedIds
 * @return array{changed: bool, materialItems: int, materialDropped: int, materialEnabled: bool,
 *   materialTarget: ?string, materialFieldId: ?string, builtinMaterialRemoved: bool, textFields: list<int>}
 */
function plan_upgrade(stdClass $data, int $maxFields = 20, bool $dropLibraryMaterial = true, array $reservedIds = []): array
{
    $report = [
        'changed' => false,
        'materialItems' => 0,
        'materialDropped' => 0,
        'materialEnabled' => false,
        'materialTarget' => null,
        'materialFieldId' => null,
        'builtinMaterialRemoved' => false,
        'textFields' => [],
    ];

    // 1. Eingebaute Einstellungen: war Material eingeschaltet, welche Breite?
    $builtin = property_exists($data, 'builtinFields') && $data->builtinFields instanceof stdClass ? $data->builtinFields : null;
    $material = $builtin !== null && property_exists($builtin, 'material') && $builtin->material instanceof stdClass
        ? $builtin->material : null;
    $enabled = $material !== null && property_exists($material, 'enabled') && $material->enabled === true;
    $materialWidth = $material !== null && property_exists($material, 'width')
        && in_array($material->width, SP_PLAN_FIELD_WIDTHS, true) ? $material->width : null;
    $report['materialEnabled'] = $enabled;
    if ($builtin !== null && property_exists($builtin, 'material')) {
        unset($builtin->material);
        $report['builtinMaterialRemoved'] = true;
        $report['changed'] = true;
    }

    // 2. Material-Werte einsammeln und den Schlüssel überall entfernen.
    /** @var list<array{0: stdClass, 1: string}> $found */
    $found = [];
    $dropped = 0;
    $changed = false;
    plan_upgrade_walk_items($data, static function (stdClass $item) use (&$found, &$dropped, &$changed, $enabled, $dropLibraryMaterial): void {
        if (!property_exists($item, 'material')) {
            return;
        }
        $text = plan_upgrade_material_text($item->material);
        unset($item->material);
        $changed = true;
        if ($text === null || plan_upgrade_ascii_trim($text) === '') {
            return;
        }
        if (!$enabled && $dropLibraryMaterial && plan_upgrade_is_library_material($text)) {
            $dropped++;
            return;
        }
        $found[] = [$item, $text];
    });
    if ($changed) {
        $report['changed'] = true;
    }
    $report['materialDropped'] = $dropped;

    // 3. Feldtyp "text" → "longtext" (automatische Breite → "half").
    if (property_exists($data, 'fields') && is_array($data->fields)) {
        foreach ($data->fields as $index => $field) {
            if ($field instanceof stdClass && property_exists($field, 'type') && $field->type === 'text') {
                $field->type = 'longtext';
                if (!property_exists($field, 'width') || !in_array($field->width, SP_PLAN_FIELD_WIDTHS, true)) {
                    $field->width = 'half';
                }
                $report['textFields'][] = (int) $index;
                $report['changed'] = true;
            }
        }
    }

    // 4. Material unterbringen.
    if ($found !== []) {
        $report['materialItems'] = count($found);
        $fieldsUsable = !property_exists($data, 'fields') || $data->fields === null || is_array($data->fields);
        $fields = $fieldsUsable && property_exists($data, 'fields') && is_array($data->fields) ? $data->fields : [];
        $target = null;
        if ($fieldsUsable) {
            // Die erste Definition je ID, einmal nachgeschlagen (linear auch bei sehr vielen Feldern).
            $byId = [];
            foreach ($fields as $field) {
                if ($field instanceof stdClass && property_exists($field, 'id') && is_string($field->id) && !isset($byId[$field->id])) {
                    $byId[$field->id] = $field;
                }
            }
            $reserved = [];
            foreach ($reservedIds as $reservedId) {
                $reserved[(string) $reservedId] = true;
            }
            $overflowing = plan_upgrade_overflowing_fields($found);
            // Erste ID aus material-field, material-field-2, …: ein Text-Feld mit ihr ist das Ziel,
            // eine freie wird neu angelegt, ein anderes (oder reserviertes) Feld mit ihr wird
            // übersprungen. Spätestens nach count($byId) + count($reserved) IDs ist eine frei.
            $last = count($byId) + count($reserved) + 1;
            for ($n = 1; $n <= $last; $n++) {
                $candidate = $n === 1 ? SP_MATERIAL_FIELD_ID : SP_MATERIAL_FIELD_ID . '-' . $n;
                if (isset($reserved[$candidate])) {
                    continue;
                }
                $existing = $byId[$candidate] ?? null;
                if ($existing === null) {
                    if (count($fields) < $maxFields) {
                        $fields[] = (object) [
                            'id' => $candidate,
                            'name' => SP_MATERIAL_FIELD_NAME,
                            'type' => 'longtext',
                            'width' => $materialWidth ?? 'half',
                        ];
                        $data->fields = $fields;
                        $target = $candidate;
                        $report['materialTarget'] = 'field';
                        if ($enabled && $materialWidth === null) {
                            // Notizen und Material standen nebeneinander: so bleibt es (Notizen halbe Breite).
                            $notes = property_exists($builtin, 'notes') && $builtin->notes instanceof stdClass ? $builtin->notes : null;
                            if ($notes === null) {
                                $builtin->notes = (object) ['width' => 'half'];
                            } elseif (!property_exists($notes, 'width') || !in_array($notes->width, SP_PLAN_FIELD_WIDTHS, true)) {
                                $notes->width = 'half';
                            }
                        }
                    }
                    break;
                }
                if (property_exists($existing, 'type') && $existing->type === 'longtext' && !isset($overflowing[$candidate])) {
                    $target = $candidate;
                    $report['materialTarget'] = 'existing';
                    break;
                }
            }
        }
        if ($target !== null) {
            $report['materialFieldId'] = $target;
            foreach ($found as [$item, $text]) {
                if (!property_exists($item, 'fieldValues') || !$item->fieldValues instanceof stdClass) {
                    $item->fieldValues = new stdClass();
                }
                $old = property_exists($item->fieldValues, $target) ? $item->fieldValues->{$target} : null;
                $item->fieldValues->{$target} = is_string($old) && $old !== '' && $old !== $text ? $old . "\n\n" . $text : $text;
            }
        } else {
            $report['materialTarget'] = 'notes';
            foreach ($found as [$item, $text]) {
                $notes = property_exists($item, 'notes') ? (plan_upgrade_material_text($item->notes) ?? '') : '';
                $item->notes = ($notes === '' ? '' : $notes . "\n\n") . SP_MATERIAL_NOTES_PREFIX . $text;
            }
        }
    }

    // 5. Leere eingebaute Einstellungen fallen weg.
    if ($report['builtinMaterialRemoved'] && $builtin !== null && get_object_vars($builtin) === []) {
        unset($data->builtinFields);
    }
    return $report;
}

/**
 * Feld-IDs, deren Wert in mindestens einem Eintrag aus $found durch das
 * Anhängen von Material ("alt\n\nneu") länger als SP_MAX_LONGTEXT_LENGTH
 * Zeichen (Unicode-Codepunkte, wie die Schema-Prüfung) würde. Ein Durchgang
 * über die Werte der betroffenen Einträge.
 *
 * @param list<array{0: stdClass, 1: string}> $found
 * @return array<string,true>
 */
function plan_upgrade_overflowing_fields(array $found): array
{
    $over = [];
    foreach ($found as [$item, $text]) {
        $values = property_exists($item, 'fieldValues') && $item->fieldValues instanceof stdClass ? $item->fieldValues : null;
        if ($values === null) {
            continue;
        }
        $textLength = null;
        foreach (get_object_vars($values) as $key => $old) {
            $key = (string) $key;
            if (isset($over[$key]) || !is_string($old) || $old === '' || $old === $text
                || strlen($old) + 2 + strlen($text) <= SP_MAX_LONGTEXT_LENGTH) {
                continue; // Bytes >= Zeichen: passt sicher
            }
            $textLength ??= mb_strlen($text);
            if (mb_strlen($old) + 2 + $textLength > SP_MAX_LONGTEXT_LENGTH) {
                $over[$key] = true;
            }
        }
    }
    return $over;
}

/**
 * Ob plan_upgrade() an $data etwas ändern würde (genau, ohne etwas zu ändern):
 * builtinFields.material, ein Eintrag mit "material" oder ein Feld vom Typ "text".
 */
function plan_upgrade_leftover(stdClass $data): bool
{
    if (property_exists($data, 'builtinFields') && $data->builtinFields instanceof stdClass
        && property_exists($data->builtinFields, 'material')) {
        return true;
    }
    if (property_exists($data, 'fields') && is_array($data->fields)) {
        foreach ($data->fields as $field) {
            if ($field instanceof stdClass && property_exists($field, 'type') && $field->type === 'text') {
                return true;
            }
        }
    }
    $found = false;
    plan_upgrade_walk_items($data, static function (stdClass $item) use (&$found): void {
        $found = $found || property_exists($item, 'material');
    });
    return $found;
}

/**
 * Schneller Weg: ob kompakt kodiertes JSON (wie der Server es speichert)
 * etwas Umzustellendes enthalten kann. Keine falschen Negative: In Texten
 * sind Anführungszeichen maskiert, beide Teilstrings entstehen nur aus
 * Schlüsseln bzw. dem Wert "text" eines Schlüssels "type".
 */
function plan_upgrade_needed(string $json): bool
{
    return str_contains($json, '"material"') || str_contains($json, '"type":"text"');
}

/**
 * Stellt gespeichertes JSON um; null = nichts zu tun (oder kein Objekt).
 */
function plan_upgrade_json(string $json, int $maxFields = 20, ?array &$report = null): ?string
{
    $report = null;
    if (!plan_upgrade_needed($json)) {
        return null;
    }
    $data = json_decode_stored($json);
    if (!$data instanceof stdClass) {
        return null;
    }
    $report = plan_upgrade($data, $maxFields);
    return $report['changed'] ? json_encode_stored($data) : null;
}

/** Dekodiert gespeichertes JSON und stellt es um (für Lesewege; ändert nichts Gespeichertes). */
function plan_data_decoded(string $json, int $maxFields = 20): mixed
{
    $data = json_decode_stored($json);
    if ($data instanceof stdClass && plan_upgrade_needed($json)) {
        plan_upgrade($data, $maxFields);
    }
    return $data;
}

/**
 * Was die Prüfung einer Umstellung braucht, aus den Daten VOR plan_upgrade():
 * je Eintrag mit Material (Pfad → Text, null = nichts Anzeigbares), die Zahl
 * aller Einträge und ob Material eingeschaltet war. Klein gegenüber einer
 * zweiten dekodierten Kopie (Migration 14 dekodiert jede Zeile nur einmal).
 *
 * @return array{count: int, values: array<string,?string>, enabled: bool}
 */
function plan_upgrade_snapshot(stdClass $data): array
{
    $builtin = property_exists($data, 'builtinFields') && $data->builtinFields instanceof stdClass ? $data->builtinFields : null;
    $material = $builtin !== null && property_exists($builtin, 'material') && $builtin->material instanceof stdClass ? $builtin->material : null;
    $snapshot = [
        'count' => 0,
        'values' => [],
        'enabled' => $material !== null && property_exists($material, 'enabled') && $material->enabled === true,
    ];
    plan_upgrade_walk_paths($data, static function (stdClass $item, string $path) use (&$snapshot): void {
        $snapshot['count']++;
        if (property_exists($item, 'material')) {
            $snapshot['values'][$path] = plan_upgrade_material_text($item->material);
        }
    });
    return $snapshot;
}

/**
 * Wie plan_upgrade_walk_items(), mit einem festen Pfad je Eintrag
 * ("i/0", "i/0/c/1", "d2/3" …), für die Prüfung einer Umstellung.
 */
function plan_upgrade_walk_paths(stdClass $data, callable $fn): void
{
    $walk = static function (mixed $items, string $path) use (&$walk, $fn): void {
        if (!is_array($items)) {
            return;
        }
        foreach ($items as $i => $item) {
            if (!$item instanceof stdClass) {
                continue;
            }
            $fn($item, $path . '/' . $i);
            if (property_exists($item, 'children')) {
                $walk($item->children, $path . '/' . $i . '/c');
            }
        }
    };
    if (property_exists($data, 'items')) {
        $walk($data->items, 'i');
    }
    if (property_exists($data, 'days') && is_array($data->days)) {
        foreach ($data->days as $d => $day) {
            if ($day instanceof stdClass && property_exists($day, 'items')) {
                $walk($day->items, 'd' . $d);
            }
        }
    }
}

/**
 * Unabhängige Prüfung einer Umstellung (für Migration 14): Jeder alte,
 * nicht leere Material-Wert steht unverändert im Ziel desselben Eintrags
 * (Feld bzw. Notizen) – außer Bibliothekstexten bei ausgeschaltetem Material –,
 * kein Eintrag fehlt, und eine zweite Umstellung ändert nichts mehr (kein
 * Material, kein Feldtyp "text" übrig). Liest $after nur. Liefert null oder
 * den Grund.
 *
 * @param array{count: int, values: array<string,?string>, enabled: bool} $snapshot plan_upgrade_snapshot() davor
 * @param array<string,mixed> $report Bericht von plan_upgrade()
 */
function plan_upgrade_verify_snapshot(array $snapshot, stdClass $after, array $report): ?string
{
    $target = $report['materialTarget'] ?? null;
    $fieldId = $report['materialFieldId'] ?? null;
    $values = $snapshot['values'];
    $count = 0;
    $matched = 0;
    $problem = null;
    plan_upgrade_walk_paths($after, static function (stdClass $item, string $path) use (&$count, &$matched, &$problem, $values, $snapshot, $target, $fieldId): void {
        $count++;
        if ($problem !== null) {
            return;
        }
        if (property_exists($item, 'material')) {
            $problem = 'material an ' . $path . ' ist noch da';
            return;
        }
        if (!array_key_exists($path, $values)) {
            return;
        }
        $matched++;
        $text = $values[$path];
        if ($text === null || plan_upgrade_ascii_trim($text) === '' || (!$snapshot['enabled'] && plan_upgrade_is_library_material($text))) {
            return;
        }
        if ($target === 'notes') {
            $notes = is_string($item->notes ?? null) ? $item->notes : '';
            if (!str_contains($notes, SP_MATERIAL_NOTES_PREFIX . $text)) {
                $problem = 'Material von ' . $path . ' fehlt in den Notizen';
            }
            return;
        }
        $value = is_string($fieldId) && ($item->fieldValues ?? null) instanceof stdClass ? ($item->fieldValues->{$fieldId} ?? null) : null;
        if (!is_string($value) || !str_contains($value, $text)) {
            $problem = 'Material von ' . $path . ' fehlt im Feld';
        }
    });
    if ($problem !== null) {
        return $problem;
    }
    if ($count !== $snapshot['count']) {
        return 'Anzahl der Einträge geändert';
    }
    if ($matched !== count($values)) {
        return 'Eintrag mit Material fehlt'; // jeder Pfad mit Material muss es danach noch geben
    }
    // Kein Material und kein Feldtyp "text" mehr: Eine zweite Umstellung ändert nichts.
    if (plan_upgrade_leftover($after)) {
        return 'zweite Umstellung ändert noch etwas';
    }
    return null;
}

/**
 * plan_upgrade_verify_snapshot() für zwei JSON-Texte (Tests).
 *
 * @param array<string,mixed> $report Bericht von plan_upgrade()
 */
function plan_upgrade_verify(string $beforeJson, string $afterJson, array $report): ?string
{
    $before = json_decode_stored($beforeJson);
    $after = json_decode_stored($afterJson);
    if (!$before instanceof stdClass || !$after instanceof stdClass) {
        return 'kein Objekt';
    }
    $snapshot = plan_upgrade_snapshot($before);
    unset($before);
    return plan_upgrade_verify_snapshot($snapshot, $after, $report);
}

// ── Migration 14 ─────────────────────────────────────────────────────────────

/** SQL-Bedingung: Zeilen, deren data_json etwas Umzustellendes enthalten kann (wie plan_upgrade_needed()). */
function plan_upgrade_sql_match(string $column = 'data_json'): string
{
    return db_driver() === 'mysql'
        ? "(LOCATE(BINARY '\"material\"', $column) > 0 OR LOCATE(BINARY '\"type\":\"text\"', $column) > 0)"
        : "(instr($column, '\"material\"') > 0 OR instr($column, '\"type\":\"text\"') > 0)";
}

/** Ob Migration 14 überhaupt Daten umschreiben würde (für die Sicherung davor). */
function sp_migration_14_needed(): bool
{
    return q_val('SELECT 1 FROM sessions WHERE ' . plan_upgrade_sql_match() . ' LIMIT 1') !== null;
}

/**
 * Migration 14 (Daten): stellt sessions.data_json um. In Stapeln nach ID
 * (Keyset), je 20 Zeilen eine Transaktion; Version, updated_at, updated_by
 * und commit_id bleiben (offene Planer bekommen keine Konflikte, die
 * Reihenfolge im Dashboard bleibt), kein history_after_write(). Je Session,
 * deren Material umzog, ein System-Eintrag im Aktivitätsprotokoll
 * (builtin.converted). Fortsetzbar: Umgestellte Zeilen passen nicht mehr zur
 * Bedingung. Bricht nie ab: Zeilen, deren Prüfung scheitert oder deren JSON
 * kaputt ist, bleiben, wie sie sind (error_log; Lese- und Schreibwege stellen
 * sie weiter beim Zugriff um). Datenbankfehler gehen nach oben (die Migration
 * läuft dann beim nächsten Request weiter).
 */
function sp_migration_14_upgrade_sessions(): void
{
    // Nur für den Datenschritt mehr Speicher (eine Zeile mit 2 MB JSON kostet dekodiert
    // ein Vielfaches); danach wieder der eingestellte Wert.
    $previous = ini_get('memory_limit');
    $raised = is_string($previous) && plan_upgrade_memory_bytes($previous) !== -1
        && plan_upgrade_memory_bytes($previous) < SP_MIGRATION_MEMORY_BYTES
        && @ini_set('memory_limit', (string) SP_MIGRATION_MEMORY_BYTES) !== false;
    try {
        $stats = plan_upgrade_sessions_run();
    } finally {
        if ($raised) {
            @ini_set('memory_limit', (string) $previous);
        }
    }
    if ($stats['converted'] > 0 || $stats['skipped'] > 0) {
        error_log(sprintf('[sessionplan] Migration 14: %d Session(s) umgestellt, %d übersprungen (siehe Meldungen davor).',
            $stats['converted'], $stats['skipped']));
    }
}

/** Speicher für den Datenschritt von Migration 14 (256 MB), falls memory_limit kleiner ist. */
const SP_MIGRATION_MEMORY_BYTES = 256 * 1024 * 1024;

/**
 * Höchstzahl an Objekten/Arrays, die Migration 14 in einer Zeile umstellt.
 * Größere Zeilen (nur über die alte REST-API möglich: z. B. 100 000 leere
 * Einträge) bleiben, wie sie sind, und werden beim Lesen und Speichern
 * umgestellt; sonst könnte eine einzige Session die Migration (und damit
 * jeden Request) am memory_limit scheitern lassen.
 */
const SP_MIGRATION_MAX_CONTAINERS = 40_000;

/** memory_limit ("128M", "1G", "-1", Bytes) in Bytes; -1 = unbegrenzt. */
function plan_upgrade_memory_bytes(string $value): int
{
    $value = trim($value);
    if ($value === '' || $value === '-1') {
        return -1;
    }
    $number = (int) $value;
    return match (strtolower(substr($value, -1))) {
        'g' => $number * 1024 * 1024 * 1024,
        'm' => $number * 1024 * 1024,
        'k' => $number * 1024,
        default => $number,
    };
}

/**
 * Stellt eine gespeicherte Zeile für Migration 14 um und prüft das Ergebnis.
 * Dekodiert nur einmal; liefert das neue JSON, null (nichts zu tun) oder
 * wirft PlanUpgradeSkipped mit dem Grund. Keine Datenbankzugriffe.
 *
 * @param array<string,mixed>|null $report Bericht von plan_upgrade()
 */
function plan_upgrade_migration_row(string $before, ?array &$report = null): ?string
{
    $report = null;
    if (!plan_upgrade_needed($before)) {
        return null;
    }
    if (strlen($before) > 2 * SP_MIGRATION_MAX_CONTAINERS
        && json_container_count($before, SP_MIGRATION_MAX_CONTAINERS + 1) > SP_MIGRATION_MAX_CONTAINERS) {
        throw new PlanUpgradeSkipped('mehr als ' . SP_MIGRATION_MAX_CONTAINERS . ' Objekte und Listen; wird beim Lesen und Speichern umgestellt');
    }
    $data = json_decode_stored($before);
    if (!$data instanceof stdClass) {
        return null;
    }
    $snapshot = plan_upgrade_snapshot($data);
    $result = plan_upgrade($data, SP_MAX_PLAN_FIELDS);
    if (!$result['changed']) {
        return null;
    }
    $after = json_encode_stored($data);
    // Größe vor der Prüfung: Eine zu große Zeile bleibt ohnehin, wie sie ist.
    if (strlen($after) > SP_SESSION_DATA_MAX + 64 * 1024) {
        throw new PlanUpgradeSkipped('zu groß nach der Umstellung');
    }
    $problem = plan_upgrade_verify_snapshot($snapshot, $data, $result);
    if ($problem !== null) {
        throw new PlanUpgradeSkipped('Prüfung: ' . $problem);
    }
    $report = $result;
    return $after;
}

/** Eine Zeile, die Migration 14 nicht umstellt (Grund in der Meldung). */
final class PlanUpgradeSkipped extends RuntimeException
{
}

/**
 * @return array{scanned: int, converted: int, unchanged: int, skipped: int, entries: int}
 */
function plan_upgrade_sessions_run(int $batch = 200, int $chunk = 20): array
{
    @set_time_limit(0);
    $stats = ['scanned' => 0, 'converted' => 0, 'unchanged' => 0, 'skipped' => 0, 'entries' => 0];
    $lastId = '';
    $match = plan_upgrade_sql_match();
    $lock = db_driver() === 'mysql' ? ' FOR UPDATE' : '';
    while (true) {
        $ids = array_map(static fn (array $r): string => (string) $r['id'],
            q_all('SELECT id FROM sessions WHERE id > ? AND ' . $match . ' ORDER BY id LIMIT ' . $batch, [$lastId]));
        if ($ids === []) {
            break;
        }
        foreach (array_chunk($ids, $chunk) as $part) {
            db_tx(static function () use ($part, $lock, &$stats): void {
                foreach ($part as $id) {
                    $stats['scanned']++;
                    $row = q_one('SELECT data_json, version FROM sessions WHERE id = ?' . $lock, [$id]);
                    if ($row === null) {
                        continue;
                    }
                    $before = (string) $row['data_json'];
                    unset($row['data_json']);
                    try {
                        // Keine Datenbankzugriffe hier: Jeder Fehler betrifft nur diese Zeile.
                        $report = null;
                        $after = plan_upgrade_migration_row($before, $report);
                    } catch (Throwable $e) {
                        $stats['skipped']++;
                        $reason = $e instanceof PlanUpgradeSkipped ? $e->getMessage()
                            : ($e instanceof JsonException ? 'JSON nicht lesbar: ' : get_class($e) . ': ') . $e->getMessage();
                        error_log('[sessionplan] Migration 14: Session ' . $id . ' übersprungen (' . $reason . ').');
                        continue;
                    } finally {
                        unset($before);
                    }
                    if ($after === null || $report === null) {
                        $stats['unchanged']++;
                        continue;
                    }
                    $updated = q('UPDATE sessions SET data_json = ? WHERE id = ? AND version = ?',
                        [$after, $id, (int) $row['version']])->rowCount();
                    unset($after);
                    if ($updated !== 1) {
                        continue; // inzwischen geändert; das Speichern hat schon umgestellt
                    }
                    $stats['converted']++;
                    if ($report['materialTarget'] !== null) {
                        plan_upgrade_record_conversion($id, $report['materialTarget'] === 'notes' ? 'notes' : 'field');
                        $stats['entries']++;
                    }
                }
            });
        }
        $lastId = $ids[count($ids) - 1];
        if (count($ids) < $batch) {
            break;
        }
    }
    return $stats;
}

/** System-Eintrag „„Material“ ist jetzt ein eigenes Feld“ (bzw. „… in den Notizen“) im Aktivitätsprotokoll. */
function plan_upgrade_record_conversion(string $sessionId, string $to): void
{
    $now = now_iso();
    q("INSERT INTO session_activity (session_id, kind, actor_id, actor_key, via, app_kind, app_name, changes_json,
                                     change_count, mergeable, created_at, updated_at)
       VALUES (?, 'session', NULL, 'system', 'system', NULL, NULL, ?, 1, 0, ?, ?)", [
        $sessionId,
        activity_encode([['type' => 'builtin.converted', 'field' => 'material', 'to' => $to, 'name' => SP_MATERIAL_FIELD_NAME]], []),
        $now, $now,
    ]);
}

/**
 * Nur lesend (php api/cli.php data-upgrade-report): was Migration 14 tun
 * würde bzw. was noch im alten Format ist. Ändert nichts.
 *
 * @return array<string,int|string>
 */
function plan_upgrade_report_scan(): array
{
    $out = [
        'sessions' => (int) q_val('SELECT COUNT(*) FROM sessions'),
        'sessionsLegacy' => 0,
        'sessionsMaterialOn' => 0,
        'sessionsMaterialOff' => 0,
        'sessionsOnlyLibraryMaterial' => 0,
        'itemsWithMaterial' => 0,
        'materialValuesDropped' => 0,
        'sessionsToNotes' => 0,
        'longestMaterial' => 0,
        'sessionsWithTextFields' => 0,
        'textFields' => 0,
        'libraryRowsWithMaterial' => 0,
        'unreadable' => 0,
    ];
    $lastId = '';
    $match = plan_upgrade_sql_match();
    while (true) {
        $rows = q_all('SELECT id, data_json FROM sessions WHERE id > ? AND ' . $match . ' ORDER BY id LIMIT 200', [$lastId]);
        if ($rows === []) {
            break;
        }
        foreach ($rows as $row) {
            $lastId = (string) $row['id'];
            try {
                $data = json_decode_stored((string) $row['data_json']);
            } catch (JsonException) {
                $out['unreadable']++;
                continue;
            }
            if (!$data instanceof stdClass) {
                continue;
            }
            $longest = 0;
            plan_upgrade_walk_items($data, static function (stdClass $item) use (&$longest): void {
                $text = property_exists($item, 'material') ? plan_upgrade_material_text($item->material) : null;
                if ($text !== null) {
                    $longest = max($longest, mb_strlen($text));
                }
            });
            $report = plan_upgrade($data);
            if (!$report['changed']) {
                continue;
            }
            $out['sessionsLegacy']++;
            $out['longestMaterial'] = max($out['longestMaterial'], $longest);
            if ($report['materialItems'] > 0 || $report['materialDropped'] > 0) {
                $out[$report['materialEnabled'] ? 'sessionsMaterialOn' : 'sessionsMaterialOff']++;
                if ($report['materialItems'] === 0) {
                    $out['sessionsOnlyLibraryMaterial']++;
                }
            }
            $out['itemsWithMaterial'] += $report['materialItems'];
            $out['materialValuesDropped'] += $report['materialDropped'];
            if ($report['materialTarget'] === 'notes') {
                $out['sessionsToNotes']++;
            }
            if ($report['textFields'] !== []) {
                $out['sessionsWithTextFields']++;
                $out['textFields'] += count($report['textFields']);
            }
        }
        if (count($rows) < 200) {
            break;
        }
    }
    $out['libraryRowsWithMaterial'] = (int) q_val('SELECT COUNT(*) FROM user_library WHERE ' . plan_upgrade_sql_match());
    return $out;
}
