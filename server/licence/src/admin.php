<?php
declare(strict_types=1);

// Password-protected admin page: create keys, deactivate, reset the PC, set end dates.

function admin_session_start(): void
{
    session_name('msp_admin');
    session_set_cookie_params(['lifetime' => 0, 'path' => '/admin', 'secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
    session_start();
    if (empty($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }
    // Sign out after 8 hours of inactivity.
    if (!empty($_SESSION['admin']) && (time() - (int)($_SESSION['seen'] ?? 0)) > 8 * 3600) {
        $_SESSION = ['csrf' => bin2hex(random_bytes(32))];
    }
    $_SESSION['seen'] = time();
}

function admin_csrf_ok(): bool
{
    return hash_equals((string)($_SESSION['csrf'] ?? ''), (string)($_POST['csrf'] ?? ''));
}

function admin_redirect(string $to): never
{
    header('Location: ' . $to);
    exit;
}

function admin_flash(string $msg, string $tone = 'ok'): void
{
    $_SESSION['flash'] = [$msg, $tone];
}

function admin_page(string $title, string $body): never
{
    header('Content-Type: text/html; charset=utf-8');
    header('X-Frame-Options: DENY');
    header("Content-Security-Policy: default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'");
    header('Referrer-Policy: no-referrer');
    $flash = '';
    if (!empty($_SESSION['flash'])) {
        [$m, $t] = $_SESSION['flash'];
        unset($_SESSION['flash']);
        $flash = '<div class="flash ' . h($t) . '">' . h($m) . '</div>';
    }
    $nav = !empty($_SESSION['admin'])
        ? '<form method="post" action="/admin/logout" class="logout"><input type="hidden" name="csrf" value="' . h($_SESSION['csrf']) . '"><a href="/admin">All keys</a> <button>Sign out</button></form>'
        : '';
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        . '<meta name="robots" content="noindex,nofollow"><title>' . h($title) . ' · Mail Studio Pro licences</title><style>' . ADMIN_CSS . '</style></head><body>'
        . '<header><strong>Mail Studio Pro · Licences</strong>' . $nav . '</header><main>' . $flash . $body . '</main></body></html>';
    exit;
}

const ADMIN_CSS = <<<'CSS'
*{box-sizing:border-box}body{margin:0;font:14px/1.5 system-ui,Segoe UI,Arial,sans-serif;background:#f4f5f9;color:#1d1f2b}
header{display:flex;justify-content:space-between;align-items:center;padding:12px 24px;background:#1d1f2b;color:#fff}
header a{color:#c7c9ff;margin-right:12px}main{max-width:1150px;margin:24px auto;padding:0 16px}
.card{background:#fff;border:1px solid #e1e3ec;border-radius:10px;padding:18px;margin-bottom:18px}
h1{font-size:20px;margin:0 0 12px}h2{font-size:16px;margin:0 0 10px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px;border-bottom:1px solid #eceef4;vertical-align:top}
th{font-size:12px;text-transform:uppercase;color:#6b6f85}input,select,textarea{font:inherit;padding:7px 9px;border:1px solid #cfd2de;border-radius:7px}
button{font:inherit;padding:7px 12px;border:1px solid #cfd2de;border-radius:7px;background:#fff;cursor:pointer}
button.primary{background:#5b5bf0;color:#fff;border-color:#5b5bf0}button.danger{color:#b3261e;border-color:#e7b4b0}
.badge{display:inline-block;padding:1px 8px;border-radius:99px;font-size:12px;font-weight:600}
.active{background:#dcf5e6;color:#17663a}.deactivated{background:#f9dcdc;color:#9b1c1c}.expired{background:#fdecc8;color:#8a5300}
.muted{color:#6b6f85;font-size:12px}.row{display:flex;gap:10px;flex-wrap:wrap;align-items:end}.row label{display:flex;flex-direction:column;gap:4px}
.flash{padding:10px 14px;border-radius:8px;margin-bottom:16px}.flash.ok{background:#dcf5e6}.flash.err{background:#f9dcdc}
.key{font:600 22px/1.4 Consolas,monospace;letter-spacing:1px;background:#f4f5f9;padding:12px;border-radius:8px;user-select:all}
.logout{display:inline}.actions form{display:inline-block;margin:0 4px 4px 0}
CSS;

function admin_require_login(): void
{
    if (empty($_SESSION['admin'])) {
        admin_redirect('/admin/login');
    }
}

function admin_state(array $l): string
{
    if ($l['status'] !== 'active') {
        return 'deactivated';
    }
    return is_past_end($l['end_date']) ? 'expired' : 'active';
}

function admin_route(string $path): never
{
    admin_session_start();
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if ($method === 'POST' && !admin_csrf_ok()) {
        http_response_code(400);
        admin_page('Error', '<div class="card">The form expired. Go back and try again.</div>');
    }
    switch ($path) {
        case '/admin/login':
            $method === 'POST' ? admin_do_login() : admin_login_form();
        case '/admin/logout':
            $_SESSION = [];
            session_regenerate_id(true);
            admin_redirect('/admin/login');
        case '/admin':
        case '/admin/':
            admin_require_login();
            admin_list();
        case '/admin/create':
            admin_require_login();
            $method === 'POST' ? admin_create() : admin_redirect('/admin');
        case '/admin/licence':
            admin_require_login();
            admin_detail((int)($_GET['id'] ?? 0));
        case '/admin/action':
            admin_require_login();
            $method === 'POST' ? admin_action() : admin_redirect('/admin');
    }
    http_response_code(404);
    admin_page('Not found', '<div class="card">Page not found.</div>');
}

function admin_login_form(string $error = ''): never
{
    admin_page('Sign in', '<div class="card" style="max-width:380px;margin:60px auto"><h1>Sign in</h1>'
        . ($error ? '<div class="flash err">' . h($error) . '</div>' : '')
        . '<form method="post" action="/admin/login"><input type="hidden" name="csrf" value="' . h($_SESSION['csrf']) . '">'
        . '<p><label>Username<br><input name="user" autocomplete="username" required style="width:100%"></label></p>'
        . '<p><label>Password<br><input name="pass" type="password" autocomplete="current-password" required style="width:100%"></label></p>'
        . '<button class="primary">Sign in</button></form></div>');
}

function admin_do_login(): never
{
    $c = config();
    if (too_many_failures('admin')) {
        admin_login_form('Too many failed sign-ins from this network. Wait 15 minutes.');
    }
    $ok = $c['admin_hash'] !== ''
        && hash_equals($c['admin_user'], (string)($_POST['user'] ?? ''))
        && password_verify((string)($_POST['pass'] ?? ''), $c['admin_hash']);
    if (!$ok) {
        record_failure('admin');
        log_event(null, 'admin_login_failed', (string)($_POST['user'] ?? ''));
        admin_login_form('Wrong username or password.');
    }
    session_regenerate_id(true);
    $_SESSION['admin'] = true;
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
    log_event(null, 'admin_login', '');
    admin_redirect('/admin');
}

function admin_list(): never
{
    $q = trim((string)($_GET['q'] ?? ''));
    $sql = 'SELECT * FROM licences';
    $args = [];
    if ($q !== '') {
        $sql .= ' WHERE label LIKE ? OR pc_name LIKE ? OR key_hint LIKE ?';
        $like = '%' . $q . '%';
        $args = [$like, $like, '%' . strtoupper($q) . '%'];
    }
    $st = db()->prepare($sql . ' ORDER BY created_at DESC LIMIT 500');
    $st->execute($args);
    $rows = $st->fetchAll();
    $counts = db()->query("SELECT COUNT(*) total, SUM(status='active') active, SUM(pc_id IS NOT NULL) bound, SUM(last_seen_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY) seen FROM licences")->fetch();

    $csrf = h($_SESSION['csrf']);
    $html = '<div class="card"><h1>Create a licence key</h1><form method="post" action="/admin/create" class="row">'
        . '<input type="hidden" name="csrf" value="' . $csrf . '">'
        . '<label>Customer / label<input name="label" required maxlength="120" placeholder="e.g. Rahul Traders" style="width:260px"></label>'
        . '<label>End date (optional)<input type="date" name="end_date"></label>'
        . '<label>Notes (optional)<input name="notes" maxlength="500" style="width:260px"></label>'
        . '<button class="primary">Create key</button></form>'
        . '<p class="muted">Each key works on one PC. The customer signs in with it every 24 hours.</p></div>';

    $html .= '<div class="card"><div class="row" style="justify-content:space-between"><h2>Licence keys</h2>'
        . '<form method="get" action="/admin" class="row"><input name="q" value="' . h($q) . '" placeholder="Search customer, PC or last 5 characters"><button>Search</button></form></div>'
        . '<p class="muted">' . (int)$counts['total'] . ' keys · ' . (int)$counts['active'] . ' active · ' . (int)$counts['bound'] . ' in use on a PC · ' . (int)$counts['seen'] . ' seen in the last 24 hours</p>'
        . '<table><tr><th>Customer</th><th>Key</th><th>Status</th><th>PC</th><th>Last seen</th><th>End date</th><th></th></tr>';
    foreach ($rows as $l) {
        $s = admin_state($l);
        $html .= '<tr><td>' . h($l['label']) . '</td><td>…' . h($l['key_hint']) . '</td><td><span class="badge ' . $s . '">' . $s . '</span></td>'
            . '<td>' . ($l['pc_name'] ? h($l['pc_name']) : '<span class="muted">not used yet</span>') . '</td>'
            . '<td>' . ($l['last_seen_at'] ? h($l['last_seen_at']) . ' UTC' : '—') . '</td><td>' . h($l['end_date'] ?? '—') . '</td>'
            . '<td><a href="/admin/licence?id=' . (int)$l['id'] . '">Manage</a></td></tr>';
    }
    if (!$rows) {
        $html .= '<tr><td colspan="7" class="muted">No keys yet.</td></tr>';
    }
    admin_page('Licence keys', $html . '</table></div>');
}

function admin_create(): never
{
    $label = trim((string)($_POST['label'] ?? ''));
    $notes = trim((string)($_POST['notes'] ?? ''));
    $end = trim((string)($_POST['end_date'] ?? ''));
    if ($label === '') {
        admin_flash('Enter a customer or label.', 'err');
        admin_redirect('/admin');
    }
    if ($end !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $end)) {
        admin_flash('The end date is not valid.', 'err');
        admin_redirect('/admin');
    }
    $key = generate_key();
    db()->prepare('INSERT INTO licences (key_hash, key_hint, label, notes, end_date) VALUES (?, ?, ?, ?, ?)')
        ->execute([key_hash($key), key_hint($key), mb_substr($label, 0, 120), $notes !== '' ? mb_substr($notes, 0, 500) : null, $end !== '' ? $end : null]);
    $id = (int)db()->lastInsertId();
    log_event($id, 'created', $label);
    $_SESSION['new_key'] = [$id, $key];
    admin_redirect('/admin/licence?id=' . $id);
}

function admin_detail(int $id): never
{
    $st = db()->prepare('SELECT * FROM licences WHERE id = ?');
    $st->execute([$id]);
    $l = $st->fetch();
    if (!$l) {
        admin_flash('Key not found.', 'err');
        admin_redirect('/admin');
    }
    $csrf = h($_SESSION['csrf']);
    $html = '';
    if (!empty($_SESSION['new_key']) && $_SESSION['new_key'][0] === $id) {
        // Shown once only: the server keeps just a hash.
        $html .= '<div class="card"><h1>New key for ' . h($l['label']) . '</h1><div class="key">' . h($_SESSION['new_key'][1]) . '</div>'
            . '<p><strong>Copy it now.</strong> It is shown only this once; the server stores only a scrambled version and cannot show it again. '
            . 'If it is lost, delete this key and create a new one.</p></div>';
        unset($_SESSION['new_key']);
    }
    $s = admin_state($l);
    $btn = fn (string $action, string $label, string $cls = '', string $confirm = '') =>
        '<form method="post" action="/admin/action"' . ($confirm ? ' onsubmit="return confirm(\'' . h($confirm) . '\')"' : '') . '>'
        . '<input type="hidden" name="csrf" value="' . $csrf . '"><input type="hidden" name="id" value="' . $id . '">'
        . '<input type="hidden" name="action" value="' . $action . '"><button class="' . $cls . '">' . $label . '</button></form>';
    $html .= '<div class="card"><h1>' . h($l['label']) . ' <span class="badge ' . $s . '">' . $s . '</span></h1><table>'
        . '<tr><th>Key</th><td>MSP-…' . h($l['key_hint']) . '</td></tr>'
        . '<tr><th>PC</th><td>' . ($l['pc_name'] ? h($l['pc_name']) . ' <span class="muted">since ' . h($l['bound_at']) . ' UTC</span>' : 'Not used on any PC yet') . '</td></tr>'
        . '<tr><th>Last sign-in</th><td>' . h($l['last_login_at'] ?? '—') . ' · ' . (int)$l['logins'] . ' sign-ins · app ' . h($l['app_version'] ?? '—') . '</td></tr>'
        . '<tr><th>Last seen</th><td>' . h($l['last_seen_at'] ?? '—') . ' · IP ' . h($l['last_ip'] ?? '—') . '</td></tr>'
        . '<tr><th>End date</th><td>' . h($l['end_date'] ?? 'none') . '</td></tr>'
        . '<tr><th>Notes</th><td>' . h($l['notes'] ?? '') . '</td></tr></table>'
        . '<div class="actions" style="margin-top:14px">'
        . ($l['status'] === 'active'
            ? $btn('deactivate', 'Deactivate key', 'danger', 'Deactivate this key? The app is locked at its next check (within minutes).')
            : $btn('activate', 'Activate again', 'primary'))
        . ($l['pc_id'] ? $btn('reset_pc', 'Reset PC (allow another PC)', '', 'Free this key so it can be used on a different PC? The current PC is signed out at its next check.') : '')
        . '<form method="post" action="/admin/action" class="row"><input type="hidden" name="csrf" value="' . $csrf . '"><input type="hidden" name="id" value="' . $id . '">'
        . '<input type="hidden" name="action" value="set_end"><input type="date" name="end_date" value="' . h($l['end_date'] ?? '') . '"><button>Save end date</button></form>'
        . $btn('delete', 'Delete key', 'danger', 'Delete this key permanently? The app is locked at its next check. This cannot be undone.')
        . '</div></div>';

    $ev = db()->prepare('SELECT * FROM licence_events WHERE licence_id = ? ORDER BY id DESC LIMIT 100');
    $ev->execute([$id]);
    $html .= '<div class="card"><h2>Activity</h2><table><tr><th>When (UTC)</th><th>What</th><th>Detail</th><th>IP</th></tr>';
    foreach ($ev->fetchAll() as $e) {
        $html .= '<tr><td>' . h($e['created_at']) . '</td><td>' . h(str_replace('_', ' ', $e['kind'])) . '</td><td>' . h($e['detail']) . '</td><td>' . h($e['ip']) . '</td></tr>';
    }
    admin_page($l['label'], $html . '</table></div>');
}

function admin_action(): never
{
    $id = (int)($_POST['id'] ?? 0);
    $action = (string)($_POST['action'] ?? '');
    $st = db()->prepare('SELECT * FROM licences WHERE id = ?');
    $st->execute([$id]);
    $l = $st->fetch();
    if (!$l) {
        admin_flash('Key not found.', 'err');
        admin_redirect('/admin');
    }
    switch ($action) {
        case 'deactivate':
            db()->prepare("UPDATE licences SET status = 'deactivated' WHERE id = ?")->execute([$id]);
            log_event($id, 'deactivated', 'by admin');
            admin_flash('Key deactivated. The app is locked at its next check.');
            break;
        case 'activate':
            db()->prepare("UPDATE licences SET status = 'active' WHERE id = ?")->execute([$id]);
            log_event($id, 'activated', 'by admin');
            admin_flash('Key active again.');
            break;
        case 'reset_pc':
            db()->prepare('UPDATE licences SET pc_id = NULL, pc_name = NULL, bound_at = NULL WHERE id = ?')->execute([$id]);
            log_event($id, 'pc_reset', (string)$l['pc_name']);
            admin_flash('PC reset. The key can now be used on another PC; the old PC is signed out at its next check.');
            break;
        case 'set_end':
            $end = trim((string)($_POST['end_date'] ?? ''));
            if ($end !== '' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $end)) {
                admin_flash('The end date is not valid.', 'err');
                break;
            }
            db()->prepare('UPDATE licences SET end_date = ? WHERE id = ?')->execute([$end !== '' ? $end : null, $id]);
            log_event($id, 'end_date', $end !== '' ? $end : 'removed');
            admin_flash($end !== '' ? 'End date set to ' . $end . '.' : 'End date removed.');
            break;
        case 'delete':
            db()->prepare('DELETE FROM licences WHERE id = ?')->execute([$id]);
            log_event(null, 'deleted', $l['label'] . ' …' . $l['key_hint']);
            admin_flash('Key deleted.');
            admin_redirect('/admin');
        default:
            admin_flash('Unknown action.', 'err');
    }
    admin_redirect('/admin/licence?id=' . $id);
}
