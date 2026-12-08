import type { CapabilityHubPort } from './capabilityHub';
import {
  createCapabilityHubBrowserBindings,
  createCapabilityHubLocalTestProvider,
  createCapabilityHubSourceRef,
} from './capabilityHubLocalProvider';
import {
  CapabilityHubMCPRuntime,
  getOrCreateCapabilityHubMCPRuntime,
} from './capabilityHubRuntime';
import { createBrowserRunCleanupRecoveryReceipt } from './browserRunRecoveryReceipt';
import { createCapabilitySourceIdentity } from './capabilityHub';
import { finishCapabilityHubJob } from './lifecycle';

describe('job-owned Capability Hub runtime', () => {
  it('reuses the same Browser runtime when an Agent resumes after asking the user', async () => {
    const controller = new AbortController();
    const response = { once: jest.fn() };
    const locals = {
      capabilityHubPort: {} as CapabilityHubPort,
      capabilityHubSourceRevisionResolver: () => ({ sourceRevision: 'revision-1' }),
      capabilityHubCleanupSignalFactory: () => new AbortController().signal,
    };
    const owner = {
      requestId: 'initial-request',
      tenantId: 'tenant-a',
      actorId: 'user-a',
      actorKind: 'user' as const,
      runId: 'generation-a',
      source: 'chat' as const,
      conversationId: 'conversation-a',
      signal: controller.signal,
      jobOwned: true,
    };

    const initial = getOrCreateCapabilityHubMCPRuntime({
      ...owner,
      locals,
      response,
    });
    const resumed = getOrCreateCapabilityHubMCPRuntime(owner);

    expect(initial).toBeDefined();
    expect(resumed).toBe(initial);
    expect(response.once).not.toHaveBeenCalled();

    await finishCapabilityHubJob(controller.signal, 'completed');

    const sameSignalAfterTerminal = getOrCreateCapabilityHubMCPRuntime(owner);
    expect(sameSignalAfterTerminal).toBeUndefined();
  });

  it('does not attach another runtime to a different generation owner', async () => {
    const controller = new AbortController();
    const owner = {
      requestId: 'initial-request',
      tenantId: 'tenant-a',
      actorId: 'user-a',
      actorKind: 'user' as const,
      runId: 'generation-b',
      source: 'chat' as const,
      signal: controller.signal,
      jobOwned: true,
    };
    const locals = {
      capabilityHubPort: {} as CapabilityHubPort,
      capabilityHubSourceRevisionResolver: () => ({ sourceRevision: 'revision-1' }),
      capabilityHubCleanupSignalFactory: () => new AbortController().signal,
    };

    expect(getOrCreateCapabilityHubMCPRuntime({ ...owner, locals })).toBeDefined();
    expect(
      getOrCreateCapabilityHubMCPRuntime({
        ...owner,
        signal: new AbortController().signal,
      }),
    ).toBeUndefined();
    expect(
      getOrCreateCapabilityHubMCPRuntime({ ...owner, tenantId: 'tenant-b', locals }),
    ).toBeUndefined();

    await finishCapabilityHubJob(controller.signal, 'cancelled');
  });
});

describe('persistent Browser UI terminal behavior', () => {
  it('keeps an established Browser transport after its short credential expires', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const runtime = new CapabilityHubMCPRuntime({
      port: {} as CapabilityHubPort,
      context: {
        requestId: 'persistent-request',
        tenantId: 'tenant',
        actor: { kind: 'user', id: 'user' },
        runId: 'persistent-run',
        source: 'browser_ui',
        sessionLifetime: 'until_closed',
      },
      control: { signal: new AbortController().signal },
      resolveSourceRevision: () => undefined,
    });
    const transport = {
      token: 'short-lived-transport-token',
      jti: 'transport-jti',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    };
    const connection = runtime.createBrowserConnection(transport);
    try {
      jest.advanceTimersByTime(2 * 60 * 60_000);
      await expect(connection.resolveRequestHeaders()).resolves.toEqual({
        authorization: `Bearer ${transport.token}`,
      });
      expect(() => runtime.createBrowserConnection(transport)).toThrow('CAPABILITY_RUN_REVOKED');
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not pass a lease expiry through to Browser cleanup', async () => {
    const endRun = jest.fn();
    const runtime = new CapabilityHubMCPRuntime({
      port: { endRun } as unknown as CapabilityHubPort,
      context: {
        requestId: 'persistent-request',
        tenantId: 'tenant',
        actor: { kind: 'user', id: 'user' },
        runId: 'persistent-run',
        source: 'browser_ui',
        sessionLifetime: 'until_closed',
      },
      control: { signal: new AbortController().signal },
      resolveSourceRevision: () => undefined,
    });

    await expect(runtime.endRun('lease_expired', AbortSignal.timeout(1000))).rejects.toThrow(
      'CAPABILITY_RUN_REVOKED',
    );
    expect(endRun).not.toHaveBeenCalled();
  });
});

