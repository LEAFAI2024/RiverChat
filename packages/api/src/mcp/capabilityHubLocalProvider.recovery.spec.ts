import { spawnSync } from 'node:child_process';
import { createPublicKey, verify } from 'node:crypto';
import type { CapabilityExecutionContext, CapabilityOutcome } from './capabilityHub';
import type { CapabilityHubLocalTestProvider } from './capabilityHubLocalProvider';
import {
  createCapabilityHubBrowserBindings,
  createCapabilityHubLocalTestProvider,
} from './capabilityHubLocalProvider';
import { createCapabilitySourceIdentity } from './capabilityHub';

const clock = 1_700_000_000_000;
const sourceRef = `rcs_${'a'.repeat(32)}`;
const sourceRevision = 'fixture-browser-v1';
const control = () => ({ signal: new AbortController().signal });
const context: CapabilityExecutionContext = {
  tenantId: 'fixture-tenant',
  actor: { kind: 'user', id: 'fixture-owner' },
  requestId: 'fixture-close',
  runId: '11111111-1111-4111-8111-111111111111',
  source: 'browser_ui',
  sessionLifetime: 'until_closed',
};
function fixture() {
  const provider = createCapabilityHubLocalTestProvider(
    { enabled: true, maxOutcomeRecords: 20, runtimeMode: 'test' },
    { now: () => clock },
  );
  const { sourceRevision: _revision, ...sourceIdentity } = createCapabilitySourceIdentity({
    serverName: 'fixture-browser',
    sourceRevision,
    config: { type: 'streamable-http', url: 'https://browser.example.test/mcp', source: 'yaml' },
  });
  provider.registerSource({
    tenantId: context.tenantId,
    sourceRef,
    sourceRevision,
    sourceIdentity,
    enabled: true,
    bindings: createCapabilityHubBrowserBindings({ sourceRef, sourceRevision, sourceIdentity }),
  });
  return provider;
}
function recover(provider: CapabilityHubLocalTestProvider, scope = context) {
  const method = provider.port.recoverBrowserRunCleanup;
  if (!method) throw new Error('Recovery issuer required');
  return method(scope, { sourceRef, sourceRevision }, control());
}
function verifiedClaims(provider: CapabilityHubLocalTestProvider, token: string) {
  const [header, payload, signature] = token.split('.');
  const jwk = provider.getJwks().keys[0];
  expect(
    verify(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(signature, 'base64url'),
    ),
  ).toBe(true);
  return JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, unknown>;
}

test('issues one session-only close grant from the same recovery authorization and records its terminal outcome', async () => {
  const provider = fixture();
  const first = await recover(provider);
  const request = {
    sourceRef,
    sourceRevision,
    sessionId: '22222222-2222-4222-8222-222222222222',
    cleanupAuthorizationId: first.cleanupAuthorizationId,
  };
  const method = provider.port.recoverBrowserSessionCleanup!;
  const second = await method(context, request, control());
  expect(verifiedClaims(provider, second.grant)).toMatchObject({
    aud: 'riverchat-browser-session-lifecycle',
    token_use: 'browser_session_review_close',
    tid: context.tenantId,
    actor: context.actor,
    run_id: context.runId,
    session_id: request.sessionId,
    capability_id: 'rc.browser.session.close',
    action: 'close',
  });
  await expect(method(context, request, control())).rejects.toThrow('CAPABILITY_CONTEXT_REQUIRED');
  await provider.port.recordOutcome(
    context,
    {
      ...outcome(first.cleanupAuthorizationId),
      runCancellation: undefined,
      cleanup: {
        verified: true,
        contextClosed: true,
        profileRemoved: true,
        processExitVerified: true,
        remainingPids: [],
      },
    },
    control(),
  );
  expect(provider.getOutcomes(context.tenantId)).toHaveLength(1);
});

test.each(['actor', 'run', 'request', 'source', 'revision', 'authorization', 'session'])(
  'rejects a second-step %s mismatch without consuming the correct recovery authorization',
  async (field) => {
    const provider = fixture();
    const first = await recover(provider);
    const scope = { ...context, actor: { ...context.actor } };
    const request = {
      sourceRef,
      sourceRevision,
      sessionId: '22222222-2222-4222-8222-222222222222',
      cleanupAuthorizationId: first.cleanupAuthorizationId,
    };
    if (field === 'actor') scope.actor.id = 'foreign-owner';
    if (field === 'run') scope.runId = '33333333-3333-4333-8333-333333333333';
    if (field === 'request') scope.requestId = 'foreign-request';
    if (field === 'source') request.sourceRef = `rcs_${'b'.repeat(32)}`;
    if (field === 'revision') request.sourceRevision = 'foreign-revision';
    if (field === 'authorization') request.cleanupAuthorizationId = 'foreign-authorization';
    if (field === 'session') request.sessionId = 'invalid-session';
    const method = provider.port.recoverBrowserSessionCleanup!;
    await expect(method(scope, request, control())).rejects.toThrow();
    await expect(
      method(
        context,
        {
          sourceRef,
          sourceRevision,
          sessionId: '22222222-2222-4222-8222-222222222222',
          cleanupAuthorizationId: first.cleanupAuthorizationId,
        },
        control(),
      ),
    ).resolves.toHaveProperty('grant');
  },
);
function outcome(authorizationId: string): CapabilityOutcome {
  return {
    sourceRef,
    authorizationId,
    capabilityId: 'rc.browser.session.close',
    action: 'close',
    decision: 'allow',
    outcome: 'success',
    runCancellation: { runId: context.runId, status: 'cancelled_before_start' },
  };
}

