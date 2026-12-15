<?php
/**
 * Inhaltsadressierte Dateiablage ("Blobs") für hochgeladene Dateien.
 *
 * - Ablage: SP_DATA_DIR/blobs/<erste 2 Zeichen>/<sha256>, Verzeichnisse 0700,
 *   Dateien 0600. Dateinamen von Nutzer*innen kommen nie in Pfaden vor.
 * - Gleicher Inhalt = gleiche Datei (Deduplizierung): Kopien kosten nichts.
 * - Ein Blob gehört niemandem allein. Tabellen verweisen per SHA-256 auf ihn
 *   (SP_BLOB_REFERENCES); gelöscht wird er erst, wenn kein Verweis mehr
 *   besteht (blob_release()).
 * - Konsistenz: Anlegen eines Verweises (Upload) und Freigeben laufen unter
 *   demselben Lock (blob_locked()). blob_release() nie innerhalb einer offenen
 *   Schreib-Transaktion aufrufen, die Verweise löscht – sonst könnte ein
 *   Rollback Zeilen wiederherstellen, deren Datei schon gelöscht ist.
 *
 * Ablauf eines Uploads:
 *   $staged = blob_stage_upload($tmp);               // ohne Lock: kopieren + hashen
 *   blob_locked(fn () => [blob_commit($staged), INSERT …]);
 *   bei Fehlern: blob_discard($staged); blob_release([$staged['sha256']]);
 */

declare(strict_types=1);

/**
 * Registry: Tabellen und Spalten, die Blobs per SHA-256 referenzieren. Neue
 * Nutzer der Ablage (z. B. Profilbilder: ['users', 'avatar_sha256']) hier
 * eintragen – dann berücksichtigen Freigabe und Abgleich (--full) sie
 * automatisch. Namen stammen ausschließlich aus dem Code.
 *
 * @var list<array{0: string, 1: string}>
 */
const SP_BLOB_REFERENCES = [
    ['attachments', 'blob_sha256'],
    ['users', 'avatar_sha256'], // Profilbilder (avatars.php, Migration 8)
];

/** Temporäre Dateien im Staging-Verzeichnis gelten nach dieser Zeit als verwaist. */
const SP_BLOB_STAGING_TTL = 3600;

function blob_root(): string
{
    return sp_data_dir() . '/blobs';
}

function blob_is_hash(mixed $value): bool
{
    return is_string($value) && preg_match('/^[0-9a-f]{64}$/', $value) === 1;
}

function blob_path(string $sha256): string
{
    if (!blob_is_hash($sha256)) {
        throw new InvalidArgumentException('Ungültiger Blob-Hash.');
    }
    return blob_root() . '/' . substr($sha256, 0, 2) . '/' . $sha256;
}

function blob_exists(string $sha256): bool
{
    return blob_is_hash($sha256) && is_file(blob_path($sha256));
}

function blob_staging_dir(): string
{
    return blob_root() . '/tmp';
}

/**
 * Verschiebt eine hochgeladene Datei ins Staging-Verzeichnis (gleiches
 * Dateisystem wie die Ablage, damit blob_commit() atomar umbenennen kann)
 * und berechnet ihren Hash. Braucht kein Lock.
 *
 * @return array{path: string, sha256: string, size: int}
 */
function blob_stage_upload(string $uploadTmp): array
{
    $dir = blob_staging_dir();
    ensure_private_dir(blob_root());
    ensure_private_dir($dir);
    $path = $dir . '/' . random_base62(24) . '.part';
    if (!move_uploaded_file($uploadTmp, $path)) {
        throw new RuntimeException('Hochgeladene Datei konnte nicht übernommen werden.');
    }
    return blob_staged_info($path);
}

/**
 * Wie blob_stage_upload(), aber für eine vorhandene Datei (CLI, Importe).
 *
 * @return array{path: string, sha256: string, size: int}
 */
function blob_stage_copy(string $source): array
{
    $dir = blob_staging_dir();
    ensure_private_dir(blob_root());
    ensure_private_dir($dir);
    $path = $dir . '/' . random_base62(24) . '.part';
    if (!copy($source, $path)) {
        throw new RuntimeException('Datei konnte nicht kopiert werden.');
    }
    return blob_staged_info($path);
}

/** @return array{path: string, sha256: string, size: int} */
function blob_staged_info(string $path): array
{
    @chmod($path, 0600);
    $sha256 = hash_file('sha256', $path);
    $size = filesize($path);
    if ($sha256 === false || $size === false) {
        @unlink($path);
        throw new RuntimeException('Datei konnte nicht gelesen werden.');
    }
    return ['path' => $path, 'sha256' => $sha256, 'size' => $size];
}

/**
 * Legt eine vorbereitete Datei unter ihrem Hash ab (atomares rename; eine
 * vorhandene Datei gleichen Inhalts wird ersetzt, was auch eine beschädigte
 * repariert). Nur unter blob_locked() aufrufen, zusammen mit dem Verweis.
 *
 * @param array{path: string, sha256: string, size: int} $staged
 */
