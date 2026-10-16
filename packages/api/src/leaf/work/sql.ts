import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { FoundationError } from '../foundation/types';
import type { WorkSqlRow } from './system-sync';

interface SqlWorkerSuccess {
  success: true;
  rows: object[];
  truncated: boolean;
  workOrderSubtaskLinks: { referenced: number; verified: number; unmatched: number } | null;
}

interface SqlWorkerFailure {
  success: false;
  code: string;
}

export async function executeAuthorizedWorkSql(
  sql: string,
  sources: ('tasks' | 'work_orders')[],
  rows: WorkSqlRow[],
  currentUserId: string,
  assigneeReadAllowed: boolean,
): Promise<{
  rows: object[];
  truncated: boolean;
  workOrderSubtaskLinks: { referenced: number; verified: number; unmatched: number } | null;
}> {
  if (
    sql.length < 1 ||
    sql.length > 4000 ||
    sources.length < 1 ||
    sources.length > 2 ||
    !/^0*[1-9][0-9]*$/.test(currentUserId) ||
    !Number.isSafeInteger(Number(currentUserId))
  )
    throw new FoundationError('INVALID_WORK_SQL');
  const worker = new Worker(join(__dirname, 'leaf', 'work', 'sql-worker.cjs'), {
    workerData: { sql, sources, rows, currentUserId, assigneeReadAllowed },
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    const finish = (result: SqlWorkerSuccess | SqlWorkerFailure) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (result.success)
        resolve({
          rows: result.rows,
          truncated: result.truncated,
          workOrderSubtaskLinks: result.workOrderSubtaskLinks,
        });
      else reject(new FoundationError(result.code));
    };
    const timer = setTimeout(() => {
      timedOut = true;
      void worker.terminate().then(
        () => finish({ success: false, code: 'WORK_SQL_TIMEOUT' }),
        () => finish({ success: false, code: 'WORK_SQL_TERMINATION_FAILED' }),
      );
    }, 10_000);
    worker.once('message', (result: SqlWorkerSuccess | SqlWorkerFailure) => {
      if (!timedOut) finish(result);
    });
    worker.once('error', () => {
      if (!timedOut) finish({ success: false, code: 'WORK_SQL_WORKER_FAILED' });
    });
    worker.once('exit', (code) => {
      if (!timedOut && code !== 0) finish({ success: false, code: 'WORK_SQL_WORKER_FAILED' });
    });
  });
}
