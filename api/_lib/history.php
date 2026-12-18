<?php
/**
 * Verlauf je Session: Aktivitätsprotokoll und gespeicherte Versionen.
 *
 * - Wer handelt: SpActor (Person, Weg web/mcp/system, App bei MCP). Bestimmt
 *   der Server aus Cookie bzw. Token, nie aus dem Body.
 * - Jede Änderung der Plandaten (REST-PUT, PATCH-Umbenennen, MCP
 *   update_session/rename_session, Bearbeiten-Link = normale PUTs) ruft im
 *   gemeinsamen Schreibkern (session_store_versioned(), session_rename(),
 *   handlers/sessions.php) history_after_write() auf – in derselben
 *   Transaktion wie das Speichern: Vergleich alt/neu (history_diff.php),
 *   Zusammenfassen in den offenen Eintrag der Person, die tägliche
 *   automatische Version und (MCP) die Version „Vor KI-Änderung“.
 * - Versionen sind volle Stände (gzdeflate, BLOB), nie Deltas. Anhänge, die
 *   eine Version erwähnt, hält session_version_attachments fest: GC und
 *   sofortiges Löschen lassen sie liegen, solange es die Version gibt.
 * - Feldsichtbarkeit (field_visibility.php) gilt überall: Wer nicht
 *   Eigentümer*in ist, sieht in Versionen, Vergleichen und im Protokoll
 *   keine Felder, die er/sie damals ODER heute nicht sehen kann
 *   (history_hidden_field_ids()); Wiederherstellen führt solche Felder wie
 *   ein normales Speichern wieder ein und lehnt Ausweitungen mit 403 ab.
 * - Aufräumen ohne Cron: history_cleanup_opportunistic() nach Schreibzugriffen
 *   (wie attachments_gc_opportunistic()) und `php api/cli.php history-cleanup`.
 */

declare(strict_types=1);

/** Höchstzahl Versionen je Session (automatische werden zuerst verdrängt). */
const SP_VERSIONS_MAX_PER_SESSION = 200;
/** Höchstzahl festgehaltener (manueller) Versionen je Session. */
const SP_VERSIONS_MAX_MANUAL = 50;
/** Automatische Versionen (auto, before_ai) älter als so viele Tage: höchstens eine je ISO-Woche. */
const SP_VERSIONS_THIN_AFTER_DAYS = 90;
/** Höchstzahl Einträge im Aktivitätsprotokoll je Session (die ältesten der Person mit den meisten fallen weg). */
const SP_ACTIVITY_MAX_PER_SESSION = 5000;
/**
 * Neue Einträge je Person und Session in einer Stunde. Darüber kommen weitere
 * Änderungen unverrechnet in ihren neuesten Eintrag derselben Art (Schutz
 * davor, das Protokoll mit vielen kleinen Einträgen zu fluten).
 */
const HISTORY_ACTOR_ENTRIES_PER_HOUR = 60;
/** Zusammenfassen: letzte Änderung höchstens so lange her (Sekunden) … */
const HISTORY_MERGE_IDLE = 600;
/** … und der Eintrag höchstens so alt. */
const HISTORY_MERGE_SPAN = 3600;
/** Version „Vor KI-Änderung“: höchstens eine je App und Session in diesem Zeitraum. */
const HISTORY_BEFORE_AI_WINDOW = 3600;
/** Aufräumen nebenbei: etwa jeder so vielte Schreibzugriff. */
const HISTORY_CLEANUP_CHANCE = 50;
const HISTORY_CLEANUP_BATCH = 500;
/** Höchstgröße eines entpackten Stands (Daten sind ≤ 2 MB; Reserve). */
const HISTORY_INFLATE_MAX = 8 * 1024 * 1024;
/** Höchstzahl Änderungen in einem Vergleich (GET …/compare). */
const HISTORY_COMPARE_MAX = 200;

const SP_VERSION_KINDS = ['manual', 'auto', 'before_restore', 'before_ai'];
/** Arten, die beim Ausdünnen zählen (Entscheidung W5: auto und before_ai). */
const SP_VERSION_KINDS_THINNED = ['auto', 'before_ai'];

const SP_VERSION_NOT_FOUND = 'Version nicht gefunden.';
const SP_VERSION_LIMIT_MESSAGE = 'Diese Session hat bereits 50 festgehaltene Versionen. Lösche ältere, um eine neue festzuhalten.';

/** Wer eine Änderung macht. */
final class SpActor
{
    public function __construct(
        public readonly int $userId,
        /** 'web' | 'mcp' | 'system' */
        public readonly string $via,
        /** 'oauth' | 'pat' (nur MCP) */
        public readonly ?string $appKind = null,
        /** Name der App bzw. des Zugriffstokens zum Zeitpunkt (≤ 100 Zeichen) */
        public readonly ?string $appName = null,
        public readonly ?int $grantId = null,
    ) {
    }

    public static function web(int $userId): self
    {
        return new self($userId, 'web');
    }

    /** @param array{user: array<string,mixed>, grantId: int, kind?: string, name?: string} $auth aus mcp_token_validate() */
    public static function mcp(array $auth): self
    {
        $name = history_clip((string) ($auth['name'] ?? ''), 100) ?? '';
        return new self((int) $auth['user']['id'], 'mcp', ($auth['kind'] ?? '') === 'pat' ? 'pat' : 'oauth',
            $name === '' ? null : $name, (int) $auth['grantId']);
    }

    public static function system(int $userId): self
    {
        return new self($userId, 'system');
    }

    /** Schlüssel für Zusammenfassen und Filter: Person und App. */
    public function key(): string
    {
        return 'u:' . $this->userId . ($this->grantId !== null ? ':g:' . $this->grantId : '');
    }
}

/** Heutiges Datum in SP_TIMEZONE (YYYY-MM-DD). */
function history_today(?int $timestamp = null): string
{
    return (new DateTimeImmutable('@' . ($timestamp ?? time())))->setTimezone(new DateTimeZone(sp_timezone()))->format('Y-m-d');
}

/** Ob ein Stand überhaupt Einträge hat (alle Tage). */
function history_has_items(mixed $data): bool
{
    if (!$data instanceof stdClass) {
        return false;
    }
    if (is_array($data->items ?? null) && $data->items !== []) {
        return true;
    }
    foreach (is_array($data->days ?? null) ? $data->days : [] as $day) {
        if ($day instanceof stdClass && is_array($day->items ?? null) && $day->items !== []) {
            return true;
        }
    }
    return false;
}

// ── Nach jedem Speichern ─────────────────────────────────────────────────────

/**
 * Teil des Schreibkerns, nach dem erfolgreichen UPDATE in derselben
 * Transaktion: Version „Vor KI-Änderung“ (nur $options['beforeAi']), die
 * tägliche automatische Version des Stands VOR dieser Änderung und das
 * Aktivitätsprotokoll. Fehler der Datenbank lassen das Speichern scheitern
 * (alles oder nichts); ein Fehler im reinen Vergleich wird zur Sammeländerung.
 *
 * Optionen für Schreibwege des Servers selbst (member_persons.php):
 * 'activity' => false legt nur die Versionen an, ohne Protokolleintrag (der
 * Aufrufer nimmt die Änderungen in seinen Eintrag); 'records' ersetzt den
 * Vergleich durch diese Records; 'mergeable' => false legt dafür einen
 * eigenen, nie zusammengefassten Eintrag an.
 *
 * @param array<string,mixed> $stored gespeicherte Zeile vor dem Schreiben (session_prepare_write())
 * @param array{beforeAi?: bool, activity?: bool, records?: list<array<string,mixed>>, mergeable?: bool} $options
 */
function history_after_write(string $sessionId, SpActor $actor, array $stored, string $newJson, string $now, array $options = []): void
{
    $oldJson = (string) ($stored['data_json'] ?? '');
    if ($oldJson === $newJson) {
        return;
    }
    $old = json_decode_stored($oldJson);
    $new = json_decode_stored($newJson);
    if (!$old instanceof stdClass) {
        $old = new stdClass();
    }
    if (!$new instanceof stdClass) {
        return;
    }
    $oldHash = null;
    if (!empty($options['beforeAi']) && $actor->via === 'mcp' && !history_actor_active($sessionId, $actor, $now)) {
        $oldHash = history_content_hash($old);
        if (history_has_items($old) && history_latest_hash($sessionId) !== $oldHash) {
            version_insert($sessionId, 'before_ai', $oldJson, $oldHash, $stored, $actor, null, null, $now);
        }
    }
    $today = history_today(iso_to_ts($now));
    if (($stored['auto_version_day'] ?? null) !== $today) {
        q('UPDATE sessions SET auto_version_day = ? WHERE id = ?', [$today, $sessionId]);
        if (history_has_items($old)) {
            $oldHash ??= history_content_hash($old);
            if (history_latest_hash($sessionId) !== $oldHash) {
                version_insert($sessionId, 'auto', $oldJson, $oldHash, $stored, null, null, null, $now);
            }
        }
    }
    unset($oldJson);
    if (($options['activity'] ?? true) === false) {
        return;
    }
    if (isset($options['records'])) {
        activity_record($sessionId, $actor, 'edit', $options['records'], $now, $options['mergeable'] ?? true);
        return;
    }
    // Beide Seiten im aktuellen Format vergleichen (plan_upgrade.php): Sonst erschiene die
    // Datenformat-Umstellung eines alten Stands als Änderung der schreibenden Person.
    plan_upgrade($old);
    plan_upgrade($new);
    try {
        $records = history_diff($old, $new);
    } catch (PDOException $e) {
        throw $e;
    } catch (Throwable $e) {
        error_log('[sessionplan] Verlauf: Vergleich fehlgeschlagen: ' . $e->getMessage());
        $records = [history_bulk_record($old, $new)];
    }
    unset($old, $new);
    activity_record($sessionId, $actor, 'edit', $records, $now);
}

