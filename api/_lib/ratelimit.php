<?php
/**
 * Rate-Limits auf Basis der Tabelle rate_limits (fester Zeitraum je Bucket).
 *
 * Gezählt wird vor der eigentlichen Prüfung: rl_reserve() erhöht alle
 * Buckets atomar um 1 und antwortet mit 429, falls einer schon RL_MAX
 * Fehlversuche im Fenster hat (dann wird nichts gezählt). Endet der Versuch
 * nicht als Fehlversuch (Erfolg, 409/413/429, Serverfehler), gibt
 * rl_release() den reservierten Zähler zurück. So gilt die Grenze auch bei
 * parallelen Anfragen: Es laufen nie mehr als RL_MAX Prüfungen pro Fenster.
 */

declare(strict_types=1);

const RL_MAX = 10;
const RL_WINDOW = 900; // 15 Minuten

/** Interner Abbruch von rl_reserve(); rl_guard() macht daraus 429. */
final class RateLimitBlocked extends RuntimeException
{
    /** @param list<string> $buckets */
    public function __construct(public readonly array $buckets, public readonly int $retryAfter)
    {
        parent::__construct('rate limited');
    }
}

/** Bucket-Schlüssel; der Wert (IP, E-Mail) wird gehasht gespeichert. */
function rl_bucket(string $action, string $kind, string $value): string
{
    return $action . ':' . $kind . ':' . substr(hash('sha256', $value), 0, 40);
}

/** Bucket für die Client-IP (IPv6 je /64, siehe sp_rate_limit_ip_key()). */
function rl_ip_bucket(string $action): string
{
    return rl_bucket($action, 'ip', sp_rate_limit_ip_key(sp_client_ip()));
}

/**
 * Zählt einen Versuch für alle Buckets – oder keinen und wirft 429, wenn
 * einer der Buckets ausgeschöpft ist. $max = erlaubte Versuche je Fenster
 * (Standard RL_MAX; z. B. höher für Buckets, die jede Anfrage zählen).
 *
 * @param list<string> $buckets
 */
function rl_reserve(array $buckets, int $max = RL_MAX): void
{
    $buckets = array_values(array_unique($buckets));
    if ($buckets === []) {
        return;
    }
    sort($buckets, SORT_STRING); // feste Lock-Reihenfolge (MySQL)
    $now = time();
    $nowIso = now_iso($now);
    $cutoff = now_iso($now - RL_WINDOW);

    db_retry_on_deadlock(static function () use ($buckets, $now, $nowIso, $cutoff, $max): void {
        db_tx(static function () use ($buckets, $now, $nowIso, $cutoff, $max): void {
            foreach ($buckets as $bucket) {
                rl_increment($bucket, $nowIso, $cutoff);
            }
            $placeholders = implode(', ', array_fill(0, count($buckets), '?'));
            $rows = q_all("SELECT bucket, hits, window_start FROM rate_limits WHERE bucket IN ($placeholders)"
                . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), $buckets);
            $retryAfter = 0;
            $blockedBuckets = [];
            foreach ($rows as $row) {
                if ((int) $row['hits'] > $max) {
                    $blockedBuckets[] = (string) $row['bucket'];
                    $retryAfter = max($retryAfter, iso_to_ts((string) $row['window_start']) + RL_WINDOW - $now);
                }
            }
            if ($blockedBuckets !== []) {
                // Gesperrt: die eben gezählten Versuche zurücknehmen (Rollback).
                throw new RateLimitBlocked($blockedBuckets, max(1, $retryAfter));
            }
        });
    });

    if (random_int(1, 50) === 1) {
        q('DELETE FROM rate_limits WHERE window_start < ?', [$cutoff]);
    }
}

