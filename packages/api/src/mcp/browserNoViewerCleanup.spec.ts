import type { CapabilityExecutionContext } from './capabilityHub';
import {
  createCapabilityHubBrowserBindings,
  createCapabilityHubLocalTestProvider,
  createCapabilityHubSourceRef,
} from './capabilityHubLocalProvider';
import { createBrowserLifecycleStop, createBrowserRunLifecycleStop } from './browserLifecycleStop';
import { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { createCapabilitySourceIdentity } from './capabilityHub';
import { callCapabilityHubMCPTool } from './capabilityHubMCP';

jest.mock('./browserLifecycleStop', () => ({
  createBrowserLifecycleStop: jest.fn(),
  createBrowserRunLifecycleStop: jest.fn(),
}));

it.each(['chat', 'delegated', 'browser_ui'] as const)(
  'closes %s session via server-owned lifecycle without a Viewer',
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
    const sourceRevision = 'revision';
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
    const control = { signal: new AbortController().signal };
    const owner = {
      requestId: 'request',
      tenantId: 'tenant',
      actor: { kind: 'user' as const, id: 'user' },
    };
    let runId = 'agent-run';
    let sessionLifetime: CapabilityExecutionContext['sessionLifetime'];
    if (source === 'browser_ui') {
      const run = await hub.port.beginRun(owner, control);
      if (run.decision !== 'allow') throw new Error('run denied');
      runId = run.runId;
      sessionLifetime = run.sessionLifetime;
    }
    const runtime = new CapabilityHubMCPRuntime({
      port: hub.port,
      context: { ...owner, runId, source, ...(sessionLifetime && { sessionLifetime }) },
      control,
      resolveSourceRevision: () => ({ sourceRevision }),
    });
    const binding = bindings.find((item) => item.operation === 'browser_open')!;
    const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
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
    (createBrowserLifecycleStop as jest.Mock).mockReturnValue(lifecycle);
    (createBrowserRunLifecycleStop as jest.Mock).mockReturnValue(lifecycle);
    const dispatch = jest.fn().mockResolvedValue({ structuredContent: { session_id: sessionId } });
    const policy = { allowedDomains: ['browser.example.test'], allowedAddresses: ['10.0.0.1'] };
    await callCapabilityHubMCPTool({
      runtime,
      serverName: 'browser',
      serverConfig: config,
      operation: 'browser_open',
      arguments: {},
      runId,
      binding,
      bindings,
      dispatch,
      lifecyclePolicy: policy,
    });
    policy.allowedDomains.push('altered.example.test');
    clock += 5000;
    if (source === 'browser_ui') {
      await expect(runtime.endRun('lease_expired', AbortSignal.timeout(5000))).rejects.toThrow(
        'CAPABILITY_RUN_REVOKED',
      );
      expect(lifecycle).not.toHaveBeenCalled();
    }
    await runtime.endRun(
      source === 'browser_ui' ? 'completed' : 'lease_expired',
      AbortSignal.timeout(5000),
    );
    expect(createBrowserLifecycleStop).toHaveBeenCalledWith(
      expect.objectContaining({
        runId,
        sessionId,
        allowedDomains: ['browser.example.test'],
        allowedAddresses: ['10.0.0.1'],
      }),
    );
    expect(lifecycle).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(runtime.hasClosedBrowserSession()).toBe(true);
  },
);

it('rejects malformed remaining process evidence', async () => {
  const source = 'chat' as const;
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
  const sourceRevision = 'revision';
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
  const control = { signal: new AbortController().signal };
  const owner = {
    requestId: 'request',
    tenantId: 'tenant',
    actor: { kind: 'user' as const, id: 'user' },
  };
  const runId = 'agent-run';
  const runtime = new CapabilityHubMCPRuntime({
    port: hub.port,
    context: { ...owner, runId, source },
    control,
    resolveSourceRevision: () => ({ sourceRevision }),
  });
  const binding = bindings.find((item) => item.operation === 'browser_open')!;
  const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
  const lifecycle = jest.fn().mockResolvedValue({
    structuredContent: {
      cleanup: {
        verified: true,
        contextClosed: true,
        profileRemoved: true,
        processExitVerified: true,
        remainingPids: ['invalid-pid'],
      },
    },
  });
  (createBrowserLifecycleStop as jest.Mock).mockReturnValue(lifecycle);
  (createBrowserRunLifecycleStop as jest.Mock).mockReturnValue(lifecycle);
  const dispatch = jest.fn().mockResolvedValue({ structuredContent: { session_id: sessionId } });
  const policy = { allowedDomains: ['browser.example.test'], allowedAddresses: ['10.0.0.1'] };
  await callCapabilityHubMCPTool({
    runtime,
    serverName: 'browser',
    serverConfig: config,
    operation: 'browser_open',
    arguments: {},
    runId,
    binding,
    bindings,
    dispatch,
    lifecyclePolicy: policy,
  });
  policy.allowedDomains.push('altered.example.test');
  clock += 5000;
  await expect(runtime.endRun('lease_expired', AbortSignal.timeout(5000))).rejects.toThrow(
    'CAPABILITY_CLEANUP_FAILED',
  );
  expect(runtime.hasClosedBrowserSession()).toBe(false);
});
