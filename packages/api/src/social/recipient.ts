/** Values returned here must come from a trusted identity registry, never a request body. */
export type VerifiedSocialPrincipal = {
  principalId: string;
  principalType: 'person' | 'agent';
  ownerId: string | null;
  hubAddress: string;
  tenantId: string;
  /** A null organization is distinguished as verified individual or unscoped. */
  organizationId: string | null;
  organizationScope: 'organization' | 'individual' | 'unscoped';
  projectId: string | null;
  projectScope: 'project' | 'individual' | 'unscoped';
};

export type RecipientPolicyRequest = {
  subject: string;
  tenantId: string;
  senderAddress: string;
  senderProjectId: string;
  recipientAddress: string;
  /** Selection hints must be independently confirmed by the trusted registry. */
  recipientTenantId: string;
  recipientPrincipalId: string;
};

export type RecipientPolicySources = {
  resolveSender: (request: RecipientPolicyRequest) => Promise<VerifiedSocialPrincipal | null>;
  /** Registry verifies the full binding; an ambiguous match must return null or throw. */
  resolveRecipient: (request: RecipientPolicyRequest) => Promise<VerifiedSocialPrincipal | null>;
  /** The source resolves default-on and explicit overrides; an absent source is not an allow. */
  decide: (input: {
    sender: VerifiedSocialPrincipal;
    recipient: VerifiedSocialPrincipal;
    senderProjectId: string;
    direction: 'send';
  }) => Promise<'allow' | 'deny'>;
};

const present = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

export function isVerifiedSocialPrincipal(
  principal: VerifiedSocialPrincipal | null,
): principal is VerifiedSocialPrincipal {
  if (!principal) return false;
  return (
    present(principal.principalId) &&
    present(principal.hubAddress) &&
    present(principal.tenantId) &&
    ((principal.organizationScope === 'organization' && present(principal.organizationId)) ||
      ((principal.organizationScope === 'individual' ||
        principal.organizationScope === 'unscoped') &&
        principal.organizationId === null)) &&
    ((principal.projectScope === 'project' && present(principal.projectId)) ||
      ((principal.projectScope === 'individual' || principal.projectScope === 'unscoped') &&
        principal.projectId === null)) &&
    ((principal.principalType === 'person' && principal.ownerId === null) ||
      (principal.principalType === 'agent' &&
        (present(principal.ownerId) ||
          (principal.ownerId === null &&
            principal.organizationScope === 'unscoped' &&
            principal.projectScope === 'unscoped'))))
  );
}

/** Authorizes one recipient before dispatch; source failures propagate to the caller. */
export function createRecipientPolicyCheck(sources?: RecipientPolicySources) {
  return async (request: RecipientPolicyRequest): Promise<boolean> => {
    if (!sources) throw new Error('RECIPIENT_POLICY_UNAVAILABLE');
    if (
      !request ||
      ![
        request.subject,
        request.tenantId,
        request.senderAddress,
        request.senderProjectId,
        request.recipientAddress,
        request.recipientTenantId,
        request.recipientPrincipalId,
      ].every(present)
    )
      return false;
    const [sender, recipient] = await Promise.all([
      sources.resolveSender(request),
      sources.resolveRecipient(request),
    ]);
    if (
      !isVerifiedSocialPrincipal(sender) ||
      !isVerifiedSocialPrincipal(recipient) ||
      sender.principalId !== request.subject ||
      sender.tenantId !== request.tenantId ||
      sender.hubAddress !== request.senderAddress ||
      sender.projectId !== request.senderProjectId ||
      recipient.hubAddress !== request.recipientAddress ||
      recipient.tenantId !== request.recipientTenantId ||
      recipient.principalId !== request.recipientPrincipalId
    )
      return false;
    const decision = await sources.decide({
      sender,
      recipient,
      senderProjectId: request.senderProjectId,
      direction: 'send',
    });
    if (decision !== 'allow' && decision !== 'deny') throw new Error('INVALID_POLICY_DECISION');
    return decision === 'allow';
  };
}