test('a fresh provider with no process-local run state issues only exact owner-claimed run cancellation', async () => {
  const provider = fixture();
  const result = await recover(provider);
  expect(result.cleanupRequired).toBe(true);
  const claims = verifiedClaims(provider, result.cleanupRunLifecycleGrant);
  expect(claims).toMatchObject({
    aud: 'riverchat-browser-session-lifecycle',
    token_use: 'browser_run_cancel_v1',
    cleanup_intent: 'owner_close_recovery',
    tid: context.tenantId,
    actor: context.actor,
    sub: context.runId,
    run_id: context.runId,
    run_source: 'browser_ui',
    source_ref: sourceRef,
    source_revision: sourceRevision,
    request_id: context.requestId,
    capability_id: 'rc.browser.session.close',
    capability_revision: '1',
    action: 'close',
    scope: 'rc.browser.session.close',
  });
  expect(claims).not.toHaveProperty('session_id');
  expect((claims.exp as number) - (claims.iat as number)).toBe(60);
  expect(provider.getOutcomes(context.tenantId)).toEqual([]);
  expect(
    await provider.port.issueBrowserViewerTicketGrant(
      context,
      {
        sourceRef,
        sourceRevision,
        sessionId: '22222222-2222-4222-8222-222222222222',
        viewerAccessRevision: 1,
      },
      control(),
    ),
  ).toMatchObject({ decision: 'deny' });
});

test('recovery never claims success without verified same-run terminal evidence and consumes an outcome once', async () => {
  const provider = fixture();
  const result = await recover(provider);
  await expect(
    provider.port.recordOutcome(
      context,
      { ...outcome(result.cleanupAuthorizationId), runCancellation: undefined },
      control(),
    ),
  ).rejects.toThrow('CAPABILITY_CLEANUP_FAILED');
  await expect(
    provider.port.recordOutcome(
      context,
      {
        ...outcome(result.cleanupAuthorizationId),
        runCancellation: { runId: 'foreign-run', status: 'cancelled_before_start' },
      },
      control(),
    ),
  ).rejects.toThrow();
  expect(provider.getOutcomes(context.tenantId)).toEqual([]);
  await provider.port.recordOutcome(context, outcome(result.cleanupAuthorizationId), control());
  expect(provider.getOutcomes(context.tenantId)).toHaveLength(1);
  await expect(
    provider.port.recordOutcome(context, outcome(result.cleanupAuthorizationId), control()),
  ).rejects.toThrow();
});

test('failed cleanup issues a fresh replay-protected attempt without pretending the run is closed', async () => {
  const provider = fixture();
  const first = await recover(provider);
  await provider.port.recordOutcome(
    context,
    {
      ...outcome(first.cleanupAuthorizationId),
      outcome: 'cleanup_failure',
      runCancellation: undefined,
      safeCode: 'CAPABILITY_CLEANUP_FAILED',
    },
    control(),
  );
  const second = await recover(provider, { ...context, requestId: 'fixture-retry' });
  expect(second.cleanupRequired).toBe(true);
  expect(second.cleanupAuthorizationId).not.toBe(first.cleanupAuthorizationId);
  expect(verifiedClaims(provider, second.cleanupRunLifecycleGrant).jti).not.toBe(
    verifiedClaims(provider, first.cleanupRunLifecycleGrant).jti,
  );
  expect(provider.getOutcomes(context.tenantId)[0].outcome).toBe('cleanup_failure');
});

test('source revision, tenant, user UI lifetime and aborted control are enforced', async () => {
  const provider = fixture();
  const method = provider.port.recoverBrowserRunCleanup;
  if (!method) throw new Error('Recovery issuer required');
  await expect(method(context, { sourceRef, sourceRevision: 'stale' }, control())).rejects.toThrow(
    'CAPABILITY_REVISION_MISMATCH',
  );
  await expect(recover(provider, { ...context, tenantId: 'foreign-tenant' })).rejects.toThrow(
    'CAPABILITY_NOT_REGISTERED',
  );
  for (const invalid of [
    { ...context, actor: { kind: 'service' as const, id: 'service' } },
    { ...context, source: 'chat' as const, sessionLifetime: undefined },
    { ...context, sessionLifetime: undefined },
    { ...context, runId: '../other-run' },
    { ...context, actor: { kind: 'user' as const, id: '' } },
  ])
    await expect(recover(provider, invalid)).rejects.toThrow('CAPABILITY_CONTEXT_REQUIRED');
  const abort = new AbortController();
  abort.abort();
  await expect(
    method(context, { sourceRef, sourceRevision }, { signal: abort.signal }),
  ).rejects.toThrow();
});

