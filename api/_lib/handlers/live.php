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
    $version = live_store($id, $stateJson, $baseVersion, $request->userId(), $now);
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
