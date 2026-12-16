<?php
/**
 * Ablauf-Link: was `/api/agenda/{token}` von einer Session zeigt.
 *
 * session_agenda_data() baut aus den gespeicherten Plandaten ein NEUES
 * Objekt nach einer Allowlist (nie: Kopie, aus der Schlüssel gelöscht
 * werden). Übrig bleibt nur, was der Ablauf zeigt – Titel der Blöcke,
 * Dauer, Kategorie (Name und Farbe), Tage, Räume – und was die Uhrzeiten
 * und den Live-Modus berechnet (Startzeit, Verschachtelung, Räume,
 * feste Startzeiten, IDs). Alles andere fehlt, auch jeder künftige
 * Schlüssel, bis er hier ausdrücklich ergänzt wird:
 *   - Notizen und Material (immer ""), eigene Felder und ihre Werte,
 *     Dateien, Beschreibungen, Zielzeiten, lastModified;
 *   - Mitwirkende, Teams, Kontoverknüpfungen (persons ist immer []);
 *   - Titel und Farben von Gruppen und Breakouts (der Ablauf zeigt sie
 *     nicht; ihre Struktur bleibt für die Zeiten);
 *   - Kategorien, die kein Block verwendet.
 *
 * Neue Schlüssel in data_json nur dann hier aufnehmen, wenn sie berechnete
 * Startzeiten oder Live-Schritte ändern (siehe src/lib/liveSchedule.ts).
 * Rein (keine Datenbank, keine Ein-/Ausgabe). Die Ausgabe ist gültig nach
 * public/data/sessionplan.schema.json (tests/api/agenda-unit.php prüft das).
 */

declare(strict_types=1);

/** Tiefste Verschachtelung von `children`, die der Ablauf übernimmt (wie SP_LIVE_STATE_MAX_DEPTH). */
const SP_AGENDA_MAX_DEPTH = 32;

/** Ein Raumname-Schlüssel: Raum 0 bis 99. */
const SP_AGENDA_LANE_KEY = '/^(0|[1-9][0-9]?)$/D';

/**
 * @param array<string,true> $usedTypes Kategorien der übernommenen Blöcke (wird ergänzt)
 */
function agenda_item(mixed $item, array &$usedTypes, int $depth): ?stdClass
{
    if (!$item instanceof stdClass || $depth >= SP_AGENDA_MAX_DEPTH) {
        return null;
    }
    $type = in_array($item->type ?? null, ['block', 'group', 'breakout'], true) ? (string) $item->type : 'block';
    $isContainer = $type !== 'block';

    $out = new stdClass();
    $out->id = is_string($item->id ?? null) ? $item->id : '';
    $out->type = $type;
    // Gruppen und Breakouts zeigt der Ablauf nicht: kein Titel, keine Kategorie, keine Farbe.
    $out->title = !$isContainer && is_string($item->title ?? null) ? $item->title : '';
    $blockTypeId = $item->blockTypeId ?? null;
    $out->blockTypeId = !$isContainer && is_string($blockTypeId) ? $blockTypeId : null;
    if ($out->blockTypeId !== null) {
        $usedTypes[$out->blockTypeId] = true;
    }
    $duration = $item->duration ?? null;
    $out->duration = is_int($duration) || (is_float($duration) && is_finite($duration)) ? $duration : 0;
    $out->notes = '';
    $out->material = '';
    foreach (['durationLocked', 'parallel', 'sameInAllBreakouts'] as $key) {
        if (is_bool($item->{$key} ?? null)) {
            $out->{$key} = $item->{$key};
        }
    }
    foreach (['lanes', 'laneIndex'] as $key) {
        if (is_int($item->{$key} ?? null)) {
            $out->{$key} = $item->{$key};
        }
    }
    if (is_string($item->fixedStartTime ?? null)) {
        $out->fixedStartTime = $item->fixedStartTime;
    }
    // Raumnamen sind Orte, die das Publikum braucht ("Saal A"), keine Notizen.
    if ($type === 'breakout' && ($item->laneNames ?? null) instanceof stdClass) {
        $names = new stdClass();
        foreach (get_object_vars($item->laneNames) as $key => $name) {
            if (preg_match(SP_AGENDA_LANE_KEY, (string) $key) === 1 && is_string($name)) {
                $names->{(string) $key} = $name;
            }
        }
        if (get_object_vars($names) !== []) {
            $out->laneNames = $names;
        }
    }
    if (is_array($item->children ?? null)) {
        $out->children = agenda_items($item->children, $usedTypes, $depth + 1);
    }
    return $out;
}

