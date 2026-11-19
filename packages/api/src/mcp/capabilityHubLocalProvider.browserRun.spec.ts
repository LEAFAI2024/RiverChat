import type { CapabilityExecutionContext } from './capabilityHub';
import type { ParsedServerConfig } from '~/mcp/types';
import {
  createCapabilityHubBrowserBindings,
  createCapabilityHubLocalTestProvider,
  createCapabilityHubSourceRef,
} from './capabilityHubLocalProvider';
import {
  BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY,
  BROWSER_VIEWER_TICKET_CAPABILITY,
  createCapabilitySourceIdentity,
} from './capabilityHub';

describe('Capability Hub Browser UI runs', () => {
  const createProvider = (now: () => number, browserRunLeaseMs?: number) => {
    const provider = createCapabilityHubLocalTestProvider(
      { enabled: true, maxOutcomeRecords: 20, runtimeMode: 'test' },
      { now, browserRunLeaseMs },
    );
    const config: ParsedServerConfig = {
      type: 'streamable-http',
      url: 'https://browser.example.test/mcp',
      source: 'yaml',
    };
    const { sourceRevision: _sourceRevision, ...sourceIdentity } = createCapabilitySourceIdentity({
      serverName: 'browser',
      config,
      sourceRevision: 'browser-source-v1',
    });
    const sourceRef = createCapabilityHubSourceRef();
    provider.registerSource({
      tenantId: 'tenant-1',
      sourceRef,
      sourceRevision: 'browser-source-v1',
      sourceIdentity,
      enabled: true,
      bindings: createCapabilityHubBrowserBindings({
        sourceRef,
        sourceRevision: 'browser-source-v1',
        sourceIdentity,
      }),
    });
    return { provider, sourceRef, sourceRevision: 'browser-source-v1' };
  };

  it('issues owner-bound run cancellation authority when opening has no session receipt', async () => {
    const clock = 1_700_000_000_000;
    const { provider, sourceRef, sourceRevision } = createProvider(() => clock);
    const control = { signal: new AbortController().signal };
    const owner = { tenantId: 'tenant-1', actor: { kind: 'user' as const, id: 'user-1' } };
    const run = await provider.port.beginRun({ ...owner, requestId: 'begin-unconfirmed' }, control);
    if (run.decision !== 'allow') throw Error('Expected run');
    const context = {
      ...owner,
      requestId: 'unconfirmed-open',
      runId: run.runId,
      source: 'browser_ui' as const,
    };
    const open = await provider.port.authorize(
      context,
      {
        sourceRef,
        sourceRevision,
        runId: run.runId,
        capabilityId: 'rc.browser.session.open',
        capabilityRevision: '1',
        action: 'open',
      },
      control,
    );
    if (open.decision !== 'allow') throw Error('Expected open');
    const end = await provider.port.endRun(context, { reason: 'revoked', sourceRef }, control);
    expect(end.cleanupRequired).toBe(true);
    const claims = JSON.parse(
      Buffer.from(end.cleanupRunLifecycleGrant!.split('.')[1], 'base64url').toString(),
    );
    expect(claims).toMatchObject({
      token_use: 'browser_run_cancel_v1',
      run_source: 'browser_ui',
      run_id: run.runId,
      tid: owner.tenantId,
      actor: owner.actor,
      source_ref: sourceRef,
      source_revision: sourceRevision,
      action: 'close',
    });
    expect(claims.session_id).toBeUndefined();
    await expect(
      provider.port.recordOutcome(
        context,
        {
          sourceRef,
          authorizationId: end.cleanupAuthorizationId,
          capabilityId: 'rc.browser.session.close',
          action: 'close',
          decision: 'allow',
          outcome: 'success',
          runCancellation: { runId: 'other-run', status: 'cancelled_before_start' },
        },
        control,
      ),
    ).rejects.toThrow();
    await provider.port.recordOutcome(
      context,
      {
        sourceRef,
        authorizationId: end.cleanupAuthorizationId,
        capabilityId: 'rc.browser.session.close',
        action: 'close',
        decision: 'allow',
        outcome: 'success',
        runCancellation: { runId: run.runId, status: 'cancelled_before_start' },
      },
      control,
    );
    expect(
      (await provider.port.endRun(context, { reason: 'revoked', sourceRef }, control))
        .cleanupRequired,
    ).toBe(false);
  });

  it('issues fresh close-only lifecycle authority after the ordinary run lease expires', async () => {
    let clock = 1_700_000_000_000;
    const { provider, sourceRef, sourceRevision } = createProvider(() => clock, 60_000);
    const control = { signal: new AbortController().signal };
    const owner = { tenantId: 'tenant-1', actor: { kind: 'user' as const, id: 'user-1' } };
    const run = await provider.port.beginRun({ ...owner, requestId: 'cleanup-begin' }, control);
    if (run.decision !== 'allow') throw Error('Expected run');
    const context = {
      ...owner,
      requestId: 'cleanup-open',
      runId: run.runId,
      source: 'browser_ui' as const,
    };
    const open = await provider.port.authorize(
      context,
      {
        sourceRef,
        sourceRevision,
        runId: run.runId,
        capabilityId: 'rc.browser.session.open',
        capabilityRevision: '1',
        action: 'open',
      },
      control,
    );
    if (open.decision !== 'allow') throw Error('Expected open');
    await provider.port.recordOutcome(
      context,
      {
        sourceRef,
        authorizationId: open.authorizationId,
        capabilityId: 'rc.browser.session.open',
        action: 'open',
        decision: 'allow',
        outcome: 'success',
      },
      control,
    );
    const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
    const status = {
      sourceRef,
      sourceRevision,
      runId: run.runId,
      sessionId,
      capabilityId: 'rc.browser.session.status.read',
      capabilityRevision: '1',
      action: 'read',
    };
    expect(await provider.port.authorize(context, status, control)).toMatchObject({
      decision: 'allow',
    });
    clock += 61_000;
    expect(
      await provider.port.authorize(
        { ...context, deadlineAt: run.leaseExpiresAt },
        status,
        control,
      ),
    ).toMatchObject({ decision: 'deny', code: 'CAPABILITY_RUN_REVOKED' });
    const end = { reason: 'lease_expired' as const, sourceRef, sessionId };
    for (const foreign of [
      { ...context, tenantId: 'foreign' },
      { ...context, actor: { kind: 'user' as const, id: 'foreign' } },
      { ...context, runId: 'foreign' },
    ]) {
      try {
        const result = await provider.port.endRun(foreign, end, control);
        expect(result.cleanupLifecycleGrant).toBeUndefined();
      } catch (error) {
        expect((error as Error).message).toMatch(/^CAPABILITY_/);
      }
    }
    await expect(
      provider.port.endRun(context, { ...end, sessionId: 'foreign' }, control),
    ).rejects.toThrow('CAPABILITY_CONTEXT_REQUIRED');
    provider.setSourceEnabled('tenant-1', sourceRef, false);
    const first = await provider.port.endRun(context, end, control);
    expect(first.cleanupRequired).toBe(true);
    expect(first.cleanupAuthorizationId).toBeDefined();
    const decode = (token: string) =>
      JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    const claims = decode(first.cleanupLifecycleGrant!);
    expect(claims).toMatchObject({
      aud: 'riverchat-browser-session-lifecycle',
      token_use: 'browser_session_review_close',
      tid: owner.tenantId,
      actor: owner.actor,
      sub: run.runId,
      run_id: run.runId,
      session_id: sessionId,
      source_ref: sourceRef,
      source_revision: sourceRevision,
      capability_id: 'rc.browser.session.close',
      capability_revision: '1',
      action: 'close',
      scope: 'rc.browser.session.close',
      request_id: context.requestId,
      iat: Math.floor(clock / 1000),
      exp: Math.floor(clock / 1000) + 60,
    });
    expect(claims.run_deadline_at).toBeUndefined();
    await provider.port.recordOutcome(
      context,
      {
        sourceRef,
        authorizationId: first.cleanupAuthorizationId,
        capabilityId: 'rc.browser.session.close',
        action: 'close',
        decision: 'allow',
        outcome: 'cleanup_failure',
      },
      control,
    );
    clock += 61_000;
    const retryContext = { ...context, requestId: 'cleanup-http-retry' };
    const changedRequestAttempt = await provider.port.endRun(retryContext, end, control);
    expect(changedRequestAttempt.cleanupAuthorizationId).not.toBe(first.cleanupAuthorizationId);
    expect(decode(changedRequestAttempt.cleanupLifecycleGrant!).request_id).toBe(
      retryContext.requestId,
    );
    await provider.port.recordOutcome(
      retryContext,
      {
        sourceRef,
        authorizationId: changedRequestAttempt.cleanupAuthorizationId,
        capabilityId: 'rc.browser.session.close',
        action: 'close',
        decision: 'allow',
        outcome: 'cleanup_failure',
      },
      control,
    );
    const retry = await provider.port.endRun(retryContext, end, control);
    const retryClaims = decode(retry.cleanupLifecycleGrant!);
    expect(retry.cleanupAuthorizationId).not.toBe(changedRequestAttempt.cleanupAuthorizationId);
    expect(retryClaims.jti).not.toBe(claims.jti);
    expect(retryClaims.exp).toBe(Math.floor(clock / 1000) + 60);
    expect(await provider.port.authorize(context, status, control)).toMatchObject({
      decision: 'deny',
    });
    await provider.port.recordOutcome(
      retryContext,
      {
        sourceRef,
        authorizationId: retry.cleanupAuthorizationId,
        capabilityId: 'rc.browser.session.close',
        action: 'close',
        decision: 'allow',
        outcome: 'success',
        cleanup: {
          verified: true,
          contextClosed: true,
          profileRemoved: true,
          processExitVerified: true,
          remainingPids: [],
        },
      },
      control,
    );
    expect(await provider.port.endRun(context, end, control)).toMatchObject({
      cleanupRequired: false,
    });
    expect(
      (await provider.port.endRun(context, end, control)).cleanupLifecycleGrant,
    ).toBeUndefined();
  });

  it('binds only an authorized successful open result to its own Browser run', async () => {
    const { provider, sourceRef, sourceRevision } = createProvider(() => 1_700_000_000_000);
    const control = { signal: new AbortController().signal };
    const context = {
      requestId: 'request',
      tenantId: 'tenant-1',
      actor: { kind: 'user' as const, id: 'user-1' },
      runId: 'run',
      source: 'chat' as const,
    };
    const open = await provider.port.authorize(
      context,
      {
        sourceRef,
        sourceRevision,
        runId: 'run',
        capabilityId: 'rc.browser.session.open',
        capabilityRevision: '1',
        action: 'open',
      },
      control,
    );
    if (open.decision !== 'allow') throw new Error('Expected open');
    const outcome = {
      sourceRef,
      authorizationId: open.authorizationId,
      capabilityId: 'rc.browser.session.open',
      action: 'open',
      decision: 'allow' as const,
      outcome: 'success' as const,
      openedSessionId: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321',
    };
    await expect(
      provider.port.recordOutcome(
        { ...context, actor: { kind: 'user', id: 'other' } },
        outcome,
        control,
      ),
    ).rejects.toThrow();
    await expect(
      provider.port.recordOutcome(context, { ...outcome, openedSessionId: 'bad-id' }, control),
    ).rejects.toThrow();
    await expect(
      provider.port.recordOutcome(context, { ...outcome, outcome: 'failure' }, control),
    ).rejects.toThrow();
    await provider.port.recordOutcome(context, outcome, control);
    const end = await provider.port.endRun(
      context,
      { reason: 'completed', sourceRef, sessionId: outcome.openedSessionId },
      control,
    );
    expect(end.cleanupRequired).toBe(true);
    expect(end.cleanupLifecycleGrant).toEqual(expect.any(String));
  });

  it('uses only a bounded process-configured authorization lease interval', async () => {
    const clock = 1_700_000_000_000;
    for (const interval of [0, -1, 999, 3600001, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createProvider(() => clock, interval)).toThrow(
        'CAPABILITY_AUTHORITY_UNAVAILABLE',
      );
    }
    const { provider } = createProvider(() => clock, 60_000);
    const run = await provider.port.beginRun(
      {
        requestId: 'short-real-lease',
        tenantId: 'tenant-1',
        actor: { kind: 'user', id: 'user-1' },
      },
      { signal: new AbortController().signal },
    );
    expect(run).toMatchObject({
      decision: 'allow',
      leaseExpiresAt: new Date(clock + 60_000).toISOString(),
    });
  });

  it('CAS-binds an unbound run once and keeps begin and renewal scope consistent', async () => {
    let clock = 1_700_000_000_000;
    const { provider, sourceRef, sourceRevision } = createProvider(() => clock);
    const control = { signal: new AbortController().signal };
    const owner = { tenantId: 'tenant-1', actor: { kind: 'user' as const, id: 'user-1' } };
    const begin = { ...owner, requestId: 'initial-unbound-begin' };
    const run = await provider.port.beginRun(begin, control);
    if (run.decision !== 'allow') throw Error('Expected run');
    const context = {
      ...owner,
      requestId: 'open-unbound',
      runId: run.runId,
      source: 'browser_ui' as const,
    };
    const open = await provider.port.authorize(
      context,
      {
        sourceRef,
        sourceRevision,
        runId: run.runId,
        capabilityId: 'rc.browser.session.open',
        capabilityRevision: '1',
        action: 'open',
      },
      control,
    );
    if (open.decision !== 'allow') throw Error('Expected open');
    await provider.port.recordOutcome(
      context,
      {
        sourceRef,
        authorizationId: open.authorizationId,
        capabilityId: 'rc.browser.session.open',
        action: 'open',
        decision: 'allow',
        outcome: 'success',
      },
      control,
    );
    const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
    await provider.port.authorize(
      { ...context, requestId: 'status-unbound' },
      {
        sourceRef,
        sourceRevision,
        runId: run.runId,
        sessionId,
        capabilityId: 'rc.browser.session.status.read',
        capabilityRevision: '1',
        action: 'read',
      },
      control,
    );
    clock += 1000;
    const unboundRenewal = {
      version: 1 as const,
      renewalId: 'explicit-unbound-renewal',
      sourceRef,
      sourceRevision,
      sessionId,
      expectedLeaseExpiresAt: run.leaseExpiresAt,
      expectedPolicyRevision: run.policyRevision,
    };
    expect(
      await provider.port.renewBrowserRun!({ ...context, source: 'chat' }, unboundRenewal, control),
    ).toMatchObject({ decision: 'deny' });
    expect(
      await provider.port.renewBrowserRun!(
        { ...context, conversationId: 'invented-chat' },
        unboundRenewal,
        control,
      ),
    ).toMatchObject({ decision: 'deny' });
    const unbound = await provider.port.renewBrowserRun!(context, unboundRenewal, control);
    if (unbound.decision !== 'allow') throw Error('Expected exact unbound renewal');
    const unboundClaims = JSON.parse(
      Buffer.from(unbound.grant.split('.')[1], 'base64url').toString(),
    );
    expect(unboundClaims).toMatchObject({
      run_source: 'browser_ui',
      conversation_binding: 'unbound',
      conversation_id: null,
      session_id: sessionId,
      run_id: run.runId,
    });
    run.leaseExpiresAt = unbound.leaseExpiresAt;
    const boundContext = { ...context, conversationId: 'verified-conversation' };
    const request = {
      version: 1 as const,
      conversationId: boundContext.conversationId,
      expectedConversationId: null,
      expectedLeaseExpiresAt: run.leaseExpiresAt,
      expectedPolicyRevision: run.policyRevision,
    };
    const bind = provider.port.bindBrowserRunConversation!;
    for (const foreign of [
      { ...boundContext, tenantId: 'foreign' },
      { ...boundContext, actor: { kind: 'user' as const, id: 'foreign' } },
      { ...boundContext, runId: 'foreign' },
      { ...boundContext, conversationId: 'foreign' },
    ]) {
      expect(await bind(foreign, request, control)).toMatchObject({ decision: 'deny' });
    }
    expect(
      await bind(boundContext, { ...request, expectedPolicyRevision: 'stale' }, control),
    ).toMatchObject({ decision: 'deny' });
    expect(
      await bind(
        boundContext,
        { ...request, expectedLeaseExpiresAt: new Date(clock + 1000).toISOString() },
        control,
      ),
    ).toMatchObject({ decision: 'deny' });
    const accepted = await bind(boundContext, request, control);
    expect(accepted).toMatchObject({
      decision: 'allow',
      runId: run.runId,
      conversationId: request.conversationId,
    });
    expect(await bind(boundContext, request, control)).toEqual(accepted);
    expect(
      await bind(
        { ...boundContext, conversationId: 'other-chat' },
        { ...request, conversationId: 'other-chat' },
        control,
      ),
    ).toMatchObject({ decision: 'deny' });
    expect(await provider.port.beginRun(begin, control)).toMatchObject({ decision: 'deny' });
    expect(
      await provider.port.beginRun({ ...begin, conversationId: request.conversationId }, control),
    ).toMatchObject({ decision: 'allow', runId: run.runId });
    clock += 30 * 60_000;
    const renewal = {
      version: 1 as const,
      renewalId: 'bound-renewal',
      sourceRef,
      sourceRevision,
      sessionId,
      expectedLeaseExpiresAt: run.leaseExpiresAt,
      expectedPolicyRevision: run.policyRevision,
    };
    expect(await provider.port.renewBrowserRun!(context, renewal, control)).toMatchObject({
      decision: 'deny',
    });
    expect(
      await provider.port.renewBrowserRun!(
        { ...boundContext, conversationId: 'other-chat' },
        renewal,
        control,
      ),
    ).toMatchObject({ decision: 'deny' });
    expect(await provider.port.renewBrowserRun!(boundContext, renewal, control)).toMatchObject({
      decision: 'allow',
    });
    expect(await bind(boundContext, request, control)).toMatchObject({ decision: 'deny' });
    await provider.port.endRun(boundContext, { reason: 'revoked' }, control);
    expect(await bind(boundContext, request, control)).toMatchObject({ decision: 'deny' });
  });

  it.each([60_000, 3_600_000])(
    'renews only a live owner-bound session with interval %i and signed CAS retries',
    async (interval) => {
      let clock = 1_700_000_000_000;
      const { provider, sourceRef, sourceRevision } = createProvider(() => clock, interval);
      const control = { signal: new AbortController().signal };
      const owner = {
        tenantId: 'tenant-1',
        actor: { kind: 'user' as const, id: 'user-1' },
        conversationId: 'conversation-1',
      };
      const run = await provider.port.beginRun({ ...owner, requestId: 'begin' }, control);
      if (run.decision !== 'allow') throw Error('Expected run');
      const context = {
        ...owner,
        requestId: 'open',
        runId: run.runId,
        source: 'browser_ui' as const,
      };
      const open = await provider.port.authorize(
        context,
        {
          sourceRef,
          sourceRevision,
          runId: run.runId,
          capabilityId: 'rc.browser.session.open',
          capabilityRevision: '1',
          action: 'open',
        },
        control,
      );
      if (open.decision !== 'allow') throw Error('Expected open');
      await provider.port.recordOutcome(
        context,
        {
          sourceRef,
          authorizationId: open.authorizationId,
          capabilityId: 'rc.browser.session.open',
          action: 'open',
          decision: 'allow',
          outcome: 'success',
        },
        control,
      );
      const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
      await provider.port.authorize(
        { ...context, requestId: 'status' },
        {
          sourceRef,
          sourceRevision,
          runId: run.runId,
          sessionId,
          capabilityId: 'rc.browser.session.status.read',
          capabilityRevision: '1',
          action: 'read',
        },
        control,
      );
      clock += interval / 2;
      const request = {
        version: 1 as const,
        renewalId: 'renewal-1',
        sourceRef,
        sourceRevision,
        sessionId,
        expectedLeaseExpiresAt: run.leaseExpiresAt,
        expectedPolicyRevision: run.policyRevision,
      };
      const renew = provider.port.renewBrowserRun!;
      expect(
        await renew({ ...context, actor: { kind: 'user', id: 'foreign' } }, request, control),
      ).toMatchObject({ decision: 'deny' });
      expect(
        await renew({ ...context, conversationId: 'foreign' }, request, control),
      ).toMatchObject({
        decision: 'deny',
      });
      const first = await renew(context, request, control);
      const retry = await renew(
        context,
        {
          expectedPolicyRevision: request.expectedPolicyRevision,
          expectedLeaseExpiresAt: request.expectedLeaseExpiresAt,
          sessionId,
          sourceRevision,
          sourceRef,
          renewalId: request.renewalId,
          version: 1,
        },
        control,
      );
      if (first.decision !== 'allow' || retry.decision !== 'allow') throw Error('Expected renewal');
      expect(first.leaseExpiresAt).toBe(new Date(clock + interval).toISOString());
      expect(retry.leaseExpiresAt).toBe(first.leaseExpiresAt);
      expect(retry.grant).not.toBe(first.grant);
      const claims = JSON.parse(Buffer.from(first.grant.split('.')[1], 'base64url').toString());
      expect(claims).toMatchObject({
        aud: 'riverchat-browser-session-lifecycle',
        lease_contract_version: 1,
        previous_deadline_at: run.leaseExpiresAt,
        lease_deadline_at: first.leaseExpiresAt,
        session_id: sessionId,
      });
      expect(await renew(context, { ...request, renewalId: 'stale' }, control)).toMatchObject({
        decision: 'deny',
      });
      expect(await renew(context, { ...request, sessionId: 'foreign' }, control)).toMatchObject({
        decision: 'deny',
      });
      provider.setSourceEnabled('tenant-1', sourceRef, false);
      expect(await renew(context, request, control)).toMatchObject({
        decision: 'deny',
        code: 'CAPABILITY_DISABLED',
      });
      provider.setSourceEnabled('tenant-1', sourceRef, true);
      await provider.port.endRun(context, { reason: 'revoked' }, control);
      expect(await renew(context, request, control)).toMatchObject({
        decision: 'deny',
        code: 'CAPABILITY_RUN_REVOKED',
      });
    },
  );

  it('reuses the Hub run for an idempotent begin request in the same owner scope', async () => {
    const { provider } = createProvider(() => 1_700_000_000_000);
    const request = {
      requestId: 'request-1',
      tenantId: 'tenant-1',
      actor: { kind: 'user' as const, id: 'user-1' },
      conversationId: 'conversation-1',
    };
    const control = { signal: new AbortController().signal };

    const first = await provider.port.beginRun(request, control);
    const retry = await provider.port.beginRun(request, control);

    expect(first).toMatchObject({ decision: 'allow', source: 'browser_ui' });
    expect(retry).toEqual(first);
  });

  it('denies reuse after the Hub lease expires', async () => {
    let currentTime = 1_700_000_000_000;
    const { provider } = createProvider(() => currentTime);
    const request = {
      requestId: 'request-2',
      tenantId: 'tenant-1',
      actor: { kind: 'user' as const, id: 'user-1' },
    };
    const control = { signal: new AbortController().signal };

    const first = await provider.port.beginRun(request, control);
    currentTime += 60 * 60 * 1000;
    const retry = await provider.port.beginRun(request, control);

    expect(first.decision).toBe('allow');
    expect(retry).toMatchObject({ decision: 'deny', code: 'CAPABILITY_RUN_REVOKED' });
  });

  it('binds Browser UI ownership to the signed transport', async () => {
    const { provider, sourceRef, sourceRevision } = createProvider(() => 1_700_000_000_000);
    const control = { signal: new AbortController().signal };
    const actor = { kind: 'user' as const, id: 'user-1' };
    const run = await provider.port.beginRun(
      { requestId: 'ui-run', tenantId: 'tenant-1', actor },
      control,
    );
    if (run.decision !== 'allow') throw Error('Expected a Browser UI lease');
    const transport = await provider.port.issueBrowserTransport(
      {
        requestId: 'transport',
        tenantId: 'tenant-1',
        actor,
        runId: run.runId,
        source: 'browser_ui',
      },
      { sourceRef, sourceRevision },
      control,
    );
    if (transport.decision !== 'allow') throw Error('Expected a Browser transport');
    const claims = JSON.parse(Buffer.from(transport.token.split('.')[1], 'base64url').toString());
    expect(claims.run_source).toBe('browser_ui');
    expect(claims.run_id).toBe(run.runId);
  });

  it.each(['browser_ui', 'chat'] as const)(
    'issues the correct server-only Viewer grant for %s and records its audit',
    async (source) => {
      const { provider, sourceRef, sourceRevision } = createProvider(() => 1_700_000_000_000);
      const control = { signal: new AbortController().signal };
      const context: CapabilityExecutionContext = {
        requestId: 'open',
        tenantId: 'tenant-1',
        actor: { kind: 'user', id: 'user-1' },
        runId: 'chat-run',
        source,
      };
      if (source === 'browser_ui') {
        const run = await provider.port.beginRun(context, control);
        if (run.decision !== 'allow') throw Error('Expected a Browser UI lease');
        context.runId = run.runId;
      }
      const sourceBinding = { sourceRef, sourceRevision, runId: context.runId };
      const open = await provider.port.authorize(
        context,
        {
          ...sourceBinding,
          capabilityId: 'rc.browser.session.open',
          capabilityRevision: '1',
          action: 'open',
        },
        control,
      );
      if (open.decision !== 'allow') throw Error('Expected an open grant');
      await provider.port.recordOutcome(
        context,
        {
          sourceRef,
          authorizationId: open.authorizationId,
          capabilityId: 'rc.browser.session.open',
          action: 'open',
          decision: 'allow',
          outcome: 'success',
        },
        control,
      );
      const viewerContext = { ...context, requestId: 'viewer' };
      const sessionId = 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321';
      const ticket = await provider.port.issueBrowserViewerTicketGrant(
        viewerContext,
        { sourceRef, sourceRevision, sessionId },
        control,
      );
      if (ticket.decision !== 'allow' || !ticket.grant) throw Error('Expected a Viewer grant');
      const capabilityId =
        source === 'browser_ui'
          ? BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY
          : BROWSER_VIEWER_TICKET_CAPABILITY;
      const claims = JSON.parse(Buffer.from(ticket.grant.split('.')[1], 'base64url').toString());
      expect(claims).toMatchObject({
        aud: 'riverchat-browser-viewer',
        capability_id: capabilityId,
        scope: capabilityId,
        run_id: context.runId,
        session_id: sessionId,
      });
      await provider.port.recordOutcome(
        viewerContext,
        {
          sourceRef,
          authorizationId: ticket.authorizationId,
          capabilityId,
          action: 'issue',
          decision: 'allow',
          outcome: 'success',
        },
        control,
      );
      const { capabilities } = await provider.port.listAvailable(context, control);
      expect(capabilities.map(({ id }) => id)).not.toContain(capabilityId);
      if (source === 'chat') {
        await expect(
          provider.port.issueBrowserViewerTicketGrant(
            { ...viewerContext, source: 'browser_ui' },
            { sourceRef, sourceRevision, sessionId },
            control,
          ),
        ).resolves.toMatchObject({ decision: 'deny', code: 'CAPABILITY_DENIED' });
      }
    },
  );
});
