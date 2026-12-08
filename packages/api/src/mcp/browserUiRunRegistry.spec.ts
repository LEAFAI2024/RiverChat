import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import {
  beginBrowserUiRun,
  bindBrowserUiRunConversation,
  closeBrowserUiRun,
  clearBrowserUiRunCloseError,
  findBoundBrowserUiRun,
  getBrowserUiConversationStatus,
  getBrowserUiConversationStatusForActor,
  getBoundBrowserUiRunStatus,
  getBrowserUiRunOwnerForActor,
  recoverFailedBrowserUiCleanup,
  resolveBrowserUiRun,
  setBrowserUiRunCloseStatus,
  waitForBrowserUiCleanup,
} from './browserUiRunRegistry';
import { createBrowserRunCleanupRecoveryReceipt } from './browserRunRecoveryReceipt';

jest.mock('./capabilityHubRuntime', () => ({
  createCapabilityHubMCPRuntime: ({ runId }: { runId: string }) => {
    const runtime = {
      runId,
      hasClosedBrowserSession: jest.fn().mockReturnValue(false),
      getViewerAccessState: jest.fn().mockReturnValue({ revision: 1, revoked: false }),
      revokeViewerAuthorization: jest.fn().mockReturnValue(1),
      getActiveViewerSession: jest
        .fn()
        .mockReturnValue({ sourceRef: 'source', sessionId: 'session' }),
      getViewerSource: jest.fn().mockReturnValue({ url: 'http://browser/mcp' }),
      registerBrowserLifecycleCloser: jest.fn(),
      observeBrowserSessionOpened: jest.fn(),
      endRun: jest.fn().mockResolvedValue(undefined),
      cancelUnconfirmedBrowserOpen: jest.fn().mockResolvedValue(undefined),
      retryBrowserTerminalCleanup: jest.fn(),
      adoptRecoveredBrowserClose: jest.fn(),
      bindBrowserConversation: jest.fn().mockResolvedValue(true),
    };
    runtime.endRun.mockImplementation(async () => {
      runtime.hasClosedBrowserSession.mockReturnValue(true);
    });
    return runtime;
  },
}));
jest.mock('./viewerRegistry', () => ({ registerBrowserViewerRuntime: () => jest.fn() }));
it('keeps a Browser run bound to its authorized Project scope', async () => {
  const owner = {
    tenantId: 'project-tenant',
    actorId: 'project-user',
    conversationId: 'project-chat',
    projectId: '764',
  };
  const runId = 'project-scoped-run';
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        sessionLifetime: 'until_closed',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  try {
    await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'project-open',
      signal: new AbortController().signal,
      bindToConversation: true,
      authorizeBrowserProject: jest.fn().mockResolvedValue(true),
    });
    const runtime = resolveBrowserUiRun({ ...owner, runId });
    expect(runtime).toBeDefined();
    expect(resolveBrowserUiRun({ ...owner, projectId: 'other-project', runId })).toBeUndefined();
    expect(findBoundBrowserUiRun({ ...owner, projectId: 'other-project' })).toBeUndefined();
    expect(getBrowserUiConversationStatus({ ...owner, projectId: 'other-project' })).toBe('idle');
    expect(getBoundBrowserUiRunStatus({ ...owner, projectId: 'other-project' })).toBe('idle');
    await expect(
      Promise.resolve().then(() =>
        beginBrowserUiRun({
          ...owner,
          projectId: 'other-project',
          composition,
          requestId: 'project-switch-open',
          signal: new AbortController().signal,
          bindToConversation: true,
          authorizeBrowserProject: jest.fn().mockResolvedValue(true),
        }),
      ),
    ).rejects.toThrow('BROWSER_RUN_ENDING');
    jest.mocked(runtime!.endRun).mockImplementation(async () => {
      jest.mocked(runtime!.hasClosedBrowserSession).mockReturnValue(true);
    });
    closeBrowserUiRun({ ...owner, runId });
    await waitForBrowserUiCleanup({ runId, tenantId: owner.tenantId, actorId: owner.actorId });
    expect(getBrowserUiConversationStatus(owner)).toBe('ended');
    expect(getBrowserUiConversationStatus({ ...owner, projectId: 'other-project' })).toBe('idle');
  } finally {
    closeBrowserUiRun({ ...owner, runId });
  }
});

