<?php
/**
 * Anhänge an Sessions (Feldtyp "Datei"): erlaubte Typen, Dateinamen,
 * Kontingente, Verweisabgleich mit den Session-Daten, Kopieren und
 * Aufräumen. Die Dateien selbst liegen in der Blob-Ablage (blobs.php).
 *
 * Eine Zeile in `attachments` gehört zu genau einer Session (PK session_id,
 * id). Kopien einer Session behalten die Anhang-IDs, damit `data` gültig
 * bleibt. `unreferenced_since` ist gesetzt, solange `data` den Anhang nicht
 * (mehr) erwähnt – frische Uploads bis zum nächsten Speichern, entfernte
 * Anhänge bis zum Ablauf der Karenzzeit (Rückgängig, Konfliktkopien).
 */

declare(strict_types=1);

/** Höchstzahl an Anhängen je Session (inkl. noch nicht aufgeräumter). */
const SP_ATTACHMENT_MAX_PER_SESSION = 500;
/** Maximale Länge des gespeicherten Dateinamens in Byte (UTF-8). */
const SP_ATTACHMENT_NAME_MAX_BYTES = 200;
/** Abgelaufene Anhänge je GC-Lauf (die CLI wiederholt, bis nichts mehr übrig ist). */
const SP_ATTACHMENT_GC_BATCH = 200;
/** Wahrscheinlichkeit 1/N, mit der ein Speichern (PUT) nebenbei aufräumt. */
const SP_ATTACHMENT_GC_CHANCE = 50;

const SP_ATTACHMENT_ZIP_MAGIC = ["PK\x03\x04", "PK\x05\x06"];
const SP_ATTACHMENT_OLE_MAGIC = ["\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1"];
const SP_ATTACHMENT_OLE_DETECT = ['application/x-ole-storage', 'application/CDFV2', 'application/vnd.ms-office', 'application/octet-stream'];
const SP_ATTACHMENT_ZIP_DETECT = ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'];

const SP_MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SP_MIME_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SP_MIME_PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const SP_MIME_ODT = 'application/vnd.oasis.opendocument.text';
const SP_MIME_ODS = 'application/vnd.oasis.opendocument.spreadsheet';
const SP_MIME_ODP = 'application/vnd.oasis.opendocument.presentation';

/**
 * Erlaubte Dateiendungen. `mime` wird gespeichert und ausgeliefert, `detect`
 * sind die akzeptierten Ergebnisse von finfo ('text' = Textdatei, siehe
 * attachment_is_text_type()), `magic` optionale Pflicht-Anfänge der Datei
 * (für Container-Formate, die finfo nur als ZIP/OLE erkennt).
 *
 * @var array<string, array{mime: string, detect: list<string>|string, magic?: list<string>}>
 */
