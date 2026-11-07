/* Retire only the exact image replaced by a verified API activation. */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;

function decide({ oldImage, newImage, activeImage, health, containerImages, activationVerified }) {
  if (![oldImage, newImage, activeImage].every((id) => IMAGE_ID.test(id))) {
    throw new Error('RELEASE_RETIREMENT_IMAGE_ID_INVALID');
  }
  if (activeImage !== newImage || health !== 'healthy') {
    throw new Error('RELEASE_RETIREMENT_ACTIVATION_NOT_VERIFIED');
  }
  if (activationVerified !== true) throw new Error('RELEASE_RETIREMENT_ACTIVATION_EVIDENCE_MISSING');
  if (!Array.isArray(containerImages) || !containerImages.every((id) => IMAGE_ID.test(id))) {
    throw new Error('RELEASE_RETIREMENT_CONTAINER_INVENTORY_INVALID');
  }
  if (oldImage === newImage) return 'unchanged';
  if (containerImages.includes(oldImage)) return 'referenced';
  return 'retire';
}

function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 30000 });
  if (result.error || result.status !== 0) throw new Error('RELEASE_RETIREMENT_DOCKER_FAILED');
  return result.stdout.trim();
}

function inspectCurrent(run = docker) {
  // Never read container environment/configuration; only request the three needed fields.
  const data = run([
    'inspect', '--format', '{{.Name}} {{.Image}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}',
    'riverchat-api-1',
  ]).split(/\s+/);
  if (data.length !== 3 || data[0] !== '/riverchat-api-1') throw new Error('RELEASE_RETIREMENT_API_INVALID');
  return { activeImage: data[1], health: data[2] };
}

function containerImages(run = docker) {
  const ids = run(['ps', '-aq']).split(/\s+/).filter(Boolean);
  if (!ids.length) throw new Error('RELEASE_RETIREMENT_CONTAINER_INVENTORY_INVALID');
  const images = run(['inspect', '--format', '{{.Image}}', ...ids]).split(/\s+/).filter(Boolean);
  if (images.length !== ids.length) {
    throw new Error('RELEASE_RETIREMENT_CONTAINER_INVENTORY_INVALID');
  }
  return images;
}

