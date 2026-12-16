<?php
/**
 * /api/sessions/{id}/live (lesen: view, schreiben: edit) und
 * /api/public/{token}/live (öffentlicher Lese-Link) und /api/agenda/{token}/live
 * (Ablauf-Link). Siehe live.php.
 */

declare(strict_types=1);

function h_session_live_get(Request $request): ApiResponse
{
    [$session] = session_require($request, 'view');
    return ok(['live' => live_envelope((string) $session['id']), 'serverTime' => now_iso_ms()]);
}

function h_session_live_put(Request $request): ApiResponse
{
    [$session] = session_require($request, 'edit');
    $body = $request->json(SP_LIVE_BODY_LIMIT);

    $errors = [];
    $state = prop($body, 'state');
    if (!has_prop($body, 'state') || ($state !== null && !$state instanceof stdClass)) {
        $errors['state'] = 'state muss ein Objekt oder null sein.';
    }
    $baseVersion = as_int_in_range(prop($body, 'baseVersion'), 0, PHP_INT_MAX);
    if ($baseVersion === null) {
        $errors['baseVersion'] = 'baseVersion muss eine ganze Zahl ≥ 0 sein.';
    }
    $event = live_event_from_body($body, $errors);
    throw_if_errors($errors);

    $stateJson = $state === null ? null : json_encode_input($state);
    if ($stateJson !== null && strlen($stateJson) > SP_LIVE_STATE_MAX) {
        throw payload_too_large(SP_LIVE_STATE_MAX);
    }
    if ($stateJson !== null && !json_depth_within($stateJson, SP_LIVE_STATE_MAX_DEPTH)) {
        fail_validation(['state' => 'state darf höchstens ' . SP_LIVE_STATE_MAX_DEPTH . ' Ebenen tief verschachtelt sein.']);
    }

    $id = (string) $session['id'];
    $now = now_iso();
    $userId = $request->userId();
    // Speichern und Verlauf (Start/Stopp abgeleitet, weitere Aktionen aus `event`) in einer Transaktion.
    $version = db_retry_on_deadlock(static fn (): ?int => db_tx(static function () use ($id, $stateJson, $state, $baseVersion, $userId, $now, $event): ?int {
        $previous = q_val('SELECT state_json FROM session_live WHERE session_id = ?' . (db_driver() === 'mysql' ? ' FOR UPDATE' : ''), [$id]);
        $version = live_store($id, $stateJson, $baseVersion, $userId, $now);
        if ($version !== null) {
            live_record_activity($id, SpActor::web($userId), is_string($previous) ? json_decode_stored($previous) : null, $state, $event, $now);
        }
        return $version;
    }));
    if ($version === null) {
        fail(409, 'conflict', 'Der Live-Zustand wurde inzwischen geändert.', null,
            ['live' => live_envelope($id), 'serverTime' => now_iso_ms()]);
    }
    return ok([
        'live' => [
            'version' => $version,
            'updatedAt' => $now,
            'updatedBy' => user_ref_out($request->userId(), (string) ($request->user['name'] ?? ''), $request->user['avatar_sha256'] ?? null),
            'state' => $state,
        ],
        'serverTime' => now_iso_ms(),
    ]);
}

function h_public_live(Request $request): ApiResponse
{
    $row = session_by_link_token('public_token', $request->params['token'] ?? '', 'id');
    if ($row === null) {
        fail_not_found('Dieser Link ist ungültig oder wurde deaktiviert.');
    }
    return ok(['live' => live_envelope((string) $row['id'], false), 'serverTime' => now_iso_ms()]);
}

function h_agenda_live(Request $request): ApiResponse
{
    $row = agenda_session_row($request, 'id');
    return ok(['live' => live_envelope((string) $row['id'], false), 'serverTime' => now_iso_ms()]);
}

// ── Verlauf des Live-Modus (history.php) ─────────────────────────────────────

/** Erlaubte Hinweise des Clients, was eine Live-Aktion war. */
const SP_LIVE_EVENT_TYPES = ['jump', 'next', 'previous', 'pause', 'resume', 'extend', 'setAutoAdvance'];

/**
 * Optionaler Hinweis `event: { type, itemId?, ms?, value? }` für das
 * Aktivitätsprotokoll. Start und Stopp leitet der Server selbst ab; ohne
 * Hinweis wird nichts weiter protokolliert. Ungültig → 422 fields.event.
 *
 * @param array<string,string> $errors
 * @return array{type: string, itemId: ?string, ms: ?int, value: ?bool}|null
 */
