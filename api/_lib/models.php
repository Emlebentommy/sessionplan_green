<?php
/**
 * Datenzugriff und JSON-Darstellung von Personen und Sessions sowie die
 * zentrale Berechtigungsprüfung für Sessions.
 */

declare(strict_types=1);

const SP_DEFAULT_SESSION_TITLE = 'Neue Session';
const SP_SESSION_TITLE_MAX = 500;
const SP_SESSION_DATA_MAX = 2 * 1024 * 1024;
const SP_PERMISSION_RANK = ['none' => 0, 'view' => 1, 'edit' => 2, 'owner' => 3];

/**
 * Standardkategorien neuer Sessions (gespeicherte Namen deutsch, ohne Emoji).
 * Muss mit DEFAULT_BLOCK_TYPES in src/types/workshop.ts übereinstimmen (gleiche
 * IDs, Namen, Farben und Reihenfolge); dokumentiert in docs/API.md.
 */
const SP_DEFAULT_BLOCK_TYPES = [
    ['id' => 'motion', 'name' => 'Antrag', 'color' => '#3B82F6'],
    ['id' => 'election', 'name' => 'Wahl', 'color' => '#C026D3'],
    ['id' => 'vote', 'name' => 'Abstimmung', 'color' => '#059669'],
    ['id' => 'introduction', 'name' => 'Einbringung', 'color' => '#0891B2'],
    ['id' => 'counter-speech', 'name' => 'Gegenrede', 'color' => '#E11D48'],
    ['id' => 'break', 'name' => 'Pause', 'color' => '#6B7280'],
    ['id' => 'staging', 'name' => 'Inszenierung', 'color' => '#D97706'],
    ['id' => 'instruction', 'name' => 'Anweisung', 'color' => '#C2410C'],
];

/**
 * Das eigene Textfeld, mit dem jede NEUE Session beginnt (Welle 6), und die
 * Notizenbreite dazu: „Notizen“ und „Regie“ je halbe Breite. Muss
 * DEFAULT_TEXT_FIELD / DEFAULT_BUILTIN_FIELDS in src/types/workshop.ts
 * entsprechen (der Client nimmt den Namen in der Oberflächensprache, der
 * Server immer den deutschen). Nie Teil der Datenformat-Umstellung
 * (plan_upgrade.php): Bestehende Sessions bekommen es nicht.
 */
const SP_DEFAULT_TEXT_FIELD = ['id' => 'text-field', 'name' => 'Regie', 'type' => 'longtext', 'width' => 'half'];
const SP_DEFAULT_BUILTIN_FIELDS = ['notes' => ['width' => 'half']];

// ── Personen ─────────────────────────────────────────────────────────────────

/** @return array<string,mixed>|null */
function find_user(int $id): ?array
{
    return q_one('SELECT * FROM users WHERE id = ?', [$id]);
}

/** @return array<string,mixed>|null */
function find_user_by_email(string $email): ?array
{
    return q_one('SELECT * FROM users WHERE email = ?', [$email]);
}

function users_exist(): bool
{
    return q_val('SELECT id FROM users LIMIT 1') !== null;
}

function email_taken(string $email, ?int $exceptUserId = null): bool
{
    if ($exceptUserId === null) {
        return q_val('SELECT id FROM users WHERE email = ?', [$email]) !== null;
    }
    return q_val('SELECT id FROM users WHERE email = ? AND id <> ?', [$email, $exceptUserId]) !== null;
}

/** Legt eine Person an und liefert die ID. */
function user_insert(string $name, string $email, string $password, string $role): int
{
    $now = now_iso();
    try {
        q('INSERT INTO users (email, name, password_hash, role, is_active, prefs_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, NULL, ?, ?)', [$email, $name, sp_password_hash($password), $role, $now, $now]);
    } catch (PDOException $e) {
        if (is_unique_violation($e)) {
            fail_validation(['email' => 'Diese E-Mail-Adresse ist bereits registriert.']);
        }
        throw $e;
    }
    return (int) db()->lastInsertId();
}

