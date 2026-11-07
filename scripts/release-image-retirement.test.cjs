const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decide, main, inspectCurrent, containerImages, retireOldImage, verifyBuilderCleanup } = require('./release-image-retirement.cjs');

const oldImage = 'sha256:' + 'a'.repeat(64);
const newImage = 'sha256:' + 'b'.repeat(64);
const ready = { oldImage, newImage, activeImage: newImage, health: 'healthy', containerImages: [newImage], activationVerified: true };

test('container inspection requests only identity, image and health fields', () => {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    if (args[0] === 'ps') return 'container1\ncontainer2';
    if (args.at(-1) === 'riverchat-api-1') return `/riverchat-api-1 ${newImage} healthy`;
    return `${newImage}\n${oldImage}`;
  };
  assert.deepEqual(inspectCurrent(run), { activeImage: newImage, health: 'healthy' });
  assert.deepEqual(containerImages(run), [newImage, oldImage]);
  for (const call of calls.filter((args) => args[0] === 'inspect')) {
    assert.ok(call.includes('--format'));
    assert.ok(!call.join(' ').includes('.Config'));
  }
});

test('rechecks each tag and removes multiple exact tags without force', () => {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    if (args.includes('{{json .RepoTags}}')) return JSON.stringify(['riverchat:old1', 'riverchat:old2']);
    if (args.includes('{{.Id}}')) return oldImage;
    return '';
  };
  const current = () => ({ activeImage: newImage, health: 'healthy' });
  const inventory = () => [newImage];
  assert.deepEqual(retireOldImage(oldImage, newImage, run, current, inventory), ['riverchat:old1', 'riverchat:old2']);
  assert.deepEqual(calls.filter((args) => args[1] === 'rm'), [
    ['image', 'rm', 'riverchat:old1'], ['image', 'rm', 'riverchat:old2'],
  ]);
});

test('stops before the next tag if another container starts using the old image', () => {
  const calls = [];
  let count = 0;
  const run = (args) => {
    calls.push(args);
    if (args.includes('{{json .RepoTags}}')) return JSON.stringify(['riverchat:old1', 'riverchat:old2']);
    if (args.includes('{{.Id}}')) return oldImage;
    return '';
  };
  const current = () => ({ activeImage: newImage, health: 'healthy' });
  const inventory = () => (++count === 1 ? [newImage] : [newImage, oldImage]);
  assert.throws(
    () => retireOldImage(oldImage, newImage, run, current, inventory),
    (error) => error.message === 'RELEASE_RETIREMENT_OLD_IMAGE_REFERENCED' && error.removedTags[0] === 'riverchat:old1',
  );
  assert.equal(calls.filter((args) => args[1] === 'rm').length, 1);
});

test('retires only a superseded image with a verified active replacement and no container reference', () => {
  assert.equal(decide(ready), 'retire');
  assert.equal(decide({ ...ready, containerImages: [newImage, oldImage] }), 'referenced');
  assert.equal(decide({ ...ready, oldImage: newImage }), 'unchanged');
});

test('fails closed on unhealthy, changed, or unverifiable activation or inventory', () => {
  assert.throws(() => decide({ ...ready, health: 'starting' }), /ACTIVATION_NOT_VERIFIED/);
  assert.throws(() => decide({ ...ready, activeImage: oldImage }), /ACTIVATION_NOT_VERIFIED/);
  assert.throws(() => decide({ ...ready, activationVerified: false }), /ACTIVATION_EVIDENCE_MISSING/);
  assert.throws(() => decide({ ...ready, containerImages: null }), /CONTAINER_INVENTORY_INVALID/);
  assert.throws(() => decide({ ...ready, containerImages: ['missing'] }), /CONTAINER_INVENTORY_INVALID/);
  assert.throws(() => decide({ ...ready, oldImage: 'old:tag' }), /IMAGE_ID_INVALID/);
});

test('records exact non-forced image removal and leaves unscoped cache visibly pending', () => {
  const calls = [];
  let receipt;
  const ops = {
    activationVerified: true,
    usage: () => [{ Type: 'Images', Size: '1GB' }],
    inspectCurrent: () => ({ activeImage: newImage, health: 'healthy' }),
    containerImages: () => [newImage],
    retireOldImage: (...args) => { calls.push(args); return ['old:tag']; },
    writeReceipt: (_directory, value) => { receipt = value; return 'receipt.json'; },
  };
  assert.equal(main(oldImage, newImage, 'unused', ops, true), 2);
  assert.deepEqual(calls, [[oldImage, newImage]]);
  assert.deepEqual(receipt.removedTags, ['old:tag']);
  assert.equal(receipt.status, 'image-processed-cache-pending');
  assert.equal(receipt.removal, 'succeeded');
  assert.equal(receipt.cache, 'pending-unscoped-builder');
  assert.ok(receipt.before && receipt.after);
});

test('reports unavailable post-cleanup usage without concealing an already removed image', () => {
  let receipt;
  let count = 0;
  const ops = {
    activationVerified: true,
    usage: () => { if (++count === 2) throw new Error('unavailable'); return []; },
    inspectCurrent: () => ({ activeImage: newImage, health: 'healthy' }),
    containerImages: () => [newImage],
    retireOldImage: () => [],
    writeReceipt: (_directory, value) => { receipt = value; return 'receipt.json'; },
  };
  assert.equal(main(oldImage, newImage, 'unused', ops, true), 2);
  assert.equal(receipt.status, 'pending');
  assert.equal(receipt.removal, 'succeeded');
  assert.equal(receipt.usageAfterError, 'RELEASE_RETIREMENT_USAGE_UNAVAILABLE');
});

