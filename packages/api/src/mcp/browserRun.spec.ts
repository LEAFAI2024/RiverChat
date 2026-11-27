import { isVerifiedClosedBrowserTransportNotFound } from './browserRun';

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
    ['wrong tenant', { runId: 'run-a', tenantId: 'tenant-b', sourceRef: 'source-a', reason: 'ended' as const }],
    ['wrong actor', { runId: 'run-a', actorId: 'actor-b', sourceRef: 'source-a', reason: 'ended' as const }],
    ['not terminal disposal', { runId: 'run-a', sourceRef: 'source-a', reason: 'retired' as const }],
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
    ['a different HTTP failure', true, Object.assign(new Error('unavailable'), { code: 'MCP_SESSION_TERMINATION_HTTP_503' })],
    ['a generic missing resource', true, Object.assign(new Error('missing'), { code: 'MCP_RESOURCE_NOT_FOUND' })],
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
