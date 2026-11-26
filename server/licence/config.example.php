<?php
// Copy to /etc/mailstudio-licence/config.php (outside the web root). bin/install.php creates it for you.
// Never commit the real file: it holds the signing key, the key pepper and the database password.
return [
    'db' => [
        'dsn'  => 'mysql:host=localhost;dbname=mailstudio_licence;charset=utf8mb4',
        'user' => 'mailstudio_licence',
        'pass' => 'CHANGE-ME',
    ],
    // HMAC key used to store licence keys as hashes (hex, 32 bytes).
    'pepper' => 'CHANGE-ME',
    // Ed25519 secret key (hex, 64 bytes) that signs login sessions. The app only has the public key.
    'sign_secret' => 'CHANGE-ME',
    'sign_public' => 'CHANGE-ME',
    // Admin page login: username and bcrypt hash (set with: php bin/set-admin-password.php).
    'admin_user' => 'admin',
    'admin_hash' => '',
    // A login lasts this long before the app asks for the key again.
    'session_hours' => 24,
    // Rate limits: failed attempts allowed per IP within the window.
    'max_failed_login' => 10,
    'max_failed_admin' => 5,
    'failed_window_minutes' => 15,
];
