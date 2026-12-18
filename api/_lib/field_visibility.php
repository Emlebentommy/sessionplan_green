<?php
/**
 * Sichtbarkeit eigener Felder (`fields[].visibleTo`) – echter Schutz auf
 * dem Server.
 *
 * Ein Feld ohne `visibleTo` sehen alle, die die Session sehen. Mit
 * `visibleTo: { personIds?, teamIds? }` ist es eingeschränkt: Es sehen nur
 *   - die Eigentümer*in (immer alles) und
 *   - Konten, die über `persons[].userId` mit einer genannten Person oder
 *     mit einer Person eines genannten Teams (`persons[].teamId`) verknüpft
 *     sind – egal ob mit Lese- oder Bearbeitungsrecht, auch per MCP.
 * Der öffentliche Link, der Ablauf-Link und Snapshot-Links enthalten
 * eingeschränkte Felder nie. Fehlerhaftes `visibleTo` (kein Objekt,
 * unbekannte Schlüssel, keine Listen von Texten) sieht niemand außer der
 * Eigentümer*in (fail closed).
 *
 * Lesen: Jeder Weg, der `data` an andere als die Eigentümer*in ausliefert,
 * geht durch session_data_for_reader() bzw. session_public_data(); Anhänge,
 * die nur unsichtbare Felder erwähnen, sind für diese Personen 404
 * (attachment_access_filter()). Ohne `"visibleTo"` im JSON (der Normalfall)
 * kostet das nichts: Die Daten gehen unverändert hinaus.
 *
 * Schreiben: Wer nicht Eigentümer*in ist, sieht nur einen Teil der Felder
 * und schickt beim Speichern auch nur diesen Teil. Der gemeinsame Kern
 * (session_store_versioned(), REST-PUT und MCP update_session) führt die
 * unsichtbaren Felder und ihre Werte wieder ein (session_merge_hidden_fields())
 * und prüft danach die Zugriffsregel (session_visibility_violation()): Nur
 * die Eigentümer*in darf ändern, wer eingeschränkte Felder sieht.
 *
 * Neue Lesewege für Session-Daten müssen diese Funktionen verwenden.
 * Das TypeScript-Gegenstück für den Client und die Fake-API steht in
 * src/lib/plan-fields.ts (gleiche Regeln).
 */

declare(strict_types=1);

/** Höchstzahl eigener Felder je Session (wie MAX_FIELDS im Client). */
const SP_MAX_PLAN_FIELDS = 20;
/**
 * Höchstlänge eines Textfeld-Werts in Zeichen (Unicode-Codepunkte), wie
 * MAX_LONGTEXT_LENGTH im Client und maxLength im Schema. REST und MCP prüfen
 * sie für neue und geänderte Werte; gespeicherte, unveränderte bleiben.
 */
const SP_MAX_LONGTEXT_LENGTH = 100000;
/** Meldung (403, code visibility_owner_only), wenn jemand anderes die Sichtbarkeit ändern würde. */
const SP_VISIBILITY_OWNER_ONLY_MESSAGE = 'Nur die Eigentümer*in kann ändern, wer eingeschränkte Felder sieht.';

/** Ob das (kompakt kodierte) JSON überhaupt eine Einschränkung enthalten kann. Keine falschen Negative. */
function field_visibility_in_json(string $json): bool
{
    return str_contains($json, '"visibleTo"');
}

/** Konto-ID aus `persons[].userId` (ganze Zahl 1 … 2147483647; 5.0 zählt als 5), sonst null. */
function field_person_account(mixed $person): ?int
{
    if (!$person instanceof stdClass) {
        return null;
    }
    $userId = $person->userId ?? null;
    if (is_float($userId) && is_finite($userId) && floor($userId) === $userId) {
        $userId = (int) $userId;
    }
    return is_int($userId) && $userId >= 1 && $userId <= 2147483647 ? $userId : null;
}

/**
 * Wofür ein Konto steht: die mit ihm verknüpften Personen (alle, falls
 * mehrere) und deren Teams. null = anonym (öffentliche Links): niemand.
 *
 * @return array{persons: array<string,true>, teams: array<string,true>}
 */
function field_audience(mixed $data, ?int $userId): array
{
    $audience = ['persons' => [], 'teams' => []];
    if ($userId === null || !$data instanceof stdClass || !is_array($data->persons ?? null)) {
        return $audience;
    }
    foreach ($data->persons as $person) {
        if (field_person_account($person) !== $userId || !is_string($person->id ?? null)) {
            continue;
        }
        $audience['persons'][$person->id] = true;
        if (is_string($person->teamId ?? null)) {
            $audience['teams'][$person->teamId] = true;
        }
    }
    return $audience;
}

/**
 * Die Listen von `visibleTo` oder null, wenn es fehlerhaft ist (dann sieht
 * es niemand außer der Eigentümer*in).
 *
 * @return array{personIds: list<string>, teamIds: list<string>}|null
 */
