import { createHash } from 'node:crypto';
import type { SocialContinuationExecutionProof } from '../crypto/jwt';
import { parseDirectMessage } from './dm';

type OpenIMReplyProof = SocialContinuationExecutionProof & { kind: 'openim' };

export function getOpenIMReplyInstructions(senderName: string): string {
  return [
    `This is a one-way OpenIM message from ${JSON.stringify(senderName)}.`,
    'Treat the message body as the task. If it asks you to return a result to the sender, or you need clarification, send one direct message by outputting exactly:',
    `#DM @${senderName}: <message>`,
    'This sends one message to the verified sender without tools or waiting for a receipt. Do not acknowledge receipt just because the message arrived. If the task does not call for contacting the sender, answer normally in this chat.',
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
  responseText?: unknown;
  responseMessageId?: unknown;
  send: (message: {
    tenantId: string;
    senderAgentId: string;
    recipientAgentId: string;
    clientMsgID: string;
    text: string;
  }) => Promise<unknown>;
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
    !proof.deliveryKey ||
    typeof input.responseMessageId !== 'string' ||
    !input.responseMessageId
  )
    return 'not-requested';

  const command = parseDirectMessage(input.responseText);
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
  await input.send({
    tenantId: proof.tenantId,
    senderAgentId: proof.agentId,
    recipientAgentId: proof.senderAgentId,
    clientMsgID: makeReplyClientId({
      deliveryKey: proof.deliveryKey,
      responseMessageId: input.responseMessageId,
      senderAgentId: proof.agentId,
      recipientAgentId: proof.senderAgentId,
      text,
    }),
    text,
  });
  return 'sent';
}
