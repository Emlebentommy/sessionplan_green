<?php
/**
 * Mitwirkende für Konten mit Zugriff (Welle 6, R4) und Zusammenlegen einer
 * Person mit einem Konto (R5). Regeln in docs/API.md „Mitwirkende für Konten
 * mit Zugriff“.
 *
 * - Bekommt ein Konto Zugriff (neue Session, neue Freigabe, Beitritt über den
 *   Bearbeiten-Link ohne vorherige Freigabe, Übertragen an jemanden ohne
 *   Zugriff, Reaktivieren durch eine Admin-Person), hängt der Server eine mit
 *   dem Konto verknüpfte Person an `persons` an – nie über den Namen, nur wenn
 *   noch keine Person mit diesem Konto verknüpft ist. Eine gelöschte Person
 *   bleibt gelöscht, bis das Konto wieder Zugriff bekommt.
 * - Verliert ein Konto den Zugriff (Freigabe entfernt, Session verlassen,
 *   Konto deaktiviert oder gelöscht), fallen die mit ihm verknüpften Personen
 *   weg, die nirgends erwähnt sind (personIds, lanePersons,
 *   fields[].visibleTo.personIds, alle Tage und Ebenen) und in keinem Team
 *   sind. Alle anderen bleiben (der Client zeigt sie als „Inaktiv“); bekommt
 *   das Konto wieder Zugriff, steht dieselbe Person wieder für es.
 * - Solche Änderungen betreffen nur `data.persons` (Anhängen am Ende,
 *   Entfernen), nichts sonst – auch nicht workshop.lastModified –, damit offene
 *   Planer sie ohne Konfliktmeldung übernehmen (src/lib/planRebase.ts). Sie
 *   erhöhen die Version (commit_id NULL, updated_at/updated_by bleiben), legen
 *   über history_after_write() die tägliche automatische Version an und
 *   stehen mit `auto: true` im Protokolleintrag des Ereignisses.
 * - Feldsichtbarkeit: Eine neue Person hat eine frische ID und kein Team,
 *   eine entfernte war nirgends erwähnt und in keinem Team – wer ein
 *   eingeschränktes Feld lesen kann, ändert sich dadurch nie
 *   (tests/api/people-unit.php prüft das als Eigenschaft).
 * - Zusammenlegen (POST /api/sessions/{id}/persons/link): session_data_link_person();
 *   dieselbe Operation spiegelt src/lib/personAccounts.ts (gemeinsame
 *   Fixtures unter tests/api/fixtures/person-link/).
 */

declare(strict_types=1);

/** Hintergrundfarben der Initialen – exakt wie AVATAR_COLORS in src/lib/userAvatar.ts. */
const SP_AVATAR_COLORS = [
    '#1d4ed8', '#047857', '#6d28d9', '#c2410c', '#0e7490', '#be123c',
    '#4338ca', '#15803d', '#a21caf', '#b45309', '#0f766e', '#be185d',
];
/** Höchstlänge eines Personennamens (wie MAX_PERSON_NAME_INPUT im Client). */
const SP_PERSON_NAME_MAX = 100;
/** Meldung (403, code visibility_owner_only), wenn ein Zusammenlegen ändern würde, wer eingeschränkte Felder liest. */
const SP_MERGE_OWNER_ONLY_MESSAGE = 'Diese Person ist für eingeschränkte Felder freigegeben. Zusammenlegen kann hier nur die Eigentümer*in.';

/** Fehler des reinen Zusammenlegens; message = Code (unknown_person, linked_elsewhere, malformed_persons). */
final class PersonLinkError extends RuntimeException
{
}

/** Hintergrundfarbe der Initialen eines Kontos – wie avatarColor(id) im Frontend. */
function avatar_color(int $userId): string
{
    return SP_AVATAR_COLORS[abs($userId) % count(SP_AVATAR_COLORS)];
}