/**
 * @param array<string,mixed> $user
 * @return array<string,mixed>
 */
function user_out(array $user): array
{
    return [
        'id' => (int) $user['id'],
        'name' => (string) $user['name'],
        'email' => (string) $user['email'],
        'role' => (string) $user['role'],
        'isActive' => (bool) (int) $user['is_active'],
        'createdAt' => (string) $user['created_at'],
        'lastLoginAt' => $user['last_login_at'] !== null ? (string) $user['last_login_at'] : null,
        'avatarUrl' => avatar_url((int) $user['id'], $user['avatar_sha256'] ?? null),
    ];
}

/** @param array<string,mixed> $user */
function user_prefs_out(array $user): mixed
{
    return json_decode_stored($user['prefs_json'] ?? null);
}

function active_admin_count(): int
{
    return (int) q_val("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1");
}

// ── Sessions ─────────────────────────────────────────────────────────────────

function session_select_sql(bool $withData, string $extraColumns = ''): string
{
    return 'SELECT s.id, s.owner_id, s.title, s.version, s.item_count, s.total_duration, s.day_count,
                   s.plan_date, s.created_at, s.updated_at, s.updated_by, s.public_token, s.agenda_token, s.edit_token, s.commit_id,'
        . ($withData ? ' s.data_json, s.last_restore,' : '') . ($extraColumns !== '' ? ' ' . $extraColumns . ',' : '') . '
                   o.name AS owner_name, ub.name AS updated_by_name,
                   o.avatar_sha256 AS owner_avatar, ub.avatar_sha256 AS updated_by_avatar,
                   (SELECT COUNT(*) FROM session_shares c WHERE c.session_id = s.id) AS share_count
            FROM sessions s
            JOIN users o ON o.id = s.owner_id
            LEFT JOIN users ub ON ub.id = s.updated_by';
}

/**
 * Spalten my_favorite_at und my_archived_at (Favorit und Archiv der
 * aufrufenden Person, session_user_prefs) für session_select_sql(). Braucht
 * zwei Parameter: zweimal die ID der Person.
 */
function session_user_columns_sql(): string
{
    return '(SELECT up.favorite_at FROM session_user_prefs up WHERE up.session_id = s.id AND up.user_id = ?) AS my_favorite_at,
            (SELECT ua.archived_at FROM session_user_prefs ua WHERE ua.session_id = s.id AND ua.user_id = ?) AS my_archived_at';
}

/**
 * Mit $userId auch Favorit und Archiv dieser Person (für die Darstellung).
 *
 * @return array<string,mixed>|null
 */
function session_find(string $id, bool $withData = false, ?int $userId = null): ?array
{
    if ($userId === null) {
        return q_one(session_select_sql($withData) . ' WHERE s.id = ?', [$id]);
    }
    return q_one(session_select_sql($withData, session_user_columns_sql()) . ' WHERE s.id = ?', [$userId, $userId, $id]);
}

/**
 * Die einzige Stelle, die über Zugriff entscheidet: 'owner', 'edit', 'view'
 * oder 'none'. Admins haben keinen automatischen Zugriff.
 *
 * @param array<string,mixed> $session
 */
function session_permission(array $session, int $userId): string
{
    if ($userId <= 0) {
        return 'none';
    }
    if ((int) $session['owner_id'] === $userId) {
        return 'owner';
    }
    $permission = q_val('SELECT permission FROM session_shares WHERE session_id = ? AND user_id = ?', [$session['id'], $userId]);
    return in_array($permission, ['view', 'edit'], true) ? $permission : 'none';
}

/**
 * Lädt eine Session und prüft das Mindestrecht. Ungültige ID → 400, kein
 * Leserecht → 404, Leserecht aber zu wenig Rechte → 403.
 *
 * @return array{0: array<string,mixed>, 1: string}
 */
