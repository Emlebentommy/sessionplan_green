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
 * `ever_referenced` = 1, sobald `data` den Anhang einmal erwähnt hat: Uploads,
 * die nie verwendet wurden, haben eine eigene, kürzere Karenzzeit
 * (attachment_upload_grace_seconds()).
 */

declare(strict_types=1);

/** Höchstzahl an Anhängen je Session (inkl. noch nicht aufgeräumter). */
const SP_ATTACHMENT_MAX_PER_SESSION = 500;
/**
 * Höchstzahl an Anhang-Zeilen über alle Sessions einer Owner-Person (Kopien
 * zählen einzeln, auch wenn sie keinen Speicher kosten). Hält die Abfragen der
 * Kontingentprüfung, die unter dem globalen Blob-Lock laufen, kurz.
 */
const SP_ATTACHMENT_MAX_PER_OWNER = 10000;
/**
 * Karenzzeit für Uploads, die `data` nie erwähnt hat: so lang wie die
 * allgemeine Karenzzeit, aber mindestens 1 Stunde (bis zum ersten Speichern
 * darf nichts verschwinden) und höchstens 24 Stunden (Bearbeitende sollen das
 * Kontingent der Owner-Person nicht tagelang mit unbenutzten Dateien füllen).
 */
const SP_ATTACHMENT_UPLOAD_GRACE_MIN = 3600;
const SP_ATTACHMENT_UPLOAD_GRACE_MAX = 86400;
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

/** @return array{attachmentMaxBytes: int, sessionQuotaBytes: int, ownerQuotaBytes: int, maxAttachmentsPerSession: int, maxAttachmentsPerOwner: int} */
function attachment_limits_out(): array
{
    return [
        'attachmentMaxBytes' => attachment_max_bytes(),
        'sessionQuotaBytes' => sp_attachment_session_quota(),
        'ownerQuotaBytes' => sp_attachment_user_quota(),
        'maxAttachmentsPerSession' => SP_ATTACHMENT_MAX_PER_SESSION,
        'maxAttachmentsPerOwner' => SP_ATTACHMENT_MAX_PER_OWNER,
    ];
}

