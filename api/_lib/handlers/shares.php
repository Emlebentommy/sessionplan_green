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
        // Verlauf: neue Freigabe oder geänderte Stufe (history.php). Eine neue Freigabe
        // ergänzt die Person bei den Mitwirkenden (member_persons.php), im selben Eintrag.
        if ($previous === null) {
            activity_record($sessionId, $actor, 'share', [
                ['type' => 'share.added', 'permission' => $permission, '_u' => $targetId],
                ...member_persons_sync($sessionId, $actor, [$targetId], []),
            ]);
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
            // Kein Zugriff mehr: die nirgends eingeplante Person fällt weg (member_persons.php).
            activity_record($sessionId, $actor, 'share', [
                ['type' => 'share.removed', '_u' => $targetId, '_p' => (string) $previous],
                ...member_persons_sync($sessionId, $actor, [], [$targetId]),
            ]);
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
            activity_record($sessionId, $actor, 'share', [
                ['type' => 'share.left'],
                ...member_persons_sync($sessionId, $actor, [], [$actor->userId]),
            ], null, false);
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
function session_members_out(array $session, bool $withPermission, bool $withEmail = false): array
{
    $out = [];
    $owner = q_one('SELECT id, name, email, avatar_sha256 FROM users WHERE id = ? AND is_active = 1', [(int) $session['owner_id']]);
    if ($owner !== null) {
        $out[] = user_ref_out((int) $owner['id'], (string) $owner['name'], $owner['avatar_sha256'])
            + ($withPermission ? ['permission' => 'owner'] : [])
            + ($withEmail ? ['email' => (string) $owner['email']] : []);
    }
    $rows = q_all('SELECT u.id, u.name, u.email, u.avatar_sha256, sh.permission
                   FROM session_shares sh JOIN users u ON u.id = sh.user_id
                   WHERE sh.session_id = ? AND u.is_active = 1 AND u.id <> ?
                   ORDER BY ' . sql_lower('u.name') . ', u.id', [$session['id'], (int) $session['owner_id']]);
    foreach ($rows as $r) {
        $out[] = user_ref_out((int) $r['id'], (string) $r['name'], $r['avatar_sha256'])
            + ($withPermission ? ['permission' => (string) $r['permission']] : [])
            + ($withEmail ? ['email' => (string) $r['email']] : []);
    }
    return $out;
}

/**
 * GET /api/sessions/{id}/members – ab Leserecht. Die E-Mail-Adressen nur für
 * die Eigentümer*in (sie sieht sie ohnehin in den Freigaben): Namen wählen die
 * Konten selbst, beim Zusammenlegen unterscheidet die Adresse gleichnamige.
 */
function h_session_members(Request $request): ApiResponse
{
    [$session, $permission] = session_require($request, 'view');
    $withPermission = SP_PERMISSION_RANK[$permission] >= SP_PERMISSION_RANK['edit'];
    return ok(['members' => session_members_out($session, $withPermission, $permission === 'owner')]);
}

// ── Mitwirkende mit Konto zusammenlegen (member_persons.php) ────────────────

/**
 * POST /api/sessions/{id}/persons/link – ab Bearbeitungsrecht. Body
 * { userId, personId?, useAccountName?, commitId? }: Die Person personId
 * steht danach für das Konto userId (das Zugriff haben muss); andere mit dem
 * Konto verknüpfte Personen gehen in ihr auf (session_data_link_person()).
 * Ohne personId bekommt das Konto eine Person, falls noch keine verknüpft ist.
 * Wer nicht Eigentümer*in ist, darf nur zusammenlegen, wenn sich dadurch für
 * kein eingeschränktes Feld ändert, welche Konten es lesen (sonst 403
 * visibility_owner_only). Antwort: { session (wie GET, für die eigene Rolle),
 * person, mergedPersonIds, changed }.
 */
function h_session_person_link(Request $request): ApiResponse
{
    [$session] = session_require($request, 'edit');
    $body = $request->json();
    $errors = [];
    $userId = as_int_in_range(prop($body, 'userId'), 1, 2147483647);
    if ($userId === null) {
        $errors['userId'] = 'userId muss die ID eines Kontos sein (ganze Zahl ab 1).';
    }
    $personId = prop($body, 'personId');
    if ($personId !== null && (!is_string($personId) || $personId === '' || mb_strlen($personId) > 200)) {
        $errors['personId'] = 'personId muss ein Text mit 1 bis 200 Zeichen sein.';
    }
    $useAccountName = prop($body, 'useAccountName') ?? false;
    if (!is_bool($useAccountName)) {
        $errors['useAccountName'] = 'useAccountName muss true oder false sein.';
    }
    $commitId = prop($body, 'commitId');
    if ($commitId !== null && (!is_string($commitId) || !preg_match('/^[A-Za-z0-9_-]{1,64}$/', $commitId))) {
        $errors['commitId'] = 'commitId muss aus 1 bis 64 Zeichen A–Z, a–z, 0–9, _ oder - bestehen.';
    }
    throw_if_errors($errors);

    $id = (string) $session['id'];
    $me = $request->userId();
    $result = history_locked($id, static function () use ($id, $me, $userId, $personId, $useAccountName, $commitId): array {
        $row = history_session_row_locked($id);
        $ownerId = (int) $row['owner_id'];
        $access = session_access_accounts($id, $ownerId);
        if (!isset($access[$userId])) {
            fail_validation(['userId' => 'Dieses Konto hat keinen Zugriff auf diese Session.'], 'Dieses Konto hat keinen Zugriff auf diese Session.');
        }
        $malformed = 'Die Mitwirkenden dieser Session lassen sich nicht ändern.';
        try {
            $data = json_decode_stored((string) $row['data_json']);
        } catch (JsonException) {
            $data = null;
        }
        if (!$data instanceof stdClass) {
            fail_validation(['personId' => $malformed], $malformed);
        }
        plan_upgrade($data);
        $readersBefore = session_restricted_field_readers($data, $ownerId);
        $records = [];
        if ($personId === null) {
            if (is_array($data->persons ?? null) || ($data->persons ?? null) === null) {
                $added = session_data_add_member_persons($data, [['id' => $userId, 'name' => $access[$userId]]]);
            } else {
                fail_validation(['personId' => $malformed], $malformed);
            }
            $person = null;
            foreach ($data->persons as $candidate) {
                if (field_person_account($candidate) === $userId) {
                    $person = $candidate;
                    break;
                }
            }
            $link = ['personId' => (string) ($person->id ?? ''), 'name' => (string) ($person->name ?? ''), 'absorbed' => [],
                'changed' => $added !== []];
            foreach ($added as $p) {
                $records[] = ['type' => 'person.added', 'name' => history_clip($p['name']) ?? '', '_id' => $p['id']];
            }
        } else {
            try {
                $link = session_data_link_person($data, $personId, $userId, $access[$userId], $useAccountName);
            } catch (PersonLinkError $e) {
                $message = match ($e->getMessage()) {
                    'unknown_person' => 'Diese Person gibt es in der Session nicht (mehr).',
                    'linked_elsewhere' => 'Diese Person ist schon mit einem anderen Konto verknüpft.',
                    default => $malformed,
                };
                fail_validation(['personId' => $message], $message);
            }
            $name = history_clip($link['name']) ?? '';
            if ($link['absorbed'] !== []) {
                $records[] = ['type' => 'person.merged', 'name' => $name, 'account' => null,
                    'from' => array_map(static fn (array $a): string => history_clip($a['name']) ?? '', $link['absorbed']),
                    '_a' => $userId, '_id' => $link['personId']];
            } elseif ($link['linked']) {
                $records[] = ['type' => 'person.linked', 'name' => $name, 'account' => null, '_a' => $userId,
                    '_id' => $link['personId'], '_h' => [null, (string) $userId]];
            }
            if ($link['renamed'] !== null) {
                $records[] = ['type' => 'person.renamed', 'from' => history_clip($link['renamed']['from']) ?? '', 'to' => $name,
                    '_id' => $link['personId'], '_h' => [history_value_hash($link['renamed']['from']), history_value_hash($link['renamed']['to'])]];
            }
            if ($link['team'] !== null) {
                $teams = [];
                foreach (is_array($data->teams ?? null) ? $data->teams : [] as $team) {
                    if ($team instanceof stdClass && is_string($team->id ?? null)) {
                        $teams[$team->id] = $team;
                    }
                }
                $to = $link['team']['to'];
                $records[] = ['type' => 'person.team', 'name' => $name, 'from' => null,
                    'to' => isset($teams[$to]) ? history_clip($teams[$to]->name ?? '') : null,
                    '_id' => $link['personId'], '_h' => [null, history_value_hash($to)]];
            }
        }
        $out = [
            'person' => ['id' => $link['personId'], 'name' => $link['name'], 'userId' => $userId],
            'mergedPersonIds' => array_values(array_map(static fn (array $a): string => $a['id'], $link['absorbed'])),
            'changed' => $link['changed'],
        ];
        if (!$link['changed']) {
            return $out;
        }
        // Wer nicht Eigentümer*in ist, darf nicht ändern, wer eingeschränkte Felder liest –
        // geprüft auf allen Feldern, auch denen, die die Person nicht sieht.
        if ($me !== $ownerId && session_restricted_field_readers($data, $ownerId) !== $readersBefore) {
            fail(403, 'visibility_owner_only', SP_MERGE_OWNER_ONLY_MESSAGE, null, ['reason' => 'merge']);
        }
        $json = json_encode_stored($data);
        unset($data);
        if (strlen($json) > SP_SESSION_DATA_MAX) {
            throw payload_too_large(SP_SESSION_DATA_MAX);
        }
        $now = now_iso();
        $changed = q('UPDATE sessions SET data_json = ?, version = version + 1, updated_at = ?, updated_by = ?, commit_id = ?
                      WHERE id = ? AND version = ?', [$json, $now, $me, $commitId, $id, (int) $row['version']])->rowCount();
        if ($changed !== 1) {
            session_conflict($id, $me);
        }
        // Ein eigener Eintrag (nie zusammengefasst): „… mit dem Konto von … zusammengelegt“.
        history_after_write($id, SpActor::web($me), $row, $json, $now, ['records' => $records, 'mergeable' => false]);
        return $out;
    });
    return ok(['session' => session_detail_for($id, $me)] + $result);
}
