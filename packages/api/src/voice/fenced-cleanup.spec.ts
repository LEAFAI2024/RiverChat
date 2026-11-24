import {
  cleanupFencedAdmissions,
  reconcileExpiredAdmissions,
  runConfiguredFencedCleanup,
} from './fenced-cleanup';
import { createFencedEngineClient } from './fencing';

const safeConfirmation = {
  state: 'closed',
  media_close_confirmed: true,
  server_close_accepted: true,
  media_room_delete_accepted_at: '2026-11-22T10:00:00Z',
  expires_at: '2026-11-22T10:00:00Z',
  replay_safe_after: '2026-11-22T10:01:05Z',
  media_close_confirmed_at: '2026-11-22T11:00:00Z',
  media_room_absent_confirmed_at: '2026-11-22T11:00:00Z',
  worker_close_confirmed_at: '2026-11-22T11:00:00Z',
};

function setup() {
  const admissions = {
    listCleanupDue: jest.fn(async () => ['session-a']),
    listExpiredReconciliationCandidates: jest.fn(
      async (): Promise<Array<{ sessionId: string; requestId: string }>> => [],
    ),
    claimExpiredReconciliation: jest.fn(async () => ({
      state: 'claimed' as const,
      token: 'claim-a',
    })),
    releaseExpiredReconciliationClaim: jest.fn(async () => undefined),
    claimCleanup: jest.fn(async () => ({ state: 'claimed' as const, token: 'claim-a' })),
    ownsCleanupClaim: jest.fn(async () => true),
    getClaimedRequestId: jest.fn(async () => 'request-a'),
    markEngineClosedForTenant: jest.fn(async () => undefined),
    markClosedForTenant: jest.fn(async () => undefined),
  };
  const engine = {
    status: jest.fn(async () => ({ owner_epoch: 2, media_close_confirmed: false })),
    claim: jest.fn(async () => ({
      owner_epoch: 3,
      owner_claim_id: 'claim-a',
      media_close_confirmed: false,
    })),
    close: jest.fn(async () => safeConfirmation),
  };
  return { tenantId: 'tenant-a', admissions, engine, reportFailure: jest.fn() };
}

it('does not contact credentials or scan admissions when disabled', async () => {
  const s = setup();
  const credentials = { fencedClient: jest.fn() };
  await runConfiguredFencedCleanup({ ...s, enabled: false, credentials } as never);
  expect(credentials.fencedClient).not.toHaveBeenCalled();
  expect(s.admissions.listCleanupDue).not.toHaveBeenCalled();
});

it('reconciles only a twice-confirmed exact identity without claiming or closing Engine', async () => {
  const s = setup();
  const status = jest.fn(async () => safeConfirmation);
  await reconcileExpiredAdmissions({
    ...s,
    engine: { status },
    candidates: [{ sessionId: 'session-a', requestId: 'request-a' }],
  } as never);
  expect(status.mock.calls).toEqual([
    ['tenant-a', 'session-a', 'request-a'],
    ['tenant-a', 'session-a', 'request-a'],
  ]);
  expect(status.mock.invocationCallOrder[0]).toBeLessThan(
    s.admissions.claimExpiredReconciliation.mock.invocationCallOrder[0],
  );
  expect(s.admissions.claimExpiredReconciliation.mock.invocationCallOrder[0]).toBeLessThan(
    status.mock.invocationCallOrder[1],
  );
  expect(s.admissions.markEngineClosedForTenant).toHaveBeenCalledWith(
    'tenant-a',
    'session-a',
    'claim-a',
  );
  expect(s.admissions.markClosedForTenant).toHaveBeenCalledWith('tenant-a', 'session-a', 'claim-a');
  expect(s.engine.claim).not.toHaveBeenCalled();
  expect(s.engine.close).not.toHaveBeenCalled();
});

it.each([
  { state: 'closed', media_close_confirmed: true },
  { ...safeConfirmation, replay_safe_after: '2026-11-22T12:00:00Z' },
])('does not finalize without replay-safe room and worker evidence', async (status) => {
  const s = setup();
  await reconcileExpiredAdmissions({
    ...s,
    engine: { status: jest.fn().mockResolvedValue(status) },
    candidates: [{ sessionId: 'session-a', requestId: 'request-a' }],
  } as never);
  expect(s.admissions.claimExpiredReconciliation).not.toHaveBeenCalled();
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
});