/** Name einer Person aus dem Kontonamen (wie normalizePersonName() im Frontend). */
function person_name_from_account(string $name): string
{
    $name = trim(preg_replace('/\s+/u', ' ', $name) ?? '');
    return trim(mb_substr($name, 0, SP_PERSON_NAME_MAX));
}

/**
 * Alle Personen-IDs, die der Plan erwähnt: personIds und lanePersons jedes
 * Eintrags (alle Tage, alle Ebenen) und visibleTo.personIds eigener Felder.
 * Großzügig (auch fehlerhafte Formen zählen), damit nichts Erwähntes wegfällt.
 *
 * @return array<string,true>
 */
function session_person_ids_referenced(stdClass $data): array
{
    $ids = [];
    $addAll = static function (mixed $list) use (&$ids): void {
        foreach (is_array($list) ? $list : [] as $id) {
            if (is_string($id)) {
                $ids[$id] = true;
            }
        }
    };
    field_visibility_walk_items($data, static function (stdClass $item) use ($addAll): void {
        $addAll($item->personIds ?? null);
        $lanes = $item->lanePersons ?? null;
        if ($lanes instanceof stdClass) {
            $lanes = get_object_vars($lanes);
        }
        foreach (is_array($lanes) ? $lanes : [] as $list) {
            $addAll($list);
        }
    });
    foreach (is_array($data->fields ?? null) ? $data->fields : [] as $field) {
        if ($field instanceof stdClass && ($field->visibleTo ?? null) instanceof stdClass) {
            $addAll($field->visibleTo->personIds ?? null);
        }
    }
    return $ids;
}

/**
 * IDs, die eine neue Person nicht bekommen darf: die der Personen und alle
 * erwähnten (auch von gelöschten Personen – sonst lebten alte Zuordnungen
 * oder Freigaben eingeschränkter Felder wieder auf).
 *
 * @return array<string,true>
 */
function session_person_ids_taken(stdClass $data): array
{
    $taken = session_person_ids_referenced($data);
    foreach (is_array($data->persons ?? null) ? $data->persons : [] as $person) {
        if ($person instanceof stdClass && is_string($person->id ?? null)) {
            $taken[$person->id] = true;
        }
    }
    return $taken;
}

/** Neue Personen-ID im Format des Frontends (generateId: "<ms>-<9 Zeichen 0-9a-z>"), die $taken nicht enthält. */
function person_new_id(array $taken): string
{
    $alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
    do {
        $suffix = '';
        for ($i = 0; $i < 9; $i++) {
            $suffix .= $alphabet[random_int(0, 35)];
        }
        $id = (int) floor(microtime(true) * 1000) . '-' . $suffix;
    } while (isset($taken[$id]));
    return $id;
}

/** Ob eine Person in keinem Team ist (wie im Client: teamId fehlt, null oder ''). */
function person_without_team(stdClass $person): bool
{
    $team = $person->teamId ?? null;
    return $team === null || $team === '';
}

/**
 * Hängt (an Ort und Stelle) für jedes Konto aus $accounts, mit dem noch
 * keine Person verknüpft ist, eine Person { id, name, color, userId } an.
 * Fehlt `persons`, entsteht es; ist es kein Array, bleibt alles unverändert.
 *
 * @param list<array{id: int, name: string}> $accounts
 * @return list<array{id: string, name: string, userId: int}> die angelegten Personen
 */
function session_data_add_member_persons(stdClass $data, array $accounts): array
{
    if (!property_exists($data, 'persons') || $data->persons === null) {
        $data->persons = [];
    }
    if (!is_array($data->persons)) {
        return [];
    }
    $linked = [];
    foreach ($data->persons as $person) {
        $account = field_person_account($person);
        if ($account !== null) {
            $linked[$account] = true;
        }
    }
    $taken = null;
    $added = [];
    foreach ($accounts as $account) {
        $userId = (int) $account['id'];
        if ($userId < 1 || isset($linked[$userId])) {
            continue;
        }
        $taken ??= session_person_ids_taken($data);
        $id = person_new_id($taken);
        $taken[$id] = true;
        $linked[$userId] = true;
        $name = person_name_from_account((string) $account['name']);
        $data->persons = array_values($data->persons);
        $data->persons[] = (object) ['id' => $id, 'name' => $name, 'color' => avatar_color($userId), 'userId' => $userId];
        $added[] = ['id' => $id, 'name' => $name, 'userId' => $userId];
    }
    return $added;
}