it('reports the server-owned Browser lifecycle for a conversation', async () => {
  const owner = {
    tenantId: 'status-tenant',
    actorId: 'status-user',
    conversationId: 'status-chat',
  };
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId: 'status-run',
        policyRevision: 'policy',
        sessionLifetime: 'until_closed',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  try {
    expect(getBrowserUiConversationStatus(owner)).toBe('idle');
    await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'status-request',
      signal: new AbortController().signal,
      bindToConversation: true,
    });
    expect(getBrowserUiConversationStatus(owner)).toBe('session-open');
    expect(setBrowserUiRunCloseStatus({ runId: 'status-run', ...owner, status: 'ending' })).toBe(
      true,
    );
    expect(getBrowserUiConversationStatus(owner)).toBe('ending');
    expect(setBrowserUiRunCloseStatus({ runId: 'status-run', ...owner, status: 'error' })).toBe(
      true,
    );
    expect(getBrowserUiConversationStatus(owner)).toBe('error');
    expect(clearBrowserUiRunCloseError({ runId: 'status-run', ...owner })).toBe(true);
    expect(getBrowserUiConversationStatus(owner)).toBe('session-open');
    setBrowserUiRunCloseStatus({ runId: 'status-run', ...owner, status: 'ending' });
    expect(resolveBrowserUiRun({ ...owner, runId: 'status-run' })).toBeUndefined();
    await expect(
      Promise.resolve().then(() =>
        beginBrowserUiRun({
          ...owner,
          composition,
          requestId: 'status-reopen',
          signal: new AbortController().signal,
          bindToConversation: true,
        }),
      ),
    ).rejects.toThrow('BROWSER_RUN_ENDING');
    const runtime = resolveBrowserUiRun({ ...owner, runId: 'status-run', allowClosing: true })!;
    (runtime.hasClosedBrowserSession as jest.Mock).mockReturnValue(true);
    await expect(
      Promise.resolve().then(() =>
        beginBrowserUiRun({
          ...owner,
          composition,
          requestId: 'status-reopen-after-engine-close',
          signal: new AbortController().signal,
          bindToConversation: true,
        }),
      ),
    ).rejects.toThrow('BROWSER_RUN_ENDING');
    expect(getBrowserUiConversationStatus(owner)).toBe('ended');
    const cleanup = waitForBrowserUiCleanup({
      runId: 'status-run',
      tenantId: owner.tenantId,
      actorId: owner.actorId,
    });
    await cleanup;
    expect(getBrowserUiConversationStatus(owner)).toBe('ended');
  } finally {
    closeBrowserUiRun({ ...owner, runId: 'status-run' });
  }
});