it.each([
  { state: 'prepared', media_close_confirmed: true },
  { state: 'closed', media_close_confirmed: false },
])('does not claim when preflight Engine state is $state/$media_close_confirmed', async (state) => {
  const s = setup();
  await reconcileExpiredAdmissions({
    ...s,
    engine: { status: jest.fn().mockResolvedValue(state) },
    candidates: [{ sessionId: 'session-a', requestId: 'request-a' }],
  } as never);
  expect(s.admissions.claimExpiredReconciliation).not.toHaveBeenCalled();
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
});

it('releases its claim when the second Engine status is unconfirmed', async () => {
  const s = setup();
  const status = jest
    .fn()
    .mockResolvedValueOnce(safeConfirmation)
    .mockResolvedValueOnce({ state: 'closed', media_close_confirmed: false });
  await reconcileExpiredAdmissions({
    ...s,
    engine: { status },
    candidates: [{ sessionId: 'session-a', requestId: 'request-a' }],
  } as never);
  expect(s.admissions.releaseExpiredReconciliationClaim).toHaveBeenCalledWith(
    'tenant-a',
    'session-a',
    'claim-a',
  );
  expect(s.admissions.markEngineClosedForTenant).not.toHaveBeenCalled();
});

it('rejects a real v2 status response bound to a different request before claiming', async () => {
  const s = setup();
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const requestId = '22222222-2222-4222-8222-222222222222';
  const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        contract_version: '2',
        voice_session_id: sessionId,
        request_id: '33333333-3333-4333-8333-333333333333',
        tenant_ref: 'tenant-a',
        state: 'closed',
        expired: true,
        owner_epoch: 0,
        owner_claim_id: null,
        owner_purpose: null,
        contract_mode: '2',
        media_close_state: 'confirmed',
        media_close_confirmed: true,
        media_close_confirmed_at: '2026-11-22T11:00:00Z',
        server_close_accepted: true,
        media_room_delete_accepted_at: '2026-11-22T10:00:00Z',
        expires_at: '2026-11-22T10:00:00Z',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  );
  try {
    await reconcileExpiredAdmissions({
      ...s,
      candidates: [{ sessionId, requestId }],
      engine: createFencedEngineClient({
        baseUrl: 'http://127.0.0.1:3210',
        serviceKey: 'fixture',
        timeoutMs: 1000,
      }),
    });
    expect(s.admissions.claimExpiredReconciliation).not.toHaveBeenCalled();
    expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
    expect(s.reportFailure).toHaveBeenCalledWith('VOICE_RECONCILIATION_UNCONFIRMED');
  } finally {
    fetchSpy.mockRestore();
  }
});

it('does not finalize when a claim is busy, lost, or status is unknown', async () => {
  const s = setup();
  s.admissions.claimExpiredReconciliation.mockResolvedValueOnce({ state: 'busy' } as never);
  const status = jest.fn().mockResolvedValue(safeConfirmation);
  const run = () =>
    reconcileExpiredAdmissions({
      ...s,
      engine: { status },
      candidates: [{ sessionId: 'session-a', requestId: 'request-a' }],
    } as never);
  await run();
  s.admissions.ownsCleanupClaim.mockResolvedValueOnce(false);
  await run();
  status.mockRejectedValueOnce(new Error('unavailable'));
  await run();
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
  expect(s.engine.claim).not.toHaveBeenCalled();
  expect(s.engine.close).not.toHaveBeenCalled();
});

it('advances the bounded scan past an unconfirmed page on the next run', async () => {
  const s = setup();
  s.admissions.listCleanupDue.mockResolvedValue([]);
  s.admissions.listExpiredReconciliationCandidates
    .mockResolvedValueOnce([{ sessionId: 'a', requestId: 'ra' }])
    .mockResolvedValueOnce([{ sessionId: 'b', requestId: 'rb' }]);
  const engine = {
    ...s.engine,
    capabilities: jest.fn(),
    status: jest.fn().mockResolvedValue({ state: 'prepared', media_close_confirmed: false }),
  };
  const credentials = { fencedClient: jest.fn().mockResolvedValue(engine) };
  await runConfiguredFencedCleanup({
    ...s,
    tenantId: 'rotation-test',
    enabled: true,
    credentials,
  } as never);
  await runConfiguredFencedCleanup({
    ...s,
    tenantId: 'rotation-test',
    enabled: true,
    credentials,
  } as never);
  expect(s.admissions.listExpiredReconciliationCandidates).toHaveBeenNthCalledWith(
    1,
    'rotation-test',
  );
  expect(s.admissions.listExpiredReconciliationCandidates).toHaveBeenNthCalledWith(
    2,
    'rotation-test',
  );
  expect(engine.status).toHaveBeenCalledWith('rotation-test', 'b', 'rb');
});