const SP_ATTACHMENT_TYPES = [
    'pdf' => ['mime' => 'application/pdf', 'detect' => ['application/pdf']],
    'png' => ['mime' => 'image/png', 'detect' => ['image/png']],
    'jpg' => ['mime' => 'image/jpeg', 'detect' => ['image/jpeg']],
    'jpeg' => ['mime' => 'image/jpeg', 'detect' => ['image/jpeg']],
    'gif' => ['mime' => 'image/gif', 'detect' => ['image/gif']],
    'webp' => ['mime' => 'image/webp', 'detect' => ['image/webp']],
    'txt' => ['mime' => 'text/plain', 'detect' => 'text'],
    'csv' => ['mime' => 'text/plain', 'detect' => 'text'],
    'md' => ['mime' => 'text/plain', 'detect' => 'text'],
    'docx' => ['mime' => SP_MIME_DOCX, 'detect' => [SP_MIME_DOCX, ...SP_ATTACHMENT_ZIP_DETECT], 'magic' => SP_ATTACHMENT_ZIP_MAGIC],
    'xlsx' => ['mime' => SP_MIME_XLSX, 'detect' => [SP_MIME_XLSX, ...SP_ATTACHMENT_ZIP_DETECT], 'magic' => SP_ATTACHMENT_ZIP_MAGIC],
    'pptx' => ['mime' => SP_MIME_PPTX, 'detect' => [SP_MIME_PPTX, ...SP_ATTACHMENT_ZIP_DETECT], 'magic' => SP_ATTACHMENT_ZIP_MAGIC],
    'odt' => ['mime' => SP_MIME_ODT, 'detect' => [SP_MIME_ODT, ...SP_ATTACHMENT_ZIP_DETECT], 'magic' => SP_ATTACHMENT_ZIP_MAGIC],
    'ods' => ['mime' => SP_MIME_ODS, 'detect' => [SP_MIME_ODS, ...SP_ATTACHMENT_ZIP_DETECT], 'magic' => SP_ATTACHMENT_ZIP_MAGIC],
    'odp' => ['mime' => SP_MIME_ODP, 'detect' => [SP_MIME_ODP, ...SP_ATTACHMENT_ZIP_DETECT], 'magic' => SP_ATTACHMENT_ZIP_MAGIC],
    'doc' => ['mime' => 'application/msword', 'detect' => ['application/msword', ...SP_ATTACHMENT_OLE_DETECT], 'magic' => SP_ATTACHMENT_OLE_MAGIC],
    'xls' => ['mime' => 'application/vnd.ms-excel', 'detect' => ['application/vnd.ms-excel', ...SP_ATTACHMENT_OLE_DETECT], 'magic' => SP_ATTACHMENT_OLE_MAGIC],
    'ppt' => ['mime' => 'application/vnd.ms-powerpoint', 'detect' => ['application/vnd.ms-powerpoint', ...SP_ATTACHMENT_OLE_DETECT], 'magic' => SP_ATTACHMENT_OLE_MAGIC],
    'zip' => ['mime' => 'application/zip', 'detect' => [
        ...SP_ATTACHMENT_ZIP_DETECT, SP_MIME_DOCX, SP_MIME_XLSX, SP_MIME_PPTX, SP_MIME_ODT, SP_MIME_ODS, SP_MIME_ODP,
    ], 'magic' => SP_ATTACHMENT_ZIP_MAGIC],
];

/** Textartige finfo-Ergebnisse, die trotz "text/…" nie als Text durchgehen (aktive Inhalte). */
const SP_ATTACHMENT_TEXT_DENY = [
    'text/html', 'text/xml', 'text/x-php', 'text/javascript', 'text/x-javascript', 'text/ecmascript', 'text/x-ecmascript',
];

const SP_ATTACHMENT_TYPES_HINT = 'Erlaubt sind PDF, Bilder (PNG, JPEG, GIF, WebP), Text (TXT, CSV, MD), '
    . 'Office-Dokumente (DOCX, XLSX, PPTX, ODT, ODS, ODP, DOC, XLS, PPT) und ZIP.';

// ── Konfiguration ────────────────────────────────────────────────────────────

/**
 * Wirksame Höchstgröße je Datei in Byte: SP_ATTACHMENT_MAX_BYTES, begrenzt
 * durch upload_max_filesize und post_max_size (minus 64 KB für den Rest des
 * Formulars). 0 = Uploads aus – auch wenn file_uploads in PHP aus ist oder
 * die Erweiterung fileinfo fehlt (ohne sie lässt sich der Inhalt nicht prüfen).
 */
function attachment_max_bytes(): int
{
    $configured = sp_attachment_max_bytes_setting();
    if ($configured <= 0 || !filter_var(ini_get('file_uploads'), FILTER_VALIDATE_BOOLEAN) || !class_exists('finfo')) {
        return 0;
    }
    $limits = [$configured];
    $upload = sp_parse_bytes(ini_get('upload_max_filesize')) ?? 0;
    if ($upload > 0) {
        $limits[] = $upload;
    }
    $post = sp_parse_bytes(ini_get('post_max_size')) ?? 0;
    if ($post > 0) {
        $limits[] = max(0, $post - 64 * 1024);
    }
    return max(0, min($limits));
}

/** @return array{attachmentMaxBytes: int, sessionQuotaBytes: int, ownerQuotaBytes: int, maxAttachmentsPerSession: int} */
function attachment_limits_out(): array
{
    return [
        'attachmentMaxBytes' => attachment_max_bytes(),
        'sessionQuotaBytes' => sp_attachment_session_quota(),
        'ownerQuotaBytes' => sp_attachment_user_quota(),
        'maxAttachmentsPerSession' => SP_ATTACHMENT_MAX_PER_SESSION,
    ];
}