/** Karenzzeit (Sekunden) für Uploads, die `data` nie erwähnt hat. */
function attachment_upload_grace_seconds(): int
{
    return max(SP_ATTACHMENT_UPLOAD_GRACE_MIN, min(sp_attachment_grace_seconds(), SP_ATTACHMENT_UPLOAD_GRACE_MAX));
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
    return q_one('SELECT id, blob_sha256, name, mime, size, created_by, unreferenced_since, ever_referenced
                  FROM attachments WHERE session_id = ? AND id = ?'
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
            ? user_ref_out((int) $row['created_by'], (string) $row['created_by_name'], $row['created_by_avatar'] ?? null)
            : null,
        'referenced' => $row['unreferenced_since'] === null,
        // Eine gespeicherte Version hält den Anhang fest (history.php); er bleibt, solange es sie gibt.
        'inVersions' => (bool) (int) ($row['in_versions'] ?? 0),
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

/** Anzahl der Anhang-Zeilen in Sessions dieser Person (Kopien einzeln gezählt). */
function attachment_owner_count(int $ownerId): int
{
    return (int) q_val('SELECT COUNT(*) FROM attachments a JOIN sessions s ON s.id = a.session_id
                        WHERE s.owner_id = ?', [$ownerId]);
}

function attachment_owner_has_blob(int $ownerId, string $sha256): bool
{
    return q_val('SELECT 1 FROM attachments a JOIN sessions s ON s.id = a.session_id
                  WHERE s.owner_id = ? AND a.blob_sha256 = ? LIMIT 1', [$ownerId, $sha256]) !== null;
}

function attachment_session_has_blob(string $sessionId, string $sha256): bool
{
    return q_val('SELECT 1 FROM attachments WHERE session_id = ? AND blob_sha256 = ? LIMIT 1', [$sessionId, $sha256]) !== null;
}

function attachment_owner_rows_error(): string
{
    return 'Alle Sessions einer Person zusammen können höchstens ' . number_format(SP_ATTACHMENT_MAX_PER_OWNER, 0, ',', '.')
        . ' Anhänge haben (auch Kopien zählen).';
}

/**
 * Fehlermeldung, falls ein weiterer Anhang ($size Byte, Hash $sha256 oder
 * null = unbekannt, zählt dann voll) ein Kontingent überschreiten würde.
 * Abgelaufene, noch nicht aufgeräumte Anhänge zählen mit.
 *
 * Gleiche Dateien zählen beim Owner-Kontingent einmal. Lädt jemand anderes
 * als die Owner-Person hoch ($byOwner = false), gilt das nur innerhalb
 * dieser Session: sonst verriete die Entscheidung (am Kontingentrand), ob die
 * Owner-Person eine bestimmte Datei in einer anderen, privaten Session hat.
 */
function attachment_quota_error(string $sessionId, int $ownerId, int $size, ?string $sha256, bool $byOwner = true): ?string
{
    if (attachment_session_count($sessionId) >= SP_ATTACHMENT_MAX_PER_SESSION) {
        return 'Eine Session kann höchstens ' . SP_ATTACHMENT_MAX_PER_SESSION . ' Anhänge haben.';
    }
    if (attachment_owner_count($ownerId) >= SP_ATTACHMENT_MAX_PER_OWNER) {
        return attachment_owner_rows_error();
    }
    $sessionQuota = sp_attachment_session_quota();
    if ($sessionQuota > 0 && attachment_session_bytes($sessionId) + $size > $sessionQuota) {
        return 'Die Anhänge einer Session dürfen zusammen höchstens ' . format_bytes($sessionQuota) . ' groß sein.';
    }
    $userQuota = sp_attachment_user_quota();
    if ($userQuota > 0) {
        $known = $sha256 !== null && ($byOwner
            ? attachment_owner_has_blob($ownerId, $sha256)
            : attachment_session_has_blob($sessionId, $sha256));
        $extra = $known ? 0 : $size;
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
    } elseif (attachment_owner_count($ownerId) > SP_ATTACHMENT_MAX_PER_OWNER) {
        $error = attachment_owner_rows_error();
    } elseif ($sessionQuota > 0 && attachment_session_bytes($sessionId) > $sessionQuota) {
        $error = 'Die Anhänge einer Session dürfen zusammen höchstens ' . format_bytes($sessionQuota) . ' groß sein.';
    } elseif ($userQuota > 0 && attachment_owner_bytes($ownerId) > $userQuota) {
        $error = 'Die Anhänge würden deinen Speicherplatz für Anhänge überschreiten (höchstens ' . format_bytes($userQuota) . ').';
    }
    if ($error !== null) {
        fail_validation($field !== '' ? [$field => $error] : [], $error);
    }
}

/**
 * Stand der Owner-Kontingente einer Person (für den Vergleich vor/nach einer
 * Übertragung).
 *
 * @return array{bytes: int, rows: int}
 */
function attachment_owner_usage(int $ownerId): array
{
    return ['bytes' => attachment_owner_bytes($ownerId), 'rows' => attachment_owner_count($ownerId)];
}

/**
 * Prüft nach dem Übertragen einer Session (innerhalb der Transaktion, unter
 * blob_locked()), ob ihre Anhänge die Kontingente der neuen Owner-Person
 * überschreiten. Nur was die Übertragung hinzufügt, kann scheitern: Wer schon
 * über dem Kontingent ist, kann Sessions ohne neue Dateien weiter erhalten.
 *
 * @param array{bytes: int, rows: int} $before attachment_owner_usage() vor der Übertragung
 */
function attachment_quota_check_after_transfer(int $targetId, array $before): void
{
    $after = attachment_owner_usage($targetId);
    $userQuota = sp_attachment_user_quota();
    $error = null;
    if ($after['rows'] > $before['rows'] && $after['rows'] > SP_ATTACHMENT_MAX_PER_OWNER) {
        $error = attachment_owner_rows_error();
    } elseif ($userQuota > 0 && $after['bytes'] > $before['bytes'] && $after['bytes'] > $userQuota) {
        $error = 'Die Anhänge dieser Session passen nicht mehr in den Speicherplatz für Anhänge dieser Person (höchstens '
            . format_bytes($userQuota) . ').';
    }
    if ($error !== null) {
        fail_validation(['userId' => $error], $error);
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
 *
 * h_session_put() ruft das in derselben Transaktion wie das Speichern auf
 * (blob_locked() ist verschachtelbar): Daten und Verweise ändern sich nur
 * gemeinsam.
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
            q('UPDATE attachments SET unreferenced_since = NULL, ever_referenced = 1 WHERE session_id = ? AND id IN ('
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
        $copied += q('INSERT INTO attachments (session_id, id, blob_sha256, name, mime, size, created_at, created_by,
                                               unreferenced_since, ever_referenced)
                      SELECT ?, id, blob_sha256, name, mime, size, ?, ?, NULL, 1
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
 * Löscht unbenutzte Anhänge einer Session – vorher werden die gespeicherten
 * Daten unter dem Lock gegengeprüft: Erwähnt `data` einen Anhang doch (etwa
 * weil ein Abgleich ausgefallen ist oder ein Speichern ihn gerade wieder
 * verwendet), wird er als verwendet markiert statt gelöscht. Danach werden
 * Dateien freigegeben, auf die nichts mehr verweist.
 *
 * Auswahl: `$attachmentId` (ein Anhang), `$createdBy` (Uploads dieser
 * Person), `$neverReferencedOnly` (nur Uploads, die `data` nie erwähnt hat).
 *
 * @return list<string> IDs der gelöschten Anhänge
 */
function attachments_delete_unreferenced(
    string $sessionId,
    ?string $attachmentId = null,
    ?int $createdBy = null,
    bool $neverReferencedOnly = false,
): array {
    $sql = 'SELECT id, blob_sha256 FROM attachments WHERE session_id = ? AND unreferenced_since IS NOT NULL';
    $params = [$sessionId];
    if ($attachmentId !== null) {
        $sql .= ' AND id = ?';
        $params[] = $attachmentId;
    }
    if ($createdBy !== null) {
        $sql .= ' AND created_by = ?';
        $params[] = $createdBy;
    }
    if ($neverReferencedOnly) {
        $sql .= ' AND ever_referenced = 0';
    }
    $deleted = blob_locked(static function () use ($sql, $params, $sessionId): array {
        $rows = q_all($sql, $params);
        return $rows === [] ? [] : attachments_delete_rows_checked([$sessionId => $rows]);
    });
    blob_release(array_map(static fn (array $row): string => (string) $row['blob_sha256'], $deleted));
    return array_map(static fn (array $row): string => (string) $row['id'], $deleted);
}

/**
 * Löscht die übergebenen Zeilen (je Session), außer `data` erwähnt sie noch –
 * die werden wieder als verwendet markiert – oder eine gespeicherte Version
 * hält sie fest (session_version_attachments, history.php): die bleiben, bis
 * es keine solche Version mehr gibt. Nur unter blob_locked() aufrufen.
 *
 * @param array<string, list<array<string,mixed>>> $rowsBySession
 * @return list<array<string,mixed>> gelöschte Zeilen (mit blob_sha256)
 */
function attachments_delete_rows_checked(array $rowsBySession): array
{
    $deleted = [];
    foreach ($rowsBySession as $sessionId => $rows) {
        $sessionId = (string) $sessionId;
        $json = q_val('SELECT data_json FROM sessions WHERE id = ?', [$sessionId]);
        $referenced = is_string($json) ? array_flip(attachment_ids_in_json($json)) : [];
        unset($json);
        $held = attachments_held_by_versions($sessionId, array_map(static fn (array $row): string => (string) $row['id'], $rows));
        foreach ($rows as $row) {
            if (isset($held[(string) $row['id']])) {
                continue;
            }
            if (isset($referenced[(string) $row['id']])) {
                q('UPDATE attachments SET unreferenced_since = NULL, ever_referenced = 1 WHERE session_id = ? AND id = ?',
                    [$sessionId, $row['id']]);
                continue;
            }
            q('DELETE FROM attachments WHERE session_id = ? AND id = ?', [$sessionId, $row['id']]);
            $deleted[] = $row;
        }
    }
    return $deleted;
}

/**
 * Löscht Anhänge, deren Karenzzeit abgelaufen ist (höchstens $limit Kandidaten
 * je Aufruf; Gegenprobe mit `data` wie bei attachments_delete_unreferenced()),
 * und danach deren Dateien, sofern nichts mehr auf sie verweist.
 * Karenzzeit: SP_ATTACHMENT_GRACE_HOURS für Anhänge, die `data` einmal
 * erwähnt hat; attachment_upload_grace_seconds() für nie verwendete Uploads.
 * `more` = es könnte weitere Kandidaten geben.
 *
 * @return array{attachments: int, blobs: int, more: bool}
 */
function attachments_gc(int $limit = SP_ATTACHMENT_GC_BATCH): array
{
    $limit = max(1, $limit);
    $cutoff = now_iso(time() - sp_attachment_grace_seconds());
    $uploadCutoff = now_iso(time() - attachment_upload_grace_seconds());
    [$deleted, $candidates] = blob_locked(static function () use ($cutoff, $uploadCutoff, $limit): array {
        // Die erste Bedingung (spätere der beiden Grenzen) erlaubt den Index. Anhänge, die eine
        // gespeicherte Version festhält, sind keine Kandidaten (sonst blockierten sie den Anfang der Liste).
        $rows = q_all('SELECT session_id, id, blob_sha256 FROM attachments
                       WHERE unreferenced_since < ?
                         AND ((ever_referenced = 1 AND unreferenced_since < ?)
                           OR (ever_referenced = 0 AND unreferenced_since < ?))
                         AND NOT EXISTS (SELECT 1 FROM session_version_attachments h
                                         WHERE h.session_id = attachments.session_id AND h.attachment_id = attachments.id)
                       ORDER BY unreferenced_since LIMIT ' . $limit, [max($cutoff, $uploadCutoff), $cutoff, $uploadCutoff]);
        $bySession = [];
        foreach ($rows as $row) {
            $bySession[(string) $row['session_id']][] = $row;
        }
        return [attachments_delete_rows_checked($bySession), count($rows)];
    });
    $blobs = blob_release(array_map(static fn (array $row): string => (string) $row['blob_sha256'], $deleted));
    return ['attachments' => count($deleted), 'blobs' => $blobs, 'more' => $candidates >= $limit];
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
