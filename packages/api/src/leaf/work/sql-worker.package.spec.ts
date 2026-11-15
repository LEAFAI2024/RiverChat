import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';

interface WorkerResult {
  success: boolean;
  rows?: { total: number }[];
  truncated?: boolean;
  workOrderSubtaskLinks?: null;
  code?: string;
}

const packageRoot = resolve(__dirname, '../../..');
const tsdownCli = resolve(packageRoot, 'node_modules/tsdown/dist/run.mjs');
const configPath = resolve(packageRoot, 'tsdown.config.mjs');

async function executePackagedWorker(workerPath: string): Promise<WorkerResult> {
  const worker = new Worker(workerPath, {
    workerData: {
      sql: 'SELECT count(*) AS total FROM tasks',
      sources: ['tasks'],
      rows: [],
      sourceCompleteness: 'complete',
      currentUserId: '1',
      assigneeReadAllowed: false,
    },
  });

  try {
    return await new Promise<WorkerResult>((resolveResult, rejectResult) => {
      const timer = setTimeout(() => rejectResult(new Error('packaged worker timed out')), 10_000);
      let receivedMessage = false;
      worker.once('message', (message: WorkerResult) => {
        receivedMessage = true;
        clearTimeout(timer);
        resolveResult(message);
      });
      worker.once('error', (error) => {
        clearTimeout(timer);
        rejectResult(error);
      });
      worker.once('exit', (code) => {
        if (!receivedMessage) {
          clearTimeout(timer);
          rejectResult(new Error(`packaged worker exited before responding (code ${code})`));
        }
      });
    });
  } finally {
    await worker.terminate();
  }
}

describe('Work SQL worker package artifact', () => {
  test('clean tsdown output includes the required worker path and executes', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'librechat-work-sql-worker-'));

    try {
      const build = spawnSync(
        process.execPath,
        [tsdownCli, '--config', configPath, '--out-dir', outDir],
        {
          cwd: packageRoot,
          encoding: 'utf8',
          maxBuffer: 10 * 1024 * 1024,
          timeout: 120_000,
        },
      );
      if (build.error || build.status !== 0) {
        throw new Error(
          [
            `tsdown build failed with status ${build.status}`,
            build.error?.message,
            build.stdout,
            build.stderr,
          ]
            .filter(Boolean)
            .join('\n'),
        );
      }

      const workerPath = join(outDir, 'leaf', 'work', 'sql-worker.cjs');
      expect(existsSync(workerPath)).toBe(true);
      await expect(executePackagedWorker(workerPath)).resolves.toEqual({
        success: true,
        rows: [{ total: 0 }],
        truncated: false,
        workOrderSubtaskLinks: null,
      });
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
