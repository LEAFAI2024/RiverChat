<?php

// Synthetic API boundary only. Actual grant consumption is covered by the API/Mongo tests.
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$paths = [
    '/api/auth/leaf/email/private/drafts/redeem' => 'draft',
    '/api/auth/leaf/email/private/send/redeem' => 'send',
];
$kind = $paths[$path] ?? null;
$body = json_decode(file_get_contents('php://input'), true);
$time = $_SERVER['HTTP_X_ROUNDCUBE_BRIDGE_TIMESTAMP'] ?? '';
$signature = $_SERVER['HTTP_X_ROUNDCUBE_BRIDGE_SIGNATURE'] ?? '';
if ($_SERVER['REQUEST_METHOD'] !== 'POST' || $kind === null || !is_array($body)
    || !ctype_digit($time) || abs(time() - (int) $time) > 30) {
    http_response_code(403);
    exit;
}
$parts = ['POST', $path, $time, $body['grant'] ?? '', $body['mimeHash'] ?? '', $body['sessionHash'] ?? ''];
if ($kind === 'draft') {
    $previous = $body['previous'] ?? null;
    $parts[] = $body['operation'] ?? '';
    $parts[] = $previous === null ? '-' : $previous['uid'] . ':' . $previous['uidValidity'];
} else {
    $parts[] = $body['operationId'] ?? '';
    $parts[] = $body['envelopeHash'] ?? '';
}
$key = hash_hkdf('sha256', str_repeat('t', 32), 32, 'leaf-email-' . $kind . '-bridge-v1/hmac', '');
http_response_code(hash_equals(hash_hmac('sha256', implode("\n", $parts), $key), $signature) ? 204 : 403);
