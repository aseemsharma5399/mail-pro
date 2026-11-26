<?php
declare(strict_types=1);

// Single entry point for licence.truefatburn.site (Nginx sends every request here).
require __DIR__ . '/../src/lib.php';

$path = parse_url((string)($_SERVER['REQUEST_URI'] ?? '/'), PHP_URL_PATH) ?: '/';

try {
    if ($path === '/api/v1/login' || $path === '/api/v1/check') {
        require __DIR__ . '/../src/api.php';
        $path === '/api/v1/login' ? api_login() : api_check();
    }
    if ($path === '/admin' || str_starts_with($path, '/admin/')) {
        require __DIR__ . '/../src/admin.php';
        admin_route(rtrim($path, '/') ?: '/admin');
    }
    if ($path === '/health') {
        header('Content-Type: text/plain');
        db()->query('SELECT 1');
        exit('ok');
    }
    http_response_code(404);
    header('Content-Type: text/plain');
    echo 'Not found';
} catch (Throwable $e) {
    error_log('[mailstudio-licence] ' . $e->getMessage() . ' @ ' . $e->getFile() . ':' . $e->getLine());
    http_response_code(500);
    if (str_starts_with($path, '/api/')) {
        header('Content-Type: application/json');
        echo json_encode(['ok' => false, 'error' => 'server_error', 'message' => 'The licence server had a problem. Try again in a moment.']);
    } else {
        header('Content-Type: text/plain');
        echo 'Something went wrong. Check the server log.';
    }
}
