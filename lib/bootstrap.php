<?php
declare(strict_types=1);

const GENPSD_API = 'https://open.genpsd.com/api/v1';
const GENPSD_MAX_RETRIES_429 = 5;

function load_env(string $path): void
{
    if (!is_file($path)) {
        return;
    }
    $lines = file($path, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES);
    if ($lines === false) {
        return;
    }
    foreach ($lines as $line) {
        $line = trim($line);
        if ($line === '' || $line[0] === '#' || strpos($line, '=') === false) {
            continue;
        }
        [$key, $value] = explode('=', $line, 2);
        $key = trim($key);
        $value = trim($value);
        $value = trim($value, "\"'");
        // Never load API keys from .env — keys stay in each browser.
        if ($key !== '' && $key !== 'GENPSD_KEY') {
            putenv("$key=$value");
            $_ENV[$key] = $value;
        }
    }
}

function json_response(int $status, array $payload): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

/**
 * Strip CR/LF and other control chars from values used in HTTP headers.
 */
function sanitize_header_value(string $value, int $maxLen = 256): string
{
    $value = preg_replace('/[\x00-\x1F\x7F]+/', '', $value) ?? '';
    $value = trim($value);
    if (strlen($value) > $maxLen) {
        $value = substr($value, 0, $maxLen);
    }
    return $value;
}

function normalize_api_key(string $key): string
{
    $key = sanitize_header_value($key, 200);
    if ($key === '' || !preg_match('/^gpsd_[A-Za-z0-9_-]+$/', $key)) {
        return '';
    }
    return $key;
}

/**
 * Per-request key from the browser (never from server .env).
 */
function request_api_key(): string
{
    $key = '';

    // Prefer getallheaders() — php -S sometimes omits custom X-* from $_SERVER.
    if (function_exists('getallheaders')) {
        foreach (getallheaders() as $name => $value) {
            $n = strtolower((string) $name);
            if ($n === 'x-genpsd-key') {
                $key = (string) $value;
                break;
            }
            if ($n === 'authorization' && preg_match('/^\s*Bearer\s+(\S+)/i', (string) $value, $m)) {
                $key = $m[1];
            }
        }
    }

    if ($key === '' && !empty($_SERVER['HTTP_X_GENPSD_KEY'])) {
        $key = (string) $_SERVER['HTTP_X_GENPSD_KEY'];
    }
    if ($key === '' && !empty($_SERVER['HTTP_AUTHORIZATION'])) {
        $auth = (string) $_SERVER['HTTP_AUTHORIZATION'];
        if (preg_match('/^\s*Bearer\s+(\S+)/i', $auth, $m)) {
            $key = $m[1];
        }
    }
    // CGI/redirect variants
    if ($key === '' && !empty($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) {
        $auth = (string) $_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
        if (preg_match('/^\s*Bearer\s+(\S+)/i', $auth, $m)) {
            $key = $m[1];
        }
    }

    return normalize_api_key($key);
}

function require_api_key(): string
{
    $key = request_api_key();
    if ($key === '') {
        json_response(401, [
            'error' => [
                'code' => 'KEY_MISSING',
                'message' => '请先在浏览器中设置 GenPsd API Key。',
            ],
        ]);
    }
    return $key;
}

function map_error(array $payload, int $status, string $raw = ''): array
{
    $err = $payload['error'] ?? null;
    if (is_string($err)) {
        return ['code' => 'UNKNOWN', 'message' => $err, 'details' => null];
    }
    if (is_array($err) && $err) {
        return [
            'code' => $err['code'] ?? 'UNKNOWN',
            'message' => $err['message'] ?? '未知错误',
            'details' => $err['details'] ?? null,
            'request_id' => $err['request_id'] ?? null,
        ];
    }

    $snippet = trim(substr($raw, 0, 300));
    $hints = [
        401 => '密钥无效或已作废，请到 open.genpsd.com 重新创建密钥。',
        402 => '积分不足。',
        403 => '账号或 API 被拒绝（可能被停用/暂停，或请求被网关拦截）。',
        429 => '请求过于频繁，请稍后再试。',
    ];
    $hint = $hints[$status] ?? ("请求失败 ($status)");
    return [
        'code' => 'UNKNOWN',
        'message' => $snippet !== '' ? "$hint 上游返回：$snippet" : $hint,
        'details' => $snippet !== '' ? ['upstream_preview' => $snippet] : null,
    ];
}

/**
 * @return array{status:int, headers:array<string,string>, body:string}
 */
function genpsd_request(
    string $method,
    string $path,
    string $apiKey,
    ?string $body = null,
    array $headers = []
): array {
    $apiKey = normalize_api_key($apiKey);
    if ($apiKey === '') {
        throw new RuntimeException('KEY_MISSING');
    }

    $url = GENPSD_API . $path;
    $attempts = 0;

    while (true) {
        $ch = curl_init($url);
        if ($ch === false) {
            throw new RuntimeException('CURL_INIT_FAILED');
        }

        $reqHeaders = [
            'Authorization: Bearer ' . $apiKey,
            'User-Agent: HoldcoolLayersDemo/1.0 (+https://open.genpsd.com/docs)',
            'Accept: application/json, application/zip, */*',
        ];
        foreach ($headers as $h) {
            $h = sanitize_header_value((string) $h, 512);
            if ($h !== '' && strpos($h, ':') !== false) {
                $reqHeaders[] = $h;
            }
        }

        $opts = [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_HEADER => true,
            CURLOPT_TIMEOUT => 120,
            CURLOPT_HTTPHEADER => $reqHeaders,
        ];
        if ($body !== null) {
            $opts[CURLOPT_POSTFIELDS] = $body;
        }
        curl_setopt_array($ch, $opts);

        $raw = curl_exec($ch);
        if ($raw === false) {
            $err = curl_error($ch);
            curl_close($ch);
            throw new RuntimeException('UPSTREAM_ERROR: ' . $err);
        }

        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $headerSize = (int) curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        curl_close($ch);

        $headerBlob = substr($raw, 0, $headerSize);
        $respBody = substr($raw, $headerSize);
        $respHeaders = [];
        foreach (explode("\r\n", $headerBlob) as $line) {
            if (strpos($line, ':') === false) {
                continue;
            }
            [$hk, $hv] = explode(':', $line, 2);
            $respHeaders[strtolower(trim($hk))] = trim($hv);
        }

        if ($status === 429) {
            $attempts++;
            if ($attempts > GENPSD_MAX_RETRIES_429) {
                return ['status' => 429, 'headers' => $respHeaders, 'body' => $respBody];
            }
            $wait = (int) ($respHeaders['retry-after'] ?? 5);
            sleep(max(1, min($wait, 30)));
            continue;
        }

        return ['status' => $status, 'headers' => $respHeaders, 'body' => $respBody];
    }
}

function detect_image_mime(string $tmpPath): string
{
    if (!is_file($tmpPath)) {
        return '';
    }
    if (function_exists('finfo_open')) {
        $finfo = finfo_open(FILEINFO_MIME_TYPE);
        if ($finfo !== false) {
            $mime = finfo_file($finfo, $tmpPath);
            finfo_close($finfo);
            if (is_string($mime) && $mime !== '') {
                return strtolower($mime);
            }
        }
    }
    $info = @getimagesize($tmpPath);
    if (is_array($info) && !empty($info['mime'])) {
        return strtolower((string) $info['mime']);
    }
    return '';
}

load_env(dirname(__DIR__) . '/.env');