/** Ob die Person mit dieser App in den letzten 60 Minuten hier etwas getan hat. */
function history_actor_active(string $sessionId, SpActor $actor, string $now): bool
{
    return q_val('SELECT 1 FROM session_activity WHERE session_id = ? AND actor_key = ? AND updated_at >= ? LIMIT 1',
        [$sessionId, $actor->key(), now_iso(iso_to_ts($now) - HISTORY_BEFORE_AI_WINDOW)]) !== null;
}

/** Inhalts-Hash der neuesten Version der Session oder null. */
function history_latest_hash(string $sessionId): ?string
{
    $hash = q_val('SELECT data_hash FROM session_versions WHERE session_id = ? ORDER BY id DESC LIMIT 1', [$sessionId]);
    return is_string($hash) ? $hash : null;
}

// ── Aktivitätsprotokoll: schreiben ───────────────────────────────────────────

/**
 * Schreibt Änderungen ins Protokoll. Arten edit, share und live werden in den
 * offenen Eintrag derselben Person mit derselben App zusammengefasst (letzte
 * Änderung ≤ 10 min, Eintrag ≤ 60 min alt), auch wenn andere dazwischen
 * etwas geändert haben – außer an denselben Dingen: Eine Änderung schließt
 * offene Einträge anderer, die dasselbe betreffen (activity_close_overlapping()).
 * Ein Eintrag, dessen Änderungen sich aufheben, verschwindet. version und
 * session bekommen einen eigenen Eintrag (Umbenennen derselben Version kurz
 * hintereinander: einer, activity_merge_rename()). Wer in einer Stunde mehr als
 * HISTORY_ACTOR_ENTRIES_PER_HOUR Einträge angelegt hat, bekommt keine neuen
 * mehr (activity_append_overflow()). Läuft in einer Transaktion (verschachtelt
 * in der des Aufrufers).
 *
 * @param list<array<string,mixed>> $records
 */
function activity_record(string $sessionId, SpActor $actor, string $kind, array $records, ?string $now = null, bool $mergeable = true): void
{
    if ($records === []) {
        return;
    }
    $now ??= now_iso();
    db_tx(static function () use ($sessionId, $actor, $kind, $records, $now, $mergeable): void {
        if (db_driver() === 'mysql') {
            // Gleichzeitige Schreibende derselben Session fassen nicht parallel zusammen.
            q('SELECT id FROM sessions WHERE id = ? FOR UPDATE', [$sessionId]);
        }
        $incoming = $records;
        $canMerge = $mergeable && in_array($kind, ['edit', 'share', 'live'], true);
        $done = false;
        if ($canMerge) {
            $ts = iso_to_ts($now);
            $open = q_one('SELECT id, changes_json, created_at, updated_at FROM session_activity
                           WHERE session_id = ? AND actor_key = ? AND kind = ? AND mergeable = 1
                           ORDER BY id DESC LIMIT 1', [$sessionId, $actor->key(), $kind]);
            if ($open !== null && (string) $open['updated_at'] >= now_iso($ts - HISTORY_MERGE_IDLE)
                && (string) $open['created_at'] >= now_iso($ts - HISTORY_MERGE_SPAN)) {
                $stored = activity_decode((string) $open['changes_json']);
                $merged = $kind === 'live' ? [...$stored['r'], ...$records] : history_records_merge($stored['r'], $records);
                [$kept, $more] = history_records_cap($merged, $stored['m']);
                if ($kept === [] && $more === []) {
                    q('DELETE FROM session_activity WHERE id = ?', [(int) $open['id']]);
                } else {
                    q('UPDATE session_activity SET changes_json = ?, change_count = ?, updated_at = ?, app_name = ? WHERE id = ?', [
                        activity_encode($kept, $more), count($kept) + array_sum($more), $now, $actor->appName, (int) $open['id'],
                    ]);
                }
                $done = true;
            }
        }
        if (!$done && $kind === 'version' && activity_merge_rename($sessionId, $actor, $records, $now)) {
            return;
        }
        if (!$done) {
            $records = $kind === 'edit' ? history_records_merge([], $records) : $records;
            if ($records === []) {
                return;
            }
            if ($kind === 'version' && in_array('version.created', array_column($records, 'type'), true)) {
                // Festhalten ist eine Grenze: Änderungen danach kommen in neue Einträge
                // (so lässt sich ablesen, was seit der Version geändert wurde). Wiederherstellen
                // schließt selbst (version_restore()); Umbenennen, Behalten, Löschen nicht.
                q('UPDATE session_activity SET mergeable = 0 WHERE session_id = ? AND mergeable = 1', [$sessionId]);
            }
            if (!activity_append_overflow($sessionId, $actor, $kind, $records, $now)) {
                [$kept, $more] = history_records_cap($records, []);
                q('INSERT INTO session_activity (session_id, kind, actor_id, actor_key, via, app_kind, app_name, changes_json,
                                                 change_count, mergeable, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
                    $sessionId, $kind, $actor->userId, $actor->key(), $actor->via, $actor->appKind, $actor->appName,
                    activity_encode($kept, $more), count($kept) + array_sum($more), $canMerge ? 1 : 0, $now, $now,
                ]);
                activity_enforce_cap($sessionId);
            }
        }
        if ($kind === 'edit') {
            activity_close_overlapping($sessionId, $actor, $incoming, $now);
        }
    });
}

/**
 * Umbenennen derselben Version durch dieselbe Person kurz hintereinander
 * (Fenster wie beim Zusammenfassen): ein Eintrag mit dem ersten „von“ und dem
 * letzten „nach“; zurück zum alten Namen = kein Eintrag. Nur, wenn niemand
 * anderes den Namen dazwischen geändert hat. true = erledigt.
 *
 * @param list<array<string,mixed>> $records
 */
