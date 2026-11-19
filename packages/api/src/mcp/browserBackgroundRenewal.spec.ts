import {
  createCapabilityHubBrowserBindings,
  createCapabilityHubLocalTestProvider,
  createCapabilityHubSourceRef,
} from './capabilityHubLocalProvider';
import {
  beginBrowserUiRun,
  closeBrowserUiRun,
  resolveBrowserUiRun,
  waitForBrowserUiCleanup,
} from './browserUiRunRegistry';
import { createCapabilityHubMCPComposition } from './capabilityHubRuntime';
import { createCapabilitySourceIdentity } from './capabilityHub';
import { callCapabilityHubMCPTool } from './capabilityHubMCP';

jest.mock('./viewerRegistry', () => ({ registerBrowserViewerRuntime: () => jest.fn() }));
const mockSend = jest.fn(async (source: { sessionId: string }, token: string) => {
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  return {
    version: 1,
    run_id: claims.run_id,
    session_id: source.sessionId,
    renewal_id: claims.renewal_id,
    deadline_at: claims.lease_deadline_at,
  };
});
jest.mock('./viewerClient', () => ({
  createBrowserViewerClient: () => ({ renewLease: mockSend }),
}));
jest.mock('./browserLifecycleStop', () => ({
  createBrowserLifecycleStop: () => async () => ({
    structuredContent: {
      cleanup: {
        verified: true,
        contextClosed: true,
        profileRemoved: true,
        processExitVerified: true,
        remainingPids: [],
      },
    },
  }),
}));

it.each(['chat-background', undefined])(
  'keeps the same owned session renewed without Viewer for %s',
  async (conversationId) => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    mockSend.mockClear();
    const hub = createCapabilityHubLocalTestProvider(
      { enabled: true, maxOutcomeRecords: 100, runtimeMode: 'test' },
      { now: Date.now, browserRunLeaseMs: 60000 },
    );
    const renewSpy = jest.spyOn(hub.port, 'renewBrowserRun');
    const config = {
      type: 'streamable-http' as const,
      url: 'https://browser.test/mcp',
      source: 'yaml' as const,
    };
    const revision = 'revision';
    const { sourceRevision: _r, ...identity } = createCapabilitySourceIdentity({
      serverName: 'browser',
      config,
      sourceRevision: revision,
    });
    const sourceRef = createCapabilityHubSourceRef();
    const bindings = createCapabilityHubBrowserBindings({
      sourceRef,
      sourceRevision: revision,
      sourceIdentity: identity,
    });
    hub.registerSource({
      tenantId: 'tenant',
      sourceRef,
      sourceRevision: revision,
      sourceIdentity: identity,
      enabled: true,
      bindings,
    });
    const reauthorizeBrowserOwner = jest.fn().mockResolvedValue(true);
    const composition = createCapabilityHubMCPComposition({
      port: hub.port,
      resolveSourceRevision: hub.resolveSourceRevision,
      createCleanupSignal: () => new AbortController().signal,
      reauthorizeBrowserOwner,
    });
    const owner = { tenantId: 'tenant', actorId: 'user', conversationId };
    let runId = '';
    try {
      const run = await beginBrowserUiRun({
        ...owner,
        composition,
        requestId: 'request',
        signal: new AbortController().signal,
        bindToConversation: Boolean(conversationId),
      });
      runId = run.runId;
      const runtime = resolveBrowserUiRun({ ...owner, runId })!;
      const binding = bindings.find((item) => item.operation === 'browser_open')!;
      const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
      await callCapabilityHubMCPTool({
        runtime,
        serverName: 'browser',
        serverConfig: config,
        operation: 'browser_open',
        arguments: {},
        runId,
        binding,
        bindings,
        lifecyclePolicy: { allowedDomains: ['browser.test'] },
        dispatch: async () => ({ structuredContent: { session_id: sessionId } }),
      });
      await jest.advanceTimersByTimeAsync(40000);
      expect((await renewSpy.mock.results[0].value).decision).toBe('allow');
      await jest.advanceTimersByTimeAsync(45000);
      expect(mockSend).toHaveBeenCalledTimes(2);
      expect(reauthorizeBrowserOwner).toHaveBeenCalledTimes(2);
      expect(reauthorizeBrowserOwner).toHaveBeenCalledWith(
        owner.actorId,
        owner.tenantId,
        conversationId,
      );
      expect(resolveBrowserUiRun({ ...owner, runId })?.getSessionId(sourceRef)).toBe(sessionId);
    } finally {
      if (runId) closeBrowserUiRun({ ...owner, runId });
      await jest.advanceTimersByTimeAsync(0);
      jest.useRealTimers();
    }
  },
);

it('revokes a hidden run when the owner loses permission', async () => {
  const conversationId = 'chat-revoked';
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  mockSend.mockClear();
  const hub = createCapabilityHubLocalTestProvider(
    { enabled: true, maxOutcomeRecords: 100, runtimeMode: 'test' },
    { now: Date.now, browserRunLeaseMs: 60000 },
  );
  const config = {
    type: 'streamable-http' as const,
    url: 'https://browser.test/mcp',
    source: 'yaml' as const,
  };
  const revision = 'revision';
  const { sourceRevision: _r, ...identity } = createCapabilitySourceIdentity({
    serverName: 'browser',
    config,
    sourceRevision: revision,
  });
  const sourceRef = createCapabilityHubSourceRef();
  const bindings = createCapabilityHubBrowserBindings({
    sourceRef,
    sourceRevision: revision,
    sourceIdentity: identity,
  });
  hub.registerSource({
    tenantId: 'tenant',
    sourceRef,
    sourceRevision: revision,
    sourceIdentity: identity,
    enabled: true,
    bindings,
  });
  const reauthorizeBrowserOwner = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  const composition = createCapabilityHubMCPComposition({
    port: hub.port,
    resolveSourceRevision: hub.resolveSourceRevision,
    createCleanupSignal: () => new AbortController().signal,
    reauthorizeBrowserOwner,
  });
  const owner = { tenantId: 'tenant', actorId: 'user', conversationId };
  let runId = '';
  try {
    const run = await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'request',
      signal: new AbortController().signal,
      bindToConversation: Boolean(conversationId),
    });
    runId = run.runId;
    const runtime = resolveBrowserUiRun({ ...owner, runId })!;
    const binding = bindings.find((item) => item.operation === 'browser_open')!;
    const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
    await callCapabilityHubMCPTool({
      runtime,
      serverName: 'browser',
      serverConfig: config,
      operation: 'browser_open',
      arguments: {},
      runId,
      binding,
      bindings,
      lifecyclePolicy: { allowedDomains: ['browser.test'] },
      dispatch: async () => ({ structuredContent: { session_id: sessionId } }),
    });
    await jest.advanceTimersByTimeAsync(80000);
    expect(reauthorizeBrowserOwner).toHaveBeenCalledTimes(2);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(resolveBrowserUiRun({ ...owner, runId })).toBeUndefined();
    await waitForBrowserUiCleanup({ ...owner, runId });
    expect(runtime.hasClosedBrowserSession()).toBe(true);
  } finally {
    if (runId) closeBrowserUiRun({ ...owner, runId });
    await jest.advanceTimersByTimeAsync(0);
    jest.useRealTimers();
  }
});
