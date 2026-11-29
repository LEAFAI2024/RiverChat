import { BrowserViewerExchangeError, createBrowserViewerExchange } from './browserUiViewerExchange';

describe('Browser UI Viewer exchange failure handling', () => {
  it('keeps the same session available after an upstream failure', async () => {
    const session = { runtime: {}, sourceRef: 'source', sessionId: 'session' };
    const resolveSession = jest.fn().mockReturnValue(session);
    const issueTicket = jest
      .fn()
      .mockRejectedValueOnce(new Error('upstream service returned 503'))
      .mockResolvedValueOnce({ ticket: 't'.repeat(43) });
    const recordOutcome = jest.fn().mockResolvedValue(undefined);
    const exchange = createBrowserViewerExchange({
      resolveSession,
      issueGrant: jest.fn().mockResolvedValue({ grant: 'short-lived-grant', audit: 'audit' }),
      issueTicket,
      redeemTicket: jest.fn().mockResolvedValue({
        viewerToken: 'viewer-token',
        sessionId: session.sessionId,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        accessMode: 'interactive' as const,
      }),
      recordOutcome,
      cleanupSignal: () => new AbortController().signal,
    });
    const input = {
      browserRunId: 'browser-run',
      user: { id: 'user', tenantId: 'tenant' },
      signal: new AbortController().signal,
    };

    await expect(exchange(input)).rejects.toMatchObject({
      name: BrowserViewerExchangeError.name,
      message: 'BROWSER_VIEWER_UNAVAILABLE',
    });
    expect(recordOutcome).toHaveBeenCalledWith('audit', 'failure', expect.any(AbortSignal));
    await expect(exchange(input)).resolves.toMatchObject({ sessionId: 'session' });
    expect(resolveSession).toHaveBeenCalledWith({ runId: 'browser-run', user: input.user });
  });

  it('records cancellation as an operation failure without ending its session', async () => {
    const session = { runtime: {}, sourceRef: 'source', sessionId: 'session' };
    const controller = new AbortController();
    const recordOutcome = jest.fn().mockResolvedValue(undefined);
    const issueTicket = jest.fn();
    const exchange = createBrowserViewerExchange({
      resolveSession: jest.fn().mockReturnValue(session),
      issueGrant: jest.fn(async () => {
        controller.abort();
        return { grant: 'short-lived-grant', audit: 'audit' };
      }),
      issueTicket,
      redeemTicket: jest.fn(),
      recordOutcome,
      cleanupSignal: () => new AbortController().signal,
    });

    await expect(
      exchange({
        browserRunId: 'browser-run',
        user: { id: 'user', tenantId: 'tenant' },
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({
      name: BrowserViewerExchangeError.name,
      message: 'BROWSER_VIEWER_UNAVAILABLE',
    });
    expect(recordOutcome).toHaveBeenCalledWith('audit', 'cancelled', expect.any(AbortSignal));
    expect(issueTicket).not.toHaveBeenCalled();
  });

  it('uses the server request reference supplied by the viewer handler for the signed grant', async () => {
    const session = { runtime: {}, sourceRef: 'source', sessionId: 'session' };
    const requestId = '8f9e48c6-31e2-4a26-b7a7-11ac7e2d93e1';
    const issueGrant = jest.fn().mockResolvedValue({ grant: 'short-lived-grant', audit: 'audit' });
    const exchange = createBrowserViewerExchange({
      resolveSession: jest.fn().mockReturnValue(session),
      issueGrant,
      issueTicket: jest.fn().mockResolvedValue({ ticket: 't'.repeat(43) }),
      redeemTicket: jest.fn().mockResolvedValue({
        viewerToken: 'viewer-token',
        sessionId: session.sessionId,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        accessMode: 'interactive' as const,
      }),
      recordOutcome: jest.fn().mockResolvedValue(undefined),
      cleanupSignal: () => new AbortController().signal,
    });

    await expect(
      exchange({
        browserRunId: 'browser-run',
        user: { id: 'user', tenantId: 'tenant' },
        signal: new AbortController().signal,
        requestId,
      }),
    ).resolves.toMatchObject({ sessionId: 'session' });
    expect(issueGrant).toHaveBeenCalledWith(session, requestId, expect.any(AbortSignal));
  });
});
