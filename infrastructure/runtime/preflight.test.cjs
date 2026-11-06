const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  assertFormalDirectory,
  assertRegularFile,
  is32ByteBase64Url,
  validateConfiguration,
  runPreflight,
} = require('./preflight.cjs');
const { join, resolve, win32 } = require('node:path');

test('missing private files fail without creating or revealing configuration', () => {
  assert.deepEqual(runPreflight(join(__dirname, 'absent-test-directory')), [
    'PRIVATE_CONFIGURATION_UNAVAILABLE',
  ]);
});
test('empty required inputs and mutable images cannot pass', () => {
  const errors = validateConfiguration({ RIVERCHAT_IMAGE: 'latest' }, {});
  assert.ok(errors.includes('IMAGE_NOT_IMMUTABLE_RIVERCHAT_IMAGE'));
  assert.ok(errors.includes('API_MISSING_OR_INVALID_JWT_SECRET'));
  assert.ok(errors.includes('LEAF_DATABASE_SERVICE_OR_IDENTITY_MISMATCH'));
});
test('unrelated database and old preload are rejected without leaking their values', () => {
  const errors = validateConfiguration(
    { LEAF_DATABASE_URL: 'postgresql://user:private-password@foreign-host/foreign-db' },
    { NODE_OPTIONS: '-r historical-resolver', JWT_SECRET: 'private-token' },
  );
  assert.ok(errors.includes('LEAF_DATABASE_SERVICE_OR_IDENTITY_MISMATCH'));
  assert.ok(errors.includes('TEMPORARY_PRELOAD_CONFIGURATION_PRESENT'));
  assert.doesNotMatch(JSON.stringify(errors), /private-password|private-token|foreign-host/);
});
test('temporary storage and invalid session keys fail closed', () => {
  const errors = validateConfiguration(
    { RIVERCHAT_DATA_ROOT: join(__dirname, '.codex-temp', 'data') },
    {},
  );
  assert.ok(errors.includes('STORAGE_NOT_FORMAL_RIVERCHAT_DATA_ROOT'));
  assert.ok(errors.includes('LEAF_SESSION_KEY_INVALID'));
});

