import { BrowserRunTerminalCoordinator } from './browserRunTerminalCoordinator';
import { BrowserRunTransportScheduler } from './browserTransportScheduler';

it('drains a late Hub failure after timeout before recovering transport disposal', async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  let rejectHub!: (error: Error) => void;
  const hubFinished = new Promise<void>((_resolve, reject) => {
    rejectHub = reject;
  });
  void hubFinished.catch(() => {});
  const dispose = jest.fn(async () => {});
  const scheduler = new BrowserRunTransportScheduler(
    {
      tenantId: 'tenant',
      actor: { kind: 'user', id: 'user' },
      runId: 'run',
      sourceRef: 'browser',
      sourceRevision: '1',
    },
    {
      issueTransport: async () => ({
        token: 'test',
        jti: 'jti',
        expiresAt: new Date(Date.now() + 300000).toISOString(),
      }),
      initialize: async () => 'connection',
      dispose,
      endRun: async () => {},
      onFailure: () => {},
      closeForSuspend: async () => {},
    },
    {
      maximumLifetimeMs: 300000,
      renewBeforeMs: 30000,
      createTimeoutMs: 10000,
      drainTimeoutMs: 10000,
      cleanupTimeoutMs: 1000,
    },
  );
  const controller = new AbortController();
  const runtime = {
    beginCoordinatedEnd: () => ({
      hubFinished,
      completed: hubFinished,
      dispose: async (signal: AbortSignal) =>
        Promise.race([
          hubFinished,
          new Promise<void>((_resolve, reject) => {
            if (signal.aborted) reject(signal.reason);
            else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
        ]),
    }),
    waitForPendingTerminalWork: async () => {},
  };
  const coordinator = new BrowserRunTerminalCoordinator({
    scheduler,
    runtime,
    failJob: async () => {},
  });
  try {
    await scheduler.start();
    const first = coordinator.finish('failed', controller.signal);
    const result = first.catch((error) => error);
    await jest.advanceTimersByTimeAsync(1100);
    controller.abort(new Error('timeout'));
    expect(await result).toBeInstanceOf(Error);
    rejectHub(new Error('late Hub failure'));
    await coordinator.finishRecoveredCleanup('failed', new AbortController().signal);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(scheduler.lifecycleState).toBe('ended');
    await scheduler.finishRecoveredCleanup('failed');
    await expect(scheduler.finishRecoveredCleanup('completed')).rejects.toThrow();
    await expect(scheduler.withCurrent(async () => 'unsafe')).rejects.toThrow();
  } finally {
    jest.clearAllTimers();
    jest.useRealTimers();
  }
});