it('preserves a Browser UI session beyond the former lease and closes only on explicit request', async () => {
  jest.useFakeTimers();
  const owner = {
    tenantId: 'persistent-tenant',
    actorId: 'persistent-user',
    conversationId: 'persistent-chat',
  };
  const runtimeEnd = jest.fn().mockResolvedValue(undefined);
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId: 'persistent-run',
        sessionLifetime: 'until_closed',
        policyRevision: 'policy',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  try {
    const receipt = await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'persistent-open',
      signal: new AbortController().signal,
      bindToConversation: true,
    });
    const runtime = resolveBrowserUiRun({ ...owner, runId: receipt.runId })!;
    runtimeEnd.mockImplementation(async () => {
      jest.mocked(runtime.hasClosedBrowserSession).mockReturnValue(true);
    });
    jest.mocked(runtime.endRun).mockImplementation(runtimeEnd);
    jest.advanceTimersByTime(3_700_000);
    expect(receipt).toMatchObject({
      sessionLifetime: 'until_closed',
      openedAt: expect.any(String),
    });
    expect(getBrowserUiConversationStatus(owner)).toBe('session-open');
    expect(resolveBrowserUiRun({ ...owner, runId: receipt.runId })).toBe(runtime);
    expect(runtimeEnd).not.toHaveBeenCalled();
    closeBrowserUiRun({ ...owner, runId: receipt.runId });
    await waitForBrowserUiCleanup({
      runId: receipt.runId,
      tenantId: owner.tenantId,
      actorId: owner.actorId,
    });
    expect(runtimeEnd).toHaveBeenCalledTimes(1);
  } finally {
    closeBrowserUiRun({ ...owner, runId: 'persistent-run' });
    jest.useRealTimers();
  }
});
it('creates a new run after the prior browser is confirmed closed', async () => {
  const owner = { tenantId: 'tenant', actorId: 'user', conversationId: 'closed-chat' };
  const beginRun = jest
    .fn()
    .mockResolvedValueOnce({
      decision: 'allow',
      source: 'browser_ui',
      runId: 'closed-run',
      policyRevision: 'policy',
      sessionLifetime: 'until_closed',
    })
    .mockResolvedValueOnce({
      decision: 'allow',
      source: 'browser_ui',
      runId: 'replacement-run',
      policyRevision: 'policy',
      sessionLifetime: 'until_closed',
    });
  const composition = {
    port: { beginRun },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  const input = {
    ...owner,
    composition,
    initialize: async () => ({}),
    signal: new AbortController().signal,
  };
  try {
    await beginBrowserUiRun({ ...input, requestId: 'open' });
    const old = resolveBrowserUiRun({ ...owner, runId: 'closed-run' })!;
    (old.hasClosedBrowserSession as jest.Mock).mockReturnValue(true);
    let resolveCleanup!: () => void;
    (old.cancelUnconfirmedBrowserOpen as jest.Mock).mockReturnValue(
      new Promise<void>((resolve) => {
        resolveCleanup = resolve;
      }),
    );
    await expect(
      Promise.resolve().then(() => beginBrowserUiRun({ ...input, requestId: 'reopen' })),
    ).rejects.toThrow('BROWSER_RUN_ENDING');
    expect(beginRun).toHaveBeenCalledTimes(1);
    const cleanup = waitForBrowserUiCleanup({
      runId: 'closed-run',
      tenantId: owner.tenantId,
      actorId: owner.actorId,
    });
    expect(cleanup).toBeDefined();
    resolveCleanup();
    await cleanup;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(
      beginBrowserUiRun({ ...input, requestId: 'reopen-after-cleanup' }),
    ).resolves.toMatchObject({
      runId: 'replacement-run',
    });
    expect(resolveBrowserUiRun({ ...owner, runId: 'closed-run' })).toBeUndefined();
    expect(closeBrowserUiRun({ ...owner, runId: 'closed-run' })).toBe(true);
    expect(closeBrowserUiRun({ ...owner, actorId: 'another-user', runId: 'closed-run' })).toBe(
      false,
    );
    expect(closeBrowserUiRun({ ...owner, tenantId: 'another-tenant', runId: 'closed-run' })).toBe(
      false,
    );
    expect(closeBrowserUiRun({ ...owner, runId: 'unknown-run' })).toBe(false);
    const later = Date.now() + 60 * 60_000 + 1;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
    try {
      expect(closeBrowserUiRun({ ...owner, runId: 'closed-run' })).toBe(false);
    } finally {
      clock.mockRestore();
    }
    expect(old.endRun).toHaveBeenCalled();
    expect(beginRun).toHaveBeenCalledTimes(2);
  } finally {
    closeBrowserUiRun({ ...owner, runId: 'replacement-run' });
    closeBrowserUiRun({ ...owner, runId: 'closed-run' });
  }
});

it('blocks an unbound start while same-scope Browser cleanup is pending', async () => {
  const owner = { tenantId: 'unbound-tenant', actorId: 'unbound-user' };
  const beginRun = jest
    .fn()
    .mockResolvedValueOnce({
      decision: 'allow',
      source: 'browser_ui',
      runId: 'unbound-run',
      policyRevision: 'policy',
      sessionLifetime: 'until_closed',
    })
    .mockResolvedValueOnce({
      decision: 'allow',
      source: 'browser_ui',
      runId: 'unbound-after-cleanup',
      policyRevision: 'policy',
      sessionLifetime: 'until_closed',
    });
  const composition = {
    port: { beginRun },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  const input = {
    ...owner,
    composition,
    requestId: 'unbound-open',
    signal: new AbortController().signal,
  };
  try {
    await beginBrowserUiRun(input);
    const runtime = resolveBrowserUiRun({ ...owner, runId: 'unbound-run' })!;
    let resolveCleanup!: () => void;
    (runtime.cancelUnconfirmedBrowserOpen as jest.Mock).mockReturnValue(
      new Promise<void>((resolve) => {
        resolveCleanup = resolve;
      }),
    );
    expect(closeBrowserUiRun({ ...owner, runId: 'unbound-run' })).toBe(true);
    await expect(
      Promise.resolve().then(() =>
        beginBrowserUiRun({ ...input, requestId: 'unbound-open-during-cleanup' }),
      ),
    ).rejects.toThrow('BROWSER_RUN_ENDING');
    expect(beginRun).toHaveBeenCalledTimes(1);

    const cleanup = waitForBrowserUiCleanup({
      runId: 'unbound-run',
      ...owner,
    });
    expect(cleanup).toBeDefined();
    (runtime.hasClosedBrowserSession as jest.Mock).mockReturnValue(true);
    resolveCleanup();
    await cleanup;
    await new Promise<void>((resolve) => setImmediate(resolve));

    await expect(
      beginBrowserUiRun({ ...input, requestId: 'unbound-open-after-cleanup' }),
    ).resolves.toMatchObject({ runId: 'unbound-after-cleanup' });
    expect(beginRun).toHaveBeenCalledTimes(2);
  } finally {
    closeBrowserUiRun({ ...owner, runId: 'unbound-run' });
    closeBrowserUiRun({ ...owner, runId: 'unbound-after-cleanup' });
  }
});

it('shares one opening across repeated requests even when the first requester leaves', async () => {
  const beginRun = jest.fn().mockResolvedValue({
    decision: 'allow',
    source: 'browser_ui',
    runId: 'shared-browser-run',
    policyRevision: 'policy',
    sessionLifetime: 'until_closed',
  });
  const composition = {
    port: { beginRun },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  const owner = { tenantId: 'tenant', actorId: 'user', conversationId: 'chat' };
  const firstRequest = new AbortController();
  const firstAllocated = jest.fn();
  const secondAllocated = jest.fn();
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
      onRunAllocated: firstAllocated,
    });
    await started;
    expect(findBoundBrowserUiRun(owner)).toBe('shared-browser-run');
    expect(findBoundBrowserUiRun({ ...owner, actorId: 'other' })).toBeUndefined();
    expect(findBoundBrowserUiRun({ ...owner, conversationId: 'other' })).toBeUndefined();
    firstRequest.abort();
    const second = beginBrowserUiRun({
      ...owner,
      composition,
      initialize,
      requestId: 'second',
      signal: new AbortController().signal,
      onRunAllocated: secondAllocated,
    });
    finishOpen();
    const [left, right] = await Promise.all([first, second]);
    expect(left).toEqual(right);
    expect(right.runId).toBe('shared-browser-run');
    expect(firstAllocated).toHaveBeenCalledWith('shared-browser-run');
    expect(secondAllocated).toHaveBeenCalledWith('shared-browser-run');
    expect(beginRun).toHaveBeenCalledTimes(1);
    expect(initialize).toHaveBeenCalledTimes(1);
  } finally {
    finishOpen();
    closeBrowserUiRun({ ...owner, runId: 'shared-browser-run' });
    expect(closeBrowserUiRun({ ...owner, runId: 'shared-browser-run' })).toBe(false);
  }
});

