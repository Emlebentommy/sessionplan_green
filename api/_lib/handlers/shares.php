<?php
/**
 * /api/sessions/{id}/shares*, public-link, agenda-link, edit-link – Freigaben
 * (nur Owner), sowie das Entfernen einer geteilten Session aus der eigenen Liste.
 */

declare(strict_types=1);

/**
 * @return array<string,mixed>
 */
function shares_out(string $sessionId): array
{
    $rows = q_all('SELECT sh.permission, sh.created_at, u.id, u.name, u.email, u.avatar_sha256
                   FROM session_shares sh JOIN users u ON u.id = sh.user_id
                   WHERE sh.session_id = ?
                   ORDER BY ' . sql_lower('u.name') . ', u.id', [$sessionId]);
    $tokens = q_one('SELECT public_token, agenda_token, edit_token FROM sessions WHERE id = ?', [$sessionId]);
    return [
        'shares' => array_map(static fn (array $r): array => [
            'user' => [
                'id' => (int) $r['id'],
                'name' => (string) $r['name'],
                'email' => (string) $r['email'],
                'avatarUrl' => avatar_url((int) $r['id'], $r['avatar_sha256']),
            ],
            'permission' => (string) $r['permission'],
            'createdAt' => (string) $r['created_at'],
        ], $rows),
        'publicToken' => $tokens['public_token'] ?? null,
        'agendaToken' => $tokens['agenda_token'] ?? null,
        'editToken' => $tokens['edit_token'] ?? null,
    ];
}

/**
 * Wer kein Bearbeitungsrecht mehr hat, kann eigene, noch nie verwendete
 * Uploads nicht mehr in den Plan bringen: Sie werden sofort gelöscht, statt
 * bis zum Ablauf der Karenzzeit das Kontingent der Owner-Person zu belegen.
 */
function share_revoked_edit(string $sessionId, int $userId): void
{
    if (attachments_exist($sessionId)) {
        attachments_delete_unreferenced($sessionId, null, $userId, true);
    }
}

function share_target_user_id(Request $request): int
{
    $userId = parse_id_segment($request->params['userId'] ?? '');
    if ($userId === null) {
        fail(400, 'bad_request', 'Ungültige Personen-ID.');
    }
    return $userId;
}

function h_shares_list(Request $request): ApiResponse
{
    [$session] = session_require($request, 'owner');
    return ok(shares_out((string) $session['id']));
}

function h_share_put(Request $request): ApiResponse
{
    [$session] = session_require($request, 'owner');
    $targetId = share_target_user_id($request);
    $body = $request->json();
    $permission = prop($body, 'permission');

    $errors = [];
    if (!in_array($permission, ['view', 'edit'], true)) {
        $errors['permission'] = 'permission muss "view" oder "edit" sein.';
    }
    if ($targetId === (int) $session['owner_id']) {
        $errors['userId'] = 'Die Session gehört dieser Person bereits.';
    } else {
        $target = find_user($targetId);
        if ($target === null || !(int) $target['is_active']) {
            $errors['userId'] = 'Diese Person gibt es nicht oder sie ist deaktiviert.';
        }
    }
    throw_if_errors($errors);

    db_upsert('session_shares', ['session_id', 'user_id'], [
        'session_id' => $session['id'],
        'user_id' => $targetId,
        'permission' => $permission,
        'created_at' => now_iso(),
        'created_by' => $request->userId(),
    ], ['permission']);
    if ($permission === 'view') {
        share_revoked_edit((string) $session['id'], $targetId);
    }
    return ok(shares_out((string) $session['id']));
}

function h_share_delete(Request $request): ApiResponse
{
    [$session] = session_require($request, 'owner');
    $targetId = share_target_user_id($request);
    q('DELETE FROM session_shares WHERE session_id = ? AND user_id = ?', [$session['id'], $targetId]);
    session_user_prefs_forget((string) $session['id'], $targetId);
    share_revoked_edit((string) $session['id'], $targetId);
    return ok(shares_out((string) $session['id']));
}

function h_share_delete_me(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'view');
    if ($permission === 'owner') {
        fail_validation([], 'Die Session gehört dir. Du kannst sie löschen oder übertragen.');
    }
    q('DELETE FROM session_shares WHERE session_id = ? AND user_id = ?', [$session['id'], $request->userId()]);
    session_user_prefs_forget((string) $session['id'], $request->userId());
    share_revoked_edit((string) $session['id'], $request->userId());
    return ok(['ok' => true]);
}

/** Aktiviert (neues Token) oder deaktiviert einen Link. $column aus dem Code. */
function session_link_toggle(Request $request, string $column): ?string
{
    [$session] = session_require($request, 'owner');
    $enabled = prop($request->json(), 'enabled');
    if (!is_bool($enabled)) {
        fail_validation(['enabled' => 'enabled muss true oder false sein.']);
    }
    $token = $enabled ? random_token() : null;
    q('UPDATE sessions SET ' . $column . ' = ? WHERE id = ?', [$token, $session['id']]);
    return $token;
}

function h_session_public_link(Request $request): ApiResponse
{
    return ok(['publicToken' => session_link_toggle($request, 'public_token')]);
}

/** Ablauf-Link: eigenes Token, zeigt nur den Ablauf (agenda.php). */
function h_session_agenda_link(Request $request): ApiResponse
{
    return ok(['agendaToken' => session_link_toggle($request, 'agenda_token')]);
}

function h_session_edit_link(Request $request): ApiResponse
{
    return ok(['editToken' => session_link_toggle($request, 'edit_token')]);
}

// ── Mitglieder (Personen mit Zugriff) ───────────────────────────────────────

/**
 * Wer Zugriff auf die Session hat: zuerst die Owner-Person, dann die
 * Freigaben nach Name. Nur aktive Konten, nie E-Mail-Adressen. `permission`
 * nur, wenn $withPermission (Aufrufende mit Bearbeitungsrecht). Grundlage für
 * Profilbilder verknüpfter Mitwirkender (`persons[].userId`) und die Auswahl
 * im Block-Dialog; die Feld-Sichtbarkeit nutzt dieselbe Verknüpfung.
 *
 * @param array<string,mixed> $session
 * @return list<array<string,mixed>>
 */
function session_members_out(array $session, bool $withPermission): array
{
    $out = [];
    $owner = q_one('SELECT id, name, avatar_sha256 FROM users WHERE id = ? AND is_active = 1', [(int) $session['owner_id']]);
    if ($owner !== null) {
        $out[] = user_ref_out((int) $owner['id'], (string) $owner['name'], $owner['avatar_sha256'])
            + ($withPermission ? ['permission' => 'owner'] : []);
    }
    $rows = q_all('SELECT u.id, u.name, u.avatar_sha256, sh.permission
                   FROM session_shares sh JOIN users u ON u.id = sh.user_id
                   WHERE sh.session_id = ? AND u.is_active = 1 AND u.id <> ?
                   ORDER BY ' . sql_lower('u.name') . ', u.id', [$session['id'], (int) $session['owner_id']]);
    foreach ($rows as $r) {
        $out[] = user_ref_out((int) $r['id'], (string) $r['name'], $r['avatar_sha256'])
            + ($withPermission ? ['permission' => (string) $r['permission']] : []);
    }
    return $out;
}

/** GET /api/sessions/{id}/members – ab Leserecht. */
function h_session_members(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'view');
    $withPermission = SP_PERMISSION_RANK[$permission] >= SP_PERMISSION_RANK['edit'];
    return ok(['members' => session_members_out($session, $withPermission)]);
}
