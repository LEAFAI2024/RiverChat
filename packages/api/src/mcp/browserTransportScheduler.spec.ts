import type { BrowserRunTransportScope, IssuedBrowserTransport } from './browserTransportScheduler';
import { BrowserRunTransportScheduler } from './browserTransportScheduler';

describe('Browser transport lifetime', () => {
  it('rotates bounded transports before expiry', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    let count = 0;
    const initialize = jest.fn(
      async (_scope: BrowserRunTransportScope, issued: IssuedBrowserTransport) => issued.jti,
    );
    const dispose = jest.fn(async () => {});
    const endRun = jest.fn(async () => {});
    const onFailure = jest.fn();
    const scheduler = new BrowserRunTransportScheduler(
      {
        tenantId: 'tenant',
        actor: { kind: 'user', id: 'user' },
        runId: 'run',
        sourceRef: 'browser',
        sourceRevision: '1',
      },
      {
        issueTransport: async () => {
          const attempt = ++count;
          return {
            token: 'test-token',
            jti: `transport-${attempt}`,
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
          };
        },
        initialize,
        dispose,
        endRun,
        onFailure,
        closeForSuspend: async () => {},
      },
      {
        maximumLifetimeMs: 300_000,
        renewBeforeMs: 30_000,
        createTimeoutMs: 10_000,
        drainTimeoutMs: 30_000,
        cleanupTimeoutMs: 30_000,
      },
    );
    try {
      await scheduler.start();
      await jest.advanceTimersByTimeAsync(270_000);
      expect(await scheduler.withCurrent(async (connection) => connection)).toBe('transport-2');
      expect(initialize).toHaveBeenCalledTimes(2);
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(endRun).not.toHaveBeenCalled();
      expect(onFailure).not.toHaveBeenCalled();
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  it('keeps an established until_closed Browser transport without a renewal timer', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const issueTransport = jest.fn(async () => ({
      token: 'test-token',
      jti: 'transport-1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }));
    const initialize = jest.fn(async () => 'connection-1');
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
        issueTransport,
        initialize,
        dispose,
        endRun: jest.fn(async () => {}),
        onFailure: jest.fn(),
        closeForSuspend: async () => {},
        persistentConnection: true,
      },
      {
        maximumLifetimeMs: 300_000,
        renewBeforeMs: 30_000,
        createTimeoutMs: 10_000,
        drainTimeoutMs: 30_000,
        cleanupTimeoutMs: 30_000,
      },
    );
    try {
      await scheduler.start();
      await jest.advanceTimersByTimeAsync(2 * 60 * 60_000);
      expect(await scheduler.withCurrent(async (connection) => connection)).toBe('connection-1');
      expect(issueTransport).toHaveBeenCalledTimes(1);
      expect(initialize).toHaveBeenCalledTimes(1);
      expect(dispose).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});