function blob_commit(array $staged): void
{
    $target = blob_path($staged['sha256']);
    ensure_private_dir(dirname($target));
    if (!rename($staged['path'], $target)) {
        throw new RuntimeException('Datei konnte nicht abgelegt werden.');
    }
    @chmod($target, 0600);
}

/**
 * Entfernt eine vorbereitete, nicht übernommene Datei (idempotent).
 *
 * @param array{path: string, sha256: string, size: int} $staged
 */
function blob_discard(array $staged): void
{
    if (is_file($staged['path'])) {
        @unlink($staged['path']);
    }
}

/**
 * Führt $fn unter dem Blob-Lock aus (SQLite: BEGIN IMMEDIATE, MySQL: GET_LOCK
 * + Transaktion). Verschachtelte Aufrufe nutzen das äußere Lock.
 *
 * @template T
 * @param callable():T $fn
 * @return T
 */
function blob_locked(callable $fn): mixed
{
    static $depth = 0;
    if ($depth > 0) {
        return $fn();
    }
    $depth++;
    try {
        return db_locked('blobs', $fn);
    } finally {
        $depth--;
    }
}

/**
 * Welche der Hashes noch irgendwo referenziert werden (laut Registry).
 *
 * @param list<string> $hashes
 * @return array<string,true>
 */
function blob_referenced(array $hashes): array
{
    $referenced = [];
    foreach (array_chunk(array_values(array_unique($hashes)), 200) as $chunk) {
        $placeholders = implode(', ', array_fill(0, count($chunk), '?'));
        foreach (SP_BLOB_REFERENCES as [$table, $column]) {
            $rows = q_all('SELECT DISTINCT `' . $column . '` AS h FROM `' . $table . '` WHERE `' . $column . '` IN (' . $placeholders . ')', $chunk);
            foreach ($rows as $row) {
                $referenced[(string) $row['h']] = true;
            }
        }
    }
    return $referenced;
}

/**
 * Löscht die Dateien der übergebenen Hashes, auf die nichts mehr verweist.
 * Liefert die Anzahl gelöschter Dateien. Nicht innerhalb einer offenen
 * Transaktion aufrufen, die Verweise gelöscht hat (siehe Kopfkommentar).
 *
 * @param list<string> $hashes
 */
function blob_release(array $hashes): int
{
    $hashes = array_values(array_unique(array_filter($hashes, 'blob_is_hash')));
    if ($hashes === []) {
        return 0;
    }
    return blob_locked(static function () use ($hashes): int {
        $referenced = blob_referenced($hashes);
        $deleted = 0;
        foreach ($hashes as $hash) {
            if (isset($referenced[$hash])) {
                continue;
            }
            $path = blob_path($hash);
            if (is_file($path) && @unlink($path)) {
                $deleted++;
            }
        }
        return $deleted;
    });
}

/**
 * Vollständiger Abgleich nach Abstürzen: löscht Dateien ohne Verweis und
 * verwaiste Staging-Dateien (älter als SP_BLOB_STAGING_TTL).
 *
 * @return array{blobs: int, staging: int}
 */
function blob_reconcile(): array
{
    $root = blob_root();
    $result = ['blobs' => 0, 'staging' => 0];
    if (!is_dir($root)) {
        return $result;
    }
    $staging = blob_staging_dir();
    if (is_dir($staging)) {
        foreach (scandir($staging) ?: [] as $name) {
            $path = $staging . '/' . $name;
            if ($name !== '.' && $name !== '..' && is_file($path) && (int) @filemtime($path) < time() - SP_BLOB_STAGING_TTL && @unlink($path)) {
                $result['staging']++;
            }
        }
    }
    $batch = [];
    foreach (scandir($root) ?: [] as $prefix) {
        if (!preg_match('/^[0-9a-f]{2}$/', $prefix) || !is_dir($root . '/' . $prefix)) {
            continue;
        }
        foreach (scandir($root . '/' . $prefix) ?: [] as $name) {
            if (blob_is_hash($name) && str_starts_with($name, $prefix)) {
                $batch[] = $name;
                if (count($batch) >= 500) {
                    $result['blobs'] += blob_release($batch);
                    $batch = [];
                }
            }
        }
    }
    $result['blobs'] += blob_release($batch);
    return $result;
}

/**
 * Antwort, die den Blob als Datei ausliefert (Header siehe send_file()).
 * Fehlt die Datei unerwartet, antwortet die API mit 404.
 */
function blob_file_response(string $sha256, string $mime, string $filename, string $disposition = 'attachment'): FileResponse
{
    $path = blob_path($sha256);
    $size = is_file($path) ? filesize($path) : false;
    if ($size === false) {
        error_log('[sessionplan] Blob fehlt: ' . $sha256);
        fail_not_found('Die Datei ist nicht mehr vorhanden.');
    }
    return new FileResponse($path, $size, $mime, $filename, $sha256, $disposition);
}
