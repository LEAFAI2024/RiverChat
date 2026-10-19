'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, test } = require('node:test');
const { spawnSync } = require('node:child_process');

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'riverchat-voice-output-'));
const testReleaseRoot = path.join(testRoot, 'releases');
fs.mkdirSync(testReleaseRoot);
const previousReleaseRoot = process.env.RIVERCHAT_FRONTEND_RELEASE_ROOT;
process.env.RIVERCHAT_FRONTEND_RELEASE_ROOT = testReleaseRoot;
const { externalRoot, isSamePath, isWithin, plan, reserve, writeManifest } = require('./recipe.cjs');
const { loadManifest, verifyManifest, verifyImage } = require('./verify.cjs');

after(() => {
  if (previousReleaseRoot === undefined) delete process.env.RIVERCHAT_FRONTEND_RELEASE_ROOT;
  else process.env.RIVERCHAT_FRONTEND_RELEASE_ROOT = previousReleaseRoot;
  fs.rmSync(testRoot, { recursive: true });
});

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
  assert.equal(isWithin(externalRoot, target.bundle), true);
});

test('path boundaries honor Windows case-insensitivity and reject sibling prefixes', () => {
  const repo = path.resolve(__dirname, '../..');
  const caseVariant = process.platform === 'win32' ? repo.toLowerCase() : repo;
  assert.equal(isWithin(repo, path.join(caseVariant, 'release-output')), true);
  assert.equal(isWithin(repo, repo + '-outside'), false);
  assert.equal(isSamePath(repo, caseVariant), true);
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
  const caseVariantPath = (value) =>
    process.platform === 'win32' ? value.toLowerCase() : value;
  assert.equal(
    verifyManifest({
      ...manifest,
      bundle: caseVariantPath(manifest.bundle),
      dockerfile: caseVariantPath(manifest.dockerfile),
    }).bundle,
    target.bundle,
  );
  const manifestFile = path.join(target.releaseRoot, 'manifest.json');
  const localCli = spawnSync(process.execPath, [path.join(__dirname, 'verify.cjs'), manifestFile], { encoding: 'utf8' });
  assert.equal(localCli.status, 0, localCli.stderr);
  const caseVariantManifest = process.platform === 'win32' ? manifestFile.toLowerCase() : manifestFile;
  const caseVariantCli = spawnSync(
    process.execPath,
    [path.join(__dirname, 'verify.cjs'), caseVariantManifest],
    { encoding: 'utf8' },
  );
  assert.equal(caseVariantCli.status, 0, caseVariantCli.stderr);
  const probe = { schema: 1, files: manifest.files };
  assert.equal(verifyImage(manifest, probe, imageId).files, 2);
  assert.throws(() => verifyImage(manifest, { schema: 1, files: probe.files.slice(1) }, imageId), /IMAGE_BUNDLE_MISMATCH/);
  fs.writeFileSync(path.join(target.bundle, 'assets', 'app.js'), 'changed');
  assert.throws(() => verifyManifest(manifest), /BUNDLE_CHANGED/);
  fs.writeFileSync(path.join(target.bundle, 'assets', 'app.js'), 'ok');
  fs.writeFileSync(path.join(target.bundle, 'assets', 'extra.js'), 'unlisted');
  assert.throws(() => verifyManifest(manifest), /BUNDLE_CHANGED/);
});

test('manifest receipt hash is tied to the exact bytes parsed', (t) => {
  reserve(target);
  t.after(() => {
    const resolved = fs.realpathSync(target.releaseRoot);
    assert.equal(path.dirname(resolved), fs.realpathSync(externalRoot), 'UNSAFE_TEST_CLEANUP');
    fs.rmSync(resolved, { recursive: true });
  });
  fs.writeFileSync(path.join(target.bundle, 'index.html'), '<html>verified</html>');
  const manifest = writeManifest(target, commit);
  const manifestFile = path.join(target.releaseRoot, 'manifest.json');
  const loaded = loadManifest(manifestFile);
  const originalContents = fs.readFileSync(manifestFile);
  fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, sourceCommit: 'a'.repeat(40) }));
  assert.equal(loaded.manifest.sourceCommit, commit);
  assert.equal(loaded.sha256, crypto.createHash('sha256').update(originalContents).digest('hex'));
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

test('external bundle relies on the in-build Vite asset hook without duplicate copying', () => {
  const recipe = fs.readFileSync(path.join(__dirname, 'recipe.cjs'), 'utf8');
  const viteConfig = fs.readFileSync(path.join(__dirname, '../../client/vite.config.ts'), 'utf8');
  assert.match(viteConfig, /name: 'copy-public-assets'/);
  assert.doesNotMatch(recipe, /fs\.(?:cpSync|copyFileSync)\(/);
});