test('normal source revocation preserves close-only recovery', async () => {
  const provider = fixture();
  provider.setSourceEnabled(context.tenantId, sourceRef, false);
  expect(verifiedClaims(provider, (await recover(provider)).cleanupRunLifecycleGrant).action).toBe(
    'close',
  );
});

test('a known foreign-owner run cannot be claimed by recovery', async () => {
  const provider = fixture();
  const begin = await provider.port.beginRun(
    { tenantId: context.tenantId, actor: context.actor, requestId: 'begin' },
    control(),
  );
  if (begin.decision !== 'allow') throw new Error('Run required');
  const bound = { ...context, runId: begin.runId };
  const open = await provider.port.authorize(
    bound,
    {
      sourceRef,
      sourceRevision,
      runId: bound.runId,
      capabilityId: 'rc.browser.session.open',
      capabilityRevision: '1',
      action: 'open',
    },
    control(),
  );
  expect(open.decision).toBe('allow');
  await expect(
    recover(provider, { ...bound, actor: { kind: 'user', id: 'foreign-user' } }),
  ).rejects.toThrow('CAPABILITY_DENIED');
});

test('recovery outcome must identify its exact issued authorization and source', async () => {
  const provider = fixture();
  const result = await recover(provider);
  await expect(
    provider.port.recordOutcome(
      context,
      { ...outcome(result.cleanupAuthorizationId), authorizationId: undefined },
      control(),
    ),
  ).rejects.toThrow('CAPABILITY_AUTHORITY_UNAVAILABLE');
  await expect(
    provider.port.recordOutcome(
      context,
      { ...outcome(result.cleanupAuthorizationId), sourceRef: undefined },
      control(),
    ),
  ).rejects.toThrow('CAPABILITY_AUTHORITY_UNAVAILABLE');
  await provider.port.recordOutcome(
    context,
    {
      ...outcome(result.cleanupAuthorizationId),
      runCancellation: undefined,
      cleanup: {
        verified: true,
        contextClosed: true,
        profileRemoved: true,
        processExitVerified: true,
        remainingPids: [],
      },
    },
    control(),
  );
  expect(provider.getOutcomes(context.tenantId)[0].cleanup?.verified).toBe(true);
});

// Optional cross-repository verification uses an explicitly mounted, read-only Engine source.
// The child performs cryptographic checks only; it never starts a server or Browser.
if (process.env.CAPABILITY_TEST_ENGINE_SOURCE) {
  test('real Engine verifier accepts only this Hub run-cancel grant, rejects replay and other uses', async () => {
    const provider = fixture();
    const first = await recover(provider);
    const second = await recover(provider, { ...context, requestId: 'fresh-attempt' });
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        String.raw`
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      const input = JSON.parse(readFileSync(0, 'utf8'));
      const { createCapabilityGrantVerifier } = await import(process.env.CAPABILITY_TEST_ENGINE_SOURCE);
      const verifier = createCapabilityGrantVerifier({ issuer: input.issuer, jwksUrl: 'https://fixture.example.test/.well-known/capability-hub/jwks.json',
        production: true, now: () => input.clock, fetchImpl: async () => ({ ok: true, json: async () => input.jwks }) });
      await assert.rejects(() => verifier.verifySessionLifecycleGrant(input.first, { operation: 'cancel_run', runId: 'foreign-run' }));
      const verified = await verifier.verifySessionLifecycleGrant(input.first, { operation: 'cancel_run', runId: input.context.runId });
      assert.equal(verified.tenantId, input.context.tenantId);
      assert.deepEqual(verified.actor, input.context.actor);
      assert.equal(verified.sourceRef, input.sourceRef);
      assert.equal(verified.sourceRevision, input.sourceRevision);
      assert.equal(verified.requestId, input.context.requestId);
      assert.equal(verified.cleanupIntent, 'owner_close_recovery');
      await assert.rejects(() => verifier.verifySessionLifecycleGrant(input.first, { operation: 'cancel_run', runId: input.context.runId }), /CAPABILITY_GRANT_REPLAYED/);
      await assert.rejects(() => verifier.verifyGrant(input.second));
      await assert.rejects(() => verifier.verifySessionLifecycleGrant(input.second, { operation: 'close', sessionId: 'foreign-session' }));
      const fresh = await verifier.verifySessionLifecycleGrant(input.second, { operation: 'cancel_run', runId: input.context.runId });
      assert.notEqual(fresh.jti, verified.jti);
      process.stdout.write('ENGINE_RUN_CANCEL_PAIRING_PASSED');
    `,
      ],
      {
        env: { ...process.env },
        encoding: 'utf8',
        timeout: 15_000,
        input: JSON.stringify({
          issuer: provider.issuer,
          jwks: provider.getJwks(),
          clock,
          context,
          sourceRef,
          sourceRevision,
          first: first.cleanupRunLifecycleGrant,
          second: second.cleanupRunLifecycleGrant,
        }),
      },
    );
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: '' });
    expect(result.stdout).toBe('ENGINE_RUN_CANCEL_PAIRING_PASSED');
  });
}