function usage() {
  return docker(['system', 'df', '--format', '{{json .}}'])
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function retireOldImage(oldImage, newImage, run = docker, current = inspectCurrent, inventory = containerImages) {
  const rawTags = JSON.parse(run(['image', 'inspect', '--format', '{{json .RepoTags}}', oldImage]));
  if (rawTags !== null && (!Array.isArray(rawTags) || !rawTags.every((tag) =>
    typeof tag === 'string' && /^[a-zA-Z0-9._/:-]+$/.test(tag)))) {
    throw new Error('RELEASE_RETIREMENT_TAG_INVENTORY_INVALID');
  }
  const targets = rawTags?.length ? rawTags : [oldImage];
  const removed = [];
  try {
    for (const target of targets) {
      if (decide({ oldImage, newImage, ...current(), containerImages: inventory(), activationVerified: true }) !== 'retire') {
        throw new Error('RELEASE_RETIREMENT_OLD_IMAGE_REFERENCED');
      }
      if (run(['image', 'inspect', '--format', '{{.Id}}', target]) !== oldImage) {
        throw new Error('RELEASE_RETIREMENT_TAG_CHANGED');
      }
      run(['image', 'rm', target]);
      removed.push(target);
    }
  } catch (error) {
    error.removedTags = removed;
    throw error;
  }
  return removed;
}

function writeReceipt(directory, receipt) {
  fs.mkdirSync(directory, { recursive: true });
  const name = `release-retirement-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.json`;
  const file = path.join(directory, name);
  fs.writeFileSync(file, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  return file;
}

function verifyBuilderCleanup(file, newImage, run = docker) {
  if (!file) return false;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw new Error('RELEASE_RETIREMENT_BUILD_RECEIPT_INVALID');
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (receipt.schemaVersion !== 1 || receipt.status !== 'built' || receipt.imageId !== newImage ||
      receipt.cacheCleanup !== 'removed' || !['removed', 'not-applicable'].includes(receipt.tempExportCleanup) ||
      !/^riverchat-release-[a-f0-9]{32}$/.test(receipt.builderName)) {
    throw new Error('RELEASE_RETIREMENT_BUILD_RECEIPT_INVALID');
  }
  const builders = run(['buildx', 'ls', '--format', '{{.Name}}']).split(/\r?\n/)
    .map((name) => name.trim().replace(/\*$/, ''));
  if (builders.includes(receipt.builderName)) throw new Error('RELEASE_RETIREMENT_BUILDER_STILL_PRESENT');
  return true;
}

function cleanupFailedCandidate(image, file, run = docker) {
  if (!IMAGE_ID.test(image) || !verifyBuilderCleanup(file, image, run)) {
    throw new Error('RELEASE_RETIREMENT_BUILD_RECEIPT_INVALID');
  }
  const receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
  const tag = receipt.candidateTag;
  if (receipt.status !== 'built' || typeof tag !== 'string' ||
      !/^riverchat-release-[a-f0-9]{32}:[a-z0-9][a-z0-9._-]*$/.test(tag)) {
    throw new Error('RELEASE_RETIREMENT_BUILD_RECEIPT_INVALID');
  }
  const tags = run(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}']).split(/\r?\n/);
  if (!tags.includes(tag)) return 'absent';
  if (run(['image', 'inspect', '--format', '{{.Id}}', tag]) !== image) {
    throw new Error('RELEASE_RETIREMENT_TAG_CHANGED');
  }
  const ids = run(['ps', '-aq']).split(/\s+/).filter(Boolean);
  if (ids.length) {
    const images = run(['inspect', '--format', '{{.Image}}', ...ids]).split(/\s+/).filter(Boolean);
    if (images.length !== ids.length) throw new Error('RELEASE_RETIREMENT_CONTAINER_INVENTORY_INVALID');
    if (images.includes(image)) throw new Error('RELEASE_RETIREMENT_CANDIDATE_REFERENCED');
  }
  if (run(['image', 'inspect', '--format', '{{.Id}}', tag]) !== image) {
    throw new Error('RELEASE_RETIREMENT_TAG_CHANGED');
  }
  run(['image', 'rm', tag]);
  if (run(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}']).split(/\r?\n/).includes(tag)) {
    throw new Error('RELEASE_RETIREMENT_TAG_STILL_PRESENT');
  }
  return 'removed';
}

function failedMain(image, file, directory, ops = { usage, cleanupFailedCandidate, writeReceipt }) {
  const receipt = { image, startedAt: new Date().toISOString(), status: 'pending' };
  try {
    receipt.before = ops.usage();
    receipt.action = ops.cleanupFailedCandidate(image, file);
    receipt.status = 'complete';
  } catch (error) {
    receipt.error = /^RELEASE_RETIREMENT_[A-Z_]+$/.test(error.message)
      ? error.message : 'RELEASE_RETIREMENT_UNEXPECTED';
  }
  try { receipt.after = ops.usage(); } catch { receipt.status = 'pending'; receipt.usageAfterError = true; }
  const output = ops.writeReceipt(directory, receipt);
  console.log(`RELEASE_FAILED_CANDIDATE_${receipt.status === 'complete' ? 'CLEANED' : 'PENDING'}; receipt=${output}`);
  return receipt.status === 'complete' ? 0 : 2;
}

function main(oldImage, newImage, directory, ops = { usage, inspectCurrent, containerImages, retireOldImage, writeReceipt, verifyBuilderCleanup }, activationVerified = false, buildReceipt = '') {
  const receipt = {
    oldImage, newImage, startedAt: new Date().toISOString(), status: 'pending',
    cache: 'pending-unscoped-builder',
  };
  try {
    receipt.before = ops.usage();
    receipt.action = decide({
      oldImage, newImage, ...ops.inspectCurrent(), containerImages: ops.containerImages(),
      // This is runtime activation evidence, not a claim that product-level tests passed.
      activationVerified: activationVerified === true,
    });
    if (receipt.action === 'referenced') throw new Error('RELEASE_RETIREMENT_OLD_IMAGE_REFERENCED');
    if (receipt.action === 'retire') {
      receipt.removedTags = ops.retireOldImage(oldImage, newImage);
      receipt.removal = 'succeeded';
    }
    if (ops.verifyBuilderCleanup && ops.verifyBuilderCleanup(buildReceipt, newImage)) {
      receipt.cache = 'dedicated-builder-removed';
      receipt.status = 'complete';
    } else {
      receipt.status = 'image-processed-cache-pending';
    }
  } catch (error) {
    if (Array.isArray(error.removedTags)) receipt.removedTags = error.removedTags;
    receipt.error = /^RELEASE_RETIREMENT_[A-Z_]+$/.test(error.message)
      ? error.message
      : 'RELEASE_RETIREMENT_UNEXPECTED';
  }
  try {
    receipt.after = ops.usage();
  } catch {
    receipt.usageAfterError = 'RELEASE_RETIREMENT_USAGE_UNAVAILABLE';
    receipt.status = 'pending';
  }
  const file = ops.writeReceipt(directory, receipt);
  const complete = receipt.status === 'complete';
  console.log(`${complete ? 'RELEASE_RETIREMENT_COMPLETE' : 'RELEASE_RETIREMENT_PENDING'}; status=${receipt.status}; receipt=${file}`);
  return complete ? 0 : 2;
}

if (require.main === module) {
  try {
    if (process.argv[2] === '--failed-candidate' && process.argv.length === 6) {
      process.exitCode = failedMain(process.argv[3], process.argv[4], process.argv[5]);
    } else {
    if (![6, 8].includes(process.argv.length) || process.argv[5] !== '--activation-verified' ||
        (process.argv.length === 8 && process.argv[6] !== '--build-receipt')) {
      throw new Error('RELEASE_RETIREMENT_ARGUMENTS_INVALID');
    }
    process.exitCode = main(process.argv[2], process.argv[3], process.argv[4], undefined, true, process.argv[7] || '');
    }
  } catch {
    console.error('RELEASE_RETIREMENT_PENDING; receipt_or_inventory_failed');
    process.exitCode = 2;
  }
}

module.exports = { decide, main, failedMain, cleanupFailedCandidate, inspectCurrent, containerImages, retireOldImage, verifyBuilderCleanup };