function session_require(Request $request, string $minimum, bool $withData = false): array
{
    $id = $request->params['id'] ?? '';
    if (!is_session_id($id)) {
        fail(400, 'bad_request', 'Ungültige Session-ID.');
    }
    $session = session_find($id, $withData, $request->userId());
    $permission = $session === null ? 'none' : session_permission($session, $request->userId());
    if ($session === null || $permission === 'none') {
        fail_not_found('Session nicht gefunden.');
    }
    if (SP_PERMISSION_RANK[$permission] < SP_PERMISSION_RANK[$minimum]) {
        fail_forbidden($minimum === 'owner'
            ? 'Das darf nur die Person, der die Session gehört.'
            : 'Du darfst diese Session nur ansehen.');
    }
    return [$session, $permission];
}

/**
 * @param array<string,mixed> $s
 * @return array<string,mixed>
 */
function session_summary_out(array $s, string $permission): array
{
    return [
        'id' => (string) $s['id'],
        'title' => (string) $s['title'],
        'permission' => $permission,
        'owner' => user_ref_out((int) $s['owner_id'], (string) $s['owner_name'], $s['owner_avatar'] ?? null),
        'createdAt' => (string) $s['created_at'],
        'updatedAt' => (string) $s['updated_at'],
        'updatedBy' => $s['updated_by'] !== null && $s['updated_by_name'] !== null
            ? user_ref_out((int) $s['updated_by'], (string) $s['updated_by_name'], $s['updated_by_avatar'] ?? null)
            : null,
        'version' => (int) $s['version'],
        'date' => $s['plan_date'] !== null ? (string) $s['plan_date'] : null,
        'itemCount' => (int) $s['item_count'],
        'totalDuration' => (int) $s['total_duration'],
        'dayCount' => $s['day_count'] !== null ? (int) $s['day_count'] : null,
        'isPublic' => $s['public_token'] !== null,
        'hasAgendaLink' => ($s['agenda_token'] ?? null) !== null,
        'hasEditLink' => $s['edit_token'] !== null,
        'shareCount' => (int) $s['share_count'],
        // Pro Person (session_user_prefs); ohne die Spalten: nicht markiert.
        'favorite' => ($s['my_favorite_at'] ?? null) !== null,
        'archivedAt' => isset($s['my_archived_at']) ? (string) $s['my_archived_at'] : null,
    ];
}

/**
 * Daten so, wie $userId sie lesen darf; hiddenFieldCount = Zahl der Felder,
 * die die Person nicht sieht (Eigentümer*in: 0).
 *
 * @param array<string,mixed> $s Zeile inkl. data_json
 * @return array<string,mixed>
 */
function session_detail_out(array $s, string $permission, int $userId): array
{
    $out = session_summary_out($s, $permission);
    // Eingeschränkte Felder nur für die Eigentümer*in und ihr Publikum (field_visibility.php).
    $hiddenFieldCount = 0;
    $hiddenAudiences = [];
    $out['data'] = session_data_for_reader((string) $s['data_json'], $permission, $userId, (int) $s['owner_id'],
        $hiddenFieldCount, $hiddenAudiences);
    $out['hiddenFieldCount'] = $hiddenFieldCount;
    // Wer bearbeiten darf, bekommt das Publikum der unsichtbaren Felder (nur IDs von Personen und
    // Teams, die ohnehin in den Daten stehen): So warnt der Planer vor Änderungen, die der Server
    // mit 403 visibility_owner_only ablehnen würde, und wehrt solches Rückgängig ab. Dasselbe ließe
    // sich mit abgelehnten Speicherversuchen erfragen; Name, Typ und Werte bleiben verborgen.
    $out['hiddenFieldAudiences'] = $permission === 'edit' ? $hiddenAudiences : [];
    $out['commitId'] = $s['commit_id'] !== null ? (string) $s['commit_id'] : null;
    $out['publicToken'] = $permission === 'owner' ? $s['public_token'] : null;
    $out['agendaToken'] = $permission === 'owner' ? ($s['agenda_token'] ?? null) : null;
    $out['editToken'] = $permission === 'owner' ? $s['edit_token'] : null;
    $out['live'] = live_envelope((string) $s['id']);
    // Letzte Wiederherstellung einer Version (history.php): nur für edit/owner,
    // damit offene Planer sie erkennen; Lesende bekommen null.
    $out['lastRestore'] = $permission === 'edit' || $permission === 'owner'
        ? session_last_restore_out(isset($s['last_restore']) ? (string) $s['last_restore'] : null, (string) $s['id'], $userId)
        : null;
    $out['serverTime'] = now_iso_ms();
    return $out;
}

