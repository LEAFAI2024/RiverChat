import type { BrowserRunTransportScope, IssuedBrowserTransport } from './browserTransportScheduler';
import { BrowserRunTransportScheduler } from './browserTransportScheduler';

describe('Browser transport renewal', () => {
  it.each([false, true])(
    'renews without ending an active Browser run (temporary failure=%s)',
    async (fails) => {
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
            if (fails && attempt === 2) throw new Error('transient transport error');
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
          retryActiveRenewal: fails,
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
        if (fails) {
          expect(await scheduler.withCurrent(async (connection) => connection)).toBe('transport-1');
          await jest.advanceTimersByTimeAsync(30_000);
        }
        expect(await scheduler.withCurrent(async (connection) => connection)).toBe(
          fails ? 'transport-3' : 'transport-2',
        );
        expect(initialize).toHaveBeenCalledTimes(2);
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(endRun).not.toHaveBeenCalled();
        expect(onFailure).not.toHaveBeenCalled();
      } finally {
        jest.clearAllTimers();
        jest.useRealTimers();
      }
    },
  );
});
