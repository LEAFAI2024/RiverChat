import { randomUUID } from 'node:crypto';
import type {
  CapabilityHubBrowserRunRenewalDecision,
  CapabilityHubBrowserRunRenewalRequest,
} from './capabilityHub';

type LeaseIdentity = {
  runId: string;
  sourceRef: string;
  sourceRevision: string;
  sessionId: string;
  leaseExpiresAt: string;
  policyRevision: string;
  conversationId?: string;
};

type LeaseAck = {
  version: number;
  session_id: string;
  run_id: string;
  renewal_id: string;
  deadline_at: string;
};

/** One coordinator per run. An uncertain Engine result retains its renewal ID for retry. */
export function createBrowserLeaseCoordinator(deps: {
  current: () => LeaseIdentity | undefined;
  reauthorize: (signal: AbortSignal) => Promise<boolean>;
  issue: (
    request: CapabilityHubBrowserRunRenewalRequest,
    signal: AbortSignal,
  ) => Promise<CapabilityHubBrowserRunRenewalDecision>;
  send: (grant: string, sessionId: string, signal: AbortSignal) => Promise<LeaseAck>;
  commit: (oldLease: LeaseIdentity, newExpiry: string, newPolicyRevision: string) => boolean;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let pending:
    | { original: LeaseIdentity; request: CapabilityHubBrowserRunRenewalRequest }
    | undefined;
  let inFlight: Promise<string> | undefined;
  const same = (a: LeaseIdentity, b: LeaseIdentity) =>
    a.runId === b.runId &&
    a.sourceRef === b.sourceRef &&
    a.sourceRevision === b.sourceRevision &&
    a.sessionId === b.sessionId &&
    a.conversationId === b.conversationId &&
    a.leaseExpiresAt === b.leaseExpiresAt &&
    a.policyRevision === b.policyRevision;

  async function renew(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const original = deps.current();
    if (
      !original ||
      !Number.isFinite(Date.parse(original.leaseExpiresAt)) ||
      Date.parse(original.leaseExpiresAt) <= now()
    )
      throw new Error('BROWSER_LEASE_EXPIRED');
    if (pending && !same(pending.original, original)) throw new Error('BROWSER_LEASE_CHANGED');
    if (!(await deps.reauthorize(signal))) throw new Error('BROWSER_RUN_FORBIDDEN');
    signal.throwIfAborted();
    const current = deps.current();
    if (!current || !same(current, original)) throw new Error('BROWSER_LEASE_CHANGED');
    pending ??= {
      original,
      request: {
        version: 1,
        renewalId: randomUUID(),
        sourceRef: original.sourceRef,
        sourceRevision: original.sourceRevision,
        sessionId: original.sessionId,
        expectedLeaseExpiresAt: original.leaseExpiresAt,
        expectedPolicyRevision: original.policyRevision,
      },
    };
    const request = pending.request;
    const decision = await deps.issue(request, signal);
    if (decision.decision !== 'allow') throw new Error(decision.code);
    if (
      decision.version !== 1 ||
      decision.renewalId !== request.renewalId ||
      decision.runId !== original.runId ||
      decision.sessionId !== original.sessionId ||
      decision.previousLeaseExpiresAt !== original.leaseExpiresAt ||
      !decision.grant ||
      !decision.policyRevision ||
      !Number.isFinite(Date.parse(decision.leaseExpiresAt)) ||
      Date.parse(decision.leaseExpiresAt) <= Date.parse(original.leaseExpiresAt)
    ) {
      throw new Error('BROWSER_LEASE_INVALID_GRANT');
    }
    const ack = await deps.send(decision.grant, original.sessionId, signal);
    if (
      ack.version !== 1 ||
      ack.run_id !== original.runId ||
      ack.session_id !== original.sessionId ||
      ack.renewal_id !== request.renewalId ||
      ack.deadline_at !== decision.leaseExpiresAt
    )
      throw new Error('BROWSER_LEASE_INVALID_ACK');
    signal.throwIfAborted();
    const stillCurrent = deps.current();
    if (
      !stillCurrent ||
      !same(stillCurrent, original) ||
      Date.parse(original.leaseExpiresAt) <= now() ||
      !deps.commit(original, decision.leaseExpiresAt, decision.policyRevision)
    ) {
      throw new Error('BROWSER_LEASE_CHANGED');
    }
    pending = undefined;
    return decision.leaseExpiresAt;
  }
  return {
    hasPending: () => pending != null,
    renew(signal: AbortSignal) {
      if (inFlight) return inFlight;
      const operation = renew(signal);
      inFlight = operation;
      void operation
        .finally(() => {
          if (inFlight === operation) inFlight = undefined;
        })
        .catch(() => {});
      return operation;
    },
  };
}