it('reuses the run after its first Engine reply is lost and attaches it to the new chat', async () => {
  const runId = 'unconfirmed-browser-run';
  const beginRun = jest.fn().mockResolvedValue({
    decision: 'allow',
    source: 'browser_ui',
    runId,
    policyRevision: 'policy',
    sessionLifetime: 'until_closed',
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
    expect(resolveBrowserUiRun({ ...chat, runId })).toBeUndefined();
    await expect(bindBrowserUiRunConversation({ ...chat, runId, signal })).resolves.toBe(true);
    expect(resolveBrowserUiRun({ ...chat, runId })).toMatchObject({ runId });
    await expect(
      bindBrowserUiRunConversation({ ...chat, actorId: 'other', runId, signal }),
    ).resolves.toBe(false);
    await expect(
      bindBrowserUiRunConversation({ ...chat, conversationId: 'other-chat', runId, signal }),
    ).resolves.toBe(false);
    await expect(
      beginBrowserUiRun({ ...chat, composition, initialize, requestId: 'reopen', signal }),
    ).resolves.toMatchObject({ runId });
    expect(beginRun).toHaveBeenCalledTimes(1);
    expect(initialize.mock.calls.map(([attemptRunId]) => attemptRunId)).toEqual([
      runId,
      runId,
      runId,
    ]);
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
    sessionLifetime: 'until_closed',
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

it('reserves the conversation while a trusted Hub binding is in flight', async () => {
  const owner = { tenantId: 'tenant', actorId: 'user' };
  const signal = new AbortController().signal;
  const runId = 'binding-run';
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        sessionLifetime: 'until_closed',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  let finish!: (value: boolean) => void;
  try {
    await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'open',
      signal,
      initialize: async () => ({}),
    });
    const runtime = resolveBrowserUiRun({ ...owner, runId })!;
    (runtime.bindBrowserConversation as jest.Mock).mockReturnValue(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    );
    const pending = bindBrowserUiRunConversation({
      ...owner,
      runId,
      conversationId: 'new-chat',
      signal,
    });
    expect(() =>
      beginBrowserUiRun({
        ...owner,
        conversationId: 'new-chat',
        composition,
        requestId: 'second',
        signal,
        initialize: async () => ({}),
      }),
    ).toThrow('BROWSER_RUN_UNAVAILABLE');
    await Promise.resolve();
    finish(true);
    await expect(pending).resolves.toBe(true);
    expect(resolveBrowserUiRun({ ...owner, runId, conversationId: 'new-chat' })).toBe(runtime);
  } finally {
    finish?.(false);
    closeBrowserUiRun({ ...owner, runId });
  }
});

it('binds an existing Browser session without any lifetime renewal', async () => {
  jest.useFakeTimers();
  const owner = { tenantId: 'bind-tenant', actorId: 'bind-user' };
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId: 'bind-run',
        sessionLifetime: 'until_closed',
        policyRevision: 'policy',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  try {
    const receipt = await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'unbound',
      signal: new AbortController().signal,
    });
    const runtime = resolveBrowserUiRun({ ...owner, runId: receipt.runId })!;
    const bind = bindBrowserUiRunConversation({
      ...owner,
      runId: receipt.runId,
      conversationId: 'bound-chat',
      signal: new AbortController().signal,
    });
    jest.advanceTimersByTime(3_700_000);
    await expect(bind).resolves.toBe(true);
    expect(runtime.bindBrowserConversation).toHaveBeenCalledWith(
      'bound-chat',
      'policy',
      expect.any(AbortSignal),
    );
    expect(getBrowserUiConversationStatus({ ...owner, conversationId: 'bound-chat' })).toBe(
      'session-open',
    );
  } finally {
    closeBrowserUiRun({ ...owner, runId: 'bind-run' });
    jest.useRealTimers();
  }
});
it('reports a closed Engine session without performing cleanup from the status read', async () => {
  const owner = { tenantId: 'status-tenant', actorId: 'status-user' };
  const runId = 'status-read-run';
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        sessionLifetime: 'until_closed',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  const receipt = await beginBrowserUiRun({
    ...owner,
    conversationId: 'status-chat',
    composition,
    requestId: 'status-read',
    bindToConversation: true,
    signal: new AbortController().signal,
  });
  const runtime = resolveBrowserUiRun({ ...owner, runId: receipt.runId })!;
  (runtime.hasClosedBrowserSession as jest.Mock).mockReturnValue(true);

  expect(
    getBrowserUiConversationStatusForActor({
      actorId: owner.actorId,
      tenantId: owner.tenantId,
      conversationId: 'status-chat',
    }),
  ).toBe('ended');
  expect(findBoundBrowserUiRun({ ...owner, conversationId: 'status-chat' })).toBe(runId);
  expect(getBoundBrowserUiRunStatus({ ...owner, conversationId: 'status-chat' })).toBe('ended');
  expect(runtime.endRun).not.toHaveBeenCalled();
  expect(resolveBrowserUiRun({ ...owner, runId })).toBe(runtime);
  closeBrowserUiRun({ ...owner, runId });
});

