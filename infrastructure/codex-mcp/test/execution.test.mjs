import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Codex } from '@openai/codex-sdk';
import { CodexMcpError, createExecutionService } from '../execution.mjs';

async function withService(run, options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'riverchat-codex-mcp-'));
  const service = createExecutionService({
    dataDirectory: path.join(root, 'data'),
    apiKey: 'synthetic-test-key',
    artifactBaseUrl: 'https://codex.example.test',
    artifactSigningKey: 'x'.repeat(48),
    ...options,
  });
  try {
    await run(service, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function createFakeCodex(runTask) {
  return ({ apiKey }) => {
    assert.equal(apiKey, 'synthetic-test-key');
    return {
      startThread(options) {
        assert.equal(options.sandboxMode, 'workspace-write');
        assert.equal(options.networkAccessEnabled, false);
        assert.equal(options.approvalPolicy, 'never');
        assert.equal(options.skipGitRepoCheck, true);
        assert.equal(options.model, 'gpt-6-luna');
        return { run: (prompt, turnOptions) => runTask({ options, prompt, turnOptions }) };
      },
    };
  };
}

test('isolates task workspaces by authenticated user and records token/time audit without task contents', async () => {
  let observedPrompt;
  const codexFactory = createFakeCodex(async ({ options, prompt }) => {
    observedPrompt = prompt;
    assert.match(prompt, /only the supplied input files/);
    const inputFiles = await Promise.all(
      ['income.csv', 'ledger.csv', 'bank.csv'].map((name) =>
        readFile(path.join(options.workingDirectory, 'input', name), 'utf8'),
      ),
    );
    assert.deepEqual(inputFiles, [
      'period,total\n2025,100\n',
      'period,total\n2025,95\n',
      'period,total\n2025,100\n',
    ]);
    const outputRoot = path.join(options.workingDirectory, 'output');
    await mkdir(outputRoot, { recursive: true });
    await writeFile(
      path.join(outputRoot, 'analysis.csv'),
      'period,source,total,difference\n2025,income,100,0\n2025,ledger,95,5\n2025,bank,100,0\n',
    );
    return {
      finalResponse: 'Three supplied reports are compared. Ledger has a synthetic variance of 5.',
      usage: { input_tokens: 41, cached_input_tokens: 3, output_tokens: 17 },
    };
  });
  await withService(
    async (service, root) => {
      const startedAt = Date.now();
      const result = await service.execute({
        userId: 'admin-user-a',
        task: 'Compare the supplied synthetic financial reports.',
        files: [
          {
            name: 'income.csv',
            content_base64: Buffer.from('period,total\n2025,100\n').toString('base64'),
          },
          {
            name: 'ledger.csv',
            content_base64: Buffer.from('period,total\n2025,95\n').toString('base64'),
          },
          {
            name: 'bank.csv',
            content_base64: Buffer.from('period,total\n2025,100\n').toString('base64'),
          },
        ],
      });

      assert.equal(result.status, 'completed');
      assert.match(result.summary, /variance of 5/);
      assert.deepEqual(result.token_usage, {
        input_tokens: 41,
        cached_input_tokens: 3,
        output_tokens: 17,
      });
      assert.equal(result.output_files.length, 1);
      assert.match(result.output_files[0].url, /^https:\/\/codex\.example\.test\/artifacts\//);
      assert.ok(result.elapsed_ms >= 0);
      assert.ok(Date.now() >= startedAt);
      assert.match(observedPrompt, /Do not access databases, credentials, external services/);

      const artifact = result.output_files[0];
      const [, , taskId, name] = new URL(artifact.url).pathname.split('/');
      const artifactUrl = new URL(artifact.url);
      const allowed = await service.readArtifact({
        taskId,
        relativeName: name,
        userHash: artifactUrl.searchParams.get('u'),
        expires: artifactUrl.searchParams.get('e'),
        signature: artifactUrl.searchParams.get('s'),
      });
      assert.ok(allowed);
      assert.equal(
        await readFile(allowed.path, 'utf8'),
        'period,source,total,difference\n2025,income,100,0\n2025,ledger,95,5\n2025,bank,100,0\n',
      );
      const denied = await service.readArtifact({
        taskId,
        relativeName: name,
        userHash: '0'.repeat(64),
        expires: artifactUrl.searchParams.get('e'),
        signature: artifactUrl.searchParams.get('s'),
      });
      assert.equal(denied, undefined);

      const auditFiles = await (
        await import('node:fs/promises')
      ).readdir(path.join(root, 'data', 'audit'));
      assert.equal(auditFiles.length, 1);
      const userAuditDirectory = path.join(root, 'data', 'audit', auditFiles[0]);
      const audit = JSON.parse(
        await readFile(path.join(userAuditDirectory, `${taskId}.json`), 'utf8'),
      );
      assert.equal(audit.status, 'completed');
      assert.equal(audit.token_usage.input_tokens, 41);
      assert.equal(
        JSON.stringify(audit).includes('Compare the supplied synthetic financial reports'),
        false,
      );
      assert.equal(JSON.stringify(audit).includes('period,total'), false);
    },
    { codexFactory },
  );
});

test('rejects an empty or oversized Codex model configuration', async () => {
  const base = {
    dataDirectory: path.join(os.tmpdir(), 'riverchat-codex-invalid-model'),
    artifactSigningKey: 'x'.repeat(48),
  };
  assert.throws(() => createExecutionService({ ...base, model: '' }), /model configuration/);
  assert.throws(
    () => createExecutionService({ ...base, model: 'm'.repeat(129) }),
    /model configuration/,
  );
});

test('rejects path traversal and malformed base64 before starting Codex', async () => {
  await withService(async (service) => {
    await assert.rejects(
      service.execute({
        userId: 'u1',
        task: 'analyze',
        files: [{ name: '../secret.csv', content_base64: 'YQ==' }],
      }),
      (error) => error instanceof CodexMcpError && error.code === 'INVALID_FILE_NAME',
    );
    await assert.rejects(
      service.execute({
        userId: 'u1',
        task: 'analyze',
        files: [{ name: 'x.csv', content_base64: 'not-base64' }],
      }),
      (error) => error instanceof CodexMcpError && error.code === 'INVALID_INPUT_DATA',
    );
  });
});

test('does not reveal another user task IDs through status or cancellation', async () => {
  const codexFactory = createFakeCodex(
    ({ turnOptions }) =>
      new Promise((resolve, reject) => {
        const abort = () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (turnOptions.signal.aborted) abort();
        else turnOptions.signal.addEventListener('abort', abort, { once: true });
      }),
  );
  await withService(
    async (service) => {
      const started = await service.execute({
        userId: 'maintenance-a',
        task: 'pending task',
        wait: false,
        codexFactory,
      });
      assert.match(started.task_id, /^[a-f0-9-]{36}$/i);
      assert.throws(
        () => service.status({ userId: 'maintenance-b', taskId: started.task_id }),
        (error) => error.code === 'TASK_NOT_FOUND',
      );
      assert.throws(
        () => service.cancel({ userId: 'maintenance-b', taskId: started.task_id }),
        (error) => error.code === 'TASK_NOT_FOUND',
      );
      assert.equal(
        service.cancel({ userId: 'maintenance-a', taskId: started.task_id }).status,
        'cancelling',
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(
        service.status({ userId: 'maintenance-a', taskId: started.task_id }).status,
        'cancelled',
      );
    },
    { codexFactory },
  );
});

test('times out and cancels the SDK turn without reporting a successful result', async () => {
  const codexFactory = createFakeCodex(
    ({ turnOptions }) =>
      new Promise((resolve, reject) => {
        const abort = () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (turnOptions.signal.aborted) abort();
        else turnOptions.signal.addEventListener('abort', abort, { once: true });
      }),
  );
  await withService(
    async (service) => {
      const result = await service.execute({
        userId: 'timeout-user',
        task: 'hang until timeout',
        timeoutMs: 1_000,
      });
      assert.equal(result.status, 'timed_out');
      assert.equal(result.error_code, 'TASK_TIMEOUT');
      assert.equal(result.summary, undefined);
    },
    { maxTimeoutMs: 1_000, codexFactory },
  );
});

test(
  'does not publish symlinked output files',
  { skip: process.platform === 'win32' && 'Windows symlink creation requires elevated privileges' },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'riverchat-codex-mcp-'));
    try {
      const externalFile = path.join(root, 'private.txt');
      await writeFile(externalFile, 'not an artifact');
      const codexFactory = createFakeCodex(async ({ options }) => {
        const outputRoot = path.join(options.workingDirectory, 'output');
        await symlink(externalFile, path.join(outputRoot, 'exposed.txt'));
        return { finalResponse: 'finished', usage: null };
      });
      const service = createExecutionService({
        dataDirectory: path.join(root, 'data'),
        apiKey: 'synthetic-test-key',
        artifactBaseUrl: 'https://codex.example.test',
        artifactSigningKey: 'x'.repeat(48),
        codexFactory,
      });
      const result = await service.execute({
        userId: 'user-a',
        task: 'create output',
        codexFactory,
      });
      assert.equal(result.status, 'failed');
      assert.equal(result.error_code, 'OUTPUT_SYMLINK_REJECTED');
      assert.equal(result.output_files, undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test('fails closed when the Codex API key is absent', async () => {
  await withService(async () => {
    const noKeyService = createExecutionService({
      dataDirectory: path.join(os.tmpdir(), 'riverchat-codex-no-key'),
      artifactBaseUrl: 'https://codex.example.test',
      artifactSigningKey: 'x'.repeat(48),
    });
    const result = await noKeyService.execute({ userId: 'user-a', task: 'must not start' });
    assert.equal(result.status, 'failed');
    assert.equal(result.error_code, 'CODEX_AUTH_NOT_CONFIGURED');
    await rm(path.join(os.tmpdir(), 'riverchat-codex-no-key'), { recursive: true, force: true });
  });
});

test('loads the installed official Codex SDK and platform CLI without making an API request', () => {
  const codex = new Codex({ apiKey: 'synthetic-test-key' });
  const thread = codex.startThread({
    workingDirectory: process.cwd(),
    skipGitRepoCheck: true,
    sandboxMode: 'workspace-write',
    networkAccessEnabled: false,
    approvalPolicy: 'never',
  });
  assert.ok(thread);
});