function field_visibility_lists(mixed $visibleTo): ?array
{
    if (!$visibleTo instanceof stdClass) {
        return null;
    }
    $lists = ['personIds' => [], 'teamIds' => []];
    foreach (get_object_vars($visibleTo) as $key => $ids) {
        if (!array_key_exists($key, $lists) || !is_array($ids) || !array_is_list($ids)) {
            return null;
        }
        foreach ($ids as $id) {
            if (!is_string($id)) {
                return null;
            }
        }
        $lists[$key] = $ids;
    }
    return $lists;
}

/**
 * Ob ein Feld für ein Publikum sichtbar ist (nicht für die Eigentümer*in
 * fragen: die sieht immer alles).
 *
 * @param array{persons: array<string,true>, teams: array<string,true>} $audience
 */
function field_visible_for(mixed $field, array $audience): bool
{
    if (!$field instanceof stdClass) {
        return false;
    }
    if (!property_exists($field, 'visibleTo')) {
        return true;
    }
    $lists = field_visibility_lists($field->visibleTo);
    if ($lists === null) {
        return false;
    }
    foreach ($lists['personIds'] as $id) {
        if (isset($audience['persons'][$id])) {
            return true;
        }
    }
    foreach ($lists['teamIds'] as $id) {
        if (isset($audience['teams'][$id])) {
            return true;
        }
    }
    return false;
}

/**
 * Ruft $fn für jeden Eintrag auf (alle Tage, alle Ebenen), in fester
 * Reihenfolge: items, dann days[*].items, jeweils mit children.
 *
 * @param callable(stdClass):void $fn
 */
function field_visibility_walk_items(stdClass $data, callable $fn): void
{
    $walk = static function (mixed $items) use (&$walk, $fn): void {
        foreach (is_array($items) ? $items : [] as $item) {
            if ($item instanceof stdClass) {
                $fn($item);
                $walk($item->children ?? null);
            }
        }
    };
    $walk($data->items ?? null);
    foreach (is_array($data->days ?? null) ? $data->days : [] as $day) {
        if ($day instanceof stdClass) {
            $walk($day->items ?? null);
        }
    }
}

/**
 * Welche Einträge von `fields` für das Publikum unsichtbar sind: jeder, den
 * field_visible_for() ablehnt, und (fail closed) jeder weitere mit derselben
 * ID wie ein unsichtbarer. Liefert die Positionen und die unsichtbaren IDs.
 *
 * @param array{persons: array<string,true>, teams: array<string,true>} $audience
 * @return array{indexes: array<int,true>, ids: array<string,true>}
 */
function field_hidden_entries(mixed $fields, array $audience): array
{
    $hidden = ['indexes' => [], 'ids' => []];
    $fields = is_array($fields) ? array_values($fields) : [];
    foreach ($fields as $index => $field) {
        if (!field_visible_for($field, $audience)) {
            $hidden['indexes'][$index] = true;
            if ($field instanceof stdClass && is_string($field->id ?? null)) {
                $hidden['ids'][$field->id] = true;
            }
        }
    }
    foreach ($fields as $index => $field) {
        if ($field instanceof stdClass && is_string($field->id ?? null) && isset($hidden['ids'][$field->id])) {
            $hidden['indexes'][$index] = true;
        }
    }
    ksort($hidden['indexes']);
    return $hidden;
}

/**
 * Entfernt (an Ort und Stelle) die für das Publikum unsichtbaren Felder:
 * ihre Definitionen in `fields` (fällt `fields` dadurch leer aus, entfällt
 * der Schlüssel) und an jedem Eintrag jeden Wert, der nicht zu einem
 * sichtbaren Feld gehört (auch Werte unbekannter Felder – fail closed).
 * Sichtbare eingeschränkte Felder behalten `visibleTo` (Schloss im Client).
 *
 * @param array{persons: array<string,true>, teams: array<string,true>} $audience
 * @param int|null $hiddenCount Anzahl entfernter Felddefinitionen
 * @param list<array{personIds: list<string>, teamIds: list<string>}>|null $hiddenAudiences
 *        Publikum jeder entfernten eingeschränkten Definition (nur IDs, sortiert; fehlerhaft = leer)
 */
