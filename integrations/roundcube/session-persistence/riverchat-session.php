<?php

$defaultLifetimeMinutes = 3 * 365 * 24 * 60;
$maximumLifetimeMinutes = 10 * 365 * 24 * 60;
$configuredLifetime = getenv('ROUNDCUBE_SESSION_LIFETIME_MINUTES');
$lifetimeMinutes = $configuredLifetime === false
    ? $defaultLifetimeMinutes
    : (ctype_digit($configuredLifetime) ? (int) $configuredLifetime : 0);

if ($lifetimeMinutes < 10 || $lifetimeMinutes > $maximumLifetimeMinutes) {
    throw new RuntimeException('ROUNDCUBE_SESSION_LIFETIME_MINUTES must be an integer from 10 to 5256000.');
}

$config['session_lifetime'] = $lifetimeMinutes;

foreach (['DRAFT' => 'drafts', 'SEND' => 'send'] as $bridgeName => $bridgePath) {
    $variable = 'ROUNDCUBE_RIVERCHAT_' . $bridgeName . '_BRIDGE_URL';
    $bridgeUrl = getenv($variable);
    if ($bridgeUrl === false || $bridgeUrl === '') continue;
    $parts = parse_url($bridgeUrl);
    if (!is_array($parts) || ($parts['scheme'] ?? '') !== 'https' || empty($parts['host'])
        || ($parts['path'] ?? '') !== '/api/auth/leaf/email/private/' . $bridgePath . '/redeem'
        || isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment'])
        || filter_var($bridgeUrl, FILTER_VALIDATE_URL) === false
    ) {
        throw new RuntimeException($variable . '_INVALID');
    }
    $config['riverchat_' . strtolower($bridgeName) . '_bridge_url'] = $bridgeUrl;
}
