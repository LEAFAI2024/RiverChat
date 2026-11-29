import {
  getOrCreateCoordinatedBrowserScheduler,
  isVerifiedClosedBrowserTransportNotFound,
} from './browserRun';

describe('verified Browser transport cleanup', () => {
  const runtime = {
    runId: 'run-a',
    hasVerifiedBrowserSessionClose: jest.fn(
      (input: { runId: string; tenantId: string; actorId: string; sourceRef: string }) =>
        input.runId === 'run-a' &&
        input.tenantId === 'tenant-a' &&
        input.actorId === 'actor-a' &&
        input.sourceRef === 'source-a',
    ),
  };
  const missingTransport = Object.assign(new Error('session missing'), {
    code: 'MCP_SESSION_TERMINATION_HTTP_404',
  });

  beforeEach(() => runtime.hasVerifiedBrowserSessionClose.mockClear());

  it('accepts only a missing transport after the same run and source verified Browser cleanup', () => {
    expect(
      isVerifiedClosedBrowserTransportNotFound({
        error: missingTransport,
        reason: 'ended',
        runId: 'run-a',
        tenantId: 'tenant-a',
        actorId: 'actor-a',
        sourceRef: 'source-a',
        runtime,
      }),
    ).toBe(true);
  });

  it.each([
    ['wrong run', { runId: 'run-b', sourceRef: 'source-a', reason: 'ended' as const }],
    ['wrong source', { runId: 'run-a', sourceRef: 'source-b', reason: 'ended' as const }],
    [
      'wrong tenant',
      { runId: 'run-a', tenantId: 'tenant-b', sourceRef: 'source-a', reason: 'ended' as const },
    ],
    [
      'wrong actor',
      { runId: 'run-a', actorId: 'actor-b', sourceRef: 'source-a', reason: 'ended' as const },
    ],
    [
      'not terminal disposal',
      { runId: 'run-a', sourceRef: 'source-a', reason: 'retired' as const },
    ],
  ])('rejects a 404 for %s', (_label, scope) => {
    expect(
      isVerifiedClosedBrowserTransportNotFound({
        error: missingTransport,
        tenantId: 'tenant-a',
        actorId: 'actor-a',
        ...scope,
        runtime,
      }),
    ).toBe(false);
  });

  it.each([
    ['no cleanup evidence', false, missingTransport],
    [
      'a different HTTP failure',
      true,
      Object.assign(new Error('unavailable'), { code: 'MCP_SESSION_TERMINATION_HTTP_503' }),
    ],
    [
      'a generic missing resource',
      true,
      Object.assign(new Error('missing'), { code: 'MCP_RESOURCE_NOT_FOUND' }),
    ],
  ])('keeps cleanup failed for %s', (_label, verified, error) => {
    runtime.hasVerifiedBrowserSessionClose.mockReturnValue(verified);
    expect(
      isVerifiedClosedBrowserTransportNotFound({
        error,
        reason: 'ended',
        runId: 'run-a',
        tenantId: 'tenant-a',
        actorId: 'actor-a',
        sourceRef: 'source-a',
        runtime,
      }),
    ).toBe(false);
  });

  it('finds the exact termination code inside a cleanup aggregate', () => {
    const error = new AggregateError([new Error('other'), missingTransport]);
    expect(
      isVerifiedClosedBrowserTransportNotFound({
        error,
        reason: 'ended',
        runId: 'run-a',
        tenantId: 'tenant-a',
        actorId: 'actor-a',
        sourceRef: 'source-a',
        runtime,
      }),
    ).toBe(true);
  });
});

describe('persistent Browser UI transport access', () => {
  it('exposes no renewal controls and keeps one connection past the former lease', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const binding = {
      sourceRef: 'source-ref',
      sourceRevision: 'source-revision',
      id: 'browser',
      revision: '1',
      sourceKind: 'mcp' as const,
      sourceIdentity: {
        source: 'user' as const,
        normalizedServerName: 'browser',
        serverGeneration: 'generation',
      },
      operation: 'browser_act',
      availability: 'platform' as const,
    };
    const issueBrowserTransport = jest.fn(async () => ({
      token: 'short-lived-transport',
      jti: 'transport-jti',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }));
    const initializeBrowserTransport = jest.fn(async () => undefined);
    const runtime = {
      browserRunScope: {
        tenantId: 'tenant',
        actor: { kind: 'user' as const, id: 'actor' },
        runId: 'run',
      },
      browserRunSource: 'browser_ui' as const,
      browserSessionLifetime: 'until_closed' as const,
      getBrowserSourceRevision: jest.fn().mockReturnValue('source-revision'),
      assertBrowserBinding: jest.fn(),
      issueBrowserTransport,
      createBrowserConnection: jest.fn().mockReturnValue({ connections: {} }),
      registerBrowserTerminal: jest.fn(),
    };
    const manager = { initializeBrowserTransport };
    try {
      const access = await getOrCreateCoordinatedBrowserScheduler({
        runtime: runtime as never,
        manager: manager as never,
        serverName: 'browser',
        serverConfig: {} as never,
        binding,
        user: { id: 'actor' } as never,
        options: {
          maximumLifetimeMs: 300_000,
          renewBeforeMs: 30_000,
          createTimeoutMs: 10_000,
          drainTimeoutMs: 30_000,
          cleanupTimeoutMs: 30_000,
        },
        failJob: async () => {},
        cleanupSignal: () => new AbortController().signal,
        reportFailure: () => {},
        closeForSuspend: async () => {},
      });
      expect(Object.keys(access).sort()).toEqual(['withCurrent', 'withCurrentForCleanup']);
      expect(access).not.toHaveProperty('refresh');
      expect(access).not.toHaveProperty('resume');
      await jest.advanceTimersByTimeAsync(61 * 60_000);
      await expect(access.withCurrent(async (connection) => connection)).resolves.toMatchObject({
        connections: {},
      });
      expect(issueBrowserTransport).toHaveBeenCalledTimes(1);
      expect(issueBrowserTransport).toHaveBeenCalledWith(expect.objectContaining({ fresh: true }));
      expect(initializeBrowserTransport).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});