/**
 * Entfernt (an Ort und Stelle) die mit einem Konto aus $userIds verknüpften
 * Personen, die nirgends erwähnt sind (session_person_ids_referenced()) und
 * in keinem Team sind. Die übrigen Personen behalten ihre Reihenfolge.
 *
 * @param list<int> $userIds
 * @return list<array{id: string, name: string, userId: int}> die entfernten Personen
 */
function session_data_prune_member_persons(stdClass $data, array $userIds): array
{
    if ($userIds === [] || !is_array($data->persons ?? null)) {
        return [];
    }
    $lost = array_fill_keys($userIds, true);
    $referenced = null;
    $kept = [];
    $removed = [];
    foreach ($data->persons as $person) {
        $account = field_person_account($person);
        if ($account !== null && isset($lost[$account]) && is_string($person->id ?? null) && person_without_team($person)) {
            $referenced ??= session_person_ids_referenced($data);
            if (!isset($referenced[$person->id])) {
                $removed[] = ['id' => $person->id, 'name' => is_string($person->name ?? null) ? $person->name : '', 'userId' => $account];
                continue;
            }
        }
        $kept[] = $person;
    }
    if ($removed !== []) {
        $data->persons = $kept;
    }
    return $removed;
}

/**
 * Ersetzt in einer Liste von Personen-IDs die IDs aus $from durch $to, ohne
 * Doppelte (das erste Vorkommen bleibt). null = nichts zu ändern.
 *
 * @param array<string,true> $from
 * @return list<mixed>|null
 */
function person_ids_remapped(mixed $list, array $from, string $to): ?array
{
    if (!is_array($list) || !array_is_list($list)) {
        return null;
    }
    $hit = false;
    foreach ($list as $id) {
        if (is_string($id) && isset($from[$id])) {
            $hit = true;
            break;
        }
    }
    if (!$hit) {
        return null;
    }
    $out = [];
    $seen = [];
    foreach ($list as $id) {
        if (is_string($id)) {
            if (isset($from[$id])) {
                $id = $to;
            }
            if (isset($seen[$id])) {
                continue;
            }
            $seen[$id] = true;
        }
        $out[] = $id;
    }
    return $out;
}

/**
 * „Person P steht für Konto U“ (R5, an Ort und Stelle): P bekommt userId U;
 * alle anderen mit U verknüpften Personen (A) gehen in P auf – ihre
 * Zuordnungen (personIds, lanePersons aller Tage und Ebenen) und Freigaben
 * (wohlgeformtes visibleTo.personIds) zeigen danach auf P, ohne Doppelte (das
 * erste Vorkommen bleibt), A fällt weg. P behält ID, Platz, Farbe, Team und
 * Namen; mit $useAccountName bekommt P den Kontonamen. Hat P kein Team, nimmt
 * es das erste Team aus A. Ist P schon mit U verknüpft und gibt es kein A,
 * ändert sich nichts (changed false).
 *
 * @return array{personId: string, name: string, absorbed: list<array{id: string, name: string}>, linked: bool,
 *               renamed: ?array{from: string, to: string}, team: ?array{from: ?string, to: string}, changed: bool}
 * @throws PersonLinkError unknown_person | linked_elsewhere | malformed_persons
 */