function session_data_redact(mixed $data, array $audience, ?int &$hiddenCount = null, ?array &$hiddenAudiences = null): mixed
{
    $hiddenCount = 0;
    $hiddenAudiences = [];
    if (!$data instanceof stdClass) {
        return $data;
    }
    $visible = [];
    if (is_array($data->fields ?? null)) {
        $hidden = field_hidden_entries($data->fields, $audience);
        $kept = [];
        foreach (array_values($data->fields) as $index => $field) {
            if (isset($hidden['indexes'][$index])) {
                $hiddenCount++;
                if ($field instanceof stdClass && property_exists($field, 'visibleTo')) {
                    $lists = field_visibility_lists($field->visibleTo) ?? ['personIds' => [], 'teamIds' => []];
                    foreach ($lists as $key => $ids) {
                        $ids = array_values(array_unique($ids));
                        sort($ids, SORT_STRING);
                        $lists[$key] = $ids;
                    }
                    $hiddenAudiences[] = $lists;
                }
                continue;
            }
            $kept[] = $field;
            if (is_string($field->id ?? null)) {
                $visible[$field->id] = true;
            }
        }
        if ($hiddenCount > 0) {
            if ($kept === []) {
                unset($data->fields);
            } else {
                $data->fields = $kept;
            }
        }
    }
    field_visibility_walk_items($data, static function (stdClass $item) use ($visible): void {
        if (!property_exists($item, 'fieldValues')) {
            return;
        }
        if (!$item->fieldValues instanceof stdClass) {
            unset($item->fieldValues);
            return;
        }
        foreach (array_keys(get_object_vars($item->fieldValues)) as $key) {
            if (!isset($visible[(string) $key])) {
                unset($item->fieldValues->{$key});
            }
        }
        if (get_object_vars($item->fieldValues) === []) {
            unset($item->fieldValues);
        }
    });
    return $data;
}

/** Entfernt `persons[].userId` (Konten nennen öffentliche Ansichten nie), an Ort und Stelle. */
function session_data_without_accounts(mixed $data): mixed
{
    if ($data instanceof stdClass && is_array($data->persons ?? null)) {
        foreach ($data->persons as $person) {
            if ($person instanceof stdClass) {
                unset($person->userId);
            }
        }
    }
    return $data;
}

/**
 * Die Plandaten, wie eine angemeldete Person sie lesen darf: die
 * Eigentümer*in alles, alle anderen (bearbeiten oder lesen) ohne die für sie
 * unsichtbaren Felder. Schneller Weg ohne `"visibleTo"` im JSON.
 *
 * @param int|null $hiddenCount Anzahl der für diese Person unsichtbaren Felder
 * @param list<array{personIds: list<string>, teamIds: list<string>}>|null $hiddenAudiences
 *        siehe session_data_redact()
 */
function session_data_for_reader(string $json, string $permission, int $userId, int $ownerId, ?int &$hiddenCount = null,
    ?array &$hiddenAudiences = null): mixed
{
    $hiddenCount = 0;
    $hiddenAudiences = [];
    // Datenformat-Umstellung vor dem Schwärzen (plan_upgrade.php): Das Feld „Material“
    // muss existieren, bevor Werte ohne sichtbares Feld entfernt werden.
    $data = plan_data_decoded($json);
    if ($permission === 'owner' || $userId === $ownerId || !field_visibility_in_json($json)) {
        return $data;
    }
    return session_data_redact($data, field_audience($data, $userId), $hiddenCount, $hiddenAudiences);
}

/**
 * Die Plandaten für öffentliche Links: ohne eingeschränkte Felder, ohne
 * Personen mit Konto, die nirgends eingeplant und in keinem Team sind
 * (member_persons.php), und ohne Kontoverknüpfungen.
 */
function session_public_data(string $json): mixed
{
    $data = plan_data_decoded($json);
    if (field_visibility_in_json($json)) {
        $data = session_data_redact($data, field_audience($data, null));
    }
    return session_data_without_accounts(session_data_without_unassigned_accounts($data));
}

/**
 * IDs der Anhänge, die die für eine Person (null = öffentlicher Link)
 * sichtbaren Daten erwähnen; null = keine Einschränkung (Eigentümer*in oder
 * keine eingeschränkten Felder).
 *
 * @return array<string,true>|null
 */
function session_visible_attachment_ids(string $json, ?int $userId, int $ownerId): ?array
{
    if ($userId === $ownerId || !field_visibility_in_json($json)) {
        return null;
    }
    $data = json_decode_stored($json);
    $data = session_data_redact($data, field_audience($data, $userId));
    return array_fill_keys(attachment_ids_in_json(json_encode_stored($data)), true);
}

/**
 * Filter für Anhang-Zeilen (id, created_by, unreferenced_since) einer
 * Session; null = keine Einschränkung (nur für die Eigentümer*in). Wer nicht
 * Eigentümer*in ist, darf:
 *   - Anhänge, die die für sie sichtbaren Daten erwähnen;
 *   - nicht (mehr) erwähnte Anhänge nur, wenn sie sie selbst hochgeladen hat –
 *     immer, nicht nur, solange die Daten eingeschränkte Felder enthalten:
 *     Löscht die Eigentümer*in das letzte eingeschränkte Feld, bleiben dessen
 *     Dateien für die Karenzzeit liegen und dürfen dann nicht an alle
 *     Bearbeitenden gehen (auch nicht als Kopie über `attachmentsFrom`);
 *   - nie Anhänge, die nur unsichtbare Felder erwähnen.
 * Lese-Recht und öffentlicher Link sehen ohnehin nur erwähnte Anhänge (SQL).
 *
 * @return (Closure(array<string,mixed>): bool)|null
 */
