import { randomUUID } from 'node:crypto';
import {
  createCapabilityHubBrowserBindings,
  createCapabilityHubLocalTestProvider,
  createCapabilityHubSourceRef,
} from './capabilityHubLocalProvider';
import { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { createCapabilitySourceIdentity } from './capabilityHub';

async function openedRuntime() {
  const hub = createCapabilityHubLocalTestProvider({
    enabled: true,
    runtimeMode: 'test',
    maxOutcomeRecords: 30,
  });
  const signal = new AbortController().signal;
  const actor = { kind: 'user' as const, id: 'owner' };
  const config = {
    type: 'streamable-http' as const,
    url: 'https://browser.example.test/mcp',
    source: 'yaml' as const,
  };
  const sourceRevision = 'revision';
  const sourceRef = createCapabilityHubSourceRef();
  const { sourceRevision: _, ...sourceIdentity } = createCapabilitySourceIdentity({
    serverName: 'browser',
    config,
    sourceRevision,
  });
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
  const begin = await hub.port.beginRun(
    { requestId: randomUUID(), tenantId: 'tenant', actor },
    { signal },
  );
  if (begin.decision !== 'allow') throw new Error('fixture run denied');
  const context = {
    requestId: randomUUID(),
    tenantId: 'tenant',
    actor,
    runId: begin.runId,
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
  const open = await runtime.authorize({
    serverName: 'browser',
    config,
    binding: openBinding,
    operation: 'browser_open',
    runId: context.runId,
  });
  const sessionId = randomUUID();
  await runtime.recordOutcome({
    sourceRef,
    authorizationId: open.authorizationId,
    capabilityId: openBinding.id,
    action: 'open',
    decision: 'allow',
    outcome: 'success',
    openedSessionId: sessionId,
  });
  runtime.bindOpenedSession(openBinding, { session_id: sessionId });
  const close = jest.fn();
  runtime.registerCloseSession(sourceRef, {
    serverName: 'browser',
    serverConfig: config,
    binding: closeBinding,
    close,
  });
  return { hub, runtime, signal, context, sourceRef, sourceRevision, sessionId, close };
}

describe('RiverChat-owned Viewer access generations', () => {
  it('fences old exchanges and signs revoke without ending the Browser or rechecking USE', async () => {
    const { runtime, signal, sessionId, close } = await openedRuntime();
    const first = await runtime.issueViewerGrant(randomUUID(), signal, 1);
    const firstClaims = JSON.parse(Buffer.from(first.grant!.split('.')[1], 'base64url').toString());
    expect(firstClaims.viewer_access_revision).toBe(1);
    const oldSnapshot = runtime.getViewerAccessState().revision;
    const revoked = runtime.revokeViewerAuthorization();
    expect(runtime.acceptViewerAuthorization(oldSnapshot)).toBe(false);
    await expect(runtime.issueViewerGrant(randomUUID(), signal)).rejects.toThrow(
      'CAPABILITY_RUN_REVOKED',
    );
    const issued = await runtime.issueViewerRevocationGrant(revoked, signal);
    const claims = JSON.parse(Buffer.from(issued.grant.split('.')[1], 'base64url').toString());
    expect(claims).toMatchObject({
      token_use: 'browser_viewer_access_revoke_v1',
      aud: 'riverchat-browser-session-lifecycle',
      session_id: sessionId,
      capability_id: 'rc.browser.viewer.access.revoke',
      action: 'revoke',
      session_lifetime: 'until_closed',
      run_source: 'browser_ui',
      viewer_access_revision: 1,
    });
    expect(claims.run_deadline_at).toBeUndefined();
    expect(runtime.getActiveViewerSession()?.sessionId).toBe(sessionId);
    expect(runtime.hasClosedBrowserSession()).toBe(false);
    expect(close).not.toHaveBeenCalled();
    const fresh = await runtime.issueViewerGrant(randomUUID(), signal, 2);
    expect(
      JSON.parse(Buffer.from(fresh.grant!.split('.')[1], 'base64url').toString())
        .viewer_access_revision,
    ).toBe(2);
    expect(runtime.getViewerAccessState().revoked).toBe(true);
    expect(runtime.acceptViewerAuthorization(2)).toBe(true);
    expect(runtime.getViewerAccessState()).toEqual({ revision: 2, revoked: false });
    await expect(runtime.issueViewerGrant(randomUUID(), signal, 1)).rejects.toThrow(
      'CAPABILITY_RUN_REVOKED',
    );
  });

  it('cannot resurrect a revoked session with a grant that resolves after the mutation', async () => {
    const { runtime, hub, signal } = await openedRuntime();
    const original = hub.port.issueBrowserViewerTicketGrant.bind(hub.port);
    let resume!: () => void;
    const wait = new Promise<void>((resolve) => {
      resume = resolve;
    });
    jest.spyOn(hub.port, 'issueBrowserViewerTicketGrant').mockImplementation(async (...args) => {
      const grant = await original(...args);
      await wait;
      return grant;
    });
    const pending = runtime.issueViewerGrant(randomUUID(), signal, 1);
    const assertion = expect(pending).rejects.toThrow('CAPABILITY_RUN_REVOKED');
    runtime.revokeViewerAuthorization();
    resume();
    await assertion;
    expect(runtime.getViewerAccessState()).toEqual({ revision: 2, revoked: true });
  });

  it('does not mint a revoke grant for a different owner or session', async () => {
    const { hub, context, sourceRef, sourceRevision, sessionId, signal } = await openedRuntime();
    const request = { sourceRef, sourceRevision, sessionId, viewerAccessRevision: 1 };
    const revoke = hub.port.issueBrowserViewerRevocationGrant!;
    await expect(
      revoke({ ...context, actor: { kind: 'user', id: 'different' } }, request, { signal }),
    ).rejects.toThrow();
    await expect(
      revoke(context, { ...request, sessionId: randomUUID() }, { signal }),
    ).rejects.toThrow();
    await expect(
      revoke(context, { ...request, viewerAccessRevision: 0 }, { signal }),
    ).rejects.toThrow();
  });
});