it('does not claim or fall back when v2 capability verification fails', async () => {
  const s = setup();
  const credentials = {
    fencedClient: jest.fn(async () => ({
      capabilities: jest.fn().mockRejectedValue(new Error('unsupported')),
    })),
  };
  await expect(
    runConfiguredFencedCleanup({ ...s, enabled: true, credentials } as never),
  ).rejects.toThrow('unsupported');
  expect(s.admissions.claimCleanup).not.toHaveBeenCalled();
});

it('does not contact Engine when there is no due admission', async () => {
  const s = setup();
  s.admissions.listCleanupDue.mockResolvedValueOnce([]);
  const credentials = { fencedClient: jest.fn() };
  await runConfiguredFencedCleanup({ ...s, enabled: true, credentials } as never);
  expect(credentials.fencedClient).not.toHaveBeenCalled();
});

it('uses the configured tenant for both credentials and admission scans', async () => {
  const s = setup();
  const engine = { ...s.engine, capabilities: jest.fn(async () => undefined) };
  const credentials = { fencedClient: jest.fn(async () => engine) };
  await runConfiguredFencedCleanup({
    ...s,
    tenantId: 'tenant-b',
    enabled: true,
    credentials,
  } as never);
  expect(credentials.fencedClient).toHaveBeenCalledWith('tenant-b');
  expect(s.admissions.listCleanupDue).toHaveBeenCalledWith('tenant-b');
  expect(s.admissions.markClosedForTenant).toHaveBeenCalledWith('tenant-b', 'session-a', 'claim-a');
});

it('claims and closes the exact tenant/session/epoch before token-bound finalization', async () => {
  const s = setup();
  await cleanupFencedAdmissions(s as never);
  expect(s.engine.status).toHaveBeenCalledWith('tenant-a', 'session-a', 'request-a');
  expect(s.engine.claim).toHaveBeenCalledWith({
    tenantId: 'tenant-a',
    sessionId: 'session-a',
    requestId: 'request-a',
    claimId: 'claim-a',
    expectedEpoch: 2,
    purpose: 'close',
  });
  expect(s.engine.close).toHaveBeenCalledWith('tenant-a', 'session-a', 3, 'request-a');
  expect(s.admissions.markClosedForTenant).toHaveBeenCalledWith('tenant-a', 'session-a', 'claim-a');
  expect(s.reportFailure).not.toHaveBeenCalled();
});

it('stops before a remote close if a replacement has taken the local claim', async () => {
  const s = setup();
  s.admissions.ownsCleanupClaim
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  await cleanupFencedAdmissions(s as never);
  expect(s.engine.claim).toHaveBeenCalledTimes(1);
  expect(s.engine.close).not.toHaveBeenCalled();
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
  expect(s.reportFailure).toHaveBeenCalledWith('VOICE_CLEANUP_UNCONFIRMED');
});

it('does not refresh a lost owner claim after reading Engine status', async () => {
  const s = setup();
  s.admissions.ownsCleanupClaim
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  await cleanupFencedAdmissions(s as never);
  expect(s.engine.status).toHaveBeenCalledTimes(1);
  expect(s.engine.claim).not.toHaveBeenCalled();
  expect(s.engine.close).not.toHaveBeenCalled();
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
});

it('retains the claim when the remote room close fails', async () => {
  const s = setup();
  s.engine.close.mockRejectedValueOnce(new Error('network'));
  await cleanupFencedAdmissions(s as never);
  expect(s.admissions.markEngineClosedForTenant).not.toHaveBeenCalled();
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
  expect(s.reportFailure).toHaveBeenCalledWith('VOICE_CLEANUP_UNCONFIRMED');
});

it('defers finalization after an accepted deletion while replay protection is pending', async () => {
  const s = setup();
  const deferAcceptedClose = jest.fn(async () => undefined);
  Object.assign(s.admissions, { deferAcceptedClose });
  s.engine.close.mockResolvedValueOnce({
    state: 'closed',
    media_close_state: 'pending',
    media_close_confirmed: false,
    server_close_accepted: true,
    media_room_delete_accepted_at: '2026-11-22T11:30:00Z',
  } as never);
  await cleanupFencedAdmissions(s as never);
  expect(deferAcceptedClose).toHaveBeenCalledWith('tenant-a', 'session-a', 'claim-a');
  expect(s.admissions.markEngineClosedForTenant).not.toHaveBeenCalled();
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
});

