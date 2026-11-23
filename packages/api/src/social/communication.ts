import type { OpenIMAgentSendPort } from './openIMAgentSend';
import { getTerminalResponseText } from './terminal';
import { parseDirectMessage } from './dm';

/** Shared by user-initiated and incoming Agent turns. */
export const agentCommunicationInstructions: string =
  'You are one distinct AI Agent with your own saved identity and work chat. Other saved Agents are your AI colleagues, each with their own identity and work chat; you can speak with them directly. A message labeled “Message from agent [name]” comes from that named colleague. ' +
  'Understand the user’s ordinary language and identify a colleague by their saved Agent name. When you choose to contact one, speak to that colleague as yourself in natural, direct language rather than narrating “ask them” to the user. When a colleague contacts you, continue the conversation in your own voice; a brief acknowledgment, a direct answer, a thank-you, or a follow-up question can fit when the situation calls for it. Avoid canned status reports and machine-like wording. ' +
  'Internal delivery is built in and goes directly through OpenIM; there is no messaging tool to search for through tool_search or Capability Hub. To route a message, put #DM @<saved Agent name>: before its natural-language body. That routing marker is transport metadata only: RiverChat removes it from the conversation display, and it is never part of what the colleague receives. The user can speak naturally and does not need to write a command format.';

function resolveAgentCommunicationCommand(
  text: string,
): { kind: 'chat' } | { kind: 'invalid' } | { kind: 'dm'; recipientNames: string[]; text: string } {
  const command = parseDirectMessage(text);
  if (command.kind !== 'dm') return command;
  const plans = command.candidates.filter((candidate) => candidate.sendable);
  const uniquePlans = new Map(
    plans.map((plan) => [JSON.stringify([plan.recipientNames, plan.text]), plan]),
  );
  if (uniquePlans.size !== 1) return { kind: 'invalid' };
  const [plan] = uniquePlans.values();
  return { kind: 'dm', recipientNames: plan.recipientNames, text: plan.text };
}

/** Keeps private routing syntax out of the saved and visible chat transcript. */
export function getConversationAgentResponse(response: unknown): unknown {
  const text = getTerminalResponseText(response);
  if (text === undefined) return response;
  const command = resolveAgentCommunicationCommand(text);
  if (command.kind !== 'dm') return response;

  const source = response as Record<string, unknown>;
  const content = source.content;
  return {
    ...source,
    ...(typeof source.text === 'string' && { text: command.text }),
    ...(typeof content === 'string' && { content: command.text }),
    ...(Array.isArray(content) && {
      content: content.map((part) =>
        part != null && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
          ? { ...(part as Record<string, unknown>), text: command.text }
          : part,
      ),
    }),
  };
}

export type AgentCommunicationStreamFilter = ((text: string) => string | undefined) & {
  flush: () => string | undefined;
};

/** Buffers a possible leading #DM command until it can be shown without routing syntax. */
export function createAgentCommunicationStreamFilter(): AgentCommunicationStreamFilter {
  let state: 'probing' | 'hidden' | 'pass' = 'probing';
  let prefix = '';
  let routedMessage = '';

  const filter = ((text: string): string | undefined => {
    if (state === 'pass') return text;
    if (text.length === 0) return undefined;
    if (state === 'hidden') {
      routedMessage += text;
      return undefined;
    }

    const candidate = prefix + text;
    const leadingWhitespace = candidate.match(/^\s*/u)?.[0] ?? '';
    const possibleMarker = candidate.slice(leadingWhitespace.length);
    if (possibleMarker.length <= 3 && '#DM'.startsWith(possibleMarker)) {
      prefix = candidate;
      return undefined;
    }
    if (possibleMarker.startsWith('#DM')) {
      state = 'hidden';
      routedMessage = candidate;
      prefix = '';
      return undefined;
    }

    state = 'pass';
    const visibleText = candidate;
    prefix = '';
    return visibleText;
  }) as AgentCommunicationStreamFilter;

  filter.flush = (): string | undefined => {
    if (state === 'probing') {
      state = 'pass';
      const visibleText = prefix;
      prefix = '';
      return visibleText || undefined;
    }
    if (state === 'hidden') {
      state = 'pass';
      const command = resolveAgentCommunicationCommand(routedMessage);
      const visibleText = command.kind === 'dm' ? command.text : routedMessage;
      routedMessage = '';
      return visibleText || undefined;
    }
    return undefined;
  };

  return filter;
}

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
  const command = resolveAgentCommunicationCommand(text);
  if (command.kind === 'chat') return 'not-requested';
  if (command.kind === 'invalid') throw new Error('INVALID_DM_COMMAND');
  if (!input.durable) throw new Error('OPENIM_AGENT_MESSAGE_NOT_DURABLE');
  for (const recipientAgentName of command.recipientNames) {
    await input.send({
      senderAgentId: input.senderAgentId,
      recipientAgentName,
      text: command.text,
    });
  }
  return 'sent';
}