test('Email keys use separate protected sources and require distinct canonical 32-byte base64url values', () => {
  const credentialKey = Buffer.alloc(32, 7).toString('base64url');
  const bridgeKey = Buffer.alloc(32, 9).toString('base64url');
  assert.equal(is32ByteBase64Url(credentialKey), true);
  assert.equal(is32ByteBase64Url(bridgeKey), true);
  assert.equal(is32ByteBase64Url('invalid-test-secret'), false);

  const valid = validateConfiguration(
    { LEAF_EMAIL_SIGNIN_BRIDGE_KEY: bridgeKey },
    { LEAF_EMAIL_CREDENTIAL_KEY: credentialKey },
  );
  assert.ok(!valid.includes('EMAIL_CREDENTIAL_KEY_INVALID'));
  assert.ok(!valid.includes('EMAIL_SIGNIN_BRIDGE_KEY_INVALID'));
  assert.ok(!valid.includes('EMAIL_KEYS_MUST_BE_DISTINCT'));

  const reused = validateConfiguration(
    { LEAF_EMAIL_SIGNIN_BRIDGE_KEY: credentialKey },
    { LEAF_EMAIL_CREDENTIAL_KEY: credentialKey },
  );
  assert.ok(reused.includes('EMAIL_KEYS_MUST_BE_DISTINCT'));
  const invalid = validateConfiguration(
    { LEAF_EMAIL_SIGNIN_BRIDGE_KEY: 'bridge-secret-for-test' },
    { LEAF_EMAIL_CREDENTIAL_KEY: 'credential-secret-for-test' },
  );
  assert.ok(invalid.includes('EMAIL_CREDENTIAL_KEY_INVALID'));
  assert.ok(invalid.includes('EMAIL_SIGNIN_BRIDGE_KEY_INVALID'));
  assert.doesNotMatch(JSON.stringify(invalid), /bridge-secret-for-test|credential-secret-for-test/);
});
test('storage preflight requires every bind root to match its formal repository path', () => {
  const wrong = validateConfiguration(
    {
      RIVERCHAT_DATA_ROOT: join(__dirname, 'other-data'),
      RIVERCHAT_UPLOAD_ROOT: join(__dirname, 'other-uploads'),
      RIVERCHAT_IMAGE_ROOT: join(__dirname, 'other-images'),
      RIVERCHAT_SKILL_ROOT: join(__dirname, 'other-skills'),
      RIVERCHAT_LOG_ROOT: join(__dirname, 'other-logs'),
    },
    {},
  );
  assert.ok(wrong.includes('STORAGE_ROOT_MISMATCH_RIVERCHAT_DATA_ROOT'));
  assert.ok(wrong.includes('STORAGE_ROOT_MISMATCH_RIVERCHAT_UPLOAD_ROOT'));
  assert.ok(wrong.includes('STORAGE_ROOT_MISMATCH_RIVERCHAT_IMAGE_ROOT'));
  assert.ok(wrong.includes('STORAGE_ROOT_MISMATCH_RIVERCHAT_SKILL_ROOT'));
  assert.ok(wrong.includes('STORAGE_ROOT_MISMATCH_RIVERCHAT_LOG_ROOT'));

  const correct = validateConfiguration(
    {
      RIVERCHAT_DATA_ROOT: resolve(__dirname, '../../data/runtime'),
      RIVERCHAT_UPLOAD_ROOT: resolve(__dirname, '../../uploads'),
      RIVERCHAT_IMAGE_ROOT: resolve(__dirname, '../../images'),
      RIVERCHAT_SKILL_ROOT: resolve(__dirname, '../../skill'),
      RIVERCHAT_LOG_ROOT: resolve(__dirname, '../../logs'),
    },
    {},
  );
  for (const name of [
    'RIVERCHAT_DATA_ROOT',
    'RIVERCHAT_UPLOAD_ROOT',
    'RIVERCHAT_IMAGE_ROOT',
    'RIVERCHAT_SKILL_ROOT',
    'RIVERCHAT_LOG_ROOT',
  ])
    assert.ok(!correct.includes(`STORAGE_ROOT_MISMATCH_${name}`));
});

test('storage preflight rejects paths outside the repository, including Windows volume and UNC roots', () => {
  const outside = resolve(__dirname, '../../../');
  assert.throws(() => assertFormalDirectory(outside), /STORAGE_PATH_OUTSIDE_REPOSITORY/);

  if (process.platform === 'win32') {
    const currentDrive = win32.parse(resolve(__dirname)).root.slice(0, 2).toLowerCase();
    const otherDrive = currentDrive === 'c:' ? 'z:' : 'c:';
    assert.throws(
      () => assertFormalDirectory(`${otherDrive}\\outside`),
      /STORAGE_PATH_OUTSIDE_REPOSITORY/,
    );
    assert.throws(
      () => assertFormalDirectory('\\\\server\\share\\outside'),
      /STORAGE_PATH_OUTSIDE_REPOSITORY/,
    );
  }
});