it('retries an existing close owner without a new claim until the third round confirms cleanup', async () => {
  const s = setup();
  const deferAcceptedClose = jest.fn(async () => undefined);
  Object.assign(s.admissions, { deferAcceptedClose });
  const pendingStatus = {
    owner_epoch: 3,
    owner_claim_id: 'original-owner',
    owner_purpose: 'close',
    state: 'closed',
    media_close_confirmed: false,
    server_close_accepted: true,
    media_room_delete_accepted_at: '2026-11-22T11:30:00Z',
  };
  s.engine.status.mockResolvedValue(pendingStatus as never);
  s.engine.close
    .mockResolvedValueOnce(pendingStatus as never)
    .mockResolvedValueOnce(pendingStatus as never)
    .mockResolvedValueOnce(safeConfirmation as never);
  await cleanupFencedAdmissions(s as never);
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
  await cleanupFencedAdmissions(s as never);
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
  await cleanupFencedAdmissions(s as never);
  expect(s.engine.status).toHaveBeenCalledTimes(3);
  expect(s.engine.claim).not.toHaveBeenCalled();
  expect(s.engine.close).toHaveBeenCalledTimes(3);
  expect(s.engine.close).toHaveBeenNthCalledWith(1, 'tenant-a', 'session-a', 3, 'request-a');
  expect(s.engine.close).toHaveBeenNthCalledWith(2, 'tenant-a', 'session-a', 3, 'request-a');
  expect(s.engine.close).toHaveBeenNthCalledWith(3, 'tenant-a', 'session-a', 3, 'request-a');
  expect(deferAcceptedClose).toHaveBeenCalledTimes(2);
  expect(s.admissions.markClosedForTenant).toHaveBeenCalledTimes(1);
});

it('retains pending cleanup when a close response fails after Engine persisted its delete receipt', async () => {
  const s = setup();
  const deferAcceptedClose = jest.fn(async () => undefined);
  Object.assign(s.admissions, { deferAcceptedClose });
  s.engine.close.mockRejectedValueOnce(new Error('observation timeout'));
  s.engine.status.mockResolvedValueOnce({ owner_epoch: 2, media_close_confirmed: false });
  s.engine.status.mockResolvedValueOnce({
    owner_epoch: 3,
    owner_claim_id: 'claim-a',
    owner_purpose: 'close',
    state: 'closed',
    media_close_confirmed: false,
    server_close_accepted: true,
    media_room_delete_accepted_at: '2026-11-22T11:30:00Z',
  } as never);
  await cleanupFencedAdmissions(s as never);
  expect(deferAcceptedClose).toHaveBeenCalledWith('tenant-a', 'session-a', 'claim-a');
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
});

it('uses a new local token and current Engine epoch after an uncertain prior claim', async () => {
  const s = setup();
  s.admissions.claimCleanup
    .mockResolvedValueOnce({ state: 'claimed', token: 'old-claim' })
    .mockResolvedValueOnce({ state: 'claimed', token: 'new-claim' });
  s.engine.status
    .mockResolvedValueOnce({ owner_epoch: 2, media_close_confirmed: false })
    .mockResolvedValueOnce({ owner_epoch: 3, media_close_confirmed: false });
  s.engine.claim
    .mockRejectedValueOnce(new Error('response lost'))
    .mockResolvedValueOnce({ owner_epoch: 4, media_close_confirmed: false });
  await cleanupFencedAdmissions(s as never);
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
  await cleanupFencedAdmissions(s as never);
  expect(s.engine.claim).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      claimId: 'new-claim',
      expectedEpoch: 3,
    }),
  );
  expect(s.admissions.markClosedForTenant).toHaveBeenCalledWith(
    'tenant-a',
    'session-a',
    'new-claim',
  );
});

it('uses a confirmed room deletion without making another remote close', async () => {
  const s = setup();
  s.engine.status.mockResolvedValueOnce({ owner_epoch: 2, ...safeConfirmation } as never);
  await cleanupFencedAdmissions(s as never);
  expect(s.engine.claim).not.toHaveBeenCalled();
  expect(s.engine.close).not.toHaveBeenCalled();
  expect(s.admissions.markClosedForTenant).toHaveBeenCalledWith('tenant-a', 'session-a', 'claim-a');
});

it('never marks the admission closed when the local token is rejected', async () => {
  const s = setup();
  s.admissions.markEngineClosedForTenant.mockRejectedValueOnce(new Error('claim changed'));
  await cleanupFencedAdmissions(s as never);
  expect(s.admissions.markClosedForTenant).not.toHaveBeenCalled();
  expect(s.reportFailure).toHaveBeenCalledWith('VOICE_CLEANUP_UNCONFIRMED');
});

