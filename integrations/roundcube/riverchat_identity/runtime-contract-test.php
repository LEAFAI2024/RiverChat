<?php

declare(strict_types=1);

require __DIR__ . '/boot-check.php';
require __DIR__ . '/protocol-contract-test.php';

function expectEmailRuntimeError(?string $actual, ?string $expected, string $case): void
{
    if ($actual !== $expected) {
        throw new RuntimeException('ROUNDCUBE_RUNTIME_TEST_FAILED:' . $case . ':got=' . ($actual ?? 'none'));
    }
}

$root = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'roundcube-runtime-' . bin2hex(random_bytes(8));
$plugins = ['riverchat_session', 'riverchat_filex_attachment', 'riverchat_signin', 'riverchat_identity'];
$configDirectory = $root . '/config';
$configFile = $configDirectory . '/config.inc.php';
$dockerConfigFile = $configDirectory . '/config.docker.inc.php';
$sessionConfigFile = $configDirectory . '/riverchat-session.php';
$invalidConfigFile = $configDirectory . '/invalid.inc.php';

try {
    foreach ($plugins as $plugin) {
        $directory = $root . '/plugins/' . $plugin;
        if (!mkdir($directory, 0777, true) && !is_dir($directory)) {
            throw new RuntimeException('ROUNDCUBE_RUNTIME_TEST_SETUP_FAILED');
        }
        file_put_contents($directory . '/' . $plugin . '.php', "<?php\n");
    }
    file_put_contents($root . '/plugins/riverchat_session/riverchat_filex_attachment.js', "// test\n");
    file_put_contents($root . '/plugins/riverchat_session/riverchat_filex_attachment.php', "<?php\n");

    $config = [
        'plugins' => ['archive', 'zipdownload', 'riverchat_session', 'riverchat_filex_attachment', 'riverchat_signin', 'riverchat_identity'],
        'session_lifetime' => ROUNDCUBE_EMAIL_SESSION_DEFAULT_MINUTES,
    ];
    $bridgeKey = rtrim(strtr(base64_encode(str_repeat('x', 32)), '+/', '-_'), '=');
    expectEmailRuntimeError(
        riverchatRoundcubeEmailContractError($config, false, $root, $bridgeKey),
        null,
        'three-year default and required plugins',
    );

    unlink($root . '/plugins/riverchat_session/riverchat_filex_attachment.js');
    unlink($root . '/plugins/riverchat_session/riverchat_filex_attachment.php');
    expectEmailRuntimeError(
        riverchatRoundcubeEmailContractError($config, false, $root, $bridgeKey),
        'ROUNDCUBE_EMAIL_FILEX_ATTACHMENT_FILES_MISSING',
        'FileX attachment bridge file missing',
    );
    file_put_contents($root . '/plugins/riverchat_session/riverchat_filex_attachment.js', "// test\n");
    file_put_contents($root . '/plugins/riverchat_session/riverchat_filex_attachment.php', "<?php\n");

    $missingIdentity = $config;
    $missingIdentity['plugins'] = ['archive', 'zipdownload', 'riverchat_session'];
    expectEmailRuntimeError(
        riverchatRoundcubeEmailContractError($missingIdentity, false, $root, $bridgeKey),
        'ROUNDCUBE_EMAIL_PLUGIN_CONFIG_INVALID',
        'effective plugin override omits identity',
    );

    unlink($root . '/plugins/riverchat_identity/riverchat_identity.php');
    expectEmailRuntimeError(
        riverchatRoundcubeEmailContractError($config, false, $root, $bridgeKey),
        'ROUNDCUBE_EMAIL_PLUGIN_FILES_MISSING',
        'identity plugin file missing',
    );
    file_put_contents($root . '/plugins/riverchat_identity/riverchat_identity.php', "<?php\n");

    expectEmailRuntimeError(
        riverchatRoundcubeEmailContractError($config, 'invalid', $root, $bridgeKey),
        'ROUNDCUBE_EMAIL_SESSION_POLICY_INVALID',
        'nonnumeric session override',
    );
    expectEmailRuntimeError(
        riverchatRoundcubeEmailContractError($config, (string) (ROUNDCUBE_EMAIL_SESSION_MAX_MINUTES + 1), $root, $bridgeKey),
        'ROUNDCUBE_EMAIL_SESSION_POLICY_INVALID',
        'session override exceeds ten-year maximum',
    );

    $shorterLifetime = $config;
    $shorterLifetime['session_lifetime'] = 525_600;
    expectEmailRuntimeError(
        riverchatRoundcubeEmailContractError($shorterLifetime, '525600', $root, $bridgeKey),
        null,
        'valid shorter session override',
    );

    $maximumLifetime = $config;
    $maximumLifetime['session_lifetime'] = ROUNDCUBE_EMAIL_SESSION_MAX_MINUTES;
    expectEmailRuntimeError(
        riverchatRoundcubeEmailContractError(
            $maximumLifetime,
            (string) ROUNDCUBE_EMAIL_SESSION_MAX_MINUTES,
            $root,
            $bridgeKey,
        ),
        null,
        'valid ten-year maximum',
    );

    fwrite(STDOUT, "Roundcube runtime contract tests passed.\n");
} finally {
    foreach ($plugins as $plugin) {
        $file = $root . '/plugins/' . $plugin . '/' . $plugin . '.php';
        if (is_file($file)) {
            unlink($file);
        }
        if ($plugin === 'riverchat_session') {
            foreach (['riverchat_filex_attachment.js', 'riverchat_filex_attachment.php'] as $bridgeFile) {
                $path = $root . '/plugins/riverchat_session/' . $bridgeFile;
                if (is_file($path)) {
                    unlink($path);
                }
            }
        }
        $directory = $root . '/plugins/' . $plugin;
        if (is_dir($directory)) {
            rmdir($directory);
        }
    }
    if (is_dir($root . '/plugins')) {
        rmdir($root . '/plugins');
    }
    if (is_dir($root)) {
        rmdir($root);
    }
}
