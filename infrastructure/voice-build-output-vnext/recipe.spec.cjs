'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { externalRoot, plan, reserve, writeManifest } = require('./recipe.cjs');
const { verifyManifest, verifyImage } = require('./verify.cjs');

const digest = 'registry.example/riverchat/voice@sha256:' + 'a'.repeat(64);
const imageId = 'sha256:' + 'c'.repeat(64);
const commit = 'b'.repeat(40);
const releaseId = 'test-output-vnext-' + crypto.randomBytes(5).toString('hex');
const target = plan(releaseId, digest);

test('rejects ambiguous release IDs and image selectors before any write', () => {
  for (const bad of ['', '../other', 'Release One', 'x'.repeat(65)]) {
    assert.throws(() => plan(bad, digest));
  }
  for (const bad of ['', 'riverchat:latest', 'sha256:' + 'a'.repeat(64), 'registry.example/riverchat/voice@sha256:' + 'G'.repeat(64)]) {
    assert.throws(() => plan(releaseId, bad));
  }
  assert.equal(target.bundle.startsWith(externalRoot + path.sep), true);
});

test('external manifest and image probe require byte-exact agreement', (t) => {
  assert.equal(fs.existsSync(target.releaseRoot), false, 'TEST_TARGET_ALREADY_EXISTS');
  reserve(target);
  t.after(() => {
    const resolved = fs.realpathSync(target.releaseRoot);
    assert.equal(path.dirname(resolved), fs.realpathSync(externalRoot), 'UNSAFE_TEST_CLEANUP');
    fs.rmSync(resolved, { recursive: true });
  });
  fs.writeFileSync(path.join(target.bundle, 'index.html'), '<html>vnext</html>');
  fs.mkdirSync(path.join(target.bundle, 'assets'));
  fs.writeFileSync(path.join(target.bundle, 'assets', 'app.js'), 'ok');
  const manifest = writeManifest(target, commit);
  assert.equal(verifyManifest(manifest).bundle, target.bundle);
  const manifestFile = path.join(target.releaseRoot, 'manifest.json');
  const localCli = spawnSync(process.execPath, [path.join(__dirname, 'verify.cjs'), manifestFile], { encoding: 'utf8' });
  assert.equal(localCli.status, 0, localCli.stderr);
  const probe = { schema: 1, files: manifest.files };
  assert.equal(verifyImage(manifest, probe, imageId).files, 2);
  assert.throws(() => verifyImage(manifest, { schema: 1, files: probe.files.slice(1) }, imageId), /IMAGE_BUNDLE_MISMATCH/);
  fs.writeFileSync(path.join(target.bundle, 'assets', 'app.js'), 'changed');
  assert.throws(() => verifyManifest(manifest), /BUNDLE_CHANGED/);
  fs.writeFileSync(path.join(target.bundle, 'assets', 'app.js'), 'ok');
  fs.writeFileSync(path.join(target.bundle, 'assets', 'extra.js'), 'unlisted');
  assert.throws(() => verifyManifest(manifest), /BUNDLE_CHANGED/);
});

test('new Dockerfile consumes named external context, not old repo dist-final', () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /^FROM \$\{BASE_IMAGE\}$/m);
  assert.match(dockerfile, /^COPY --chown=node:node --from=frontend_bundle \/ \/app\/client\/dist\/$/m);
  assert.doesNotMatch(dockerfile, /^COPY dist-final /m);
  const recipe = fs.readFileSync(path.join(__dirname, 'recipe.cjs'), 'utf8');
  assert.doesNotMatch(recipe, /fs\.cpSync\(.*dist-final/);
  assert.doesNotMatch(recipe, /run\(process\.execPath,\s*\[postBuild/);
});
