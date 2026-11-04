import type { MailboxAddressClaimMethods } from '~/types/mailboxAddressClaim';
import { createMailboxAddressClaimMethods } from './mailboxAddressClaim';
import { tenantStorage, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { canonicalizeMailboxAddress } from './mailboxAddressClaim';
import { createPrivateMailboxMethods } from './privateMailbox';
import { createMailboxWriteFence } from './mailboxWriteFence';

type Methods = ReturnType<typeof createPrivateMailboxMethods>;

export class PrivateMailboxAddressError extends Error {
  readonly code = 'PRIVATE_MAILBOX_ADDRESS_CONFLICT';
  constructor() {
    super('PRIVATE_MAILBOX_ADDRESS_CONFLICT');
  }
}

/** Caller must supply the same persistent fence used by company writers and cutover. */
export function guardPrivateMailboxWrites(
  methods: Methods,
  claims: Pick<MailboxAddressClaimMethods, 'claimMailboxAddress'>,
  withFence: <T>(tenantId: string, operation: () => Promise<T>) => Promise<T>,
): Methods {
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
    async create(owner, input) {
      checkOwner(owner);
      const emailAddress = canonicalizeMailboxAddress(input.emailAddress);
      const result = await withFence(owner.tenantId, async () => {
        const claim = await claims.claimMailboxAddress({
          tenantId: owner.tenantId,
          ownerUserId: owner.userId,
          mailboxType: 'private',
          mailboxId: input.id,
          emailAddress,
        });
        if (claim.kind !== 'claimed') return { ok: false as const };
        const value = await methods.create(owner, { ...input, emailAddress });
        return { ok: true as const, value };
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
      return withFence(owner.tenantId, () => methods.revoke(owner, mailboxId, revision));
    },
  };
}

/** Construct the application repository with the shared company/private address fence. */
export function createGuardedPrivateMailboxMethods(
  mongoose: typeof import('mongoose'),
  verifyCredential: Parameters<typeof createPrivateMailboxMethods>[1],
): Methods {
  return guardPrivateMailboxWrites(
    createPrivateMailboxMethods(mongoose, verifyCredential),
    createMailboxAddressClaimMethods(mongoose),
    createMailboxWriteFence(mongoose),
  );
}