test('storage preflight rejects a symbolic directory before checking its target', () => {
  const { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } = require('node:fs');
  const temporaryRoot = mkdtempSync(join(__dirname, '.preflight-path-test-'));
  const realDirectory = join(temporaryRoot, 'real');
  const linkedDirectory = join(temporaryRoot, 'linked');
  const realChildDirectory = join(realDirectory, 'child');
  const linkedChildDirectory = join(linkedDirectory, 'child');
  try {
    mkdirSync(realChildDirectory, { recursive: true });
    symlinkSync(realDirectory, linkedDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    assert.ok(lstatSync(linkedDirectory).isSymbolicLink());
    assert.throws(
      () => assertFormalDirectory(linkedDirectory),
      /STORAGE_PATH_REPARSE_OR_NOT_DIRECTORY/,
    );
    assert.throws(
      () => assertFormalDirectory(linkedChildDirectory),
      /STORAGE_PATH_REPARSE_OR_NOT_DIRECTORY/,
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('private configuration, WACLI and Voice CA leaf symlinks are rejected', (t) => {
  const {
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
  } = require('node:fs');
  const { tmpdir } = require('node:os');
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'riverchat-runtime-file-path-'));
  const names = ['release.env', 'api.env', 'librechat.yaml', 'wacli', 'voice-ca.crt'];
  try {
    for (const name of names) {
      const target = join(temporaryRoot, `${name}.target`);
      const linked = join(temporaryRoot, name);
      writeFileSync(target, 'test-only');
      try {
        symlinkSync(target, linked, 'file');
      } catch (error) {
        if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) {
          t.skip('This Windows host does not permit creating file symlinks.');
          return;
        }
        throw error;
      }
      assert.throws(() => assertRegularFile(linked), /RUNTIME_FILE_REPARSE_OR_NOT_REGULAR/);
      if (name !== 'voice-ca.crt') {
        const { mkdirSync } = require('node:fs');
        const privateDirectory = join(temporaryRoot, `private-${name}`);
        mkdirSync(privateDirectory);
        for (const privateName of ['release.env', 'api.env', 'librechat.yaml', 'wacli']) {
          const filePath = join(privateDirectory, privateName);
          if (privateName === name) symlinkSync(target, filePath, 'file');
          else writeFileSync(filePath, 'test-only');
        }
        assert.deepEqual(runPreflight(privateDirectory), ['PRIVATE_CONFIGURATION_UNAVAILABLE']);
      }
      rmSync(linked);
    }
    assert.equal(readFileSync(join(temporaryRoot, 'voice-ca.crt.target'), 'utf8'), 'test-only');
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('runtime file validation rejects a file reached through a linked parent directory', (t) => {
  const {
    mkdirSync,
    mkdtempSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
  } = require('node:fs');
  const temporaryRoot = mkdtempSync(join(__dirname, '.riverchat-runtime-parent-path-'));
  const targetDirectory = join(temporaryRoot, 'target');
  const linkedDirectory = join(temporaryRoot, 'linked');
  const regularFile = join(targetDirectory, 'release.env');
  const fileThroughLink = join(linkedDirectory, 'release.env');
  try {
    mkdirSync(targetDirectory);
    writeFileSync(regularFile, 'test-only');
    assert.doesNotThrow(() => assertRegularFile(regularFile));
    try {
      symlinkSync(
        targetDirectory,
        linkedDirectory,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch (error) {
      if (
        process.platform === 'win32' &&
        ['EACCES', 'EINVAL', 'ENOTSUP', 'EPERM'].includes(error.code)
      ) {
        t.skip(`Windows directory junction creation is unavailable (${error.code}).`);
        return;
      }
      throw error;
    }
    assert.ok(statSync(linkedDirectory).isDirectory());
    assert.throws(
      () => assertRegularFile(fileThroughLink),
      /RUNTIME_FILE_REPARSE_OR_NOT_REGULAR/,
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('runtime file validation rejects a linked parent component in a platform-neutral unit case', (t) => {
  const fs = require('node:fs');
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = fs;
  const temporaryRoot = mkdtempSync(join(__dirname, '.riverchat-runtime-parent-unit-'));
  const parentDirectory = join(temporaryRoot, 'parent');
  const fileThroughParent = join(parentDirectory, 'release.env');
  try {
    mkdirSync(parentDirectory);
    writeFileSync(fileThroughParent, 'test-only');
    const originalLstatSync = fs.lstatSync;
    t.mock.method(fs, 'lstatSync', (path, ...args) => {
      if (resolve(path) === resolve(parentDirectory))
        return { isSymbolicLink: () => true };
      return originalLstatSync(path, ...args);
    });
    assert.throws(
      () => assertRegularFile(fileThroughParent),
      /RUNTIME_FILE_REPARSE_OR_NOT_REGULAR/,
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('HTTPS origin must agree with secure cookie configuration', () => {
  assert.ok(
    validateConfiguration(
      {
        RIVERCHAT_PUBLIC_ORIGIN: 'https://chat.example.com',
        ADMIN_PANEL_SESSION_COOKIE_SECURE: 'false',
      },
      {},
    ).includes('ADMIN_COOKIE_ORIGIN_MISMATCH'),
  );
});

test('administration callback rejects a different host or the chat origin', () => {
  for (const admin of [
    'http://foreign.example:3050',
    'http://127.0.0.1:33090',
    'http://127.0.0.1:3051',
  ]) {
    assert.ok(
      validateConfiguration(
        { RIVERCHAT_PUBLIC_ORIGIN: 'http://127.0.0.1:33090', RIVERCHAT_ADMIN_ORIGIN: admin },
        {},
      ).includes('ADMIN_ORIGIN_INVALID'),
    );
  }
});

test('browser origins must use the formally bound local ports', () => {
  const errors = validateConfiguration(
    {
      RIVERCHAT_PUBLIC_ORIGIN: 'http://127.0.0.1:33080',
      RIVERCHAT_ADMIN_ORIGIN: 'http://127.0.0.1:3051',
    },
    {},
  );
  assert.ok(errors.includes('PUBLIC_ORIGIN_INVALID'));
  assert.ok(errors.includes('ADMIN_ORIGIN_INVALID'));
});

test('malformed credential values cannot pass and are not disclosed', () => {
  const errors = validateConfiguration(
    {},
    {
      CREDS_KEY: 'not-a-key',
      CREDS_IV: 'private-invalid-iv',
      JWT_SECRET: 'short',
      JWT_REFRESH_SECRET: 'short',
    },
  );
  for (const name of ['CREDS_KEY', 'CREDS_IV', 'JWT_SECRET', 'JWT_REFRESH_SECRET'])
    assert.ok(errors.includes(`CREDENTIAL_FORMAT_INVALID_${name}`));
  assert.doesNotMatch(JSON.stringify(errors), /private-invalid-iv|not-a-key/);
});

test('published HTTP Access MCP is accepted without weakening other service URLs', () => {
  const errors = validateConfiguration(
    {},
    {
      LEAF_ACCESS_MCP_URL: 'http://18.140.20.20/api/mcp',
      LEAF_LOGIN_API_BASE: 'http://login.example.test',
      LEAF_WORK_MCP_URL: 'http://work.example.test',
    },
  );
  assert.ok(!errors.includes('OFFICIAL_SERVICE_URL_INVALID_LEAF_ACCESS_MCP_URL'));
  for (const name of ['LEAF_LOGIN_API_BASE', 'LEAF_WORK_MCP_URL'])
    assert.ok(errors.includes(`OFFICIAL_SERVICE_URL_INVALID_${name}`));
});

test('Access MCP rejects credentials, query strings, fragments and incorrect paths', () => {
  for (const endpoint of [
    'http://user:secret@access.example.test/api/mcp',
    'http://access.example.test/api/mcp?token=secret',
    'http://access.example.test/api/mcp#fragment',
    'http://access.example.test/other',
    'ftp://access.example.test/api/mcp',
  ]) {
    const errors = validateConfiguration({}, { LEAF_ACCESS_MCP_URL: endpoint });
    assert.ok(errors.includes('OFFICIAL_SERVICE_URL_INVALID_LEAF_ACCESS_MCP_URL'));
    assert.doesNotMatch(JSON.stringify(errors), /secret|access.example/);
  }
});

test('voice configuration is managed in the admin page, not the legacy environment', () => {
  const disabled = validateConfiguration({}, { VOICE_ENGINE_ENABLED: 'false' });
  assert.ok(!disabled.includes('VOICE_LEGACY_ENV_CONFIGURATION_UNSUPPORTED'));
  const enabled = validateConfiguration({}, { VOICE_ENGINE_ENABLED: 'true' });
  assert.ok(enabled.includes('VOICE_LEGACY_ENV_CONFIGURATION_UNSUPPORTED'));
});

test('legacy voice secrets in api.env are rejected without disclosing them', () => {
  const errors = validateConfiguration({}, { VOICE_ENGINE_SERVICE_KEY: 'private-test-value' });
  assert.ok(errors.includes('VOICE_LEGACY_ENV_CONFIGURATION_UNSUPPORTED'));
  assert.doesNotMatch(JSON.stringify(errors), /private-test-value/);
});