describe('Browser Project authorization', () => {
  it('rechecks the trusted Project gate before a Browser operation', async () => {
    const hub = createCapabilityHubLocalTestProvider({
      enabled: true,
      maxOutcomeRecords: 20,
      runtimeMode: 'test',
    });
    const config = {
      type: 'streamable-http' as const,
      url: 'https://browser.example.test/mcp',
      source: 'yaml' as const,
    };
    const revision = 'browser-revision';
    const { sourceRevision: _revision, ...sourceIdentity } = createCapabilitySourceIdentity({
      serverName: 'browser',
      config,
      sourceRevision: revision,
    });
    const sourceRef = createCapabilityHubSourceRef();
    const bindings = createCapabilityHubBrowserBindings({
      sourceRef,
      sourceRevision: revision,
      sourceIdentity,
    });
    hub.registerSource({
      tenantId: 'tenant',
      sourceRef,
      sourceRevision: revision,
      sourceIdentity,
      enabled: true,
      bindings,
    });
    const authorizeBrowserProject = jest.fn().mockResolvedValue(false);
    const runtime = new CapabilityHubMCPRuntime({
      port: hub.port,
      context: {
        requestId: 'request',
        tenantId: 'tenant',
        actor: { kind: 'user', id: 'user' },
        runId: 'run',
        source: 'browser_ui',
        sessionLifetime: 'until_closed',
        conversationId: 'conversation',
      },
      control: { signal: new AbortController().signal },
      resolveSourceRevision: () => ({ sourceRevision: revision }),
      authorizeBrowserProject,
    });

    await expect(
      runtime.authorize({
        serverName: 'browser',
        config,
        binding: bindings.find((binding) => binding.operation === 'browser_open')!,
        operation: 'browser_open',
        runId: 'run',
      }),
    ).rejects.toThrow('CAPABILITY_RUN_REVOKED');
    expect(authorizeBrowserProject).toHaveBeenCalledWith('browser_open');
  });

  it('accepts a one-request Project proof only for its exact user, tenant, conversation, and Project', async () => {
    const hub = createCapabilityHubLocalTestProvider({
      enabled: true,
      maxOutcomeRecords: 20,
      runtimeMode: 'test',
    });
    const config = {
      type: 'streamable-http' as const,
      url: 'https://browser.example.test/mcp',
      source: 'yaml' as const,
    };
    const revision = 'browser-revision';
    const { sourceRevision: _revision, ...sourceIdentity } = createCapabilitySourceIdentity({
      serverName: 'browser',
      config,
      sourceRevision: revision,
    });
    const sourceRef = createCapabilityHubSourceRef();
    const bindings = createCapabilityHubBrowserBindings({
      sourceRef,
      sourceRevision: revision,
      sourceIdentity,
    });
    hub.registerSource({
      tenantId: 'tenant',
      sourceRef,
      sourceRevision: revision,
      sourceIdentity,
      enabled: true,
      bindings,
    });
    const authorizeBrowserProject = jest.fn().mockResolvedValue(false);
    const runtime = new CapabilityHubMCPRuntime({
      port: hub.port,
      context: {
        requestId: 'request',
        tenantId: 'tenant',
        actor: { kind: 'user', id: 'user' },
        runId: 'run',
        source: 'browser_ui',
        sessionLifetime: 'until_closed',
        conversationId: 'conversation',
        projectId: 'project',
      },
      control: { signal: new AbortController().signal },
      resolveSourceRevision: () => ({ sourceRevision: revision }),
      authorizeBrowserProject,
    });
    const request = {
      serverName: 'browser',
      config,
      binding: bindings.find((binding) => binding.operation === 'browser_open')!,
      operation: 'browser_open',
      runId: 'run',
    };
    const proof = {
      tenantId: 'tenant',
      actorId: 'user',
      conversationId: 'conversation',
      projectId: 'project',
    };

    await expect(
      runtime.authorize({ ...request, projectAuthorization: proof }),
    ).resolves.toMatchObject({
      request: { runId: 'run' },
    });
    expect(authorizeBrowserProject).not.toHaveBeenCalled();
    await expect(
      runtime.authorize({
        ...request,
        projectAuthorization: { ...proof, projectId: 'other-project' },
      }),
    ).rejects.toThrow('CAPABILITY_CONTEXT_REQUIRED');
    expect(authorizeBrowserProject).not.toHaveBeenCalled();
  });
});

