import type { CapabilityHubBrowserRunRenewalRequest } from './capabilityHub';
import { createBrowserLeaseCoordinator } from './browserLeaseCoordinator';

const oldExpiry = '2030-01-01T00:00:00.000Z';
const newExpiry = '2030-01-01T00:30:00.000Z';
const original = {
  runId: 'run',
  sourceRef: 'source',
  sourceRevision: 'rev',
  sessionId: 'session',
  leaseExpiresAt: oldExpiry,
  policyRevision: 'policy',
};

function setup() {
  let current = { ...original };
  const reauthorize = jest.fn().mockResolvedValue(true);
  const observe = jest.fn();
  const requests: CapabilityHubBrowserRunRenewalRequest[] = [];
  const issue = jest.fn(async (request: CapabilityHubBrowserRunRenewalRequest) => {
    requests.push(request);
    return {
      decision: 'allow' as const,
      version: 1 as const,
      renewalId: request.renewalId,
      runId: 'run',
      sessionId: 'session',
      previousLeaseExpiresAt: oldExpiry,
      leaseExpiresAt: newExpiry,
      policyRevision: 'policy',
      grant: 'signed',
    };
  });
  const send = jest.fn(async () => ({
    version: 1,
    run_id: 'run',
    session_id: 'session',
    renewal_id: requests[requests.length - 1].renewalId,
    deadline_at: newExpiry,
  }));
  const commit = jest.fn((_old, expiry, policy) => {
    current = { ...current, leaseExpiresAt: expiry, policyRevision: policy };
    return true;
  });
  const coordinator = createBrowserLeaseCoordinator({
    current: () => current,
    reauthorize,
    issue,
    send,
    commit,
    observe,
    now: () => Date.parse(oldExpiry) - 60_000,
  });
  return { coordinator, reauthorize, requests, issue, send, commit, observe };
}

describe('browser lease coordinator', () => {
  it('commits only after the exact Engine acknowledgement', async () => {
    const s = setup();
    await expect(s.coordinator.renew(new AbortController().signal)).resolves.toBe(newExpiry);
    expect(s.reauthorize).toHaveBeenCalledTimes(1);
    expect(s.commit).toHaveBeenCalledWith(original, newExpiry, 'policy');
    expect(s.observe.mock.calls.map(([stage]) => stage)).toEqual([
      'lease_renewal_authorized',
      'lease_renewal_grant_issued',
      'lease_renewal_engine_acknowledged',
      'lease_renewal_committed',
    ]);
  });

  it('reauthorizes and retries an uncertain acknowledgement with the same renewal id', async () => {
    const s = setup();
    s.send.mockRejectedValueOnce(new Error('connection lost'));
    await expect(s.coordinator.renew(new AbortController().signal)).rejects.toThrow(
      'connection lost',
    );
    expect(s.commit).not.toHaveBeenCalled();
    expect(s.observe).toHaveBeenCalledWith('lease_renewal_engine_ack_missing', undefined);
    await expect(s.coordinator.renew(new AbortController().signal)).resolves.toBe(newExpiry);
    expect(s.requests[0].renewalId).toBe(s.requests[1].renewalId);
    expect(s.reauthorize).toHaveBeenCalledTimes(2);
  });

  it('does not commit an acknowledgement for another session', async () => {
    const s = setup();
    s.send.mockImplementationOnce(async () => ({
      version: 1,
      run_id: 'run',
      session_id: 'other',
      renewal_id: s.requests[0].renewalId,
      deadline_at: newExpiry,
    }));
    await expect(s.coordinator.renew(new AbortController().signal)).rejects.toThrow(
      'BROWSER_LEASE_INVALID_ACK',
    );
    expect(s.commit).not.toHaveBeenCalled();
  });

  it('denies renewal if the owner no longer has access', async () => {
    const s = setup();
    s.reauthorize.mockResolvedValueOnce(false);
    await expect(s.coordinator.renew(new AbortController().signal)).rejects.toThrow(
      'BROWSER_RUN_FORBIDDEN',
    );
    expect(s.issue).not.toHaveBeenCalled();
    expect(s.observe).toHaveBeenCalledWith('lease_renewal_denied', undefined);
  });
});
