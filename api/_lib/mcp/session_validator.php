<?php
/**
 * Prüfung von Session-Daten, die über MCP geschrieben werden.
 *
 * 1. Normalisieren wie der JSON-Import im Frontend (normalizeImportedWorkshop):
 *    fehlende Pflichtfelder auffüllen, die der Server sinnvoll setzen kann
 *    (IDs, notes, blockTypeId, Standardkategorien …). Vorher bringt
 *    plan_upgrade() Daten im alten Format (Material, Feldtyp "text") ins
 *    aktuelle Format (mit Warnungen für das Modell).
 * 2. Schema: ein kleiner Interpreter für JSON Schema 2020-12 über das
 *    kanonische public/data/sessionplan.schema.json (die Datei wird gelesen,
 *    nicht kopiert, damit Änderungen am Datenmodell sofort greifen). Unbekannte
 *    Schlüsselwörter im Schema führen zu einem Fehler – eine Schema-Änderung
 *    kann die Prüfung so nicht still abschwächen.
 * 3. Semantik: eindeutige IDs, Verweise (Kategorien, Personen, Teams, Felder,
 *    Anhänge), Breakout-Räume, Grenzen. Für update_session gelten Verstöße,
 *    die schon im gespeicherten Stand stecken, nicht als Fehler (die
 *    Oberfläche erzeugt z. B. Verweise auf gelöschte Kategorien) – neue
 *    Verstöße schon.
 *
 * Fehlermeldungen sind englisch (für das Sprachmodell) und nennen den Pfad,
 * z. B. "data.items[3].children[1].laneIndex: must be less than lanes (2) of breakout \"b7\"".
 */

declare(strict_types=1);

const MCP_SESSION_MAX_ITEMS = 500;
/** Ab hier wird gar nicht erst normalisiert/geprüft (Speicherschutz). */
const MCP_SESSION_HARD_MAX_ITEMS = 2000;
const MCP_SESSION_MAX_DAYS = 14;
const MCP_SESSION_MAX_LANES = 10;
const MCP_SESSION_DEFAULT_LANES = 2;
const MCP_SCHEMA_MAX_DEPTH = 64;
const MCP_VALIDATION_MAX_ERRORS = 25;

/** Schlüsselwörter, die mcp_schema_check() auswertet. */
const MCP_SCHEMA_ASSERTIONS = [
    '$ref', 'type', 'enum', 'const', 'minLength', 'maxLength', 'pattern', 'format', 'minimum', 'maximum',
    'minItems', 'maxItems', 'items', 'required', 'properties', 'additionalProperties', 'propertyNames',
    'allOf', 'anyOf', 'oneOf', 'if', 'then', 'else', 'not',
];
/** Reine Anmerkungen ohne Einfluss auf die Prüfung. */
const MCP_SCHEMA_ANNOTATIONS = ['$schema', '$id', '$defs', '$comment', 'title', 'description', 'default', 'examples', 'deprecated', 'readOnly', 'writeOnly'];

/** Fehler im Schema selbst (Datei fehlt, unbekanntes Schlüsselwort …): Serverproblem, kein Eingabefehler. */
final class McpSchemaError extends RuntimeException
{
}

/**
 * Pfad des kanonischen Schemas: deployt (Docker, Shared Hosting) liegt es im
 * Webroot unter data/, im Repository (Entwicklung) unter public/data/.
 */
function mcp_schema_path(): ?string
{
    foreach ([SP_WEBROOT . '/data/sessionplan.schema.json', SP_WEBROOT . '/public/data/sessionplan.schema.json'] as $path) {
        if (is_file($path) && is_readable($path)) {
            return $path;
        }
    }
    return null;
}

