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
  const createProvider = (now: () => number) => {
    const provider = createCapabilityHubLocalTestProvider(
      { enabled: true, maxOutcomeRecords: 20, runtimeMode: 'test' },
      { now },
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
      sessionLifetime: 'until_closed' as const,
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

  it('keeps a user Browser run alive beyond the former one-hour lease and issues fresh short grants', async () => {
    let clock = 1_700_000_000_000;
    const { provider, sourceRef, sourceRevision } = createProvider(() => clock);
    const control = { signal: new AbortController().signal };
    const owner = { tenantId: 'tenant-1', actor: { kind: 'user' as const, id: 'user-1' } };
    const begin = await provider.port.beginRun(
      { ...owner, requestId: 'persistent-begin' },
      control,
    );
    expect(begin).toMatchObject({ decision: 'allow', sessionLifetime: 'until_closed' });
    if (begin.decision !== 'allow') throw Error('Expected persistent run');
    const context = {
      ...owner,
      requestId: 'persistent-operation',
      runId: begin.runId,
      source: 'browser_ui' as const,
      sessionLifetime: 'until_closed' as const,
    };
    const open = await provider.port.authorize(
      context,
      {
        sourceRef,
        sourceRevision,
        runId: begin.runId,
        capabilityId: 'rc.browser.session.open',
        capabilityRevision: '1',
        action: 'open',
      },
      control,
    );
    if (open.decision !== 'allow') throw Error('Expected open authorization');
    const claims = JSON.parse(Buffer.from(open.grant!.split('.')[1], 'base64url').toString());
    expect(claims).toMatchObject({
      session_lifetime: 'until_closed',
      run_source: 'browser_ui',
      exp: Math.floor(clock / 1000) + 60,
    });
    expect(claims.run_deadline_at).toBeUndefined();
    await provider.port.recordOutcome(
      context,
      {
        sourceRef,
        authorizationId: open.authorizationId,
        capabilityId: 'rc.browser.session.open',
        action: 'open',
        decision: 'allow',
        outcome: 'success',
        openedSessionId: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321',
      },
      control,
    );
    await expect(
      provider.port.endRun(
        context,
        {
          reason: 'lease_expired',
          sourceRef,
          sessionId: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321',
        },
        control,
      ),
    ).rejects.toThrow('CAPABILITY_CONTEXT_REQUIRED');
    clock += 2 * 60 * 60_000;
    const status = await provider.port.authorize(
      { ...context, requestId: 'fresh-after-two-hours' },
      {
        sourceRef,
        sourceRevision,
        runId: begin.runId,
        sessionId: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321',
        capabilityId: 'rc.browser.session.status.read',
        capabilityRevision: '1',
        action: 'read',
      },
      control,
    );
    if (status.decision !== 'allow') throw new Error('Expected fresh Browser authorization');
    const freshClaims = JSON.parse(
      Buffer.from(status.grant!.split('.')[1], 'base64url').toString(),
    );
    expect(freshClaims).toMatchObject({
      session_lifetime: 'until_closed',
      run_source: 'browser_ui',
      session_id: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321',
      exp: Math.floor(clock / 1000) + 60,
    });
    expect(
      await provider.port.beginRun({ ...owner, requestId: 'persistent-begin' }, control),
    ).toMatchObject({ decision: 'allow', runId: begin.runId });
  });

  it('rejects persistent lifetime unless it is user-owned browser_ui without a run deadline', async () => {
    const { provider, sourceRef, sourceRevision } = createProvider(Date.now);
    const control = { signal: new AbortController().signal };
    const context: CapabilityExecutionContext = {
      requestId: 'invalid-lifetime',
      tenantId: 'tenant-1',
      actor: { kind: 'user', id: 'user-1' },
      runId: 'run',
      source: 'browser_ui',
      sessionLifetime: 'until_closed',
      deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    };
    await expect(
      provider.port.authorize(
        context,
        {
          sourceRef,
          sourceRevision,
          runId: context.runId,
          capabilityId: 'rc.browser.session.open',
          capabilityRevision: '1',
          action: 'open',
        },
        control,
      ),
    ).resolves.toMatchObject({ decision: 'deny', code: 'CAPABILITY_CONTEXT_REQUIRED' });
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

  it('binds a live session after two hours without a renewal exchange', async () => {
    let clock = 1_700_000_000_000;
    const { provider, sourceRef, sourceRevision } = createProvider(() => clock);
    const control = { signal: new AbortController().signal };
    const owner = { tenantId: 'tenant-1', actor: { kind: 'user' as const, id: 'user-1' } };
    const begin = await provider.port.beginRun(
      { ...owner, requestId: 'begin-persistent' },
      control,
    );
    if (begin.decision !== 'allow') throw Error('Expected persistent run');
    const context = {
      ...owner,
      requestId: 'open-persistent',
      runId: begin.runId,
      source: 'browser_ui' as const,
      sessionLifetime: 'until_closed' as const,
    };
    const open = await provider.port.authorize(
      context,
      {
        sourceRef,
        sourceRevision,
        runId: begin.runId,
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
        openedSessionId: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321',
      },
      control,
    );
    clock += 2 * 60 * 60_000;
    const boundContext = { ...context, conversationId: 'verified-conversation' };
    const bind = provider.port.bindBrowserRunConversation!;
    const bindingRequest = {
      version: 1 as const,
      conversationId: 'verified-conversation',
      expectedConversationId: null,
      expectedPolicyRevision: 'capability-hub-local-test-v1',
    };
    expect(await bind(boundContext, bindingRequest, control)).toMatchObject({
      decision: 'allow',
      runId: begin.runId,
    });
    const fresh = await provider.port.authorize(
      { ...boundContext, requestId: 'fresh-after-two-hours' },
      {
        sourceRef,
        sourceRevision,
        runId: begin.runId,
        sessionId: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321',
        capabilityId: 'rc.browser.session.status.read',
        capabilityRevision: '1',
        action: 'read',
      },
      control,
    );
    if (fresh.decision !== 'allow') throw new Error('Expected fresh Browser authorization');
    const claims = JSON.parse(Buffer.from(fresh.grant!.split('.')[1], 'base64url').toString());
    expect(claims).toMatchObject({
      session_lifetime: 'until_closed',
      run_source: 'browser_ui',
      session_id: 'b4f8d179-8ed2-4b14-9af9-dc5dd3cff321',
      exp: Math.floor(clock / 1000) + 60,
    });
  });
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

  it('reuses an idempotent user Browser run after two hours', async () => {
    let currentTime = 1_700_000_000_000;
    const { provider } = createProvider(() => currentTime);
    const request = {
      requestId: 'request-2',
      tenantId: 'tenant-1',
      actor: { kind: 'user' as const, id: 'user-1' },
    };
    const control = { signal: new AbortController().signal };
    const first = await provider.port.beginRun(request, control);
    currentTime += 2 * 60 * 60_000;
    const retry = await provider.port.beginRun(request, control);
    expect(first).toMatchObject({ decision: 'allow', sessionLifetime: 'until_closed' });
    expect(retry).toEqual(first);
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
        sessionLifetime: 'until_closed',
      },
      { sourceRef, sourceRevision },
      control,
    );
    if (transport.decision !== 'allow') throw Error('Expected a Browser transport');
    const claims = JSON.parse(Buffer.from(transport.token.split('.')[1], 'base64url').toString());
    expect(claims.run_source).toBe('browser_ui');
    expect(claims.session_lifetime).toBe('until_closed');
    expect(claims.run_id).toBe(run.runId);
    expect(claims.run_deadline_at).toBeUndefined();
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
        ...(source === 'browser_ui' && { sessionLifetime: 'until_closed' }),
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
        {
          sourceRef,
          sourceRevision,
          sessionId,
          ...(source === 'browser_ui' && { viewerAccessRevision: 1 }),
        },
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
        ...(source === 'browser_ui' && {
          session_lifetime: 'until_closed',
          run_source: 'browser_ui',
          viewer_access_revision: 1,
        }),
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
            { ...viewerContext, source: 'browser_ui', sessionLifetime: 'until_closed' },
            { sourceRef, sourceRevision, sessionId, viewerAccessRevision: 1 },
            control,
          ),
        ).resolves.toMatchObject({ decision: 'deny', code: 'CAPABILITY_DENIED' });
      }
    },
  );
});