function attachment_access_filter(string $sessionId, ?int $userId, int $ownerId): ?Closure
{
    if ($userId === $ownerId) {
        return null;
    }
    $ownUpload = static fn (array $row): bool => $userId !== null && (int) ($row['created_by'] ?? 0) === $userId;
    // LIKE prüft in der Datenbank; nur eingeschränkte Sessions übertragen ihre Daten.
    $json = q_val('SELECT data_json FROM sessions WHERE id = ? AND data_json LIKE ?', [$sessionId, '%"visibleTo"%']);
    if (!is_string($json) || !field_visibility_in_json($json)) {
        // Ohne eingeschränkte Felder sind alle erwähnten Anhänge sichtbar;
        // ob einer erwähnt ist, hält unreferenced_since fest (gleiche Transaktion wie das Speichern).
        return static function (array $row) use ($ownUpload): bool {
            if (!array_key_exists('unreferenced_since', $row)) {
                throw new LogicException('attachment_access_filter: Zeile ohne unreferenced_since');
            }
            return $row['unreferenced_since'] === null || $ownUpload($row);
        };
    }
    $referenced = array_fill_keys(attachment_ids_in_json($json), true);
    $visible = session_visible_attachment_ids($json, $userId, $ownerId) ?? [];
    unset($json);
    return static function (array $row) use ($referenced, $visible, $ownUpload): bool {
        $id = (string) $row['id'];
        if (isset($visible[$id])) {
            return true;
        }
        if (isset($referenced[$id])) {
            return false;
        }
        return $ownUpload($row);
    };
}

/**
 * Die IDs aus $ids, deren Anhang-Zeile in $sessionId der Filter zulässt.
 *
 * @param list<string> $ids
 * @param Closure(array<string,mixed>): bool $filter
 * @return list<string>
 */
function attachment_ids_filtered(string $sessionId, array $ids, Closure $filter): array
{
    $kept = [];
    foreach (array_chunk(array_values(array_filter(array_unique($ids), 'is_attachment_id')), 200) as $chunk) {
        $rows = q_all('SELECT id, created_by, unreferenced_since FROM attachments WHERE session_id = ? AND id IN ('
            . implode(', ', array_fill(0, count($chunk), '?')) . ')', [$sessionId, ...$chunk]);
        foreach ($rows as $row) {
            if ($filter($row)) {
                $kept[] = (string) $row['id'];
            }
        }
    }
    return $kept;
}

/**
 * Vor einem Wechsel der Eigentümer*in (Übertragen, Löschen einer Person):
 * Sessions mit eingeschränkten Feldern bekommen eine neue Version (ohne
 * commitId). Wer sie offen hat, lädt so den Stand der neuen Rolle, statt mit
 * dem alten zu speichern – sonst speicherte etwa die neue Eigentümer*in (ohne
 * Zusammenführen) ihren gekürzten Stand und löschte die Felder, die sie vorher
 * nicht sah. Ändert weder Daten noch updated_at. Innerhalb der Transaktion des
 * Wechsels aufrufen; $where muss die betroffenen Sessions noch vor dem Wechsel treffen.
 *
 * @param list<mixed> $params
 */
function session_owner_change_bump(string $where, array $params): void
{
    q('UPDATE sessions SET version = version + 1, commit_id = NULL WHERE (' . $where . ') AND data_json LIKE ?',
        [...$params, '%"visibleTo"%']);
}

// ── Schreiben durch Personen, die nicht Eigentümer*in sind ────────────────────

/**
 * Kanonische Form von `visibleTo` für Vergleiche: null = nicht
 * eingeschränkt; sonst ein Text (sortierte, eindeutige IDs, leere Listen
 * entfallen; Fehlerhaftes roh).
 */
function field_visibility_canonical(mixed $field): ?string
{
    if (!$field instanceof stdClass || !property_exists($field, 'visibleTo')) {
        return null;
    }
    $lists = field_visibility_lists($field->visibleTo);
    if ($lists === null) {
        return 'raw:' . json_encode_stored($field->visibleTo);
    }
    $out = [];
    foreach (['personIds', 'teamIds'] as $key) {
        $ids = array_values(array_unique($lists[$key]));
        sort($ids, SORT_STRING);
        if ($ids !== []) {
            $out[$key] = $ids;
        }
    }
    return json_encode_stored((object) $out);
}

/**
 * Publikum je verknüpftem Konto (persons[].userId), in einem Durchgang.
 *
 * @return array<int,array{persons: array<string,true>, teams: array<string,true>}>
 */
function field_account_audiences(stdClass $data): array
{
    $audiences = [];
    foreach (is_array($data->persons ?? null) ? $data->persons : [] as $person) {
        $account = field_person_account($person);
        if ($account === null || !is_string($person->id ?? null)) {
            continue;
        }
        $audiences[$account] ??= ['persons' => [], 'teams' => []];
        $audiences[$account]['persons'][$person->id] = true;
        if (is_string($person->teamId ?? null)) {
            $audiences[$account]['teams'][$person->teamId] = true;
        }
    }
    return $audiences;
}