function session_data_link_person(stdClass $data, string $personId, int $userId, string $accountName, bool $useAccountName): array
{
    if (property_exists($data, 'persons') && $data->persons !== null && !is_array($data->persons)) {
        throw new PersonLinkError('malformed_persons');
    }
    $persons = is_array($data->persons ?? null) ? array_values($data->persons) : [];
    $survivor = null;
    foreach ($persons as $person) {
        if ($person instanceof stdClass && ($person->id ?? null) === $personId) {
            $survivor = $person;
            break;
        }
    }
    if ($survivor === null) {
        throw new PersonLinkError('unknown_person');
    }
    $current = field_person_account($survivor);
    if ($current !== null && $current !== $userId) {
        throw new PersonLinkError('linked_elsewhere');
    }
    if ($current === null && property_exists($survivor, 'userId')) {
        // Ein ungültiger Wert (z. B. 0 oder Text) zählt wie keiner und wird ersetzt.
        unset($survivor->userId);
    }
    $absorbed = [];
    $absorbedIds = [];
    $kept = [];
    foreach ($persons as $person) {
        if ($person !== $survivor && field_person_account($person) === $userId) {
            $id = is_string($person->id ?? null) ? $person->id : null;
            $absorbed[] = ['id' => (string) ($id ?? ''), 'name' => is_string($person->name ?? null) ? $person->name : '', 'person' => $person];
            if ($id !== null && $id !== $personId) {
                $absorbedIds[$id] = true;
            }
            continue;
        }
        $kept[] = $person;
    }
    $linked = $current === null;
    $renamed = null;
    $team = null;
    if ($useAccountName) {
        $name = person_name_from_account($accountName);
        $old = is_string($survivor->name ?? null) ? $survivor->name : '';
        if ($name !== '' && $name !== $old) {
            $survivor->name = $name;
            $renamed = ['from' => $old, 'to' => $name];
        }
    }
    if (person_without_team($survivor)) {
        foreach ($absorbed as $entry) {
            $teamId = $entry['person']->teamId ?? null;
            if (is_string($teamId) && $teamId !== '') {
                $team = ['from' => null, 'to' => $teamId];
                $survivor->teamId = $teamId;
                break;
            }
        }
    }
    if ($linked) {
        $survivor->userId = $userId;
    }
    if ($absorbed !== []) {
        $data->persons = $kept;
    }
    if ($absorbedIds !== []) {
        field_visibility_walk_items($data, static function (stdClass $item) use ($absorbedIds, $personId): void {
            $ids = person_ids_remapped($item->personIds ?? null, $absorbedIds, $personId);
            if ($ids !== null) {
                $item->personIds = $ids;
            }
            $lanes = $item->lanePersons ?? null;
            if ($lanes instanceof stdClass) {
                foreach (get_object_vars($lanes) as $lane => $list) {
                    $ids = person_ids_remapped($list, $absorbedIds, $personId);
                    if ($ids !== null) {
                        $lanes->{$lane} = $ids;
                    }
                }
            } elseif (is_array($lanes)) {
                foreach ($lanes as $lane => $list) {
                    $ids = person_ids_remapped($list, $absorbedIds, $personId);
                    if ($ids !== null) {
                        $lanes[$lane] = $ids;
                    }
                }
                $item->lanePersons = $lanes;
            }
        });
        foreach (is_array($data->fields ?? null) ? $data->fields : [] as $field) {
            // Fehlerhaftes visibleTo bleibt unangetastet (sieht ohnehin niemand außer der Eigentümer*in).
            if ($field instanceof stdClass && property_exists($field, 'visibleTo') && field_visibility_lists($field->visibleTo) !== null) {
                $ids = person_ids_remapped($field->visibleTo->personIds ?? null, $absorbedIds, $personId);
                if ($ids !== null) {
                    $field->visibleTo->personIds = $ids;
                }
            }
        }
    }
    return [
        'personId' => $personId,
        'name' => is_string($survivor->name ?? null) ? $survivor->name : '',
        'absorbed' => array_map(static fn (array $e): array => ['id' => $e['id'], 'name' => $e['name']], $absorbed),
        'linked' => $linked,
        'renamed' => $renamed,
        'team' => $team,
        'changed' => $linked || $absorbed !== [] || $renamed !== null || $team !== null,
    ];
}

