import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import { beginBrowserUiRun, closeBrowserUiRun, resolveBrowserUiRun } from './browserUiRunRegistry';

jest.mock('./capabilityHubRuntime', () => ({
  createCapabilityHubMCPRuntime: ({ runId }: { runId: string }) => ({
    runId,
    endRun: jest.fn().mockResolvedValue(undefined),
  }),
}));
jest.mock('./viewerRegistry', () => ({ registerBrowserViewerRuntime: () => jest.fn() }));

it('shares one opening across repeated requests even when the first requester leaves', async () => {
  const beginRun = jest.fn().mockResolvedValue({
    decision: 'allow',
    source: 'browser_ui',
    runId: 'shared-browser-run',
    policyRevision: 'policy',
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const composition = {
    port: { beginRun },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  const owner = { tenantId: 'tenant', actorId: 'user', conversationId: 'chat' };
  const firstRequest = new AbortController();
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let finishOpen!: () => void;
  const open = new Promise<void>((resolve) => {
    finishOpen = resolve;
  });
  const initialize = jest.fn(async (_runId: string, signal: AbortSignal) => {
    markStarted();
    await open;
    signal.throwIfAborted();
    return {};
  });
  try {
    const first = beginBrowserUiRun({
      ...owner,
      composition,
      initialize,
      requestId: 'first',
      signal: firstRequest.signal,
    });
    await started;
    firstRequest.abort();
    const second = beginBrowserUiRun({
      ...owner,
      composition,
      initialize,
      requestId: 'second',
      signal: new AbortController().signal,
    });
    finishOpen();
    const [left, right] = await Promise.all([first, second]);
    expect(left).toEqual(right);
    expect(right.runId).toBe('shared-browser-run');
    expect(beginRun).toHaveBeenCalledTimes(1);
    expect(initialize).toHaveBeenCalledTimes(1);
  } finally {
    finishOpen();
    closeBrowserUiRun({ ...owner, runId: 'shared-browser-run' });
  }
});

it('reuses the run after its first Engine reply is lost and attaches it to the new chat', async () => {
  const runId = 'unconfirmed-browser-run';
  const beginRun = jest.fn().mockResolvedValue({
    decision: 'allow',
    source: 'browser_ui',
    runId,
    policyRevision: 'policy',
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const composition = {
    port: { beginRun },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  const owner = { tenantId: 'tenant', actorId: 'user' };
  const signal = new AbortController().signal;
  const initialize = jest
    .fn()
    .mockRejectedValueOnce(new Error('BROWSER_OPEN_RESULT_UNCONFIRMED'))
    .mockResolvedValueOnce({});
  try {
    await expect(
      beginBrowserUiRun({ ...owner, composition, initialize, requestId: 'first', signal }),
    ).rejects.toThrow('BROWSER_OPEN_RESULT_UNCONFIRMED');
    await expect(
      beginBrowserUiRun({ ...owner, composition, initialize, requestId: 'retry', signal }),
    ).resolves.toMatchObject({ runId });
    const chat = { ...owner, conversationId: 'new-chat' };
    expect(resolveBrowserUiRun({ ...chat, runId })).toMatchObject({ runId });
    await expect(
      beginBrowserUiRun({ ...chat, composition, initialize, requestId: 'reopen', signal }),
    ).resolves.toMatchObject({ runId });
    expect(beginRun).toHaveBeenCalledTimes(1);
    expect(initialize.mock.calls.map(([attemptRunId]) => attemptRunId)).toEqual([runId, runId]);
  } finally {
    closeBrowserUiRun({ ...owner, runId });
  }
});

it('uses the conversation browser run reserved by the agent when the Viewer opens', async () => {
  const runId = 'agent-started-browser';
  const beginRun = jest.fn().mockResolvedValue({
    decision: 'allow',
    source: 'browser_ui',
    runId,
    policyRevision: 'policy',
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const composition = {
    port: { beginRun },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  const input = {
    tenantId: 'tenant',
    actorId: 'user',
    conversationId: 'agent-chat',
    composition,
    signal: new AbortController().signal,
  };
  const initialize = jest.fn().mockResolvedValue({});
  try {
    await expect(
      beginBrowserUiRun({ ...input, requestId: 'agent', bindToConversation: true }),
    ).resolves.toMatchObject({ runId });
    await expect(
      beginBrowserUiRun({ ...input, requestId: 'viewer', initialize }),
    ).resolves.toMatchObject({ runId });
    expect(beginRun).toHaveBeenCalledTimes(1);
    expect(initialize).not.toHaveBeenCalled();
  } finally {
    closeBrowserUiRun({ ...input, runId });
  }
});
