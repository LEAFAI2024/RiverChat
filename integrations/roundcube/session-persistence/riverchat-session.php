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
