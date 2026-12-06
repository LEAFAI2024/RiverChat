import type { OpenIMAgentSendPort } from './openIMAgentSend';

type MessageDelta = {
  id?: string;
  delta?: { content?: Array<{ type?: string; text?: string; [key: string]: unknown }> };
  [key: string]: unknown;
};

type MessageDeltaState = { mode: 'pending' | 'chat' | 'command'; text: string };

function isTerminalCommandPrefix(value: string): boolean {
  const trimmed = value.trimStart().toLocaleUpperCase('en-US');
  return '#DM'.startsWith(trimmed);
}

function isTerminalCommandStart(value: string): boolean {
  return isTerminalDirectMessage(value);
}

/** Prevents terminal #DM control text from entering the user-visible SSE stream. */
export function createTerminalDirectMessageStreamFilter(): (data: MessageDelta) => MessageDelta | null {
  const states = new Map<string, MessageDeltaState>();
  const filter = (data: MessageDelta): MessageDelta | null => {
    const content = data.delta?.content;
    if (!Array.isArray(content)) return data;
    const textParts = content.filter(
      (part): part is { type: 'text'; text: string; [key: string]: unknown } =>
        part?.type === 'text' && typeof part.text === 'string',
    );
    if (textParts.length === 0) return data;

    const key = typeof data.id === 'string' ? data.id : '';
    const state = states.get(key) ?? { mode: 'pending' as const, text: '' };
    if (state.mode === 'command') return null;
    if (state.mode === 'chat') return data;

    const candidate = state.text + textParts.map((part) => part.text).join('');
    if (isTerminalCommandStart(candidate)) {
      state.mode = 'command';
      state.text = '';
      states.set(key, state);
      return null;
    }
    if (isTerminalCommandPrefix(candidate)) {
      state.text = candidate;
      states.set(key, state);
      return null;
    }

    state.mode = 'chat';
    const bufferedPrefix = state.text;
    if (bufferedPrefix === '') {
      states.set(key, state);
      return data;
    }
    let emittedBufferedPrefix = false;
    const nextContent = content.map((part) => {
      if (emittedBufferedPrefix || part?.type !== 'text' || typeof part.text !== 'string') return part;
      emittedBufferedPrefix = true;
      return { ...part, text: bufferedPrefix + part.text };
    });
    state.text = '';
    states.set(key, state);
    return { ...data, delta: { ...data.delta, content: nextContent } };
  };
  return filter;
}

/** Read only an unambiguous final response, never a partial tool or stream event. */
export function getTerminalDirectText(response: unknown): string | undefined {
  if (!response || typeof response !== 'object') return undefined;
  const value = response as { text?: unknown; content?: unknown };
  if (value.text !== undefined && typeof value.text !== 'string') return undefined;
  const responseText = typeof value.text === 'string' ? value.text : undefined;
  if (!Array.isArray(value.content)) return responseText;
  if (value.content.length === 0) return responseText;
  const last = value.content[value.content.length - 1];
  if (!last || typeof last !== 'object' || last.type !== 'text' || typeof last.text !== 'string')
    return undefined;
  const textParts = value.content.filter(
    (part) => !!part && typeof part === 'object' && part.type === 'text',
  );
  if (textParts.length === 1 && responseText && responseText !== last.text) return undefined;
  return last.text;
}

export function isTerminalDirectMessage(text: unknown): text is string {
  return typeof text === 'string' && /^\s*#DM\b/iu.test(text);
}

/** Dispatch only a complete, explicitly addressed terminal message after persistence. */
export async function dispatchTerminalDirectMessage(input: {
  text: unknown;
  durable: boolean;
  unfinished: boolean;
  senderAgentId?: string;
  responseMessageId?: string;
  send?: OpenIMAgentSendPort;
}): Promise<'not-requested' | 'accepted'> {
  if (typeof input.text !== 'string' || !/^\s*#DM\b/iu.test(input.text))
    return 'not-requested';
  if (input.unfinished) return 'not-requested';
  const match = /^\s*#DM[ \t]+@([^:\r\n]+):[ \t]*([\s\S]+)$/iu.exec(input.text);
  const recipient = match?.[1].trim();
  const message = match?.[2].trim();
  if (!recipient || !message || Buffer.byteLength(message, 'utf8') > 4096)
    throw new Error('INVALID_DM_COMMAND');
  if (!input.durable || !input.senderAgentId || !input.responseMessageId || !input.send)
    throw new Error('SOCIAL_AGENT_DM_PRECHECK_FAILED');
  await input.send({
    senderAgentId: input.senderAgentId,
    recipientAgentName: recipient,
    text: message,
    directOperationId: input.responseMessageId,
  });
  return 'accepted';
}
