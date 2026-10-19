'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repo = path.resolve(__dirname, '../..');
const configuredExternalRoot = process.env.RIVERCHAT_FRONTEND_RELEASE_ROOT;
if (!configuredExternalRoot && process.platform !== 'win32') {
  throw Error('FRONTEND_RELEASE_ROOT_REQUIRED');
}
const externalRoot = path.resolve(configuredExternalRoot || 'D:/LIN_RD/_tmp/LibreChat');
const gitExecutable = 'git';

function isWithin(parent, candidate) {
  const relative = path.relative(path.resolve(parent), path.resolve(candidate));
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith('..' + path.sep) &&
      !path.isAbsolute(relative))
  );
}

function isSamePath(left, right) {
  return path.relative(path.resolve(left), path.resolve(right)) === '';
}

function validateReleaseId(value) {
  assert.match(value ?? '', /^[a-z][a-z0-9-]{5,63}$/, 'INVALID_RELEASE_ID');
  return value;
}

function validateBaseReference(value) {
  assert.match(
    value ?? '',
    /^[a-z0-9][a-z0-9.-]*(?::[0-9]+)?\/[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}$/,
    'BASE_REQUIRES_QUALIFIED_IMAGE_AT_MANIFEST_DIGEST',
  );
  return value;
}

function assertDirectoryChain(directory) {
  let current = path.resolve(directory);
  for (;;) {
    try {
      const stat = fs.lstatSync(current);
      assert.equal(stat.isSymbolicLink(), false, 'REPARSE_POINT_REFUSED:' + current);
      assert.equal(stat.isDirectory(), true, 'NOT_A_DIRECTORY:' + current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'COMMAND_FAILED:' + command + ':' + result.status + ':' + result.stderr);
  return result.stdout.trim();
}

function sourceCommit() {
  const status = run(gitExecutable, ['status', '--porcelain=v1'], repo);
  assert.equal(status, '', 'SOURCE_WORKTREE_NOT_CLEAN');
  const commit = run(gitExecutable, ['rev-parse', 'HEAD'], repo);
  assert.match(commit, /^[a-f0-9]{40}$/, 'INVALID_SOURCE_COMMIT');
  return commit;
}

function plan(releaseId, baseImage) {
  validateReleaseId(releaseId);
  validateBaseReference(baseImage);
  const releaseRoot = path.join(externalRoot, releaseId);
  const bundle = path.join(releaseRoot, 'frontend-dist');
  assert.equal(path.dirname(releaseRoot), externalRoot, 'OUTPUT_OUTSIDE_EXTERNAL_ROOT');
  assert.equal(isWithin(repo, bundle), false, 'OUTPUT_INSIDE_REPOSITORY');
  return { releaseId, baseImage, releaseRoot, bundle };
}

function reserve(target) {
  assertDirectoryChain(externalRoot);
  assert.equal(fs.existsSync(externalRoot), true, 'EXTERNAL_ROOT_MISSING');
  assert.equal(fs.existsSync(target.releaseRoot), false, 'RELEASE_ALREADY_EXISTS');
  fs.mkdirSync(target.releaseRoot);
  fs.mkdirSync(target.bundle);
  assertDirectoryChain(target.bundle);
}

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function inventory(root) {
  assertDirectoryChain(root);
  const files = [];
  function visit(directory, relative) {
    for (const name of fs.readdirSync(directory).sort()) {
      const current = path.join(directory, name);
      const next = relative ? relative + '/' + name : name;
      const stat = fs.lstatSync(current);
      assert.equal(stat.isSymbolicLink(), false, 'BUNDLE_SYMLINK_REFUSED:' + next);
      if (stat.isDirectory()) {
        visit(current, next);
      } else {
        assert.equal(stat.isFile(), true, 'BUNDLE_NONFILE_REFUSED:' + next);
        files.push({ path: next, bytes: stat.size, sha256: hashFile(current) });
      }
    }
  }
  visit(root, '');
  assert.ok(files.some((file) => file.path === 'index.html'), 'BUNDLE_INDEX_MISSING');
  return files;
}

function writeManifest(target, commit) {
  const manifest = {
    schema: 1,
    releaseId: target.releaseId,
    baseImage: target.baseImage,
    sourceCommit: commit,
    bundle: target.bundle,
    dockerfile: path.join(__dirname, 'Dockerfile'),
    files: inventory(target.bundle),
  };
  fs.writeFileSync(path.join(target.releaseRoot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}

function build(releaseId, baseImage) {
  const target = plan(releaseId, baseImage);
  const commit = sourceCommit();
  const vite = path.join(repo, 'node_modules/vite/bin/vite.js');
  const assets = path.join(repo, 'client/public/assets');
  const robots = path.join(repo, 'client/public/robots.txt');
  assert.equal(fs.existsSync(vite), true, 'VITE_MISSING');
  assert.equal(fs.existsSync(assets), true, 'PUBLIC_ASSETS_MISSING');
  assert.equal(fs.existsSync(robots), true, 'ROBOTS_MISSING');
  reserve(target);
  run(process.execPath, [vite, 'build', '--outDir', target.bundle], path.join(repo, 'client'));
  assert.equal(sourceCommit(), commit, 'SOURCE_CHANGED_DURING_BUILD');
  return writeManifest(target, commit);
}

if (require.main === module) {
  assert.equal(process.argv[2], 'build', 'USE_BUILD_COMMAND');
  assert.equal(process.argv.length, 5, 'EXPECTED_RELEASE_ID_AND_BASE_DIGEST');
  const manifest = build(process.argv[3], process.argv[4]);
  process.stdout.write(JSON.stringify({ manifest: path.join(externalRoot, manifest.releaseId, 'manifest.json'), files: manifest.files.length }) + '\n');
}

module.exports = {
  externalRoot,
  isSamePath,
  isWithin,
  plan,
  reserve,
  inventory,
  writeManifest,
  validateReleaseId,
  validateBaseReference,
};
