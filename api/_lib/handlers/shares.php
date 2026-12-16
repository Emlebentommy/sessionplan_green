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

/**
 * Ändert Freigaben einer Session in einer Transaktion (mit Protokoll-Eintrag):
 * sperrt zuerst die Session-Zeile (MySQL, wie activity_record()); $fn liest die
 * bisherige Freigabe dann ohne FOR UPDATE. Ein FOR UPDATE auf eine Freigabe,
 * die es noch nicht gibt, nähme unter InnoDB (REPEATABLE READ) eine
 * Lücken-Sperre, und zwei gleichzeitige Beitritte warteten beim Einfügen
 * aufeinander (Deadlock 1213 → 500). Seltene Deadlocks zwischen benachbarten
 * Sessions wiederholt db_retry_on_deadlock().
 *
 * @param callable(): void $fn
 */
function session_shares_write(string $sessionId, callable $fn): void
{
    db_retry_on_deadlock(static fn () => db_tx(static function () use ($sessionId, $fn): void {
        if (db_driver() === 'mysql') {
            q('SELECT id FROM sessions WHERE id = ? FOR UPDATE', [$sessionId]);
        }
        $fn();
    }));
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

    $sessionId = (string) $session['id'];
    $actor = SpActor::web($request->userId());
    session_shares_write($sessionId, static function () use ($sessionId, $targetId, $permission, $request, $actor): void {
        $previous = q_val('SELECT permission FROM session_shares WHERE session_id = ? AND user_id = ?', [$sessionId, $targetId]);
        db_upsert('session_shares', ['session_id', 'user_id'], [
            'session_id' => $sessionId,
            'user_id' => $targetId,
            'permission' => $permission,
            'created_at' => now_iso(),
            'created_by' => $request->userId(),
        ], ['permission']);
        // Verlauf: neue Freigabe oder geänderte Stufe (history.php).
        if ($previous === null) {
            activity_record($sessionId, $actor, 'share', [['type' => 'share.added', 'permission' => $permission, '_u' => $targetId]]);
        } elseif ($previous !== $permission) {
            activity_record($sessionId, $actor, 'share', [['type' => 'share.changed', 'from' => (string) $previous, 'to' => $permission, '_u' => $targetId]]);
        }
    });
    if ($permission === 'view') {
        share_revoked_edit((string) $session['id'], $targetId);
    }
    return ok(shares_out((string) $session['id']));
}

function h_share_delete(Request $request): ApiResponse
{
    [$session] = session_require($request, 'owner');
    $targetId = share_target_user_id($request);
    $sessionId = (string) $session['id'];
    $actor = SpActor::web($request->userId());
    session_shares_write($sessionId, static function () use ($sessionId, $targetId, $actor): void {
        $previous = q_val('SELECT permission FROM session_shares WHERE session_id = ? AND user_id = ?', [$sessionId, $targetId]);
        q('DELETE FROM session_shares WHERE session_id = ? AND user_id = ?', [$sessionId, $targetId]);
        if ($previous !== null) {
            activity_record($sessionId, $actor, 'share', [['type' => 'share.removed', '_u' => $targetId, '_p' => (string) $previous]]);
        }
    });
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
    $sessionId = (string) $session['id'];
    $actor = SpActor::web($request->userId());
    session_shares_write($sessionId, static function () use ($sessionId, $actor): void {
        if (q('DELETE FROM session_shares WHERE session_id = ? AND user_id = ?', [$sessionId, $actor->userId])->rowCount() > 0) {
            activity_record($sessionId, $actor, 'share', [['type' => 'share.left']], null, false);
        }
    });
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
    $sessionId = (string) $session['id'];
    $actor = SpActor::web($request->userId());
    db_tx(static function () use ($column, $token, $sessionId, $actor): void {
        $previous = q_val('SELECT ' . $column . ' FROM sessions WHERE id = ?' . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$sessionId]);
        q('UPDATE sessions SET ' . $column . ' = ? WHERE id = ?', [$token, $sessionId]);
        // Verlauf: ein-/ausgeschaltet oder erneuert (nur kurze Hashes der Tokens, nie die Tokens).
        $hash = static fn (mixed $t): ?string => is_string($t) ? substr(hash('sha256', $t), 0, 12) : null;
        if ($previous !== null || $token !== null) {
            $before = $hash($previous);
            $after = $hash($token);
            $type = ['public_token' => 'link.public', 'agenda_token' => 'link.agenda', 'edit_token' => 'link.edit'][$column];
            activity_record($sessionId, $actor, 'share', [['type' => $type, 'action' => history_link_action($before, $after), '_h' => [$before, $after]]]);
        }
    });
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
