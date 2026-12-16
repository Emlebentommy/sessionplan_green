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

/** Ob ein Felddefinitions-Eintrag eingeschränkt ist (auch: kein Objekt – fail closed). */
function field_is_restricted(mixed $field): bool
{
    return !$field instanceof stdClass || property_exists($field, 'visibleTo');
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
 */
function session_data_redact(mixed $data, array $audience, ?int &$hiddenCount = null): mixed
{
    $hiddenCount = 0;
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
 */
function session_data_for_reader(string $json, string $permission, int $userId, int $ownerId, ?int &$hiddenCount = null): mixed
{
    $hiddenCount = 0;
    $data = json_decode_stored($json);
    if ($permission === 'owner' || $userId === $ownerId || !field_visibility_in_json($json)) {
        return $data;
    }
    return session_data_redact($data, field_audience($data, $userId), $hiddenCount);
}

/** Wie session_data_for_reader(), für schon dekodierte Daten (an Ort und Stelle). */
function session_decoded_data_for_reader(mixed $data, int $userId, int $ownerId): mixed
{
    if ($userId === $ownerId) {
        return $data;
    }
    return session_data_redact($data, field_audience($data, $userId));
}

/** Die Plandaten für öffentliche Links: ohne eingeschränkte Felder und ohne Kontoverknüpfungen. */
function session_public_data(string $json): mixed
{
    $data = json_decode_stored($json);
    if (field_visibility_in_json($json)) {
        $data = session_data_redact($data, field_audience($data, null));
    }
    return session_data_without_accounts($data);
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
 * Filter für Anhang-Zeilen (id, created_by) einer Session, soweit es die
 * Feldsichtbarkeit betrifft; null = keine Einschränkung. Mit
 * eingeschränkten Feldern darf eine Person, die nicht Eigentümer*in ist:
 *   - Anhänge, die ihre sichtbaren Daten erwähnen;
 *   - nicht (mehr) erwähnte Anhänge nur, wenn sie sie selbst hochgeladen hat
 *     (sonst könnte sie entfernte Dateien eingeschränkter Felder holen);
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
    // LIKE prüft in der Datenbank; nur eingeschränkte Sessions übertragen ihre Daten.
    $json = q_val('SELECT data_json FROM sessions WHERE id = ? AND data_json LIKE ?', [$sessionId, '%"visibleTo"%']);
    if (!is_string($json) || !field_visibility_in_json($json)) {
        return null;
    }
    $referenced = array_fill_keys(attachment_ids_in_json($json), true);
    $visible = session_visible_attachment_ids($json, $userId, $ownerId) ?? [];
    unset($json);
    return static function (array $row) use ($referenced, $visible, $userId): bool {
        $id = (string) $row['id'];
        if (isset($visible[$id])) {
            return true;
        }
        if (isset($referenced[$id])) {
            return false;
        }
        return $userId !== null && (int) ($row['created_by'] ?? 0) === $userId;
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
        $rows = q_all('SELECT id, created_by FROM attachments WHERE session_id = ? AND id IN ('
            . implode(', ', array_fill(0, count($chunk), '?')) . ')', [$sessionId, ...$chunk]);
        foreach ($rows as $row) {
            if ($filter($row)) {
                $kept[] = (string) $row['id'];
            }
        }
    }
    return $kept;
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
 * Die Konten, die ein eingeschränktes Feld lesen können (ohne die Eigentümer*in).
 *
 * @param array<int,array{persons: array<string,true>, teams: array<string,true>}> $audiences
 * @return array<int,true>
 */
function field_reader_accounts(array $audiences, stdClass $field): array
{
    $accounts = [];
    foreach ($audiences as $account => $audience) {
        if (field_visible_for($field, $audience)) {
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
 *      eingehenden Daten den Schlüssel nicht selbst belegen. Gelöschte
 *      Einträge verlieren ihre Werte – das ist eine Löschung.
 * Bei mehrfach vorkommenden Eintrags-IDs gilt die Reihenfolge des Vorkommens.
 */
function session_merge_hidden_fields(stdClass $stored, stdClass $incoming, int $userId): void
{
    $storedFields = is_array($stored->fields ?? null) ? array_values($stored->fields) : [];
    $hiddenInfo = field_hidden_entries($storedFields, field_audience($stored, $userId));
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
    field_visibility_walk_items($incoming, static function (stdClass $item) use ($storedValues, $hidden, $definedNow, &$seen): void {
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
        $restore = $id !== null ? ($storedValues[$id][$occurrence] ?? []) : [];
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

/**
 * Prüft die Zugriffsregel für Personen, die nicht Eigentümer*in sind, nach
 * dem Zusammenführen. Liefert den Grund oder null, wenn alles erlaubt ist:
 *   - 'added' / 'changed': `visibleTo` eines Feldes kommt hinzu, fällt weg
 *     oder ändert sich (verglichen in kanonischer Form); ein neues Feld darf
 *     nicht eingeschränkt sein (Löschen eines sichtbaren Feldes ist erlaubt);
 *   - 'widened': ein eingeschränktes Feld, das vorher und nachher existiert,
 *     wird für ein weiteres Konto lesbar (z. B. eigenes Konto mit einer
 *     genannten Person verknüpft, Person in ein genanntes Team verschoben).
 * Der Grund nennt keine Feld-IDs (unsichtbare Felder bleiben unsichtbar).
 */
function session_visibility_violation(stdClass $stored, stdClass $merged): ?string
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
        if (array_diff_key(field_reader_accounts($audiencesAfter, $field), field_reader_accounts($audiencesBefore, $old)) !== []) {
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
 * Innerhalb einer Transaktion aufrufen (MySQL: Zeilensperre).
 */
function session_prepare_write(string $id, int $userId, string &$json, int $baseVersion): bool
{
    $row = q_one('SELECT owner_id, version FROM sessions WHERE id = ?' . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$id]);
    if ($row === null || (int) $row['version'] !== $baseVersion) {
        return false;
    }
    if ((int) $row['owner_id'] === $userId) {
        return true;
    }
    $storedJson = q_val('SELECT data_json FROM sessions WHERE id = ? AND data_json LIKE ?', [$id, '%"visibleTo"%']);
    $restricted = is_string($storedJson) && field_visibility_in_json($storedJson);
    if (!$restricted && !field_visibility_in_json($json)) {
        return true;
    }
    $stored = $restricted ? json_decode_stored($storedJson) : null;
    unset($storedJson);
    if (!$stored instanceof stdClass) {
        $stored = new stdClass();
    }
    $incoming = json_decode_stored($json);
    if (!$incoming instanceof stdClass) {
        return true; // session_data_json() hat das schon abgelehnt
    }
    session_merge_hidden_fields($stored, $incoming, $userId);
    $count = is_array($incoming->fields ?? null) ? count($incoming->fields) : 0;
    $storedCount = is_array($stored->fields ?? null) ? count($stored->fields) : 0;
    if ($count > SP_MAX_PLAN_FIELDS && $count > $storedCount) {
        $message = 'Eine Session kann höchstens ' . SP_MAX_PLAN_FIELDS . ' eigene Felder haben – mitgezählt die, die du nicht sehen kannst.';
        fail(422, 'validation', $message, ['fields' => $message], ['reason' => 'field_limit']);
    }
    $violation = session_visibility_violation($stored, $incoming);
    if ($violation !== null) {
        fail(403, 'visibility_owner_only', SP_VISIBILITY_OWNER_ONLY_MESSAGE, null, ['reason' => $violation]);
    }
    unset($stored);
    $merged = json_encode_input($incoming);
    unset($incoming);
    if (strlen($merged) > SP_SESSION_DATA_MAX) {
        throw payload_too_large(SP_SESSION_DATA_MAX);
    }
    $json = $merged;
    return true;
}
