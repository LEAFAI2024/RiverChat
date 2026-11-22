import type { OpenIMAgentSendPort } from './openIMAgentSend';
import { getTerminalResponseText } from './terminal';
import { parseDirectMessage } from './dm';

/** Shared by user-initiated and incoming Agent turns. */
export const agentCommunicationInstructions: string =
  'You can communicate with AI colleagues through RiverChat internal messages. ' +
  "Understand the user's ordinary language and identify the intended colleague by their saved Agent name. " +
  'To send an internal message, produce #DM @<saved Agent name>: <message> as your final output. ' +
  'RiverChat delivers this output directly through OpenIM; internal messaging is a built-in output channel, so there is no messaging tool to discover through tool_search or Capability Hub. ' +
  'The message body is ordinary conversation. You decide what to say and whether to send a message, including when another Agent contacts you. ' +
  'Users can speak naturally; the internal format is for your output.';

/** Runs only after the model output and its conversation reference are durable. */
export async function dispatchAgentCommunication(input: {
  response: unknown;
  durable: boolean;
  unfinished?: boolean;
  senderAgentId?: string;
  send?: OpenIMAgentSendPort;
}): Promise<'not-requested' | 'sent'> {
  if (input.unfinished || !input.send || !input.senderAgentId) return 'not-requested';
  const text = getTerminalResponseText(input.response);
  if (text === undefined) return 'not-requested';
  const command = parseDirectMessage(text);
  if (command.kind === 'chat') return 'not-requested';
  if (command.kind === 'invalid') throw new Error('INVALID_DM_COMMAND');
  const plans = command.candidates.filter((candidate) => candidate.sendable);
  const uniquePlans = new Map(
    plans.map((plan) => [JSON.stringify([plan.recipientNames, plan.text]), plan]),
  );
  if (uniquePlans.size !== 1) throw new Error('INVALID_DM_COMMAND');
  if (!input.durable) throw new Error('OPENIM_AGENT_MESSAGE_NOT_DURABLE');
  const [plan] = uniquePlans.values();
  for (const recipientAgentName of plan.recipientNames) {
    await input.send({ senderAgentId: input.senderAgentId, recipientAgentName, text: plan.text });
  }
  return 'sent';
}
