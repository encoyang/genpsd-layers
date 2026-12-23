<?php
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    json_response(405, ['error' => ['code' => 'METHOD_NOT_ALLOWED', 'message' => '请使用 POST。']]);
}

$apiKey = require_api_key();

if (!isset($_FILES['image']) || !is_array($_FILES['image'])) {
    json_response(422, ['error' => ['code' => 'IMAGE_REQUIRED', 'message' => '请上传图片文件。']]);
}

$file = $_FILES['image'];
if (($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
    $msg = ($file['error'] ?? 0) === UPLOAD_ERR_INI_SIZE || ($file['error'] ?? 0) === UPLOAD_ERR_FORM_SIZE
        ? '图片超过上传限制。'
        : '上传失败。';
    json_response(422, ['error' => ['code' => 'UPLOAD_ERROR', 'message' => $msg]]);
}

$tmp = $file['tmp_name'] ?? '';
$size = (int) ($file['size'] ?? 0);
$name = sanitize_header_value((string) ($file['name'] ?? 'image.png'), 180);
if ($name === '') {
    $name = 'image.png';
}

if ($size <= 0 || !is_uploaded_file($tmp)) {
    json_response(422, ['error' => ['code' => 'IMAGE_REQUIRED', 'message' => '请上传图片文件。']]);
}
if ($size > 20 * 1024 * 1024) {
    json_response(413, ['error' => ['code' => 'UPLOAD_TOO_LARGE', 'message' => '图片超过 20 MB。']]);
}

$allowed = [
    'image/png' => 'png',
    'image/jpeg' => 'jpg',
    'image/webp' => 'webp',
];
$mime = detect_image_mime($tmp);
if ($mime === '' || !isset($allowed[$mime])) {
    json_response(422, [
        'error' => [
            'code' => 'UNSUPPORTED_IMAGE_FORMAT',
            'message' => '仅支持 PNG、JPEG、WebP（已按文件内容校验）。',
        ],
    ]);
}

$fields = [];
$target = isset($_POST['target_layers']) ? trim((string) $_POST['target_layers']) : '';
if ($target !== '') {
    $n = (int) $target;
    if (!ctype_digit($target) || $n < 2 || $n > 32) {
        json_response(422, ['error' => ['code' => 'INVALID_TARGET_LAYERS', 'message' => '目标图层数须为 2–32。']]);
    }
    $fields['target_layers'] = $target;
}

$boundary = '----HoldcoolBoundary' . bin2hex(random_bytes(8));
$payload = '';
foreach ($fields as $key => $value) {
    $payload .= "--{$boundary}\r\n";
    $payload .= "Content-Disposition: form-data; name=\"{$key}\"\r\n\r\n";
    $payload .= $value . "\r\n";
}
$payload .= "--{$boundary}\r\n";
$payload .= 'Content-Disposition: form-data; name="image"; filename="' . str_replace('"', '', $name) . "\"\r\n";
$payload .= 'Content-Type: ' . $mime . "\r\n\r\n";
$payload .= file_get_contents($tmp);
$payload .= "\r\n--{$boundary}--\r\n";

$idemRaw = sanitize_header_value((string) ($_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? ''), 128);
$idem = preg_match('/^[A-Za-z0-9._~:-]{1,128}$/', $idemRaw) ? $idemRaw : bin2hex(random_bytes(16));

try {
    $resp = genpsd_request('POST', '/projects', $apiKey, $payload, [
        'Content-Type: multipart/form-data; boundary=' . $boundary,
        'Idempotency-Key: ' . $idem,
    ]);
} catch (RuntimeException $e) {
    if ($e->getMessage() === 'KEY_MISSING') {
        json_response(401, ['error' => ['code' => 'KEY_MISSING', 'message' => '请先在浏览器中设置 GenPsd API Key。']]);
    }
    json_response(502, ['error' => ['code' => 'UPSTREAM_ERROR', 'message' => '调用 GenPsd 失败，请稍后重试。']]);
}

$decoded = json_decode($resp['body'], true);
if (!is_array($decoded)) {
    $decoded = [];
}

if ($resp['status'] >= 400) {
    error_log('[upstream] POST /projects -> ' . $resp['status'] . ': ' . substr($resp['body'], 0, 500));
    json_response($resp['status'], ['error' => map_error($decoded, $resp['status'], $resp['body'])]);
}

json_response($resp['status'], $decoded);
