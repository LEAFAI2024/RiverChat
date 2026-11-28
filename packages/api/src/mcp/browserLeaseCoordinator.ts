import { randomUUID } from 'node:crypto';
import type {
  CapabilityHubBrowserRunRenewalDecision,
  CapabilityHubBrowserRunRenewalRequest,
} from './capabilityHub';

const renewalLifecycleStages = [
  'lease_renewal_authorized',
  'lease_renewal_denied',
  'lease_renewal_grant_issued',
  'lease_renewal_engine_acknowledged',
  'lease_renewal_engine_ack_invalid',
  'lease_renewal_engine_ack_missing',
  'lease_renewal_commit_failed',
  'lease_renewal_committed',
] as const;
type RenewalLifecycleStage = (typeof renewalLifecycleStages)[number];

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
  observe?: (stage: RenewalLifecycleStage, attemptCorrelationId?: string) => void;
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

  async function renew(signal: AbortSignal, attemptCorrelationId?: string): Promise<string> {
    signal.throwIfAborted();
    const original = deps.current();
    if (
      !original ||
      !Number.isFinite(Date.parse(original.leaseExpiresAt)) ||
      Date.parse(original.leaseExpiresAt) <= now()
    )
      throw new Error('BROWSER_LEASE_EXPIRED');
    if (pending && !same(pending.original, original)) throw new Error('BROWSER_LEASE_CHANGED');
    if (!(await deps.reauthorize(signal))) {
      deps.observe?.('lease_renewal_denied', attemptCorrelationId);
      throw new Error('BROWSER_RUN_FORBIDDEN');
    }
    deps.observe?.('lease_renewal_authorized', attemptCorrelationId);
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
    if (decision.decision !== 'allow') {
      deps.observe?.('lease_renewal_denied', attemptCorrelationId);
      throw new Error(decision.code);
    }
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
    deps.observe?.('lease_renewal_grant_issued', attemptCorrelationId);
    let ack: LeaseAck;
    try {
      ack = await deps.send(decision.grant, original.sessionId, signal);
    } catch (error) {
      deps.observe?.('lease_renewal_engine_ack_missing', attemptCorrelationId);
      throw error;
    }
    if (
      ack.version !== 1 ||
      ack.run_id !== original.runId ||
      ack.session_id !== original.sessionId ||
      ack.renewal_id !== request.renewalId ||
      ack.deadline_at !== decision.leaseExpiresAt
    ) {
      deps.observe?.('lease_renewal_engine_ack_invalid', attemptCorrelationId);
      throw new Error('BROWSER_LEASE_INVALID_ACK');
    }
    deps.observe?.('lease_renewal_engine_acknowledged', attemptCorrelationId);
    signal.throwIfAborted();
    const stillCurrent = deps.current();
    if (
      !stillCurrent ||
      !same(stillCurrent, original) ||
      Date.parse(original.leaseExpiresAt) <= now() ||
      !deps.commit(original, decision.leaseExpiresAt, decision.policyRevision)
    ) {
      deps.observe?.('lease_renewal_commit_failed', attemptCorrelationId);
      throw new Error('BROWSER_LEASE_CHANGED');
    }
    deps.observe?.('lease_renewal_committed', attemptCorrelationId);
    pending = undefined;
    return decision.leaseExpiresAt;
  }
  return {
    hasPending: () => pending != null,
    renew(signal: AbortSignal, attemptCorrelationId?: string) {
      if (inFlight) return inFlight;
      const operation = renew(signal, attemptCorrelationId);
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