/**
 * Wer welches eingeschränkte Feld lesen kann (ohne die Eigentümer*in), je
 * Position in `fields`: Liste sortierter Konto-IDs.
 *
 * @return array<int,list<int>>
 */
function session_restricted_field_readers(stdClass $data, int $ownerId): array
{
    $out = [];
    $audiences = null;
    foreach (is_array($data->fields ?? null) ? array_values($data->fields) : [] as $index => $field) {
        if (!$field instanceof stdClass || !property_exists($field, 'visibleTo')) {
            continue;
        }
        $audiences ??= field_account_audiences($data);
        $accounts = array_keys(field_reader_accounts($audiences, $field, $ownerId));
        sort($accounts);
        $out[$index] = $accounts;
    }
    return $out;
}

/**
 * Aktive Konten mit Zugriff auf eine Session (wie session_members_out()):
 * Konto-ID → Name.
 *
 * @return array<int,string>
 */
function session_access_accounts(string $sessionId, int $ownerId): array
{
    $out = [];
    $owner = q_one('SELECT id, name FROM users WHERE id = ? AND is_active = 1', [$ownerId]);
    if ($owner !== null) {
        $out[(int) $owner['id']] = (string) $owner['name'];
    }
    foreach (q_all('SELECT u.id, u.name FROM session_shares sh JOIN users u ON u.id = sh.user_id
                    WHERE sh.session_id = ? AND u.is_active = 1', [$sessionId]) as $row) {
        $out[(int) $row['id']] = (string) $row['name'];
    }
    return $out;
}

/**
 * Protokoll-Records der automatischen Änderungen (person.added / person.removed mit auto).
 *
 * @param list<array{id: string, name: string}> $added
 * @param list<array{id: string, name: string}> $removed
 * @return list<array<string,mixed>>
 */
function member_person_records(array $added, array $removed): array
{
    $records = [];
    foreach ($removed as $person) {
        $records[] = ['type' => 'person.removed', 'name' => history_clip($person['name']) ?? '', 'auto' => true, '_id' => $person['id']];
    }
    foreach ($added as $person) {
        $records[] = ['type' => 'person.added', 'name' => history_clip($person['name']) ?? '', 'auto' => true, '_id' => $person['id']];
    }
    return $records;
}

/**
 * Gleicht `persons` nach einem Zugriffs-Ereignis ab, in der offenen
 * Transaktion des Aufrufers (sperrt die Session-Zeile; MySQL FOR UPDATE):
 *   - für jedes Konto aus $gained, das jetzt Zugriff hat, eine Person anlegen
 *     (falls noch keine mit ihm verknüpft ist);
 *   - für jedes Konto aus $lost, das jetzt keinen Zugriff (mehr) hat, die mit
 *     ihm verknüpften Personen entfernen, die nirgends erwähnt und in keinem
 *     Team sind.
 * Schreibt nur bei einer Änderung: nur `persons`, version + 1, commit_id NULL
 * (updated_at/updated_by bleiben), Verlauf über history_after_write() ohne
 * eigenen Protokolleintrag. Liefert die Records für den Protokolleintrag des
 * Aufrufers (member_person_records()). Best effort: Unlesbare Daten, ein
 * fehlerhaftes `persons` oder Daten über SP_SESSION_DATA_MAX ändern nichts
 * (error_log) – ein Zugriffs-Ereignis scheitert nie an den Plandaten.
 *
 * @param list<int> $gained
 * @param list<int> $lost
 * @return list<array<string,mixed>>
 */
function member_persons_sync(string $sessionId, SpActor $actor, array $gained, array $lost): array
{
    if ($gained === [] && $lost === []) {
        return [];
    }
    $row = q_one('SELECT owner_id, data_json, version, title, item_count, total_duration, day_count, plan_date, updated_at,
                         auto_version_day
                  FROM sessions WHERE id = ?' . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$sessionId]);
    if ($row === null) {
        return [];
    }
    $access = session_access_accounts($sessionId, (int) $row['owner_id']);
    $ensure = [];
    foreach (array_unique($gained) as $userId) {
        if (isset($access[$userId])) {
            $ensure[] = ['id' => $userId, 'name' => $access[$userId]];
        }
    }
    $prune = array_values(array_filter(array_unique($lost), static fn (int $userId): bool => !isset($access[$userId])));
    if ($ensure === [] && $prune === []) {
        return [];
    }
    try {
        $data = json_decode_stored((string) $row['data_json']);
    } catch (JsonException $e) {
        error_log('[sessionplan] Mitwirkende: Daten der Session ' . $sessionId . ' unlesbar: ' . $e->getMessage());
        return [];
    }
    if (!$data instanceof stdClass) {
        error_log('[sessionplan] Mitwirkende: Daten der Session ' . $sessionId . ' sind kein Objekt.');
        return [];
    }
    // Im aktuellen Format schreiben (plan_upgrade.php); Lesewege stellen ohnehin um.
    plan_upgrade($data);
    $removed = session_data_prune_member_persons($data, $prune);
    $added = session_data_add_member_persons($data, $ensure);
    if ($added === [] && $removed === []) {
        if (property_exists($data, 'persons') && $data->persons !== null && !is_array($data->persons)) {
            error_log('[sessionplan] Mitwirkende: persons der Session ' . $sessionId . ' ist keine Liste.');
        }
        return [];
    }
    $json = json_encode_stored($data);
    unset($data);
    if (strlen($json) > SP_SESSION_DATA_MAX) {
        error_log('[sessionplan] Mitwirkende: Session ' . $sessionId . ' wäre größer als ' . SP_SESSION_DATA_MAX . ' Byte; nichts geändert.');
        return [];
    }
    $changed = q('UPDATE sessions SET data_json = ?, version = version + 1, commit_id = NULL WHERE id = ? AND version = ?',
        [$json, $sessionId, (int) $row['version']])->rowCount();
    if ($changed !== 1) {
        error_log('[sessionplan] Mitwirkende: Session ' . $sessionId . ' wurde gleichzeitig geändert; nichts geändert.');
        return [];
    }
    history_after_write($sessionId, $actor, $row, $json, now_iso(), ['activity' => false]);
    return member_person_records($added, $removed);
}

/**
 * Ein Konto hat (Reaktivieren, $gained) bzw. verliert (Deaktivieren, Löschen)
 * den Zugriff auf alle seine Sessions: je Session eine eigene Transaktion
 * mit member_persons_sync() und einem eigenen Protokolleintrag. Nach dem
 * Commit des Konto-Ereignisses aufrufen. $sessionIds: die betroffenen
 * Sessions (beim Löschen vorher ermitteln), sonst alle mit Zugriff. Fehler
 * einer Session werden protokolliert und halten die übrigen nicht auf.
 *
 * @param list<string>|null $sessionIds
 */
function member_persons_account_changed(int $userId, SpActor $actor, bool $gained, ?array $sessionIds = null): void
{
    $sessionIds ??= member_persons_account_sessions($userId);
    foreach ($sessionIds as $sessionId) {
        try {
            db_retry_on_deadlock(static fn () => db_tx(static function () use ($sessionId, $actor, $userId, $gained): void {
                $records = member_persons_sync($sessionId, $actor, $gained ? [$userId] : [], $gained ? [] : [$userId]);
                if ($records !== []) {
                    activity_record($sessionId, $actor, 'share', $records, null, false);
                }
            }));
        } catch (Throwable $e) {
            error_log('[sessionplan] Mitwirkende: Abgleich der Session ' . $sessionId . ' für Konto ' . $userId
                . ' fehlgeschlagen: ' . $e->getMessage());
        }
    }
}

/**
 * Sessions, auf die ein Konto Zugriff hat (eigene und freigegebene).
 *
 * @return list<string>
 */
function member_persons_account_sessions(int $userId): array
{
    $ids = [];
    foreach (q_all('SELECT id FROM sessions WHERE owner_id = ?', [$userId]) as $row) {
        $ids[(string) $row['id']] = true;
    }
    foreach (q_all('SELECT session_id FROM session_shares WHERE user_id = ?', [$userId]) as $row) {
        $ids[(string) $row['session_id']] = true;
    }
    $ids = array_keys($ids);
    sort($ids, SORT_STRING);
    return array_map('strval', $ids);
}

/**
 * Neue Session (REST, Duplizieren, MCP): die Eigentümer*in steht von Anfang
 * an bei den Mitwirkenden (am Ende von `persons`, falls noch keine Person mit
 * ihrem Konto verknüpft ist); nicht eingeplante Personen anderer Konten fallen
 * weg (session_data_without_foreign_member_persons()). An Ort und Stelle, vor
 * dem Kodieren aufrufen. true = Person angehängt.
 */
function session_data_with_owner_person(mixed $data, int $userId, string $name): bool
{
    if (!$data instanceof stdClass) {
        return false;
    }
    session_data_without_foreign_member_persons($data, $userId);
    return session_data_add_member_persons($data, [['id' => $userId, 'name' => $name]]) !== [];
}

/**
 * Neue Session (Anlegen mit Daten, Duplizieren, MCP, Vorlagen): Nur die
 * Eigentümer*in hat Zugriff. Personen anderer Konten, die nirgends erwähnt
 * und in keinem Team sind, fallen weg – wie beim Verlust des Zugriffs
 * (session_data_prune_member_persons()); eingeplante bleiben und erscheinen
 * als inaktiv. An Ort und Stelle.
 */
function session_data_without_foreign_member_persons(stdClass $data, int $ownerId): void
{
    if (!is_array($data->persons ?? null)) {
        return;
    }
    $others = [];
    foreach ($data->persons as $person) {
        $account = field_person_account($person);
        if ($account !== null && $account !== $ownerId) {
            $others[$account] = true;
        }
    }
    session_data_prune_member_persons($data, array_keys($others));
}

/**
 * Öffentliche Ansichten: Personen mit Konto, die kein Eintrag nennt
 * (personIds, lanePersons) und die in keinem Team sind, fallen weg – sonst
 * stünde jedes Konto mit Zugriff mit Namen im öffentlichen Link. An Ort und Stelle.
 */
function session_data_without_unassigned_accounts(mixed $data): mixed
{
    if (!$data instanceof stdClass || !is_array($data->persons ?? null)) {
        return $data;
    }
    $assigned = [];
    $addAll = static function (mixed $list) use (&$assigned): void {
        foreach (is_array($list) ? $list : [] as $id) {
            if (is_string($id)) {
                $assigned[$id] = true;
            }
        }
    };
    field_visibility_walk_items($data, static function (stdClass $item) use ($addAll): void {
        $addAll($item->personIds ?? null);
        $lanes = $item->lanePersons ?? null;
        foreach (is_array($lanes) ? $lanes : ($lanes instanceof stdClass ? get_object_vars($lanes) : []) as $list) {
            $addAll($list);
        }
    });
    $kept = [];
    $dropped = false;
    foreach ($data->persons as $person) {
        if ($person instanceof stdClass && field_person_account($person) !== null && person_without_team($person)
            && !(is_string($person->id ?? null) && isset($assigned[$person->id]))) {
            $dropped = true;
            continue;
        }
        $kept[] = $person;
    }
    if ($dropped) {
        $data->persons = $kept;
    }
    return $data;
}
