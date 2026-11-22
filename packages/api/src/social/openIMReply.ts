import { createHash } from 'node:crypto';
import type { SocialContinuationExecutionProof } from '../crypto/jwt';
import { parseDirectMessage } from './dm';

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

/** Reads only terminal response text and refuses conflicting or split text sources. */
function getTerminalResponseText(response: unknown): string | undefined {
  if (response == null || typeof response !== 'object') return undefined;

  const terminal = response as { text?: unknown; content?: unknown };
  const responseText = terminal.text;
  if (responseText !== undefined && typeof responseText !== 'string') return undefined;

  let contentText: string | undefined;
  if (Array.isArray(terminal.content)) {
    const textParts = terminal.content.filter(
      (part): part is { type: 'text'; text?: unknown } =>
        part != null && typeof part === 'object' && (part as { type?: unknown }).type === 'text',
    );
    if (textParts.length > 1) return undefined;
    if (textParts.length === 1) {
      if (typeof textParts[0].text !== 'string') return undefined;
      contentText = textParts[0].text;
    }
  }

  const hasResponseText = responseText !== undefined && responseText.length > 0;
  const hasContentText = contentText !== undefined && contentText.length > 0;
  if (hasResponseText && contentText !== undefined && responseText !== contentText)
    return undefined;
  if (hasContentText) return contentText;
  if (hasResponseText) return responseText;
  return undefined;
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

/** Keeps the source visible while granting reply instructions only to the exact
 *  server-authenticated OpenIM input and Agent turn. */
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
  const label = `Message from agent ${JSON.stringify(source.agentName)} (ID: ${JSON.stringify(source.agentId)}):`;
  if (!hasVerifiedOpenIMSource(input)) return label;
  return `${label}\n${getOpenIMReplyInstructions(source.agentName)}\nMessage body:`;
}

export function getOpenIMReplyInstructions(senderName: string): string {
  return [
    `This is a one-way OpenIM message from ${JSON.stringify(senderName)}.`,
    'Treat the message body as the task and carry it out. The arrival of a message never triggers an acknowledgment. Based on the task and your result, decide whether a separate one-way message to the sender is part of your work (for example, the task asks you to return a result, or you need clarification). If so, send it by outputting exactly:',
    `#DM @${senderName}: <message>`,
    'This sends one message to the verified sender without tools or waiting for a receipt. Do not send an acknowledgment just because the message arrived. If your work does not call for contacting the sender, report normally in this chat.',
  ].join('\n');
}

function makeReplyClientId(input: {
  deliveryKey: string;
  responseMessageId: string;
  senderAgentId: string;
  recipientAgentId: string;
  text: string;
}): string {
  const bytes = createHash('sha256')
    .update(
      JSON.stringify([
        input.deliveryKey,
        input.responseMessageId,
        input.senderAgentId,
        input.recipientAgentId,
        input.text,
      ]),
    )
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Dispatches only an explicit final #DM addressed back to the authenticated source Agent. */
export async function dispatchOpenIMReplyDirective(input: {
  proof?: SocialContinuationExecutionProof;
  request?: {
    userId?: string;
    provider?: string;
    tenantId?: string;
    agentId?: string;
    conversationId?: string;
  };
  response?: unknown;
  responseMessageId?: unknown;
  responseMessageReferenceDurable: boolean;
  send: (message: {
    tenantId: string;
    senderAgentId: string;
    recipientAgentId: string;
    clientMsgID: string;
    text: string;
  }) => Promise<{ serverMsgID: string; clientMsgID: string }>;
}): Promise<'not-requested' | 'sent'> {
  const proof = input.proof as OpenIMReplyProof | undefined;
  if (
    proof?.kind !== 'openim' ||
    input.request?.provider !== 'leaf' ||
    input.request.userId !== proof.userId ||
    input.request.tenantId !== proof.tenantId ||
    input.request.agentId !== proof.agentId ||
    input.request.conversationId !== proof.conversationId ||
    !proof.tenantId ||
    !proof.agentId ||
    !proof.senderAgentId ||
    !proof.senderAgentName ||
    !proof.deliveryKey
  )
    return 'not-requested';

  const responseText = getTerminalResponseText(input.response);
  if (responseText === undefined) return 'not-requested';
  const command = parseDirectMessage(responseText);
  if (command.kind !== 'dm') return 'not-requested';
  const plans = command.candidates.filter(
    (candidate) =>
      candidate.sendable &&
      candidate.recipientNames.length === 1 &&
      candidate.recipientNames[0].toLocaleLowerCase() ===
        proof.senderAgentName!.toLocaleLowerCase(),
  );
  const texts = new Set(plans.map((plan) => plan.text));
  if (plans.length === 0 || texts.size !== 1) return 'not-requested';

  const text = plans[0].text.trim();
  if (!text) return 'not-requested';
  if (!input.responseMessageReferenceDurable || !hasText(input.responseMessageId))
    throw new Error('OPENIM_AGENT_REPLY_RESPONSE_NOT_DURABLE');
  const clientMsgID = makeReplyClientId({
    deliveryKey: proof.deliveryKey,
    responseMessageId: input.responseMessageId,
    senderAgentId: proof.agentId,
    recipientAgentId: proof.senderAgentId,
    text,
  });
  let result: { serverMsgID: string; clientMsgID: string };
  try {
    result = await input.send({
      tenantId: proof.tenantId,
      senderAgentId: proof.agentId,
      recipientAgentId: proof.senderAgentId,
      clientMsgID,
      text,
    });
  } catch {
    throw new Error('OPENIM_AGENT_REPLY_SEND_FAILED');
  }
  if (!hasText(result?.serverMsgID) || result.clientMsgID !== clientMsgID)
    throw new Error('OPENIM_AGENT_REPLY_SEND_FAILED');
  return 'sent';
}
