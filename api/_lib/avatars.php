<?php
/**
 * Profilbilder von Personen.
 *
 * - Das Bild wird im Browser quadratisch zugeschnitten und neu kodiert
 *   (256 × 256, WebP oder PNG); der Server vertraut dem trotzdem nicht: Er
 *   nimmt nur PNG, JPEG und WebP bis SP_AVATAR_MAX_BYTES an und prüft Typ
 *   (finfo + getimagesizefromstring + Signatur), Aufbau (keine Daten nach
 *   dem Bildende, keine Animation, keine EXIF-/XMP-Metadaten, keine
 *   eingebetteten HTML-/Skript-Marker) und Maße (SP_AVATAR_MIN_SIDE bis
 *   SP_AVATAR_MAX_SIDE). Es wird nichts dekodiert (keine Dekompressionsbomben,
 *   kein GD nötig).
 * - Ablage über blobs.php (inhaltsadressiert, dedupliziert); users.avatar_sha256
 *   steht in SP_BLOB_REFERENCES, damit `gc-attachments --full` Profilbilder
 *   nie löscht. Ersetzen, Entfernen und Löschen der Person geben den alten
 *   Blob nach dem Commit frei (blob_release()).
 * - Auslieferung nur an angemeldete Personen (GET /api/users/{id}/avatar),
 *   nie über öffentliche Links. Die URL trägt die Version (Anfang des
 *   SHA-256) als ?v=, passende Anfragen sind ein Jahr cachebar.
 */

declare(strict_types=1);

/** Größte erlaubte Datei (Byte). */
const SP_AVATAR_MAX_BYTES = 512 * 1024;
/** Größte erlaubte Seitenlänge (px); Quadrat wird nicht erzwungen. */
const SP_AVATAR_MAX_SIDE = 1024;
/** Kleinste erlaubte Seitenlänge (px). */
const SP_AVATAR_MIN_SIDE = 16;
/** Uploads je Person und Rate-Limit-Fenster (15 Minuten). */
const SP_AVATAR_UPLOADS_PER_WINDOW = 30;
/** Cache-Control für Anfragen mit passender Version (?v=). */
const SP_AVATAR_CACHE_IMMUTABLE = 'private, max-age=31536000, immutable';

/** Erlaubte Typen: MIME => Dateiendung (für den Dateinamen der Auslieferung). */
const SP_AVATAR_TYPES = [
    'image/png' => 'png',
    'image/jpeg' => 'jpg',
    'image/webp' => 'webp',
];

const SP_AVATAR_MSG_TYPE = 'Erlaubt sind nur PNG-, JPEG- und WebP-Bilder.';
const SP_AVATAR_MSG_CORRUPT = 'Das Bild ist beschädigt oder enthält zusätzliche Daten.';
const SP_AVATAR_MSG_ANIMATED = 'Animierte Bilder sind als Profilbild nicht erlaubt.';
const SP_AVATAR_MSG_METADATA = 'Das Bild enthält Metadaten (z. B. EXIF oder XMP). Bitte lade es über die App hoch – sie entfernt Metadaten automatisch.';

// ── Darstellung ──────────────────────────────────────────────────────────────

/** Version eines Profilbilds (für ?v=): die ersten 16 Hex-Zeichen des SHA-256. */
function avatar_version(string $sha256): string
{
    return substr($sha256, 0, 16);
}

/**
 * URL des Profilbilds für User-Objekte (`avatarUrl`) oder null ohne Bild.
 * Relativ zur Origin wie alle Pfade des Frontends (API_BASE = /api).
 */
function avatar_url(int $userId, mixed $sha256): ?string
{
    if (!blob_is_hash($sha256)) {
        return null;
    }
    return '/api/users/' . $userId . '/avatar?v=' . avatar_version((string) $sha256);
}

/**
 * Kurzreferenz auf eine Person (Owner, zuletzt bearbeitet von, Einladungen,
 * Anhänge, Live): { id, name, avatarUrl }.
 *
 * @return array{id: int, name: string, avatarUrl: ?string}
 */
function user_ref_out(int $id, string $name, mixed $avatarSha256): array
{
    return ['id' => $id, 'name' => $name, 'avatarUrl' => avatar_url($id, $avatarSha256)];
}

// ── Prüfung ──────────────────────────────────────────────────────────────────

