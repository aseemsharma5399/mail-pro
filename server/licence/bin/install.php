<?php
declare(strict_types=1);

// One-time setup, run as root on the server:
//   sudo php bin/install.php <database-password>
// Writes /etc/mailstudio-licence/config.php with a random key pepper and a new Ed25519 signing key
// pair, creates the tables, and prints the PUBLIC key that goes into the Mail Studio Pro app.
// It refuses to overwrite an existing config (that would invalidate every key and session).

if (PHP_SAPI !== 'cli') {
    exit(1);
}
$dir = '/etc/mailstudio-licence';
$path = $dir . '/config.php';
$dbPass = $argv[1] ?? '';
if ($dbPass === '') {
    fwrite(STDERR, "Usage: sudo php bin/install.php <database-password>\n");
    exit(1);
}

if (!is_file($path)) {
    $pair = sodium_crypto_sign_keypair();
    $cfg = [
        'db' => ['dsn' => 'mysql:host=localhost;dbname=mailstudio_licence;charset=utf8mb4', 'user' => 'mailstudio_licence', 'pass' => $dbPass],
        'pepper' => bin2hex(random_bytes(32)),
        'sign_secret' => bin2hex(sodium_crypto_sign_secretkey($pair)),
        'sign_public' => bin2hex(sodium_crypto_sign_publickey($pair)),
        'admin_user' => 'admin',
        'admin_hash' => '',
        'session_hours' => 24,
        'max_failed_login' => 10,
        'max_failed_admin' => 5,
        'failed_window_minutes' => 15,
    ];
    if (!is_dir($dir)) {
        mkdir($dir, 0750, true);
    }
    file_put_contents($path, "<?php\n// Mail Studio Pro licence server. SECRET: keep this file private and backed up.\nreturn " . var_export($cfg, true) . ";\n");
    chmod($path, 0640);
    @chgrp($dir, 'www-data');
    @chgrp($path, 'www-data');
    echo "Created $path\n";
} else {
    echo "Config already exists at $path (left unchanged)\n";
}

putenv('MSP_LICENCE_CONFIG=' . $path);
require __DIR__ . '/../src/lib.php';
db()->exec((string)file_get_contents(__DIR__ . '/../schema.sql'));
echo "Database tables ready\n";
echo 'PUBLIC_KEY=' . config()['sign_public'] . "\n";