/** Das Schema (einmal je Request gelesen und auf unterstützte Schlüsselwörter geprüft). */
function mcp_schema(): stdClass
{
    static $schema = null;
    if ($schema instanceof stdClass) {
        return $schema;
    }
    $path = mcp_schema_path();
    if ($path === null) {
        throw new McpSchemaError('sessionplan.schema.json not found (looked in ' . SP_WEBROOT . '/data and ' . SP_WEBROOT . '/public/data)');
    }
    $raw = file_get_contents($path);
    try {
        $decoded = json_decode((string) $raw, false, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException $e) {
        throw new McpSchemaError('sessionplan.schema.json is not valid JSON: ' . $e->getMessage());
    }
    if (!$decoded instanceof stdClass) {
        throw new McpSchemaError('sessionplan.schema.json must contain a JSON object');
    }
    mcp_schema_assert_supported($decoded, '#');
    return $schema = $decoded;
}

/** Wirft McpSchemaError, wenn das Schema ein nicht unterstütztes Schlüsselwort enthält. */
function mcp_schema_assert_supported(mixed $schema, string $path): void
{
    if (is_bool($schema)) {
        return;
    }
    if (!$schema instanceof stdClass) {
        throw new McpSchemaError('schema at ' . $path . ' is not an object');
    }
    foreach (get_object_vars($schema) as $key => $value) {
        if (!in_array($key, MCP_SCHEMA_ASSERTIONS, true) && !in_array($key, MCP_SCHEMA_ANNOTATIONS, true)) {
            throw new McpSchemaError('unsupported JSON Schema keyword "' . $key . '" at ' . $path);
        }
        switch ($key) {
            case 'properties':
            case '$defs':
                foreach (get_object_vars($value instanceof stdClass ? $value : new stdClass()) as $name => $sub) {
                    mcp_schema_assert_supported($sub, $path . '/' . $key . '/' . $name);
                }
                break;
            case 'items':
            case 'additionalProperties':
            case 'propertyNames':
            case 'if':
            case 'then':
            case 'else':
            case 'not':
                mcp_schema_assert_supported($value, $path . '/' . $key);
                break;
            case 'allOf':
            case 'anyOf':
            case 'oneOf':
                if (!is_array($value)) {
                    throw new McpSchemaError($key . ' at ' . $path . ' must be an array');
                }
                foreach ($value as $i => $sub) {
                    mcp_schema_assert_supported($sub, $path . '/' . $key . '/' . $i);
                }
                break;
            case 'pattern':
                if (!is_string($value) || @preg_match(mcp_schema_regex($value), '') === false) {
                    throw new McpSchemaError('invalid pattern at ' . $path);
                }
                break;
            case '$ref':
                if (!is_string($value) || !str_starts_with($value, '#/')) {
                    throw new McpSchemaError('only local $ref values are supported (at ' . $path . ')');
                }
                break;
        }
    }
}

/** ECMA-262-Muster als PCRE: UTF-8, "$" nur am echten Ende (D). */
function mcp_schema_regex(string $pattern): string
{
    if (str_contains($pattern, "\x01")) {
        throw new McpSchemaError('pattern contains a control character');
    }
    return "\x01" . $pattern . "\x01uD";
}

/** Löst eine lokale Referenz (#/$defs/item) im Wurzelschema auf. */
function mcp_schema_resolve(stdClass $root, string $ref): stdClass|bool
{
    $node = $root;
    foreach (array_slice(explode('/', $ref), 1) as $part) {
        $part = str_replace(['~1', '~0'], ['/', '~'], $part);
        if (!$node instanceof stdClass || !property_exists($node, $part)) {
            throw new McpSchemaError('unresolvable $ref ' . $ref);
        }
        $node = $node->{$part};
    }
    if (!$node instanceof stdClass && !is_bool($node)) {
        throw new McpSchemaError('$ref ' . $ref . ' does not point to a schema');
    }
    return $node;
}

function mcp_json_type_of(mixed $value): string
{
    return match (true) {
        $value === null => 'null',
        is_bool($value) => 'boolean',
        is_int($value) => 'integer',
        is_float($value) => 'number',
        is_string($value) => 'string',
        is_array($value) => 'array',
        default => 'object',
    };
}

function mcp_json_type_matches(mixed $value, string $type): bool
{
    return match ($type) {
        'object' => $value instanceof stdClass,
        'array' => is_array($value),
        'string' => is_string($value),
        'integer' => is_int($value) || (is_float($value) && is_finite($value) && floor($value) === $value),
        'number' => is_int($value) || is_float($value),
        'boolean' => is_bool($value),
        'null' => $value === null,
        default => throw new McpSchemaError('unknown type "' . $type . '"'),
    };
}

/** Gleichheit nach JSON-Regeln (1 == 1.0, Objekte ohne Reihenfolge). */
function mcp_json_equal(mixed $a, mixed $b): bool
{
    if ((is_int($a) || is_float($a)) && (is_int($b) || is_float($b))) {
        return $a == $b;
    }
    if ($a instanceof stdClass && $b instanceof stdClass) {
        $va = get_object_vars($a);
        $vb = get_object_vars($b);
        if (count($va) !== count($vb)) {
            return false;
        }
        foreach ($va as $key => $value) {
            if (!array_key_exists($key, $vb) || !mcp_json_equal($value, $vb[$key])) {
                return false;
            }
        }
        return true;
    }
    if (is_array($a) && is_array($b)) {
        if (count($a) !== count($b)) {
            return false;
        }
        foreach ($a as $i => $value) {
            if (!array_key_exists($i, $b) || !mcp_json_equal($value, $b[$i])) {
                return false;
            }
        }
        return true;
    }
    return $a === $b;
}

function mcp_json_short(mixed $value): string
{
    $json = json_encode($value, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    return $json === false ? '?' : str_clip($json, 60);
}

/** Pfadteil für einen Objektschlüssel: .name oder ["seltsamer Name"]. */
function mcp_path_key(string $path, string $key): string
{
    return preg_match('/^[A-Za-z_$][A-Za-z0-9_$-]*$/D', $key) ? $path . '.' . $key : $path . '[' . json_encode($key, JSON_UNESCAPED_UNICODE) . ']';
}

/**
 * Prüft $value gegen $schema und hängt Fehler ("<pfad>: <meldung>") an
 * $errors an (höchstens MCP_VALIDATION_MAX_ERRORS).
 *
 * @param list<string> $errors
 */
function mcp_schema_check(mixed $value, stdClass|bool $schema, stdClass $root, string $path, array &$errors, int $depth = 0): void
{
    if (count($errors) >= MCP_VALIDATION_MAX_ERRORS) {
        return;
    }
    if ($depth > MCP_SCHEMA_MAX_DEPTH) {
        $errors[] = $path . ': nested too deeply';
        return;
    }
    if ($schema === true) {
        return;
    }
    if ($schema === false) {
        $errors[] = $path . ': is not allowed here';
        return;
    }
    if (isset($schema->{'$ref'})) {
        mcp_schema_check($value, mcp_schema_resolve($root, $schema->{'$ref'}), $root, $path, $errors, $depth + 1);
        if (count($errors) >= MCP_VALIDATION_MAX_ERRORS) {
            return;
        }
    }
    if (isset($schema->type)) {
        $types = is_array($schema->type) ? $schema->type : [$schema->type];
        $matches = false;
        foreach ($types as $type) {
            if (mcp_json_type_matches($value, (string) $type)) {
                $matches = true;
                break;
            }
        }
        if (!$matches) {
            $errors[] = $path . ': must be ' . implode(' or ', $types) . ', got ' . mcp_json_type_of($value);
            return; // weitere Meldungen zu diesem Wert wären Folgefehler
        }
    }
    if (property_exists($schema, 'enum')) {
        $found = false;
        foreach ((array) $schema->enum as $option) {
            if (mcp_json_equal($value, $option)) {
                $found = true;
                break;
            }
        }
        if (!$found) {
            $errors[] = $path . ': must be one of ' . implode(', ', array_map(static fn ($o): string => is_string($o) ? $o : mcp_json_short($o), (array) $schema->enum));
            return;
        }
    }
    if (property_exists($schema, 'const') && !mcp_json_equal($value, $schema->const)) {
        $errors[] = $path . ': must be ' . mcp_json_short($schema->const);
        return;
    }

    if (is_string($value)) {
        $length = mb_strlen($value);
        if (isset($schema->minLength) && $length < $schema->minLength) {
            $errors[] = $path . ($schema->minLength === 1 ? ': must not be empty' : ': must have at least ' . $schema->minLength . ' characters');
        }
        if (isset($schema->maxLength) && $length > $schema->maxLength) {
            $errors[] = $path . ': must have at most ' . $schema->maxLength . ' characters';
        }
        if (isset($schema->pattern) && preg_match(mcp_schema_regex((string) $schema->pattern), $value) !== 1) {
            $errors[] = $path . ': has an invalid format' . mcp_format_hint($schema);
        } elseif (isset($schema->format) && !mcp_format_valid((string) $schema->format, $value)) {
            $errors[] = $path . ': is not a valid ' . $schema->format;
        }
    }
    if (is_int($value) || is_float($value)) {
        if (isset($schema->minimum) && $value < $schema->minimum) {
            $errors[] = $path . ': must be >= ' . $schema->minimum;
        }
        if (isset($schema->maximum) && $value > $schema->maximum) {
            $errors[] = $path . ': must be <= ' . $schema->maximum;
        }
    }
    if (is_array($value)) {
        if (isset($schema->minItems) && count($value) < $schema->minItems) {
            $errors[] = $path . ': must contain at least ' . $schema->minItems . ' entries';
        }
        if (isset($schema->maxItems) && count($value) > $schema->maxItems) {
            $errors[] = $path . ': must contain at most ' . $schema->maxItems . ' entries';
            return; // nicht noch hunderte Einträge prüfen
        }
        if (isset($schema->items)) {
            foreach (array_values($value) as $i => $item) {
                mcp_schema_check($item, $schema->items, $root, $path . '[' . $i . ']', $errors, $depth + 1);
                if (count($errors) >= MCP_VALIDATION_MAX_ERRORS) {
                    return;
                }
            }
        }
    }
    if ($value instanceof stdClass) {
        $vars = get_object_vars($value);
        foreach ((array) ($schema->required ?? []) as $name) {
            if (!array_key_exists($name, $vars)) {
                $errors[] = mcp_path_key($path, (string) $name) . ': is required';
            }
        }
        $properties = $schema->properties ?? null;
        foreach ($vars as $key => $sub) {
            $key = (string) $key;
            if (isset($schema->propertyNames)) {
                $nameErrors = [];
                mcp_schema_check($key, $schema->propertyNames, $root, $path, $nameErrors, $depth + 1);
                if ($nameErrors !== []) {
                    $errors[] = mcp_path_key($path, $key) . ': property name ' . json_encode($key, JSON_UNESCAPED_UNICODE) . ' is not allowed here';
                    continue;
                }
            }
            if ($properties instanceof stdClass && property_exists($properties, $key)) {
                mcp_schema_check($sub, $properties->{$key}, $root, mcp_path_key($path, $key), $errors, $depth + 1);
            } elseif (property_exists($schema, 'additionalProperties')) {
                if ($schema->additionalProperties === false) {
                    $errors[] = mcp_path_key($path, $key) . ': unknown property (not allowed here)';
                } else {
                    mcp_schema_check($sub, $schema->additionalProperties, $root, mcp_path_key($path, $key), $errors, $depth + 1);
                }
            }
            if (count($errors) >= MCP_VALIDATION_MAX_ERRORS) {
                return;
            }
        }
    }

    foreach ((array) ($schema->allOf ?? []) as $sub) {
        mcp_schema_check($value, $sub, $root, $path, $errors, $depth + 1);
    }
    if (isset($schema->anyOf) || isset($schema->oneOf)) {
        $options = (array) ($schema->anyOf ?? $schema->oneOf);
        $matching = 0;
        $best = null; // [Typ passt, Schlüssel-Überlappung, -Fehlerzahl, Fehler]
        $types = [];
        foreach ($options as $sub) {
            $scratch = [];
            mcp_schema_check($value, $sub, $root, $path, $scratch, $depth + 1);
            if ($scratch === []) {
                $matching++;
                continue;
            }
            $resolved = mcp_schema_deref($sub, $root);
            $optionTypes = $resolved instanceof stdClass && isset($resolved->type) ? (array) $resolved->type : [];
            array_push($types, ...$optionTypes);
            $typeMatches = $optionTypes === [] || array_filter($optionTypes, static fn ($t): bool => mcp_json_type_matches($value, (string) $t)) !== [];
            $score = [$typeMatches ? 1 : 0, mcp_schema_key_overlap($value, $resolved, $root), -count($scratch), $scratch];
            if ($best === null || array_slice($score, 0, 3) > array_slice($best, 0, 3)) {
                $best = $score;
            }
        }
        if ($matching === 0 && $best !== null) {
            if ($best[0] === 1) {
                // Die Meldungen der passendsten Form (gleicher Typ, die meisten
                // bekannten Schlüssel, die wenigsten Fehler) mit vollem Pfad –
                // z. B. "….fl[0].url: has an invalid format" statt eines Hinweises
                // auf eine ganz andere Form.
                foreach ($best[3] as $message) {
                    if (count($errors) >= MCP_VALIDATION_MAX_ERRORS) {
                        break;
                    }
                    $errors[] = $message;
                }
            } else {
                $errors[] = $path . ': must be ' . implode(' or ', array_values(array_unique(array_map('strval', $types))))
                    . ', got ' . mcp_json_type_of($value);
            }
        } elseif ($matching === 0) {
            $errors[] = $path . ': does not match any allowed form';
        } elseif (isset($schema->oneOf) && !isset($schema->anyOf) && $matching > 1) {
            $errors[] = $path . ': matches more than one allowed form';
        }
    }
    if (isset($schema->if)) {
        $scratch = [];
        mcp_schema_check($value, $schema->if, $root, $path, $scratch, $depth + 1);
        $branch = $scratch === [] ? ($schema->then ?? null) : ($schema->else ?? null);
        if ($branch !== null) {
            mcp_schema_check($value, $branch, $root, $path, $errors, $depth + 1);
        }
    }
    if (isset($schema->not)) {
        $scratch = [];
        mcp_schema_check($value, $schema->not, $root, $path, $scratch, $depth + 1);
        if ($scratch === []) {
            $not = $schema->not;
            $required = $not instanceof stdClass && isset($not->required) && count(get_object_vars($not)) === 1 ? (array) $not->required : null;
            $errors[] = $path . ($required !== null
                ? ': must not have ' . implode(', ', array_map(static fn ($r): string => '"' . $r . '"', $required))
                : ': is not allowed in this form');
        }
    }
}

/** Folgt $ref-Verweisen (höchstens MCP_SCHEMA_MAX_DEPTH) bis zu einem Schema ohne $ref. */
function mcp_schema_deref(stdClass|bool $schema, stdClass $root): stdClass|bool
{
    for ($i = 0; $schema instanceof stdClass && isset($schema->{'$ref'}) && $i < MCP_SCHEMA_MAX_DEPTH; $i++) {
        $schema = mcp_schema_resolve($root, (string) $schema->{'$ref'});
    }
    return $schema;
}

/**
 * Wie viele Schlüssel des Werts kennt die Form? Bei Objekten die eigenen
 * Schlüssel, bei Listen die Schlüssel der (ersten 20) Einträge gegen `items`.
 * Unterscheidet z. B. eine Link-Liste ({url}) von einer Datei-Liste ({attachmentId}).
 */
function mcp_schema_key_overlap(mixed $value, stdClass|bool $schema, stdClass $root): int
{
    if (!$schema instanceof stdClass) {
        return 0;
    }
    if ($value instanceof stdClass) {
        $properties = $schema->properties ?? null;
        if (!$properties instanceof stdClass) {
            return 0;
        }
        return count(array_filter(array_keys(get_object_vars($value)), static fn ($key): bool => property_exists($properties, (string) $key)));
    }
    if (is_array($value) && isset($schema->items)) {
        $items = mcp_schema_deref($schema->items, $root);
        $sum = 0;
        foreach (array_slice(array_values($value), 0, 20) as $entry) {
            $sum += mcp_schema_key_overlap($entry, $items, $root);
        }
        return $sum;
    }
    return 0;
}

/** Kurzer Hinweis auf das erwartete Format aus der Beschreibung des Schemas. */
function mcp_format_hint(stdClass $schema): string
{
    if (isset($schema->description) && is_string($schema->description)
        && preg_match('/\(([^)]*(HH:MM|YYYY-MM-DD|#rrggbb)[^)]*)\)/', $schema->description, $m)) {
        return ' (' . $m[1] . ')';
    }
    if (isset($schema->format) && is_string($schema->format)) {
        return ' (expected ' . $schema->format . ')';
    }
    return '';
}

function mcp_format_valid(string $format, string $value): bool
{
    if ($format === 'date') {
        return preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', $value, $m) === 1 && checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
    }
    if ($format === 'date-time') {
        return preg_match('/^(\d{4})-(\d{2})-(\d{2})[Tt]([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?([Zz]|[+-]([01]\d|2[0-3]):[0-5]\d)$/D', $value, $m) === 1
            && checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
    }
    return true; // andere Formate sind nur Anmerkungen
}

// ── Normalisieren ────────────────────────────────────────────────────────────

/**
 * Füllt, was der Server sicher ergänzen kann (wie der Frontend-Import):
 * version, workshop.description/date/startTime, blockTypes (Standard),
 * persons, je Eintrag id, blockTypeId, notes. Setzt
 * workshop.lastModified. Entfernt teams/fields/builtinFields/layout = null, Breiten
 * „auto“/null (fields[].width, builtinFields.*.width), fields[].visibleTo =
 * null (mit Warnung: Einschränkung aufgehoben), leere Einstellungen der
 * Notizen, layout.wide = false/null (gespeichert wird nur
 * `{ "wide": true }`), Farben an Blöcken und leere Feldwerte; schreibt das Schema
 * von Link-URLs klein. Falsche Typen bleiben stehen (meldet die
 * Schema-Prüfung).
 *
 * @param list<string> $warnings
 */
function mcp_session_normalize(stdClass $data, array &$warnings): stdClass
{
    if (!property_exists($data, 'version')) {
        $data->version = '1.0';
    }
    if (($data->workshop ?? null) instanceof stdClass) {
        $workshop = $data->workshop;
        if (!property_exists($workshop, 'description')) {
            $workshop->description = '';
        }
        if (!property_exists($workshop, 'date')) {
            $workshop->date = null;
        }
        if (!property_exists($workshop, 'startTime')) {
            $workshop->startTime = null;
        }
        $workshop->lastModified = now_iso_ms();
    }
    if (!property_exists($data, 'blockTypes')) {
        $data->blockTypes = array_map(static fn (array $type): stdClass => (object) $type, SP_DEFAULT_BLOCK_TYPES);
        $warnings[] = 'blockTypes was missing: the default categories were added.';
    }
    if (!property_exists($data, 'persons')) {
        $data->persons = [];
    }
    foreach (['teams', 'fields', 'builtinFields', 'layout', 'days'] as $optional) {
        if (property_exists($data, $optional) && $data->{$optional} === null) {
            unset($data->{$optional});
        }
    }
    // Breiten: „auto“ oder null heißen automatisch, das wird nicht gespeichert.
    $dropAutoWidth = static function (mixed $entry): void {
        if ($entry instanceof stdClass && property_exists($entry, 'width') && ($entry->width === null || $entry->width === 'auto')) {
            unset($entry->width);
        }
    };
    foreach (is_array($data->fields ?? null) ? $data->fields : [] as $i => $field) {
        $dropAutoWidth($field);
        // visibleTo: null hebt die Einschränkung ausdrücklich auf (für alle sichtbar).
        if ($field instanceof stdClass && property_exists($field, 'visibleTo') && $field->visibleTo === null) {
            unset($field->visibleTo);
            $warnings[] = 'fields[' . $i . '].visibleTo was null: the restriction was removed, everyone with access to the session now sees this field.';
        }
    }
    if (($data->builtinFields ?? null) instanceof stdClass) {
        if (property_exists($data->builtinFields, 'notes')) {
            $entry = $data->builtinFields->notes;
            if ($entry instanceof stdClass) {
                $dropAutoWidth($entry);
            }
            if ($entry === null || ($entry instanceof stdClass && get_object_vars($entry) === [])) {
                unset($data->builtinFields->notes);
            }
        }
        if (get_object_vars($data->builtinFields) === []) {
            unset($data->builtinFields);
        }
    }
    // „Breite Ansicht“: nur `wide: true` wird gespeichert; aus heißt kein Schlüssel.
    if (($data->layout ?? null) instanceof stdClass) {
        if (property_exists($data->layout, 'wide') && ($data->layout->wide === null || $data->layout->wide === false)) {
            unset($data->layout->wide);
        }
        if (get_object_vars($data->layout) === []) {
            unset($data->layout);
        }
    }
    $ids = [];
    mcp_collect_item_ids($data, $ids);
    $generated = 0;
    $normalize = static function (mixed $items) use (&$normalize, &$ids, &$generated): void {
        if (!is_array($items)) {
            return;
        }
        foreach ($items as $item) {
            if (!$item instanceof stdClass) {
                continue;
            }
            if (!property_exists($item, 'id')) {
                do {
                    $id = 'mcp-' . random_base62(8);
                } while (isset($ids[$id]));
                $ids[$id] = true;
                $item->id = $id;
                $generated++;
            }
            if (!property_exists($item, 'blockTypeId')) {
                $item->blockTypeId = null;
            }
            if (!property_exists($item, 'notes')) {
                $item->notes = '';
            }
            if (($item->type ?? null) === 'block' && property_exists($item, 'color')) {
                unset($item->color); // Blöcke nehmen die Farbe ihrer Kategorie
            }
            if (($item->fieldValues ?? null) instanceof stdClass) {
                foreach (get_object_vars($item->fieldValues) as $key => $value) {
                    if ($value === '' || $value === []) {
                        unset($item->fieldValues->{$key});
                        continue;
                    }
                    // "HTTPS://…" → "https://…": Der Planer hat Links früher so
                    // gespeichert; das Schema verlangt ^https?:// klein.
                    foreach (is_array($value) ? $value : [] as $entry) {
                        if ($entry instanceof stdClass && is_string($entry->url ?? null) && preg_match('/^https?:/i', $entry->url, $m)) {
                            $entry->url = strtolower($m[0]) . substr($entry->url, strlen($m[0]));
                        }
                    }
                }
                if (get_object_vars($item->fieldValues) === []) {
                    unset($item->fieldValues);
                }
            }
            $normalize($item->children ?? null);
        }
    };
    $normalize($data->items ?? null);
    foreach (is_array($data->days ?? null) ? $data->days : [] as $day) {
        if ($day instanceof stdClass) {
            $normalize($day->items ?? null);
        }
    }
    if ($generated > 0) {
        $warnings[] = $generated . ' item(s) had no id: ids were generated.';
    }
    return $data;
}

/**
 * Alle Eintrags-IDs (alle Tage, alle Ebenen) als Schlüssel von $ids.
 *
 * @param array<string,bool> $ids
 */
function mcp_collect_item_ids(stdClass $data, array &$ids): void
{
    $walk = static function (mixed $items) use (&$walk, &$ids): void {
        foreach (is_array($items) ? $items : [] as $item) {
            if ($item instanceof stdClass) {
                if (is_string($item->id ?? null)) {
                    $ids[$item->id] = true;
                }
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

// ── Semantik ─────────────────────────────────────────────────────────────────

/**
 * Semantische Verstöße. Jeder hat einen stabilen Schlüssel (unabhängig vom
 * Pfad), damit update_session Verstöße des gespeicherten Stands dulden kann.
 * Arbeitet defensiv: auch für gespeicherte Daten, die das Schema verletzen.
 *
 * @param array<string,array<string,mixed>>|null $attachments Anhänge der Session (ID → Zeile); null = Anhänge nicht prüfen
 * @return list<array{key: string, message: string}>
 */
function mcp_session_semantics(stdClass $data, ?array $attachments): array
{
    $violations = [];
    $add = static function (string $key, string $message) use (&$violations): void {
        $violations[] = ['key' => $key, 'message' => $message];
    };

    $declared = [];
    foreach (['blockTypes' => 'category', 'persons' => 'person', 'teams' => 'team', 'fields' => 'field'] as $list => $label) {
        $declared[$list] = [];
        foreach (is_array($data->{$list} ?? null) ? $data->{$list} : [] as $i => $entry) {
            $id = $entry instanceof stdClass ? ($entry->id ?? null) : null;
            if (!is_string($id)) {
                continue;
            }
            if (isset($declared[$list][$id])) {
                $add('dup-' . $list . ':' . $id, 'data.' . $list . '[' . $i . '].id: duplicate ' . $label . ' id "' . $id . '"');
            }
            $declared[$list][$id] = $entry;
        }
    }
    foreach (is_array($data->persons ?? null) ? $data->persons : [] as $i => $person) {
        $teamId = $person instanceof stdClass ? ($person->teamId ?? null) : null;
        if (is_string($teamId) && !isset($declared['teams'][$teamId])) {
            $add('ref-team:' . $teamId, 'data.persons[' . $i . '].teamId: unknown team "' . $teamId . '" (declare it in data.teams)');
        }
    }
    // Sichtbarkeit eigener Felder: nur deklarierte Personen und Teams.
    foreach (is_array($data->fields ?? null) ? $data->fields : [] as $i => $field) {
        $visibleTo = $field instanceof stdClass ? ($field->visibleTo ?? null) : null;
        if (!$visibleTo instanceof stdClass) {
            continue;
        }
        $fieldId = is_string($field->id ?? null) ? $field->id : '#' . $i;
        foreach (['personIds' => ['persons', 'person', 'ref-visible-person'], 'teamIds' => ['teams', 'team', 'ref-visible-team']] as $key => [$list, $label, $code]) {
            foreach (is_array($visibleTo->{$key} ?? null) ? $visibleTo->{$key} : [] as $j => $ref) {
                if (is_string($ref) && !isset($declared[$list][$ref])) {
                    $add($code . ':' . $fieldId . ':' . $ref, 'data.fields[' . $i . '].visibleTo.' . $key . '[' . $j . ']: unknown ' . $label
                        . ' "' . $ref . '" (declare it in data.' . $list . ')');
                }
            }
        }
    }
    // Ein Konto steht für höchstens eine Person (persons[].userId).
    $linkedAccounts = [];
    foreach (is_array($data->persons ?? null) ? $data->persons : [] as $i => $person) {
        $userId = $person instanceof stdClass ? ($person->userId ?? null) : null;
        if (!is_int($userId) && !(is_float($userId) && is_finite($userId) && floor($userId) === $userId)) {
            continue;
        }
        $key = (string) (int) $userId;
        if (isset($linkedAccounts[$key])) {
            $add('dup-userId:' . $key, 'data.persons[' . $i . '].userId: account ' . $key . ' is already linked to person "'
                . $linkedAccounts[$key] . '" (one person per account)');
            continue;
        }
        $personId = $person->id ?? null;
        $linkedAccounts[$key] = is_string($personId) ? $personId : '#' . $i;
    }

    $itemIds = [];
    $count = 0;
    $checkItems = static function (mixed $items, string $path, ?stdClass $parent) use (&$checkItems, &$itemIds, &$count, $declared, $attachments, $add): void {
        foreach (is_array($items) ? array_values($items) : [] as $i => $item) {
            if (!$item instanceof stdClass) {
                continue;
            }
            $count++;
            $p = $path . '[' . $i . ']';
            $id = is_string($item->id ?? null) ? $item->id : null;
            if ($id !== null) {
                if (isset($itemIds[$id])) {
                    $add('dup-item:' . $id, $p . '.id: duplicate item id "' . $id . '" (ids must be unique across all days)');
                }
                $itemIds[$id] = true;
            }
            $typeId = $item->blockTypeId ?? null;
            if (is_string($typeId) && !isset($declared['blockTypes'][$typeId])) {
                $add('ref-blocktype:' . $typeId, $p . '.blockTypeId: unknown category "' . $typeId . '" (use an id from data.blockTypes or null)');
            }
            foreach (is_array($item->personIds ?? null) ? $item->personIds : [] as $j => $personId) {
                if (is_string($personId) && !isset($declared['persons'][$personId])) {
                    $add('ref-person:' . $personId, $p . '.personIds[' . $j . ']: unknown person "' . $personId . '" (declare it in data.persons)');
                }
            }
            if (($item->lanePersons ?? null) instanceof stdClass) {
                foreach (get_object_vars($item->lanePersons) as $lane => $personIds) {
                    foreach (is_array($personIds) ? $personIds : [] as $j => $personId) {
                        if (is_string($personId) && !isset($declared['persons'][$personId])) {
                            $add('ref-person:' . $personId, $p . '.lanePersons["' . $lane . '"][' . $j . ']: unknown person "' . $personId . '"');
                        }
                    }
                }
            }
            if ($parent !== null && ($parent->type ?? null) === 'breakout') {
                $lanes = is_int($parent->lanes ?? null) ? $parent->lanes : MCP_SESSION_DEFAULT_LANES;
                $laneIndex = is_int($item->laneIndex ?? null) ? $item->laneIndex : 0;
                $parentId = is_string($parent->id ?? null) ? $parent->id : '?';
                if ($laneIndex >= $lanes) {
                    $add('lane:' . ($id ?? $p), $p . '.laneIndex: must be less than lanes (' . $lanes . ') of breakout "' . $parentId . '"');
                } elseif (($parent->sameInAllBreakouts ?? false) === true && $laneIndex !== 0) {
                    $add('same-lane:' . ($id ?? $p), $p . '.laneIndex: must be 0 or omitted because breakout "' . $parentId . '" has sameInAllBreakouts');
                }
            }
            if (($item->fieldValues ?? null) instanceof stdClass) {
                foreach (get_object_vars($item->fieldValues) as $fieldId => $value) {
                    $fieldId = (string) $fieldId;
                    $vp = $p . '.fieldValues' . (preg_match('/^[A-Za-z_][A-Za-z0-9_-]*$/D', $fieldId) ? '.' . $fieldId : '["' . $fieldId . '"]');
                    $field = $declared['fields'][$fieldId] ?? null;
                    if ($field === null) {
                        $add('field-unknown:' . $fieldId, $vp . ': unknown field "' . $fieldId . '" (declare it in data.fields)');
                        continue;
                    }
                    mcp_check_field_value($field, $value, $vp, $id ?? $p, $attachments, $add);
                }
            }
            $checkItems($item->children ?? null, $p . '.children', $item);
        }
    };

    $checkItems($data->items ?? null, 'data.items', null);
    $days = is_array($data->days ?? null) ? array_values($data->days) : [];
    $dayIds = [];
    foreach ($days as $d => $day) {
        if (!$day instanceof stdClass) {
            continue;
        }
        $dayId = is_string($day->id ?? null) ? $day->id : null;
        if ($dayId !== null) {
            if (isset($dayIds[$dayId])) {
                $add('dup-day:' . $dayId, 'data.days[' . $d . '].id: duplicate day id "' . $dayId . '"');
            }
            $dayIds[$dayId] = true;
        }
        if ($d === 0) {
            if (property_exists($day, 'items')) {
                $add('day0-items', 'data.days[0].items: must be omitted; the first day\'s items belong in data.items');
            }
            continue;
        }
        $checkItems($day->items ?? null, 'data.days[' . $d . '].items', null);
    }
    if ($count > MCP_SESSION_MAX_ITEMS) {
        $add('limit-items', mcp_session_item_limit_message($count));
    }
    return $violations;
}

function mcp_session_item_limit_message(int $count): string
{
    return 'data: contains ' . $count . ' items in total (all days, all levels), at most ' . MCP_SESSION_MAX_ITEMS . ' are allowed';
}

/**
 * Zahl der Einträge wie in der Semantik (data.items und days[1..].items,
 * alle Ebenen), ohne etwas zu verändern.
 */
function mcp_session_item_count(stdClass $data): int
{
    $count = 0;
    $walk = static function (mixed $items) use (&$walk, &$count): void {
        foreach (is_array($items) ? $items : [] as $item) {
            if ($item instanceof stdClass) {
                $count++;
                $walk($item->children ?? null);
            }
        }
    };
    $walk($data->items ?? null);
    foreach (is_array($data->days ?? null) ? array_values($data->days) : [] as $d => $day) {
        if ($d > 0 && $day instanceof stdClass) {
            $walk($day->items ?? null);
        }
    }
    return $count;
}

/**
 * Prüft einen Feldwert gegen den Feldtyp. Dateien (Typ file) dürfen nur
 * Anhänge enthalten, die es in dieser Session schon gibt – über MCP lassen
 * sich keine Dateien hinzufügen.
 *
 * @param array<string,array<string,mixed>>|null $attachments
 * @param callable(string, string): void          $add
 */
function mcp_check_field_value(stdClass $field, mixed $value, string $path, string $itemKey, ?array $attachments, callable $add): void
{
    $type = $field->type ?? null;
    $fieldId = (string) ($field->id ?? '');
    $shapeKey = 'field-shape:' . $itemKey . ':' . $fieldId;
    if ($type === 'longtext') {
        if (!is_string($value)) {
            $add($shapeKey, $path . ': must be a string (field "' . $fieldId . '" has type ' . $type . ')');
        }
        return;
    }
    if (!is_array($value)) {
        $add($shapeKey, $path . ': must be an array (field "' . $fieldId . '" has type ' . $type . ')');
        return;
    }
    foreach (array_values($value) as $i => $entry) {
        $isLink = $entry instanceof stdClass && property_exists($entry, 'url');
        $isFile = $entry instanceof stdClass && property_exists($entry, 'attachmentId');
        if ($type === 'link' && !$isLink) {
            $add($shapeKey, $path . '[' . $i . ']: must be a link {url, label?} (field "' . $fieldId . '" has type link)');
            return;
        }
        if ($type === 'file') {
            if (!$isFile) {
                $add($shapeKey, $path . '[' . $i . ']: must be a file reference {attachmentId, name, size, mime} (field "' . $fieldId . '" has type file)');
                return;
            }
            $attachmentId = $entry->attachmentId;
            if ($attachments !== null && (!is_string($attachmentId) || !isset($attachments[$attachmentId]))) {
                $add('attachment:' . (is_string($attachmentId) ? $attachmentId : '?'), $path . '[' . $i . '].attachmentId: unknown file "'
                    . (is_string($attachmentId) ? $attachmentId : '?') . '"; files can only be kept, not added via MCP (upload them in the Sessionplan app)');
            }
        }
    }
}

/**
 * Schreibt Name, Größe und Typ der Anhänge aus der Datenbank in die
 * Feldwerte (die Angaben im Plan sind nur Anzeige und sollen stimmen).
 *
 * @param array<string,array<string,mixed>> $attachments
 */
function mcp_session_apply_attachment_meta(stdClass $data, array $attachments): void
{
    if ($attachments === []) {
        return;
    }
    $fields = [];
    foreach (is_array($data->fields ?? null) ? $data->fields : [] as $field) {
        if ($field instanceof stdClass && ($field->type ?? null) === 'file' && is_string($field->id ?? null)) {
            $fields[$field->id] = true;
        }
    }
    $walk = static function (mixed $items) use (&$walk, $fields, $attachments): void {
        foreach (is_array($items) ? $items : [] as $item) {
            if (!$item instanceof stdClass) {
                continue;
            }
            if (($item->fieldValues ?? null) instanceof stdClass) {
                foreach (get_object_vars($item->fieldValues) as $fieldId => $value) {
                    if (!isset($fields[$fieldId]) || !is_array($value)) {
                        continue;
                    }
                    foreach ($value as $ref) {
                        $row = $ref instanceof stdClass && is_string($ref->attachmentId ?? null) ? ($attachments[$ref->attachmentId] ?? null) : null;
                        if ($row !== null) {
                            $ref->name = (string) $row['name'];
                            $ref->size = (int) $row['size'];
                            $ref->mime = (string) $row['mime'];
                        }
                    }
                }
            }
            $walk($item->children ?? null);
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
 * Normalisiert und prüft Session-Daten für create_session/update_session.
 *
 * @param array<string,array<string,mixed>> $attachments Anhänge der Session (leer beim Anlegen)
 * @param stdClass|null                     $stored      gespeicherter Stand (update): dessen Verstöße werden geduldet
 * @param int                               $maxFields   höchstens so viele Felder, bevor altes Material an die
 *                                                       Notizen geht (20 minus die für die Person unsichtbaren)
 * @param list<string>                      $reservedIds die für die Person unsichtbaren Feld-IDs (nie Ziel von Material)
 * @return array{data: stdClass, errors: list<string>, warnings: list<string>}
 */
function mcp_session_validate(stdClass $data, array $attachments, ?stdClass $stored, int $maxFields = SP_MAX_PLAN_FIELDS,
    array $reservedIds = []): array
{
    $warnings = [];
    // Höchstens 20 eigene Felder, geprüft vor allem anderen (auch vor der Umstellung).
    $fieldCount = is_array($data->fields ?? null) ? count($data->fields) : 0;
    if ($fieldCount > SP_MAX_PLAN_FIELDS) {
        return ['data' => $data, 'errors' => ['data.fields: must contain at most ' . SP_MAX_PLAN_FIELDS . ' entries'], 'warnings' => []];
    }
    // Datenformat-Umstellung (plan_upgrade.php) vor allem anderen, auch für den gespeicherten Stand
    // (damit die geduldeten Verstöße beider Stände dieselbe Form haben). Ausdrücklich geschickte
    // Material-Texte bleiben alle erhalten (auch solche aus der eingebauten Bibliothek). Felder,
    // die die Person nicht sehen kann ($reservedIds), sind nie Ziel: Material kommt in ein neues,
    // sichtbares Feld (oder an die Notizen).
    if ($stored !== null) {
        plan_upgrade($stored);
    }
    $upgrade = plan_upgrade($data, $maxFields, false, $reservedIds);
    array_push($warnings, ...mcp_session_upgrade_warnings($upgrade, $maxFields));
    // Die Einstellung der Notizen (Breite) geht nicht verloren, wenn ein Modell den Plan neu
    // aufbaut und den Schlüssel weglässt; null setzt sie ausdrücklich zurück.
    if ($stored !== null && !property_exists($data, 'builtinFields') && ($stored->builtinFields ?? null) instanceof stdClass) {
        $data->builtinFields = json_decode(json_encode($stored->builtinFields, JSON_THROW_ON_ERROR), false, 512, JSON_THROW_ON_ERROR);
        $warnings[] = 'builtinFields was missing: the stored settings of the notes were kept (send builtinFields: null to reset them).';
    }
    // Ebenso „Breite Ansicht“ (layout.wide). Übernommen wird nur, was
    // gespeichert sein darf (`{ "wide": true }`): Ein über REST
    // gespeicherter Rest (z. B. "wide": "ja", heißt aus) fällt weg.
    if ($stored !== null && !property_exists($data, 'layout') && ($stored->layout ?? null) instanceof stdClass
        && ($stored->layout->wide ?? null) === true) {
        $data->layout = (object) ['wide' => true];
        $warnings[] = 'layout was missing: the stored layout settings ("Breite Ansicht") were kept (send layout: null to reset them).';
    }
    // Eingeschränkte Felder (fields[].visibleTo) bleiben eingeschränkt, wenn
    // ein Modell den Plan neu aufbaut und den Schlüssel weglässt; null hebt
    // die Einschränkung ausdrücklich auf (mcp_session_normalize).
    if ($stored !== null && is_array($data->fields ?? null)) {
        $storedFields = field_definitions_by_id($stored->fields ?? null);
        // Unsichtbare Felder nie erwähnen (die Zusammenführung verwirft solche Definitionen ohnehin).
        $reserved = array_fill_keys($reservedIds, true);
        foreach ($data->fields as $i => $field) {
            if (!$field instanceof stdClass || !is_string($field->id ?? null) || property_exists($field, 'visibleTo')
                || isset($reserved[$field->id])) {
                continue;
            }
            $old = $storedFields[$field->id][0] ?? null;
            if ($old !== null && property_exists($old, 'visibleTo')) {
                $field->visibleTo = json_decode(json_encode($old->visibleTo, JSON_THROW_ON_ERROR), false, 512, JSON_THROW_ON_ERROR);
                $warnings[] = 'fields[' . $i . '].visibleTo was missing: the stored restriction was kept (send visibleTo: null to make the field visible to everyone; only the owner may).';
            }
        }
    }
    // Speicherschutz: Weit mehr Einträge als erlaubt gar nicht erst
    // normalisieren und prüfen (sonst kosten z. B. 100 000 leere Einträge
    // mehr als 128 MB). Knapp darüber prüft die Semantik weiter, damit das
    // Modell alle Probleme auf einmal sieht; ein gespeicherter Stand mit mehr
    // Einträgen (über REST angelegt) darf so groß bleiben.
    $count = mcp_session_item_count($data);
    if ($count > MCP_SESSION_HARD_MAX_ITEMS && ($stored === null || $count > mcp_session_item_count($stored))) {
        return ['data' => $data, 'errors' => [mcp_session_item_limit_message($count)], 'warnings' => []];
    }
    $data = mcp_session_normalize($data, $warnings);
    $errors = [];
    $schema = mcp_schema();
    // Gespeicherte, unveränderte Texte über 100 000 Zeichen (z. B. umgestelltes altes Material,
    // über REST gespeichert) sind wie andere gespeicherte Verstöße geduldet: Für die Schema-Prüfung
    // stehen sie kurz leer da, danach wieder unverändert.
    $longTexts = [];
    if ($stored !== null) {
        $storedLong = null;
        session_long_texts_walk($data, static function (stdClass $item, string $key, string $value) use (&$longTexts, &$storedLong, $stored): void {
            $storedLong ??= session_long_texts($stored);
            if (is_string($item->id ?? null) && ($storedLong[$item->id . "\0" . $key] ?? null) === $value) {
                $longTexts[] = [$item->fieldValues, $key, $value];
                $item->fieldValues->{$key} = '';
            }
        });
        unset($storedLong);
    }
    mcp_schema_check($data, $schema, $schema, 'data', $errors);
    foreach ($longTexts as [$values, $key, $value]) {
        $values->{$key} = $value;
    }
    unset($longTexts);
    // Auch bei Schemafehlern (die Semantik arbeitet defensiv): So sieht das
    // Modell möglichst alle Probleme auf einmal.
    if (count($errors) < MCP_VALIDATION_MAX_ERRORS) {
        $tolerated = [];
        if ($stored !== null) {
            foreach (mcp_session_semantics($stored, $attachments) as $violation) {
                $tolerated[$violation['key']] = true;
            }
        }
        foreach (mcp_session_semantics($data, $attachments) as $violation) {
            if (!isset($tolerated[$violation['key']])) {
                $errors[] = $violation['message'];
                if (count($errors) >= MCP_VALIDATION_MAX_ERRORS) {
                    break;
                }
            }
        }
    }
    if ($errors === []) {
        mcp_session_apply_attachment_meta($data, $attachments);
    }
    return ['data' => $data, 'errors' => $errors, 'warnings' => $warnings];
}

/**
 * Warnungen für das Modell, wenn plan_upgrade() Daten im alten Format umgestellt hat.
 *
 * @param array<string,mixed> $report Bericht von plan_upgrade()
 * @return list<string>
 */
function mcp_session_upgrade_warnings(array $report, int $maxFields): array
{
    $warnings = [];
    $items = (int) $report['materialItems'];
    if (in_array($report['materialTarget'], ['field', 'existing'], true)) {
        $id = (string) $report['materialFieldId'];
        $warnings[] = $items . ' item(s) carried "material", which is no longer part of the format: it was moved into the own field "'
            . SP_MATERIAL_FIELD_NAME . '" (fields[].id "' . $id . '"). Use fieldValues["' . $id . '"] instead.';
    } elseif ($report['materialTarget'] === 'notes') {
        $warnings[] = $items . ' item(s) carried "material", which is no longer part of the format: the session already has the maximum of '
            . SP_MAX_PLAN_FIELDS . ' fields' . ($maxFields < SP_MAX_PLAN_FIELDS ? ' (including fields hidden from this user)' : '')
            . ', so it was appended to the notes of those items ("' . SP_MATERIAL_NOTES_PREFIX . '…").';
    }
    if ($report['builtinMaterialRemoved']) {
        $warnings[] = 'builtinFields.material is no longer part of the format and was dropped (notes are the only built-in field).';
    }
    foreach ($report['textFields'] as $index) {
        $warnings[] = 'fields[' . $index . '].type "text" is no longer supported: it was stored as "longtext" (a field without width gets width "half").';
    }
    return $warnings;
}

// ── Werkzeug-Schema ──────────────────────────────────────────────────────────

/**
 * inputSchema-Baustein für `data`, aus dem kanonischen Schema erzeugt:
 * $defs an die Wurzel des inputSchema (lokale $ref bleiben gültig), ohne
 * allOf/if/then/not/propertyNames/pattern/format/$id/$schema (nicht jede
 * KI-Plattform verträgt sie), Pflichtfelder gelockert, die der Server füllt.
 * Die vollständige Prüfung macht trotzdem der Server.
 *
 * @return array{data: stdClass, defs: stdClass}
 */
function mcp_tool_session_schema(): array
{
    static $cached = null;
    if ($cached !== null) {
        return $cached;
    }
    $copy = json_decode(json_encode(mcp_schema(), JSON_THROW_ON_ERROR), false, 512, JSON_THROW_ON_ERROR);
    $strip = static function (mixed $node) use (&$strip): mixed {
        if (is_array($node)) {
            return array_map($strip, $node);
        }
        if (!$node instanceof stdClass) {
            return $node;
        }
        $out = new stdClass();
        foreach (get_object_vars($node) as $key => $value) {
            if (in_array($key, ['allOf', 'if', 'then', 'else', 'not', 'propertyNames', 'pattern', 'format', '$id', '$schema', 'oneOf'], true)) {
                continue;
            }
            $out->{$key} = in_array($key, ['properties', '$defs'], true) && $value instanceof stdClass
                ? (object) array_map($strip, get_object_vars($value))
                : $strip($value);
        }
        return $out;
    };
    $root = $strip($copy);
    $relax = static function (stdClass $schema, array $optional): void {
        if (isset($schema->required) && is_array($schema->required)) {
            $schema->required = array_values(array_diff($schema->required, $optional));
        }
    };
    $relax($root, ['version', 'blockTypes', 'persons']);
    $defs = $root->{'$defs'} ?? new stdClass();
    if (($defs->workshop ?? null) instanceof stdClass) {
        $relax($defs->workshop, ['description']);
    }
    if (($defs->item ?? null) instanceof stdClass) {
        $relax($defs->item, ['id', 'blockTypeId', 'notes']);
    }
    unset($root->{'$defs'}, $root->title);
    return $cached = ['data' => $root, 'defs' => $defs];
}