/** Erhöht einen Bucket um 1; ein abgelaufenes Fenster beginnt neu. */
function rl_increment(string $bucket, string $nowIso, string $cutoff): void
{
    if (db_driver() === 'mysql') {
        // Zuweisungen werden von links nach rechts ausgewertet: hits muss
        // vor window_start stehen, damit beide den alten window_start sehen.
        q('INSERT INTO rate_limits (bucket, hits, window_start) VALUES (?, 1, ?)
           ON DUPLICATE KEY UPDATE
             hits = IF(window_start < ?, 1, hits + 1),
             window_start = IF(window_start < ?, ?, window_start)', [$bucket, $nowIso, $cutoff, $cutoff, $nowIso]);
    } else {
        q('INSERT INTO rate_limits (bucket, hits, window_start) VALUES (?, 1, ?)
           ON CONFLICT (bucket) DO UPDATE SET
             hits = CASE WHEN rate_limits.window_start < ? THEN 1 ELSE rate_limits.hits + 1 END,
             window_start = CASE WHEN rate_limits.window_start < ? THEN excluded.window_start ELSE rate_limits.window_start END',
            [$bucket, $nowIso, $cutoff, $cutoff]);
    }
}

/**
 * Gibt einen reservierten Versuch zurück (kein Fehlversuch). Leere Buckets
 * werden gelöscht, damit das nächste Fenster mit dem nächsten Fehlversuch
 * beginnt.
 *
 * @param list<string> $buckets
 */
function rl_release(array $buckets): void
{
    foreach (array_unique($buckets) as $bucket) {
        q('UPDATE rate_limits SET hits = hits - 1 WHERE bucket = ? AND hits > 0', [$bucket]);
        q('DELETE FROM rate_limits WHERE bucket = ? AND hits = 0', [$bucket]);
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

/** Zählt eine Antwort mit diesem Status als Fehlversuch? */
function rl_counts_as_failure(int $status): bool
{
    return $status >= 400 && $status < 500 && !in_array($status, [409, 413, 429], true);
}

/**
 * Reserviert einen Versuch, führt $fn aus und behält den Versuch nur, wenn
 * $fn mit einem 4xx-Fehler (außer 409/413/429) endet. Verschachtelbar, z. B.
 * erst IP, dann – nach dem Lesen des Bodys – E-Mail. $max wie bei
 * rl_reserve().
 *
 * @template T
 * @param list<string> $buckets
 * @param callable():T $fn
 * @return T
 */
function rl_guard(array $buckets, callable $fn, int $max = RL_MAX): mixed
{
    rl_count_request($buckets, $max);
    try {
        $result = $fn();
    } catch (Throwable $e) {
        if (!($e instanceof ApiError && rl_counts_as_failure($e->status))) {
            try {
                rl_release($buckets);
            } catch (Throwable) {
                // Ursprünglichen Fehler weiterreichen.
            }
        }
        throw $e;
    }
    rl_release($buckets);
    return $result;
}

/**
 * Zählt die Anfrage in allen Buckets (ohne sie je zurückzugeben) und
 * antwortet mit 429 samt Retry-After, sobald einer mehr als $max Anfragen im
 * Fenster hat. Für Endpunkte, bei denen jede Anfrage zählt (z. B. Passkey-
 * Optionen); rl_guard() nutzt es für die Reservierung.
 *
 * @param list<string> $buckets
 */
function rl_count_request(array $buckets, int $max = RL_MAX): void
{
    try {
        rl_reserve($buckets, $max);
    } catch (RateLimitBlocked $blocked) {
        rl_log_proxy_hint($blocked->buckets);
        throw new ApiError(
            429,
            'rate_limited',
            'Zu viele Versuche. Bitte warte ' . (int) ceil($blocked->retryAfter / 60) . ' Minute(n) und versuche es dann erneut.',
            null,
            [],
            ['Retry-After' => (string) $blocked->retryAfter],
        );
    }
}

/**
 * Häufige Fehlkonfiguration: Hinter einem Reverse-Proxy ohne
 * SP_TRUSTED_PROXY_HEADER teilen sich alle Personen die IP des Proxys – dann
 * sperren 10 Fehlversuche irgendwelcher Personen alle. Einmal pro Sperre ins
 * Fehlerprotokoll schreiben, wenn es danach aussieht.
 *
 * @param list<string> $blockedBuckets
 */
function rl_log_proxy_hint(array $blockedBuckets): void
{
    if (sp_env('SP_TRUSTED_PROXY_HEADER') !== '') {
        return;
    }
    $ipBlocked = array_filter($blockedBuckets, static fn (string $b): bool => str_contains($b, ':ip:'));
    $proxied = isset($_SERVER['HTTP_X_FORWARDED_FOR']) || isset($_SERVER['HTTP_FORWARDED']) || isset($_SERVER['HTTP_X_REAL_IP']);
    $remote = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    $private = filter_var($remote, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false;
    if ($ipBlocked !== [] && $proxied && $private) {
        error_log('[sessionplan] IP-Rate-Limit für ' . $remote . ' greift, die Anfrage kam aber über einen Proxy. '
            . 'Ohne SP_TRUSTED_PROXY_HEADER teilen sich alle Personen dieses Limit – bitte konfigurieren (docs/API.md).');
    }
}

/**
 * Zählt eine Anfrage in einem Bucket mit eigenem Fenster ($window Sekunden,
 * höchstens RL_WINDOW, weil rl_reserve() ältere Buckets aufräumt) und liefert
 * die Wartezeit in Sekunden, sobald der Bucket mehr als $max Anfragen hat –
 * sonst null. Wirft selbst keine 429: Aufrufer mit eigenem Fehlerformat (MCP,
 * OAuth) bauen ihre Antwort selbst.
 */
function rl_hit(string $bucket, int $max, int $window): ?int
{
    $window = max(1, min($window, RL_WINDOW));
    $now = time();
    $nowIso = now_iso($now);
    $cutoff = now_iso($now - $window);
    $row = db_retry_on_deadlock(static function () use ($bucket, $nowIso, $cutoff): ?array {
        return db_tx(static function () use ($bucket, $nowIso, $cutoff): ?array {
            rl_increment($bucket, $nowIso, $cutoff);
            return q_one('SELECT hits, window_start FROM rate_limits WHERE bucket = ?', [$bucket]);
        });
    });
    if ($row === null || (int) $row['hits'] <= $max) {
        return null;
    }
    return max(1, iso_to_ts((string) $row['window_start']) + $window - $now);
}

/**
 * Wie rl_hit(), zählt aber nicht: Wartezeit, wenn der Bucket im Fenster
 * bereits mehr als $max – 1 Treffer hat (der nächste wäre zu viel), sonst
 * null. Für Fehlversuchs-Zähler: erst prüfen, nur Fehlschläge mit rl_hit()
 * zählen.
 */
function rl_peek(string $bucket, int $max, int $window): ?int
{
    $window = max(1, min($window, RL_WINDOW));
    $now = time();
    $row = q_one('SELECT hits, window_start FROM rate_limits WHERE bucket = ?', [$bucket]);
    if ($row === null || iso_to_ts((string) $row['window_start']) < $now - $window || (int) $row['hits'] < $max) {
        return null;
    }
    return max(1, iso_to_ts((string) $row['window_start']) + $window - $now);
}
