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
