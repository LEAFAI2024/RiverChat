import type { MailboxAddressClaimMethods } from '~/types/mailboxAddressClaim';
import {
  canonicalizeMailboxAddress,
  createMailboxAddressClaimMethods,
} from './mailboxAddressClaim';
import { tenantStorage, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { createPrivateMailboxMethods } from './privateMailbox';
import { createMailboxWriteFence } from './mailboxWriteFence';
import { setMailboxAddressClaimState } from './claimState';

type Methods = ReturnType<typeof createPrivateMailboxMethods>;
type GuardedMethods = Methods & {
  withReviewFence: <T>(
    owner: { tenantId: string; userId: string },
    operation: () => Promise<T>,
  ) => Promise<T>;
};

export class PrivateMailboxAddressError extends Error {
  readonly code = 'PRIVATE_MAILBOX_ADDRESS_CONFLICT';
  constructor() {
    super('PRIVATE_MAILBOX_ADDRESS_CONFLICT');
  }
}

/** Caller must supply the same persistent fence used by company writers and cutover. */
export function guardPrivateMailboxWrites(
  methods: Methods,
  claims: MailboxAddressClaimMethods,
  withFence: <T>(tenantId: string, operation: () => Promise<T>) => Promise<T>,
): GuardedMethods {
  function checkOwner(owner: { tenantId: string; userId: string }): void {
    const context = tenantStorage.getStore();
    if (
      !owner ||
      !context ||
      !owner.userId ||
      !owner.tenantId ||
      context.tenantId === SYSTEM_TENANT_ID ||
      context.tenantId !== owner.tenantId ||
      context.userId !== owner.userId
    )
      throw new Error('PRIVATE_MAILBOX_CONTEXT_MISMATCH');
  }
  return {
    ...methods,
    async withReviewFence(owner, operation) {
      checkOwner(owner);
      return withFence(owner.tenantId, operation);
    },
    async writeReviewMode(owner, mailboxId, mode) {
      checkOwner(owner);
      return withFence(owner.tenantId, () => methods.writeReviewMode(owner, mailboxId, mode));
    },
    async create(owner, input) {
      checkOwner(owner);
      const emailAddress = canonicalizeMailboxAddress(input.emailAddress);
      const result = await withFence(owner.tenantId, async () => {
        const reserved = await claims.claimMailboxAddress({
          tenantId: owner.tenantId,
          ownerUserId: owner.userId,
          mailboxType: 'private',
          mailboxId: input.id,
          emailAddress,
        });
        if (reserved.kind === 'conflict' || reserved.claim.state !== 'active') {
          return { ok: false as const };
        }
        if (reserved.kind === 'already_claimed') {
          const existing = await methods.find(owner, input.id);
          if (existing) {
            if (canonicalizeMailboxAddress(existing.emailAddress) !== emailAddress) {
              throw new Error('PRIVATE_MAILBOX_ADDRESS_CLAIM_IDENTITY_INVALID');
            }
            return { ok: true as const, value: existing };
          }
        }
        try {
          const value = await methods.create(owner, { ...input, emailAddress });
          return { ok: true as const, value };
        } catch (writeError) {
          let existing;
          try {
            existing = await methods.find(owner, input.id);
          } catch {
            throw writeError;
          }
          if (existing) {
            if (canonicalizeMailboxAddress(existing.emailAddress) !== emailAddress) {
              throw new Error('PRIVATE_MAILBOX_ADDRESS_CLAIM_IDENTITY_INVALID');
            }
            return { ok: true as const, value: existing };
          }
          await setMailboxAddressClaimState(claims, reserved.claim, 'disabled');
          throw writeError;
        }
      });
      if (!result.ok) throw new PrivateMailboxAddressError();
      return result.value;
    },
    async replaceCredential(owner, mailboxId, revision, credential) {
      checkOwner(owner);
      return withFence(owner.tenantId, () =>
        methods.replaceCredential(owner, mailboxId, revision, credential),
      );
    },
    async revoke(owner, mailboxId, revision) {
      checkOwner(owner);
      return withFence(owner.tenantId, async () => {
        const mailbox = await methods.find(owner, mailboxId);
        if (!mailbox || mailbox.revision !== revision) return false;
        const address = canonicalizeMailboxAddress(mailbox.emailAddress);
        const claim = await claims.findMailboxAddressClaim({
          tenantId: owner.tenantId,
          emailAddress: address,
        });
        if (
          claim.kind !== 'found' ||
          claim.claim.mailboxType !== 'private' ||
          claim.claim.mailboxId !== mailboxId ||
          claim.claim.ownerUserId !== owner.userId ||
          claim.claim.state !== 'active'
        ) {
          throw new PrivateMailboxAddressError();
        }
        const revoked = await methods.revoke(owner, mailboxId, revision);
        if (revoked) await setMailboxAddressClaimState(claims, claim.claim, 'revoked');
        return revoked;
      });
    },
  };
}

/** Construct the application repository with the shared company/private address fence. */
export function createGuardedPrivateMailboxMethods(
  mongoose: typeof import('mongoose'),
  verifyCredential: Parameters<typeof createPrivateMailboxMethods>[1],
): GuardedMethods {
  return guardPrivateMailboxWrites(
    createPrivateMailboxMethods(mongoose, verifyCredential),
    createMailboxAddressClaimMethods(mongoose),
    createMailboxWriteFence(mongoose),
  );
}
