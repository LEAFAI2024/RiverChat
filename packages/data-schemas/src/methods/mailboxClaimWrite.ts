import type {
  ClaimMailboxAddressInput,
  ClaimMailboxAddressResult,
  MailboxAddressClaimRecord,
} from '~/types/mailboxAddressClaim';
import { canonicalizeMailboxAddress } from './mailboxAddressClaim';

type Result<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      code: 'MAILBOX_ADDRESS_CONFLICT' | 'MAILBOX_ADDRESS_INACTIVE' | 'MAILBOX_WRITE_CONFLICT';
    };

type Dependencies<T> = {
  /** Must fence all mailbox writers and claim state changes and verify completed cutover. */
  withCutoverFence: <R>(tenantId: string, operation: () => Promise<R>) => Promise<R>;
  claim: (input: ClaimMailboxAddressInput) => Promise<ClaimMailboxAddressResult>;
  /** A retry must prove an existing write matches, or prove that retrying is safe. */
  reconcile: (
    input: ClaimMailboxAddressInput,
    claim: MailboxAddressClaimRecord,
  ) => Promise<{ kind: 'matching'; value: T } | { kind: 'retryable' } | { kind: 'conflict' }>;
  /** Must use the reserved ID/address, enforce revision CAS, and reconcile uncertain prior writes. */
  write: (input: ClaimMailboxAddressInput, claim: MailboxAddressClaimRecord) => Promise<T | null>;
};

/** A failed write leaves the claim reserved. The caller must not release it automatically. */
export function createClaimedMailboxWriter<T>(deps: Dependencies<T>) {
  return async (input: ClaimMailboxAddressInput): Promise<Result<T>> => {
    const request = { ...input, emailAddress: canonicalizeMailboxAddress(input.emailAddress) };
    return deps.withCutoverFence(request.tenantId, async () => {
      const reserved = await deps.claim({ ...request });
      if (reserved.kind === 'conflict') return { ok: false, code: 'MAILBOX_ADDRESS_CONFLICT' };
      const claim = reserved.claim;
      if (
        claim.tenantId !== request.tenantId ||
        claim.canonicalAddress !== request.emailAddress ||
        claim.mailboxType !== request.mailboxType ||
        claim.mailboxId !== request.mailboxId ||
        claim.ownerUserId !== request.ownerUserId
      ) {
        throw new Error('MAILBOX_ADDRESS_CLAIM_IDENTITY_INVALID');
      }
      if (claim.state !== 'active') return { ok: false, code: 'MAILBOX_ADDRESS_INACTIVE' };
      if (reserved.kind === 'already_claimed') {
        const prior = await deps.reconcile({ ...request }, { ...claim });
        if (prior.kind === 'matching') {
          if (prior.value == null) throw new Error('MAILBOX_WRITE_RESULT_INVALID');
          return { ok: true, value: prior.value };
        }
        if (prior.kind !== 'retryable') return { ok: false, code: 'MAILBOX_WRITE_CONFLICT' };
      }
      const value = await deps.write({ ...request }, { ...claim });
      if (value === null) return { ok: false, code: 'MAILBOX_WRITE_CONFLICT' };
      if (value === undefined) throw new Error('MAILBOX_WRITE_RESULT_INVALID');
      return { ok: true, value };
    });
  };
}