describe('terminal cleanup deadline', () => {
  it.each(['chat', 'delegated'] as const)(
    'cleans an expired %s run without extending ordinary authority',
    async (source) => {
      let clock = 1_700_000_000_000;
      const hub = createCapabilityHubLocalTestProvider(
        { enabled: true, maxOutcomeRecords: 20, runtimeMode: 'test' },
        { now: () => clock },
      );
      const config = {
        type: 'streamable-http' as const,
        url: 'https://browser.example.test/mcp',
        source: 'yaml' as const,
      };
      const revision = 'browser-revision';
      const { sourceRevision: _revision, ...sourceIdentity } = createCapabilitySourceIdentity({
        serverName: 'browser',
        config,
        sourceRevision: revision,
      });
      const sourceRef = createCapabilityHubSourceRef();
      const bindings = createCapabilityHubBrowserBindings({
        sourceRef,
        sourceRevision: revision,
        sourceIdentity,
      });
      hub.registerSource({
        tenantId: 'tenant',
        sourceRef,
        sourceRevision: revision,
        sourceIdentity,
        enabled: true,
        bindings,
      });
      const openBinding = bindings.find((binding) => binding.operation === 'browser_open')!;
      const closeBinding = bindings.find((binding) => binding.operation === 'browser_close')!;
      const deadlineAt = new Date(clock + 1000).toISOString();
      const controller = new AbortController();
      const context = {
        requestId: 'request',
        tenantId: 'tenant',
        actor: { kind: 'user' as const, id: 'user' },
        runId: 'run',
        source,
        deadlineAt,
      };
      const runtime = new CapabilityHubMCPRuntime({
        port: hub.port,
        context,
        control: { signal: controller.signal, deadlineAt },
        resolveSourceRevision: () => ({ sourceRevision: revision }),
      });
      const request = {
        serverName: 'browser',
        config,
        binding: openBinding,
        operation: 'browser_open',
        runId: 'run',
      };
      const authorized = await runtime.authorize(request);
      await runtime.recordOutcome({
        sourceRef,
        authorizationId: authorized.authorizationId,
        capabilityId: openBinding.id,
        action: 'open',
        decision: 'allow',
        outcome: 'success',
      });
      const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
      runtime.bindOpenedSession(openBinding, { session_id: sessionId });
      const close = jest.fn().mockResolvedValue({
        structuredContent: {
          cleanup: {
            verified: true,
            contextClosed: true,
            profileRemoved: true,
            processExitVerified: true,
            remainingPids: [],
          },
        },
      });
      runtime.registerCloseSession(sourceRef, {
        serverName: 'browser',
        serverConfig: config,
        binding: closeBinding,
        close,
        lifecycleFactory: () => close,
      });
      clock += 1001;
      const ordinary = await hub.port.authorize(
        context,
        {
          sourceRef,
          sourceRevision: revision,
          runId: 'run',
          sessionId,
          capabilityId: closeBinding.id,
          capabilityRevision: '1',
          action: 'close',
        },
        { signal: controller.signal, deadlineAt },
      );
      expect(ordinary).toMatchObject({ decision: 'deny', code: 'CAPABILITY_RUN_REVOKED' });
      await runtime.endRun('lease_expired', AbortSignal.timeout(5000));
      expect(close).toHaveBeenCalledTimes(1);
      expect(runtime.hasClosedBrowserSession()).toBe(true);
      expect(
        runtime.hasVerifiedBrowserSessionClose({
          runId: 'run',
          tenantId: 'tenant',
          actorId: 'user',
          sourceRef,
        }),
      ).toBe(true);
      expect(hub.getOutcomes('tenant')).toEqual(
        expect.arrayContaining([expect.objectContaining({ action: 'close', outcome: 'success' })]),
      );
    },
  );
});

