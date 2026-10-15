import { EModelEndpoint, FileSources } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import { getFileRetentionSweepInterval, startExpiredFileSweep, sweepExpiredFiles } from './sweep';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('expired file sweep helpers', () => {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.FILE_RETENTION_SWEEP_INTERVAL_MS;
  });

  afterEach(() => {
    jest.useRealTimers();
    delete process.env.FILE_RETENTION_SWEEP_INTERVAL_MS;
  });

  it('loads endpoint config and deletes expired OpenAI storage files', async () => {
    const getExpiredFiles = jest.fn().mockResolvedValue([
      {
        file_id: 'expired-openai-file',
        source: FileSources.openai,
        user: { toString: () => 'user-123' },
        tenantId: 'tenant-a',
      },
    ]);
    const processDeleteRequest = jest.fn().mockResolvedValue({
      deletedFileIds: ['expired-openai-file'],
      failedFileIds: [],
    });
    const loadAppConfig = jest.fn().mockResolvedValue({
      endpoints: {
        [EModelEndpoint.assistants]: { version: 'v3' },
      },
    } as AppConfig);

    const result = await sweepExpiredFiles(
      { appConfig: {} as AppConfig, loadAppConfig, limit: 1 },
      { getExpiredFiles, processDeleteRequest, logger },
    );

    expect(loadAppConfig).toHaveBeenCalledTimes(1);
    expect(processDeleteRequest).toHaveBeenCalledWith({
      req: expect.objectContaining({
        baseUrl: '/api/assistants/v3',
        originalUrl: '/api/assistants/v3/files',
        body: { endpoint: EModelEndpoint.assistants, version: '3' },
        user: { id: 'user-123', tenantId: 'tenant-a' },
      }),
      files: [expect.objectContaining({ file_id: 'expired-openai-file' })],
    });
    expect(result).toEqual({ scanned: 1, deleted: 1, failed: 0 });
  });

  it('counts files without owners as failed without deleting them', async () => {
    const getExpiredFiles = jest.fn().mockResolvedValue([{ file_id: 'orphaned-file' }]);
    const processDeleteRequest = jest.fn();

    const result = await sweepExpiredFiles(
      { appConfig: {} as AppConfig, limit: 1 },
      { getExpiredFiles, processDeleteRequest, logger },
    );

    expect(processDeleteRequest).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      '[sweepExpiredFiles] Skipping expired file without user: orphaned-file',
    );
    expect(result).toEqual({ scanned: 1, deleted: 0, failed: 1 });
  });

  it('falls back to the default interval for sub-millisecond values', () => {
    expect(getFileRetentionSweepInterval('0.5')).toBe(60 * 60 * 1000);
  });

  it('does not start the interval when the sweep is disabled', () => {
    process.env.FILE_RETENTION_SWEEP_INTERVAL_MS = '0';

    const interval = startExpiredFileSweep(
      { appConfig: {} as AppConfig },
      {
        sweepExpiredFiles: jest.fn(),
        runAsSystem: jest.fn((fn) => fn()),
        logger,
      },
    );

    expect(interval).toBeNull();
    expect(logger.info).toHaveBeenCalledWith(
      '[sweepExpiredFiles] Disabled by FILE_RETENTION_SWEEP_INTERVAL_MS=0',
    );
  });

  it('waits for the startup sweep, prevents overlap, and clears the interval on shutdown', async () => {
    jest.useFakeTimers();
    process.env.FILE_RETENTION_SWEEP_INTERVAL_MS = '50';
    const startupGate = deferred<{ scanned: number; deleted: number; failed: number }>();
    let shutdownTask: (() => void | Promise<void>) | undefined;
    const registerTask = jest.fn((
      _name: string,
      task: () => void | Promise<void>,
    ) => {
      shutdownTask = task;
    });
    const sweep = jest.fn(() => startupGate.promise);
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');

    const interval = startExpiredFileSweep(
      { appConfig: {} as AppConfig },
      {
        sweepExpiredFiles: sweep,
        runAsSystem: (fn) => fn(),
        logger,
        registerShutdownTask: registerTask,
      },
    );

    await flushPromises();
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(registerTask).toHaveBeenCalledWith(
      'expired file sweep',
      expect.any(Function),
      { phase: 'pre-drain' },
    );
    expect(shutdownTask).toBeDefined();
    expect(interval).not.toBeNull();
    const timerIndex = setIntervalSpy.mock.calls.findIndex(([, delay]) => delay === 50);
    expect(timerIndex).toBeGreaterThanOrEqual(0);
    const timer = setIntervalSpy.mock.results[timerIndex]?.value;

    jest.advanceTimersByTime(50);
    await flushPromises();
    expect(sweep).toHaveBeenCalledTimes(1);

    let stopped = false;
    const stopping = Promise.resolve(shutdownTask?.()).then(() => {
      stopped = true;
    });
    await flushPromises();
    expect(stopped).toBe(false);
    expect(clearIntervalSpy).toHaveBeenCalledWith(timer);

    startupGate.resolve({ scanned: 0, deleted: 0, failed: 0 });
    await stopping;
    jest.advanceTimersByTime(500);
    await flushPromises();

    expect(stopped).toBe(true);
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(interval).toBe(timer);
  });

  it('records a failed startup pass before completing its shutdown wait', async () => {
    jest.useFakeTimers();
    process.env.FILE_RETENTION_SWEEP_INTERVAL_MS = '50';
    const failure = new Error('expired-file query failed');
    const startupGate = deferred<{ scanned: number; deleted: number; failed: number }>();
    let shutdownTask: (() => void | Promise<void>) | undefined;
    const registerTask = jest.fn((
      _name: string,
      task: () => void | Promise<void>,
    ) => {
      shutdownTask = task;
    });
    const sweep = jest.fn(() => startupGate.promise);

    startExpiredFileSweep(
      { appConfig: {} as AppConfig },
      {
        sweepExpiredFiles: sweep,
        runAsSystem: (fn) => fn(),
        logger,
        registerShutdownTask: registerTask,
      },
    );

    await flushPromises();
    let stopped = false;
    const stopping = Promise.resolve(shutdownTask?.()).then(() => {
      stopped = true;
    });
    await flushPromises();
    expect(stopped).toBe(false);

    startupGate.reject(failure);
    await stopping;

    expect(stopped).toBe(true);
    expect(logger.error).toHaveBeenCalledWith(
      '[sweepExpiredFiles] Background sweep failed:',
      failure,
    );
  });
});