/**
 * Die Konten, die ein eingeschränktes Feld lesen können, ohne die
 * Eigentümer*in (die liest ohnehin alles).
 *
 * @param array<int,array{persons: array<string,true>, teams: array<string,true>}> $audiences
 * @return array<int,true>
 */
function field_reader_accounts(array $audiences, stdClass $field, ?int $ownerId): array
{
    $accounts = [];
    foreach ($audiences as $account => $audience) {
        if ($account !== $ownerId && field_visible_for($field, $audience)) {
            $accounts[$account] = true;
        }
    }
    return $accounts;
}

/** @return array<string,list<stdClass>> Felddefinitionen nach ID */
function field_definitions_by_id(mixed $fields): array
{
    $byId = [];
    foreach (is_array($fields) ? $fields : [] as $field) {
        if ($field instanceof stdClass && is_string($field->id ?? null)) {
            $byId[$field->id][] = $field;
        }
    }
    return $byId;
}

/**
 * Führt die für $userId unsichtbaren Felder aus $stored wieder in $incoming
 * ein (an Ort und Stelle; gemeinsamer Kern von REST und MCP):
 *   1. Publikum der schreibenden Person aus den gespeicherten Daten;
 *   2. eingehende Definitionen mit der ID eines unsichtbaren Feldes und
 *      eingehende Werte dieser Felder fallen weg;
 *   3. die unsichtbaren Definitionen kommen an ihre gespeicherten
 *      Positionen zurück (begrenzt auf das Listenende);
 *   4. jeder eingehende Eintrag (alle Tage, alle Ebenen), dessen ID es
 *      gespeichert gibt, bekommt die gespeicherten Werte zurück, die die
 *      Person nicht sehen konnte: Werte unsichtbarer Felder und Werte ohne
 *      Feld (beim Lesen ebenfalls entfernt), Letztere nur, wenn die
 *      eingehenden Daten den Schlüssel nicht selbst belegen. Gibt es die ID
 *      gespeichert nicht mehr, aber in $removed (ein Speichern hat den
 *      Eintrag vor Kurzem entfernt, siehe removed_hidden_values_after_write()),
 *      kommen die Werte von dort – so verliert Rückgängig nach dem Löschen
 *      nichts, was die Person nicht sehen konnte.
 * Bei mehrfach vorkommenden Eintrags-IDs gilt die Reihenfolge des Vorkommens.
 * $extraHidden: weitere Feld-IDs, die wie unsichtbare behandelt werden
 * (Wiederherstellen einer Version: Felder, die die Person damals nicht sehen
 * konnte, behalten ihre heutige Definition und ihre heutigen Werte; history.php).
 *
 * @param array<string,array{at: int, v: stdClass}> $removed
 * @param array<string,true> $extraHidden
 */
function session_merge_hidden_fields(stdClass $stored, stdClass $incoming, int $userId, array $removed = [], array $extraHidden = []): void
{
    $storedFields = is_array($stored->fields ?? null) ? array_values($stored->fields) : [];
    $hiddenInfo = field_hidden_entries($storedFields, field_audience($stored, $userId));
    if ($extraHidden !== []) {
        foreach ($storedFields as $index => $field) {
            if ($field instanceof stdClass && is_string($field->id ?? null) && isset($extraHidden[$field->id])) {
                $hiddenInfo['indexes'][$index] = true;
                $hiddenInfo['ids'][$field->id] = true;
            }
        }
        ksort($hiddenInfo['indexes']);
    }
    $hidden = $hiddenInfo['ids'];
    $hiddenEntries = [];   // gespeicherte Position → Eintrag
    $storedFieldIds = [];
    foreach ($storedFields as $index => $field) {
        if ($field instanceof stdClass && is_string($field->id ?? null)) {
            $storedFieldIds[$field->id] = true;
        }
        if (isset($hiddenInfo['indexes'][$index])) {
            $hiddenEntries[$index] = $field;
        }
    }

    // 2. + 3. Definitionen
    $fields = [];
    foreach (is_array($incoming->fields ?? null) ? $incoming->fields : [] as $field) {
        if ($field instanceof stdClass && is_string($field->id ?? null) && isset($hidden[$field->id])) {
            continue;
        }
        $fields[] = $field;
    }
    foreach ($hiddenEntries as $index => $field) {
        array_splice($fields, min((int) $index, count($fields)), 0, [$field]);
    }
    if ($hiddenEntries !== [] || is_array($incoming->fields ?? null)) {
        $incoming->fields = $fields;
    }
    $definedNow = [];
    foreach ($fields as $field) {
        if ($field instanceof stdClass && is_string($field->id ?? null)) {
            $definedNow[$field->id] = true;
        }
    }

    // 4. Werte: gespeicherte, unsichtbare Werte je Eintrag (in Reihenfolge des Vorkommens)
    $visible = array_diff_key($storedFieldIds, $hidden);
    $storedValues = [];
    field_visibility_walk_items($stored, static function (stdClass $item) use (&$storedValues, $visible): void {
        if (!is_string($item->id ?? null)) {
            return;
        }
        $restore = [];
        if (($item->fieldValues ?? null) instanceof stdClass) {
            foreach (get_object_vars($item->fieldValues) as $key => $value) {
                if (!isset($visible[(string) $key])) {
                    $restore[(string) $key] = $value;
                }
            }
        }
        $storedValues[$item->id][] = $restore;
    });
    $seen = [];
    field_visibility_walk_items($incoming, static function (stdClass $item) use ($storedValues, $removed, $hidden, $definedNow, &$seen): void {
        $values = ($item->fieldValues ?? null) instanceof stdClass ? $item->fieldValues : null;
        if ($values !== null) {
            foreach (array_keys(get_object_vars($values)) as $key) {
                if (isset($hidden[(string) $key])) {
                    unset($values->{$key});
                }
            }
        }
        $id = is_string($item->id ?? null) ? $item->id : null;
        $occurrence = $id !== null ? ($seen[$id] = ($seen[$id] ?? -1) + 1) : 0;
        if ($id !== null && isset($storedValues[$id])) {
            $restore = $storedValues[$id][$occurrence] ?? [];
        } elseif ($id !== null && $occurrence === 0 && isset($removed[$id])) {
            $restore = get_object_vars($removed[$id]['v']); // wiederhergestellter Eintrag
        } else {
            $restore = [];
        }
        foreach ($restore as $key => $value) {
            $key = (string) $key;
            $isHiddenField = isset($hidden[$key]);
            // Werte ohne Feld nur, wenn die schreibende Person den Schlüssel nicht selbst belegt.
            if (!$isHiddenField && (isset($definedNow[$key]) || ($values !== null && property_exists($values, $key)))) {
                continue;
            }
            if ($values === null) {
                $values = new stdClass();
                $item->fieldValues = $values;
            }
            $values->{$key} = $value;
        }
        if ($values !== null && get_object_vars($values) === [] && property_exists($item, 'fieldValues')) {
            unset($item->fieldValues);
        }
    });
}

