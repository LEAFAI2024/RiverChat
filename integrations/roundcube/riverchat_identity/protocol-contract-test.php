<?php

declare(strict_types=1);

function protocolAssert(bool $condition, string $name): void
{
    if (!$condition) {
        throw new RuntimeException('EMAIL_SIGNIN_PROTOCOL_CONTRACT_FAILED:' . $name);
    }
}

$bridgeKey = str_repeat(chr(9), 32);
$hmacKey = hash_hkdf('sha256', $bridgeKey, 32, 'leaf-email-roundcube-bridge-v1/hmac', '');
$encryptionKey = hash_hkdf(
    'sha256',
    $bridgeKey,
    32,
    'leaf-email-roundcube-bridge-v1/encryption',
    '',
);
$challenge = str_repeat('a', 43);
$signature = hash_hmac(
    'sha256',
    "GET\nriverchat_signin_status\n" . $challenge . "\nready",
    $hmacKey,
);
protocolAssert(
    $signature === '313def5586b66978105f0dbd5bfdf616b49c84ea48ca8c8e4a2827d8f7fbdc7c',
    'Node HMAC readiness vector',
);
$callbackSignature = hash_hmac(
    'sha256',
    "GET\n/api/auth/leaf/email/private/session-tickets/redeem/bridge-status\n"
        . $challenge . "\nready",
    $hmacKey,
);
protocolAssert(
    $callbackSignature === '83a0f3d1a223b32a1d993eb210289620de3c6981b8646aa8d3a9d851804fd603',
    'API callback HMAC readiness vector',
);

$decode = static function (string $value): string {
    return base64_decode(strtr($value, '-_', '+/') . str_repeat('=', (4 - strlen($value) % 4) % 4), true)
        ?: '';
};
$plaintext = openssl_decrypt(
    $decode('j2IgYtzkY56vWbt4wiiAD7aEvCqFX89tK-gOofE'),
    'aes-256-gcm',
    $encryptionKey,
    OPENSSL_RAW_DATA,
    $decode('AQEBAQEBAQEBAQEB'),
    $decode('6tTBxWs-T3D9EBNhr7u3tg'),
);
protocolAssert($plaintext === '{"password":"synthetic-only"}', 'Node AES-GCM envelope vector');
fwrite(STDOUT, "Roundcube sign-in PHP/Node protocol contract passed.\n");