it.each([
  ['timeout', new Error('request timed out')],
  ['upstream unavailable', new Error('upstream returned 503')],
])(
  'preserves an already-open Browser session when reinitialization fails with %s',
  async (_case, failure) => {
    const owner = {
      tenantId: 'preserve-session-tenant',
      actorId: 'preserve-session-user',
      conversationId: 'preserve-session-chat',
    };
    const runId = 'preserve-session-run';
    const composition = {
      port: {
        beginRun: jest.fn().mockResolvedValue({
          decision: 'allow',
          source: 'browser_ui',
          runId,
          policyRevision: 'policy',
          sessionLifetime: 'until_closed',
        }),
      },
      createCleanupSignal: () => new AbortController().signal,
    } as unknown as CapabilityHubMCPComposition;
    const open = jest.fn().mockResolvedValue({});

    try {
      await beginBrowserUiRun({
        ...owner,
        composition,
        requestId: 'initial-open',
        signal: new AbortController().signal,
        bindToConversation: true,
        initialize: open,
      });
      const runtime = resolveBrowserUiRun({ ...owner, runId })!;
      const activeSession = runtime.getActiveViewerSession();
      expect(activeSession).toBeDefined();

      const reinitialize = jest.fn().mockRejectedValue(failure);
      await expect(
        beginBrowserUiRun({
          ...owner,
          composition,
          requestId: 'reinitialize-existing',
          signal: new AbortController().signal,
          bindToConversation: true,
          initialize: reinitialize,
        }),
      ).rejects.toBe(failure);

      expect(reinitialize).toHaveBeenCalledWith(runId, expect.any(AbortSignal));
      expect(resolveBrowserUiRun({ ...owner, runId })).toBe(runtime);
      expect(runtime.getActiveViewerSession()).toBe(activeSession);
      expect(runtime.endRun).not.toHaveBeenCalled();
      expect(runtime.cancelUnconfirmedBrowserOpen).not.toHaveBeenCalled();
    } finally {
      closeBrowserUiRun({ ...owner, runId });
    }
  },
);
it('records a close receipt only after the retired owner session cleanup is verified', async () => {
  jest.useFakeTimers();
  const owner = { tenantId: 'tenant', actorId: 'user', conversationId: 'cleanup-chat' };
  const runId = 'cleanup-run';
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        sessionLifetime: 'until_closed',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  let finish!: () => void;
  try {
    await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'open',
      signal: new AbortController().signal,
      initialize: async () => ({}),
    });
    const runtime = resolveBrowserUiRun({ ...owner, runId })!;
    (runtime.endRun as jest.Mock).mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    expect(closeBrowserUiRun({ ...owner, runId })).toBe(true);
    expect(closeBrowserUiRun({ ...owner, runId })).toBe(false);
    expect(waitForBrowserUiCleanup({ ...owner, actorId: 'other', runId })).toBeUndefined();
    const pending = waitForBrowserUiCleanup({ ...owner, runId });
    expect(pending).toBeDefined();
    (runtime.hasClosedBrowserSession as jest.Mock).mockReturnValue(true);
    finish();
    await pending;
    expect(closeBrowserUiRun({ ...owner, runId })).toBe(true);
  } finally {
    finish?.();
    jest.useRealTimers();
  }
});