describe('terminal cleanup retry', () => {
  it('adopts only a persisted exact receipt and resumes the existing transport coordinator', async () => {
    const hub = createCapabilityHubLocalTestProvider({
      enabled: true,
      maxOutcomeRecords: 30,
      runtimeMode: 'test',
    });
    const config = {
      type: 'streamable-http' as const,
      url: 'https://browser.example.test/mcp',
      source: 'yaml' as const,
    };
    const sourceRevision = 'recovery-revision';
    const { sourceRevision: _revision, ...sourceIdentity } = createCapabilitySourceIdentity({
      serverName: 'browser',
      config,
      sourceRevision,
    });
    const sourceRef = createCapabilityHubSourceRef();
    const bindings = createCapabilityHubBrowserBindings({
      sourceRef,
      sourceRevision,
      sourceIdentity,
    });
    hub.registerSource({
      tenantId: 'tenant',
      sourceRef,
      sourceRevision,
      sourceIdentity,
      enabled: true,
      bindings,
    });
    const owner = { tenantId: 'tenant', actor: { kind: 'user' as const, id: 'user' } };
    const signal = new AbortController().signal;
    const run = await hub.port.beginRun({ ...owner, requestId: 'recovery-begin' }, { signal });
    if (run.decision !== 'allow') throw new Error('Expected Browser UI run');
    const context = {
      ...owner,
      requestId: 'recovery-open',
      runId: run.runId,
      source: 'browser_ui' as const,
      sessionLifetime: 'until_closed' as const,
    };
    const runtime = new CapabilityHubMCPRuntime({
      port: hub.port,
      context,
      control: { signal },
      resolveSourceRevision: () => ({ sourceRevision }),
    });
    const openBinding = bindings.find((binding) => binding.operation === 'browser_open')!;
    const closeBinding = bindings.find((binding) => binding.operation === 'browser_close')!;
    const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
    runtime.reserveOpenSession(openBinding);
    const authorized = await runtime.authorize({
      serverName: 'browser',
      config,
      binding: openBinding,
      operation: 'browser_open',
      runId: run.runId,
    });
    await runtime.recordOutcome({
      sourceRef,
      authorizationId: authorized.authorizationId,
      capabilityId: openBinding.id,
      action: 'open',
      decision: 'allow',
      outcome: 'success',
    });
    runtime.bindOpenedSession(openBinding, { session_id: sessionId });
    const lifecycle = jest
      .fn()
      .mockRejectedValueOnce(new Error('Engine unavailable'))
      .mockResolvedValue({
        structuredContent: {
          cleanup: {
            verified: true,
            contextClosed: true,
            profileRemoved: true,
            processExitVerified: true,
            remainingPids: [],
          },
        },
      });
    runtime.registerCloseSession(sourceRef, {
      serverName: 'browser',
      serverConfig: config,
      binding: closeBinding,
      close: jest.fn(),
      lifecycleFactory: () => lifecycle,
    });
    const terminalRecovery = jest.fn().mockResolvedValue(undefined);
    runtime.registerBrowserTerminal(async (reason, cleanupSignal) => {
      const terminal = runtime.beginCoordinatedEnd(reason, cleanupSignal);
      await terminal.dispose(cleanupSignal);
    }, terminalRecovery);
    await expect(runtime.endRun('completed', AbortSignal.timeout(5000))).rejects.toThrow(
      'CAPABILITY_CLEANUP_FAILED',
    );

    const receiptInput = {
      status: 'closed' as const,
      runId: run.runId,
      tenantId: 'tenant',
      actorId: 'user',
      sourceRef,
      sourceRevision,
      sessionId,
      cleanup: {
        verified: true,
        contextClosed: true,
        profileRemoved: true,
        processExitVerified: true,
        remainingPids: [],
      },
    };
    const receipt = createBrowserRunCleanupRecoveryReceipt(receiptInput);
    await expect(
      runtime.adoptRecoveredBrowserClose({
        receipt: { ...receipt } as typeof receipt,
        signal: AbortSignal.timeout(5000),
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_CONTEXT_REQUIRED' });
    await expect(
      runtime.adoptRecoveredBrowserClose({
        receipt: createBrowserRunCleanupRecoveryReceipt({ ...receiptInput, actorId: 'other-user' }),
        signal: AbortSignal.timeout(5000),
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_CONTEXT_REQUIRED' });
    await expect(
      runtime.adoptRecoveredBrowserClose({
        receipt: createBrowserRunCleanupRecoveryReceipt({
          ...receiptInput,
          tenantId: 'other-tenant',
        }),
        signal: AbortSignal.timeout(5000),
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_CONTEXT_REQUIRED' });
    await expect(
      runtime.adoptRecoveredBrowserClose({
        receipt: createBrowserRunCleanupRecoveryReceipt({ ...receiptInput, runId: 'other-run' }),
        signal: AbortSignal.timeout(5000),
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_CONTEXT_REQUIRED' });
    await expect(
      runtime.adoptRecoveredBrowserClose({
        receipt: createBrowserRunCleanupRecoveryReceipt({
          ...receiptInput,
          sourceRef: 'other-source',
        }),
        signal: AbortSignal.timeout(5000),
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_NOT_REGISTERED' });
    await expect(
      runtime.adoptRecoveredBrowserClose({
        receipt: createBrowserRunCleanupRecoveryReceipt({
          ...receiptInput,
          sourceRevision: 'other-revision',
        }),
        signal: AbortSignal.timeout(5000),
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_REVISION_MISMATCH' });
    await expect(
      runtime.adoptRecoveredBrowserClose({
        receipt: createBrowserRunCleanupRecoveryReceipt({
          ...receiptInput,
          sessionId: '32345678-1234-4123-8123-123456789abc',
        }),
        signal: AbortSignal.timeout(5000),
      }),
    ).rejects.toMatchObject({ code: 'CAPABILITY_CLEANUP_FAILED' });
    expect(runtime.hasClosedBrowserSession()).toBe(false);

    await Promise.all([
      runtime.adoptRecoveredBrowserClose({ receipt, signal: AbortSignal.timeout(5000) }),
      runtime.adoptRecoveredBrowserClose({ receipt, signal: AbortSignal.timeout(5000) }),
    ]);
    await runtime.retryBrowserTerminalCleanup(AbortSignal.timeout(5000));
    await runtime.adoptRecoveredBrowserClose({ receipt, signal: AbortSignal.timeout(5000) });
    expect(runtime.hasClosedBrowserSession()).toBe(true);
    expect(
      runtime.hasVerifiedBrowserSessionClose({
        runId: run.runId,
        tenantId: 'tenant',
        actorId: 'user',
        sourceRef,
      }),
    ).toBe(true);
    expect(lifecycle).toHaveBeenCalledTimes(1);
    expect(terminalRecovery).toHaveBeenCalledTimes(1);
  });

  it.each(['cancelled_before_start', 'closed'] as const)(
    'closes an unconfirmed UI opening only after Engine returns %s evidence',
    async (status) => {
      const hub = createCapabilityHubLocalTestProvider({
        enabled: true,
        maxOutcomeRecords: 20,
        runtimeMode: 'test',
      });
      const config = {
        type: 'streamable-http' as const,
        url: 'https://browser.example.test/mcp',
        source: 'yaml' as const,
      };
      const revision = 'browser-revision';
      const { sourceRevision: _revision, ...sourceIdentity } = createCapabilitySourceIdentity({
        serverName: 'browser',
        config,
        sourceRevision: revision,
      });
      const sourceRef = createCapabilityHubSourceRef();
      const bindings = createCapabilityHubBrowserBindings({
        sourceRef,
        sourceRevision: revision,
        sourceIdentity,
      });
      hub.registerSource({
        tenantId: 'tenant',
        sourceRef,
        sourceRevision: revision,
        sourceIdentity,
        enabled: true,
        bindings,
      });
      const owner = { tenantId: 'tenant', actor: { kind: 'user' as const, id: 'user' } };
      const signal = new AbortController().signal;
      const run = await hub.port.beginRun({ ...owner, requestId: 'begin' }, { signal });
      if (run.decision !== 'allow') throw new Error('Expected run');
      const context = {
        ...owner,
        requestId: 'open',
        runId: run.runId,
        source: 'browser_ui' as const,
        sessionLifetime: 'until_closed' as const,
      };
      const runtime = new CapabilityHubMCPRuntime({
        port: hub.port,
        context,
        control: { signal },
        resolveSourceRevision: () => ({ sourceRevision: revision }),
      });
      const openBinding = bindings.find((binding) => binding.operation === 'browser_open')!;
      const closeBinding = bindings.find((binding) => binding.operation === 'browser_close')!;
      runtime.reserveOpenSession(openBinding);
      await runtime.authorize({
        serverName: 'browser',
        config,
        binding: openBinding,
        operation: 'browser_open',
        runId: run.runId,
      });
      const runLifecycleClose = jest.fn().mockResolvedValue(
        status === 'closed'
          ? {
              structuredContent: {
                cleanup: {
                  verified: true,
                  contextClosed: true,
                  profileRemoved: true,
                  processExitVerified: true,
                  remainingPids: [],
                },
              },
            }
          : { structuredContent: { runCancellation: { status, runId: run.runId } } },
      );
      runtime.registerCloseSession(sourceRef, {
        serverName: 'browser',
        serverConfig: config,
        binding: closeBinding,
        close: jest.fn(),
        runLifecycleClose,
      });
      runLifecycleClose.mockRejectedValueOnce(new Error('temporary cleanup failure'));
      await expect(
        runtime.cancelUnconfirmedBrowserOpen('revoked', AbortSignal.timeout(5000)),
      ).rejects.toThrow();
      expect(runtime.hasClosedBrowserSession()).toBe(false);
      await runtime.cancelUnconfirmedBrowserOpen('revoked', AbortSignal.timeout(5000));
      expect(runLifecycleClose).toHaveBeenCalledTimes(2);
      expect(runtime.hasClosedBrowserSession()).toBe(false);
      runtime.releaseOpenSession(openBinding);
      await runtime.endRun('revoked', AbortSignal.timeout(5000));
      expect(runLifecycleClose).toHaveBeenCalledTimes(2);
      expect(runtime.hasClosedBrowserSession()).toBe(true);
      const recorded = hub
        .getOutcomes('tenant')
        .find((item) => item.action === 'close' && item.outcome === 'success');
      expect(recorded?.outcome).toBe('success');
      if (status === 'cancelled_before_start')
        expect(recorded?.runCancellation).toEqual({ status, runId: run.runId });
      else expect(recorded?.cleanup?.verified).toBe(true);
    },
  );
  it.each(['chat', 'delegated'] as const)(
    'retries failed cleanup for %s without reviving the operation',
    async (source) => {
      let clock = 1_700_000_000_000;
      const hub = createCapabilityHubLocalTestProvider(
        { enabled: true, maxOutcomeRecords: 20, runtimeMode: 'test' },
        { now: () => clock },
      );
      const config = {
        type: 'streamable-http' as const,
        url: 'https://browser.example.test/mcp',
        source: 'yaml' as const,
      };
      const revision = 'browser-revision';
      const { sourceRevision: _revision, ...sourceIdentity } = createCapabilitySourceIdentity({
        serverName: 'browser',
        config,
        sourceRevision: revision,
      });
      const sourceRef = createCapabilityHubSourceRef();
      const bindings = createCapabilityHubBrowserBindings({
        sourceRef,
        sourceRevision: revision,
        sourceIdentity,
      });
      hub.registerSource({
        tenantId: 'tenant',
        sourceRef,
        sourceRevision: revision,
        sourceIdentity,
        enabled: true,
        bindings,
      });
      const openBinding = bindings.find((binding) => binding.operation === 'browser_open')!;
      const closeBinding = bindings.find((binding) => binding.operation === 'browser_close')!;
      const deadlineAt = new Date(clock + 1000).toISOString();
      const controller = new AbortController();
      const context = {
        requestId: 'request',
        tenantId: 'tenant',
        actor: { kind: 'user' as const, id: 'user' },
        runId: 'run',
        source,
        deadlineAt,
      };
      const runtime = new CapabilityHubMCPRuntime({
        port: hub.port,
        context,
        control: { signal: controller.signal, deadlineAt },
        resolveSourceRevision: () => ({ sourceRevision: revision }),
      });
      const request = {
        serverName: 'browser',
        config,
        binding: openBinding,
        operation: 'browser_open',
        runId: 'run',
      };
      const authorized = await runtime.authorize(request);
      await runtime.recordOutcome({
        sourceRef,
        authorizationId: authorized.authorizationId,
        capabilityId: openBinding.id,
        action: 'open',
        decision: 'allow',
        outcome: 'success',
      });
      const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
      runtime.bindOpenedSession(openBinding, { session_id: sessionId });
      const close = jest.fn().mockResolvedValue({
        structuredContent: {
          cleanup: {
            verified: true,
            contextClosed: true,
            profileRemoved: true,
            processExitVerified: true,
            remainingPids: [],
          },
        },
      });
      runtime.registerCloseSession(sourceRef, {
        serverName: 'browser',
        serverConfig: config,
        binding: closeBinding,
        close,
        lifecycleFactory: () => close,
      });
      const lifecycle = jest
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new Error('BROWSER_CLEANUP_HTTP_503'), {
            code: 'BROWSER_CLEANUP_HTTP_503',
          }),
        )
        .mockResolvedValue({
          structuredContent: {
            cleanup: {
              verified: true,
              contextClosed: true,
              profileRemoved: true,
              processExitVerified: true,
              remainingPids: [],
            },
          },
        });
      runtime.registerBrowserLifecycleCloser({ sourceRef, sessionId }, lifecycle);
      clock += 1001;
      const ordinary = await hub.port.authorize(
        context,
        {
          sourceRef,
          sourceRevision: revision,
          runId: 'run',
          sessionId,
          capabilityId: closeBinding.id,
          capabilityRevision: '1',
          action: 'close',
        },
        { signal: controller.signal, deadlineAt },
      );
      expect(ordinary).toMatchObject({ decision: 'deny', code: 'CAPABILITY_RUN_REVOKED' });
      await expect(
        runtime.endRun('lease_expired', AbortSignal.timeout(5000)),
      ).rejects.toMatchObject({
        code: 'CAPABILITY_CLEANUP_FAILED',
        cause: { code: 'BROWSER_CLEANUP_HTTP_503' },
      });
      const retry1 = runtime.retryBrowserTerminalCleanup(AbortSignal.timeout(5000));
      const retry2 = runtime.retryBrowserTerminalCleanup(AbortSignal.timeout(5000));
      expect(retry2).toBe(retry1);
      await retry1;
      expect(lifecycle).toHaveBeenCalledTimes(2);
      expect(lifecycle.mock.calls[0][0]).not.toBe(lifecycle.mock.calls[1][0]);
      expect(close).not.toHaveBeenCalled();
      expect(runtime.hasClosedBrowserSession()).toBe(true);
      expect(hub.getOutcomes('tenant')).toEqual(
        expect.arrayContaining([expect.objectContaining({ action: 'close', outcome: 'success' })]),
      );
    },
  );
});

describe('terminal coordinator failure', () => {
  it('retries preparation failures before a coordinated Hub attempt exists', async () => {
    const runtime = new CapabilityHubMCPRuntime({
      port: {} as CapabilityHubPort,
      context: {
        requestId: 'request',
        tenantId: 'tenant',
        actor: { kind: 'user', id: 'user' },
        runId: 'run',
        source: 'chat',
      },
      control: { signal: new AbortController().signal },
      resolveSourceRevision: () => ({ sourceRevision: 'v1' }),
    });
    const terminal = jest
      .fn()
      .mockRejectedValueOnce(new Error('prepare failed'))
      .mockResolvedValueOnce(undefined);
    runtime.registerBrowserTerminal(terminal);
    await expect(runtime.endRun('failed', AbortSignal.timeout(5000))).rejects.toThrow(
      'prepare failed',
    );
    await runtime.endRun('failed', AbortSignal.timeout(5000));
    expect(terminal).toHaveBeenCalledTimes(2);
  });
});

describe('terminal cleanup disposal recovery', () => {
  it.each(['chat', 'delegated'] as const)(
    'does not claim %s cleanup until scheduler disposal succeeds',
    async (source) => {
      let clock = 1_700_000_000_000;
      const hub = createCapabilityHubLocalTestProvider(
        { enabled: true, maxOutcomeRecords: 20, runtimeMode: 'test' },
        { now: () => clock },
      );
      const config = {
        type: 'streamable-http' as const,
        url: 'https://browser.example.test/mcp',
        source: 'yaml' as const,
      };
      const revision = 'browser-revision';
      const { sourceRevision: _revision, ...sourceIdentity } = createCapabilitySourceIdentity({
        serverName: 'browser',
        config,
        sourceRevision: revision,
      });
      const sourceRef = createCapabilityHubSourceRef();
      const bindings = createCapabilityHubBrowserBindings({
        sourceRef,
        sourceRevision: revision,
        sourceIdentity,
      });
      hub.registerSource({
        tenantId: 'tenant',
        sourceRef,
        sourceRevision: revision,
        sourceIdentity,
        enabled: true,
        bindings,
      });
      const openBinding = bindings.find((binding) => binding.operation === 'browser_open')!;
      const closeBinding = bindings.find((binding) => binding.operation === 'browser_close')!;
      const deadlineAt = new Date(clock + 1000).toISOString();
      const controller = new AbortController();
      const context = {
        requestId: 'request',
        tenantId: 'tenant',
        actor: { kind: 'user' as const, id: 'user' },
        runId: 'run',
        source,
        deadlineAt,
      };
      const runtime = new CapabilityHubMCPRuntime({
        port: hub.port,
        context,
        control: { signal: controller.signal, deadlineAt },
        resolveSourceRevision: () => ({ sourceRevision: revision }),
      });
      const request = {
        serverName: 'browser',
        config,
        binding: openBinding,
        operation: 'browser_open',
        runId: 'run',
      };
      const authorized = await runtime.authorize(request);
      await runtime.recordOutcome({
        sourceRef,
        authorizationId: authorized.authorizationId,
        capabilityId: openBinding.id,
        action: 'open',
        decision: 'allow',
        outcome: 'success',
      });
      const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
      runtime.bindOpenedSession(openBinding, { session_id: sessionId });
      const close = jest.fn().mockResolvedValue({
        structuredContent: {
          cleanup: {
            verified: true,
            contextClosed: true,
            profileRemoved: true,
            processExitVerified: true,
            remainingPids: [],
          },
        },
      });
      runtime.registerCloseSession(sourceRef, {
        serverName: 'browser',
        serverConfig: config,
        binding: closeBinding,
        close,
        lifecycleFactory: () => close,
      });
      const lifecycle = jest.fn().mockResolvedValue({
        structuredContent: {
          cleanup: {
            verified: true,
            contextClosed: true,
            profileRemoved: true,
            processExitVerified: true,
            remainingPids: [],
          },
        },
      });
      runtime.registerBrowserLifecycleCloser({ sourceRef, sessionId }, lifecycle);
      const recovery = jest
        .fn()
        .mockRejectedValueOnce(new Error('scheduler disposal failed'))
        .mockResolvedValueOnce(undefined);
      runtime.registerBrowserTerminal(async (reason, signal) => {
        const terminal = runtime.beginCoordinatedEnd(reason, signal);
        await terminal.dispose(signal);
        throw new Error('scheduler disposal failed');
      }, recovery);
      clock += 1001;
      const ordinary = await hub.port.authorize(
        context,
        {
          sourceRef,
          sourceRevision: revision,
          runId: 'run',
          sessionId,
          capabilityId: closeBinding.id,
          capabilityRevision: '1',
          action: 'close',
        },
        { signal: controller.signal, deadlineAt },
      );
      expect(ordinary).toMatchObject({ decision: 'deny', code: 'CAPABILITY_RUN_REVOKED' });
      await expect(runtime.endRun('lease_expired', AbortSignal.timeout(5000))).rejects.toThrow(
        'scheduler disposal failed',
      );
      await expect(runtime.retryBrowserTerminalCleanup(AbortSignal.timeout(5000))).rejects.toThrow(
        'scheduler disposal failed',
      );
      await runtime.retryBrowserTerminalCleanup(AbortSignal.timeout(5000));
      expect(recovery).toHaveBeenCalledTimes(2);
      expect(lifecycle).toHaveBeenCalledTimes(1);
      expect(runtime.hasClosedBrowserSession()).toBe(true);
      expect(hub.getOutcomes('tenant')).toEqual(
        expect.arrayContaining([expect.objectContaining({ action: 'close', outcome: 'success' })]),
      );
    },
  );
});
