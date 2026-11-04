import type {
  MailboxAddressClaimMethods,
  MailboxAddressClaimRecord,
  MailboxAddressClaimState,
} from '~/types/mailboxAddressClaim';

type ClaimStateMethods = Pick<
  MailboxAddressClaimMethods,
  'findMailboxAddressClaim' | 'updateMailboxAddressClaimState'
>;

/** Revision checked and retryable when the first response was lost after Mongo committed. */
export async function setMailboxAddressClaimState(
  methods: ClaimStateMethods,
  claim: MailboxAddressClaimRecord,
  state: MailboxAddressClaimState,
): Promise<void> {
  if (claim.state === state) return;
  const result = await methods.updateMailboxAddressClaimState({
    tenantId: claim.tenantId,
    emailAddress: claim.canonicalAddress,
    mailboxType: claim.mailboxType,
    mailboxId: claim.mailboxId,
    ...(claim.ownerUserId ? { ownerUserId: claim.ownerUserId } : {}),
    expectedRevision: claim.revision,
    state,
  });
  if (result.kind === 'updated') return;
  const current = await methods.findMailboxAddressClaim({
    tenantId: claim.tenantId,
    emailAddress: claim.canonicalAddress,
  });
  if (
    current.kind === 'found' &&
    current.claim.mailboxType === claim.mailboxType &&
    current.claim.mailboxId === claim.mailboxId &&
    current.claim.ownerUserId === claim.ownerUserId &&
    current.claim.state === state
  ) {
    return;
  }
  throw new Error('MAILBOX_ADDRESS_CLAIM_STATE_UPDATE_FAILED');
}