it('retries failed cleanup only for the original owner and records a verified receipt', async () => {
  const owner = { tenantId: 'tenant-retry', actorId: 'user-retry', conversationId: 'retry-chat' };
  const runId = 'retry-cleanup-run';
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        sessionLifetime: 'until_closed',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  await beginBrowserUiRun({
    ...owner,
    composition,
    requestId: 'open',
    signal: new AbortController().signal,
    initialize: async () => ({}),
  });
  const runtime = resolveBrowserUiRun({ ...owner, runId })!;
  (runtime.endRun as jest.Mock).mockRejectedValue(new Error('cleanup failed'));
  (runtime.retryBrowserTerminalCleanup as jest.Mock).mockImplementation(async () => {
    (runtime.hasClosedBrowserSession as jest.Mock).mockReturnValue(true);
  });
  expect(closeBrowserUiRun({ ...owner, runId })).toBe(true);
  expect(waitForBrowserUiCleanup({ ...owner, actorId: 'other', runId })).toBeUndefined();
  await expect(waitForBrowserUiCleanup({ ...owner, runId })).rejects.toThrow('cleanup failed');
  await waitForBrowserUiCleanup({ ...owner, runId });
  expect(runtime.retryBrowserTerminalCleanup).toHaveBeenCalledTimes(1);
  expect(closeBrowserUiRun({ ...owner, runId })).toBe(true);
});