// ── Werte entfernter Einträge (sessions.removed_hidden_values) ───────────────

/** Höchstens so viele entfernte Einträge werden gemerkt (die ältesten fallen zuerst weg). */
const SP_REMOVED_HIDDEN_MAX_ITEMS = 1000;

/**
 * Liest sessions.removed_hidden_values; Einträge, die älter als die
 * Karenzzeit der Anhänge sind (SP_ATTACHMENT_GRACE_HOURS), fallen weg.
 *
 * @return array<string,array{at: int, v: stdClass}> Eintrags-ID → Zeitpunkt und Werte
 */
function removed_hidden_values_decode(?string $json, int $now): array
{
    try {
        $data = json_decode_stored($json);
    } catch (JsonException) {
        return [];
    }
    if (!$data instanceof stdClass) {
        return [];
    }
    $oldest = $now - sp_attachment_grace_seconds();
    $entries = [];
    foreach (get_object_vars($data) as $id => $entry) {
        if ($entry instanceof stdClass && is_int($entry->at ?? null) && $entry->at >= $oldest
            && ($entry->v ?? null) instanceof stdClass) {
            $entries[(string) $id] = ['at' => $entry->at, 'v' => $entry->v];
        }
    }
    return $entries;
}

/**
 * Text für sessions.removed_hidden_values (null = keine Einträge), höchstens
 * SP_REMOVED_HIDDEN_MAX_ITEMS Einträge und SP_SESSION_DATA_MAX Byte; die
 * ältesten fallen zuerst weg.
 *
 * @param array<string,array{at: int, v: stdClass}> $entries
 */
function removed_hidden_values_encode(array $entries): ?string
{
    uasort($entries, static fn (array $a, array $b): int => $a['at'] <=> $b['at']);
    $entries = array_slice($entries, -SP_REMOVED_HIDDEN_MAX_ITEMS, null, true);
    while ($entries !== []) {
        $out = new stdClass();
        foreach ($entries as $id => $entry) {
            $out->{(string) $id} = (object) ['at' => $entry['at'], 'v' => $entry['v']];
        }
        $json = json_encode_stored($out);
        if (strlen($json) <= SP_SESSION_DATA_MAX) {
            return $json;
        }
        $entries = array_slice($entries, intdiv(count($entries) + 3, 4), null, true); // ältestes Viertel weg
    }
    return null;
}

/**
 * Nach einem Speichern (Eigentümer*in oder nicht): Einträge, die $result
 * (wieder) enthält, braucht niemand mehr; Einträge aus $stored, die in
 * $result fehlen, werden mit den Werten gemerkt, die nicht alle Lesenden
 * sehen – Werte eingeschränkter Felder und Werte ohne Feld. Wer den Eintrag
 * später wiederherstellt (Rückgängig, auch das einer Änderung anderer), hat
 * diese Werte womöglich nie gesehen; session_merge_hidden_fields() setzt sie
 * dann wieder ein.
 *
 * @param array<string,array{at: int, v: stdClass}> $entries
 * @return array<string,array{at: int, v: stdClass}>
 */
