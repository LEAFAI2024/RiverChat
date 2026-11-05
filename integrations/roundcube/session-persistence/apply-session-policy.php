<?php

declare(strict_types=1);

function replaceExactlyOnce(string $source, string $before, string $after, string $path): string
{
    $matches = substr_count($source, $before);
    if ($matches !== 1) {
        throw new RuntimeException('ROUNDCUBE_SESSION_PATCH_SOURCE_MISMATCH:' . $path);
    }

    return str_replace($before, $after, $source);
}

function applyRoundcubeSessionPolicy(string $roundcubeRoot): void
{
    $root = realpath($roundcubeRoot);
    if ($root === false || !is_dir($root)) {
        throw new RuntimeException('ROUNDCUBE_INSTALLATION_REQUIRED');
    }

    $patches = [
        [
            'program/lib/Roundcube/rcube.php',
            <<<'SOURCE'
ini_set('session.cookie_lifetime', 0);
SOURCE,
            <<<'SOURCE'
ini_set('session.cookie_lifetime', $lifetime);
SOURCE,
        ],
        [
            'program/lib/Roundcube/rcube_session.php',
            <<<'SOURCE'
rcube_utils::setcookie($this->cookiename, $this->cookie, 0);
SOURCE,
            <<<'SOURCE'
rcube_utils::setcookie($this->cookiename, $this->cookie, time() + $this->lifetime);
SOURCE,
        ],
    ];

    $preparedPatches = [];
    foreach ($patches as [$relativePath, $before, $after]) {
        $path = $root . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $relativePath);
        if (!is_file($path)) {
            throw new RuntimeException('ROUNDCUBE_SESSION_SOURCE_UNAVAILABLE:' . $relativePath);
        }

        $source = file_get_contents($path);
        if ($source === false) {
            throw new RuntimeException('ROUNDCUBE_SESSION_SOURCE_UNAVAILABLE:' . $relativePath);
        }

        $updated = replaceExactlyOnce($source, $before, $after, $relativePath);
        $preparedPatches[] = [$path, $updated, $relativePath];
    }

    foreach ($preparedPatches as [$path, $updated, $relativePath]) {
        if (file_put_contents($path, $updated) !== strlen($updated)) {
            throw new RuntimeException('ROUNDCUBE_SESSION_PATCH_WRITE_FAILED:' . $relativePath);
        }
    }
}

if (PHP_SAPI === 'cli' && isset($_SERVER['SCRIPT_FILENAME'])
    && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    if ($argc !== 2) {
        fwrite(STDERR, "Usage: php apply-session-policy.php <roundcube-root>\n");
        exit(2);
    }

    try {
        applyRoundcubeSessionPolicy($argv[1]);
    } catch (Throwable $error) {
        fwrite(STDERR, $error->getMessage() . "\n");
        exit(1);
    }
}
