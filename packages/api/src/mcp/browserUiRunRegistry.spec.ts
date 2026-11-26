import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import {
  beginBrowserUiRun,
  activateBrowserUiRenewal,
  bindBrowserUiRunConversation,
  closeBrowserUiRun,
  clearBrowserUiRunCloseError,
  findBoundBrowserUiRun,
  getBrowserUiConversationStatus,
  getBoundBrowserUiRunStatus,
  resolveBrowserUiRun,
  renewBrowserUiRun,
  setBrowserUiRunCloseStatus,
  waitForBrowserUiCleanup,
} from './browserUiRunRegistry';

jest.mock('./capabilityHubRuntime', () => ({
  createCapabilityHubMCPRuntime: ({ runId }: { runId: string }) => ({
    runId,
    hasClosedBrowserSession: jest.fn().mockReturnValue(false),
    getActiveViewerSession: jest
      .fn()
      .mockReturnValue({ sourceRef: 'source', sessionId: 'session' }),
    getViewerSource: jest.fn().mockReturnValue({ url: 'http://browser/mcp' }),
    registerBrowserLifecycleCloser: jest.fn(),
    observeBrowserSessionOpened: jest.fn(),
    getBrowserRenewalPolicy: jest.fn().mockReturnValue({ allowedDomains: ['browser.test'] }),
    endRun: jest.fn().mockResolvedValue(undefined),
    cancelUnconfirmedBrowserOpen: jest.fn().mockResolvedValue(undefined),
    retryBrowserTerminalCleanup: jest.fn(),
    bindBrowserConversation: jest.fn().mockResolvedValue(true),
  }),
}));
jest.mock('./viewerRegistry', () => ({ registerBrowserViewerRuntime: () => jest.fn() }));
const mockRenewLease = jest.fn();
jest.mock('./viewerClient', () => ({
  createBrowserViewerClient: () => ({ renewLease: mockRenewLease }),
}));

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
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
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
    expect(
      resolveBrowserUiRun({ ...owner, projectId: 'other-project', runId }),
    ).toBeUndefined();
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
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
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
    expect(getBrowserUiConversationStatus(owner)).toBe('ending');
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

it('keeps an explicit close available after its run lease expires', async () => {
  jest.useFakeTimers();
  const owner = {
    tenantId: 'closing-tenant',
    actorId: 'closing-user',
    conversationId: 'closing-chat',
  };
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId: 'closing-run',
        policyRevision: 'policy',
        leaseExpiresAt: new Date(Date.now() + 1000).toISOString(),
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  try {
    await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'closing-request',
      signal: new AbortController().signal,
      bindToConversation: true,
    });
    setBrowserUiRunCloseStatus({ runId: 'closing-run', ...owner, status: 'ending' });
    jest.advanceTimersByTime(1500);

    expect(getBrowserUiConversationStatus(owner)).toBe('ending');
    expect(resolveBrowserUiRun({ ...owner, runId: 'closing-run' })).toBeUndefined();
    expect(
      resolveBrowserUiRun({ ...owner, runId: 'closing-run', allowClosing: true }),
    ).toBeDefined();

    closeBrowserUiRun({ ...owner, runId: 'closing-run' });
    await waitForBrowserUiCleanup({
      runId: 'closing-run',
      tenantId: owner.tenantId,
      actorId: owner.actorId,
    });
  } finally {
    closeBrowserUiRun({ ...owner, runId: 'closing-run' });
    jest.useRealTimers();
  }
});