// ── IDs, Namen, Typen ────────────────────────────────────────────────────────

/** 422 mit der Meldung im Feld `file` und als Hauptmeldung. */
function fail_file(string $message): never
{
    fail_validation(['file' => $message], $message);
}

function is_attachment_id(mixed $value): bool
{
    return is_string($value) && preg_match('/^[A-Za-z0-9]{16}$/', $value) === 1;
}

function new_attachment_id(string $sessionId): string
{
    for ($i = 0; $i < 10; $i++) {
        $id = random_base62(16);
        if (q_val('SELECT id FROM attachments WHERE session_id = ? AND id = ?', [$sessionId, $id]) === null) {
            return $id;
        }
    }
    throw new RuntimeException('Konnte keine freie Anhang-ID erzeugen.');
}

/**
 * Bereinigt einen Dateinamen für Speicherung und Anzeige: nur der letzte
 * Pfadteil, gültiges UTF-8, ohne Steuer-/Formatzeichen (auch keine
 * Bidi-Overrides), Leerraum zusammengefasst, ohne Punkte/Leerzeichen am Rand,
 * höchstens 200 Byte (die Endung bleibt erhalten). Leer → "Datei.<endung>".
 */
function attachment_sanitize_name(string $raw): string
{
    // Browser kodieren " sowie CR/LF in multipart-Dateinamen als %22/%0D/%0A
    // (WHATWG); PHP dekodiert das nicht.
    $name = str_ireplace(['%22', '%0D', '%0A'], ['"', '', ''], $raw);
    $name = str_replace('\\', '/', $name);
    $slash = strrpos($name, '/');
    if ($slash !== false) {
        $name = substr($name, $slash + 1);
    }
    if (!mb_check_encoding($name, 'UTF-8')) {
        $name = mb_scrub($name, 'UTF-8');
    }
    $name = preg_replace('/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}]+/u', '', $name) ?? '';
    $name = trim(preg_replace('/[\s\p{Zs}]+/u', ' ', $name) ?? '');

    $base = $name;
    $extension = '';
    $dot = strrpos($name, '.');
    if ($dot !== false && preg_match('/^[A-Za-z0-9]{1,10}$/', substr($name, $dot + 1))) {
        $base = substr($name, 0, $dot);
        $extension = substr($name, $dot + 1);
    }
    $base = trim($base, ' .');
    $maxBase = SP_ATTACHMENT_NAME_MAX_BYTES - ($extension !== '' ? strlen($extension) + 1 : 0);
    if (strlen($base) > $maxBase) {
        $base = rtrim(mb_strcut($base, 0, $maxBase, 'UTF-8'), ' .');
    }
    if ($base === '') {
        $base = 'Datei';
    }
    return $extension !== '' ? $base . '.' . $extension : $base;
}

function attachment_extension(string $name): string
{
    $dot = strrpos($name, '.');
    return $dot === false ? '' : strtolower(substr($name, $dot + 1));
}

function attachment_is_text_type(string $detected): bool
{
    if (in_array($detected, SP_ATTACHMENT_TEXT_DENY, true)) {
        return false;
    }
    return str_starts_with($detected, 'text/') || in_array($detected, ['application/csv', 'application/json'], true);
}

/**
 * Prüft den Inhalt per finfo (nie den vom Browser gemeldeten Typ) gegen die
 * Endung und liefert den zu speichernden MIME-Typ. Sonst 422 fields.file.
 */
function attachment_detect_type(string $path, string $name): string
{
    $extension = attachment_extension($name);
    $type = SP_ATTACHMENT_TYPES[$extension] ?? null;
    if ($type === null) {
        fail_file(($extension === '' ? 'Dateien ohne Endung sind nicht erlaubt. ' : 'Dateien vom Typ „.' . $extension . '“ sind nicht erlaubt. ')
            . SP_ATTACHMENT_TYPES_HINT);
    }
    $size = filesize($path);
    if ($size === 0) {
        fail_file('Die Datei ist leer.');
    }
    $detected = (new finfo(FILEINFO_MIME_TYPE))->file($path);
    $detected = is_string($detected) ? $detected : '';
    $accepted = $type['detect'] === 'text' ? attachment_is_text_type($detected) : in_array($detected, $type['detect'], true);
    if ($accepted && isset($type['magic'])) {
        $head = (string) file_get_contents($path, false, null, 0, 8);
        $accepted = false;
        foreach ($type['magic'] as $magic) {
            if (str_starts_with($head, $magic)) {
                $accepted = true;
                break;
            }
        }
    }
    if (!$accepted) {
        fail_file('Der Inhalt der Datei passt nicht zur Endung „.' . $extension
            . '“ oder ist kein erlaubter Dateityp. ' . SP_ATTACHMENT_TYPES_HINT);
    }
    return $type['mime'];
}

