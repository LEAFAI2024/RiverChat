'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');

test('Compose preserves literal characters in a created, never-started isolated container', () => {
  const image = process.env.RUNTIME_LITERAL_TEST_IMAGE;
  assert.match(image || '', /^sha256:[a-f0-9]{64}$/, 'explicit local immutable image required');
  const project = `riverchat-literal-${randomUUID().replaceAll('-', '')}`;
  const base = ['compose', '-p', project, '-f', join(__dirname, 'fixtures/literal.yaml')];
  const docker = (args) =>
    execFileSync('docker', args, {
      encoding: 'utf8',
      stdio: 'pipe',
      windowsHide: true,
      timeout: 30000,
    });
  const find = () =>
    docker(['ps', '-aq', '--no-trunc', '--filter', `label=com.docker.compose.project=${project}`])
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
  try {
    docker([...base, 'create', '--pull', 'never']);
    const ids = find();
    assert.equal(ids.length, 1);
    const container = JSON.parse(docker(['inspect', ids[0]]))[0];
    assert.equal(container.Image, image);
    assert.equal(container.State.Status, 'created');
    assert.equal(container.HostConfig.NetworkMode, 'none');
    assert.equal(container.Mounts.length, 0);
    assert.equal(
      container.Config.Env.find((value) => value.startsWith('TEST_LITERAL=')),
      'TEST_LITERAL=literal$VALUE#suffix',
    );
  } finally {
    for (const id of find()) {
      const container = JSON.parse(docker(['inspect', id]))[0];
      assert.equal(container.Config.Labels['com.docker.compose.project'], project);
      assert.equal(container.Image, image);
      assert.equal(container.State.Status, 'created');
      assert.equal(container.HostConfig.NetworkMode, 'none');
      assert.equal(container.Mounts.length, 0);
      docker(['rm', id]);
    }
    assert.deepEqual(find(), [], 'exact test containers must be removed');
  }
});