function live_event_from_body(stdClass $body, array &$errors): ?array
{
    $event = prop($body, 'event');
    if ($event === null) {
        return null;
    }
    $invalid = static function () use (&$errors): null {
        $errors['event'] = 'event ist ungültig.';
        return null;
    };
    if (!$event instanceof stdClass) {
        return $invalid();
    }
    $vars = get_object_vars($event);
    if (array_diff(array_keys($vars), ['type', 'itemId', 'ms', 'value']) !== []
        || !in_array($vars['type'] ?? null, SP_LIVE_EVENT_TYPES, true)) {
        return $invalid();
    }
    $itemId = $vars['itemId'] ?? null;
    if ($itemId !== null && (!is_string($itemId) || $itemId === '' || strlen($itemId) > 64 || has_control_chars($itemId))) {
        return $invalid();
    }
    $ms = $vars['ms'] ?? null;
    if ($ms !== null && as_int_in_range($ms, -86_400_000, 86_400_000) === null) {
        return $invalid();
    }
    $value = $vars['value'] ?? null;
    if ($value !== null && !is_bool($value)) {
        return $invalid();
    }
    return ['type' => (string) $vars['type'], 'itemId' => $itemId, 'ms' => $ms !== null ? (int) $ms : null, 'value' => $value];
}

/** Ob ein Live-Zustand eine laufende (nicht beendete) Runde ist; liefert deren runId. */
function live_running_run(mixed $state): ?string
{
    if (!$state instanceof stdClass || !is_string($state->runId ?? null) || $state->runId === '') {
        return null;
    }
    return ($state->endedAt ?? null) === null ? $state->runId : null;
}

/**
 * Protokolliert eine Live-Aktion (Art live; je Person innerhalb von 10
 * Minuten zusammengefasst): live.started/live.stopped aus dem Vergleich von
 * altem und neuem Zustand, weitere aus dem Hinweis des Clients. Titel der
 * Blöcke kommen aus dem aktuellen Plan (zum Zeitpunkt festgehalten).
 *
 * @param array{type: string, itemId: ?string, ms: ?int, value: ?bool}|null $event
 */
function live_record_activity(string $sessionId, SpActor $actor, mixed $previous, mixed $state, ?array $event, string $now): void
{
    $before = live_running_run($previous);
    $after = live_running_run($state);
    $records = [];
    $plan = null;
    $loadPlan = static function () use (&$plan, $sessionId): stdClass {
        if ($plan === null) {
            $decoded = json_decode_stored((string) (q_val('SELECT data_json FROM sessions WHERE id = ?', [$sessionId]) ?? ''));
            $plan = $decoded instanceof stdClass ? $decoded : new stdClass();
        }
        return $plan;
    };
    $dayRef = static function (mixed $source) use ($loadPlan): ?array {
        $dayId = $source instanceof stdClass && is_string($source->dayId ?? null) ? $source->dayId : null;
        if ($dayId === null) {
            return null;
        }
        $data = $loadPlan();
        return history_day_ref(history_days($data, history_first_day_id($data) ?? '#first'), $dayId);
    };
    if ($before !== null && $before !== $after) {
        $record = ['type' => 'live.stopped'];
        $ref = $dayRef($previous);
        $records[] = $ref !== null ? $record + ['day' => $ref] : $record;
    }
    if ($after !== null && $after !== $before) {
        $record = ['type' => 'live.started'];
        $ref = $dayRef($state);
        $records[] = $ref !== null ? $record + ['day' => $ref] : $record;
    }
    if ($event !== null) {
        $type = $event['type'];
        if (in_array($type, ['jump', 'next', 'previous'], true)) {
            $title = null;
            if ($event['itemId'] !== null) {
                $item = history_index($loadPlan(), '#first')['items'][$event['itemId']]['item'] ?? null;
                $title = $item instanceof stdClass ? history_item_title($item) : null;
            }
            $records[] = ['type' => 'live.step', 'how' => $type, 'itemId' => $title !== null ? $event['itemId'] : null, 'title' => $title];
        } elseif ($type === 'pause' || $type === 'resume') {
            $records[] = ['type' => $type === 'pause' ? 'live.paused' : 'live.resumed'];
        } elseif ($type === 'extend' && $event['ms'] !== null && $event['ms'] !== 0) {
            $records[] = ['type' => 'live.extended', 'ms' => $event['ms']];
        } elseif ($type === 'setAutoAdvance' && $event['value'] !== null) {
            $records[] = ['type' => 'live.autoAdvance', 'to' => $event['value']];
        }
    }
    activity_record($sessionId, $actor, 'live', $records, $now);
}