/** Lädt die Session neu und liefert die Detail-Darstellung für $userId. */
function session_detail_for(string $id, int $userId): ?array
{
    $session = session_find($id, true, $userId);
    if ($session === null) {
        return null;
    }
    $permission = session_permission($session, $userId);
    return $permission === 'none' ? null : session_detail_out($session, $permission, $userId);
}

// ── Favoriten und Archiv (pro Person) ────────────────────────────────────────

/**
 * Setzt Favorit und/oder Archiv einer Person für eine Session (null = nicht
 * ändern). Eine schon gesetzte Markierung behält ihren Zeitpunkt; sind
 * beide aus, verschwindet die Zeile. Ändert nie die Session selbst
 * (Version, updated_at, Live-Zustand). Zugriff prüft der Aufrufer.
 *
 * @return array{favorite: bool, archivedAt: ?string}
 */
function session_user_prefs_set(string $sessionId, int $userId, ?bool $favorite, ?bool $archived, string $now): array
{
    return db_retry_on_deadlock(static fn (): array => db_tx(static function () use ($sessionId, $userId, $favorite, $archived, $now): array {
        $row = q_one('SELECT favorite_at, archived_at FROM session_user_prefs WHERE session_id = ? AND user_id = ?'
            . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$sessionId, $userId]);
        $favoriteAt = $row['favorite_at'] ?? null;
        $archivedAt = $row['archived_at'] ?? null;
        if ($favorite !== null) {
            $favoriteAt = $favorite ? ($favoriteAt ?? $now) : null;
        }
        if ($archived !== null) {
            $archivedAt = $archived ? ($archivedAt ?? $now) : null;
        }
        if ($favoriteAt === null && $archivedAt === null) {
            q('DELETE FROM session_user_prefs WHERE session_id = ? AND user_id = ?', [$sessionId, $userId]);
        } else {
            db_upsert('session_user_prefs', ['session_id', 'user_id'], [
                'session_id' => $sessionId,
                'user_id' => $userId,
                'favorite_at' => $favoriteAt,
                'archived_at' => $archivedAt,
                'updated_at' => $now,
            ], ['favorite_at', 'archived_at', 'updated_at']);
        }
        return ['favorite' => $favoriteAt !== null, 'archivedAt' => $archivedAt !== null ? (string) $archivedAt : null];
    }));
}

/** Wer den Zugriff verliert (Freigabe entfernt, selbst verlassen), verliert auch die Markierungen. */
function session_user_prefs_forget(string $sessionId, int $userId): void
{
    q('DELETE FROM session_user_prefs WHERE session_id = ? AND user_id = ?', [$sessionId, $userId]);
}

function new_session_id(): string
{
    for ($i = 0; $i < 10; $i++) {
        $id = random_base62(12);
        if (q_val('SELECT id FROM sessions WHERE id = ?', [$id]) === null) {
            return $id;
        }
    }
    throw new RuntimeException('Konnte keine freie Session-ID erzeugen.');
}

function empty_session_data(): stdClass
{
    $workshop = new stdClass();
    $workshop->title = SP_DEFAULT_SESSION_TITLE;
    $workshop->description = '';
    $workshop->date = null;
    $workshop->startTime = null;
    $workshop->lastModified = now_iso();

    $data = new stdClass();
    $data->version = '1.0';
    $data->workshop = $workshop;
    $data->blockTypes = array_map(static fn (array $type): stdClass => (object) $type, SP_DEFAULT_BLOCK_TYPES);
    $data->persons = [];
    $data->items = [];
    return $data;
}

