<?php
/**
 * Rate-Limits auf Basis der Tabelle rate_limits (fester Zeitraum je Bucket).
 *
 * Gezählt werden nur Fehlversuche: rl_check() vor der Aktion, rl_hit() bei
 * einem Fehlschlag. Ab RL_MAX Fehlversuchen im Fenster antwortet rl_check()
 * mit 429 und Retry-After.
 */

declare(strict_types=1);

const RL_MAX = 10;
const RL_WINDOW = 900; // 15 Minuten

/** Bucket-Schlüssel; der Wert (IP, E-Mail) wird gehasht gespeichert. */
function rl_bucket(string $action, string $kind, string $value): string
{
    return $action . ':' . $kind . ':' . substr(hash('sha256', $value), 0, 40);
}

/**
 * @param list<string> $buckets
 */
function rl_check(array $buckets): void
{
    if ($buckets === []) {
        return;
    }
    $now = time();
    $cutoff = now_iso($now - RL_WINDOW);
    $placeholders = implode(', ', array_fill(0, count($buckets), '?'));
    $rows = q_all("SELECT bucket, hits, window_start FROM rate_limits WHERE bucket IN ($placeholders)", $buckets);
    $blocked = false;
    $retryAfter = 1;
    foreach ($rows as $row) {
        if ((string) $row['window_start'] >= $cutoff && (int) $row['hits'] >= RL_MAX) {
            $blocked = true;
            $retryAfter = max($retryAfter, iso_to_ts((string) $row['window_start']) + RL_WINDOW - $now);
        }
    }
    if ($blocked) {
        throw new ApiError(
            429,
            'rate_limited',
            'Zu viele Versuche. Bitte warte ' . (int) ceil($retryAfter / 60) . ' Minute(n) und versuche es dann erneut.',
            null,
            [],
            ['Retry-After' => (string) $retryAfter],
        );
    }
}

/**
 * Zählt einen Fehlversuch für jeden Bucket (atomar per Upsert).
 *
 * @param list<string> $buckets
 */
function rl_hit(array $buckets): void
{
    $now = now_iso();
    $cutoff = now_iso(time() - RL_WINDOW);
    foreach ($buckets as $bucket) {
        if (db_driver() === 'mysql') {
            // Zuweisungen werden von links nach rechts ausgewertet: hits muss
            // vor window_start stehen, damit beide den alten window_start sehen.
            q('INSERT INTO rate_limits (bucket, hits, window_start) VALUES (?, 1, ?)
               ON DUPLICATE KEY UPDATE
                 hits = IF(window_start < ?, 1, hits + 1),
                 window_start = IF(window_start < ?, ?, window_start)', [$bucket, $now, $cutoff, $cutoff, $now]);
        } else {
            q('INSERT INTO rate_limits (bucket, hits, window_start) VALUES (?, 1, ?)
               ON CONFLICT (bucket) DO UPDATE SET
                 hits = CASE WHEN rate_limits.window_start < ? THEN 1 ELSE rate_limits.hits + 1 END,
                 window_start = CASE WHEN rate_limits.window_start < ? THEN excluded.window_start ELSE rate_limits.window_start END',
                [$bucket, $now, $cutoff, $cutoff]);
        }
    }
    if (random_int(1, 50) === 1) {
        q('DELETE FROM rate_limits WHERE window_start < ?', [$cutoff]);
    }
}

/**
 * @param list<string> $buckets
 */
function rl_clear(array $buckets): void
{
    foreach ($buckets as $bucket) {
        q('DELETE FROM rate_limits WHERE bucket = ?', [$bucket]);
    }
}

/**
 * Führt $fn aus und zählt jeden 4xx-Fehler (außer 429/409) als Fehlversuch.
 *
 * @template T
 * @param list<string> $buckets
 * @param callable():T $fn
 * @return T
 */
function rl_guard(array $buckets, callable $fn): mixed
{
    rl_check($buckets);
    try {
        return $fn();
    } catch (ApiError $e) {
        if ($e->status >= 400 && $e->status < 500 && !in_array($e->status, [409, 413, 429], true)) {
            rl_hit($buckets);
        }
        throw $e;
    }
}
