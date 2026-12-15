<?php
/**
 * /api/public/{token}* – öffentlicher Lese-Link (ohne Login) und
 * /api/join/{token} – Bearbeiten-per-Link einlösen (mit Login).
 */

declare(strict_types=1);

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
        'data' => json_decode_stored((string) $row['data_json']),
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
        db_upsert('session_shares', ['session_id', 'user_id'], [
            'session_id' => $sessionId,
            'user_id' => $userId,
            'permission' => 'edit',
            'created_at' => now_iso(),
            'created_by' => (int) $row['owner_id'],
        ], ['permission']);
    }
    return ok(['sessionId' => $sessionId]);
}