it('keeps unverified close ownership available after two hours and recovers only with a verified receipt', async () => {
  const owner = {
    tenantId: 'unknown-close-tenant',
    actorId: 'unknown-close-user',
    conversationId: 'unknown-close-chat',
  };
  const runId = 'unknown-close-run';
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        sessionLifetime: 'until_closed',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  await beginBrowserUiRun({
    ...owner,
    composition,
    requestId: 'open',
    signal: new AbortController().signal,
    bindToConversation: true,
  });
  const runtime = resolveBrowserUiRun({ ...owner, runId })!;
  jest.mocked(runtime.endRun).mockImplementation(async () => undefined);
  closeBrowserUiRun({ ...owner, runId });
  await expect(waitForBrowserUiCleanup({ ...owner, runId })).rejects.toThrow(
    'BROWSER_CLEANUP_UNVERIFIED',
  );
  expect(runtime.endRun).toHaveBeenCalledWith('completed', expect.any(AbortSignal));
  expect(getBrowserUiConversationStatus(owner)).toBe('error');
  const later = Date.now() + 2 * 60 * 60_000;
  const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
  try {
    expect(getBrowserUiRunOwnerForActor({ runId, actorId: owner.actorId })).toEqual({
      tenantId: owner.tenantId,
      actorId: owner.actorId,
      conversationId: owner.conversationId,
    });
    expect(getBrowserUiRunOwnerForActor({ runId, actorId: 'other' })).toBeUndefined();
    jest.mocked(runtime.retryBrowserTerminalCleanup).mockImplementation(async () => {
      jest.mocked(runtime.hasClosedBrowserSession).mockReturnValue(true);
    });
    await waitForBrowserUiCleanup({ ...owner, runId });
    expect(closeBrowserUiRun({ ...owner, runId })).toBe(true);
  } finally {
    clock.mockRestore();
  }
});

