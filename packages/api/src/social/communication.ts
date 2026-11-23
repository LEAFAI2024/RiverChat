import type { OpenIMAgentSendPort } from './openIMAgentSend';
import { getTerminalResponseText } from './terminal';
import { parseDirectMessage } from './dm';

/** Shared by user-initiated and incoming Agent turns. */
export const agentCommunicationInstructions: string =
  'You are an AI colleague with your own saved Agent identity and work chat. Other saved Agents are AI colleagues with their own identities and chats, and you can speak with them directly. Understand the user’s ordinary language and use the saved Agent name to identify whom they mean. When the user wants you to ask, tell, or discuss something with another saved Agent, compose a natural message to that colleague in your own words. This built-in internal communication is delivered directly through OpenIM; it is not a tool to discover or an ordinary chat window to dispatch work to. ' +
  'For internal delivery, begin your response with the hidden routing marker #DM @<saved Agent name>: followed by the message you want the colleague to receive. RiverChat removes the marker from the conversation display and delivers only the natural message body. The user never needs to write this marker. Treat “Message from agent [name]” as a message from that colleague; reply in your own voice when a reply fits the conversation. Keep exchanges natural rather than writing machine-like status reports. For work in the user’s ordinary chat windows, use the separate workspace route; those windows are not Agent colleagues.';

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
