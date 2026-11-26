import {
  beginBrowserUiRun,
  bindBrowserUiRunConversation,
  closeBrowserUiRun,
  resolveBrowserUiRun,
  retireBrowserUiRunFromViewer,
  waitForBrowserUiCleanup,
} from './browserUiRunRegistry';
import {
  createCapabilityHubBrowserBindings,
  createCapabilityHubLocalTestProvider,
  createCapabilityHubSourceRef,
} from './capabilityHubLocalProvider';
import { callCapabilityHubMCPTool, createCapabilityHubBrowserDispatch } from './capabilityHubMCP';
import { createCapabilityHubMCPComposition } from './capabilityHubRuntime';
import { getOrCreateCoordinatedBrowserScheduler } from './browserRun';
import { createCapabilitySourceIdentity } from './capabilityHub';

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

function createRenewalFixture() {
  const hub = createCapabilityHubLocalTestProvider(
    { enabled: true, maxOutcomeRecords: 100, runtimeMode: 'test' },
    { now: Date.now, browserRunLeaseMs: 60_000 },
  );
  const config = {
    type: 'streamable-http' as const,
    url: 'https://browser.test/mcp',
    source: 'yaml' as const,
  };
  const revision = 'revision';
  const { sourceRevision: _revision, ...identity } = createCapabilitySourceIdentity({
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
  const owner = { tenantId: 'tenant', actorId: 'user' };
  const signal = new AbortController().signal;
  async function begin(conversationId?: string) {
    const run = await beginBrowserUiRun({
      ...owner,
      conversationId,
      composition,
      requestId: `request-${conversationId ?? 'unbound'}`,
      signal,
      bindToConversation: Boolean(conversationId),
    });
    const runtime = resolveBrowserUiRun({ ...owner, conversationId, runId: run.runId })!;
    return { runId: run.runId, runtime, conversationId };
  }
  function open(run: Awaited<ReturnType<typeof begin>>, dispatch: () => Promise<unknown>) {
    return callCapabilityHubMCPTool({
      runtime: run.runtime,
      serverName: 'browser',
      serverConfig: config,
      operation: 'browser_open',
      arguments: {},
      runId: run.runId,
      binding: bindings.find((item) => item.operation === 'browser_open')!,
      bindings,
      lifecyclePolicy: { allowedDomains: ['browser.test'] },
      dispatch,
    });
  }
  return { owner, signal, sourceRef, reauthorizeBrowserOwner, begin, open, config, bindings };
}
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
  createBrowserRunLifecycleStop: () => async () => ({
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

it('renews separate sessions for the same owner independently', async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  mockSend.mockClear();
  const fixture = createRenewalFixture();
  const runs: Awaited<ReturnType<typeof fixture.begin>>[] = [];
  try {
    runs.push(await fixture.begin('chat-one'), await fixture.begin('chat-two'));
    const ids = ['b4f8d179-8ed2-4b14-9af9-dc5dd3cff321', '9d4bc023-36ef-4db3-a702-e3f8c3fa1f22'];
    for (const [index, run] of runs.entries()) {
      await fixture.open(run, async () => ({ structuredContent: { session_id: ids[index] } }));
    }
    expect(runs[0].runId).not.toBe(runs[1].runId);
    await jest.advanceTimersByTimeAsync(40_000);
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls.map(([source]) => source.sessionId).sort()).toEqual([...ids].sort());
    for (const [index, run] of runs.entries()) {
      expect(
        resolveBrowserUiRun({
          ...fixture.owner,
          conversationId: run.conversationId,
          runId: run.runId,
        })?.getSessionId(fixture.sourceRef),
      ).toBe(ids[index]);
      expect(fixture.reauthorizeBrowserOwner).toHaveBeenCalledWith(
        fixture.owner.actorId,
        fixture.owner.tenantId,
        run.conversationId,
      );
    }
  } finally {
    for (const run of runs) closeBrowserUiRun({ ...fixture.owner, runId: run.runId });
    await jest.advanceTimersByTimeAsync(0);
    jest.useRealTimers();
  }
});

it('reauthorizes against the conversation after an unbound session is bound', async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  mockSend.mockClear();
  const fixture = createRenewalFixture();
  let run: Awaited<ReturnType<typeof fixture.begin>> | undefined;
  try {
    run = await fixture.begin();
    await fixture.open(run, async () => ({
      structuredContent: { session_id: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321' },
    }));
    await jest.advanceTimersByTimeAsync(40_000);
    expect(fixture.reauthorizeBrowserOwner).toHaveBeenLastCalledWith('user', 'tenant', undefined);
    expect(
      await bindBrowserUiRunConversation({
        ...fixture.owner,
        runId: run.runId,
        conversationId: 'new-chat',
        signal: fixture.signal,
      }),
    ).toBe(true);
    await jest.advanceTimersByTimeAsync(40_000);
    expect(fixture.reauthorizeBrowserOwner).toHaveBeenLastCalledWith('user', 'tenant', 'new-chat');
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(
      resolveBrowserUiRun({ ...fixture.owner, runId: run.runId, conversationId: 'new-chat' }),
    ).toBe(run.runtime);
  } finally {
    if (run) closeBrowserUiRun({ ...fixture.owner, runId: run.runId });
    await jest.advanceTimersByTimeAsync(0);
    jest.useRealTimers();
  }
});

it('stops renewing when Engine reports the session has ended', async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  mockSend.mockClear();
  mockSend.mockRejectedValueOnce(new Error('BROWSER_SESSION_ENDED'));
  const fixture = createRenewalFixture();
  let run: Awaited<ReturnType<typeof fixture.begin>> | undefined;
  try {
    run = await fixture.begin('idle-chat');
    await fixture.open(run, async () => ({
      structuredContent: { session_id: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321' },
    }));
    await jest.advanceTimersByTimeAsync(40_000);
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(resolveBrowserUiRun({ ...fixture.owner, runId: run.runId })).toBeUndefined();
    await waitForBrowserUiCleanup({ ...fixture.owner, runId: run.runId });
    expect(run.runtime.hasClosedBrowserSession()).toBe(true);
    await jest.advanceTimersByTimeAsync(50_000);
    expect(mockSend).toHaveBeenCalledTimes(1);
  } finally {
    if (run) closeBrowserUiRun({ ...fixture.owner, runId: run.runId });
    await jest.advanceTimersByTimeAsync(0);
    jest.useRealTimers();
  }
});

it('does not start background renewal when close races an unfinished open', async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  mockSend.mockClear();
  const fixture = createRenewalFixture();
  let run: Awaited<ReturnType<typeof fixture.begin>> | undefined;
  let finishOpen!: (result: { structuredContent: { session_id: string } }) => void;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  try {
    run = await fixture.begin('race-chat');
    const opening = fixture.open(run, () => {
      markStarted();
      return new Promise((resolve) => {
        finishOpen = resolve;
      });
    });
    await started;
    closeBrowserUiRun({ ...fixture.owner, runId: run.runId });
    finishOpen({ structuredContent: { session_id: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321' } });
    await opening.catch(() => undefined);
    await waitForBrowserUiCleanup({ ...fixture.owner, runId: run.runId });
    await jest.advanceTimersByTimeAsync(80_000);
    expect(mockSend).not.toHaveBeenCalled();
    expect(resolveBrowserUiRun({ ...fixture.owner, runId: run.runId })).toBeUndefined();
    expect(run.runtime.hasClosedBrowserSession()).toBe(true);
  } finally {
    if (run) closeBrowserUiRun({ ...fixture.owner, runId: run.runId });
    await jest.advanceTimersByTimeAsync(0);
    jest.useRealTimers();
  }
});

it('settles a verified explicit close through the owned scheduler and Hub', async () => {
  const fixture = createRenewalFixture();
  const run = await fixture.begin('scheduler-close');
  const binding = fixture.bindings.find((item) => item.operation === 'browser_open')!;
  const closeBinding = fixture.bindings.find((item) => item.operation === 'browser_close')!;
  const errors: unknown[] = [];
  const scheduler = await getOrCreateCoordinatedBrowserScheduler({
    runtime: run.runtime,
    manager: { initializeBrowserTransport: jest.fn(async () => undefined) } as never,
    serverName: 'browser',
    serverConfig: fixture.config,
    binding,
    user: { id: fixture.owner.actorId } as never,
    options: {
      maximumLifetimeMs: 300_000,
      renewBeforeMs: 30_000,
      createTimeoutMs: 5_000,
      drainTimeoutMs: 5_000,
      cleanupTimeoutMs: 5_000,
    },
    failJob: async () => undefined,
    cleanupSignal: () => new AbortController().signal,
    reportFailure: (error) => errors.push(error),
    closeForSuspend: async () => undefined,
  });
  const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
  const evidence = {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          run_id: run.runId,
          session_id: sessionId,
          status: 'closed',
          cleanup: {
            verified: true,
            contextClosed: true,
            profileRemoved: true,
            processExitVerified: true,
            remainingPids: [],
          },
        }),
      },
    ],
  };
  const dispatch = createCapabilityHubBrowserDispatch({
    runtime: run.runtime,
    serverName: 'browser',
    serverConfig: fixture.config,
    binding,
    runId: run.runId,
    scheduler,
    dispatch: async ({ operation }) =>
      operation === 'browser_open' ? { structuredContent: { session_id: sessionId } } : evidence,
  });
  await callCapabilityHubMCPTool({
    runtime: run.runtime,
    serverName: 'browser',
    serverConfig: fixture.config,
    operation: 'browser_open',
    arguments: {},
    runId: run.runId,
    binding,
    bindings: fixture.bindings,
    dispatch,
  });
  await callCapabilityHubMCPTool({
    runtime: run.runtime,
    serverName: 'browser',
    serverConfig: fixture.config,
    operation: 'browser_close',
    arguments: { session_id: sessionId },
    runId: run.runId,
    binding: closeBinding,
    bindings: fixture.bindings,
    dispatch,
  });
  expect(run.runtime.hasClosedBrowserSession()).toBe(true);
  closeBrowserUiRun({ ...fixture.owner, runId: run.runId });
  await waitForBrowserUiCleanup({ ...fixture.owner, runId: run.runId });
  expect(scheduler.lifecycleState).toBe('ended');
  expect(errors).toEqual([]);
});

