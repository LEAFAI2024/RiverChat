import type { CapabilityCleanupEvidence } from './capabilityHub';

type BrowserRunRecoveryIdentity = Readonly<{
  runId: string;
  tenantId: string;
  actorId: string;
  sourceRef: string;
  sourceRevision: string;
}>;

export type BrowserRunCleanupRecoveryReceipt = BrowserRunRecoveryIdentity &
  (
    | Readonly<{
        status: 'closed';
        sessionId: string;
        cleanup: CapabilityCleanupEvidence;
      }>
    | Readonly<{ status: 'cancelled_before_start' }>
  );

const verifiedReceipts = new WeakSet<object>();

/** Minted only after the Hub records an exact Engine cleanup receipt successfully. */
export function createBrowserRunCleanupRecoveryReceipt(
  input: BrowserRunCleanupRecoveryReceipt,
): BrowserRunCleanupRecoveryReceipt {
  const receipt = Object.freeze({
    ...input,
    ...(input.status === 'closed' && {
      cleanup: Object.freeze({
        ...input.cleanup,
        ...(input.cleanup.remainingPids != null && {
          remainingPids: [...input.cleanup.remainingPids],
        }),
      }),
    }),
  });
  verifiedReceipts.add(receipt);
  return receipt;
}

/** Plain objects cannot be promoted into the runtime's terminal state. */
export function isBrowserRunCleanupRecoveryReceipt(
  value: unknown,
): value is BrowserRunCleanupRecoveryReceipt {
  return value != null && typeof value === 'object' && verifiedReceipts.has(value);
}
