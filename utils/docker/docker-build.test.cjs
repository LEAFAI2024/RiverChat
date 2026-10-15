const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const bash = process.env.GIT_BASH || (process.platform === 'win32'
  ? 'C:\\Program Files\\Git\\bin\\bash.exe'
  : '/bin/bash');
const script = path.join(__dirname, 'docker-build.sh');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'librechat-build-admission-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  const locks = path.join(root, 'locks');
  const calls = path.join(root, 'calls.txt');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'docker'), [
    '#!/bin/sh',
    'printf "%s\\n" "$*" >> "$FAKE_DOCKER_CALLS"',
    'if [ -n "${FAKE_DOCKER_SLEEP:-}" ]; then sleep "$FAKE_DOCKER_SLEEP"; fi',
    'exit "${FAKE_DOCKER_EXIT:-0}"',
    '',
  ].join('\n'));
  fs.chmodSync(path.join(bin, 'docker'), 0o755);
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
  return { root, locks, calls, env };
}

function run(env, args = []) {
  return spawnSync(bash, [script, ...args], { env, encoding: 'utf8', timeout: 10000 });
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
  const { calls, env, locks } = fixture(t);
  env.LIBRECHAT_LOCAL_IMAGE = 'riverchat:native';
  const result = run(env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(calls, 'utf8').trim(), 'build -t riverchat:native .');
  assert.equal(fs.existsSync(path.join(locks, 'local-docker-build.lock')), false);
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
  const { calls, env, locks } = fixture(t);
  env.FAKE_DOCKER_EXIT = '13';
  const result = run(env);
  assert.equal(result.status, 13, result.stderr);
  assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 1);
  assert.equal(fs.existsSync(path.join(locks, 'local-docker-build.lock')), false);
});

test('parallel invocation is refused while the first build runs', async (t) => {
  const { calls, env, locks } = fixture(t);
  env.FAKE_DOCKER_SLEEP = '2';
  const first = spawn(bash, [script], { env, stdio: 'ignore' });
  t.after(() => { if (first.exitCode === null) first.kill(); });
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(calls) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(fs.existsSync(calls), true, 'first fake Docker call did not start');
  const second = run(env);
  assert.equal(second.status, 2, second.stderr);
  const firstExit = await new Promise((resolve, reject) => {
    first.once('error', reject);
    first.once('exit', (code) => resolve(code));
  });
  assert.equal(firstExit, 0);
  assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 1);
  assert.equal(fs.existsSync(path.join(locks, 'local-docker-build.lock')), false);
});
