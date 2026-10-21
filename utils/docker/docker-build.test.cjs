const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const bash =
  process.env.GIT_BASH ||
  (process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash');
const script = path.join(__dirname, 'docker-build.sh');

function fixture(t, { includeShutdown = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'librechat-build-admission-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  const locks = path.join(root, 'locks');
  const calls = path.join(root, 'calls.txt');
  fs.mkdirSync(path.join(repo, 'utils', 'docker'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'packages', 'api', 'src', 'app'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(script, path.join(repo, 'utils', 'docker', 'docker-build.sh'));
  fs.copyFileSync(path.join(__dirname, '..', '..', 'Dockerfile'), path.join(repo, 'Dockerfile'));
  if (includeShutdown) {
    fs.writeFileSync(
      path.join(repo, 'packages', 'api', 'src', 'app', 'shutdown.ts'),
      'shutdown source\n',
    );
  }
  fs.writeFileSync(
    path.join(bin, 'docker'),
    [
      '#!/bin/sh',
      'printf "%s\\n" "$*" >> "$FAKE_DOCKER_CALLS"',
      'if [ -n "${FAKE_DOCKER_SLEEP:-}" ]; then sleep "$FAKE_DOCKER_SLEEP"; fi',
      'exit "${FAKE_DOCKER_EXIT:-0}"',
      '',
    ].join('\n'),
  );
  fs.chmodSync(path.join(bin, 'docker'), 0o755);
  const git = (...args) => {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-b', 'codex/test-build');
  git('config', 'user.name', 'Docker build test');
  git('config', 'user.email', 'docker-build-test@example.test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', path.join(repo, '.git', 'no-hooks'));
  git('add', 'Dockerfile', 'utils/docker/docker-build.sh');
  if (includeShutdown) {
    git('add', 'packages/api/src/app/shutdown.ts');
  }
  git('commit', '-m', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    FAKE_DOCKER_CALLS: calls,
    LIBRECHAT_BUILD_LOCK_ROOT: locks,
    LIBRECHAT_LOCAL_BUILD_APPROVED: '1',
  };
  delete env.LIBRECHAT_LOCAL_IMAGE;
  delete env.FAKE_DOCKER_EXIT;
  delete env.FAKE_DOCKER_SLEEP;
  return {
    root,
    repo,
    script: path.join(repo, 'utils', 'docker', 'docker-build.sh'),
    locks,
    calls,
    env,
    git,
    revision,
  };
}

function run(env, args = [], scriptPath = script) {
  return spawnSync(bash, [scriptPath, ...args], { env, encoding: 'utf8', timeout: 10000 });
}

test('missing admission refuses before calling Docker', (t) => {
  const { calls, env } = fixture(t);
  delete env.LIBRECHAT_LOCAL_BUILD_APPROVED;
  const result = run(env);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /LIBRECHAT_LOCAL_BUILD_APPROVED=1/);
  assert.equal(fs.existsSync(calls), false);
});

test('one admitted build uses the requested image and releases its lock', (t) => {
  const { calls, env, locks, revision, script: fixtureScript } = fixture(t);
  env.LIBRECHAT_LOCAL_IMAGE = 'riverchat:native';
  const result = run(env, [], fixtureScript);
  assert.equal(result.status, 0, result.stderr);
  const args = fs.readFileSync(calls, 'utf8').trim().split(' ');
  const shutdownSourceHash = createHash('sha256').update('shutdown source\n').digest('hex');
  assert.deepEqual(args.slice(0, 2), ['build', '--build-arg']);
  assert.ok(args.includes(`BUILD_COMMIT=${revision}`));
  assert.ok(args.includes('BUILD_BRANCH=codex/test-build'));
  assert.match(
    args.find((value) => value.startsWith('BUILD_DATE=')),
    /^BUILD_DATE=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
  );
  assert.ok(args.includes(`BUILD_SHUTDOWN_SOURCE_SHA256=${shutdownSourceHash}`));
  assert.ok(args.includes('-t'));
  assert.ok(args.includes('riverchat:native'));
  assert.equal(args.at(-1), '.');
  assert.equal(fs.existsSync(path.join(locks, 'local-docker-build.lock')), false);
});

test('dirty or detached source refuses before calling Docker', (t) => {
  const dirty = fixture(t);
  fs.appendFileSync(path.join(dirty.repo, 'Dockerfile'), '\n# dirty fixture\n');
  const dirtyResult = run(dirty.env, [], dirty.script);
  assert.notEqual(dirtyResult.status, 0, dirtyResult.stderr);
  assert.match(dirtyResult.stderr, /clean tracked and untracked source tree/);
  assert.equal(fs.existsSync(dirty.calls), false);

  const untracked = fixture(t);
  fs.writeFileSync(path.join(untracked.repo, 'untracked.txt'), 'untracked fixture\n');
  const untrackedResult = run(untracked.env, [], untracked.script);
  assert.notEqual(untrackedResult.status, 0, untrackedResult.stderr);
  assert.match(untrackedResult.stderr, /clean tracked and untracked source tree/);
  assert.equal(fs.existsSync(untracked.calls), false);

  const detached = fixture(t);
  detached.git('checkout', '--detach', 'HEAD');
  const detachedResult = run(detached.env, [], detached.script);
  assert.notEqual(detachedResult.status, 0, detachedResult.stderr);
  assert.match(detachedResult.stderr, /named Git branch is required/);
  assert.equal(fs.existsSync(detached.calls), false);
});

test('missing shutdown source refuses before calling Docker', (t) => {
  const { calls, env, script: fixtureScript } = fixture(t, { includeShutdown: false });
  const result = run(env, [], fixtureScript);
  assert.notEqual(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(calls), false);
});

test('Dockerfile stores the build provenance needed by the runtime stop guard', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, '..', '..', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /ARG BUILD_SHUTDOWN_SOURCE_SHA256=/);
  assert.match(dockerfile, /org\.opencontainers\.image\.revision=\$\{BUILD_COMMIT\}/);
  assert.match(dockerfile, /org\.opencontainers\.image\.created=\$\{BUILD_DATE\}/);
  assert.match(dockerfile, /org\.leaf\.runtime\.cooperative-shutdown=v1/);
  assert.match(
    dockerfile,
    /org\.leaf\.runtime\.shutdown-git-blob-sha256=\$\{BUILD_SHUTDOWN_SOURCE_SHA256\}/,
  );
});

test('occupied lock refuses without calling Docker or removing the owner', (t) => {
  const { calls, env, locks } = fixture(t);
  const locked = path.join(locks, 'local-docker-build.lock');
  fs.mkdirSync(locked, { recursive: true });
  fs.writeFileSync(path.join(locked, 'owner'), 'other-owner');
  const result = run(env);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(fs.existsSync(calls), false);
  assert.equal(fs.readFileSync(path.join(locked, 'owner'), 'utf8'), 'other-owner');
});

test('Docker failure propagates and releases lock without retry', (t) => {
  const { calls, env, locks, script: fixtureScript } = fixture(t);
  env.FAKE_DOCKER_EXIT = '13';
  const result = run(env, [], fixtureScript);
  assert.equal(result.status, 13, result.stderr);
  assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 1);
  assert.equal(fs.existsSync(path.join(locks, 'local-docker-build.lock')), false);
});

test('parallel invocation is refused while the first build runs', async (t) => {
  const { calls, env, locks, script: fixtureScript } = fixture(t);
  env.FAKE_DOCKER_SLEEP = '2';
  const first = spawn(bash, [fixtureScript], { env, stdio: 'ignore' });
  t.after(() => {
    if (first.exitCode === null) first.kill();
  });
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(calls) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(fs.existsSync(calls), true, 'first fake Docker call did not start');
  const second = run(env, [], fixtureScript);
  assert.equal(second.status, 2, second.stderr);
  const firstExit = await new Promise((resolve, reject) => {
    first.once('error', reject);
    first.once('exit', (code) => resolve(code));
  });
  assert.equal(firstExit, 0);
  assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 1);
  assert.equal(fs.existsSync(path.join(locks, 'local-docker-build.lock')), false);
});
