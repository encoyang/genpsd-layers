<?php
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'GET' && $method !== 'DELETE') {
    json_response(405, ['error' => ['code' => 'METHOD_NOT_ALLOWED', 'message' => '请使用 GET 或 DELETE。']]);
}

$apiKey = require_api_key();

$id = isset($_GET['id']) ? trim((string) $_GET['id']) : '';
if ($id === '' || !preg_match('/^[a-zA-Z0-9_-]+$/', $id)) {
    json_response(422, ['error' => ['code' => 'INVALID_ID', 'message' => '项目 ID 无效。']]);
}

$path = '/projects/' . rawurlencode($id);

try {
    $resp = genpsd_request($method, $path, $apiKey);
} catch (RuntimeException $e) {
    if ($e->getMessage() === 'KEY_MISSING') {
        json_response(401, ['error' => ['code' => 'KEY_MISSING', 'message' => '请先在浏览器中设置 GenPsd API Key。']]);
    }
    $action = $method === 'DELETE' ? '删除' : '查询';
    json_response(502, ['error' => ['code' => 'UPSTREAM_ERROR', 'message' => $action . '项目失败。']]);
}

$decoded = json_decode($resp['body'], true);
if (!is_array($decoded)) {
    $decoded = [];
}

if ($resp['status'] >= 400) {
    error_log('[upstream] ' . $method . ' /projects/{id} -> ' . $resp['status'] . ': ' . substr($resp['body'], 0, 500));
    json_response($resp['status'], ['error' => map_error($decoded, $resp['status'], $resp['body'])]);
}

// DELETE often returns 204 with empty body
if ($method === 'DELETE' && ($resp['status'] === 204 || $resp['body'] === '')) {
    json_response(200, ['data' => ['id' => $id, 'deleted' => true]]);
}

json_response($resp['status'] ?: 200, $decoded ?: ['data' => ['id' => $id, 'deleted' => true]]);
