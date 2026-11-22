import { cleanupFencedAdmissions, runConfiguredFencedCleanup } from './fenced-cleanup';
import { createFencedEngineClient } from './fencing';

function setup() {
  const admissions = {
    listCleanupDue: jest.fn(async () => ['session-a']),
    claimCleanup: jest.fn(async () => ({ state: 'claimed' as const, token: 'claim-a' })),
    ownsCleanupClaim: jest.fn(async () => true),
    getClaimedRequestId: jest.fn(async () => 'request-a'),
    markEngineClosedForTenant: jest.fn(async () => undefined),
    markClosedForTenant: jest.fn(async () => undefined),
  };
  const engine = {
    status: jest.fn(async () => ({ owner_epoch: 2, media_close_confirmed: false })),
    claim: jest.fn(async () => ({ owner_epoch: 3, media_close_confirmed: false })),
    close: jest.fn(async () => ({ media_close_confirmed: true })),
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
  s.engine.status.mockResolvedValueOnce({ owner_epoch: 2, media_close_confirmed: true });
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
        media_close_confirmed_at: '2026-11-22T11:00:00Z',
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