/**
 * Prüft die Bytes eines hochgeladenen Profilbilds. Wirft 422 (fields.file)
 * mit einer verständlichen Meldung, sonst Typ und Maße.
 *
 * @return array{mime: string, width: int, height: int}
 */
function avatar_validate(string $bytes): array
{
    if ($bytes === '') {
        avatar_fail('Die Datei ist leer.');
    }
    if (strlen($bytes) > SP_AVATAR_MAX_BYTES) {
        throw file_too_large('file', SP_AVATAR_MAX_BYTES);
    }
    $detected = (new finfo(FILEINFO_MIME_TYPE))->buffer($bytes);
    if (!is_string($detected) || !isset(SP_AVATAR_TYPES[$detected])) {
        avatar_fail(SP_AVATAR_MSG_TYPE);
    }
    // Liest nur die Kopfdaten (ext/standard, ohne GD); Warnungen bei kaputten
    // Dateien unterdrücken – das Ergebnis wird ohnehin geprüft.
    $info = @getimagesizefromstring($bytes);
    $byType = [IMAGETYPE_PNG => 'image/png', IMAGETYPE_JPEG => 'image/jpeg', IMAGETYPE_WEBP => 'image/webp'];
    if (!is_array($info) || ($byType[$info[2] ?? 0] ?? null) !== $detected) {
        avatar_fail(SP_AVATAR_MSG_TYPE);
    }
    $problem = match ($detected) {
        'image/png' => avatar_png_problem($bytes),
        'image/jpeg' => avatar_jpeg_problem($bytes),
        'image/webp' => avatar_webp_problem($bytes),
    };
    if ($problem !== null) {
        avatar_fail($problem);
    }
    if (avatar_has_active_content($bytes)) {
        avatar_fail(SP_AVATAR_MSG_CORRUPT);
    }
    $width = (int) $info[0];
    $height = (int) $info[1];
    if ($width < SP_AVATAR_MIN_SIDE || $height < SP_AVATAR_MIN_SIDE
        || $width > SP_AVATAR_MAX_SIDE || $height > SP_AVATAR_MAX_SIDE) {
        avatar_fail('Das Bild muss zwischen ' . SP_AVATAR_MIN_SIDE . ' und ' . SP_AVATAR_MAX_SIDE
            . ' Pixel breit und hoch sein (ist ' . $width . ' × ' . $height . ').');
    }
    return ['mime' => $detected, 'width' => $width, 'height' => $height];
}

function avatar_fail(string $message): never
{
    fail_validation(['file' => $message], $message);
}

/**
 * Marker aktiver Inhalte (HTML, SVG, Skripte, PHP) irgendwo in der Datei –
 * typisch für Polyglot-Dateien, die zugleich Bild und HTML sind. In echten
 * Bilddaten praktisch ausgeschlossen (Browser-Kodierung enthält keine Texte).
 */
function avatar_has_active_content(string $bytes): bool
{
    return preg_match('/<(?:script|html|body|head|iframe|object|embed|svg[\s\/>]|!doctype|\?php|\?xml-stylesheet)|javascript:/i', $bytes) === 1;
}

/**
 * PNG: Signatur, IHDR zuerst, gültige Chunk-Längen und CRCs, mindestens ein
 * IDAT, nichts nach IEND, keine Animation (APNG: acTL/fcTL/fdAT), keine
 * EXIF-/XMP-Metadaten (eXIf, iTXt „XML:com.adobe.xmp“).
 */
function avatar_png_problem(string $b): ?string
{
    $len = strlen($b);
    if (!str_starts_with($b, "\x89PNG\r\n\x1A\n")) {
        return SP_AVATAR_MSG_CORRUPT;
    }
    $pos = 8;
    $first = true;
    $hasData = false;
    while ($pos + 12 <= $len) {
        $n = unpack('N', substr($b, $pos, 4))[1];
        $type = substr($b, $pos + 4, 4);
        if ($n > $len - $pos - 12 || preg_match('/^[A-Za-z]{4}$/', $type) !== 1) {
            return SP_AVATAR_MSG_CORRUPT;
        }
        $data = substr($b, $pos + 8, $n);
        $crc = unpack('N', substr($b, $pos + 8 + $n, 4))[1];
        if ((crc32($type . $data) & 0xFFFFFFFF) !== $crc) {
            return SP_AVATAR_MSG_CORRUPT;
        }
        if ($first && ($type !== 'IHDR' || $n !== 13)) {
            return SP_AVATAR_MSG_CORRUPT;
        }
        $first = false;
        if (in_array($type, ['acTL', 'fcTL', 'fdAT'], true)) {
            return SP_AVATAR_MSG_ANIMATED;
        }
        if ($type === 'eXIf' || ($type === 'iTXt' && str_starts_with($data, "XML:com.adobe.xmp\0"))) {
            return SP_AVATAR_MSG_METADATA;
        }
        if ($type === 'IDAT') {
            $hasData = true;
        }
        $pos += 12 + $n;
        if ($type === 'IEND') {
            return $hasData && $pos === $len ? null : SP_AVATAR_MSG_CORRUPT;
        }
    }
    return SP_AVATAR_MSG_CORRUPT;
}

