'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

for (const file of ['api/server/index.js', 'api/server/experimental.js']) {
  test(`${file}: validated API port without a retired fallback`, () => {
    const declaration = read(file).match(/const port =[^\n]+;\r?\nif \([\s\S]*?\n\}/)?.[0];
    assert.ok(declaration, 'expected port validation in the actual server source');
    const evaluate = (PORT) => vm.runInNewContext(`${declaration}\nport`, { PORT });
    assert.equal(evaluate(undefined), 33080);
    assert.equal(evaluate('0'), 0);
    assert.equal(evaluate('33080'), 33080);
    for (const invalid of ['', 'invalid', '-1', '65536', '1.5']) {
      assert.throws(() => evaluate(invalid), /INVALID_API_PORT/);
    }
  });
}

test('E2E launch configuration requires a separate explicit endpoint', () => {
  const file = 'e2e/setup/env.ts';
  const code = ts.transpileModule(read(file), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const exports = {};
  const env = {};
  vm.runInNewContext(code, {
    exports,
    require,
    URL,
    __dirname: path.join(root, 'e2e/setup'),
    process: { env },
  });
  assert.throws(() => exports.getE2EBaseURL(), /E2E_BASE_URL_REQUIRED/);
  for (const port of [3050, 3080, 3090, 33080, 33090]) {
    env.E2E_BASE_URL = `http://127.0.0.1:${port}`;
    assert.throws(() => exports.getE2EBaseURL(), /E2E_ISOLATED_PORT_REQUIRED/);
  }
  env.E2E_BASE_URL = 'http://127.0.0.1:33180';
  assert.equal(exports.getE2EBaseURL(), env.E2E_BASE_URL);
});

test('public deployment commands delegate to the guarded root wrapper', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  assert.equal(scripts['start:deployed'], 'pwsh -NoProfile -File ./start-leaf-chat.ps1');
  assert.equal(scripts['stop:deployed'], 'pwsh -NoProfile -File ./start-leaf-chat.ps1 -Stop');
  assert.equal(scripts['backend:stop'], scripts['stop:deployed']);
  assert.equal(fs.existsSync(path.join(root, 'config/stop-backend.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'deploy-compose.yml')), false);
  assert.equal(fs.existsSync(path.join(root, 'docker-compose.unified.yaml')), false);
  assert.match(read('start-leaf-chat.ps1'), /scripts\/start-native-runtime\.ps1/);
  assert.match(read('start-leaf-chat.ps1'), /& \$startup @PSBoundParameters/);
  assert.equal(scripts.backend, 'cross-env NODE_ENV=production node api/server/index.js');
  assert.match(read('Dockerfile'), /CMD \["npm", "run", "backend"\]/);
  assert.doesNotMatch(read('docker-compose.yml'), /^  api:/m);
});

test('upstream Compose override example cannot be mistaken for RiverChat startup', () => {
  const example = read('docker-compose.override.yml.example');
  assert.match(example, /retained for reference only/);
  assert.match(example, /Formal RiverChat startup is start-leaf-chat\.ps1/);
  assert.doesNotMatch(
    example,
    /use the 'docker compose build' & 'docker compose up -d' commands as you would normally do/i,
  );
});

test('Voice Engine outage does not block formal RiverChat text startup', () => {
  const runtime = read('infrastructure/runtime/README.md');
  const startup = read('scripts/start-native-runtime.ps1');
  assert.match(runtime, /Voice Engine is a separate, optional service/);
  assert.match(runtime, /continues with the text-chat/);
  assert.match(runtime, /RUNTIME_READY.*does not/);
  assert.match(runtime, /start-leaf-chat\.ps1 -CheckOnly/);
  assert.doesNotMatch(startup, /RUNTIME_VOICE_PROXY_REQUIRES_REVIEW|voice-proxy-reachability/);
  assert.doesNotMatch(startup, /function (?:Start-VoiceProxy|Assert-VoiceProxyReachable)\b/);
});

test('runtime contract tests and ignore-file changes are wired into CI', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  const workflow = read('.github/workflows/static-checks.yml');

  assert.match(scripts['test:runtime:contracts'], /config\/unified-runtime\.spec\.cjs/);
  assert.equal((workflow.match(/^\s+- '\.gitignore'$/gm) ?? []).length, 2);
  assert.match(workflow, /^\s+- 'config\/\*\.cjs'$/m);
  for (const path of ['Dockerfile*', 'start-leaf-chat.ps1']) {
    assert.equal(
      workflow.split(/\r?\n/).filter((line) => line.trim() === `- '${path}'`).length,
      2,
      `${path} must trigger both runtime path filters`,
    );
  }
});

async function evaluateUpdate(args, answer = 'n') {
  const commands = [];
  const deleted = [];
  const messages = [];
  const process = { argv: ['node', 'config/update.js', ...args], exitCode: 0 };
  vm.runInNewContext(read('config/update.js'), {
    process,
    __dirname: path.join(root, 'config'),
    console: Object.fromEntries(
      ['error', 'green', 'purple'].map((name) => [name, (message) => messages.push(message)]),
    ),
    require: (name) => {
      if (name === 'path') return path;
      if (name === 'child_process') return { execSync: (command) => commands.push(command) };
      if (name === './helpers')
        return {
          askQuestion: async () => answer,
          deleteNodeModules: (directory) => deleted.push(directory),
        };
      throw new Error('UNEXPECTED_IMPORT');
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { commands, deleted, messages, exitCode: process.exitCode };
}

test('Docker, single, sudo, reinstall Docker and Docker wizard refuse before git, cleanup or build', async () => {
  for (const args of [['-d'], ['-s'], ['--sudo'], ['-d', '-g'], ['-l', '-d'], []]) {
    const result = await evaluateUpdate(args, 'y');
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.commands, []);
    assert.deepEqual(result.deleted, []);
    assert.match(result.messages.join('\n'), /DOCKER_UPDATE_RETIRED/);
    assert.match(result.messages.join('\n'), /update-runtime-image\.ps1/);
  }
});

test('local reinstall retains npm and Bun build flow without any Docker action', async () => {
  for (const bun of [false, true]) {
    const result = await evaluateUpdate(['-l', '-g', ...(bun ? ['-b'] : [])]);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.commands, [
      'npm cache clean --force',
      'npm ci',
      bun ? 'bun b:client' : 'npm run frontend',
    ]);
    assert.equal(result.deleted.length, 7);
    assert.match(result.messages.join('\n'), /Formal startup: npm run start:deployed/);
  }
  const wizard = await evaluateUpdate([], 'n');
  assert.equal(wizard.exitCode, 0);
  assert.deepEqual(wizard.commands.slice(0, 3), [
    'git fetch origin',
    'git checkout main',
    'git pull origin main',
  ]);
});

test('retired subdirectory helper contains no proxy, environment backup, nginx start or stop logic', () => {
  const script = read('config/test-subdirectory-setup.sh');
  assert.match(script, /SUBDIRECTORY_TEST_RETIRED/);
  assert.match(script, /^exit 1$/m);
  assert.doesNotMatch(script, /3080|proxy_pass|ENV_FILE|\bnginx\b|\b(?:cp|rm|kill)\b/);
  assert.doesNotMatch(
    read('config/update.js'),
    /docker compose|single-compose|image prune|docker rmi/,
  );
  assert.doesNotMatch(read('CLAUDE.md'), /localhost:3080|localhost:3090/);
});

test('legacy deployed updates fail before any external action', () => {
  for (const args of [[], ['--rebase']]) {
    const messages = [];
    const process = { argv: ['node', 'config/deployed-update.js', ...args], exitCode: 0 };
    vm.runInNewContext(read('config/deployed-update.js'), {
      process,
      console: { error: (message) => messages.push(message) },
      require: () => {
        throw new Error('EXTERNAL_ACTION_NOT_ALLOWED');
      },
    });
    assert.equal(process.exitCode, 1);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /DEPLOYED_UPDATE_RETIRED/);
    assert.match(messages[0], /update-runtime-image\.ps1/);
    assert.match(messages[0], /npm run start:deployed/);
  }
});