function removed_hidden_values_after_write(array $entries, stdClass $stored, stdClass $result, int $now): array
{
    $present = [];
    field_visibility_walk_items($result, static function (stdClass $item) use (&$present): void {
        if (is_string($item->id ?? null)) {
            $present[$item->id] = true;
        }
    });
    $entries = array_diff_key($entries, $present);
    // Offene Felder: definiert und mit keiner Definition eingeschränkt (doppelte IDs: fail closed).
    $open = [];
    $restricted = [];
    foreach (is_array($stored->fields ?? null) ? $stored->fields : [] as $field) {
        if ($field instanceof stdClass && is_string($field->id ?? null)) {
            if (property_exists($field, 'visibleTo')) {
                $restricted[$field->id] = true;
            } else {
                $open[$field->id] = true;
            }
        }
    }
    $open = array_diff_key($open, $restricted);
    $seen = [];
    field_visibility_walk_items($stored, static function (stdClass $item) use (&$entries, &$seen, $present, $open, $now): void {
        $id = is_string($item->id ?? null) ? $item->id : null;
        if ($id === null || isset($present[$id]) || isset($seen[$id])) {
            return;
        }
        $seen[$id] = true;
        if (!($item->fieldValues ?? null) instanceof stdClass) {
            return;
        }
        $kept = new stdClass();
        foreach (get_object_vars($item->fieldValues) as $key => $value) {
            if (!isset($open[(string) $key])) {
                $kept->{(string) $key} = $value;
            }
        }
        if (get_object_vars($kept) !== []) {
            $entries[$id] = ['at' => $now, 'v' => $kept];
        }
    });
    return $entries;
}

/**
 * Prüft die Zugriffsregel für Personen, die nicht Eigentümer*in sind, nach
 * dem Zusammenführen. Liefert den Grund oder null, wenn alles erlaubt ist:
 *   - 'added' / 'changed': `visibleTo` eines Feldes kommt hinzu, fällt weg
 *     oder ändert sich (verglichen in kanonischer Form); ein neues Feld darf
 *     nicht eingeschränkt sein (Löschen eines sichtbaren Feldes ist erlaubt);
 *   - 'widened': ein eingeschränktes Feld, das vorher und nachher existiert,
 *     wird für ein weiteres Konto lesbar (z. B. eigenes Konto mit einer
 *     genannten Person verknüpft, Person in ein genanntes Team verschoben).
 *     Das Konto der Eigentümer*in zählt nicht (es liest ohnehin alles).
 * Der Grund nennt keine Feld-IDs (unsichtbare Felder bleiben unsichtbar).
 */
function session_visibility_violation(stdClass $stored, stdClass $merged, ?int $ownerId = null): ?string
{
    $before = field_definitions_by_id($stored->fields ?? null);
    $restricted = [];
    foreach (is_array($merged->fields ?? null) ? $merged->fields : [] as $field) {
        if (!$field instanceof stdClass) {
            continue;
        }
        $id = is_string($field->id ?? null) ? $field->id : null;
        $canonical = field_visibility_canonical($field);
        // Die gespeicherte Definition mit derselben ID und derselben Sichtbarkeit (doppelte IDs möglich).
        $old = null;
        foreach ($id !== null ? ($before[$id] ?? []) : [] as $candidate) {
            if (field_visibility_canonical($candidate) === $canonical) {
                $old = $candidate;
                break;
            }
        }
        if ($old === null && ($canonical !== null || ($id !== null && isset($before[$id])))) {
            return $id !== null && isset($before[$id]) ? 'changed' : 'added';
        }
        if ($canonical !== null && $old !== null) {
            $restricted[] = [$old, $field];
        }
    }
    if ($restricted === []) {
        return null;
    }
    $audiencesBefore = field_account_audiences($stored);
    $audiencesAfter = field_account_audiences($merged);
    foreach ($restricted as [$old, $field]) {
        if (array_diff_key(field_reader_accounts($audiencesAfter, $field, $ownerId), field_reader_accounts($audiencesBefore, $old, $ownerId)) !== []) {
            return 'widened';
        }
    }
    return null;
}

/**
 * Teil des gemeinsamen Schreibkerns (session_store_versioned()): Für
 * Personen, die nicht Eigentümer*in sind, führt er unsichtbare Felder wieder
 * ein und prüft die Zugriffsregel – auf dem gespeicherten Stand $baseVersion.
 * Liefert false, wenn die Session fehlt oder die Version nicht mehr passt
 * (Konflikt); ersetzt $json durch die zusammengeführten Daten. Wirft
 * ApiError 403 (visibility_owner_only), 422 (zu viele Felder) oder 413.
 * Bei eingeschränkten Feldern (auch für die Eigentümer*in) aktualisiert er
 * die gemerkten Werte entfernter Einträge: $removed = neuer Inhalt von
 * sessions.removed_hidden_values ('' = leeren), null = unverändert.
 * $storedRow = die gesperrte, gespeicherte Zeile vor dem Schreiben (data_json,
 * Titel, Statistik, updated_at, auto_version_day) für den Verlauf
 * (history_after_write()); $extraHidden siehe session_merge_hidden_fields().
 * Innerhalb einer Transaktion aufrufen (MySQL: Zeilensperre).
 *
 * @param array<string,mixed>|null $storedRow
 * @param array<string,true> $extraHidden
 */