/**
 * JPEG: SOI, gültige Segmentlängen, mindestens ein Scan, EOI genau am
 * Dateiende (nichts angehängt), keine EXIF-/XMP-Segmente (APP1).
 */
function avatar_jpeg_problem(string $b): ?string
{
    $len = strlen($b);
    if ($len < 4 || substr($b, 0, 2) !== "\xFF\xD8") {
        return SP_AVATAR_MSG_CORRUPT;
    }
    $pos = 2;
    $hasScan = false;
    while ($pos < $len) {
        if ($b[$pos] !== "\xFF") {
            return SP_AVATAR_MSG_CORRUPT;
        }
        while ($pos < $len && $b[$pos] === "\xFF") {
            $pos++; // Füllbytes
        }
        if ($pos >= $len) {
            return SP_AVATAR_MSG_CORRUPT;
        }
        $marker = ord($b[$pos]);
        $pos++;
        if ($marker === 0xD9) { // EOI
            return $hasScan && $pos === $len ? null : SP_AVATAR_MSG_CORRUPT;
        }
        if ($marker === 0x00 || $marker === 0xD8) {
            return SP_AVATAR_MSG_CORRUPT;
        }
        if ($marker === 0x01 || ($marker >= 0xD0 && $marker <= 0xD7)) {
            continue; // Marker ohne Länge
        }
        if ($pos + 2 > $len) {
            return SP_AVATAR_MSG_CORRUPT;
        }
        $segmentLength = unpack('n', substr($b, $pos, 2))[1];
        if ($segmentLength < 2 || $pos + $segmentLength > $len) {
            return SP_AVATAR_MSG_CORRUPT;
        }
        if ($marker === 0xE1) {
            $payload = substr($b, $pos + 2, 40);
            if (str_starts_with($payload, "Exif\0") || str_starts_with($payload, 'http://ns.adobe.com/xap/1.0/')) {
                return SP_AVATAR_MSG_METADATA;
            }
        }
        $pos += $segmentLength;
        if ($marker === 0xDA) { // SOS: kodierte Daten bis zum nächsten echten Marker
            $hasScan = true;
            for (;;) {
                $ff = strpos($b, "\xFF", $pos);
                if ($ff === false || $ff + 1 >= $len) {
                    return SP_AVATAR_MSG_CORRUPT;
                }
                $next = ord($b[$ff + 1]);
                if ($next === 0x00 || ($next >= 0xD0 && $next <= 0xD7)) {
                    $pos = $ff + 2; // Byte-Stuffing bzw. Restart-Marker
                    continue;
                }
                if ($next === 0xFF) {
                    $pos = $ff + 1;
                    continue;
                }
                $pos = $ff;
                break;
            }
        }
    }
    return SP_AVATAR_MSG_CORRUPT;
}

/**
 * WebP: RIFF-Größe = Dateigröße − 8, lückenlose Chunks, erstes Chunk VP8,
 * VP8L oder VP8X, Bilddaten vorhanden, keine Animation (VP8X-Flag, ANIM/ANMF),
 * keine EXIF-/XMP-Metadaten (VP8X-Flags, EXIF/XMP-Chunks).
 */