/** Die Standardfelder neuer Sessions an $data setzen (Feld „Regie“, Notizen halbe Breite). */
function session_data_with_default_fields(stdClass $data): stdClass
{
    $data->fields = [(object) SP_DEFAULT_TEXT_FIELD];
    $data->builtinFields = json_decode(json_encode(SP_DEFAULT_BUILTIN_FIELDS, SP_JSON_FLAGS), false, 8, JSON_THROW_ON_ERROR);
    return $data;
}

/**
 * Eine neue, leere Session, wie „Neue Session“ sie anlegt (REST POST ohne
 * data): der leere Plan plus die Standardfelder. empty_session_data() bleibt
 * ohne sie (Ersatz für unlesbare Daten beim Umbenennen und Duplizieren).
 */
function new_session_data(): stdClass
{
    return session_data_with_default_fields(empty_session_data());
}

/**
 * Prüft `data` (Objekt mit Array items, ≤ 2 MB) und liefert das kodierte JSON.
 *
 * @param array<string,string> $errors
 */
function session_data_json(mixed $data, array &$errors): ?string
{
    if (!$data instanceof stdClass || !is_array($data->items ?? null) || !array_is_list($data->items)) {
        $errors['data'] = 'data muss ein Objekt mit einem Array items sein.';
        return null;
    }
    $json = json_encode_input($data);
    if (strlen($json) > SP_SESSION_DATA_MAX) {
        throw payload_too_large(SP_SESSION_DATA_MAX);
    }
    return $json;
}

/**
 * Ruft $fn($item, $fieldId, $value) für jeden Text in fieldValues auf, der
 * länger als SP_MAX_LONGTEXT_LENGTH Zeichen ist (alle Tage, alle Ebenen).
 *
 * @param callable(stdClass, string, string):void $fn
 */
function session_long_texts_walk(stdClass $data, callable $fn): void
{
    field_visibility_walk_items($data, static function (stdClass $item) use ($fn): void {
        $values = ($item->fieldValues ?? null) instanceof stdClass ? $item->fieldValues : null;
        if ($values === null) {
            return;
        }
        foreach (get_object_vars($values) as $key => $value) {
            if (is_string($value) && strlen($value) > SP_MAX_LONGTEXT_LENGTH && mb_strlen($value) > SP_MAX_LONGTEXT_LENGTH) {
                $fn($item, (string) $key, $value);
            }
        }
    });
}

/**
 * Zu lange Texte, die gespeichert sein dürfen: "Eintrags-ID\0Feld-ID" → Text
 * (z. B. aus der Umstellung alter Material-Werte; Einträge ohne ID zählen nicht).
 *
 * @return array<string,string>
 */
function session_long_texts(stdClass $data): array
{
    $out = [];
    session_long_texts_walk($data, static function (stdClass $item, string $key, string $value) use (&$out): void {
        if (is_string($item->id ?? null)) {
            $out[$item->id . "\0" . $key] ??= $value;
        }
    });
    return $out;
}

/**
 * Neue oder geänderte Texte in fieldValues dürfen höchstens
 * SP_MAX_LONGTEXT_LENGTH Zeichen lang sein (wie Schema und MCP); ein
 * gespeicherter, unveränderter Wert (gleicher Eintrag, gleiches Feld, gleicher
 * Text) bleibt erlaubt. Sonst 422 (reason text_too_long).
 */
function session_long_texts_check(stdClass $data, ?stdClass $stored): void
{
    $allowed = null;
    session_long_texts_walk($data, static function (stdClass $item, string $key, string $value) use (&$allowed, $stored): void {
        $allowed ??= $stored !== null ? session_long_texts($stored) : [];
        if (is_string($item->id ?? null) && ($allowed[$item->id . "\0" . $key] ?? null) === $value) {
            return;
        }
        $message = 'Ein Text darf höchstens ' . number_format(SP_MAX_LONGTEXT_LENGTH, 0, ',', '.') . ' Zeichen lang sein.';
        fail(422, 'validation', $message, ['data' => $message], ['reason' => 'text_too_long']);
    });
}