function activity_merge_rename(string $sessionId, SpActor $actor, array $records, string $now): bool
{
    if (count($records) !== 1 || ($records[0]['type'] ?? null) !== 'version.renamed') {
        return false;
    }
    $record = $records[0];
    $versionId = (int) ($record['version']['id'] ?? 0);
    $ts = iso_to_ts($now);
    $rows = q_all("SELECT id, changes_json FROM session_activity
                   WHERE session_id = ? AND actor_key = ? AND kind = 'version' AND updated_at >= ? AND created_at >= ?
                   ORDER BY id DESC LIMIT 20", [$sessionId, $actor->key(), now_iso($ts - HISTORY_MERGE_IDLE), now_iso($ts - HISTORY_MERGE_SPAN)]);
    foreach ($rows as $row) {
        $stored = activity_decode((string) $row['changes_json']);
        $previous = $stored['r'][0] ?? null;
        if (count($stored['r']) !== 1 || $stored['m'] !== [] || ($previous['type'] ?? null) !== 'version.renamed'
            || (int) ($previous['version']['id'] ?? 0) !== $versionId) {
            continue;
        }
        if (($previous['to'] ?? null) !== ($record['from'] ?? null)) {
            return false; // dazwischen anders benannt (von jemand anderem): eigener Eintrag
        }
        $record['from'] = $previous['from'] ?? null;
        if ($record['from'] === ($record['to'] ?? null)) {
            q('DELETE FROM session_activity WHERE id = ?', [(int) $row['id']]);
        } else {
            q('UPDATE session_activity SET changes_json = ?, change_count = 1, updated_at = ? WHERE id = ?',
                [activity_encode([$record], []), $now, (int) $row['id']]);
        }
        return true;
    }
    return false;
}

/**
 * Hat die Person in der letzten Stunde schon HISTORY_ACTOR_ENTRIES_PER_HOUR
 * Einträge in dieser Session angelegt, kommen die Records unverrechnet (wie
 * live.*) an ihren neuesten Eintrag derselben Art aus dieser Stunde; der wird
 * dabei geschlossen. So kann niemand mit vielen kleinen Einträgen (Umbenennen,
 * Festhalten und Löschen, Verlassen und Beitreten …) die Einträge anderer
 * verdrängen. true = angehängt; false = normal anlegen.
 *
 * @param list<array<string,mixed>> $records
 */
function activity_append_overflow(string $sessionId, SpActor $actor, string $kind, array $records, string $now): bool
{
    $since = now_iso(iso_to_ts($now) - 3600);
    $created = (int) q_val('SELECT COUNT(*) FROM session_activity WHERE session_id = ? AND actor_id = ? AND created_at >= ?',
        [$sessionId, $actor->userId, $since]);
    if ($created < HISTORY_ACTOR_ENTRIES_PER_HOUR) {
        return false;
    }
    $target = q_one('SELECT id, changes_json FROM session_activity WHERE session_id = ? AND actor_key = ? AND kind = ? AND created_at >= ?
                     ORDER BY id DESC LIMIT 1', [$sessionId, $actor->key(), $kind, $since]);
    if ($target === null) {
        return false;
    }
    $stored = activity_decode((string) $target['changes_json']);
    [$kept, $more] = history_records_cap([...$stored['r'], ...$records], $stored['m']);
    q('UPDATE session_activity SET changes_json = ?, change_count = ?, updated_at = ?, mergeable = 0 WHERE id = ?', [
        activity_encode($kept, $more), count($kept) + array_sum($more), $now, (int) $target['id'],
    ]);
    return true;
}

/**
 * Schließt offene Bearbeitungs-Einträge anderer (Personen oder Apps), die
 * dasselbe betreffen wie $records (history_touched_overlap(): dieselbe
 * Eigenschaft oder Reihenfolge, oder Hinzufügen/Löschen von etwas, das die
 * andere Seite betrifft): Ihre nächste Änderung beginnt einen neuen Eintrag.
 * Sonst würde über eine fremde Änderung hinweg verrechnet – z. B. „Dauer
 * 10 → 15“, dann jemand anderes 15 → 45, dann 45 → 10 als „aufgehoben“, oder
 * Hinzufügen + (fremdes Bearbeiten) + Löschen als „nichts“; das Zurücksetzen
 * oder Löschen fremder Arbeit wäre unsichtbar.
 *
 * @param list<array<string,mixed>> $records
 */
function activity_close_overlapping(string $sessionId, SpActor $actor, array $records, string $now): void
{
    $touched = history_records_touched($records);
    if ($touched === []) {
        return;
    }
    $rows = q_all("SELECT id, changes_json FROM session_activity
                   WHERE session_id = ? AND kind = 'edit' AND mergeable = 1 AND actor_key <> ? AND updated_at >= ?",
        [$sessionId, $actor->key(), now_iso(iso_to_ts($now) - HISTORY_MERGE_IDLE)]);
    $close = [];
    foreach ($rows as $row) {
        $stored = activity_decode((string) $row['changes_json']);
        // Nur gezählte (nicht aufgeführte) Änderungen: unbekannt, was sie betreffen → schließen.
        $other = $stored['m'] !== [] ? ['*' => true] : history_records_touched($stored['r']);
        if (history_touched_overlap($touched, $other)) {
            $close[] = (int) $row['id'];
        }
    }
    if ($close !== []) {
        q('UPDATE session_activity SET mergeable = 0 WHERE id IN (' . implode(', ', array_fill(0, count($close), '?')) . ')', $close);
    }
}

/**
 * Höchstens SP_ACTIVITY_MAX_PER_SESSION Einträge je Session. Darüber verliert
 * die Person mit den meisten Einträgen (gelöschte Personen zählen zusammen)
 * ihre ältesten zuerst – wer flutet, verdrängt so nur eigene Einträge, nie die
 * anderer, solange sie weniger haben.
 */
function activity_enforce_cap(string $sessionId): void
{
    $count = (int) q_val('SELECT COUNT(*) FROM session_activity WHERE session_id = ?', [$sessionId]);
    $excess = min($count - SP_ACTIVITY_MAX_PER_SESSION, HISTORY_CLEANUP_BATCH);
    if ($excess <= 0) {
        return;
    }
    $left = [];
    $first = [];
    foreach (q_all('SELECT actor_id, COUNT(*) AS n, MIN(id) AS first_id FROM session_activity WHERE session_id = ? GROUP BY actor_id',
        [$sessionId]) as $row) {
        $actor = $row['actor_id'] !== null ? (int) $row['actor_id'] : 0;
        $left[$actor] = (int) $row['n'];
        $first[$actor] = (int) $row['first_id'];
    }
    $take = [];
    for ($i = 0; $i < $excess; $i++) {
        $pick = null;
        foreach ($left as $actor => $n) {
            // Die meisten Einträge; bei Gleichstand die Person mit dem ältesten Eintrag.
            if ($pick === null || $n > $left[$pick] || ($n === $left[$pick] && $first[$actor] < $first[$pick])) {
                $pick = $actor;
            }
        }
        if ($pick === null || $left[$pick] <= 0) {
            break;
        }
        $left[$pick]--;
        $take[$pick] = ($take[$pick] ?? 0) + 1;
    }
    $ids = [];
    foreach ($take as $actor => $n) {
        $rows = q_all('SELECT id FROM session_activity WHERE session_id = ? AND ' . ($actor === 0 ? 'actor_id IS NULL' : 'actor_id = ?')
            . ' ORDER BY id LIMIT ' . (int) $n, $actor === 0 ? [$sessionId] : [$sessionId, $actor]);
        array_push($ids, ...array_map('intval', array_column($rows, 'id')));
    }
    history_delete_ids('session_activity', $ids);
}

/** Löscht Zeilen einer Tabelle (aus dem Code) nach ID, in Blöcken. @param list<int> $ids */
function history_delete_ids(string $table, array $ids): int
{
    $deleted = 0;
    foreach (array_chunk($ids, 200) as $chunk) {
        $deleted += q('DELETE FROM ' . $table . ' WHERE id IN (' . implode(', ', array_fill(0, count($chunk), '?')) . ')', $chunk)->rowCount();
    }
    return $deleted;
}

/** @param list<array<string,mixed>> $records @param array<string,int> $more */
function activity_encode(array $records, array $more): string
{
    return json_encode_stored(['r' => $records, 'm' => $more === [] ? new stdClass() : $more]);
}

/** @return array{r: list<array<string,mixed>>, m: array<string,int>} */
function activity_decode(string $json): array
{
    try {
        $data = json_decode($json, true, 64, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        return ['r' => [], 'm' => []];
    }
    $records = is_array($data['r'] ?? null) ? array_values(array_filter($data['r'], 'is_array')) : [];
    $more = [];
    foreach (is_array($data['m'] ?? null) ? $data['m'] : [] as $key => $count) {
        if (is_int($count) && $count > 0) {
            $more[(string) $key] = $count;
        }
    }
    return ['r' => $records, 'm' => $more];
}

/** VersionRef { id, name, kind, createdAt } aus einer Versions-Zeile. @return array<string,mixed> */
function version_ref_out(array $row): array
{
    return [
        'id' => (int) $row['id'],
        'name' => $row['name'] !== null ? (string) $row['name'] : null,
        'kind' => (string) $row['kind'],
        'createdAt' => (string) $row['created_at'],
    ];
}

// ── Versionen: speichern, Grenzen, Ausdünnen ─────────────────────────────────

/** Der gespeicherte Stand einer Version als JSON-Text. */
function version_json(array $row): string
{
    $bytes = db_blob_value($row['data_blob']);
    if (($row['data_encoding'] ?? 'deflate') === 'json') {
        return $bytes;
    }
    $json = @gzinflate($bytes, HISTORY_INFLATE_MAX);
    if (!is_string($json)) {
        throw new RuntimeException('Version ' . (int) $row['id'] . ' ist beschädigt.');
    }
    return $json;
}

/**
 * Speichert einen Stand als Version (in der Transaktion des Aufrufers; mit
 * Anhängen unter dem Blob-Lock). $meta = Zeile der Session zu diesem Stand
 * (title, item_count, total_duration, day_count, plan_date, updated_at,
 * version). $actor null = System (tägliche Version). Liefert die ID oder
 * null, wenn eine automatische Version nicht mehr in die Grenzen passt
 * (wird protokolliert, das Speichern läuft weiter). Manuelle Versionen über
 * der Grenze: 409 version_limit bzw. version_quota.
 *
 * @param array<string,mixed> $meta
 */
function version_insert(string $sessionId, string $kind, string $json, string $hash, array $meta, ?SpActor $actor,
    ?string $name, ?int $restoredFrom, string $now): ?int
{
    $blob = gzdeflate($json, 6);
    if (!is_string($blob)) {
        throw new RuntimeException('Version konnte nicht komprimiert werden.');
    }
    if (!versions_make_room($sessionId, $kind, strlen($blob))) {
        error_log('[sessionplan] Verlauf: Version (' . $kind . ') für Session ' . $sessionId
            . ' übersprungen – Grenze für Versionen erreicht (nur festgehaltene Versionen übrig).');
        return null;
    }
    q_lob('INSERT INTO session_versions (session_id, kind, name, session_version, title, item_count, total_duration,
                                         day_count, plan_date, data_encoding, data_blob, data_hash, data_bytes, stored_bytes,
                                         has_restrictions, content_at, created_at, created_by, via, app_kind, app_name, restored_from)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        $sessionId, $kind, $name, (int) ($meta['version'] ?? 1), str_clip((string) ($meta['title'] ?? ''), SP_SESSION_TITLE_MAX),
        (int) ($meta['item_count'] ?? 0), (int) ($meta['total_duration'] ?? 0),
        ($meta['day_count'] ?? null) !== null ? (int) $meta['day_count'] : null, $meta['plan_date'] ?? null,
        'deflate', new DbLob($blob), $hash, strlen($json), strlen($blob), field_visibility_in_json($json) ? 1 : 0,
        (string) ($meta['updated_at'] ?? $now), $now, $actor?->userId, $actor?->via ?? 'system', $actor?->appKind,
        $actor?->appName, $restoredFrom,
    ]);
    $id = (int) db()->lastInsertId();
    foreach (array_chunk(attachment_ids_in_json($json), 200) as $chunk) {
        // Nur Anhänge, die es gibt (Zeile in attachments): Sie bleiben, solange es die Version gibt.
        q('INSERT INTO session_version_attachments (version_id, session_id, attachment_id)
           SELECT ?, session_id, id FROM attachments WHERE session_id = ? AND id IN ('
            . implode(', ', array_fill(0, count($chunk), '?')) . ')', [$id, $sessionId, ...$chunk]);
    }
    if (in_array($kind, SP_VERSION_KINDS_THINNED, true)) {
        versions_thin($sessionId, $now);
    }
    return $id;
}

/**
 * Schafft Platz für eine neue Version: verdrängt die ältesten automatischen
 * Versionen (auto, before_restore, before_ai), bis Anzahl (200) und Speicher
 * (SP_VERSIONS_SESSION_QUOTA) passen. Manuell: höchstens 50 (409
 * version_limit), passt es auch ohne automatische nicht → 409 version_quota.
 * Automatisch: false, wenn es nicht passt (dann wird nichts verdrängt).
 * before_restore wird immer gespeichert (Sicherheitsnetz), notfalls über der Grenze.
 */
function versions_make_room(string $sessionId, string $kind, int $bytes): bool
{
    $usage = q_one("SELECT COUNT(*) AS n, COALESCE(SUM(stored_bytes), 0) AS bytes,
                           COALESCE(SUM(CASE WHEN kind = 'manual' THEN 1 ELSE 0 END), 0) AS manual
                    FROM session_versions WHERE session_id = ?", [$sessionId]) ?? ['n' => 0, 'bytes' => 0, 'manual' => 0];
    if ($kind === 'manual' && (int) $usage['manual'] >= SP_VERSIONS_MAX_MANUAL) {
        fail(409, 'version_limit', SP_VERSION_LIMIT_MESSAGE);
    }
    $quota = sp_versions_session_quota();
    $count = (int) $usage['n'];
    $total = (int) $usage['bytes'];
    $fits = static fn (int $n, int $b): bool => $n + 1 <= SP_VERSIONS_MAX_PER_SESSION && ($quota === 0 || $b + $bytes <= $quota);
    if ($fits($count, $total)) {
        return true;
    }
    $evict = [];
    foreach (q_all("SELECT id, stored_bytes FROM session_versions WHERE session_id = ? AND kind <> 'manual' ORDER BY id", [$sessionId]) as $row) {
        if ($fits($count, $total)) {
            break;
        }
        $evict[] = (int) $row['id'];
        $count--;
        $total -= (int) $row['stored_bytes'];
    }
    if (!$fits($count, $total)) {
        if ($kind === 'manual') {
            fail(409, 'version_quota', 'Der Speicher für Versionen dieser Session ist voll (höchstens '
                . format_bytes($quota) . '). Lösche ältere festgehaltene Versionen.');
        }
        if ($kind !== 'before_restore') {
            return false;
        }
    }
    history_delete_ids('session_versions', $evict);
    return true;
}

/**
 * Dünnt automatische Versionen (auto, before_ai) älter als 90 Tage aus: je
 * ISO-Woche (SP_TIMEZONE) bleibt die neueste. Manuelle und before_restore
 * bleiben. Liefert die Zahl gelöschter Versionen.
 */
function versions_thin(string $sessionId, ?string $now = null): int
{
    $cutoff = now_iso(iso_to_ts($now ?? now_iso()) - SP_VERSIONS_THIN_AFTER_DAYS * 86400);
    $kinds = SP_VERSION_KINDS_THINNED;
    $rows = q_all('SELECT id, created_at FROM session_versions WHERE session_id = ? AND created_at < ? AND kind IN ('
        . implode(', ', array_fill(0, count($kinds), '?')) . ') ORDER BY created_at DESC, id DESC', [$sessionId, $cutoff, ...$kinds]);
    $timezone = new DateTimeZone(sp_timezone());
    $weeks = [];
    $delete = [];
    foreach ($rows as $row) {
        $week = (new DateTimeImmutable('@' . iso_to_ts((string) $row['created_at'])))->setTimezone($timezone)->format('o-W');
        if (isset($weeks[$week])) {
            $delete[] = (int) $row['id'];
        } else {
            $weeks[$week] = true;
        }
    }
    return history_delete_ids('session_versions', $delete);
}

// ── Feldsichtbarkeit in Versionen ────────────────────────────────────────────

/**
 * Feld-IDs, die $userId (nicht Eigentümer*in) in einer Version nicht sehen
 * darf: damals unsichtbar ∪ heute unsichtbar ∪ damals eingeschränkt und heute
 * gelöscht (fail closed). Das Strengere von damals und heute: Wer ein Feld
 * später einschränkt, darf es in alten Versionen nicht offen finden; ein
 * damals eingeschränktes Feld wird nicht lesbar, nur weil es später geöffnet
 * oder gelöscht wurde.
 *
 * @return array<string,true>
 */
function history_hidden_field_ids(stdClass $version, ?stdClass $current, int $userId): array
{
    $hidden = field_hidden_entries($version->fields ?? null, field_audience($version, $userId))['ids'];
    $currentIds = [];
    if ($current !== null) {
        $hidden += field_hidden_entries($current->fields ?? null, field_audience($current, $userId))['ids'];
        $currentIds = field_definitions_by_id($current->fields ?? null);
    }
    foreach (is_array($version->fields ?? null) ? $version->fields : [] as $field) {
        if ($field instanceof stdClass && is_string($field->id ?? null) && property_exists($field, 'visibleTo')
            && !isset($currentIds[$field->id])) {
            $hidden[$field->id] = true;
        }
    }
    return $hidden;
}

/**
 * Entfernt (an Ort und Stelle) Felddefinitionen, die für das Publikum
 * unsichtbar sind oder deren ID in $extraHidden steht, und an jedem Eintrag
 * jeden Wert ohne verbleibendes sichtbares Feld (wie session_data_redact()).
 *
 * @param array{persons: array<string,true>, teams: array<string,true>} $audience
 * @param array<string,true> $extraHidden
 */
function history_redact_fields(stdClass $data, array $audience, array $extraHidden, ?int &$removed = null): stdClass
{
    $removed = 0;
    $visible = [];
    if (is_array($data->fields ?? null)) {
        $hidden = field_hidden_entries($data->fields, $audience);
        $kept = [];
        foreach (array_values($data->fields) as $index => $field) {
            $id = $field instanceof stdClass && is_string($field->id ?? null) ? $field->id : null;
            if (isset($hidden['indexes'][$index]) || ($id !== null && isset($extraHidden[$id]))) {
                $removed++;
                continue;
            }
            $kept[] = $field;
            if ($id !== null) {
                $visible[$id] = true;
            }
        }
        if ($removed > 0) {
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

/**
 * Die Daten einer Version, wie $userId sie lesen darf (Eigentümer*in: alles).
 * Schneller Weg ohne `"visibleTo"` in Version und aktuellem Stand.
 *
 * @return array{data: mixed, hiddenFieldCount: int}
 */
function version_data_for_reader(string $versionJson, string $currentJson, bool $isOwner, int $userId): array
{
    // Versionen werden nie umgeschrieben, sondern beim Lesen ins aktuelle Format gebracht.
    $data = plan_data_decoded($versionJson);
    if ($isOwner || !$data instanceof stdClass
        || (!field_visibility_in_json($versionJson) && !field_visibility_in_json($currentJson))) {
        return ['data' => $data, 'hiddenFieldCount' => 0];
    }
    $current = plan_data_decoded($currentJson);
    $hidden = history_hidden_field_ids($data, $current instanceof stdClass ? $current : null, $userId);
    unset($current);
    $removed = 0;
    history_redact_fields($data, field_audience($data, $userId), $hidden, $removed);
    return ['data' => $data, 'hiddenFieldCount' => $removed];
}

/**
 * Was eine Person, die nicht Eigentümer*in ist, aus einer Version
 * wiederherstellen darf (vor dem Zusammenführen mit dem aktuellen Stand):
 *  a) die Version ohne die Felder aus history_hidden_field_ids();
 *  b) übrige Felder, die es heute gibt, bekommen das heutige `visibleTo`
 *     (Sichtbarkeit ändert nur die Eigentümer*in);
 *  c) Felder, die es heute nicht mehr gibt, kommen offen zurück
 *     (eingeschränkte sind schon in a) entfernt);
 *  d) $extraHidden = unsichtbare IDs, die es heute gibt: deren heutige
 *     Definitionen und Werte bleiben beim Zusammenführen erhalten.
 * $skipped = damals für die Person sichtbare, eingeschränkte Felder, die es
 * heute nicht mehr gibt (nur die Eigentümer*in kann sie zurückholen).
 *
 * @param array<string,true>|null $extraHidden
 */
function version_restore_incoming(stdClass $version, stdClass $current, int $userId, ?int &$skipped = null, ?array &$extraHidden = null): stdClass
{
    $hidden = history_hidden_field_ids($version, $current, $userId);
    $audience = field_audience($version, $userId);
    $thenHidden = field_hidden_entries($version->fields ?? null, $audience)['ids'];
    $currentById = field_definitions_by_id($current->fields ?? null);
    $skipped = 0;
    $counted = [];
    foreach (is_array($version->fields ?? null) ? $version->fields : [] as $field) {
        if ($field instanceof stdClass && is_string($field->id ?? null) && property_exists($field, 'visibleTo')
            && !isset($currentById[$field->id]) && !isset($thenHidden[$field->id]) && !isset($counted[$field->id])) {
            $counted[$field->id] = true;
            $skipped++;
        }
    }
    history_redact_fields($version, $audience, $hidden);
    foreach (is_array($version->fields ?? null) ? $version->fields : [] as $field) {
        if (!$field instanceof stdClass || !is_string($field->id ?? null) || !isset($currentById[$field->id])) {
            continue;
        }
        $now = $currentById[$field->id][0];
        if (property_exists($now, 'visibleTo')) {
            $field->visibleTo = json_decode_stored(json_encode_stored($now->visibleTo));
        } else {
            unset($field->visibleTo);
        }
    }
    $extraHidden = array_intersect_key($hidden, $currentById);
    return $version;
}

// ── Lesen: Personen, Schwärzen, Darstellung ──────────────────────────────────

/**
 * Namen und Profilbilder zu Konto-IDs (gelöschte fehlen).
 *
 * @param list<int> $ids
 * @return array<int,array{name: string, avatar: ?string}>
 */
function history_users(array $ids): array
{
    $ids = array_values(array_unique(array_filter(array_map('intval', $ids), static fn (int $id): bool => $id > 0)));
    $users = [];
    foreach (array_chunk($ids, 200) as $chunk) {
        foreach (q_all('SELECT id, name, avatar_sha256 FROM users WHERE id IN (' . implode(', ', array_fill(0, count($chunk), '?')) . ')', $chunk) as $row) {
            $users[(int) $row['id']] = ['name' => (string) $row['name'], 'avatar' => $row['avatar_sha256'] !== null ? (string) $row['avatar_sha256'] : null];
        }
    }
    return $users;
}

/** Konten mit Zugriff auf die Session (Eigentümer*in und Freigaben). @return array<int,true> */
function history_member_ids(string $sessionId, int $ownerId): array
{
    $members = [$ownerId => true];
    foreach (q_all('SELECT user_id FROM session_shares WHERE session_id = ?', [$sessionId]) as $row) {
        $members[(int) $row['user_id']] = true;
    }
    return $members;
}

/**
 * Was eine lesende Person (nicht Eigentümer*in) an Feldern sehen darf:
 * unsichtbare Feld-IDs heute und die heute existierenden Feld-IDs. Wird nur
 * berechnet, wenn ein Record ein Feld nennt (dekodiert dann die Daten).
 *
 * @return Closure(): array{hidden: array<string,true>, existing: array<string,mixed>}
 */
function history_field_context(string $sessionId, int $userId): Closure
{
    $cache = null;
    return static function () use (&$cache, $sessionId, $userId): array {
        if ($cache !== null) {
            return $cache;
        }
        $data = json_decode_stored((string) (q_val('SELECT data_json FROM sessions WHERE id = ?', [$sessionId]) ?? ''));
        if (!$data instanceof stdClass) {
            return $cache = ['hidden' => [], 'existing' => []];
        }
        return $cache = [
            'hidden' => field_hidden_entries($data->fields ?? null, field_audience($data, $userId))['ids'],
            'existing' => field_definitions_by_id($data->fields ?? null),
        ];
    };
}

/**
 * Ob ein Record über ein Feld für die Person sichtbar ist: nicht, wenn sie
 * das Feld heute nicht sehen kann, und nicht, wenn es damals eingeschränkt
 * war und heute nicht mehr existiert (fail closed). $context null = Eigentümer*in.
 */
function history_field_record_visible(?string $fieldId, bool $restricted, ?Closure $context): bool
{
    if ($fieldId === null || $context === null) {
        return true;
    }
    $ctx = $context();
    if (isset($ctx['hidden'][$fieldId])) {
        return false;
    }
    return !$restricted || isset($ctx['existing'][$fieldId]);
}

/**
 * Records eines Eintrags für eine lesende Person: ohne unsichtbare Felder,
 * ohne interne Schlüssel, Konten aufgelöst. Liefert die Änderungen und ihre
 * sichtbare Gesamtzahl (inklusive gezählter, nicht aufgeführter).
 *
 * @param array{r: list<array<string,mixed>>, m: array<string,int>} $stored
 * @param array<int,array{name: string, avatar: ?string}> $users
 * @param array<int,true> $members
 * @return array{0: list<array<string,mixed>>, 1: int}
 */
function activity_changes_out(array $stored, ?Closure $context, array $users, array $members): array
{
    $changes = [];
    foreach ($stored['r'] as $r) {
        if (!history_field_record_visible(isset($r['_f']) ? (string) $r['_f'] : null, !empty($r['_r']), $context)) {
            continue;
        }
        $changes[] = history_record_resolve($r, $users, $members);
    }
    $count = count($changes);
    foreach ($stored['m'] as $key => $n) {
        $parts = json_decode((string) $key, true);
        $fieldId = is_array($parts) && is_string($parts[1] ?? null) ? $parts[1] : null;
        if (history_field_record_visible($fieldId, is_array($parts) && ($parts[2] ?? 0) === 1, $context)) {
            $count += $n;
        }
    }
    return [$changes, $count];
}

/**
 * Konten in einem Record auflösen: share.* und owner.transferred nennen die
 * Person (null = gelöscht); person.linked und person.merged nennen das Konto
 * nur, wenn es Zugriff auf die Session hat (sonst ließen sich beliebige
 * Kontonamen erfragen).
 *
 * @param array<int,array{name: string, avatar: ?string}> $users
 * @param array<int,true> $members
 * @return array<string,mixed>
 */
function history_record_resolve(array $r, array $users, array $members): array
{
    if (isset($r['_u'])) {
        $r['name'] = $users[(int) $r['_u']]['name'] ?? null;
    }
    if (in_array($r['type'] ?? null, ['person.linked', 'person.merged'], true)) {
        $account = (int) ($r['_a'] ?? 0);
        $r['account'] = isset($members[$account]) ? ($users[$account]['name'] ?? null) : null;
    }
    return history_record_public($r);
}

/** Konto-IDs, die Records nennen (zum Nachladen der Namen). @param list<array<string,mixed>> $records @return list<int> */
function history_record_user_ids(array $records): array
{
    $ids = [];
    foreach ($records as $r) {
        foreach (['_u', '_a'] as $key) {
            if (isset($r[$key]) && is_int($r[$key])) {
                $ids[] = $r[$key];
            }
        }
    }
    return $ids;
}

/**
 * App einer Änderung: { kind: oauth|token, name }. Namen von
 * Zugriffstokens (persönliche Einstellung) sieht nur die Person selbst,
 * alle anderen bekommen name = null („über ein Zugriffstoken“).
 *
 * @return array{kind: string, name: ?string}|null
 */
function history_app_out(?string $via, ?string $appKind, ?string $appName, ?int $actorId, int $viewerId): ?array
{
    if ($via !== 'mcp') {
        return null;
    }
    $isToken = $appKind === 'pat';
    return ['kind' => $isToken ? 'token' : 'oauth', 'name' => $isToken && $actorId !== $viewerId ? null : $appName];
}

/**
 * ActivityActor { key, user, via, app }.
 *
 * @param array<string,mixed> $row Zeile aus session_activity (+ actor_name, actor_avatar)
 * @return array<string,mixed>
 */
function activity_actor_out(array $row, int $viewerId): array
{
    $actorId = $row['actor_id'] !== null ? (int) $row['actor_id'] : null;
    $user = $actorId !== null && ($row['actor_name'] ?? null) !== null
        ? user_ref_out($actorId, (string) $row['actor_name'], $row['actor_avatar'] ?? null)
        : null;
    // Einträge des Systems ohne Konto (z. B. Migration 14) heißen „system“, sonst ohne Konto „deleted“.
    $system = $actorId === null && (string) $row['actor_key'] === 'system';
    return [
        'key' => $actorId === null ? ($system ? 'system' : 'deleted') : (string) $row['actor_key'],
        'user' => $user,
        'via' => (string) $row['via'],
        'app' => history_app_out((string) $row['via'], $row['app_kind'] !== null ? (string) $row['app_kind'] : null,
            $row['app_name'] !== null ? (string) $row['app_name'] : null, $actorId, $viewerId),
    ];
}

/**
 * Eine Seite des Aktivitätsprotokolls für eine Person mit Bearbeitungsrecht.
 * Neueste zuerst (nach ID; ein zusammengefasster Eintrag behält seine ID und
 * seinen Platz). Einträge, die nach dem Schwärzen leer sind, entfallen; dann
 * wird weitergelesen, damit eine Seite nicht leer bleibt, obwohl es mehr gibt.
 *
 * @param array<string,mixed> $session Zeile (id, owner_id)
 * @return array<string,mixed> ActivityPage
 */
function activity_page(array $session, int $viewerId, int $limit, ?int $before, ?string $actorKey): array
{
    $sessionId = (string) $session['id'];
    $ownerId = (int) $session['owner_id'];
    $context = $viewerId === $ownerId ? null : history_field_context($sessionId, $viewerId);
    $members = history_member_ids($sessionId, $ownerId);
    $entries = [];
    $cursor = $before;
    $exhausted = false;
    $lastScanned = null;
    for ($round = 0; $round < 10 && count($entries) <= $limit && !$exhausted; $round++) {
        $params = [$sessionId];
        $where = 'a.session_id = ?';
        if ($cursor !== null) {
            $where .= ' AND a.id < ?';
            $params[] = $cursor;
        }
        if ($actorKey !== null) {
            $where .= match ($actorKey) {
                'deleted' => " AND a.actor_id IS NULL AND a.actor_key <> 'system'",
                'system' => " AND a.actor_id IS NULL AND a.actor_key = 'system'",
                default => ' AND a.actor_key = ? AND a.actor_id IS NOT NULL',
            };
            if ($actorKey !== 'deleted' && $actorKey !== 'system') {
                $params[] = $actorKey;
            }
        }
        $batch = $limit + 1;
        $rows = q_all('SELECT a.id, a.kind, a.actor_id, a.actor_key, a.via, a.app_kind, a.app_name, a.changes_json,
                              a.created_at, a.updated_at, u.name AS actor_name, u.avatar_sha256 AS actor_avatar
                       FROM session_activity a LEFT JOIN users u ON u.id = a.actor_id
                       WHERE ' . $where . ' ORDER BY a.id DESC LIMIT ' . $batch, $params);
        $exhausted = count($rows) < $batch;
        $decoded = [];
        $userIds = [];
        foreach ($rows as $row) {
            $stored = activity_decode((string) $row['changes_json']);
            $decoded[] = [$row, $stored];
            array_push($userIds, ...history_record_user_ids($stored['r']));
        }
        $users = history_users($userIds);
        foreach ($decoded as [$row, $stored]) {
            $cursor = (int) $row['id'];
            if (count($entries) > $limit) {
                break;
            }
            $lastScanned = $cursor;
            [$changes, $count] = activity_changes_out($stored, $context, $users, $members);
            if ($count === 0) {
                continue;
            }
            $entries[] = [
                'id' => (int) $row['id'],
                'kind' => (string) $row['kind'],
                'actor' => activity_actor_out($row, $viewerId),
                'startedAt' => (string) $row['created_at'],
                'endedAt' => (string) $row['updated_at'],
                'changes' => $changes,
                'changeCount' => $count,
            ];
        }
    }
    $hasMore = count($entries) > $limit || !$exhausted;
    $entries = array_slice($entries, 0, $limit);
    $page = [
        'entries' => $entries,
        'hasMore' => $hasMore,
        // Weiterlesen ab hier (berücksichtigt auch Einträge, die geschwärzt entfielen).
        'nextBefore' => $hasMore ? ($entries !== [] && count($entries) === $limit ? $entries[count($entries) - 1]['id'] : $lastScanned) : null,
        'since' => null,
    ];
    $since = q_val('SELECT MIN(created_at) FROM session_activity WHERE session_id = ?', [$sessionId]);
    $page['since'] = is_string($since) ? $since : null;
    if ($before === null) {
        $page['actors'] = activity_actors($sessionId, $viewerId);
    }
    return $page;
}

/** Alle, die im Protokoll der Session vorkommen (für den Filter). @return list<array<string,mixed>> */
function activity_actors(string $sessionId, int $viewerId): array
{
    $rows = q_all('SELECT a.actor_id, a.actor_key, a.via, a.app_kind, a.app_name, u.name AS actor_name, u.avatar_sha256 AS actor_avatar
                   FROM session_activity a LEFT JOIN users u ON u.id = a.actor_id
                   WHERE a.id IN (SELECT MAX(id) FROM session_activity WHERE session_id = ? GROUP BY actor_key, actor_id IS NULL)
                   ORDER BY a.id DESC LIMIT 100', [$sessionId]);
    $actors = [];
    foreach ($rows as $row) {
        $actor = activity_actor_out($row, $viewerId);
        $actors[$actor['key']] ??= $actor;
    }
    return array_values($actors);
}

// ── Versionen: Darstellung ───────────────────────────────────────────────────

/** Spalten einer Versionsliste (ohne data_blob) samt Personen- und Herkunftsangaben. */
function version_select_sql(bool $withData = false): string
{
    return 'SELECT v.id, v.session_id, v.kind, v.name, v.session_version, v.title, v.item_count, v.total_duration, v.day_count,
                   v.plan_date, v.data_hash, v.data_bytes, v.stored_bytes, v.has_restrictions, v.content_at, v.created_at,
                   v.created_by, v.via, v.app_kind, v.app_name, v.restored_from,' . ($withData ? ' v.data_encoding, v.data_blob,' : '') . '
                   u.name AS created_by_name, u.avatar_sha256 AS created_by_avatar,
                   r.id AS rf_id, r.name AS rf_name, r.kind AS rf_kind, r.created_at AS rf_created_at
            FROM session_versions v
            LEFT JOIN users u ON u.id = v.created_by
            LEFT JOIN session_versions r ON r.id = v.restored_from AND r.session_id = v.session_id';
}

/** @return array<string,mixed>|null */
function version_find(string $sessionId, int $versionId, bool $withData = false): ?array
{
    return q_one(version_select_sql($withData) . ' WHERE v.id = ? AND v.session_id = ?', [$versionId, $sessionId]);
}

/**
 * Ob eine Version von Hand festgehalten wurde (nicht: eine behaltene
 * automatische). Behalten ändert nur `kind`; woher eine Version stammt, zeigen
 * die übrigen Spalten: auto hat keine Ersteller*in (via system), before_ai
 * kommt über MCP, before_restore nennt restored_from. Festhalten gibt es nur
 * im Web.
 *
 * @param array<string,mixed> $row
 */
function version_captured_manually(array $row): bool
{
    return (string) $row['kind'] === 'manual' && $row['created_by'] !== null
        && (string) $row['via'] === 'web' && $row['restored_from'] === null;
}

/**
 * Ob $userId die Version selbst festgehalten hat – nur dann darf sie sie
 * löschen, wenn sie nicht Eigentümer*in ist. Automatische Versionen, auch
 * behaltene, löscht nur die Eigentümer*in.
 *
 * @param array<string,mixed> $row
 */
function version_captured_by(array $row, int $userId): bool
{
    return version_captured_manually($row) && (int) $row['created_by'] === $userId;
}

/**
 * Ob die Größe einer Version für die Person geheim bleibt: Wer nicht
 * Eigentümer*in ist, erführe sonst über die Größe (und ihre Änderung von
 * Version zu Version) die Länge eingeschränkter Werte, die sie nicht sehen darf.
 *
 * @param array<string,mixed> $row
 */
function version_size_hidden(array $row, bool $isOwner, bool $currentRestricted): bool
{
    return !$isOwner && ($currentRestricted || (int) ($row['has_restrictions'] ?? 0) === 1);
}

/** Ob der aktuelle Stand der Session eingeschränkte Felder hat. */
function history_session_restricted(string $sessionId): bool
{
    return field_visibility_in_json((string) (q_val('SELECT data_json FROM sessions WHERE id = ?', [$sessionId]) ?? ''));
}

/**
 * SavedVersion für eine lesende Person.
 *
 * @param array<string,mixed> $row      Zeile aus version_select_sql()
 * @param array<string,mixed> $session  Zeile der Session (owner_id)
 * @param bool|null $isCurrent          Inhalt = aktueller Stand; null = unbekannt (entfällt)
 * @param bool|null $currentRestricted  ob der aktuelle Stand eingeschränkte Felder hat; null = nachsehen (nur für Nicht-Owner)
 * @return array<string,mixed>
 */
function version_out(array $row, array $session, int $viewerId, ?bool $isCurrent = null, ?bool $currentRestricted = null): array
{
    $isOwner = (int) $session['owner_id'] === $viewerId;
    if (!$isOwner && $currentRestricted === null) {
        $currentRestricted = history_session_restricted((string) $session['id']);
    }
    $kind = (string) $row['kind'];
    $creatorId = $row['created_by'] !== null ? (int) $row['created_by'] : null;
    $out = [
        'id' => (int) $row['id'],
        'name' => $row['name'] !== null ? (string) $row['name'] : null,
        'kind' => $kind,
        'createdAt' => (string) $row['created_at'],
        'contentAt' => (string) $row['content_at'],
        'createdBy' => $creatorId !== null && $kind !== 'auto' && ($row['created_by_name'] ?? null) !== null
            ? user_ref_out($creatorId, (string) $row['created_by_name'], $row['created_by_avatar'] ?? null)
            : null,
        'via' => (string) $row['via'],
        'app' => history_app_out((string) $row['via'], $row['app_kind'] !== null ? (string) $row['app_kind'] : null,
            $row['app_name'] !== null ? (string) $row['app_name'] : null, $creatorId, $viewerId),
        'sessionVersion' => (int) $row['session_version'],
        'title' => (string) $row['title'],
        'date' => $row['plan_date'] !== null ? (string) $row['plan_date'] : null,
        'stats' => [
            'itemCount' => (int) $row['item_count'],
            'totalDuration' => (int) $row['total_duration'],
            'dayCount' => $row['day_count'] !== null ? (int) $row['day_count'] : null,
        ],
        'sizeBytes' => version_size_hidden($row, $isOwner, (bool) $currentRestricted) ? null : (int) $row['data_bytes'],
        'restoredFrom' => ($row['rf_id'] ?? null) !== null ? [
            'id' => (int) $row['rf_id'],
            'name' => $row['rf_name'] !== null ? (string) $row['rf_name'] : null,
            'kind' => (string) $row['rf_kind'],
            'createdAt' => (string) $row['rf_created_at'],
        ] : null,
        'can' => [
            'restore' => true,
            'rename' => $kind === 'manual' && ($isOwner || ($creatorId !== null && $creatorId === $viewerId)),
            'keep' => $kind !== 'manual',
            'delete' => $isOwner || version_captured_by($row, $viewerId),
        ],
    ];
    if ($isCurrent !== null) {
        $out['isCurrent'] = $isCurrent;
    }
    return $out;
}

/**
 * Inhalts-Hash des aktuellen Stands für isCurrent, oder null, wenn die
 * Person ihn nicht erfahren darf: Wer nicht Eigentümer*in ist, bekommt bei
 * eingeschränkten Feldern kein isCurrent (es verriete, ob sich unsichtbare
 * Felder seit der Version geändert haben).
 */
function version_current_hash(string $currentJson, bool $isOwner): ?string
{
    if (!$isOwner && field_visibility_in_json($currentJson)) {
        return null;
    }
    return history_content_hash(json_decode_stored($currentJson));
}

/**
 * LastRestore für SessionDetail (nur edit/owner): die letzte
 * Wiederherstellung, damit andere Planer sie erkennen.
 *
 * @return array<string,mixed>|null
 */
function session_last_restore_out(?string $json, string $sessionId, int $viewerId): ?array
{
    if ($json === null || $json === '') {
        return null;
    }
    $data = json_decode($json, true);
    if (!is_array($data) || !is_int($data['v'] ?? null)) {
        return null;
    }
    $by = is_int($data['by'] ?? null) ? $data['by'] : null;
    $user = $by !== null ? (history_users([$by])[$by] ?? null) : null;
    $version = is_int($data['vid'] ?? null)
        ? q_one('SELECT id, name, kind, created_at FROM session_versions WHERE id = ? AND session_id = ?', [$data['vid'], $sessionId])
        : null;
    return [
        'sessionVersion' => $data['v'],
        'at' => (string) ($data['at'] ?? ''),
        'by' => $user !== null ? user_ref_out((int) $by, $user['name'], $user['avatar']) : null,
        'via' => (string) ($data['via'] ?? 'web'),
        'app' => history_app_out((string) ($data['via'] ?? 'web'), $data['appKind'] ?? null, $data['appName'] ?? null, $by, $viewerId),
        'version' => $version !== null ? version_ref_out($version) : null,
        'commitId' => is_string($data['commitId'] ?? null) ? $data['commitId'] : null,
    ];
}

// ── Versionen: festhalten, wiederherstellen, vergleichen ─────────────────────

/** Gesperrte Zeile einer Session für Verlauf-Schreibvorgänge (in einer Transaktion). @return array<string,mixed> */
function history_session_row_locked(string $sessionId): array
{
    $row = q_one('SELECT id, owner_id, data_json, version, title, item_count, total_duration, day_count, plan_date, updated_at,
                         auto_version_day, commit_id
                  FROM sessions WHERE id = ?' . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$sessionId]);
    if ($row === null) {
        fail_not_found('Session nicht gefunden.');
    }
    return $row;
}

/** Führt $fn in einer Transaktion aus – unter dem Blob-Lock, wenn die Session Anhänge hat. */
function history_locked(string $sessionId, callable $fn): mixed
{
    return attachments_exist($sessionId) ? blob_locked($fn) : db_retry_on_deadlock(static fn (): mixed => db_tx($fn));
}

/**
 * „Version festhalten“: speichert den gespeicherten Stand als manuelle
 * Version. Mit $baseVersion muss er diesem Stand entsprechen (sonst 409
 * conflict mit der aktuellen Session). Liefert die ID.
 */
function version_capture(string $sessionId, SpActor $actor, ?string $name, ?int $baseVersion): int
{
    return history_locked($sessionId, static function () use ($sessionId, $actor, $name, $baseVersion): int {
        $row = history_session_row_locked($sessionId);
        if ($baseVersion !== null && (int) $row['version'] !== $baseVersion) {
            session_conflict($sessionId, $actor->userId);
        }
        $now = now_iso();
        $json = (string) $row['data_json'];
        $id = version_insert($sessionId, 'manual', $json, history_content_hash(json_decode_stored($json)), $row, $actor, $name, null, $now);
        if ($id === null) {
            throw new LogicException('Manuelle Version wurde nicht gespeichert.');
        }
        $ref = q_one('SELECT id, name, kind, created_at FROM session_versions WHERE id = ?', [$id]);
        activity_record($sessionId, $actor, 'version', [['type' => 'version.created', 'version' => version_ref_out($ref ?? [])]], $now, false);
        return $id;
    });
}

/**
 * Stellt eine Version wieder her. In einer Transaktion (mit Anhängen unter
 * dem Blob-Lock): sperrt Session und Version; baut die eingehenden Daten
 * (Eigentümer*in: die Version, sonst version_restore_incoming()); führt sie
 * über session_prepare_write() mit dem aktuellen Stand zusammen (wie ein
 * Speichern: unsichtbare Felder bleiben, Ausweitung → 403
 * visibility_owner_only, mehr als 20 Felder → 422); speichert den aktuellen
 * Stand als „Vor Wiederherstellung“ (entfällt, wenn er der neuesten Version
 * gleicht und diese automatisch ist); schreibt wie ein PUT (Version + 1, commitId, Statistik der
 * Version); Protokoll version.restored; Anhänge wieder als verwendet markiert.
 * Scheitert etwas, bleibt alles beim Alten (auch keine neue Version).
 * Ist der Inhalt schon gleich, wird nichts geschrieben (unchanged).
 *
 * @return array{unchanged: bool, beforeRestoreId: ?int, skippedFields: int}
 */
function version_restore(string $sessionId, int $versionId, SpActor $actor, ?string $commitId): array
{
    return history_locked($sessionId, static function () use ($sessionId, $versionId, $actor, $commitId): array {
        $current = history_session_row_locked($sessionId);
        $version = q_one('SELECT * FROM session_versions WHERE id = ? AND session_id = ?' . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''),
            [$versionId, $sessionId]);
        if ($version === null) {
            fail_not_found(SP_VERSION_NOT_FOUND);
        }
        $userId = $actor->userId;
        $isOwner = (int) $current['owner_id'] === $userId;
        $currentJson = (string) $current['data_json'];
        $skipped = 0;
        $extraHidden = [];
        // Die Version im aktuellen Format (plan_upgrade.php): Material kommt als Feld „Material“ zurück.
        if ($isOwner) {
            $json = version_json($version);
            $json = plan_upgrade_json($json) ?? $json;
        } else {
            $incoming = json_decode_stored(version_json($version));
            $currentData = plan_data_decoded($currentJson);
            if (!$incoming instanceof stdClass || !$currentData instanceof stdClass) {
                throw new RuntimeException('Version oder Session ist kein Objekt.');
            }
            // Altes Material nie in ein Feld, das die Person damals oder heute nicht sehen kann.
            if (plan_upgrade_leftover($incoming)) {
                $hiddenIds = history_hidden_field_ids($incoming, $currentData, $userId);
                $hiddenNow = count(field_hidden_entries($currentData->fields ?? null, field_audience($currentData, $userId))['indexes']);
                plan_upgrade($incoming, max(0, SP_MAX_PLAN_FIELDS - $hiddenNow), true, array_map('strval', array_keys($hiddenIds)));
                unset($hiddenIds);
            }
            version_restore_incoming($incoming, $currentData, $userId, $skipped, $extraHidden);
            unset($currentData);
            $json = json_encode_input($incoming);
            unset($incoming);
        }
        $removed = null;
        $stored = null;
        if (!session_prepare_write($sessionId, $userId, $json, (int) $current['version'], $removed, $stored, $extraHidden)) {
            session_conflict($sessionId, $userId); // unter der Sperre praktisch ausgeschlossen
        }
        unset($stored);
        $json = plan_upgrade_json($json) ?? $json; // nach dem Zusammenführen unsichtbarer Felder
        $restored = json_decode_stored($json);
        if (!$restored instanceof stdClass) {
            throw new RuntimeException('Wiederhergestellte Daten sind kein Objekt.');
        }
        // data_hash einer Version ist der Hash ihres Inhalts, wie gespeichert; „unverändert“
        // vergleicht dagegen beide Stände im aktuellen Format.
        $currentHash = history_content_hash(json_decode_stored($currentJson));
        if (history_content_hash($restored) === history_content_hash(plan_data_decoded($currentJson))) {
            return ['unchanged' => true, 'beforeRestoreId' => null, 'skippedFields' => $skipped];
        }
        $now = now_iso();
        // Gleicht der aktuelle Stand der neuesten Version, ist diese das Sicherheitsnetz – aber nur
        // eine automatische (die löscht allein die Eigentümer*in). Eine festgehaltene könnte ihre
        // Ersteller*in löschen und damit das Rückgängigmachen; dann wird trotzdem gesichert.
        $latest = q_one('SELECT id, kind, data_hash FROM session_versions WHERE session_id = ? ORDER BY id DESC LIMIT 1', [$sessionId]);
        $beforeId = $latest !== null && (string) $latest['data_hash'] === $currentHash && (string) $latest['kind'] !== 'manual'
            ? (int) $latest['id']
            : version_insert($sessionId, 'before_restore', $currentJson, $currentHash, $current, $actor, null, $versionId, $now);
        unset($currentJson);
        $meta = session_meta_from_data($restored);
        unset($restored);
        $newVersion = (int) $current['version'] + 1;
        $lastRestore = json_encode_stored([
            'v' => $newVersion, 'at' => $now, 'by' => $userId, 'via' => $actor->via, 'appKind' => $actor->appKind,
            'appName' => $actor->appName, 'vid' => $versionId, 'commitId' => $commitId,
        ]);
        $changed = q('UPDATE sessions
                      SET data_json = ?, title = ?, plan_date = ?, item_count = ?, total_duration = ?, day_count = ?,
                          version = version + 1, updated_at = ?, updated_by = ?, commit_id = ?, auto_version_day = ?,
                          last_restore = ?' . ($removed !== null ? ', removed_hidden_values = ?' : '') . '
                      WHERE id = ? AND version = ?', [
            $json, $meta['title'], $meta['date'], (int) $version['item_count'], (int) $version['total_duration'],
            $version['day_count'] !== null ? (int) $version['day_count'] : null, $now, $userId, $commitId,
            history_today(iso_to_ts($now)), $lastRestore, ...($removed !== null ? [$removed === '' ? null : $removed] : []),
            $sessionId, (int) $current['version'],
        ])->rowCount();
        if ($changed !== 1) {
            session_conflict($sessionId, $userId);
        }
        unset($json);
        // Offene Einträge fassen nicht über eine Wiederherstellung hinweg zusammen.
        q('UPDATE session_activity SET mergeable = 0 WHERE session_id = ? AND mergeable = 1', [$sessionId]);
        activity_record($sessionId, $actor, 'version', [['type' => 'version.restored', 'version' => version_ref_out($version)]], $now, false);
        attachments_sync_references($sessionId);
        return ['unchanged' => false, 'beforeRestoreId' => $beforeId, 'skippedFields' => $skipped];
    });
}

/**
 * Was eine Wiederherstellung für die lesende Person ändern würde (aktueller
 * Stand → Version), beide Seiten so geschwärzt, wie sie sie sehen darf, und
 * ob sie wiederherstellen darf (Ausweitung eingeschränkter Felder → nein).
 *
 * @param array<string,mixed> $session Zeile (id, owner_id, data_json)
 * @param array<string,mixed> $version Zeile mit data_blob
 * @return array{changes: list<array<string,mixed>>, changeCount: int, restore: array{allowed: bool, reason: ?string}}
 */
function history_version_compare(array $session, array $version, int $viewerId): array
{
    $sessionId = (string) $session['id'];
    $isOwner = (int) $session['owner_id'] === $viewerId;
    $currentJson = (string) $session['data_json'];
    $versionJson = version_json($version);
    // Beide Stände im aktuellen Format (plan_upgrade.php): Der Vergleich zeigt nur echte Unterschiede.
    $current = plan_data_decoded($currentJson);
    $then = plan_data_decoded($versionJson);
    if (!$current instanceof stdClass || !$then instanceof stdClass) {
        return ['changes' => [], 'changeCount' => 0, 'restore' => ['allowed' => true, 'reason' => null]];
    }
    $allowed = true;
    if (!$isOwner && (field_visibility_in_json($currentJson) || field_visibility_in_json($versionJson))) {
        // Dürfte die Person wiederherstellen? Dieselbe Prüfung wie beim Speichern, ohne zu schreiben.
        $incoming = plan_data_decoded($versionJson);
        $stored = plan_data_decoded($currentJson);
        $extraHidden = [];
        version_restore_incoming($incoming, $stored, $viewerId, $skipped, $extraHidden);
        $removedRaw = q_val('SELECT removed_hidden_values FROM sessions WHERE id = ?', [$sessionId]);
        $tombstones = removed_hidden_values_decode(is_string($removedRaw) ? $removedRaw : null, time());
        session_merge_hidden_fields($stored, $incoming, $viewerId, $tombstones, $extraHidden);
        $allowed = session_visibility_violation($stored, $incoming, (int) $session['owner_id']) === null;
        unset($incoming, $stored, $tombstones);
        $hidden = history_hidden_field_ids($then, $current, $viewerId);
        history_redact_fields($current, field_audience($current, $viewerId), $hidden);
        history_redact_fields($then, field_audience($then, $viewerId), $hidden);
    } elseif (!$isOwner) {
        // Ohne Einschränkungen sieht jede Person dasselbe (Werte ohne Feld fallen weg).
        history_redact_fields($current, field_audience($current, $viewerId), []);
        history_redact_fields($then, field_audience($then, $viewerId), []);
    }
    unset($currentJson, $versionJson);
    $records = history_records_merge([], history_diff($current, $then));
    unset($current, $then);
    $members = history_member_ids($sessionId, (int) $session['owner_id']);
    $users = history_users(history_record_user_ids($records));
    $changes = [];
    foreach (array_slice($records, 0, HISTORY_COMPARE_MAX) as $r) {
        $changes[] = history_record_resolve($r, $users, $members);
    }
    return [
        'changes' => $changes,
        'changeCount' => count($records),
        'restore' => ['allowed' => $allowed, 'reason' => $allowed ? null : 'visibility_owner_only'],
    ];
}

/**
 * Name einer Version prüfen: getrimmt, ≤ 100 Zeichen, ohne Steuerzeichen;
 * leer → null. Fehler als 422 fields.name.
 */
function version_name_from_body(mixed $value): ?string
{
    if ($value === null) {
        return null;
    }
    if (!is_string($value)) {
        fail_validation(['name' => 'Der Name muss Text sein.']);
    }
    $value = trim($value);
    if (has_control_chars($value)) {
        fail_validation(['name' => 'Der Name enthält ungültige Zeichen.']);
    }
    if (mb_strlen($value) > 100) {
        fail_validation(['name' => 'Der Name darf höchstens 100 Zeichen lang sein.']);
    }
    return $value === '' ? null : $value;
}

// ── Anhänge, die Versionen festhalten ────────────────────────────────────────

/**
 * Welche der Anhänge einer Session eine gespeicherte Version festhält.
 *
 * @param list<string> $ids
 * @return array<string,true>
 */
function attachments_held_by_versions(string $sessionId, array $ids): array
{
    $held = [];
    foreach (array_chunk(array_values(array_unique($ids)), 200) as $chunk) {
        $rows = q_all('SELECT DISTINCT attachment_id FROM session_version_attachments WHERE session_id = ? AND attachment_id IN ('
            . implode(', ', array_fill(0, count($chunk), '?')) . ')', [$sessionId, ...$chunk]);
        foreach ($rows as $row) {
            $held[(string) $row['attachment_id']] = true;
        }
    }
    return $held;
}

// ── Aufräumen (ohne Cron) ────────────────────────────────────────────────────

/**
 * Aufräumen des Verlaufs: Aktivität älter als SP_ACTIVITY_RETENTION_DAYS,
 * mehr als 5000 Einträge je Session, Ausdünnen automatischer Versionen
 * (älter als 90 Tage: eine je Woche). $all = alles (CLI), sonst eine kleine
 * Runde (nebenbei). Jede Runde in eigenen kurzen Transaktionen.
 *
 * @return array{activity: int, versions: int}
 */
function history_cleanup(bool $all = false): array
{
    $counts = ['activity' => 0, 'versions' => 0];
    $batch = HISTORY_CLEANUP_BATCH;
    $days = sp_activity_retention_days();
    if ($days > 0) {
        $cutoff = now_iso(time() - $days * 86400);
        do {
            $ids = array_map('intval', array_column(q_all('SELECT id FROM session_activity WHERE updated_at < ? ORDER BY updated_at LIMIT '
                . $batch, [$cutoff]), 'id'));
            $counts['activity'] += db_tx(static fn (): int => history_delete_ids('session_activity', $ids));
        } while ($all && count($ids) === $batch);
    }
    if ($all) {
        $over = q_all('SELECT session_id FROM session_activity GROUP BY session_id HAVING COUNT(*) > ' . SP_ACTIVITY_MAX_PER_SESSION);
        foreach ($over as $row) {
            do {
                $before = (int) q_val('SELECT COUNT(*) FROM session_activity WHERE session_id = ?', [(string) $row['session_id']]);
                db_tx(static fn () => activity_enforce_cap((string) $row['session_id']));
                $after = (int) q_val('SELECT COUNT(*) FROM session_activity WHERE session_id = ?', [(string) $row['session_id']]);
                $counts['activity'] += $before - $after;
            } while ($after > SP_ACTIVITY_MAX_PER_SESSION && $after < $before);
        }
    }
    $kinds = SP_VERSION_KINDS_THINNED;
    $sql = 'SELECT session_id FROM session_versions WHERE created_at < ? AND kind IN ('
        . implode(', ', array_fill(0, count($kinds), '?')) . ') GROUP BY session_id HAVING COUNT(*) > 1';
    $sql .= $all ? '' : ' ORDER BY ' . (db_driver() === 'mysql' ? 'RAND()' : 'RANDOM()') . ' LIMIT 5';
    $now = now_iso();
    foreach (q_all($sql, [now_iso(time() - SP_VERSIONS_THIN_AFTER_DAYS * 86400), ...$kinds]) as $row) {
        $counts['versions'] += db_tx(static fn (): int => versions_thin((string) $row['session_id'], $now));
    }
    return $counts;
}

/** Wahrscheinlichkeit des Aufräumens nebenbei (Entwicklung: SP_DEV_HISTORY_CLEANUP_EVERY_WRITE=1 = immer). */
function history_cleanup_chance(): int
{
    return sp_is_dev() && sp_env('SP_DEV_HISTORY_CLEANUP_EVERY_WRITE') === '1' ? 1 : HISTORY_CLEANUP_CHANCE;
}

/** Gelegentliches Aufräumen nach Schreibzugriffen (statt Cron); Fehler werden nur protokolliert. */
function history_cleanup_opportunistic(): void
{
    if (random_int(1, history_cleanup_chance()) !== 1) {
        return;
    }
    try {
        history_cleanup();
    } catch (Throwable $e) {
        error_log('[sessionplan] Aufräumen des Verlaufs fehlgeschlagen: ' . $e->getMessage());
    }
}
