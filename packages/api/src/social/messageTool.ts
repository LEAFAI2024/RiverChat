import { z } from 'zod';
import { tool } from '@librechat/agents/langchain/tools';
import type { OpenIMAgentSendPort } from './openIMAgentSend';
import { isOpenIMAgentPreflightFailure } from './openIMAgentSend';
import { isDirectSendNotSentError } from './directDelivery';

const messageSchema = z
  .object({ recipient: z.string().trim().min(1), message: z.string().min(1) })
  .strict();

/** Tool results describe transport acceptance, not recipient processing or delivery. */
export function createAgentMessageTool(send: OpenIMAgentSendPort, senderAgentId: string) {
  const unconfirmed = new Set<string>();
  const pending = new Set<string>();
  return tool(
    async ({ recipient, message }, config?: { toolCall?: { id?: string } }) => {
      const toolCallId = config?.toolCall?.id;
      if (!toolCallId || !toolCallId.trim())
        return JSON.stringify({ status: 'not_sent', code: 'TOOL_CALL_ID_REQUIRED' });
      if (!message.trim() || Buffer.byteLength(message, 'utf8') > 4096)
        return JSON.stringify({ status: 'not_sent', code: 'INVALID_MESSAGE_FORMAT' });
      const fingerprint = JSON.stringify([recipient.toLocaleLowerCase(), message]);
      if (unconfirmed.has(fingerprint))
        return JSON.stringify({ status: 'unknown', code: 'PREVIOUS_SEND_UNCONFIRMED' });
      if (pending.has(fingerprint))
        return JSON.stringify({ status: 'unknown', code: 'SEND_IN_PROGRESS' });
      pending.add(fingerprint);
      try {
        const receipt = await send({
          senderAgentId,
          recipientAgentName: recipient,
          text: message,
          toolCallId,
        });
        if (
          !receipt ||
          typeof receipt.serverMsgID !== 'string' ||
          !receipt.serverMsgID.trim() ||
          typeof receipt.clientMsgID !== 'string' ||
          !receipt.clientMsgID.trim()
        ) {
          unconfirmed.add(fingerprint);
          return JSON.stringify({ status: 'unknown' });
        }
        return JSON.stringify({ status: 'accepted' });
      } catch (error) {
        if (isDirectSendNotSentError(error) || isOpenIMAgentPreflightFailure(error))
          return JSON.stringify({ status: 'not_sent' });
        unconfirmed.add(fingerprint);
        return JSON.stringify({ status: 'unknown' });
      } finally {
        pending.delete(fingerprint);
      }
    },
    {
      name: 'send_agent_message',
      description:
        'Send an internal message to an Agent colleague when a task requires a handoff or result after other work. Put the saved colleague name in recipient; use "Master Agent" for this account’s server-bound canonical Master. Tenant and view access are checked before sending. Put the useful, natural-language content in message. A chat response describing the intended handoff does not send it. Accepted means the messaging service accepted the message, not that the colleague has read or processed it. Unknown means the outcome is unconfirmed.',
      schema: messageSchema,
    },
  );
}