/**
 * Höchstens SP_MAX_PLAN_FIELDS eigene Felder (REST, auch für die
 * Eigentümer*in). Mehr nur, wenn es gespeichert schon mehr waren
 * ($storedCount; dann nicht noch mehr). Sonst 422 (reason field_limit).
 */
function session_field_limit_check(mixed $data, int $storedCount = 0): void
{
    $count = $data instanceof stdClass && is_array($data->fields ?? null) ? count($data->fields) : 0;
    if ($count > SP_MAX_PLAN_FIELDS && $count > $storedCount) {
        $message = 'Eine Session kann höchstens ' . SP_MAX_PLAN_FIELDS . ' eigene Felder haben.';
        fail(422, 'validation', $message, ['fields' => $message], ['reason' => 'field_limit']);
    }
}

/**
 * Titel und Datum aus data.workshop.
 *
 * @return array{title: string, date: ?string}
 */
function session_meta_from_data(stdClass $data): array
{
    $workshop = $data->workshop ?? null;
    $title = '';
    $date = null;
    if ($workshop instanceof stdClass) {
        if (is_string($workshop->title ?? null)) {
            $title = str_clip(trim($workshop->title), SP_SESSION_TITLE_MAX);
        }
        $rawDate = $workshop->date ?? null;
        if (is_string($rawDate) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $rawDate, $m)
            && checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
            $date = $rawDate;
        }
    }
    return ['title' => $title === '' ? SP_DEFAULT_SESSION_TITLE : $title, 'date' => $date];
}

/**
 * Statistik aus `stats` oder – falls nicht angegeben – grob aus den Daten.
 *
 * @param array<string,string> $errors
 * @return array{itemCount: int, totalDuration: int, dayCount: ?int}
 */
function session_stats(mixed $stats, stdClass $data, array &$errors): array
{
    if ($stats === null) {
        return session_stats_from_data($data);
    }
    $fallback = ['itemCount' => 0, 'totalDuration' => 0, 'dayCount' => null];
    if (!$stats instanceof stdClass) {
        $errors['stats'] = 'stats muss ein Objekt sein.';
        return $fallback;
    }
    $itemCount = as_int_in_range($stats->itemCount ?? null, 0, 1_000_000);
    $totalDuration = as_int_in_range($stats->totalDuration ?? null, 0, 1_000_000);
    $rawDayCount = $stats->dayCount ?? null;
    $dayCount = $rawDayCount === null ? null : as_int_in_range($rawDayCount, 2, 1_000_000);
    if ($itemCount === null || $totalDuration === null || ($rawDayCount !== null && $dayCount === null)) {
        $errors['stats'] = 'stats: itemCount und totalDuration müssen ganze Zahlen von 0 bis 1 000 000 sein, dayCount null oder ≥ 2.';
        return $fallback;
    }
    return ['itemCount' => $itemCount, 'totalDuration' => $totalDuration, 'dayCount' => $dayCount];
}

/** @return array{itemCount: int, totalDuration: int, dayCount: ?int} */
function session_stats_from_data(stdClass $data): array
{
    $lists = [is_array($data->items ?? null) ? $data->items : []];
    $days = is_array($data->days ?? null) ? $data->days : [];
    foreach (array_slice($days, 1) as $day) {
        if ($day instanceof stdClass && is_array($day->items ?? null)) {
            $lists[] = $day->items;
        }
    }
    $count = 0;
    $duration = 0;
    foreach ($lists as $items) {
        foreach ($items as $item) {
            if (!$item instanceof stdClass) {
                continue;
            }
            $count++;
            $d = $item->duration ?? 0;
            if ((is_int($d) || is_float($d)) && $d > 0) {
                $duration += (int) $d;
            }
        }
    }
    return [
        'itemCount' => min($count, 1_000_000),
        'totalDuration' => min($duration, 1_000_000),
        'dayCount' => count($days) >= 2 ? min(count($days), 1_000_000) : null,
    ];
}