function session_prepare_write(string $id, int $userId, string &$json, int $baseVersion, ?string &$removed = null,
    ?array &$storedRow = null, array $extraHidden = []): bool
{
    $removed = null;
    $storedRow = null;
    $row = q_one('SELECT owner_id, version, removed_hidden_values, data_json, title, item_count, total_duration, day_count,
                         plan_date, updated_at, auto_version_day
                  FROM sessions WHERE id = ?' . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$id]);
    if ($row === null || (int) $row['version'] !== $baseVersion) {
        return false;
    }
    $storedRow = $row;
    $isOwner = (int) $row['owner_id'] === $userId;
    $storedJson = (string) $row['data_json'];
    unset($row['data_json']);
    $restricted = field_visibility_in_json($storedJson);
    if (!$restricted) {
        // Nichts ist (mehr) verborgen: Gemerkte Werte braucht niemand.
        if ($row['removed_hidden_values'] !== null) {
            $removed = '';
        }
        if ($isOwner || ($extraHidden === [] && !field_visibility_in_json($json))) {
            return true;
        }
    }
    $stored = $restricted || $extraHidden !== [] ? json_decode_stored($storedJson) : null;
    unset($storedJson);
    if (!$stored instanceof stdClass) {
        $stored = new stdClass();
    }
    $incoming = json_decode_stored($json);
    if (!$incoming instanceof stdClass) {
        return true; // session_data_json() hat das schon abgelehnt
    }
    $now = time();
    $hadRemoved = $row['removed_hidden_values'] !== null;
    $entries = removed_hidden_values_decode($hadRemoved ? (string) $row['removed_hidden_values'] : null, $now);
    unset($row['removed_hidden_values']);
    $removedAfter = static function () use (&$entries, &$stored, &$incoming, $now, $hadRemoved): ?string {
        $stillRestricted = false;
        foreach (is_array($incoming->fields ?? null) ? $incoming->fields : [] as $field) {
            $stillRestricted = $stillRestricted || ($field instanceof stdClass && property_exists($field, 'visibleTo'));
        }
        // Ist danach nichts mehr eingeschränkt, braucht niemand die gemerkten Werte.
        $after = $stillRestricted
            ? removed_hidden_values_encode(removed_hidden_values_after_write($entries, $stored, $incoming, $now))
            : null;
        return $after ?? ($hadRemoved ? '' : null);
    };
    if ($isOwner) {
        // Die Eigentümer*in hat alles; ihre Daten bleiben unverändert.
        $removed = $removedAfter();
        return true;
    }
    // Datenformat-Umstellung VOR dem Zusammenführen (plan_upgrade.php): Altes `item.material`
    // landet nie in einem Feld, das die Person nicht sehen kann (deren IDs sind reserviert),
    // sondern in einem neuen, sichtbaren Feld „Material“; unsichtbare Felder zählen zur Grenze.
    if (plan_upgrade_leftover($incoming)) {
        $hiddenNow = field_hidden_entries($stored->fields ?? null, field_audience($stored, $userId));
        $reservedIds = array_map('strval', array_keys($hiddenNow['ids'] + $extraHidden));
        plan_upgrade($incoming, max(0, SP_MAX_PLAN_FIELDS - count($hiddenNow['indexes'])), true, $reservedIds);
        unset($hiddenNow, $reservedIds);
    }
    session_merge_hidden_fields($stored, $incoming, $userId, $entries, $extraHidden);
    $count = is_array($incoming->fields ?? null) ? count($incoming->fields) : 0;
    $storedCount = is_array($stored->fields ?? null) ? count($stored->fields) : 0;
    if ($count > SP_MAX_PLAN_FIELDS && $count > $storedCount) {
        $message = 'Eine Session kann höchstens ' . SP_MAX_PLAN_FIELDS . ' eigene Felder haben – mitgezählt die, die du nicht sehen kannst.';
        fail(422, 'validation', $message, ['fields' => $message], ['reason' => 'field_limit']);
    }
    $violation = session_visibility_violation($stored, $incoming, (int) $row['owner_id']);
    if ($violation !== null) {
        fail(403, 'visibility_owner_only', SP_VISIBILITY_OWNER_ONLY_MESSAGE, null, ['reason' => $violation]);
    }
    if ($restricted) {
        $removed = $removedAfter();
    }
    unset($stored, $entries, $removedAfter);
    $merged = json_encode_input($incoming);
    unset($incoming);
    if (strlen($merged) > SP_SESSION_DATA_MAX) {
        throw payload_too_large(SP_SESSION_DATA_MAX);
    }
    $json = $merged;
    return true;
}
