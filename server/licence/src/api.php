<?php
declare(strict_types=1);

// JSON API used by the Mail Studio Pro app.
//   POST /api/v1/login  {key, pc_id, pc_name, app_version}  -> {ok, session, expires_at, label, end_date}
//   POST /api/v1/check  {session}                           -> {ok, status}
// Errors: {ok:false, error:<code>, message:<text>} with a matching HTTP status.

function api_reply(int $status, array $body): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($body, JSON_UNESCAPED_SLASHES);
    exit;
}

function api_fail(int $status, string $code, string $message): never
{
    api_reply($status, ['ok' => false, 'error' => $code, 'message' => $message]);
}

function api_input(): array
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        api_fail(405, 'method', 'Use POST.');
    }
    $raw = file_get_contents('php://input', false, null, 0, 8192);
    $data = json_decode($raw ?: '', true);
    if (!is_array($data)) {
        api_fail(400, 'bad_request', 'Invalid request.');
    }
    return $data;
}

/** The licence's current state as one of: active, deactivated, expired. */
function licence_state(array $l): string
{
    if ($l['status'] !== 'active') {
        return 'deactivated';
    }
    return is_past_end($l['end_date']) ? 'expired' : 'active';
}

function api_login(): never
{
    $in = api_input();
    $key = (string)($in['key'] ?? '');
    $pcId = strtolower((string)($in['pc_id'] ?? ''));
    $pcName = mb_substr(trim((string)($in['pc_name'] ?? '')), 0, 120);
    $version = mb_substr((string)($in['app_version'] ?? ''), 0, 32);
    if (!preg_match('/^[0-9a-f]{64}$/', $pcId)) {
        api_fail(400, 'bad_request', 'Invalid PC identifier.');
    }
    if (too_many_failures('login')) {
        api_fail(429, 'too_many_attempts', 'Too many wrong keys from this network. Wait 15 minutes and try again.');
    }
    if (strlen(normalize_key($key)) !== 20) {
        record_failure('login');
        api_fail(401, 'invalid_key', 'This licence key is not valid. Check it and try again.');
    }

    $pdo = db();
    $pdo->beginTransaction();
    $st = $pdo->prepare('SELECT * FROM licences WHERE key_hash = ? FOR UPDATE');
    $st->execute([key_hash($key)]);
    $l = $st->fetch();
    if (!$l) {
        $pdo->rollBack();
        record_failure('login');
        log_event(null, 'login_unknown_key', 'hint ' . key_hint($key));
        api_fail(401, 'invalid_key', 'This licence key is not valid. Check it and try again.');
    }
    $state = licence_state($l);
    if ($state === 'deactivated') {
        $pdo->rollBack();
        log_event((int)$l['id'], 'login_refused', 'deactivated');
        api_fail(403, 'deactivated', 'This licence key has been deactivated. Contact your supplier.');
    }
    if ($state === 'expired') {
        $pdo->rollBack();
        log_event((int)$l['id'], 'login_refused', 'expired ' . $l['end_date']);
        api_fail(403, 'expired', 'This licence key expired on ' . $l['end_date'] . '. Contact your supplier to renew it.');
    }
    if ($l['pc_id'] !== null && $l['pc_id'] !== $pcId) {
        $pdo->rollBack();
        log_event((int)$l['id'], 'login_refused', 'other PC: ' . $pcName);
        api_fail(409, 'other_pc', 'This licence key is already in use on another PC (' . ($l['pc_name'] ?: 'unknown') . '). Each key works on one PC. Contact your supplier to move it.');
    }

    $now = now_utc();
    $firstBind = $l['pc_id'] === null;
    $pdo->prepare(
        'UPDATE licences SET pc_id = ?, pc_name = ?, bound_at = COALESCE(bound_at, ?), last_login_at = ?, last_seen_at = ?,
           last_ip = ?, app_version = ?, logins = logins + 1 WHERE id = ?'
    )->execute([$pcId, $pcName ?: $l['pc_name'], $now, $now, $now, client_ip(), $version, $l['id']]);
    $pdo->commit();
    log_event((int)$l['id'], $firstBind ? 'login_first_pc' : 'login', $pcName);

    $iat = time();
    $exp = $iat + 3600 * (int)config()['session_hours'];
    $payload = ['v' => 1, 'lid' => (int)$l['id'], 'pc' => $pcId, 'iat' => $iat, 'exp' => $exp, 'end' => $l['end_date'], 'label' => $l['label']];
    api_reply(200, [
        'ok' => true,
        'session' => sign_session($payload),
        'expires_at' => gmdate('c', $exp),
        'label' => $l['label'],
        'end_date' => $l['end_date'],
    ]);
}

/** Heartbeat: is the key behind this session still usable on this PC? Works after the 24 hours too. */
function api_check(): never
{
    $in = api_input();
    $p = read_session((string)($in['session'] ?? ''));
    if ($p === null || !isset($p['lid'], $p['pc'])) {
        api_fail(401, 'bad_session', 'Session not recognised. Sign in again.');
    }
    $st = db()->prepare('SELECT * FROM licences WHERE id = ?');
    $st->execute([(int)$p['lid']]);
    $l = $st->fetch();
    if (!$l) {
        api_reply(200, ['ok' => false, 'status' => 'deactivated', 'message' => 'This licence key no longer exists.']);
    }
    if ($l['pc_id'] !== $p['pc']) {
        api_reply(200, ['ok' => false, 'status' => 'other_pc', 'message' => 'This licence key was moved to another PC.']);
    }
    $state = licence_state($l);
    db()->prepare('UPDATE licences SET last_seen_at = ?, last_ip = ? WHERE id = ?')->execute([now_utc(), client_ip(), $l['id']]);
    if ($state !== 'active') {
        api_reply(200, [
            'ok' => false,
            'status' => $state,
            'message' => $state === 'expired' ? 'This licence key expired on ' . $l['end_date'] . '.' : 'This licence key has been deactivated.',
        ]);
    }
    api_reply(200, ['ok' => true, 'status' => 'active', 'end_date' => $l['end_date'], 'label' => $l['label']]);
}