it('does not finalize when the real v2 transport receives an unconfirmed room response', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const token = '22222222-2222-4222-8222-222222222222';
  const requestId = '33333333-3333-4333-8333-333333333333';
  const base = {
    contract_version: '2',
    voice_session_id: sessionId,
    request_id: requestId,
    tenant_ref: 'tenant-a',
    state: 'closed',
    expired: false,
    owner_epoch: 1,
    owner_claim_id: token,
    owner_purpose: 'close',
    contract_mode: '2',
    media_close_state: 'pending',
    media_close_confirmed: false,
    media_close_confirmed_at: null,
    expires_at: '2026-11-22T12:00:00Z',
  };
  const reply = (body: object, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const fetchSpy = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      reply({ ...base, owner_epoch: 0, owner_claim_id: null, owner_purpose: null }),
    )
    .mockResolvedValueOnce(reply(base, 201))
    .mockResolvedValueOnce(reply(base));
  const admissions = {
    listCleanupDue: jest.fn(async () => [sessionId]),
    claimCleanup: jest.fn(async () => ({ state: 'claimed' as const, token })),
    ownsCleanupClaim: jest.fn(async () => true),
    getClaimedRequestId: jest.fn(async () => requestId),
    markEngineClosedForTenant: jest.fn(async () => undefined),
    markClosedForTenant: jest.fn(async () => undefined),
  };
  const reportFailure = jest.fn();
  try {
    await cleanupFencedAdmissions({
      tenantId: 'tenant-a',
      admissions,
      engine: createFencedEngineClient({
        baseUrl: 'http://127.0.0.1:3210',
        serviceKey: 'fixture',
        timeoutMs: 1000,
      }),
      reportFailure,
    });
    expect(admissions.markClosedForTenant).not.toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledWith('VOICE_CLEANUP_UNCONFIRMED');
  } finally {
    fetchSpy.mockRestore();
  }
});

it('finalizes only after the real v2 transport validates a confirmed room receipt', async () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const token = '22222222-2222-4222-8222-222222222222';
  const requestId = '33333333-3333-4333-8333-333333333333';
  const base = {
    contract_version: '2',
    voice_session_id: sessionId,
    request_id: requestId,
    tenant_ref: 'tenant-a',
    state: 'closed',
    expired: false,
    owner_epoch: 1,
    owner_claim_id: token,
    owner_purpose: 'close',
    contract_mode: '2',
    media_close_state: 'pending',
    media_close_confirmed: false,
    media_close_confirmed_at: null,
    expires_at: '2026-11-22T12:00:00Z',
  };
  const reply = (body: object, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const spy = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(
      reply({ ...base, owner_epoch: 0, owner_claim_id: null, owner_purpose: null }),
    )
    .mockResolvedValueOnce(reply(base, 201))
    .mockResolvedValueOnce(
      reply({
        ...base,
        media_close_state: 'confirmed',
        media_close_confirmed: true,
        server_close_accepted: true,
        media_room_delete_accepted_at: '2026-11-22T10:00:00Z',
        expires_at: '2026-11-22T10:00:00Z',
        media_close_confirmed_at: '2026-11-22T11:00:00Z',
        replay_safe_after: '2026-11-22T10:01:05Z',
        media_room_absent_confirmed_at: '2026-11-22T11:00:00Z',
        worker_close_confirmed_at: '2026-11-22T11:00:00Z',
      }),
    );
  const admissions = {
    listCleanupDue: jest.fn(async () => [sessionId]),
    claimCleanup: jest.fn(async () => ({ state: 'claimed' as const, token })),
    ownsCleanupClaim: jest.fn(async () => true),
    getClaimedRequestId: jest.fn(async () => requestId),
    markEngineClosedForTenant: jest.fn(async () => undefined),
    markClosedForTenant: jest.fn(async () => undefined),
  };
  try {
    await cleanupFencedAdmissions({
      tenantId: 'tenant-a',
      admissions,
      engine: createFencedEngineClient({
        baseUrl: 'http://127.0.0.1:3210',
        serviceKey: 'fixture',
        timeoutMs: 1000,
      }),
      reportFailure: jest.fn(),
    });
    expect(admissions.markClosedForTenant).toHaveBeenCalledWith('tenant-a', sessionId, token);
    expect(spy).toHaveBeenCalledTimes(3);
  } finally {
    spy.mockRestore();
  }
});
