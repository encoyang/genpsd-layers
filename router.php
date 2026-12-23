<?php
declare(strict_types=1);

/**
 * php -S 127.0.0.1:3000 router.php
 */

$uri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$root = __DIR__;
$public = $root . '/public';

if ($uri === '/api/split' || $uri === '/api/split/') {
    require $root . '/api/split.php';
    return true;
}

if (preg_match('#^/api/projects/([a-zA-Z0-9_-]+)/zip/?$#', $uri, $m)) {
    $_GET['id'] = $m[1];
    require $root . '/api/zip.php';
    return true;
}

if (preg_match('#^/api/projects/([a-zA-Z0-9_-]+)/?$#', $uri, $m)) {
    $_GET['id'] = $m[1];
    require $root . '/api/project.php';
    return true;
}

if ($uri === '/' || $uri === '') {
    $file = $public . '/index.html';
    header('Content-Type: text/html; charset=utf-8');
    readfile($file);
    return true;
}

$file = $public . $uri;
$realPublic = realpath($public);
$realFile = realpath($file);
$publicPrefix = $realPublic !== false ? rtrim($realPublic, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR : '';
if (
    $realFile
    && $publicPrefix !== ''
    && (strpos($realFile, $publicPrefix) === 0 || $realFile === $realPublic)
    && is_file($realFile)
) {
    $ext = strtolower(pathinfo($realFile, PATHINFO_EXTENSION));
    $types = [
        'css' => 'text/css; charset=utf-8',
        'js' => 'application/javascript; charset=utf-8',
        'png' => 'image/png',
        'jpg' => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'webp' => 'image/webp',
        'svg' => 'image/svg+xml',
        'ico' => 'image/x-icon',
        'html' => 'text/html; charset=utf-8',
    ];
    if (isset($types[$ext])) {
        header('Content-Type: ' . $types[$ext]);
    }
    readfile($realFile);
    return true;
}

http_response_code(404);
header('Content-Type: application/json; charset=utf-8');
echo json_encode(['error' => ['code' => 'NOT_FOUND', 'message' => '未找到资源']], JSON_UNESCAPED_UNICODE);
return true;
