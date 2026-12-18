<?php
/**
 * Kleine Helfer: Zeitstempel, IDs, Tokens, JSON.
 */

declare(strict_types=1);

const SP_BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const SP_JSON_FLAGS = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION | JSON_THROW_ON_ERROR;

/** ISO-8601 in UTC mit Z, sekundengenau und lexikografisch sortierbar. */
function now_iso(?int $timestamp = null): string
{
    return gmdate('Y-m-d\TH:i:s\Z', $timestamp ?? time());
}

/**
 * ISO-8601 in UTC mit Millisekunden (2026-12-14T10:00:00.123Z). Für
 * serverTime: Clients gleichen damit ihre Uhr ab (Live-Modus).
 */
function now_iso_ms(?float $microtime = null): string
{
    $microtime ??= microtime(true);
    $seconds = (int) floor($microtime);
    $millis = min(999, (int) floor(($microtime - $seconds) * 1000));
    return gmdate('Y-m-d\TH:i:s', $seconds) . sprintf('.%03dZ', $millis);
}

function iso_to_ts(?string $iso): int
{
    if ($iso === null || $iso === '') {
        return 0;
    }
    $ts = strtotime($iso);
    return $ts === false ? 0 : $ts;
}

function b64url_encode(string $bin): string
{
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

/** 32 Zufallsbytes, base64url (43 Zeichen). */
function random_token(): string
{
    return b64url_encode(random_bytes(32));
}

function is_token_format(mixed $value): bool
{
    return is_string($value) && preg_match('/^[A-Za-z0-9_-]{43}$/', $value) === 1;
}

function token_hash(string $token): string
{
    return hash('sha256', $token);
}

/** Gleichverteilte base62-Zeichenkette (Rejection Sampling). */
function random_base62(int $length): string
{
    $out = '';
    while (strlen($out) < $length) {
        foreach (str_split(random_bytes($length * 2)) as $byte) {
            $n = ord($byte);
            if ($n < 248) { // 248 = 4 * 62, vermeidet Modulo-Bias
                $out .= SP_BASE62[$n % 62];
                if (strlen($out) === $length) {
                    break;
                }
            }
        }
    }
    return $out;
}

function is_session_id(mixed $value): bool
{
    return is_string($value) && preg_match('/^[A-Za-z0-9]{12}$/', $value) === 1;
}

/** Positive Ganzzahl aus einem Pfadsegment, sonst null. */
function parse_id_segment(string $value): ?int
{
    if (!preg_match('/^[1-9][0-9]{0,9}$/', $value)) {
        return null;
    }
    $n = (int) $value;
    return $n <= 2147483647 ? $n : null;
}

function json_encode_stored(mixed $value): string
{
    return json_encode($value, SP_JSON_FLAGS);
}

/**
 * Wie json_encode_stored(), aber für Daten aus dem Request: Zahlen, die PHP
 * beim Dekodieren zu ±INF gemacht hat (z. B. 1e400), lassen sich nicht
 * speichern → 400 statt 500.
 */
function json_encode_input(mixed $value): string
{
    try {
        return json_encode($value, SP_JSON_FLAGS);
    } catch (JsonException) {
        throw new ApiError(400, 'bad_request', 'Die Daten enthalten Zahlen außerhalb des darstellbaren Bereichs (z. B. 1e400).');
    }
}

/**
 * Zählt Objekte und Arrays ({ und [ außerhalb von Strings) in einem
 * JSON-Text, ohne ihn zu dekodieren; bricht ab, sobald $stop erreicht ist.
 * Dient als Speicherschutz: dekodiert kostet jedes Objekt/Array in PHP
 * 70–400 Byte, auch wenn es im JSON nur 2–4 Byte lang ist.
 */
function json_container_count(string $json, int $stop = PHP_INT_MAX): int
{
    $count = 0;
    $length = strlen($json);
    $i = 0;
    while ($count < $stop) {
        $i += strcspn($json, '"[{', $i);
        if ($i >= $length) {
            break;
        }
        if ($json[$i] !== '"') {
            $count++;
            $i++;
            continue;
        }
        // String überspringen (inkl. Escapes wie \" und \\).
        $i++;
        while (true) {
            $i += strcspn($json, '"\\', $i);
            if ($i >= $length) {
                return $count; // nicht abgeschlossen – json_decode meldet den Fehler
            }
            if ($json[$i] === '\\') {
                $i += 2;
                continue;
            }
            $i++;
            break;
        }
    }
    return $count;
}

/**
 * Ob ein String-Token (Schlüssel oder Wert) in einem JSON-Text roh mehr als
 * $max Bytes lang ist, ohne zu dekodieren. Die rohe Länge ist nie kleiner als
 * die Zahl der Zeichen nach dem Dekodieren: false heißt sicher „kein String
 * länger als $max Zeichen“ (schneller Vorfilter).
 */
function json_has_long_string(string $json, int $max): bool
{
    $length = strlen($json);
    if ($length <= $max) {
        return false;
    }
    $i = 0;
    while (true) {
        $i += strcspn($json, '"', $i);
        if ($i >= $length) {
            return false;
        }
        $start = ++$i;
        while (true) {
            $i += strcspn($json, '"\\', $i);
            if ($i >= $length) {
                return $length - $start > $max; // nicht abgeschlossen
            }
            if ($json[$i] === '\\') {
                $i += 2;
                continue;
            }
            break;
        }
        if ($i - $start > $max) {
            return true;
        }
        $i++;
    }
}

/**
 * Ob gültiges JSON höchstens $maxDepth Ebenen (Objekte und Listen) tief
 * verschachtelt ist.
 */
function json_depth_within(string $json, int $maxDepth): bool
{
    // {} und [1] haben Tiefe 1, {"a":{}} Tiefe 2. json_decode braucht für
    // n Ebenen depth = n + 1.
    json_decode($json, false, $maxDepth + 1);
    return json_last_error() === JSON_ERROR_NONE;
}

/**
 * Dekodiert gespeichertes JSON so, dass Objekte stdClass bleiben ({} bleibt {}).
 */
function json_decode_stored(?string $json): mixed
{
    if ($json === null || $json === '') {
        return null;
    }
    return json_decode($json, false, 512, JSON_THROW_ON_ERROR);
}

function str_clip(string $value, int $max): string
{
    return mb_strlen($value) > $max ? mb_substr($value, 0, $max) : $value;
}
