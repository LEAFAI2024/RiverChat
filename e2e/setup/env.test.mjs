import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const setupDir = path.dirname(fileURLToPath(import.meta.url));
const recordScript = path.join(setupDir, 'record.js');
const require = createRequire(import.meta.url);
const { validatePlaywrightArgs } = require('./playwright.js');
const { prepareRecording, waitForServerReady, writeRuntimeMockConfig } = require('./record.js');
const originalBaseURL = process.env.E2E_BASE_URL;

// env.ts is normally transpiled by Playwright; Node's test runner strips its types here.
globalThis.__dirname = setupDir;
const { getE2EBaseURL } = await import('./env.ts');

after(() => {
  if (originalBaseURL === undefined) {
    delete process.env.E2E_BASE_URL;
  } else {
    process.env.E2E_BASE_URL = originalBaseURL;
  }
  delete globalThis.__dirname;
});

function recordHelp(baseURL, targetURL) {
  const args = [recordScript, '--help'];
  if (targetURL) {
    args.push(`--url=${targetURL}`);
  } else if (baseURL) {
    args.push(`--url=${new URL('c/new', baseURL).toString()}`);
  }
  const env = { ...process.env };
  if (baseURL === undefined) {
    delete env.E2E_BASE_URL;
  } else {
    env.E2E_BASE_URL = baseURL;
  }
  return spawnSync(process.execPath, args, {
    encoding: 'utf8',
    env,
  });
}

test('record help does not require a configured endpoint', () => {
  const record = recordHelp();
  assert.equal(record.status, 0, record.stderr);
  assert.match(record.stdout, /Usage: node e2e\/setup\/record\.js/);
});

test('isolated config accepts documented loopback endpoints', () => {
  for (const baseURL of ['http://localhost:3333', 'http://127.0.0.1:3334', 'http://[::1]:3333']) {
    process.env.E2E_BASE_URL = baseURL;
    assert.equal(getE2EBaseURL(), baseURL);

    const record = recordHelp(baseURL);
    assert.equal(record.status, 0, record.stderr);
    assert.match(record.stdout, /Usage: node e2e\/setup\/record\.js/);
  }
});

test('isolated config rejects public hosts regardless of port', () => {
  for (const baseURL of [
    'https://production.example.com',
    'http://production.example.com',
    'https://production.example.com:3333',
  ]) {
    process.env.E2E_BASE_URL = baseURL;
    assert.throws(() => getE2EBaseURL(), /E2E_ISOLATED_HOST_REQUIRED/);

    const record = recordHelp(baseURL);
    assert.notEqual(record.status, 0);
    assert.match(record.stderr, /E2E_ISOLATED_HOST_REQUIRED/);
  }
});

test('recording refuses a target outside its isolated endpoint', () => {
  for (const targetURL of [
    'https://production.example.com',
    'http://production.example.com:3333',
    'http://localhost:3334/c/new',
  ]) {
    const record = recordHelp('http://localhost:3333', targetURL);
    assert.notEqual(record.status, 0);
    assert.match(record.stderr, /E2E_(ISOLATED_HOST_REQUIRED|TARGET_ORIGIN_MISMATCH)/);
  }

  const localTarget = recordHelp('http://localhost:3333', 'http://localhost:3333/c/new');
  assert.equal(localTarget.status, 0, localTarget.stderr);
});

test('codegen accepts only targets on its configured isolated origin', () => {
  assert.doesNotThrow(() =>
    validatePlaywrightArgs(
      ['codegen', '--proxy-server', 'http://proxy.example:8080', 'http://localhost:3333/c/new'],
      'http://localhost:3333',
    ),
  );
  assert.throws(
    () =>
      validatePlaywrightArgs(['codegen', 'http://127.0.0.1:33090/login'], 'http://127.0.0.1:3333'),
    /E2E_ISOLATED_PORT_REQUIRED/,
  );
  assert.doesNotThrow(() =>
    validatePlaywrightArgs(
      ['codegen', 'http://localhost:3333/c/new', '--proxy-server=http://proxy.example:8080'],
      'http://localhost:3333',
    ),
  );
  assert.throws(
    () =>
      validatePlaywrightArgs(
        ['codegen', 'https://production.example.com/login'],
        'http://localhost:3333',
      ),
    /E2E_ISOLATED_HOST_REQUIRED/,
  );
  assert.throws(
    () =>
      validatePlaywrightArgs(['codegen', 'http://localhost:3334/login'], 'http://localhost:3333'),
    /E2E_TARGET_ORIGIN_MISMATCH/,
  );
});

test('recording refuses to reuse an already responding endpoint', async (t) => {
  const server = createServer((_request, response) => {
    response.writeHead(200);
    response.end('responding');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  await assert.rejects(
    prepareRecording('mock', `http://127.0.0.1:${address.port}`, () => {
      assert.fail('mock config must not be written when the target port is occupied');
    }),
    /E2E_EXISTING_SERVER_NOT_VERIFIED/,
  );
});

test('mock config writer refuses to overwrite an existing config', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'librechat-e2e-config-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const configPath = path.join(tempDir, 'librechat.e2e.yaml');
  const existingConfig = 'operator-owned config';
  fs.writeFileSync(configPath, existingConfig);

  assert.throws(() => writeRuntimeMockConfig(configPath), /E2E_MOCK_CONFIG_ALREADY_EXISTS/);
  assert.equal(fs.readFileSync(configPath, 'utf8'), existingConfig);
});

test('recording waits for its child process to report the expected listening address', async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 20)'], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  await assert.rejects(
    waitForServerReady(child, { HOST: '127.0.0.1', PORT: '3333' }, 1000),
    /E2E_SERVER_PROCESS_EXITED_BEFORE_LISTEN/,
  );
});

test('isolated config rejects standard web and deployed service ports', () => {
  for (const baseURL of [
    'http://localhost',
    'https://localhost',
    'http://localhost:3050',
    'http://localhost:3080',
    'http://localhost:3090',
    'http://localhost:3210',
    'http://localhost:33080',
    'http://localhost:33090',
  ]) {
    process.env.E2E_BASE_URL = baseURL;
    assert.throws(() => getE2EBaseURL(), /E2E_ISOLATED_PORT_REQUIRED/);

    const record = recordHelp(baseURL);
    assert.notEqual(record.status, 0);
    assert.match(record.stderr, /E2E_ISOLATED_PORT_REQUIRED/);
  }
});
