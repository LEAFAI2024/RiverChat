import type { SocialContinuationExecutionProof } from '../crypto/jwt';

type OpenIMReplyProof = SocialContinuationExecutionProof & { kind: 'openim' };

type OpenIMSourceMessage = {
  messageId?: unknown;
  conversationId?: unknown;
  parentMessageId?: unknown;
  user?: unknown;
  sender?: unknown;
  isCreatedByUser?: unknown;
  isUserSubmitted?: unknown;
  socialSource?: { kind?: unknown; agentId?: unknown; agentName?: unknown };
};

type OpenIMSourceStamp = {
  user: string;
  isUserSubmitted: false;
  socialSource: { kind: 'openim'; agentId: string; agentName: string };
};

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function getMessageOwnerId(value: unknown): string | undefined {
  if (hasText(value)) return value;
  if (value == null || typeof value !== 'object') return undefined;
  const owner = value as { id?: unknown; _id?: unknown };
  if (hasText(owner.id)) return owner.id;
  if (hasText(owner._id)) return owner._id;
  return undefined;
}

function hasVerifiedOpenIMSource(input: {
  proof?: SocialContinuationExecutionProof;
  request?: {
    userId?: string;
    provider?: string;
    tenantId?: string;
    agentId?: string;
    conversationId?: string;
    overrideUserMessageId?: string;
  };
  message: OpenIMSourceMessage;
}): input is typeof input & { proof: OpenIMReplyProof } {
  const proof = input.proof as OpenIMReplyProof | undefined;
  const source = input.message.socialSource;
  return Boolean(
    proof?.kind === 'openim' &&
      input.request?.provider === 'leaf' &&
      input.request.userId === proof.userId &&
      input.request.tenantId === proof.tenantId &&
      input.request.agentId === proof.agentId &&
      input.request.conversationId === proof.conversationId &&
      hasText(input.request.overrideUserMessageId) &&
      hasText(proof.userMessageId) &&
      input.request.overrideUserMessageId === proof.userMessageId &&
      input.message.messageId === proof.userMessageId &&
      input.message.conversationId === proof.conversationId &&
      getMessageOwnerId(input.message.user) === proof.userId &&
      input.message.parentMessageId === proof.parentMessageId &&
      input.message.sender === 'User' &&
      input.message.isCreatedByUser === true &&
      input.message.isUserSubmitted === false &&
      source?.kind === 'openim' &&
      source.agentId === proof.senderAgentId &&
      source.agentName === proof.senderAgentName &&
      hasText(proof.userId) &&
      hasText(proof.agentId) &&
      hasText(proof.tenantId) &&
      hasText(proof.deliveryKey) &&
      hasText(proof.claimToken) &&
      hasText(proof.conversationId) &&
      hasText(proof.parentMessageId) &&
      hasText(proof.hubMessageId) &&
      proof.hubMessageId.startsWith('openim:') &&
      hasText(proof.senderAgentId) &&
      hasText(proof.senderAgentName),
  );
}

/** Adds the authenticated owner to the model-facing source row only when the
 * continuation proof and the exact inbound message match this request. */
export function getVerifiedOpenIMSourceStamp(input: {
  proof?: SocialContinuationExecutionProof;
  request?: {
    userId?: string;
    provider?: string;
    tenantId?: string;
    agentId?: string;
    conversationId?: string;
    overrideUserMessageId?: string;
  };
  message: OpenIMSourceMessage;
}): OpenIMSourceStamp | undefined {
  const proof = input.proof as OpenIMReplyProof | undefined;
  const request = input.request;
  if (
    proof?.kind !== 'openim' ||
    !hasText(request?.userId) ||
    !hasText(proof.senderAgentId) ||
    !hasText(proof.senderAgentName)
  )
    return undefined;

  const existingOwnerId = getMessageOwnerId(input.message.user);
  if (input.message.user != null && existingOwnerId !== request.userId) return undefined;
  const existingSource = input.message.socialSource;
  if (
    existingSource != null &&
    (existingSource.kind !== 'openim' ||
      existingSource.agentId !== proof.senderAgentId ||
      existingSource.agentName !== proof.senderAgentName)
  )
    return undefined;
  if (input.message.isUserSubmitted != null && input.message.isUserSubmitted !== false)
    return undefined;

  const stamp: OpenIMSourceStamp = {
    user: request.userId,
    isUserSubmitted: false,
    socialSource: {
      kind: 'openim',
      agentId: proof.senderAgentId,
      agentName: proof.senderAgentName,
    },
  };
  const message = { ...input.message, ...stamp };
  return hasVerifiedOpenIMSource({ proof, request, message }) ? stamp : undefined;
}

/** Labels the source separately from the body; communication instructions live
 * in the common Agent configuration rather than inside another Agent's text. */
export function getOpenIMSourceMessageHeader(input: {
  proof?: SocialContinuationExecutionProof;
  request?: {
    userId?: string;
    provider?: string;
    tenantId?: string;
    agentId?: string;
    conversationId?: string;
    overrideUserMessageId?: string;
  };
  message: OpenIMSourceMessage;
}): string | undefined {
  const source = input.message.socialSource;
  if (source?.kind !== 'openim' || !hasText(source.agentId) || !hasText(source.agentName))
    return undefined;
  const label = `Message from agent ${JSON.stringify(source.agentName)}:`;
  if (!hasVerifiedOpenIMSource(input)) return label;
  return `${label}\nMessage body:`;
}
