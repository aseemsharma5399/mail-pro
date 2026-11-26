<?php
declare(strict_types=1);

// Shared helpers for the Mail Studio Pro licence server.

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I: easy to read and type

function config(): array
{
    static $cfg = null;
    if ($cfg === null) {
        $path = getenv('MSP_LICENCE_CONFIG') ?: '/etc/mailstudio-licence/config.php';
        if (!is_readable($path)) {
            http_response_code(500);
            exit('Licence server is not configured.');
        }
        $cfg = require $path;
    }
    return $cfg;
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        $c = config()['db'];
        $pdo = new PDO($c['dsn'], $c['user'], $c['pass'], [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
        $pdo->exec("SET time_zone = '+00:00'");
    }
    return $pdo;
}

function client_ip(): string
{
    return substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45);
}

function now_utc(): string
{
    return gmdate('Y-m-d H:i:s');
}

// ---- Keys --------------------------------------------------------------------------------

/** A new key: MSP-XXXXX-XXXXX-XXXXX-XXXXX (20 random characters, about 100 bits). */
function generate_key(): string
{
    $chars = '';
    for ($i = 0; $i < 20; $i++) {
        $chars .= KEY_ALPHABET[random_int(0, strlen(KEY_ALPHABET) - 1)];
    }
    return 'MSP-' . implode('-', str_split($chars, 5));
}

/** Upper-case, without spaces, dashes and the MSP prefix, so typing variations still match. */
function normalize_key(string $key): string
{
    $k = strtoupper(preg_replace('/[\s\-]+/', '', $key) ?? '');
    if (str_starts_with($k, 'MSP')) {
        $k = substr($k, 3);
    }
    return $k;
}

function key_hash(string $key): string
{
    return hash_hmac('sha256', normalize_key($key), hex2bin(config()['pepper']));
}

function key_hint(string $key): string
{
    return substr(normalize_key($key), -5);
}

// ---- Signed sessions -----------------------------------------------------------------------

function b64url(string $s): string
{
    return rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
}

function b64url_decode(string $s): string|false
{
    return base64_decode(strtr($s, '-_', '+/') . str_repeat('=', (4 - strlen($s) % 4) % 4), true);
}

/** "payload.signature" where payload is base64url(JSON) and the signature is Ed25519 over the payload text. */
function sign_session(array $payload): string
{
    $body = b64url(json_encode($payload, JSON_UNESCAPED_SLASHES));
    $sig = sodium_crypto_sign_detached($body, hex2bin(config()['sign_secret']));
    return $body . '.' . b64url($sig);
}

/** Returns the payload of a session this server signed, or null. Expiry is not checked here. */
function read_session(string $token): ?array
{
    $parts = explode('.', $token);
    if (count($parts) !== 2) {
        return null;
    }
    $sig = b64url_decode($parts[1]);
    if ($sig === false || strlen($sig) !== SODIUM_CRYPTO_SIGN_BYTES) {
        return null;
    }
    if (!sodium_crypto_sign_verify_detached($sig, $parts[0], hex2bin(config()['sign_public']))) {
        return null;
    }
    $json = b64url_decode($parts[0]);
    $data = $json === false ? null : json_decode($json, true);
    return is_array($data) ? $data : null;
}

// ---- Rate limiting and events ----------------------------------------------------------------

function too_many_failures(string $scope): bool
{
    $c = config();
    $max = $scope === 'admin' ? $c['max_failed_admin'] : $c['max_failed_login'];
    $st = db()->prepare('SELECT COUNT(*) FROM failed_attempts WHERE ip = ? AND scope = ? AND created_at >= ?');
    $st->execute([client_ip(), $scope, gmdate('Y-m-d H:i:s', time() - 60 * $c['failed_window_minutes'])]);
    return (int)$st->fetchColumn() >= $max;
}

function record_failure(string $scope): void
{
    db()->prepare('INSERT INTO failed_attempts (ip, scope, created_at) VALUES (?, ?, ?)')->execute([client_ip(), $scope, now_utc()]);
    // Housekeeping: forget attempts older than a day.
    if (random_int(1, 50) === 1) {
        db()->prepare('DELETE FROM failed_attempts WHERE created_at < ?')->execute([gmdate('Y-m-d H:i:s', time() - 86400)]);
    }
}

function log_event(?int $licenceId, string $kind, string $detail = ''): void
{
    db()->prepare('INSERT INTO licence_events (licence_id, kind, ip, detail, created_at) VALUES (?, ?, ?, ?, ?)')
        ->execute([$licenceId, $kind, client_ip(), mb_substr($detail, 0, 300), now_utc()]);
}

/** Is the key past its optional end date (the end date itself still works)? */
function is_past_end(?string $endDate): bool
{
    return $endDate !== null && $endDate !== '' && gmdate('Y-m-d') > $endDate;
}

function h(?string $s): string
{
    return htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}