/**
 * @param array<string,true> $usedTypes
 * @return list<stdClass>
 */
function agenda_items(mixed $items, array &$usedTypes, int $depth = 0): array
{
    $out = [];
    foreach (is_array($items) ? $items : [] as $item) {
        $clean = agenda_item($item, $usedTypes, $depth);
        if ($clean !== null) {
            $out[] = $clean;
        }
    }
    return $out;
}

/** Datum oder Startzeit eines Tages: Text oder null. */
function agenda_nullable_string(mixed $value): ?string
{
    return is_string($value) ? $value : null;
}

/** Die Plandaten, die der Ablauf-Link zeigt (siehe Dateikopf). */
function session_agenda_data(mixed $data): stdClass
{
    $data = $data instanceof stdClass ? $data : new stdClass();
    $workshop = ($data->workshop ?? null) instanceof stdClass ? $data->workshop : new stdClass();
    $usedTypes = [];

    $out = new stdClass();
    $out->version = is_string($data->version ?? null) ? $data->version : '1.0';
    $out->workshop = (object) [
        'title' => is_string($workshop->title ?? null) ? $workshop->title : '',
        'description' => '',
        'date' => agenda_nullable_string($workshop->date ?? null),
        'startTime' => agenda_nullable_string($workshop->startTime ?? null),
    ];
    $out->blockTypes = [];
    $out->persons = [];
    $out->items = agenda_items($data->items ?? null, $usedTypes);

    // Ein einzelner Eintrag in days bedeutet einen normalen Ein-Tages-Plan.
    $days = $data->days ?? null;
    if (is_array($days) && array_is_list($days) && count($days) > 1) {
        $outDays = [];
        foreach ($days as $index => $day) {
            $valid = $day instanceof stdClass && is_string($day->id ?? null);
            if ($index === 0) {
                // Der erste Tag beschreibt nur den Wurzeltag (Daten in workshop/items).
                $root = (object) ['id' => $valid ? $day->id : 'day-1'];
                if ($valid && is_string($day->title ?? null)) {
                    $root->title = $day->title;
                }
                $outDays[] = $root;
                continue;
            }
            if (!$valid) {
                continue;
            }
            $entry = (object) ['id' => $day->id];
            if (is_string($day->title ?? null)) {
                $entry->title = $day->title;
            }
            if (property_exists($day, 'date')) {
                $entry->date = agenda_nullable_string($day->date);
            }
            if (property_exists($day, 'startTime')) {
                $entry->startTime = agenda_nullable_string($day->startTime);
            }
            $entry->items = agenda_items($day->items ?? null, $usedTypes);
            $outDays[] = $entry;
        }
        $out->days = $outDays;
    }

    // Nur Kategorien, die ein übernommener Block verwendet; Reihenfolge wie gespeichert.
    $seen = [];
    foreach (is_array($data->blockTypes ?? null) ? $data->blockTypes : [] as $type) {
        if (!$type instanceof stdClass || !is_string($type->id ?? null)) {
            continue;
        }
        $id = $type->id;
        if (!isset($usedTypes[$id]) || isset($seen[$id])) {
            continue;
        }
        $seen[$id] = true;
        $out->blockTypes[] = (object) [
            'id' => $id,
            'name' => is_string($type->name ?? null) ? $type->name : '',
            'color' => is_string($type->color ?? null) ? $type->color : '#6B7280',
        ];
    }
    return $out;
}
