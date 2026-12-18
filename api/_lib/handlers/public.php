<?php
/**
 * /api/public/{token}* – öffentlicher Lese-Link (ohne Login),
 * /api/agenda/{token}* – Ablauf-Link (ohne Login, nur der Ablauf) und
 * /api/join/{token} – Bearbeiten-per-Link einlösen (mit Login).
 */

declare(strict_types=1);

/** Bearbeiten-Links einlösen je Person und Minute. */
const SP_JOIN_PER_MINUTE = 30;

/**
 * Sucht eine Session über ein Link-Token. $column stammt aus dem Code.
 *
 * @return array<string,mixed>|null
 */
function session_by_link_token(string $column, string $token, string $columns): ?array
{
    if (!is_token_format($token)) {
        return null;
    }
    $row = q_one('SELECT ' . $columns . ', ' . $column . ' AS link_token FROM sessions WHERE ' . $column . ' = ?', [$token]);
    if ($row === null || !is_string($row['link_token']) || !hash_equals($row['link_token'], $token)) {
        return null;
    }
    return $row;
}

function h_public_get(Request $request): ApiResponse
{
    $row = session_by_link_token('public_token', $request->params['token'] ?? '', 'id, title, data_json, version, updated_at');
    if ($row === null) {
        fail_not_found('Dieser Link ist ungültig oder wurde deaktiviert.');
    }
    return ok(['session' => [
        'title' => (string) $row['title'],
        // Ohne eingeschränkte Felder und ohne Kontoverknüpfungen (field_visibility.php).
        'data' => session_public_data((string) $row['data_json']),
        'version' => (int) $row['version'],
        'updatedAt' => (string) $row['updated_at'],
        'live' => live_envelope((string) $row['id'], false),
        'serverTime' => now_iso_ms(),
    ]]);
}

function h_public_version(Request $request): ApiResponse
{
    $row = session_by_link_token('public_token', $request->params['token'] ?? '', 'id, version, updated_at');
    if ($row === null) {
        fail_not_found('Dieser Link ist ungültig oder wurde deaktiviert.');
    }
    return ok([
        'version' => (int) $row['version'],
        'updatedAt' => (string) $row['updated_at'],
        'live' => live_envelope((string) $row['id'], false),
        'serverTime' => now_iso_ms(),
    ]);
}

function h_join(Request $request): ApiResponse
{
    $row = session_by_link_token('edit_token', $request->params['token'] ?? '', 'id, owner_id');
    if ($row === null) {
        fail_not_found('Dieser Link ist ungültig oder wurde deaktiviert.');
    }
    $sessionId = (string) $row['id'];
    $userId = $request->userId();
    if ((int) $row['owner_id'] !== $userId) {
        // Verlassen und wieder Beitreten schreibt jedes Mal ins Protokoll: begrenzen.
        $retry = rl_hit(rl_bucket('join', 'user', (string) $userId), SP_JOIN_PER_MINUTE, 60);
        if ($retry !== null) {
            fail(429, 'rate_limited', 'Zu viele Anfragen in kurzer Zeit. Bitte warte ' . $retry . ' Sekunden und versuche es dann erneut.',
                null, [], ['Retry-After' => (string) $retry]);
        }
        session_shares_write($sessionId, static function () use ($sessionId, $userId, $row): void {
            $previous = q_val('SELECT permission FROM session_shares WHERE session_id = ? AND user_id = ?', [$sessionId, $userId]);
            db_upsert('session_shares', ['session_id', 'user_id'], [
                'session_id' => $sessionId,
                'user_id' => $userId,
                'permission' => 'edit',
                'created_at' => now_iso(),
                'created_by' => (int) $row['owner_id'],
            ], ['permission']);
            // Verlauf: nur, wenn der Link wirklich Zugriff gegeben oder erweitert hat. Ohne
            // vorherige Freigabe steht die Person danach bei den Mitwirkenden (member_persons.php).
            if ($previous !== 'edit') {
                $actor = SpActor::web($userId);
                activity_record($sessionId, $actor, 'share', [
                    ['type' => 'share.joined'],
                    ...($previous === null ? member_persons_sync($sessionId, $actor, [$userId], []) : []),
                ], null, false);
            }
        });
    }
    return ok(['sessionId' => $sessionId]);
}

// ── Ablauf-Link (/api/agenda/{token}*) ──────────────────────────────────────
// Ein eigenes Token (sessions.agenda_token): Es öffnet nur diese Routen, nie
// /api/public/*, die Anhänge, attachmentsFrom oder /api/join. Die Daten gehen
// durch die Allowlist session_agenda_data() (agenda.php).

/** @return array<string,mixed> */
function agenda_session_row(Request $request, string $columns): array
{
    $row = session_by_link_token('agenda_token', $request->params['token'] ?? '', $columns);
    if ($row === null) {
        fail_not_found('Dieser Link ist ungültig oder wurde deaktiviert.');
    }
    return $row;
}

function h_agenda_get(Request $request): ApiResponse
{
    $row = agenda_session_row($request, 'id, title, data_json, version, updated_at');
    $data = session_agenda_data(json_decode_stored((string) $row['data_json']));
    unset($row['data_json']);
    return ok(['session' => [
        'title' => (string) $row['title'],
        'data' => $data,
        'version' => (int) $row['version'],
        'updatedAt' => (string) $row['updated_at'],
        'live' => live_envelope((string) $row['id'], false),
        'serverTime' => now_iso_ms(),
    ]]);
}

function h_agenda_version(Request $request): ApiResponse
{
    $row = agenda_session_row($request, 'id, version, updated_at');
    return ok([
        'version' => (int) $row['version'],
        'updatedAt' => (string) $row['updated_at'],
        'live' => live_envelope((string) $row['id'], false),
        'serverTime' => now_iso_ms(),
    ]);
}
