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
      expect(hub.getOutcomes('tenant')).toEqual(
        expect.arrayContaining([expect.objectContaining({ action: 'close', outcome: 'success' })]),
      );
    },
  );
});
