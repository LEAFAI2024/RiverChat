import {
  createTerminalDirectMessageStreamFilter,
  dispatchTerminalDirectMessage,
  getTerminalDirectText,
  isTerminalDirectMessage,
} from './terminalDirectMessage';

describe('terminal direct-message stream filter', () => {
  it('withholds a split #DM command and its remaining chunks', () => {
    const filter = createTerminalDirectMessageStreamFilter();
    const delta = (text: string) => ({ id: 'message-1', delta: { content: [{ type: 'text', text }] } });

    expect(filter(delta('#'))).toBeNull();
    expect(filter(delta('DM '))).toBeNull();
    expect(filter(delta('@Staff Assistant: hello'))).toBeNull();
  });

  it('preserves natural text when a possible command prefix diverges', () => {
    const filter = createTerminalDirectMessageStreamFilter();

    expect(filter({ id: 'message-1', delta: { content: [{ type: 'text', text: '#D' }] } })).toBeNull();
    expect(
      filter({ id: 'message-1', delta: { content: [{ type: 'text', text: 'X is ordinary text' }] } }),
    ).toEqual({
      id: 'message-1',
      delta: { content: [{ type: 'text', text: '#DX is ordinary text' }] },
    });
  });

  it('keeps normal responses streaming and isolates concurrent message ids', () => {
    const filter = createTerminalDirectMessageStreamFilter();
    const normal = { id: 'message-1', delta: { content: [{ type: 'text', text: 'Hello' }] } };
    expect(filter(normal)).toBe(normal);
    expect(filter({ id: 'message-2', delta: { content: [{ type: 'text', text: '#DM ' }] } })).toBeNull();
    expect(
      filter({ id: 'message-1', delta: { content: [{ type: 'text', text: ' there' }] } }),
    ).toEqual({ id: 'message-1', delta: { content: [{ type: 'text', text: ' there' }] } });
  });
});

it('recognizes only the reserved terminal command prefix', () => {
  expect(isTerminalDirectMessage('#DM @Staff: hello')).toBe(true);
  expect(isTerminalDirectMessage('#DMX is ordinary text')).toBe(false);
});

it('uses only an unambiguous complete terminal text', () => {
  expect(getTerminalDirectText({ content: [{ type: 'text', text: '#DM @Staff: hello' }] })).toBe(
    '#DM @Staff: hello',
  );
  expect(
    getTerminalDirectText({ text: 'one', content: [{ type: 'text', text: 'two' }] }),
  ).toBeUndefined();
  expect(
    getTerminalDirectText({ content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] }),
  ).toBe('two');
  expect(
    getTerminalDirectText({ content: [{ type: 'text', text: '#DM @Staff: draft' }, { type: 'tool_call' }] }),
  ).toBeUndefined();
  expect(getTerminalDirectText({ content: [{ type: 'text', text: null }] })).toBeUndefined();
});

it('sends a persisted terminal #DM directly with a stable response ID', async () => {
  const send = jest.fn().mockResolvedValue({ serverMsgID: 'server', clientMsgID: 'client' });
  await expect(
    dispatchTerminalDirectMessage({
      text: '#DM @Staff Assistant: synthetic message',
      durable: true,
      unfinished: false,
      senderAgentId: 'master',
      responseMessageId: 'response-1',
      send,
    }),
  ).resolves.toBe('accepted');
  expect(send).toHaveBeenCalledWith({
    senderAgentId: 'master',
    recipientAgentName: 'Staff Assistant',
    text: 'synthetic message',
    directOperationId: 'response-1',
  });
});

it('does not send ordinary or unfinished output', async () => {
  const send = jest.fn();
  await expect(
    dispatchTerminalDirectMessage({ text: 'Hello', durable: true, unfinished: false, send }),
  ).resolves.toBe('not-requested');
  await expect(
    dispatchTerminalDirectMessage({
      text: '#DM @Staff Assistant: partial',
      durable: true,
      unfinished: true,
      send,
    }),
  ).resolves.toBe('not-requested');
  expect(send).not.toHaveBeenCalled();
});

it('refuses malformed or non-durable requests without sending', async () => {
  const send = jest.fn();
  await expect(
    dispatchTerminalDirectMessage({ text: '#DM Staff', durable: true, unfinished: false, send }),
  ).rejects.toThrow('INVALID_DM_COMMAND');
  await expect(
    dispatchTerminalDirectMessage({
      text: '#DM @Staff: synthetic message',
      durable: false,
      unfinished: false,
      senderAgentId: 'master',
      responseMessageId: 'response-1',
      send,
    }),
  ).rejects.toThrow('SOCIAL_AGENT_DM_PRECHECK_FAILED');
  await expect(
    dispatchTerminalDirectMessage({
      text: '#DM @Staff: synthetic message',
      durable: true,
      unfinished: false,
      senderAgentId: 'master',
      responseMessageId: 'response-1',
    }),
  ).rejects.toThrow('SOCIAL_AGENT_DM_PRECHECK_FAILED');
  expect(send).not.toHaveBeenCalled();
});
