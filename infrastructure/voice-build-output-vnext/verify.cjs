'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { externalRoot, inventory, isSamePath, isWithin, plan } = require('./recipe.cjs');

function verifyManifest(manifest) {
  assert.equal(manifest.schema, 1, 'BAD_MANIFEST_SCHEMA');
  const target = plan(manifest.releaseId, manifest.baseImage);
  assert.equal(isSamePath(manifest.bundle, target.bundle), true, 'BUNDLE_PATH_MISMATCH');
  assert.equal(
    isSamePath(manifest.dockerfile, path.join(__dirname, 'Dockerfile')),
    true,
    'DOCKERFILE_PATH_MISMATCH',
  );
  assert.match(manifest.sourceCommit, /^[a-f0-9]{40}$/, 'BAD_SOURCE_COMMIT');
  assert.ok(Array.isArray(manifest.files), 'BAD_MANIFEST_FILES');
  assert.deepEqual(inventory(target.bundle), manifest.files, 'BUNDLE_CHANGED');
  return target;
}

function verifyImage(manifest, probe, imageId) {
  verifyManifest(manifest);
  assert.match(imageId ?? '', /^sha256:[a-f0-9]{64}$/, 'BAD_IMAGE_ID');
  assert.equal(probe.schema, 1, 'BAD_PROBE_SCHEMA');
  assert.deepEqual(probe.files, manifest.files, 'IMAGE_BUNDLE_MISMATCH');
  return { imageId, releaseId: manifest.releaseId, files: manifest.files.length };
}

function loadManifest(manifestFile) {
  const contents = fs.readFileSync(manifestFile);
  return {
    manifest: JSON.parse(contents.toString('utf8')),
    sha256: crypto.createHash('sha256').update(contents).digest('hex'),
  };
}

function runDocker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'DOCKER_COMMAND_FAILED:' + result.status + ':' + result.stderr);
  return result.stdout.trim();
}

function verifyActualImage(manifest, imageId) {
  assert.match(imageId ?? '', /^sha256:[a-f0-9]{64}$/, 'BAD_IMAGE_ID');
  const inspected = runDocker(['image', 'inspect', imageId, '--format={{.Id}}']);
  assert.equal(inspected, imageId, 'IMAGE_ID_CHANGED');
  const output = runDocker([
    'run', '--rm', '--network=none', '--read-only', '--entrypoint=node',
    imageId, '/app/voice-output-probe.cjs',
  ]);
  const result = verifyImage(manifest, JSON.parse(output), imageId);
  return result;
}

if (require.main === module) {
  assert.ok(process.argv.length === 3 || process.argv.length === 4, 'USAGE: verify manifest [image-id]');
  const manifestFile = path.resolve(process.argv[2]);
  assert.equal(isWithin(externalRoot, path.dirname(manifestFile)), true, 'MANIFEST_OUTSIDE_EXTERNAL_ROOT');
  const loaded = loadManifest(manifestFile);
  const manifest = loaded.manifest;
  const target = verifyManifest(manifest);
  assert.equal(
    isSamePath(manifestFile, path.join(target.releaseRoot, 'manifest.json')),
    true,
    'MANIFEST_PATH_MISMATCH',
  );
  if (process.argv.length === 3) {
    process.stdout.write(JSON.stringify({ releaseId: manifest.releaseId, files: manifest.files.length, bundleVerified: true }) + '\n');
  } else {
    const receiptFile = path.join(target.releaseRoot, 'image-verified.json');
    assert.equal(fs.existsSync(receiptFile), false, 'IMAGE_RECEIPT_ALREADY_EXISTS');
    const imageResult = verifyActualImage(manifest, process.argv[3]);
    const receipt = {
      ...imageResult,
      manifestSha256: loaded.sha256,
      verifiedAt: new Date().toISOString(),
    };
    fs.writeFileSync(receiptFile, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    process.stdout.write(JSON.stringify({ receipt: receiptFile, ...imageResult }) + '\n');
  }
}

module.exports = { loadManifest, verifyManifest, verifyImage, verifyActualImage };