function avatar_webp_problem(string $b): ?string
{
    $len = strlen($b);
    if ($len < 20 || !str_starts_with($b, 'RIFF') || substr($b, 8, 4) !== 'WEBP') {
        return SP_AVATAR_MSG_CORRUPT;
    }
    if (unpack('V', substr($b, 4, 4))[1] + 8 !== $len) {
        return SP_AVATAR_MSG_CORRUPT;
    }
    $pos = 12;
    $first = true;
    $hasImage = false;
    while ($pos < $len) {
        if ($pos + 8 > $len) {
            return SP_AVATAR_MSG_CORRUPT;
        }
        $fourcc = substr($b, $pos, 4);
        $size = unpack('V', substr($b, $pos + 4, 4))[1];
        $padded = $size + ($size & 1);
        if ($padded > $len - $pos - 8) {
            return SP_AVATAR_MSG_CORRUPT;
        }
        if ($first) {
            if (!in_array($fourcc, ['VP8 ', 'VP8L', 'VP8X'], true)) {
                return SP_AVATAR_MSG_CORRUPT;
            }
            if ($fourcc === 'VP8X') {
                if ($size < 10) {
                    return SP_AVATAR_MSG_CORRUPT;
                }
                $flags = ord($b[$pos + 8]);
                if (($flags & 0x02) !== 0) {
                    return SP_AVATAR_MSG_ANIMATED;
                }
                if (($flags & 0x0C) !== 0) {
                    return SP_AVATAR_MSG_METADATA;
                }
            }
            $first = false;
        }
        if ($fourcc === 'ANIM' || $fourcc === 'ANMF') {
            return SP_AVATAR_MSG_ANIMATED;
        }
        if ($fourcc === 'EXIF' || $fourcc === 'XMP ') {
            return SP_AVATAR_MSG_METADATA;
        }
        if ($fourcc === 'VP8 ' || $fourcc === 'VP8L') {
            $hasImage = true;
        }
        $pos += 8 + $padded;
    }
    return $hasImage && $pos === $len ? null : SP_AVATAR_MSG_CORRUPT;
}

// ── Speichern & Entfernen ────────────────────────────────────────────────────

/** SELECT des aktuellen Verweises; in MySQL mit Zeilensperre (FOR UPDATE). */
function avatar_select_for_update(int $userId): ?array
{
    return q_one('SELECT id, avatar_sha256 FROM users WHERE id = ?' . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$userId]);
}

/**
 * Setzt das Profilbild einer Person auf die vorbereitete Datei. Ein vorheriges
 * Bild wird nach dem Commit freigegeben. Bei Fehlern wird die vorbereitete
 * Datei verworfen.
 *
 * @param array{path: string, sha256: string, size: int} $staged
 */
function avatar_store(int $userId, array $staged, string $mime): void
{
    try {
        $old = blob_locked(static function () use ($userId, $staged, $mime): ?string {
            $row = avatar_select_for_update($userId);
            if ($row === null) {
                fail_not_found('Person nicht gefunden.');
            }
            blob_commit($staged);
            q('UPDATE users SET avatar_sha256 = ?, avatar_mime = ?, updated_at = ? WHERE id = ?',
                [$staged['sha256'], $mime, now_iso(), $userId]);
            return blob_is_hash($row['avatar_sha256']) ? (string) $row['avatar_sha256'] : null;
        });
    } catch (Throwable $e) {
        blob_discard($staged);
        blob_release([$staged['sha256']]);
        throw $e;
    }
    if ($old !== null && $old !== $staged['sha256']) {
        blob_release([$old]); // nach dem Commit, außerhalb der Transaktion
    }
}

/**
 * Entfernt das Profilbild einer Person (idempotent) und gibt die Datei frei,
 * wenn sonst nichts darauf verweist. Liefert false, wenn es die Person nicht
 * gibt.
 */
function avatar_remove(int $userId): bool
{
    $result = db_tx(static function () use ($userId): array {
        $row = avatar_select_for_update($userId);
        if ($row === null) {
            return ['exists' => false, 'old' => null];
        }
        if (!blob_is_hash($row['avatar_sha256'])) {
            return ['exists' => true, 'old' => null];
        }
        q('UPDATE users SET avatar_sha256 = NULL, avatar_mime = NULL, updated_at = ? WHERE id = ?', [now_iso(), $userId]);
        return ['exists' => true, 'old' => (string) $row['avatar_sha256']];
    });
    if ($result['old'] !== null) {
        blob_release([$result['old']]);
    }
    return $result['exists'];
}

/**
 * Für das Löschen einer Person: liest den Verweis innerhalb der laufenden
 * Lösch-Transaktion (MySQL: mit Zeilensperre, damit kein gleichzeitiger
 * Upload dazwischenkommt). Nach dem Commit mit blob_release() freigeben.
 */
function avatar_sha_before_delete(int $userId): ?string
{
    $row = avatar_select_for_update($userId);
    return $row !== null && blob_is_hash($row['avatar_sha256']) ? (string) $row['avatar_sha256'] : null;
}