it('records verified close when viewer retires the run as the close response arrives', async () => {
  const fixture = createRenewalFixture();
  const run = await fixture.begin('viewer-close-race');
  const binding = fixture.bindings.find((item) => item.operation === 'browser_open')!;
  const closeBinding = fixture.bindings.find((item) => item.operation === 'browser_close')!;
  const errors: unknown[] = [];
  const scheduler = await getOrCreateCoordinatedBrowserScheduler({
    runtime: run.runtime,
    manager: { initializeBrowserTransport: jest.fn(async () => undefined) } as never,
    serverName: 'browser',
    serverConfig: fixture.config,
    binding,
    user: { id: fixture.owner.actorId } as never,
    options: {
      maximumLifetimeMs: 300_000,
      renewBeforeMs: 30_000,
      createTimeoutMs: 5_000,
      drainTimeoutMs: 5_000,
      cleanupTimeoutMs: 5_000,
    },
    failJob: async () => undefined,
    cleanupSignal: () => new AbortController().signal,
    reportFailure: (error) => errors.push(error),
    closeForSuspend: async () => undefined,
  });
  const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
  let retirement: Promise<void> | undefined;
  const dispatch = createCapabilityHubBrowserDispatch({
    runtime: run.runtime,
    serverName: 'browser',
    serverConfig: fixture.config,
    binding,
    runId: run.runId,
    scheduler,
    dispatch: async ({ operation }) => {
      if (operation === 'browser_open') return { structuredContent: { session_id: sessionId } };
      retirement = retireBrowserUiRunFromViewer({ ...fixture.owner, runId: run.runId });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              run_id: run.runId,
              status: 'closed',
              cleanup: {
                verified: true,
                contextClosed: true,
                profileRemoved: true,
                processExitVerified: true,
                remainingPids: [],
              },
            }),
          },
        ],
      };
    },
  });
  await callCapabilityHubMCPTool({
    runtime: run.runtime,
    serverName: 'browser',
    serverConfig: fixture.config,
    operation: 'browser_open',
    arguments: {},
    runId: run.runId,
    binding,
    bindings: fixture.bindings,
    dispatch,
  });
  await callCapabilityHubMCPTool({
    runtime: run.runtime,
    serverName: 'browser',
    serverConfig: fixture.config,
    operation: 'browser_close',
    arguments: { session_id: sessionId },
    runId: run.runId,
    binding: closeBinding,
    bindings: fixture.bindings,
    dispatch,
  });
  await retirement;
  await waitForBrowserUiCleanup({ ...fixture.owner, runId: run.runId });
  expect(run.runtime.hasClosedBrowserSession()).toBe(true);
  expect(scheduler.lifecycleState).toBe('ended');
  expect(errors).toEqual([]);
});
