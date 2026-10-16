const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateConfiguration, runPreflight } = require('./preflight.cjs');
const { join } = require('node:path');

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
  for (const admin of ['http://foreign.example:3050', 'http://127.0.0.1:33090']) {
    assert.ok(
      validateConfiguration(
        { RIVERCHAT_PUBLIC_ORIGIN: 'http://127.0.0.1:33090', RIVERCHAT_ADMIN_ORIGIN: admin },
        {},
      ).includes('ADMIN_ORIGIN_INVALID'),
    );
  }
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
