<?php
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    json_response(405, ['error' => ['code' => 'METHOD_NOT_ALLOWED', 'message' => '请使用 GET。']]);
}

$apiKey = require_api_key();

$id = isset($_GET['id']) ? trim((string) $_GET['id']) : '';
if ($id === '' || !preg_match('/^[a-zA-Z0-9_-]+$/', $id)) {
    json_response(422, ['error' => ['code' => 'INVALID_ID', 'message' => '项目 ID 无效。']]);
}

try {
    $resp = genpsd_request('GET', '/projects/' . rawurlencode($id) . '/zip', $apiKey);
} catch (RuntimeException $e) {
    if ($e->getMessage() === 'KEY_MISSING') {
        json_response(401, ['error' => ['code' => 'KEY_MISSING', 'message' => '请先在浏览器中设置 GenPsd API Key。']]);
    }
    json_response(502, ['error' => ['code' => 'UPSTREAM_ERROR', 'message' => '下载 ZIP 失败。']]);
}

if ($resp['status'] >= 400) {
    $decoded = json_decode($resp['body'], true);
    if (!is_array($decoded)) {
        $decoded = [];
    }
    error_log('[upstream] GET zip -> ' . $resp['status'] . ': ' . substr($resp['body'], 0, 500));
    json_response($resp['status'], ['error' => map_error($decoded, $resp['status'], $resp['body'])]);
}

$ctype = sanitize_header_value($resp['headers']['content-type'] ?? 'application/zip', 120);
if ($ctype === '') {
    $ctype = 'application/zip';
}
header('Content-Type: ' . $ctype);
header('Content-Disposition: attachment; filename="layers-' . $id . '.zip"');
header('Content-Length: ' . strlen($resp['body']));
echo $resp['body'];
exit;