it('blocks replacement runs until an expired lease cleanup is verified', async () => {
  const owner = {
    tenantId: 'expired-tenant',
    actorId: 'expired-user',
    conversationId: 'expired-chat',
  };
  const beginRun = jest
    .fn()
    .mockResolvedValueOnce({
      decision: 'allow',
      source: 'browser_ui',
      runId: 'expired-run',
      policyRevision: 'policy',
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    .mockResolvedValueOnce({
      decision: 'allow',
      source: 'browser_ui',
      runId: 'after-cleanup-run',
      policyRevision: 'policy',
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
  const composition = {
    port: { beginRun },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  const input = {
    ...owner,
    composition,
    requestId: 'expired-open',
    signal: new AbortController().signal,
    bindToConversation: true,
  };
  try {
    await beginBrowserUiRun(input);
    const runtime = resolveBrowserUiRun({ ...owner, runId: 'expired-run' })!;
    let resolveCleanup!: () => void;
    (runtime.cancelUnconfirmedBrowserOpen as jest.Mock).mockReturnValue(
      new Promise<void>((resolve) => {
        resolveCleanup = resolve;
      }),
    );
    const currentTime = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(currentTime + 60_001);
    try {
      await expect(
        Promise.resolve().then(() =>
          beginBrowserUiRun({ ...input, requestId: 'open-before-cleanup' }),
        ),
      ).rejects.toThrow('BROWSER_RUN_ENDING');
      expect(beginRun).toHaveBeenCalledTimes(1);
      const cleanup = waitForBrowserUiCleanup({
        runId: 'expired-run',
        tenantId: owner.tenantId,
        actorId: owner.actorId,
      });
      expect(cleanup).toBeDefined();
      (runtime.hasClosedBrowserSession as jest.Mock).mockReturnValue(true);
      resolveCleanup();
      await cleanup;
      await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      clock.mockRestore();
    }
    await expect(
      beginBrowserUiRun({ ...input, requestId: 'open-after-cleanup' }),
    ).resolves.toMatchObject({ runId: 'after-cleanup-run' });
  } finally {
    closeBrowserUiRun({ ...owner, runId: 'expired-run' });
    closeBrowserUiRun({ ...owner, runId: 'after-cleanup-run' });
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
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    .mockResolvedValueOnce({
      decision: 'allow',
      source: 'browser_ui',
      runId: 'replacement-run',
      policyRevision: 'policy',
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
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
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    .mockResolvedValueOnce({
      decision: 'allow',
      source: 'browser_ui',
      runId: 'unbound-after-cleanup',
      policyRevision: 'policy',
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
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
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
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
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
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

it('waits for unbound renewal acknowledgement before binding a conversation', async () => {
  const owner = { tenantId: 'tenant', actorId: 'user' };
  const runId = 'renew-bind-run';
  const signal = new AbortController().signal;
  const expiry = new Date(Date.now() + 60_000).toISOString();
  const next = new Date(Date.now() + 120_000).toISOString();
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        leaseExpiresAt: expiry,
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
      signal,
      initialize: async () => ({}),
    });
    const runtime = resolveBrowserUiRun({ ...owner, runId })!;
    runtime.getBrowserLeaseSource = jest
      .fn()
      .mockReturnValue({ sourceRef: 'source', sourceRevision: 'rev', sessionId: 'session' });
    runtime.commitBrowserLease = jest.fn().mockReturnValue(true);
    runtime.issueBrowserLeaseRenewal = jest.fn(async (request) => ({
      decision: 'allow' as const,
      version: 1 as const,
      renewalId: request.renewalId,
      runId,
      sessionId: 'session',
      previousLeaseExpiresAt: expiry,
      leaseExpiresAt: next,
      policyRevision: 'policy',
      grant: request.renewalId,
    }));
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    mockRenewLease.mockImplementation(async (_session, grant) => {
      started();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return {
        version: 1,
        run_id: runId,
        session_id: 'session',
        renewal_id: grant,
        deadline_at: next,
      };
    });
    const renewing = renewBrowserUiRun({ ...owner, runId, signal, reauthorize: async () => true });
    await startedPromise;
    const binding = bindBrowserUiRunConversation({
      ...owner,
      runId,
      conversationId: 'new-chat',
      signal,
    });
    await Promise.resolve();
    expect(runtime.bindBrowserConversation).not.toHaveBeenCalled();
    finish();
    await expect(renewing).resolves.toBe(next);
    await expect(binding).resolves.toBe(true);
    expect(runtime.bindBrowserConversation).toHaveBeenCalledWith(
      'new-chat',
      next,
      'policy',
      expect.any(AbortSignal),
    );
  } finally {
    finish?.();
    closeBrowserUiRun({ ...owner, runId });
    mockRenewLease.mockReset();
  }
});

it('retries an unconfirmed renewal before binding and returns the updated receipt', async () => {
  const owner = { tenantId: 'tenant', actorId: 'user' };
  const runId = 'lost-ack-bind-run';
  const signal = new AbortController().signal;
  const expiry = new Date(Date.now() + 60_000).toISOString();
  const next = new Date(Date.now() + 120_000).toISOString();
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        leaseExpiresAt: expiry,
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  try {
    await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'open',
      signal,
      initialize: async () => ({}),
    });
    const runtime = resolveBrowserUiRun({ ...owner, runId })!;
    runtime.getBrowserLeaseSource = jest
      .fn()
      .mockReturnValue({ sourceRef: 'source', sourceRevision: 'rev', sessionId: 'session' });
    runtime.commitBrowserLease = jest.fn().mockReturnValue(true);
    runtime.issueBrowserLeaseRenewal = jest.fn(async (request) => ({
      decision: 'allow' as const,
      version: 1 as const,
      renewalId: request.renewalId,
      runId,
      sessionId: 'session',
      previousLeaseExpiresAt: expiry,
      leaseExpiresAt: next,
      policyRevision: 'policy',
      grant: request.renewalId,
    }));
    mockRenewLease
      .mockRejectedValueOnce(new Error('ack lost'))
      .mockImplementation(async (_session, grant) => ({
        version: 1,
        run_id: runId,
        session_id: 'session',
        renewal_id: grant,
        deadline_at: next,
      }));
    await expect(
      renewBrowserUiRun({ ...owner, runId, signal, reauthorize: async () => true }),
    ).rejects.toThrow('ack lost');
    await expect(
      bindBrowserUiRunConversation({ ...owner, runId, conversationId: 'chat', signal }),
    ).resolves.toBe(true);
    expect(mockRenewLease.mock.calls[0][1]).toBe(mockRenewLease.mock.calls[1][1]);
    expect(runtime.bindBrowserConversation).toHaveBeenCalledWith(
      'chat',
      next,
      'policy',
      expect.any(AbortSignal),
    );
    await expect(
      beginBrowserUiRun({
        ...owner,
        conversationId: 'chat',
        composition,
        requestId: 'reopen',
        signal,
        initialize: async () => ({}),
      }),
    ).resolves.toMatchObject({ runId, leaseExpiresAt: next });
  } finally {
    closeBrowserUiRun({ ...owner, runId });
    mockRenewLease.mockReset();
  }
});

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
        leaseExpiresAt: new Date(Date.now() + 5000).toISOString(),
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
    await jest.advanceTimersByTimeAsync(5000);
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

it.each(['scheduled-chat', undefined])(
  'reauthorizes the idle session before expiry with conversation %s',
  async (conversationId) => {
    jest.useFakeTimers();
    const owner = { tenantId: 'tenant', actorId: 'user', conversationId };
    const expiry = new Date(Date.now() + 60_000).toISOString();
    const next = new Date(Date.now() + 120_000).toISOString();
    const composition = {
      port: {
        beginRun: jest.fn().mockResolvedValue({
          decision: 'allow',
          source: 'browser_ui',
          runId: 'scheduled-run',
          policyRevision: 'policy',
          leaseExpiresAt: expiry,
        }),
      },
      createCleanupSignal: () => new AbortController().signal,
    } as unknown as CapabilityHubMCPComposition;
    try {
      await beginBrowserUiRun({
        ...owner,
        composition,
        requestId: 'open',
        initialize: async () => ({}),
        signal: new AbortController().signal,
      });
      const runtime = resolveBrowserUiRun({ ...owner, runId: 'scheduled-run' })!;
      runtime.getBrowserLeaseSource = jest
        .fn()
        .mockReturnValue({ sourceRef: 'source', sourceRevision: 'rev', sessionId: 'session' });
      runtime.commitBrowserLease = jest.fn().mockReturnValue(true);
      runtime.issueBrowserLeaseRenewal = jest.fn(async (request) => ({
        decision: 'allow' as const,
        version: 1 as const,
        renewalId: request.renewalId,
        runId: 'scheduled-run',
        sessionId: 'session',
        previousLeaseExpiresAt: expiry,
        leaseExpiresAt: next,
        policyRevision: 'policy',
        grant: request.renewalId,
      }));
      mockRenewLease
        .mockRejectedValueOnce(new Error('connection lost'))
        .mockImplementation(async (_session, grant) => ({
          version: 1,
          run_id: 'scheduled-run',
          session_id: 'session',
          renewal_id: grant,
          deadline_at: next,
        }));
      const reauthorize = jest.fn().mockResolvedValue(true);
      activateBrowserUiRenewal({ ...owner, runId: 'scheduled-run', reauthorize });
      await jest.advanceTimersByTimeAsync(40_000);
      expect(reauthorize).toHaveBeenCalledWith(expect.any(AbortSignal), conversationId);
      expect(runtime.commitBrowserLease).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(7_000);
      expect(mockRenewLease).toHaveBeenCalledTimes(2);
      expect(mockRenewLease.mock.calls[0][1]).toBe(mockRenewLease.mock.calls[1][1]);
      expect(runtime.commitBrowserLease).toHaveBeenCalledWith(expiry, next);
      await jest.advanceTimersByTimeAsync(14_000);
      expect(resolveBrowserUiRun({ ...owner, runId: 'scheduled-run' })).toBe(runtime);
    } finally {
      closeBrowserUiRun({ ...owner, runId: 'scheduled-run' });
      jest.useRealTimers();
      mockRenewLease.mockReset();
    }
  },
);

it('retries failed cleanup only for the original owner and records a verified receipt', async () => {
  jest.useFakeTimers();
  const owner = { tenantId: 'tenant-retry', actorId: 'user-retry', conversationId: 'retry-chat' };
  const runId = 'retry-cleanup-run';
  const composition = {
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId,
        policyRevision: 'policy',
        leaseExpiresAt: new Date(Date.now() + 5000).toISOString(),
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  try {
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
    await jest.advanceTimersByTimeAsync(5000);
    expect(waitForBrowserUiCleanup({ ...owner, actorId: 'other', runId })).toBeUndefined();
    await waitForBrowserUiCleanup({ ...owner, runId });
    expect(runtime.retryBrowserTerminalCleanup).toHaveBeenCalledTimes(1);
    expect(closeBrowserUiRun({ ...owner, runId })).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});

it('renews an opened run without a Viewer and rechecks owner and conversation', async () => {
  jest.useFakeTimers();
  const owner = { tenantId: 'tenant-auto', actorId: 'user-auto', conversationId: 'chat-auto' };
  const expiry = new Date(Date.now() + 60000).toISOString();
  const next = new Date(Date.now() + 120000).toISOString();
  const reauthorizeBrowserOwner = jest.fn().mockResolvedValue(true);
  const composition = {
    reauthorizeBrowserOwner,
    port: {
      beginRun: jest.fn().mockResolvedValue({
        decision: 'allow',
        source: 'browser_ui',
        runId: 'auto-run',
        policyRevision: 'policy',
        leaseExpiresAt: expiry,
      }),
    },
    createCleanupSignal: () => new AbortController().signal,
  } as unknown as CapabilityHubMCPComposition;
  try {
    await beginBrowserUiRun({
      ...owner,
      composition,
      requestId: 'request',
      signal: new AbortController().signal,
      initialize: async () => ({}),
    });
    const runtime = resolveBrowserUiRun({ ...owner, runId: 'auto-run' })!;
    runtime.getBrowserLeaseSource = jest
      .fn()
      .mockReturnValue({ sourceRef: 'source', sourceRevision: 'v1', sessionId: 'session' });
    runtime.commitBrowserLease = jest.fn().mockReturnValue(true);
    runtime.issueBrowserLeaseRenewal = jest.fn(async (request) => ({
      decision: 'allow' as const,
      renewalId: request.renewalId,
      leaseExpiresAt: next,
      grant: request.renewalId,
      policyRevision: 'policy',
      sessionId: 'session',
      runId: 'auto-run',
      previousLeaseExpiresAt: expiry,
      version: 1 as const,
    }));
    mockRenewLease.mockImplementation(async (_session, grant) => ({
      version: 1,
      run_id: 'auto-run',
      session_id: 'session',
      renewal_id: grant,
      deadline_at: next,
    }));
    const observer = (runtime.observeBrowserSessionOpened as jest.Mock).mock.calls[0][0];
    observer();
    await jest.advanceTimersByTimeAsync(40000);
    expect(reauthorizeBrowserOwner).toHaveBeenCalledWith(
      owner.actorId,
      owner.tenantId,
      owner.conversationId,
    );
    expect(mockRenewLease).toHaveBeenCalled();
  } finally {
    closeBrowserUiRun({ ...owner, runId: 'auto-run' });
    jest.useRealTimers();
    mockRenewLease.mockReset();
  }
});
