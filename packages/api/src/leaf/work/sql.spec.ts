import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { executeAuthorizedWorkSql } from './sql';

jest.mock('node:worker_threads', () => ({ Worker: jest.fn() }));

describe('executeAuthorizedWorkSql worker lifecycle', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  test('maps a nonzero exit caused by terminate to WORK_SQL_TIMEOUT', async () => {
    jest.useFakeTimers();
    const worker = new EventEmitter() as EventEmitter & { terminate: jest.Mock };
    worker.terminate = jest.fn(() => {
      worker.emit('exit', 1);
      return Promise.resolve(1);
    });
    (Worker as unknown as jest.Mock).mockImplementation(() => worker);

    const result = executeAuthorizedWorkSql('SELECT 1', ['tasks'], [], '61', false);
    const outcome = result.then(
      () => null,
      (error: unknown) => error,
    );
    await jest.advanceTimersByTimeAsync(10_000);
    await expect(outcome).resolves.toMatchObject({ code: 'WORK_SQL_TIMEOUT' });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  test('ignores a success message that arrives after the timeout has fired', async () => {
    jest.useFakeTimers();
    const worker = new EventEmitter() as EventEmitter & { terminate: jest.Mock };
    worker.terminate = jest.fn(() => {
      worker.emit('message', {
        success: true,
        rows: [{ id: 1 }],
        truncated: false,
        workOrderSubtaskLinks: null,
      });
      return Promise.resolve(0);
    });
    (Worker as unknown as jest.Mock).mockImplementation(() => worker);

    const result = executeAuthorizedWorkSql('SELECT 1', ['tasks'], [], '61', false);
    const outcome = result.then(
      () => null,
      (error: unknown) => error,
    );
    await jest.advanceTimersByTimeAsync(10_000);
    await expect(outcome).resolves.toMatchObject({ code: 'WORK_SQL_TIMEOUT' });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
});
