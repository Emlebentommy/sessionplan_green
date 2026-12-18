<?php
/**
 * Geteilter Live-Zustand einer Session (Live-Modus). Liegt getrennt von den
 * Plandaten in `session_live` mit eigener Version: Live-Aktionen ändern weder
 * `version` noch `updatedAt` der Session, erzeugen keine Plan-Konflikte und
 * kosten nur wenige Byte. Der Server behandelt `state` als undurchsichtiges
 * JSON-Objekt (Aufbau: LiveRunState im Frontend, src/lib/liveRun.ts).
 */

declare(strict_types=1);

/** Body-Limit für PUT …/live. */
const SP_LIVE_BODY_LIMIT = 16 * 1024;
/** Höchstgröße von `state` als JSON. */
const SP_LIVE_STATE_MAX = 8 * 1024;
/**
 * Höchste Verschachtelungstiefe von `state` (Objekte und Listen; der Client
 * braucht 4). Antworten betten `state` tiefer ein (z. B. session.live.state):
 * ohne Grenze könnte ein sehr tief verschachtelter Zustand das Kodieren
 * dieser Antworten scheitern lassen.
 */
const SP_LIVE_STATE_MAX_DEPTH = 32;

/**
 * LiveEnvelope = { version, updatedAt, updatedBy, state }. Ohne Zeile:
 * version 0, alles andere null. Öffentlich ($withUser = false) ohne updatedBy.
 *
 * @return array<string,mixed>
 */
function live_envelope(string $sessionId, bool $withUser = true): array
{
    $row = q_one('SELECT l.state_json, l.version, l.updated_at, l.updated_by, u.name AS updated_by_name,
                         u.avatar_sha256 AS updated_by_avatar
                  FROM session_live l LEFT JOIN users u ON u.id = l.updated_by
                  WHERE l.session_id = ?', [$sessionId]);
    $envelope = [
        'version' => $row !== null ? (int) $row['version'] : 0,
        'updatedAt' => $row !== null ? (string) $row['updated_at'] : null,
    ];
    if ($withUser) {
        $envelope['updatedBy'] = $row !== null && $row['updated_by'] !== null && $row['updated_by_name'] !== null
            ? user_ref_out((int) $row['updated_by'], (string) $row['updated_by_name'], $row['updated_by_avatar'])
            : null;
    }
    $envelope['state'] = $row !== null ? json_decode_stored($row['state_json'] !== null ? (string) $row['state_json'] : null) : null;
    return $envelope;
}

/**
 * Speichert einen neuen Live-Zustand, wenn $baseVersion der gespeicherten
 * Version entspricht (0 = noch kein Zustand). Liefert die neue Version oder
 * null bei einem Konflikt.
 */
function live_store(string $sessionId, ?string $stateJson, int $baseVersion, int $userId, string $now): ?int
{
    if ($baseVersion === 0) {
        try {
            q('INSERT INTO session_live (session_id, state_json, version, updated_at, updated_by) VALUES (?, ?, 1, ?, ?)',
                [$sessionId, $stateJson, $now, $userId]);
        } catch (PDOException $e) {
            if (is_unique_violation($e)) {
                return null;
            }
            throw $e;
        }
        return 1;
    }
    $changed = q('UPDATE session_live SET state_json = ?, version = version + 1, updated_at = ?, updated_by = ?
                  WHERE session_id = ? AND version = ?', [$stateJson, $now, $userId, $sessionId, $baseVersion])->rowCount();
    return $changed === 1 ? $baseVersion + 1 : null;
}
