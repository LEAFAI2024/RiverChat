<?php

// Only synthetic localhost traffic is used. Do not print cookies, tokens, or request bodies.
$jar = tempnam('/tmp', 'riverchat-test-');
function callServer($query, $data = null) {
    global $jar;
    $curl = curl_init('http://127.0.0.1/' . $query);
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_COOKIEFILE => $jar,
        CURLOPT_COOKIEJAR => $jar,
        CURLOPT_TIMEOUT => 10,
    ]);
    if ($data !== null) {
        curl_setopt($curl, CURLOPT_POST, true);
        curl_setopt($curl, CURLOPT_POSTFIELDS, http_build_query($data));
    }
    $body = curl_exec($curl);
    $status = curl_getinfo($curl, CURLINFO_HTTP_CODE);
    curl_close($curl);
    if (!is_string($body)) throw new RuntimeException('Synthetic HTTP request failed');
    return [$status, $body];
}
function callJson($token) {
    global $jar;
    $curl = curl_init('http://127.0.0.1/?_task=mail&_action=plugin.riverchat_email_read');
    curl_setopt_array($curl, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_COOKIEFILE => $jar,
        CURLOPT_COOKIEJAR => $jar,
        CURLOPT_TIMEOUT => 10,
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => '{"operation":"folders"}',
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'X-Roundcube-Request: ' . $token],
    ]);
    $body = curl_exec($curl);
    $status = curl_getinfo($curl, CURLINFO_HTTP_CODE);
    curl_close($curl);
    if (!is_string($body)) throw new RuntimeException('Synthetic JSON request failed');
    return [$status, $body];
}

try {
    [$status, $page] = callServer('?_task=login');
    if ($status !== 200 || !preg_match('/name=["\x27]_token["\x27][^>]*value=["\x27]([^"\x27]+)/', $page, $match)) {
        throw new RuntimeException('Synthetic login form unavailable');
    }
    [$status] = callServer('?_task=login', [
        '_task' => 'login', '_action' => 'login', '_token' => $match[1],
        '_user' => 'synthetic@example.test', '_pass' => 'synthetic-password', '_timezone' => 'UTC',
    ]);
    if ($status !== 302) throw new RuntimeException('Synthetic Roundcube login failed');
    [$status, $body] = callServer('?_task=mail&_action=plugin.riverchat_identity');
    $identity = json_decode($body, true);
    if ($status !== 200 || $identity !== [
        'username' => 'synthetic@example.test',
        'storageHost' => '127.0.0.1',
        'storagePort' => 1143,
        'storageSecurity' => 'ssl',
    ]) throw new RuntimeException('Synthetic authenticated identity mismatch');
    [$status, $body] = callServer('?_task=mail&_action=plugin.riverchat_read_token');
    $token = json_decode($body, true);
    if ($status !== 200 || !is_array($token) || count($token) !== 1
        || !isset($token['token']) || !preg_match('/^[A-Za-z0-9]{16,128}$/D', $token['token'])) {
        throw new RuntimeException('Synthetic authenticated request token unavailable');
    }
    [$status] = callJson('incorrectSyntheticToken');
    if ($status !== 403) throw new RuntimeException('Invalid read token accepted');
    [$status, $body] = callJson($token['token']);
    if ($status !== 200 || json_decode($body, true) !== ['folders' => ['INBOX']]) {
        throw new RuntimeException('Synthetic IMAP folder read failed');
    }
    echo "PASS: synthetic TLS login, identity, request token and real IMAP folders\n";
} finally {
    @unlink($jar);
}
