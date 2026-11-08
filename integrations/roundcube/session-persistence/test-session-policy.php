<?php

declare(strict_types=1);

require __DIR__ . '/apply-session-policy.php';

function assertSessionPolicy(bool $condition, string $message): void
{
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

function makeRoundcubeFixture(string $root, bool $validSource, bool $validAuthCookie = true): void
{
    $sessionDirectory = $root . '/program/lib/Roundcube';
    if (!mkdir($sessionDirectory, 0777, true) && !is_dir($sessionDirectory)) {
        throw new RuntimeException('TEST_FIXTURE_DIRECTORY_FAILED');
    }

    $cookieLifetime = $validSource
        ? "ini_set('session.cookie_lifetime', 0);"
        : "ini_set('session.cookie_lifetime', 5);";
    file_put_contents(
        $sessionDirectory . '/rcube.php',
        "<?php\n" . $cookieLifetime . "\n",
    );
    $authCookie = $validAuthCookie
        ? "rcube_utils::setcookie(\$this->cookiename, \$this->cookie, 0);"
        : "rcube_utils::setcookie(\$this->cookiename, \$this->cookie, 3600);";
    file_put_contents(
        $sessionDirectory . '/rcube_session.php',
        "<?php\n" . $authCookie . "\n"
            . "rcube_utils::setcookie(\$this->cookiename, '-del-', time() - 60);\n",
    );
}

$fixtureRoot = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'roundcube-session-policy-' . bin2hex(random_bytes(8));
$invalidFixtureRoot = $fixtureRoot . '-invalid';

try {
    makeRoundcubeFixture($fixtureRoot, true);
    applyRoundcubeSessionPolicy($fixtureRoot);

    $rcubeSource = file_get_contents($fixtureRoot . '/program/lib/Roundcube/rcube.php');
    $sessionSource = file_get_contents($fixtureRoot . '/program/lib/Roundcube/rcube_session.php');
    assertSessionPolicy(
        is_string($rcubeSource) && str_contains($rcubeSource, "ini_set('session.cookie_lifetime', \$lifetime);"),
        'persistent PHP session cookie was not applied',
    );
    assertSessionPolicy(
        is_string($sessionSource)
            && str_contains($sessionSource, 'time() + $this->lifetime')
            && str_contains($sessionSource, "'-del-', time() - 60"),
        'persistent auth cookie or logout expiration was not preserved',
    );

    makeRoundcubeFixture($invalidFixtureRoot, false);
    try {
        applyRoundcubeSessionPolicy($invalidFixtureRoot);
        throw new RuntimeException('mismatched Roundcube source was accepted');
    } catch (RuntimeException $error) {
        assertSessionPolicy(
            $error->getMessage() === 'ROUNDCUBE_SESSION_PATCH_SOURCE_MISMATCH:program/lib/Roundcube/rcube.php',
            'mismatched Roundcube source did not fail closed',
        );
    }

    $invalidAuthFixtureRoot = $fixtureRoot . '-invalid-auth';
    makeRoundcubeFixture($invalidAuthFixtureRoot, true, false);
    try {
        applyRoundcubeSessionPolicy($invalidAuthFixtureRoot);
        throw new RuntimeException('mismatched auth-cookie source was accepted');
    } catch (RuntimeException $error) {
        assertSessionPolicy(
            $error->getMessage() === 'ROUNDCUBE_SESSION_PATCH_SOURCE_MISMATCH:program/lib/Roundcube/rcube_session.php',
            'mismatched auth-cookie source did not fail closed',
        );
    }
    $unchangedRcubeSource = file_get_contents($invalidAuthFixtureRoot . '/program/lib/Roundcube/rcube.php');
    assertSessionPolicy(
        is_string($unchangedRcubeSource) && str_contains($unchangedRcubeSource, "ini_set('session.cookie_lifetime', 0);")
            && !str_contains($unchangedRcubeSource, "ini_set('session.cookie_lifetime', \$lifetime);"),
        'session source changed before every Roundcube patch source was validated',
    );

    putenv('ROUNDCUBE_SESSION_LIFETIME_MINUTES');
    $config = [];
    include __DIR__ . '/riverchat-session.php';
    assertSessionPolicy($config['session_lifetime'] === 1_576_800, 'three-year default changed');

    putenv('ROUNDCUBE_SESSION_LIFETIME_MINUTES=525600');
    $config = [];
    include __DIR__ . '/riverchat-session.php';
    assertSessionPolicy($config['session_lifetime'] === 525600, 'explicit session lifetime was not applied');

    putenv('ROUNDCUBE_SESSION_LIFETIME_MINUTES=5256001');
    $config = [];
    try {
        include __DIR__ . '/riverchat-session.php';
        throw new RuntimeException('out-of-range session lifetime was accepted');
    } catch (RuntimeException $error) {
        assertSessionPolicy(
            str_starts_with($error->getMessage(), 'ROUNDCUBE_SESSION_LIFETIME_MINUTES'),
            'invalid session lifetime did not fail closed',
        );
    }
    putenv('ROUNDCUBE_SESSION_LIFETIME_MINUTES=');
    $config = [];
    try {
        include __DIR__ . '/riverchat-session.php';
        throw new RuntimeException('empty session lifetime was accepted');
    } catch (RuntimeException $error) {
        assertSessionPolicy(
            str_starts_with($error->getMessage(), 'ROUNDCUBE_SESSION_LIFETIME_MINUTES'),
            'empty session lifetime did not fail closed',
        );
    }
    putenv('ROUNDCUBE_SESSION_LIFETIME_MINUTES');

    putenv('ROUNDCUBE_RIVERCHAT_DRAFT_BRIDGE_URL');
    $config = [];
    include __DIR__ . '/riverchat-session.php';
    assertSessionPolicy(!isset($config['riverchat_draft_bridge_url']), 'draft bridge must be opt-in');
    putenv('ROUNDCUBE_RIVERCHAT_DRAFT_BRIDGE_URL=https://example.test/api/auth/leaf/email/private/drafts/redeem');
    $config = [];
    include __DIR__ . '/riverchat-session.php';
    assertSessionPolicy($config['riverchat_draft_bridge_url'] === 'https://example.test/api/auth/leaf/email/private/drafts/redeem', 'draft bridge not applied');
    foreach (['http://example.test/api/auth/leaf/email/private/drafts/redeem',
        'https://example.test/api/auth/leaf/email/private/drafts/redeem?x=1',
        'https://example.test/api/auth/leaf/email/private/drafts/redeem#fragment',
        'https://user:password@example.test/api/auth/leaf/email/private/drafts/redeem',
        'https:///api/auth/leaf/email/private/drafts/redeem',
        'https://example.test/other'] as $invalidUrl) {
        putenv('ROUNDCUBE_RIVERCHAT_DRAFT_BRIDGE_URL=' . $invalidUrl);
        try {
            include __DIR__ . '/riverchat-session.php';
            throw new RuntimeException('invalid draft bridge accepted');
        } catch (RuntimeException $error) {
            assertSessionPolicy($error->getMessage() === 'ROUNDCUBE_RIVERCHAT_DRAFT_BRIDGE_URL_INVALID', 'invalid draft bridge did not fail closed');
        }
    }
    putenv('ROUNDCUBE_RIVERCHAT_DRAFT_BRIDGE_URL');

    putenv('ROUNDCUBE_RIVERCHAT_SEND_BRIDGE_URL=https://example.test/api/auth/leaf/email/private/send/redeem');
    $config = [];
    include __DIR__ . '/riverchat-session.php';
    assertSessionPolicy($config['riverchat_send_bridge_url'] === 'https://example.test/api/auth/leaf/email/private/send/redeem', 'send bridge not applied');
    foreach (['http://example.test/api/auth/leaf/email/private/send/redeem',
        'https://example.test/api/auth/leaf/email/private/send/redeem?x=1',
        'https://user:password@example.test/api/auth/leaf/email/private/send/redeem',
        'https://example.test/api/auth/leaf/email/private/drafts/redeem'] as $invalidUrl) {
        putenv('ROUNDCUBE_RIVERCHAT_SEND_BRIDGE_URL=' . $invalidUrl);
        try {
            include __DIR__ . '/riverchat-session.php';
            throw new RuntimeException('invalid send bridge accepted');
        } catch (RuntimeException $error) {
            assertSessionPolicy($error->getMessage() === 'ROUNDCUBE_RIVERCHAT_SEND_BRIDGE_URL_INVALID', 'invalid send bridge did not fail closed');
        }
    }
    putenv('ROUNDCUBE_RIVERCHAT_SEND_BRIDGE_URL');

    fwrite(STDOUT, "Roundcube session policy tests passed.\n");
} finally {
    foreach ([$fixtureRoot, $invalidFixtureRoot, $fixtureRoot . '-invalid-auth'] as $root) {
        $files = [
            $root . '/program/lib/Roundcube/rcube.php',
            $root . '/program/lib/Roundcube/rcube_session.php',
        ];
        foreach ($files as $file) {
            if (is_file($file)) {
                unlink($file);
            }
        }
        $directories = [
            $root . '/program/lib/Roundcube',
            $root . '/program/lib',
            $root . '/program',
            $root,
        ];
        foreach ($directories as $directory) {
            if (is_dir($directory)) {
                rmdir($directory);
            }
        }
    }
}
