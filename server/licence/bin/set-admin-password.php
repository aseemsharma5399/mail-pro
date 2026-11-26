<?php
declare(strict_types=1);

// Sets the admin page password. Run it yourself on the server:
//   sudo php /var/www/mailstudio-licence/bin/set-admin-password.php
// The password is typed without being shown and only its bcrypt hash is stored.

if (PHP_SAPI !== 'cli') {
    exit(1);
}
$path = getenv('MSP_LICENCE_CONFIG') ?: '/etc/mailstudio-licence/config.php';
if (!is_writable($path)) {
    fwrite(STDERR, "Cannot write $path. Run with sudo.\n");
    exit(1);
}

function ask(string $prompt): string
{
    echo $prompt;
    system('stty -echo');
    $v = rtrim((string)fgets(STDIN), "\r\n");
    system('stty echo');
    echo "\n";
    return $v;
}

$pass = ask('New admin password (at least 12 characters): ');
if (strlen($pass) < 12) {
    fwrite(STDERR, "Too short. Nothing changed.\n");
    exit(1);
}
if (ask('Type it again: ') !== $pass) {
    fwrite(STDERR, "The two passwords differ. Nothing changed.\n");
    exit(1);
}
$cfg = require $path;
$cfg['admin_hash'] = password_hash($pass, PASSWORD_BCRYPT, ['cost' => 12]);
file_put_contents($path, "<?php\n// Mail Studio Pro licence server. SECRET: keep this file private and backed up.\nreturn " . var_export($cfg, true) . ";\n");
echo "Admin password saved. Sign in at https://licence.truefatburn.site/admin as '{$cfg['admin_user']}'.\n";
