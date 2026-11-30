<?php

declare(strict_types=1);

const ROUNDCUBE_EMAIL_SESSION_DEFAULT_MINUTES = 3 * 365 * 24 * 60;
const ROUNDCUBE_EMAIL_SESSION_MAX_MINUTES = 10 * 365 * 24 * 60;

/** Validate the settings Roundcube will actually use after its config mounts are applied. */
function riverchatRoundcubeEmailContractError(
    array $config,
    string|false $sessionLifetimeValue,
    string $roundcubeRoot,
    string|false $signInBridgeKey,
): ?string {
    $configuredPlugins = $config['plugins'] ?? null;
    if (!is_array($configuredPlugins)) {
        return 'ROUNDCUBE_EMAIL_PLUGIN_CONFIG_INVALID';
    }
    foreach (['riverchat_session', 'riverchat_filex_attachment', 'riverchat_signin', 'riverchat_identity'] as $plugin) {
        if (!in_array($plugin, $configuredPlugins, true)) {
            return 'ROUNDCUBE_EMAIL_PLUGIN_CONFIG_INVALID';
        }
        if (!is_file($roundcubeRoot . '/plugins/' . $plugin . '/' . $plugin . '.php')) {
            return 'ROUNDCUBE_EMAIL_PLUGIN_FILES_MISSING';
        }
    }

    if (!is_file($roundcubeRoot . '/plugins/riverchat_filex_attachment/riverchat_filex_attachment.js')
        || !is_file($roundcubeRoot . '/plugins/riverchat_filex_attachment/riverchat_filex_attachment.php')) {
        return 'ROUNDCUBE_EMAIL_FILEX_ATTACHMENT_FILES_MISSING';
    }

    if ($signInBridgeKey === false
        || !preg_match('/^[A-Za-z0-9_-]{43}$/D', $signInBridgeKey)
        || strlen((string) base64_decode(strtr($signInBridgeKey, '-_', '+/') . '=', true)) !== 32
    ) {
        return 'ROUNDCUBE_EMAIL_SIGNIN_BRIDGE_KEY_INVALID';
    }

    $expectedLifetime = ROUNDCUBE_EMAIL_SESSION_DEFAULT_MINUTES;
    if ($sessionLifetimeValue !== false) {
        if (!ctype_digit($sessionLifetimeValue)) {
            return 'ROUNDCUBE_EMAIL_SESSION_POLICY_INVALID';
        }
        $expectedLifetime = (int) $sessionLifetimeValue;
    }
    if ($expectedLifetime < 10 || $expectedLifetime > ROUNDCUBE_EMAIL_SESSION_MAX_MINUTES
        || ($config['session_lifetime'] ?? null) !== $expectedLifetime
    ) {
        return 'ROUNDCUBE_EMAIL_SESSION_POLICY_INVALID';
    }

    return null;
}

function riverchatVerifyRoundcubeEmailRuntime(): void
{
    $configFile = '/var/www/html/config/config.inc.php';
    if (!is_file($configFile)) {
        throw new RuntimeException('ROUNDCUBE_EMAIL_CONFIG_MISSING');
    }

    $config = [];
    try {
        require $configFile;
    } catch (Throwable) {
        throw new RuntimeException('ROUNDCUBE_EMAIL_CONFIG_LOAD_FAILED');
    }

    $error = riverchatRoundcubeEmailContractError(
        $config,
        getenv('ROUNDCUBE_SESSION_LIFETIME_MINUTES'),
        '/var/www/html',
        getenv('ROUNDCUBE_RIVERCHAT_SIGNIN_BRIDGE_KEY'),
    );
    if ($error !== null) {
        throw new RuntimeException($error);
    }
}

if (PHP_SAPI === 'cli' && isset($_SERVER['SCRIPT_FILENAME'])
    && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    try {
        riverchatVerifyRoundcubeEmailRuntime();
    } catch (Throwable $error) {
        fwrite(STDERR, $error->getMessage() . "\n");
        exit(1);
    }
    fwrite(STDOUT, "Roundcube Email runtime contract verified.\n");
}