it('single-flights verified recovery and keeps the fence until transport disposal succeeds', async () => {
  const owner = {
    tenantId: 'recovery-tenant',
    actorId: 'recovery-user',
    conversationId: 'recovery-chat',
  };
  const runId = 'recovery-run';
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        sessionLifetime: 'until_closed',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  await beginBrowserUiRun({
    ...owner,
    composition,
    requestId: 'recovery-open',
    signal: new AbortController().signal,
    bindToConversation: true,
  });
  const runtime = resolveBrowserUiRun({ ...owner, runId })!;
  jest.mocked(runtime.endRun).mockRejectedValue(new Error('stale Engine session'));
  expect(closeBrowserUiRun({ ...owner, runId })).toBe(true);
  await expect(waitForBrowserUiCleanup({ ...owner, runId })).rejects.toThrow(
    'stale Engine session',
  );

  const receipt = createBrowserRunCleanupRecoveryReceipt({
    status: 'closed',
    runId,
    tenantId: owner.tenantId,
    actorId: owner.actorId,
    sourceRef: 'source',
    sourceRevision: 'revision',
    sessionId: 'session',
    cleanup: {
      verified: true,
      contextClosed: true,
      profileRemoved: true,
      processExitVerified: true,
      remainingPids: [],
    },
  });
  jest.mocked(runtime.adoptRecoveredBrowserClose).mockImplementation(async () => {
    jest.mocked(runtime.hasClosedBrowserSession).mockReturnValue(true);
  });
  jest
    .mocked(runtime.retryBrowserTerminalCleanup)
    .mockRejectedValueOnce(new Error('transport disposal failed'))
    .mockResolvedValueOnce(undefined);
  const recover = jest.fn().mockResolvedValue(receipt);
  const input = {
    runId,
    tenantId: owner.tenantId,
    actorId: owner.actorId,
    signal: new AbortController().signal,
    recover,
  };
  const first = recoverFailedBrowserUiCleanup(input);
  const second = recoverFailedBrowserUiCleanup(input);
  expect(first).toBe(second);
  await expect(first).rejects.toThrow('transport disposal failed');

  expect(recover).toHaveBeenCalledTimes(1);
  expect(runtime.adoptRecoveredBrowserClose).toHaveBeenCalledWith({
    receipt,
    signal: expect.any(AbortSignal),
  });
  expect(runtime.retryBrowserTerminalCleanup).toHaveBeenCalledTimes(1);
  expect(closeBrowserUiRun({ ...owner, runId })).toBe(false);
  await waitForBrowserUiCleanup({ ...owner, runId });
  expect(runtime.retryBrowserTerminalCleanup).toHaveBeenCalledTimes(2);
  expect(getBrowserUiConversationStatus(owner)).toBe('ended');
  expect(closeBrowserUiRun({ ...owner, runId })).toBe(true);
});

it('records failed initialization as failed while still cancelling and verifying its cleanup', async () => {
  const owner = {
    tenantId: 'initial-failure-tenant',
    actorId: 'initial-failure-user',
    conversationId: 'initial-failure-chat',
  };
  const runId = 'initial-failure-run';
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        sessionLifetime: 'until_closed',
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  let runtime: ReturnType<typeof resolveBrowserUiRun>;
  await expect(
    beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'open',
      signal: new AbortController().signal,
      initialize: async () => {
        runtime = resolveBrowserUiRun({ ...owner, runId });
        throw new Error('initialization failed');
      },
    }),
  ).rejects.toThrow('initialization failed');
  await waitForBrowserUiCleanup({ ...owner, runId });
  expect(runtime!.cancelUnconfirmedBrowserOpen).toHaveBeenCalledWith(
    'failed',
    expect.any(AbortSignal),
  );
  expect(runtime!.endRun).toHaveBeenCalledWith('failed', expect.any(AbortSignal));
});