test('never removes an image if still referenced or activation verification fails', () => {
  for (const [health, images] of [['healthy', [newImage, oldImage]], ['starting', [newImage]]]) {
    const calls = [];
    let receipt;
    const ops = {
      activationVerified: true,
      usage: () => [],
      inspectCurrent: () => ({ activeImage: newImage, health }),
      containerImages: () => images,
      retireOldImage: (...args) => { calls.push(args); return ['old:tag']; },
      writeReceipt: (_directory, value) => { receipt = value; return 'receipt.json'; },
    };
    assert.equal(main(oldImage, newImage, 'unused', ops, true), 2);
    assert.deepEqual(calls, []);
    assert.equal(receipt.status, 'pending');
    assert.match(receipt.error, /REFERENCED|ACTIVATION_NOT_VERIFIED/);
  }
});

test('does not retire based on health alone without runtime activation evidence', () => {
  const calls = [];
  let receipt;
  const ops = {
    usage: () => [],
    inspectCurrent: () => ({ activeImage: newImage, health: 'healthy' }),
    containerImages: () => [newImage],
    retireOldImage: (...args) => { calls.push(args); return ['old:tag']; },
    writeReceipt: (_directory, value) => { receipt = value; return 'receipt.json'; },
  };
  assert.equal(main(oldImage, newImage, 'unused', ops, false), 2);
  assert.deepEqual(calls, []);
  assert.equal(receipt.error, 'RELEASE_RETIREMENT_ACTIVATION_EVIDENCE_MISSING');
});

test('reports a Docker removal failure and does not claim cleanup completion', () => {
  let receipt;
  const ops = {
    activationVerified: true,
    usage: () => [],
    inspectCurrent: () => ({ activeImage: newImage, health: 'healthy' }),
    containerImages: () => [newImage],
    retireOldImage: () => { throw new Error('RELEASE_RETIREMENT_DOCKER_FAILED'); },
    writeReceipt: (_directory, value) => { receipt = value; return 'receipt.json'; },
  };
  assert.equal(main(oldImage, newImage, 'unused', ops, true), 2);
  assert.equal(receipt.status, 'pending');
  assert.equal(receipt.error, 'RELEASE_RETIREMENT_DOCKER_FAILED');
});

test('reaches complete only after scoped builder cleanup is verified', () => {
  let receipt;
  const ops = {
    usage: () => [],
    inspectCurrent: () => ({ activeImage: newImage, health: 'healthy' }),
    containerImages: () => [newImage],
    retireOldImage: () => ['riverchat:old'],
    verifyBuilderCleanup: (file, image) => file === 'build-receipt.json' && image === newImage,
    writeReceipt: (_directory, value) => { receipt = value; return 'receipt.json'; },
  };
  assert.equal(main(oldImage, newImage, 'unused', ops, true, 'build-receipt.json'), 0);
  assert.equal(receipt.status, 'complete');
  assert.equal(receipt.cache, 'dedicated-builder-removed');
});

test('build receipt must match image and its dedicated builder must no longer exist', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const file = path.join(os.tmpdir(), `riverchat-build-receipt-test-${crypto.randomUUID()}.json`);
  const builderName = 'riverchat-release-' + 'f'.repeat(32);
  try {
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, status: 'built', imageId: newImage,
      cacheCleanup: 'removed', tempExportCleanup: 'removed', builderName }), { flag: 'wx' });
    assert.equal(verifyBuilderCleanup(file, newImage, () => 'default\ndesktop-linux*'), true);
    assert.throws(() => verifyBuilderCleanup(file, oldImage, () => ''), /BUILD_RECEIPT_INVALID/);
    assert.throws(() => verifyBuilderCleanup(file, newImage, () => builderName), /BUILDER_STILL_PRESENT/);
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, status: 'built', imageId: newImage,
      cacheCleanup: 'removed', tempExportCleanup: 'failed', builderName }));
    assert.throws(() => verifyBuilderCleanup(file, newImage, () => ''), /BUILD_RECEIPT_INVALID/);
  } finally {
    fs.unlinkSync(file);
  }
});

test('failed candidate cleans only its own tag when unreferenced', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { cleanupFailedCandidate } = require('./release-image-retirement.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-candidate-test-'));
  const file = path.join(dir, 'receipt.json');
  const builderName = 'riverchat-release-' + 'f'.repeat(32);
  const candidateTag = 'riverchat-release-' + 'a'.repeat(32) + ':candidate';
  try {
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, status: 'built', imageId: newImage,
      cacheCleanup: 'removed', tempExportCleanup: 'removed', builderName, candidateTag }));
    for (const referenced of [true, false]) {
      let present = true;
      const removed = [];
      const run = (args) => {
        if (args[0] === 'buildx') return 'desktop-linux';
        if (args[0] === 'ps') return referenced ? 'c1' : '';
        if (args[0] === 'inspect') return newImage;
        if (args[0] === 'image' && args[1] === 'ls') return present ? candidateTag : '';
        if (args[0] === 'image' && args[1] === 'inspect') return newImage;
        if (args[0] === 'image' && args[1] === 'rm') { removed.push(args[2]); present = false; return ''; }
        throw new Error('unexpected call');
      };
      if (referenced) {
        assert.throws(() => cleanupFailedCandidate(newImage, file, run), /CANDIDATE_REFERENCED/);
        assert.deepEqual(removed, []);
      } else {
        assert.equal(cleanupFailedCandidate(newImage, file, run), 'removed');
        assert.deepEqual(removed, [candidateTag]);
      }
    }
  } finally {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