// ── Lesen & Darstellen ───────────────────────────────────────────────────────

/**
 * Zeile für einen Download. Personen mit nur Leserecht (und der öffentliche
 * Link) sehen nur Anhänge, die `data` gerade erwähnt.
 *
 * @return array<string,mixed>|null
 */
function attachment_find(string $sessionId, string $attachmentId, bool $referencedOnly): ?array
{
    if (!is_attachment_id($attachmentId)) {
        return null;
    }
    return q_one('SELECT id, blob_sha256, name, mime, size FROM attachments WHERE session_id = ? AND id = ?'
        . ($referencedOnly ? ' AND unreferenced_since IS NULL' : ''), [$sessionId, $attachmentId]);
}

/** @param array<string,mixed> $row */
function attachment_ref_out(array $row): array
{
    return [
        'attachmentId' => (string) $row['id'],
        'name' => (string) $row['name'],
        'size' => (int) $row['size'],
        'mime' => (string) $row['mime'],
    ];
}

/** @param array<string,mixed> $row */
function attachment_info_out(array $row): array
{
    return attachment_ref_out($row) + [
        'createdAt' => (string) $row['created_at'],
        'createdBy' => $row['created_by'] !== null && $row['created_by_name'] !== null
            ? ['id' => (int) $row['created_by'], 'name' => (string) $row['created_by_name']]
            : null,
        'referenced' => $row['unreferenced_since'] === null,
    ];
}

/** @param array<string,mixed> $row */
function attachment_file_response(array $row): FileResponse
{
    return blob_file_response((string) $row['blob_sha256'], (string) $row['mime'], (string) $row['name']);
}

// ── Kontingente ──────────────────────────────────────────────────────────────

function attachment_session_bytes(string $sessionId): int
{
    return (int) (q_val('SELECT COALESCE(SUM(size), 0) FROM attachments WHERE session_id = ?', [$sessionId]) ?? 0);
}

function attachment_session_count(string $sessionId): int
{
    return (int) q_val('SELECT COUNT(*) FROM attachments WHERE session_id = ?', [$sessionId]);
}

/** Speicher aller Anhänge in Sessions dieser Person, jede Datei (Hash) einmal gezählt. */
function attachment_owner_bytes(int $ownerId): int
{
    return (int) (q_val('SELECT COALESCE(SUM(t.size), 0) FROM (
            SELECT a.blob_sha256, MAX(a.size) AS size
            FROM attachments a JOIN sessions s ON s.id = a.session_id
            WHERE s.owner_id = ?
            GROUP BY a.blob_sha256) t', [$ownerId]) ?? 0);
}

function attachment_owner_has_blob(int $ownerId, string $sha256): bool
{
    return q_val('SELECT 1 FROM attachments a JOIN sessions s ON s.id = a.session_id
                  WHERE s.owner_id = ? AND a.blob_sha256 = ? LIMIT 1', [$ownerId, $sha256]) !== null;
}

/**
 * Fehlermeldung, falls ein weiterer Anhang ($size Byte, Hash $sha256 oder
 * null = unbekannt, zählt dann voll) ein Kontingent überschreiten würde.
 * Abgelaufene, noch nicht aufgeräumte Anhänge zählen mit.
 */
function attachment_quota_error(string $sessionId, int $ownerId, int $size, ?string $sha256): ?string
{
    if (attachment_session_count($sessionId) >= SP_ATTACHMENT_MAX_PER_SESSION) {
        return 'Eine Session kann höchstens ' . SP_ATTACHMENT_MAX_PER_SESSION . ' Anhänge haben.';
    }
    $sessionQuota = sp_attachment_session_quota();
    if ($sessionQuota > 0 && attachment_session_bytes($sessionId) + $size > $sessionQuota) {
        return 'Die Anhänge einer Session dürfen zusammen höchstens ' . format_bytes($sessionQuota) . ' groß sein.';
    }
    $userQuota = sp_attachment_user_quota();
    if ($userQuota > 0) {
        $extra = $sha256 !== null && attachment_owner_has_blob($ownerId, $sha256) ? 0 : $size;
        if ($extra > 0 && attachment_owner_bytes($ownerId) + $extra > $userQuota) {
            return 'Der Speicherplatz für Anhänge der Person, der die Session gehört, ist erschöpft (höchstens '
                . format_bytes($userQuota) . ').';
        }
    }
    return null;
}

/**
 * Prüft nach dem Kopieren von Anhängen in eine Session alle Kontingente
 * (innerhalb der Transaktion: ein Fehler rollt die Kopie zurück).
 *
 * @param string $field Feldname für die Fehlermeldung in `fields` (leer = ohne fields)
 */
function attachment_quota_check_after_copy(string $sessionId, int $ownerId, string $field = ''): void
{
    $error = null;
    $sessionQuota = sp_attachment_session_quota();
    $userQuota = sp_attachment_user_quota();
    if (attachment_session_count($sessionId) > SP_ATTACHMENT_MAX_PER_SESSION) {
        $error = 'Eine Session kann höchstens ' . SP_ATTACHMENT_MAX_PER_SESSION . ' Anhänge haben.';
    } elseif ($sessionQuota > 0 && attachment_session_bytes($sessionId) > $sessionQuota) {
        $error = 'Die Anhänge einer Session dürfen zusammen höchstens ' . format_bytes($sessionQuota) . ' groß sein.';
    } elseif ($userQuota > 0 && attachment_owner_bytes($ownerId) > $userQuota) {
        $error = 'Die Anhänge würden deinen Speicherplatz für Anhänge überschreiten (höchstens ' . format_bytes($userQuota) . ').';
    }
    if ($error !== null) {
        fail_validation($field !== '' ? [$field => $error] : [], $error);
    }
}

// ── Verweise, Kopien, Aufräumen ──────────────────────────────────────────────

/**
 * Anhang-IDs, die im (von der API kodierten) JSON als "attachmentId": "…"
 * vorkommen. Das JSON ist kompakt kodiert; ein Schlüssel innerhalb eines
 * Strings wäre escaped (\") und zählt daher nicht.
 *
 * @return list<string>
 */
function attachment_ids_in_json(string $json): array
{
    if (!str_contains($json, '"attachmentId"')) {
        return [];
    }
    preg_match_all('/"attachmentId":"([A-Za-z0-9]{16})"/', $json, $m);
    return array_values(array_unique($m[1]));
}

function attachments_exist(string $sessionId): bool
{
    return q_val('SELECT 1 FROM attachments WHERE session_id = ? LIMIT 1', [$sessionId]) !== null;
}

/**
 * Gleicht `unreferenced_since` mit den aktuell gespeicherten Daten ab: Anhänge,
 * die `data` erwähnt, gelten als verwendet; die übrigen werden (falls noch
 * nicht geschehen) als unbenutzt markiert. Läuft unter dem Blob-Lock und liest
 * die Daten dort neu, damit sich überholende Speichervorgänge nicht
 * gegenseitig überschreiben. Kostet ohne Anhänge nur eine Abfrage.
 */
function attachments_sync_references(string $sessionId): void
{
    if (!attachments_exist($sessionId)) {
        return;
    }
    blob_locked(static function () use ($sessionId): void {
        $json = q_val('SELECT data_json FROM sessions WHERE id = ?', [$sessionId]);
        if (!is_string($json)) {
            return;
        }
        $referenced = array_flip(attachment_ids_in_json($json));
        unset($json);
        $rows = q_all('SELECT id, unreferenced_since FROM attachments WHERE session_id = ?', [$sessionId]);
        $now = now_iso();
        $mark = [];
        $unmark = [];
        foreach ($rows as $row) {
            $isReferenced = isset($referenced[(string) $row['id']]);
            if ($isReferenced && $row['unreferenced_since'] !== null) {
                $unmark[] = (string) $row['id'];
            } elseif (!$isReferenced && $row['unreferenced_since'] === null) {
                $mark[] = (string) $row['id'];
            }
        }
        foreach (array_chunk($unmark, 200) as $chunk) {
            q('UPDATE attachments SET unreferenced_since = NULL WHERE session_id = ? AND id IN ('
                . implode(', ', array_fill(0, count($chunk), '?')) . ')', [$sessionId, ...$chunk]);
        }
        foreach (array_chunk($mark, 200) as $chunk) {
            q('UPDATE attachments SET unreferenced_since = ? WHERE session_id = ? AND id IN ('
                . implode(', ', array_fill(0, count($chunk), '?')) . ')', [$now, $sessionId, ...$chunk]);
        }
    });
}

/**
 * Kopiert die Anhänge $ids von $fromSession nach $toSession (gleiche IDs,
 * gleiche Blobs – auf der Platte kostenlos). Mit $referencedOnly nur solche,
 * die in der Quelle gerade verwendet werden. Die Kopien gelten als verwendet.
 * Unter blob_locked() und in derselben Transaktion wie das Anlegen der
 * Ziel-Session aufrufen. Liefert die Anzahl kopierter Anhänge.
 *
 * @param list<string> $ids
 */
function attachments_copy(string $fromSession, string $toSession, array $ids, bool $referencedOnly, int $userId): int
{
    $ids = array_values(array_filter(array_unique($ids), 'is_attachment_id'));
    $copied = 0;
    $now = now_iso();
    foreach (array_chunk($ids, 200) as $chunk) {
        $copied += q('INSERT INTO attachments (session_id, id, blob_sha256, name, mime, size, created_at, created_by, unreferenced_since)
                      SELECT ?, id, blob_sha256, name, mime, size, ?, ?, NULL
                      FROM attachments
                      WHERE session_id = ? AND id IN (' . implode(', ', array_fill(0, count($chunk), '?')) . ')'
            . ($referencedOnly ? ' AND unreferenced_since IS NULL' : ''),
            [$toSession, $now, $userId, $fromSession, ...$chunk])->rowCount();
    }
    return $copied;
}

/**
 * Löscht eine Session samt Anhängen und gibt danach Dateien frei, auf die
 * nichts mehr verweist.
 */
function session_delete_with_attachments(string $sessionId): void
{
    $hashes = blob_locked(static function () use ($sessionId): array {
        $hashes = array_map(
            static fn (array $row): string => (string) $row['blob_sha256'],
            q_all('SELECT DISTINCT blob_sha256 FROM attachments WHERE session_id = ?', [$sessionId]),
        );
        q('DELETE FROM sessions WHERE id = ?', [$sessionId]); // attachments, shares, live: ON DELETE CASCADE
        return $hashes;
    });
    blob_release($hashes);
}

/**
 * Löscht Anhänge, die länger als die Karenzzeit unbenutzt sind (höchstens
 * $limit je Aufruf), und danach deren Dateien, sofern nichts mehr auf sie
 * verweist.
 *
 * @return array{attachments: int, blobs: int}
 */
function attachments_gc(int $limit = SP_ATTACHMENT_GC_BATCH): array
{
    $cutoff = now_iso(time() - sp_attachment_grace_seconds());
    $rows = blob_locked(static function () use ($cutoff, $limit): array {
        $rows = q_all('SELECT session_id, id, blob_sha256 FROM attachments
                       WHERE unreferenced_since IS NOT NULL AND unreferenced_since < ?
                       ORDER BY unreferenced_since LIMIT ' . max(1, $limit), [$cutoff]);
        foreach ($rows as $row) {
            q('DELETE FROM attachments WHERE session_id = ? AND id = ?', [$row['session_id'], $row['id']]);
        }
        return $rows;
    });
    $blobs = blob_release(array_map(static fn (array $row): string => (string) $row['blob_sha256'], $rows));
    return ['attachments' => count($rows), 'blobs' => $blobs];
}

/** Gelegentliches Aufräumen nebenbei; Fehler werden nur protokolliert. */
function attachments_gc_opportunistic(): void
{
    if (random_int(1, SP_ATTACHMENT_GC_CHANCE) !== 1) {
        return;
    }
    try {
        attachments_gc();
    } catch (Throwable $e) {
        error_log('[sessionplan] Aufräumen der Anhänge fehlgeschlagen: ' . $e->getMessage());
    }
}
